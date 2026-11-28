// Legal manifest (ACCOUNT_CE.md §4). The server only knows (doc, version, sha256, status) entries from config
// (LEGAL_MANIFEST_OFFICIAL / LEGAL_MANIFEST_CE) and signs the manifest with minisign
// (official → OFFICIAL_LEGAL_SIGNING_KEY, ce → CE_ROOT_SIGNING_KEY). An empty key → unsigned (client: untrusted).
// `status: "effective"` comes only from that Owner-maintained config; code never sets it.
import type { Env } from "./env";
import { isDevelopment } from "./env";
import { ApiError } from "./http";
import { loadSigningKey, sign } from "./minisign";

export type Scope = "official" | "ce";
export const LEGAL_DOCS = ["terms", "privacy", "community", "developer", "publishing"] as const;

export interface LegalDoc {
  doc: string;
  version: string;
  language: string;
  sha256: string;
  status: "draft" | "effective";
  effective_at: number | null;
}

function parseEntries(raw: string | undefined): LegalDoc[] | null {
  if (!raw || !raw.trim()) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new Error("legal manifest config is not valid JSON");
  }
  const arr = Array.isArray(v) ? v : Array.isArray((v as { docs?: unknown })?.docs) ? (v as { docs: unknown[] }).docs : null;
  if (!arr) throw new Error("legal manifest config must be an array of entries");
  return arr.map((e) => {
    const o = e as Record<string, unknown>;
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
  });
}

/** Development fallback when no manifest is configured: drafts, version "dev", sha256 = SHA-256("dev:<doc>"). */
async function devFallback(scope: Scope): Promise<LegalDoc[]> {
  const docs = scope === "official" ? ["terms", "privacy"] : ["terms", "privacy", "community", "developer", "publishing"];
  const out: LegalDoc[] = [];
  for (const doc of docs) {
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`dev:${doc}`)));
    out.push({ doc, version: "dev", language: "zh-TW", sha256: [...d].map((b) => b.toString(16).padStart(2, "0")).join(""), status: "draft", effective_at: null });
  }
  return out;
}

export async function manifestDocs(env: Env, scope: Scope): Promise<LegalDoc[]> {
  const configured = parseEntries(scope === "official" ? env.LEGAL_MANIFEST_OFFICIAL : env.LEGAL_MANIFEST_CE);
  if (configured) return configured;
  return isDevelopment(env) ? devFallback(scope) : [];
}

export async function signedManifest(env: Env, scope: Scope): Promise<{ manifest: string; signature: string | null }> {
  const docs = await manifestDocs(env, scope);
  const manifest = JSON.stringify({ version: 1, scope, docs });
  const key = loadSigningKey(scope === "official" ? env.OFFICIAL_LEGAL_SIGNING_KEY : env.CE_ROOT_SIGNING_KEY);
  if (!key) return { manifest, signature: null };
  const signature = await sign(new TextEncoder().encode(manifest), key, `file:legal-manifest-${scope}.json\tscope:${scope}`, `cyw legal manifest (${scope})`);
  return { manifest, signature };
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
