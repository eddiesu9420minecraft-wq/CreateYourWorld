// Worker bindings and configuration.

export interface Env {
  DB: D1Database;
  ATTACHMENTS: R2Bucket;
  ENVIRONMENT: string;
  /** Public base URL of this Worker (used in mails and the human-check URL); defaults to the request origin. */
  PUBLIC_BASE_URL?: string;
  GITHUB_OAUTH_CLIENT_ID: string;
  GITHUB_BOT_LOGIN?: string;
  /** Comma separated account ids (ULIDs) that are always official maintainers. */
  OFFICIAL_MAINTAINER_USER_IDS?: string;
  PRODUCTS: string;
  TURNSTILE_SITE_KEY?: string;
  MAIL_FROM?: string;
  /** {"manifest":"<exact string>","signature":"<minisign by the Pikara key>"} — pre-signed OFFLINE by the Owner */
  LEGAL_MANIFEST_OFFICIAL_SIGNED?: string;
  /** optional Pikara public key (minisign); when set, a manifest whose signature doesn't verify is refused */
  OFFICIAL_LEGAL_PUBLIC_KEY?: string;
  /** JSON array of CE entries {doc, version, language?, sha256, status, effective_at?} (signed online, short-term key) */
  LEGAL_MANIFEST_CE?: string;
  /** {"cert":"<json>","signature":"<minisign by the CE ROOT>"} — issued OFFLINE by the Owner */
  CE_SIGNING_CERT?: string;
  /** {"list":"<json>","signature":"<minisign by the CE ROOT>"} — issued OFFLINE by the Owner */
  CE_REVOCATIONS?: string;
  // ---- secrets (documented only) ----
  GITHUB_TOKEN?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  RESEND_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  IP_HASH_SECRET?: string;
  TOTP_ENCRYPTION_KEY?: string;
  /**
   * Short-term CE signing key (unencrypted minisign secret key), certified by CE_SIGNING_CERT. Rotatable and revocable.
   * No root private key (Pikara or CE root) is ever given to the Worker.
   */
  CE_SIGNING_KEY?: string;
}

export interface Product {
  id: string;
  name: string;
  /** `owner/name`, or null for an official product without a public repository yet (feedback only; no GitHub
   * sync, tasks or release records until it has one). */
  repo: string | null;
}

const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

export function products(env: Env): Record<string, Product> {
  let raw: unknown;
  try {
    raw = JSON.parse(env.PRODUCTS || "{}");
  } catch {
    throw new Error("PRODUCTS is not valid JSON");
  }
  const out: Record<string, Product> = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "object" || v === null) continue;
    const { name, repo } = v as { name?: unknown; repo?: unknown };
    if (repo !== null && (typeof repo !== "string" || !REPO_RE.test(repo))) continue;
    out[id] = { id, name: typeof name === "string" && name ? name : id, repo: repo as string | null };
  }
  return out;
}

export function bootstrapMaintainers(env: Env): Set<string> {
  return new Set(
    (env.OFFICIAL_MAINTAINER_USER_IDS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export const isDevelopment = (env: Env) => env.ENVIRONMENT === "development";
