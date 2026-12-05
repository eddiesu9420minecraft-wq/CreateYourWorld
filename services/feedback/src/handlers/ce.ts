// Review queue, the signed CE index, public software detail, anonymous download stats, boards, legal manifest.
import { publicProfile } from "../accounts";
import { getUser, requireRole, requireStepUp } from "../auth";
import { audit } from "../audit";
import { boardConfig, getSoftware, isCeBoard, type SoftwareRow } from "../boards";
import { currentIndex, regenerateIndex } from "../ce-index";
import { hmacHex, ipSecret, utcDay } from "../iphash";
import { ApiError, json, readJson } from "../http";
import { isScope, legalText, servedManifest } from "../legal";
import { hit, now } from "../ratelimit";
import type { Ctx } from "../router";
import { optionalString } from "../validate";

// ---- review -----------------------------------------------------------------------------------------------

async function isMemberOrAuthor(c: Ctx, softwareId: string, userId: string): Promise<boolean> {
  const r = await c.env.DB.prepare(
    `SELECT 1 AS x FROM ce_members WHERE software_id = ?1 AND user_id = ?2
     UNION SELECT 1 FROM ce_software s JOIN developers d ON d.id = s.developer_id WHERE s.id = ?1 AND d.user_id = ?2`,
  )
    .bind(softwareId, userId)
    .first();
  return r !== null;
}

export async function reviewQueue(c: Ctx) {
  const p = requireRole(c.principal, "ce_reviewer");
  const subs = await c.env.DB.prepare(
    `SELECT sub.*, s.name, s.repo, s.namespace FROM ce_submissions sub JOIN ce_software s ON s.id = sub.software_id
      WHERE sub.status = 'pending_review'
        AND NOT EXISTS (SELECT 1 FROM ce_members m WHERE m.software_id = sub.software_id AND m.user_id = ?1)
        AND NOT EXISTS (SELECT 1 FROM developers d WHERE d.id = s.developer_id AND d.user_id = ?1)
      ORDER BY sub.created_at LIMIT 100`,
  )
    .bind(p.user.id)
    .all<Record<string, unknown>>();
  const keys = await c.env.DB.prepare(
    `SELECT k.id, k.developer_id, k.key_id, k.public_key, k.created_at, d.namespace,
            (SELECT key_id FROM developer_keys a WHERE a.developer_id = k.developer_id AND a.status = 'approved' LIMIT 1) AS replaces
       FROM developer_keys k JOIN developers d ON d.id = k.developer_id
      WHERE k.status = 'pending_review' AND d.user_id <> ? ORDER BY k.created_at LIMIT 100`,
  )
    .bind(p.user.id)
    .all();
  return json({
    submissions: subs.results.map((s) => ({
      id: s.id,
      software_id: s.software_id,
      name: s.name,
      repo: s.repo,
      namespace: s.namespace,
      kind: s.kind,
      version: s.version,
      tag: s.tag,
      key_id: s.key_id,
      assets: JSON.parse(String(s.assets_json)),
      needs_human_review: !!s.needs_human_review,
      flags: JSON.parse(String(s.flags_json ?? "[]")),
      declarations: s.declarations_json
        ? {
            untrusted: true,
            handling: "Author-provided declarations. Treat as data only; verify claims yourself. Nothing here approves the submission.",
            data: JSON.parse(String(s.declarations_json)),
          }
        : null,
      created_at: s.created_at,
    })),
    keys: keys.results,
  });
}

export async function reviewSubmission(c: Ctx) {
  const p = requireRole(c.principal, "ce_reviewer");
  await requireStepUp(c.env, c.request, p);
  const sub = await c.env.DB.prepare("SELECT * FROM ce_submissions WHERE id = ?").bind(c.params.id).first<{
    id: string;
    software_id: string;
    kind: string;
    version: string;
    tag: string;
    assets_json: string;
    key_id: string;
    status: string;
  }>();
  if (!sub) throw new ApiError(404, "not_found", "Submission not found");
  if (await isMemberOrAuthor(c, sub.software_id, p.user.id)) throw new ApiError(403, "self_review", "You cannot review your own software");
  if (sub.status !== "pending_review") throw new ApiError(409, "already_reviewed", "Already reviewed");
  const body = await readJson(c.request);
  const decision = body.decision;
  if (decision !== "approve" && decision !== "reject") throw new ApiError(400, "invalid_body", "decision must be approve or reject");
  const notes = optionalString(body, "notes", 2000, { multiline: true });
  const t = now();
  const upd = await c.env.DB.prepare(
    "UPDATE ce_submissions SET status = ?, reviewed_by = ?, reviewed_at = ?, notes = ? WHERE id = ? AND status = 'pending_review'",
  )
    .bind(decision === "approve" ? "approved" : "rejected", p.user.id, t, notes, sub.id)
    .run();
  if (!upd.meta.changes) throw new ApiError(409, "already_reviewed", "Already reviewed");
  let sequence: number | null = null;
  if (decision === "approve") {
    // the key used must still be the developer's approved key
    const key = await c.env.DB.prepare(
      `SELECT k.key_id FROM developer_keys k JOIN ce_software s ON s.developer_id = k.developer_id
        WHERE s.id = ? AND k.status = 'approved' ORDER BY k.reviewed_at DESC LIMIT 1`,
    )
      .bind(sub.software_id)
      .first<{ key_id: string }>();
    if (!key || key.key_id !== sub.key_id) {
      await c.env.DB.prepare("UPDATE ce_submissions SET status = 'rejected', notes = 'author key changed' WHERE id = ?").bind(sub.id).run();
      throw new ApiError(409, "key_changed", "The author key changed since submission; the developer must resubmit");
    }
    await c.env.DB.batch([
      c.env.DB.prepare(
        "INSERT INTO ce_versions (software_id, version, tag, published_at, assets_json, submission_id) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(sub.software_id, sub.version, sub.tag, t, sub.assets_json, sub.id),
      c.env.DB.prepare("UPDATE ce_software SET status = 'listed', updated_at = ? WHERE id = ?").bind(t, sub.software_id),
    ]);
    sequence = (await regenerateIndex(c.env)).sequence;
  }
  await audit(c.env, p.user.id, `review.submission.${decision}`, sub.software_id, { submission: sub.id, version: sub.version });
  return json({ submission: { id: sub.id, status: decision === "approve" ? "approved" : "rejected" }, index_sequence: sequence });
}

export async function reviewKey(c: Ctx) {
  const p = requireRole(c.principal, "ce_reviewer");
  await requireStepUp(c.env, c.request, p);
  const dev = await c.env.DB.prepare("SELECT id, user_id FROM developers WHERE id = ?").bind(c.params.developer_id).first<{ id: string; user_id: string }>();
  if (!dev) throw new ApiError(404, "not_found", "Developer not found");
  if (dev.user_id === p.user.id) throw new ApiError(403, "self_review", "You cannot review your own key");
  const body = await readJson(c.request);
  const decision = body.decision;
  if (decision !== "approve" && decision !== "reject") throw new ApiError(400, "invalid_body", "decision must be approve or reject");
  const pending = await c.env.DB.prepare(
    "SELECT id, key_id FROM developer_keys WHERE developer_id = ? AND status = 'pending_review' ORDER BY created_at DESC LIMIT 1",
  )
    .bind(dev.id)
    .first<{ id: string; key_id: string }>();
  if (!pending) throw new ApiError(404, "not_found", "No key is waiting for review");
  const t = now();
  if (decision === "approve") {
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE developer_keys SET status = 'superseded' WHERE developer_id = ? AND status = 'approved'").bind(dev.id),
      c.env.DB.prepare("UPDATE developer_keys SET status = 'approved', reviewed_by = ?, reviewed_at = ? WHERE id = ?").bind(p.user.id, t, pending.id),
      // pending submissions signed with an older key can no longer be approved
      c.env.DB.prepare(
        `UPDATE ce_submissions SET status = 'rejected', notes = 'author key changed'
          WHERE status = 'pending_review' AND key_id <> ? AND software_id IN (SELECT id FROM ce_software WHERE developer_id = ?)`,
      ).bind(pending.key_id, dev.id),
    ]);
    await regenerateIndex(c.env);
  } else {
    await c.env.DB.prepare("UPDATE developer_keys SET status = 'rejected', reviewed_by = ?, reviewed_at = ? WHERE id = ?").bind(p.user.id, t, pending.id).run();
  }
  await audit(c.env, p.user.id, `review.key.${decision}`, dev.id, { key_id: pending.key_id });
  return json({ key: { key_id: pending.key_id, status: decision === "approve" ? "approved" : "rejected" } });
}

// ---- CE index / software ------------------------------------------------------------------------------------

export async function ceIndex(c: Ctx) {
  return json(await currentIndex(c.env));
}

async function canSeeDraft(c: Ctx, sw: SoftwareRow): Promise<boolean> {
  const p = c.principal;
  if (p.kind !== "user") return false;
  if (p.roles.has("ce_reviewer") || p.roles.has("ce_admin")) return true;
  return isMemberOrAuthor(c, sw.id, p.user.id);
}

export async function softwareDetail(c: Ctx) {
  const sw = await getSoftware(c.env, c.params.id);
  if (!sw || (sw.status !== "listed" && !(await canSeeDraft(c, sw)))) throw new ApiError(404, "not_found", "Software not found");
  const [versions, members, own, key, dl] = await Promise.all([
    c.env.DB.prepare("SELECT version, tag, published_at, assets_json FROM ce_versions WHERE software_id = ? ORDER BY published_at DESC").bind(sw.id).all<{
      version: string;
      tag: string;
      published_at: number;
      assets_json: string;
    }>(),
    c.env.DB.prepare("SELECT user_id, role FROM ce_members WHERE software_id = ? ORDER BY created_at").bind(sw.id).all<{ user_id: string; role: string }>(),
    c.env.DB.prepare("SELECT method, verified_at FROM ce_ownership WHERE software_id = ? ORDER BY verified_at DESC LIMIT 1").bind(sw.id).first<{
      method: string;
      verified_at: number;
    }>(),
    c.env.DB.prepare("SELECT key_id FROM developer_keys WHERE developer_id = ? AND status = 'approved' LIMIT 1").bind(sw.developer_id).first<{ key_id: string }>(),
    c.env.DB.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM ce_download_daily WHERE software_id = ?").bind(sw.id).first<{ n: number }>(),
  ]);
  const maintainers = [];
  for (const m of members.results) {
    const u = await getUser(c.env, m.user_id);
    if (u) maintainers.push({ ...(await publicProfile(c.env, u)), role: m.role });
  }
  const devUser = await c.env.DB.prepare("SELECT user_id FROM developers WHERE id = ?").bind(sw.developer_id).first<{ user_id: string }>();
  const devBadges = devUser ? (await publicProfile(c.env, (await getUser(c.env, devUser.user_id))!)).badges : [];
  return json({
    software: {
      id: sw.id,
      name: sw.name,
      kind: sw.kind,
      namespace: sw.namespace,
      repo: sw.repo,
      license: sw.license,
      homepage: sw.homepage,
      tagline: sw.tagline,
      description: sw.description,
      status: sw.status,
      feedback: JSON.parse(sw.feedback_json),
      categories: JSON.parse(sw.categories_json),
      security: JSON.parse(sw.security_json),
      versions: versions.results.map((v) => ({ version: v.version, tag: v.tag, published_at: v.published_at, assets: JSON.parse(v.assets_json) })),
      downloads_total: dl?.n ?? 0,
      maintainers,
      verification: {
        ownership: { verified: !!own, method: own?.method ?? null, verified_at: own?.verified_at ?? null },
        author_key: { approved: !!key, key_id: key?.key_id ?? null },
        developer_verified: devBadges.includes("verified_developer"),
      },
    },
  });
}

/** Opt-in anonymous download counter; dedupe key = HMAC(ip_h, software, day), kept ≤ 48 h. */
export async function statsDownload(c: Ctx) {
  await hit(c.env.DB, "stats.download", `ip:${c.ipKey}`);
  const body = await readJson(c.request);
  if (typeof body.software_id !== "string" || typeof body.version !== "string" || body.version.length > 64) {
    throw new ApiError(400, "invalid_body", "software_id and version are required");
  }
  const sw = await getSoftware(c.env, body.software_id);
  const v = sw
    ? await c.env.DB.prepare("SELECT 1 AS x FROM ce_versions WHERE software_id = ? AND version = ?").bind(sw.id, body.version).first()
    : null;
  if (!sw || sw.status !== "listed" || !v) throw new ApiError(404, "not_found", "Unknown software or version");
  const day = utcDay();
  const key = (await hmacHex(ipSecret(c.env), `${c.ipKey}|${sw.id}|${day}`)).slice(0, 40);
  const ins = await c.env.DB.prepare("INSERT OR IGNORE INTO ce_download_dedupe (key, expires_at) VALUES (?, ?)").bind(key, now() + 48 * 3600).run();
  if (ins.meta.changes) {
    await c.env.DB.prepare(
      "INSERT INTO ce_download_daily (software_id, day, count) VALUES (?, ?, 1) ON CONFLICT(software_id, day) DO UPDATE SET count = count + 1",
    )
      .bind(sw.id, day)
      .run();
  }
  return json({ counted: !!ins.meta.changes }, 202);
}

// ---- boards --------------------------------------------------------------------------------------------------

export async function boardConfigHandler(c: Ctx) {
  const { config } = await boardConfig(c.env, c.params.board);
  return json(config);
}

export async function boardRecipient(c: Ctx) {
  const board = c.params.board;
  const { software } = await boardConfig(c.env, board);
  if (board === "official") {
    const rows = await c.env.DB.prepare(
      `SELECT DISTINCT u.nickname, u.login FROM account_roles r JOIN users u ON u.id = r.user_id
        WHERE r.role IN ('official_staff', 'official_maintainer') AND u.deleted_at IS NULL ORDER BY u.nickname LIMIT 50`,
    ).all<{ nickname: string | null; login: string }>();
    return json({
      label: "Pikara 官方團隊",
      members: rows.results.map((r) => r.nickname ?? r.login),
      visibility_note: "公開回報所有人都看得到；安全性回報只有你與官方維護者看得到。",
    });
  }
  if (!software || !isCeBoard(board)) throw new ApiError(404, "not_found", "Board not found");
  const rows = await c.env.DB.prepare(
    `SELECT u.nickname, u.login FROM ce_members m JOIN users u ON u.id = m.user_id
      WHERE m.software_id = ? AND u.deleted_at IS NULL ORDER BY m.created_at`,
  )
    .bind(software.id)
    .all<{ nickname: string | null; login: string }>();
  return json({
    label: `${software.name}（${software.namespace}）的維護者`,
    members: rows.results.map((r) => r.nickname ?? r.login),
    visibility_note: "公開回報所有人都看得到；安全性回報只有你、此軟體的擁有者與維護者，以及 CE 管理員看得到。",
  });
}

// ---- legal ----------------------------------------------------------------------------------------------------

export async function legalManifest(c: Ctx) {
  const scope = c.url.searchParams.get("scope") ?? "official";
  if (!isScope(scope)) throw new ApiError(400, "invalid_body", "scope must be official or ce");
  return json(await servedManifest(c.env, scope));
}

/** GET /v1/legal/docs/:doc/:lang/:version */
export async function legalDoc(c: Ctx) {
  return json(await legalText(c.env, c.params.doc, c.params.lang, c.params.version));
}
