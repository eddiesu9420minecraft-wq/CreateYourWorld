// Account helpers: email normalisation, human checks, mail limits, TOTP secret encryption, private "me" view.
import { badgesOf, rolesOf, type UserRow } from "./auth";
import { sha256Hex } from "./crypto";
import type { Env } from "./env";
import { isDevelopment } from "./env";
import { ApiError } from "./http";
import { mails, sendMail, type Mail } from "./mail";
import { now, rateLimited, tryHit } from "./ratelimit";

const EMAIL_RE = /^[^\s@"<>()[\],;:\\]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,62})(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}))+$/;

/** trim + lower-case only (no provider-specific dot/plus stripping). */
export function normalizeEmail(v: unknown): string {
  if (typeof v !== "string") throw new ApiError(400, "invalid_body", "email must be a string");
  const e = v.trim().toLowerCase();
  if (e.length > 254 || !EMAIL_RE.test(e)) throw new ApiError(400, "invalid_body", "email is not a valid address");
  return e;
}

export const emailKey = async (email: string) => (await sha256Hex(`email:${email}`)).slice(0, 32);

/** Consumes a passed, unexpired, unused human check of `purpose`; 403 human_required otherwise. */
export async function consumeHuman(env: Env, id: unknown, purpose: "register" | "login" | "forgot"): Promise<void> {
  if (typeof id !== "string" || id.length > 64) throw new ApiError(403, "human_required", "Complete the human check first");
  const r = await env.DB.prepare(
    "UPDATE human_checks SET used_at = ? WHERE id = ? AND purpose = ? AND passed = 1 AND used_at IS NULL AND expires_at > ?",
  )
    .bind(now(), id, purpose, now())
    .run();
  if (!r.meta.changes) throw new ApiError(403, "human_required", "Complete the human check first");
}

/**
 * Sends a mail within the mail.send limits. Per-address limits are applied silently (no account enumeration);
 * the per-IP limit answers 429.
 */
export async function sendLimitedMail(env: Env, ipH: string, mail: Mail): Promise<boolean> {
  const ip = await tryHit(env.DB, "mail.send.ip", `ip:${ipH}`);
  if (!ip.allowed) throw rateLimited("mail.send.ip", ip.retryAfter);
  const key = `email:${await emailKey(mail.to)}`;
  const h = await tryHit(env.DB, "mail.send.address.hour", key);
  const d = await tryHit(env.DB, "mail.send.address.day", key);
  if (!h.allowed || !d.allowed) return false;
  try {
    await sendMail(env, mail);
    return true;
  } catch (e) {
    console.error("mail send failed", e instanceof Error ? e.message.slice(0, 80) : "error");
    return false;
  }
}

export { mails };

// ---- TOTP secret at rest: AES-GCM with a key derived from TOTP_ENCRYPTION_KEY -------------------------

async function totpKey(env: Env): Promise<CryptoKey> {
  const secret = env.TOTP_ENCRYPTION_KEY || (isDevelopment(env) ? "development-only-totp-key" : "");
  if (!secret) throw new Error("TOTP_ENCRYPTION_KEY is not configured");
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`cyw-totp:${secret}`));
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(env: Env, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await totpKey(env), new TextEncoder().encode(plain)));
  const all = new Uint8Array(iv.length + ct.length);
  all.set(iv);
  all.set(ct, iv.length);
  return btoa(String.fromCharCode(...all));
}

export async function decryptSecret(env: Env, enc: string): Promise<string> {
  const all = Uint8Array.from(atob(enc), (c) => c.charCodeAt(0));
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, await totpKey(env), all.slice(12));
  return new TextDecoder().decode(pt);
}

// ---- private views -------------------------------------------------------------------------------------

export async function developerOf(env: Env, userId: string) {
  const d = await env.DB.prepare("SELECT id, namespace, display_name, created_at FROM developers WHERE user_id = ?")
    .bind(userId)
    .first<{ id: string; namespace: string; display_name: string; created_at: number }>();
  if (!d) return null;
  const key = await env.DB.prepare(
    "SELECT key_id, status FROM developer_keys WHERE developer_id = ? AND status IN ('approved', 'pending_review') ORDER BY created_at DESC",
  )
    .bind(d.id)
    .all<{ key_id: string; status: string }>();
  const approved = key.results.find((k) => k.status === "approved") ?? null;
  const pending = key.results.find((k) => k.status === "pending_review") ?? null;
  return {
    developer_id: d.id,
    namespace: d.namespace,
    display_name: d.display_name,
    key: { approved: approved?.key_id ?? null, pending: pending?.key_id ?? null },
    created_at: d.created_at,
  };
}

/** Private account view for GET /v1/account/me and login responses. */
export async function meView(env: Env, u: UserRow) {
  const [roles, badges, developer] = await Promise.all([rolesOf(env, u.id), badgesOf(env, u.id), developerOf(env, u.id)]);
  return {
    user_id: u.id,
    nickname: u.nickname ?? u.login,
    email: u.email_norm,
    email_verified: u.email_verified_at !== null,
    twofa: !!u.totp_enabled,
    roles: [...roles].sort(),
    badges,
    avatar_url: u.avatar_url,
    bio: u.bio,
    homepage: u.homepage,
    developer,
    github: u.github_id !== null ? { github_id: u.github_id, login: u.github_login } : null,
    created_at: u.created_at,
  };
}

/** Public profile: never email, IP or login data. */
export async function publicProfile(env: Env, u: UserRow) {
  if (u.deleted_at) {
    return { user_id: u.id, nickname: "已刪除的使用者", avatar_url: null, bio: null, homepage: null, badges: [], developer: null };
  }
  const badges = await badgesOf(env, u.id);
  const d = await env.DB.prepare("SELECT namespace FROM developers WHERE user_id = ?").bind(u.id).first<{ namespace: string }>();
  return {
    user_id: u.id,
    nickname: u.nickname ?? u.login,
    avatar_url: u.avatar_url,
    bio: u.bio,
    homepage: u.homepage,
    badges,
    developer: d ? { namespace: d.namespace, verified: badges.includes("verified_developer") } : null,
  };
}

export function httpsUrl(v: unknown, field: string, max = 300): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.length > max) throw new ApiError(400, "invalid_body", `${field} must be an https URL`);
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new ApiError(400, "invalid_body", `${field} must be an https URL`);
  }
  if (u.protocol !== "https:" || u.username || u.password) throw new ApiError(400, "invalid_body", `${field} must be an https URL`);
  return u.toString();
}

export function randomCode(len: number, alphabet = "abcdefghijkmnpqrstuvwxyz23456789"): string {
  const b = crypto.getRandomValues(new Uint8Array(len));
  let s = "";
  for (const x of b) s += alphabet[x % alphabet.length];
  return s;
}
