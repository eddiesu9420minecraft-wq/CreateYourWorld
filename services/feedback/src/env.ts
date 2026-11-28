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
  /** JSON array of {doc, version, language?, sha256, status, effective_at?} */
  LEGAL_MANIFEST_OFFICIAL?: string;
  LEGAL_MANIFEST_CE?: string;
  // ---- secrets (documented only) ----
  GITHUB_TOKEN?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  RESEND_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  IP_HASH_SECRET?: string;
  TOTP_ENCRYPTION_KEY?: string;
  /** minisign secret key (unencrypted); empty → the official legal manifest is served unsigned */
  OFFICIAL_LEGAL_SIGNING_KEY?: string;
  /** minisign secret key (unencrypted) of the CE root; signs the CE index and the CE legal manifest */
  CE_ROOT_SIGNING_KEY?: string;
}

export interface Product {
  id: string;
  name: string;
  repo: string;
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
    if (typeof repo !== "string" || !REPO_RE.test(repo)) continue;
    out[id] = { id, name: typeof name === "string" && name ? name : id, repo };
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
