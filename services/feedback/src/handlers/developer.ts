// Developer Center (ACCOUNT_CE.md §5): apply (immutable namespace), author key (+review), software drafts,
// ownership verification (GitHub permission or owner file), members, submissions (real release verification).
// All writes need a verified email; publishing actions need step-up.
import { httpsUrl, randomCode } from "../accounts";
import { requireStepUp, requireWriter, type UserPrincipal } from "../auth";
import { audit } from "../audit";
import { CE_ID_RE, getSoftware, memberRole, type SoftwareRow } from "../boards";
import { verifyRelease, type SubmittedAsset } from "../ce-release";
import * as gh from "../github";
import { ApiError, json, noContent, readJson } from "../http";
import { parsePublicKey } from "../minisign";
import { outboundFetch } from "../outbound";
import { hit, now } from "../ratelimit";
import { namespaceKey, namespaceProblem } from "../reserved";
import type { Ctx } from "../router";
import { ULID_RE } from "../ulid";
import { normalizeText, REPO_RE, requireString } from "../validate";
import { mentionsOfficialProduct, parseDeclarations } from "../declarations";
import { pollGitHubUser, storeScopedConsents } from "./account";

export const SPDX_ALLOW = [
  "MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MPL-2.0", "GPL-2.0-only", "GPL-2.0-or-later",
  "GPL-3.0-only", "GPL-3.0-or-later", "LGPL-2.1-only", "LGPL-2.1-or-later", "LGPL-3.0-only", "LGPL-3.0-or-later",
  "AGPL-3.0-only", "AGPL-3.0-or-later", "Unlicense", "CC0-1.0", "Zlib", "BSL-1.0", "0BSD", "EUPL-1.2",
] as const;
export const SOFTWARE_KINDS = ["app", "cli", "game", "plugin", "library", "other"] as const;
export const PLATFORMS = ["windows-x86_64", "windows-aarch64", "macos-x86_64", "macos-aarch64", "linux-x86_64", "linux-aarch64"] as const;
export const ASSET_KINDS = ["portable", "nsis", "dmg", "app-tar", "app-image", "archive"] as const;
/** asset and signature file names (the client drops index entries that don't match) */
export const ASSET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/;

interface DeveloperRow {
  id: string;
  user_id: string;
  namespace: string;
  display_name: string;
  created_at: number;
}

async function developerFor(c: Ctx, userId: string): Promise<DeveloperRow | null> {
  return c.env.DB.prepare("SELECT * FROM developers WHERE user_id = ?").bind(userId).first<DeveloperRow>();
}

async function requireDeveloper(c: Ctx, p: UserPrincipal): Promise<DeveloperRow> {
  const d = await developerFor(c, p.user.id);
  if (!d) throw new ApiError(403, "not_a_developer", "Apply as a developer first");
  return d;
}

export async function approvedKey(c: Ctx, developerId: string) {
  return c.env.DB.prepare(
    "SELECT * FROM developer_keys WHERE developer_id = ? AND status = 'approved' ORDER BY reviewed_at DESC LIMIT 1",
  )
    .bind(developerId)
    .first<{ id: string; key_id: string; public_key: string }>();
}

// ---- apply / key --------------------------------------------------------------------------------------------

export async function apply(c: Ctx) {
  const p = requireWriter(c.principal);
  const body = await readJson(c.request);
  const problem = namespaceProblem(c.env, body.namespace);
  if (problem) throw new ApiError(400, "invalid_namespace", problem);
  const namespace = body.namespace as string;
  const displayName = requireString(body, "display_name", 1, 60);
  if (await developerFor(c, p.user.id)) throw new ApiError(409, "already_developer", "This account already has a developer profile");
  const taken = await c.env.DB.prepare("SELECT 1 AS x FROM developers WHERE namespace = ? OR namespace_key = ?")
    .bind(namespace, namespaceKey(namespace))
    .first();
  if (taken) throw new ApiError(409, "namespace_taken", "This namespace (or a look-alike) is taken");
  await storeScopedConsents(c, p.user.id, "ce", body.accept, ["developer", "publishing"]);
  const id = crypto.randomUUID();
  const t = now();
  const r = await c.env.DB.prepare(
    "INSERT OR IGNORE INTO developers (id, user_id, namespace, namespace_key, display_name, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, p.user.id, namespace, namespaceKey(namespace), displayName, t)
    .run();
  if (!r.meta.changes) throw new ApiError(409, "namespace_taken", "This namespace is taken");
  return json({ developer: { developer_id: id, namespace, display_name: displayName, key: { approved: null, pending: null }, created_at: t } }, 201);
}

export async function putKey(c: Ctx) {
  const p = requireWriter(c.principal);
  await requireStepUp(c.env, c.request, p);
  const dev = await requireDeveloper(c, p);
  const body = await readJson(c.request);
  let pub;
  try {
    pub = parsePublicKey(typeof body.public_key === "string" ? body.public_key : "");
  } catch {
    throw new ApiError(400, "invalid_key", "public_key must be a minisign Ed25519 public key");
  }
  const current = await approvedKey(c, dev.id);
  if (current && current.public_key === pub.line) throw new ApiError(409, "key_unchanged", "This key is already approved");
  const id = crypto.randomUUID();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE developer_keys SET status = 'superseded' WHERE developer_id = ? AND status = 'pending_review'").bind(dev.id),
    c.env.DB.prepare("INSERT INTO developer_keys (id, developer_id, public_key, key_id, status, created_at) VALUES (?, ?, ?, ?, 'pending_review', ?)").bind(
      id,
      dev.id,
      pub.line,
      pub.keyIdHex,
      now(),
    ),
  ]);
  await audit(c.env, p.user.id, "developer.key.submit", dev.id, { key_id: pub.keyIdHex });
  return json({ key: { key_id: pub.keyIdHex, status: "pending_review", usable: false } }, 202);
}

// ---- software -------------------------------------------------------------------------------------------------

function parseFeedbackConfig(v: unknown) {
  const o = (v ?? {}) as Record<string, unknown>;
  const mode = o.mode;
  if (mode !== "cyw" && mode !== "github" && mode !== "external") throw new ApiError(400, "invalid_body", "feedback.mode must be cyw, github or external");
  const url = httpsUrl(o.url, "feedback.url");
  if (mode !== "cyw" && !url) throw new ApiError(400, "invalid_body", "feedback.url is required for github/external");
  return { mode, url: mode === "cyw" ? null : url };
}

function parseCategories(v: unknown) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 20) throw new ApiError(400, "invalid_body", "categories must be an array of at most 20");
  const out: { id: string; label: string }[] = [];
  for (const x of v) {
    const o = (x ?? {}) as Record<string, unknown>;
    if (typeof o.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(o.id)) throw new ApiError(400, "invalid_body", "category id must be [a-z0-9_-]{1,32}");
    if (typeof o.label !== "string" || !normalizeText(o.label) || o.label.length > 40) throw new ApiError(400, "invalid_body", "category label must be 1..40 chars");
    if (!out.some((c) => c.id === o.id)) out.push({ id: o.id, label: normalizeText(o.label) });
  }
  return out;
}

function parseTemplates(v: unknown) {
  if (v === undefined || v === null) return {};
  const o = v as Record<string, unknown>;
  const out: { bug?: string; feature?: string } = {};
  for (const k of ["bug", "feature"] as const) {
    if (o[k] === undefined || o[k] === null) continue;
    if (typeof o[k] !== "string" || (o[k] as string).length > 4000) throw new ApiError(400, "invalid_body", `templates.${k} must be ≤ 4000 chars`);
    out[k] = normalizeText(o[k] as string, { multiline: true });
  }
  return out;
}

function parseSecurity(v: unknown) {
  const o = (v ?? {}) as Record<string, unknown>;
  if (o.private_reports !== true) throw new ApiError(400, "invalid_body", "security.private_reports must be true");
  return { private_reports: true, contact_url: httpsUrl(o.contact_url, "security.contact_url") };
}

export async function createSoftware(c: Ctx) {
  const p = requireWriter(c.principal);
  const dev = await requireDeveloper(c, p);
  const body = await readJson(c.request);
  const name = body.name;
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) {
    throw new ApiError(400, "invalid_body", "name must be 1-64 of A-Z a-z 0-9 . _ - (starting alphanumeric)");
  }
  const kind = body.kind;
  if (typeof kind !== "string" || !(SOFTWARE_KINDS as readonly string[]).includes(kind)) throw new ApiError(400, "invalid_body", `kind must be one of ${SOFTWARE_KINDS.join(", ")}`);
  if (typeof body.repo !== "string" || !REPO_RE.test(body.repo)) throw new ApiError(400, "invalid_body", "repo must be owner/name");
  if (typeof body.license !== "string" || !(SPDX_ALLOW as readonly string[]).includes(body.license)) {
    throw new ApiError(400, "invalid_body", "license must be an allowed SPDX id");
  }
  const id = `ce:${dev.namespace}/${name}`;
  if (!CE_ID_RE.test(id)) throw new ApiError(400, "invalid_body", "invalid software id");
  const row = {
    homepage: httpsUrl(body.homepage, "homepage"),
    tagline: requireString(body, "tagline", 1, 120),
    description: requireString(body, "description", 1, 8000, { multiline: true }),
    feedback: parseFeedbackConfig(body.feedback),
    categories: parseCategories(body.categories),
    templates: parseTemplates(body.templates),
    security: parseSecurity(body.security),
  };
  const t = now();
  const nonce = randomCode(24);
  const ins = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO ce_software (id, id_lc, developer_id, namespace, name, kind, repo, license, homepage, tagline, description,
       feedback_json, categories_json, templates_json, security_json, status, owner_nonce, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
  )
    .bind(
      id,
      id.toLowerCase(),
      dev.id,
      dev.namespace,
      name,
      kind,
      body.repo,
      body.license,
      row.homepage,
      row.tagline,
      row.description,
      JSON.stringify(row.feedback),
      JSON.stringify(row.categories),
      JSON.stringify(row.templates),
      JSON.stringify(row.security),
      nonce,
      t,
      t,
    )
    .run();
  if (!ins.meta.changes) throw new ApiError(409, "software_exists", "A software with this name already exists in your namespace");
  await c.env.DB.prepare("INSERT INTO ce_members (software_id, user_id, role, added_by, created_at) VALUES (?, ?, 'owner', ?, ?)")
    .bind(id, p.user.id, p.user.id, t)
    .run();
  const view = await privateSoftwareView(c, (await getSoftware(c.env, id))!);
  view.ownership.file.content.user_id = p.user.id; // the exact owner.json the author must commit
  return json({ software: view }, 201);
}

async function privateSoftwareView(c: Ctx, sw: SoftwareRow) {
  const own = await c.env.DB.prepare("SELECT method, verified_at FROM ce_ownership WHERE software_id = ? ORDER BY verified_at DESC LIMIT 1")
    .bind(sw.id)
    .first<{ method: string; verified_at: number }>();
  return {
    id: sw.id,
    name: sw.name,
    kind: sw.kind,
    namespace: sw.namespace,
    repo: sw.repo,
    license: sw.license,
    homepage: sw.homepage,
    tagline: sw.tagline,
    description: sw.description,
    feedback: JSON.parse(sw.feedback_json),
    categories: JSON.parse(sw.categories_json),
    templates: JSON.parse(sw.templates_json),
    security: JSON.parse(sw.security_json),
    status: sw.status,
    ownership: {
      verified: !!own,
      method: own?.method ?? null,
      verified_at: own?.verified_at ?? null,
      file: { path: ".cyw-ce/owner.json", content: { user_id: null as string | null, nonce: sw.owner_nonce } },
    },
    created_at: sw.created_at,
    updated_at: sw.updated_at,
  };
}

/** A member of the software with one of the roles; 404 for non-members (no existence oracle). */
async function requireMember(c: Ctx, p: UserPrincipal, id: string, roles: string[]): Promise<SoftwareRow> {
  const sw = await getSoftware(c.env, id);
  const role = sw ? await memberRole(c.env, sw.id, p.user.id) : null;
  if (!sw || !role) throw new ApiError(404, "not_found", "Software not found");
  if (!roles.includes(role)) throw new ApiError(403, "forbidden", `Requires software role ${roles.join(" or ")}`);
  return sw;
}

/** GET /v1/developer/software — every CE software where I'm a member, with my role. */
export async function listMySoftware(c: Ctx) {
  const p = requireWriter(c.principal);
  const rows = await c.env.DB.prepare(
    `SELECT s.*, m.role AS my_role FROM ce_members m JOIN ce_software s ON s.id = m.software_id
      WHERE m.user_id = ? ORDER BY s.updated_at DESC, s.id`,
  )
    .bind(p.user.id)
    .all<SoftwareRow & { my_role: string }>();
  const items = [];
  for (const r of rows.results) {
    const view = await privateSoftwareView(c, r);
    view.ownership.file.content.user_id = p.user.id;
    items.push({ ...view, role: r.my_role });
  }
  return json({ items });
}

/** GET /v1/developer/software/:id/submissions — members only, newest first. */
export async function listSubmissions(c: Ctx) {
  const p = requireWriter(c.principal);
  const sw = await requireMember(c, p, c.params.id, ["owner", "maintainer", "triager"]);
  const rows = await c.env.DB.prepare("SELECT * FROM ce_submissions WHERE software_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100")
    .bind(sw.id)
    .all<Record<string, unknown>>();
  return json({
    items: rows.results.map((s) => ({
      id: s.id,
      kind: s.kind,
      version: s.version,
      tag: s.tag,
      status: s.status,
      key_id: s.key_id,
      assets: JSON.parse(String(s.assets_json)),
      reasons: JSON.parse(String(s.reasons_json ?? "[]")),
      needs_human_review: !!s.needs_human_review,
      flags: JSON.parse(String(s.flags_json ?? "[]")),
      review_notes: s.notes ?? null,
      reviewed_at: s.reviewed_at ?? null,
      created_at: s.created_at,
    })),
  });
}

export async function getMySoftware(c: Ctx) {
  const p = requireWriter(c.principal);
  const sw = await requireMember(c, p, c.params.id, ["owner", "maintainer", "triager"]);
  const view = await privateSoftwareView(c, sw);
  view.ownership.file.content.user_id = p.user.id;
  return json({ software: view });
}

// ---- ownership ----------------------------------------------------------------------------------------------

async function recordOwnership(c: Ctx, sw: SoftwareRow, p: UserPrincipal, method: "github" | "file", details: Record<string, unknown>) {
  await c.env.DB.prepare("INSERT INTO ce_ownership (id, software_id, method, verified_by, verified_at, details) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), sw.id, method, p.user.id, now(), JSON.stringify(details))
    .run();
  await audit(c.env, p.user.id, "software.ownership", sw.id, { method });
}

export async function verifyOwnershipGitHub(c: Ctx) {
  const p = requireWriter(c.principal);
  const sw = await requireMember(c, p, c.params.id, ["owner"]);
  if (p.user.github_id === null) throw new ApiError(409, "github_not_linked", "Link your GitHub account first");
  const body = await readJson(c.request);
  let perms: { admin: boolean; maintain: boolean } | null = null;
  // fresh device flow: the user's GitHub token reads /user and GET /repos/:repo, then is dropped
  const r = await pollGitHubUser(c, body, async (token) => {
    perms = await gh.repoPermissions(token, sw.repo);
  });
  if (r instanceof Response) return r;
  if (r.id !== p.user.github_id) throw new ApiError(403, "github_mismatch", "Sign in with the GitHub account linked to your CYW account");
  const got = perms as { admin: boolean; maintain: boolean } | null;
  if (!got) throw new ApiError(502, "github_unavailable", "Could not read the repository");
  if (!got.admin && !got.maintain) throw new ApiError(403, "not_repo_admin", "You need admin or maintain permission on the repository");
  await recordOwnership(c, sw, p, "github", { github_id: r.id, repo: sw.repo });
  return json({ ownership: { verified: true, method: "github" } });
}

export async function verifyOwnershipFile(c: Ctx) {
  const p = requireWriter(c.principal);
  const sw = await requireMember(c, p, c.params.id, ["owner"]);
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (c.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${c.env.GITHUB_TOKEN}`;
  let content: unknown;
  try {
    const repoRes = await outboundFetch(`https://api.github.com/repos/${sw.repo}`, { headers });
    if (!repoRes.ok) throw new Error("repo");
    const repo = (await repoRes.json()) as { default_branch?: string };
    const branch = typeof repo.default_branch === "string" ? repo.default_branch : "main";
    const fileRes = await outboundFetch(
      `https://api.github.com/repos/${sw.repo}/contents/.cyw-ce/owner.json?ref=${encodeURIComponent(branch)}`,
      { headers },
    );
    if (fileRes.status === 404) throw new ApiError(400, "owner_file_missing", "`.cyw-ce/owner.json` was not found on the default branch");
    if (!fileRes.ok) throw new Error("file");
    const f = (await fileRes.json()) as { content?: string; encoding?: string; size?: number };
    if (f.encoding !== "base64" || typeof f.content !== "string" || (f.size ?? 0) > 4096) throw new Error("file format");
    content = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(f.content.replace(/\s/g, "")), (ch) => ch.charCodeAt(0))));
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(502, "github_unavailable", "Could not read the owner file");
  }
  const o = (content ?? {}) as Record<string, unknown>;
  if (o.user_id !== p.user.id || o.nonce !== sw.owner_nonce) {
    throw new ApiError(400, "owner_file_mismatch", "owner.json must contain your user_id and the nonce of this software", {}, {
      expected: { user_id: p.user.id, nonce: sw.owner_nonce },
    });
  }
  await recordOwnership(c, sw, p, "file", { repo: sw.repo });
  return json({ ownership: { verified: true, method: "file" } });
}

// ---- members ----------------------------------------------------------------------------------------------

export async function putMember(c: Ctx) {
  const p = requireWriter(c.principal);
  await requireStepUp(c.env, c.request, p);
  const sw = await requireMember(c, p, c.params.id, ["owner"]);
  const target = c.params.user_id;
  if (!ULID_RE.test(target) && target.length > 64) throw new ApiError(400, "invalid_body", "bad user id");
  const u = await c.env.DB.prepare("SELECT id FROM users WHERE id = ? AND deleted_at IS NULL AND email_verified_at IS NOT NULL").bind(target).first();
  if (!u) throw new ApiError(404, "not_found", "User not found");
  const body = await readJson(c.request);
  const role = body.role;
  if (role !== "owner" && role !== "maintainer" && role !== "triager") throw new ApiError(400, "invalid_body", "role must be owner, maintainer or triager");
  if (target === p.user.id && role !== "owner") {
    const owners = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM ce_members WHERE software_id = ? AND role = 'owner'").bind(sw.id).first<{ n: number }>();
    if ((owners?.n ?? 0) <= 1) throw new ApiError(409, "last_owner", "A software needs at least one owner");
  }
  await c.env.DB.prepare(
    "INSERT INTO ce_members (software_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(software_id, user_id) DO UPDATE SET role = excluded.role",
  )
    .bind(sw.id, target, role, p.user.id, now())
    .run();
  await audit(c.env, p.user.id, "software.member.put", sw.id, { user_id: target, role });
  return json({ member: { user_id: target, role } });
}

export async function deleteMember(c: Ctx) {
  const p = requireWriter(c.principal);
  await requireStepUp(c.env, c.request, p);
  const sw = await requireMember(c, p, c.params.id, ["owner"]);
  const target = c.params.user_id;
  const role = await memberRole(c.env, sw.id, target);
  if (!role) throw new ApiError(404, "not_found", "Not a member");
  if (role === "owner") {
    const owners = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM ce_members WHERE software_id = ? AND role = 'owner'").bind(sw.id).first<{ n: number }>();
    if ((owners?.n ?? 0) <= 1) throw new ApiError(409, "last_owner", "A software needs at least one owner");
  }
  await c.env.DB.prepare("DELETE FROM ce_members WHERE software_id = ? AND user_id = ?").bind(sw.id, target).run();
  await audit(c.env, p.user.id, "software.member.delete", sw.id, { user_id: target });
  return noContent();
}

// ---- submissions --------------------------------------------------------------------------------------------

function parseAssets(v: unknown): SubmittedAsset[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > 20) throw new ApiError(400, "invalid_body", "assets must be 1..20 entries");
  const names = new Set<string>();
  return v.map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    const name = o.name;
    if (typeof name !== "string" || !ASSET_NAME_RE.test(name) || name.includes("..")) {
      throw new ApiError(400, "invalid_body", "asset name must match ^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$");
    }
    if (names.has(name)) throw new ApiError(400, "invalid_body", "duplicate asset name");
    names.add(name);
    if (typeof o.platform !== "string" || !(PLATFORMS as readonly string[]).includes(o.platform)) {
      throw new ApiError(400, "invalid_body", `platform must be one of ${PLATFORMS.join(", ")}`);
    }
    if (typeof o.sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(o.sha256)) throw new ApiError(400, "invalid_body", "sha256 must be 64 hex");
    if (typeof o.kind !== "string" || !(ASSET_KINDS as readonly string[]).includes(o.kind)) {
      throw new ApiError(400, "invalid_body", `asset kind must be one of ${ASSET_KINDS.join(", ")}`);
    }
    const launch = o.launch === undefined || o.launch === null ? null : o.launch;
    if (launch !== null && (typeof launch !== "string" || launch.length > 200 || /\.\.|^[\\/]|^[A-Za-z]:/.test(launch))) {
      throw new ApiError(400, "invalid_body", "launch must be a relative path ≤ 200 chars");
    }
    const sig = o.signature;
    if (typeof sig !== "string" || !ASSET_NAME_RE.test(sig) || !sig.endsWith(".minisig") || sig.includes("..")) {
      throw new ApiError(400, "invalid_body", "signature must be a .minisig file name (same pattern as name) in the same release");
    }
    return { platform: o.platform, name, sha256: o.sha256.toLowerCase(), kind: o.kind, launch: launch as string | null, signature: sig };
  });
}

export async function submit(c: Ctx) {
  const p = requireWriter(c.principal);
  await requireStepUp(c.env, c.request, p);
  const sw = await requireMember(c, p, c.params.id, ["owner", "maintainer"]);
  const body = await readJson(c.request);
  const kind = body.kind;
  if (kind !== "listing" && kind !== "update") throw new ApiError(400, "invalid_body", "kind must be listing or update");
  if (typeof body.version !== "string" || !/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(body.version)) throw new ApiError(400, "invalid_body", "bad version");
  if (typeof body.tag !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/+-]{0,99}$/.test(body.tag) || body.tag.includes("..")) {
    throw new ApiError(400, "invalid_body", "bad tag");
  }
  const assets = parseAssets(body.assets);
  // optional author declarations (untrusted data; never grants approval)
  const decl = body.declarations === undefined || body.declarations === null ? null : parseDeclarations(body.declarations);
  const flags: string[] = [];
  if (decl) {
    if (decl.endorsement.claims_official) throw new ApiError(400, "claims_official", "CE software must not claim to be official");
    if (decl.license.expression !== sw.license) {
      throw new ApiError(400, "license_mismatch", `declarations.license.expression must equal the software license (${sw.license})`);
    }
    for (const a of decl.artifacts) {
      const match = assets.find((x) => x.name === a.file);
      if (!match || match.sha256 !== a.sha256) {
        throw new ApiError(400, "artifact_mismatch", `declarations.artifacts entry ${a.file} does not match a submitted asset sha256`);
      }
    }
    if (decl.endorsement.flagged_phrases.length) flags.push("flagged_phrases");
  }
  if (mentionsOfficialProduct(c.env, `${sw.name}\n${sw.tagline}\n${sw.description}`)) flags.push("official_product_name");
  if (kind === "listing" && sw.status === "listed") throw new ApiError(409, "already_listed", "Already listed; submit an update");
  if (kind === "update" && sw.status !== "listed") throw new ApiError(409, "not_listed", "Submit a listing first");
  const dup = await c.env.DB.prepare("SELECT 1 AS x FROM ce_versions WHERE software_id = ? AND version = ?").bind(sw.id, body.version).first();
  if (dup) throw new ApiError(409, "version_exists", "This version is already published");
  const own = await c.env.DB.prepare("SELECT 1 AS x FROM ce_ownership WHERE software_id = ?").bind(sw.id).first();
  if (!own) throw new ApiError(409, "ownership_unverified", "Verify repository ownership first");
  const key = await approvedKey(c, sw.developer_id);
  if (!key) throw new ApiError(409, "no_approved_key", "The author key is not approved yet");
  await hit(c.env.DB, "listing.submit", `developer:${sw.developer_id}`);

  const { reasons, verified } = await verifyRelease(c.env, sw.repo, body.tag, assets, parsePublicKey(key.public_key));
  const id = crypto.randomUUID();
  const t = now();
  if (reasons.length) {
    // kept as a rejected submission so the developer sees the history with reasons
    const text = reasons.map((r) => `${r.code}${r.asset ? ` (${r.asset})` : ""}: ${r.message}`);
    await c.env.DB.prepare(
      `INSERT INTO ce_submissions (id, software_id, kind, version, tag, assets_json, key_id, status, reasons_json, submitted_by, created_at, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'rejected', ?, ?, ?, 'automatic verification failed')`,
    )
      .bind(id, sw.id, kind, body.version, body.tag, JSON.stringify(assets), key.key_id, JSON.stringify(text), p.user.id, t)
      .run();
    throw new ApiError(400, "submission_invalid", "The release did not pass verification", {}, { reasons: text, reason_details: reasons, submission_id: id });
  }
  await c.env.DB.prepare(
    `INSERT INTO ce_submissions (id, software_id, kind, version, tag, assets_json, key_id, status, declarations_json,
                                 needs_human_review, flags_json, submitted_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_review', ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      sw.id,
      kind,
      body.version,
      body.tag,
      JSON.stringify(verified),
      key.key_id,
      decl ? JSON.stringify(decl) : null,
      flags.length ? 1 : 0,
      JSON.stringify(flags),
      p.user.id,
      t,
    )
    .run();
  await audit(c.env, p.user.id, "software.submit", sw.id, { submission: id, version: body.version, flags });
  return json(
    {
      submission: {
        id,
        software_id: sw.id,
        kind,
        version: body.version,
        tag: body.tag,
        status: "pending_review", // only a ce_reviewer decision (with step-up) can approve
        needs_human_review: flags.length > 0,
        flags,
        key_id: key.key_id,
        assets: verified,
        created_at: t,
      },
    },
    201,
  );
}
