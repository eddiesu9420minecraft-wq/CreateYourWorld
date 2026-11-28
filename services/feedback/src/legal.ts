// Legal manifests and document texts (ACCOUNT_CE.md §4).
//
// * official: LEGAL_MANIFEST_OFFICIAL_SIGNED = {"manifest":"<exact string>","signature":"<minisign by the Pikara key>"},
//   pre-signed OFFLINE by the Owner and served byte-for-byte. The Pikara private key is never in the Worker.
//   Optional OFFICIAL_LEGAL_PUBLIC_KEY lets the Worker refuse a manifest whose signature doesn't verify.
// * ce: LEGAL_MANIFEST_CE is the entry list; the manifest is signed online with the short-term CE key (ce-signing.ts).
// * texts: bundled from /legal at build time (legal-texts.generated.ts) and served only when SHA-256(text) equals the
//   entry of the manifest currently served for that scope.
// `status: "effective"` comes only from the Owner's manifests; code never sets it.
import { ceSign, type CeSignedResponse } from "./ce-signing";
import { sha256Hex } from "./crypto";
import type { Env } from "./env";
import { isDevelopment } from "./env";
import { ApiError } from "./http";
import { LEGAL_TEXTS } from "./legal-texts.generated";
import { parsePublicKey, parseSignature, verify } from "./minisign";

export type Scope = "official" | "ce";
export const LEGAL_DOCS = ["terms", "privacy", "community", "developer", "publishing", "notices", "security"] as const;

export interface LegalDoc {
  doc: string;
  version: string;
  language: string;
  sha256: string;
  status: "draft" | "effective";
  effective_at: number | null;
}

const legalUnavailable = (why: string) => new ApiError(503, "legal_unavailable", `Legal manifest unavailable: ${why}`);

function parseEntry(e: unknown): LegalDoc {
  const o = (e ?? {}) as Record<string, unknown>;
  if (typeof o.doc !== "string" || typeof o.version !== "string" || typeof o.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(o.sha256)) {
    throw new Error("invalid legal manifest entry");
  }
  return {
    doc: o.doc,
    version: o.version,
    language: typeof o.language === "string" ? o.language : "zh-TW",
    sha256: o.sha256,
    status: o.status === "effective" ? "effective" : "draft",
    effective_at: typeof o.effective_at === "number" ? o.effective_at : null,
  };
}

/** Development fallback: the bundled draft texts of that scope (unsigned). */
function bundledDocs(scope: Scope): LegalDoc[] {
  return LEGAL_TEXTS.filter((t) => t.scope === scope).map((t) => ({
    doc: t.doc,
    version: t.version,
    language: t.language,
    sha256: t.sha256,
    status: "draft" as const,
    effective_at: null,
  }));
}

// ---- official -----------------------------------------------------------------------------------------------

export interface OfficialManifest {
  manifest: string;
  signature: string | null;
  docs: LegalDoc[];
}

/** The pre-signed official manifest, validated; 503 legal_unavailable if missing (production) or malformed. */
export async function officialManifest(env: Env): Promise<OfficialManifest> {
  const raw = env.LEGAL_MANIFEST_OFFICIAL_SIGNED;
  if (!raw || !raw.trim()) {
    if (!isDevelopment(env)) throw legalUnavailable("LEGAL_MANIFEST_OFFICIAL_SIGNED is not configured");
    const docs = bundledDocs("official");
    return { manifest: JSON.stringify({ version: 1, scope: "official", docs }), signature: null, docs };
  }
  let envelope: Record<string, unknown>;
  try {
    envelope = JSON.parse(raw);
  } catch {
    throw legalUnavailable("LEGAL_MANIFEST_OFFICIAL_SIGNED is not valid JSON");
  }
  const manifest = envelope.manifest;
  const signature = envelope.signature;
  if (typeof manifest !== "string" || typeof signature !== "string") throw legalUnavailable('expected {"manifest": "<string>", "signature": "<minisign>"}');
  try {
    if (parseSignature(signature).algorithm !== "ED") throw new Error("legacy");
  } catch {
    throw legalUnavailable("signature is not a prehashed minisign signature");
  }
  let m: Record<string, unknown>;
  let docs: LegalDoc[];
  try {
    m = JSON.parse(manifest);
    if (m.version !== 1 || m.scope !== "official" || !Array.isArray(m.docs)) throw new Error("shape");
    docs = (m.docs as unknown[]).map(parseEntry);
  } catch {
    throw legalUnavailable("the manifest is not a version-1 official manifest");
  }
  if (env.OFFICIAL_LEGAL_PUBLIC_KEY) {
    let pub;
    try {
      pub = parsePublicKey(env.OFFICIAL_LEGAL_PUBLIC_KEY);
    } catch {
      throw legalUnavailable("OFFICIAL_LEGAL_PUBLIC_KEY is not a minisign public key");
    }
    const v = await verify(signature, pub, { message: new TextEncoder().encode(manifest) });
    if (!v.ok) throw legalUnavailable("the manifest signature does not verify with the Pikara public key");
  }
  return { manifest, signature, docs };
}

// ---- CE -----------------------------------------------------------------------------------------------------

export function ceDocs(env: Env): LegalDoc[] {
  const raw = env.LEGAL_MANIFEST_CE;
  if (!raw || !raw.trim()) return isDevelopment(env) ? bundledDocs("ce") : [];
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw legalUnavailable("LEGAL_MANIFEST_CE is not valid JSON");
  }
  const arr = Array.isArray(v) ? v : Array.isArray((v as { docs?: unknown })?.docs) ? (v as { docs: unknown[] }).docs : null;
  if (!arr) throw legalUnavailable("LEGAL_MANIFEST_CE must be an array of entries");
  try {
    return arr.map(parseEntry);
  } catch {
    throw legalUnavailable("LEGAL_MANIFEST_CE has an invalid entry");
  }
}

export async function manifestDocs(env: Env, scope: Scope): Promise<LegalDoc[]> {
  return scope === "official" ? (await officialManifest(env)).docs : ceDocs(env);
}

/** GET /v1/legal/manifest?scope= */
export async function servedManifest(env: Env, scope: Scope): Promise<{ manifest: string; signature: string | null } & Partial<CeSignedResponse>> {
  if (scope === "official") {
    const m = await officialManifest(env);
    return { manifest: m.manifest, signature: m.signature };
  }
  const manifest = JSON.stringify({ version: 1, scope: "ce", docs: ceDocs(env) });
  const s = await ceSign(env, "ce-legal", manifest, "file:legal-manifest-ce.json\tscope:ce");
  return { manifest, ...s };
}

/** Throws 400 unless (doc, version, sha256) is in the manifest of `scope`. */
export async function requireManifestEntry(env: Env, scope: Scope, c: { doc?: unknown; version?: unknown; sha256?: unknown }): Promise<LegalDoc> {
  const docs = await manifestDocs(env, scope);
  const hit = docs.find((d) => d.doc === c.doc && d.version === c.version && d.sha256 === c.sha256);
  if (!hit) throw new ApiError(400, "unknown_document", `Consent for ${String(c.doc)} does not match the ${scope} legal manifest`);
  return hit;
}

export function isScope(v: unknown): v is Scope {
  return v === "official" || v === "ce";
}

// ---- document texts -------------------------------------------------------------------------------------------

export const DOC_PARAM_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const LANG_PARAM_RE = /^[a-z]{2,3}(?:-[A-Z][A-Za-z]{1,3})?$/;
export const VERSION_PARAM_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

/**
 * GET /v1/legal/docs/:doc/:lang/:version → {doc, language, version, sha256, scope, text}. The text is served only if
 * SHA-256(text) equals the entry in the manifest currently served for its scope; otherwise 404 (never another text).
 */
export async function legalText(env: Env, doc: string, lang: string, version: string) {
  if (!DOC_PARAM_RE.test(doc) || !LANG_PARAM_RE.test(lang) || !VERSION_PARAM_RE.test(version) || version.includes("..")) {
    throw new ApiError(400, "invalid_body", "Invalid document, language or version");
  }
  const notFound = new ApiError(404, "not_found", "Document not found");
  const bundled = LEGAL_TEXTS.find((t) => t.doc === doc && t.language === lang && t.version === version);
  if (!bundled) throw notFound;
  const docs = await manifestDocs(env, bundled.scope);
  const entry = docs.find((d) => d.doc === doc && d.language === lang && d.version === version);
  if (!entry) throw notFound;
  const actual = await sha256Hex(bundled.text);
  if (actual !== entry.sha256) throw notFound;
  return { doc, language: lang, version, sha256: actual, scope: bundled.scope, status: entry.status, text: bundled.text };
}
