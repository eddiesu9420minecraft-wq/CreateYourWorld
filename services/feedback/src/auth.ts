// Principals: anonymous, account sessions (15-min access tokens bound to a device) and service tokens.
// Only SHA-256 digests of tokens are stored. Roles and badges are server-side only.
import { randomToken, sha256Hex } from "./crypto";
import type { Env } from "./env";
import { bootstrapMaintainers } from "./env";
import { ApiError } from "./http";
import { now } from "./ratelimit";
import type { ServiceRole, UserRole } from "./validate";

export const ACCESS_TTL = 15 * 60;
export const REFRESH_TTL = 30 * 24 * 3600;
export const STEP_UP_TTL = 600;
export const DELETED_NICKNAME = "已刪除的使用者";

export const ACCOUNT_ROLES = ["official_staff", "official_maintainer", "ce_reviewer", "ce_admin"] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];
export const BADGES = ["official", "ce_reviewer", "verified_developer"] as const;
export type Badge = (typeof BADGES)[number];

export interface UserRow {
  id: string;
  github_id: number | null;
  login: string;
  login_lc: string;
  avatar_url: string | null;
  github_created_at: number;
  created_at: number;
  email_norm: string | null;
  password_hash: string | null;
  email_verified_at: number | null;
  nickname: string | null;
  bio: string | null;
  homepage: string | null;
  github_login: string | null;
  totp_secret_enc: string | null;
  totp_enabled: number;
  totp_last_step: number;
  deleted_at: number | null;
}

export type Principal =
  | { kind: "anon" }
  | {
      kind: "user";
      user: UserRow;
      roles: Set<AccountRole>;
      /** feedback role on the official board (phase-1 semantics) */
      role: UserRole;
      banned: boolean;
      verified: boolean;
      tokenHash: string;
      deviceId: string | null;
    }
  | { kind: "service"; id: string; name: string; role: ServiceRole };

export type UserPrincipal = Extract<Principal, { kind: "user" }>;
export type ServicePrincipal = Extract<Principal, { kind: "service" }>;

const RANK: Record<UserRole, number> = { user: 0, developer: 1, maintainer: 2 };
export const atLeast = (role: UserRole, min: UserRole) => RANK[role] >= RANK[min];

export function officialRole(roles: Set<AccountRole>): UserRole {
  if (roles.has("official_maintainer")) return "maintainer";
  if (roles.has("official_staff")) return "developer";
  return "user";
}

export async function rolesOf(env: Env, userId: string): Promise<Set<AccountRole>> {
  const rows = await env.DB.prepare("SELECT role FROM account_roles WHERE user_id = ?").bind(userId).all<{ role: AccountRole }>();
  const roles = new Set(rows.results.map((r) => r.role));
  if (bootstrapMaintainers(env).has(userId)) {
    roles.add("official_maintainer");
  }
  return roles;
}

export async function badgesOf(env: Env, userId: string): Promise<Badge[]> {
  const rows = await env.DB.prepare("SELECT badge FROM account_badges WHERE user_id = ? ORDER BY badge").bind(userId).all<{ badge: Badge }>();
  const set = new Set(rows.results.map((r) => r.badge));
  const roles = await rolesOf(env, userId);
  if (roles.has("official_maintainer") || roles.has("official_staff")) set.add("official");
  if (roles.has("ce_reviewer")) set.add("ce_reviewer");
  return [...set].sort();
}

export async function isBanned(env: Env, userId: string): Promise<boolean> {
  return (await env.DB.prepare("SELECT 1 AS x FROM account_bans WHERE user_id = ?").bind(userId).first()) !== null;
}

export async function resolvePrincipal(env: Env, request: Request): Promise<Principal> {
  const header = request.headers.get("Authorization");
  if (header === null) return { kind: "anon" };
  const m = /^Bearer ([A-Za-z0-9_-]{20,128})$/.exec(header.trim());
  if (!m) throw new ApiError(401, "unauthenticated", "Malformed Authorization header");
  const hash = await sha256Hex(m[1]);
  const t = now();
  const s = await env.DB.prepare(
    `SELECT u.*, s.device_id AS s_device_id
       FROM sessions s JOIN users u ON u.id = s.user_id
       LEFT JOIN devices d ON d.id = s.device_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.deleted_at IS NULL
        AND (s.device_id IS NULL OR d.revoked_at IS NULL)`,
  )
    .bind(hash, t)
    .first<UserRow & { s_device_id: string | null }>();
  if (s) {
    const { s_device_id, ...user } = s;
    const roles = await rolesOf(env, user.id);
    return {
      kind: "user",
      user,
      roles,
      role: officialRole(roles),
      banned: await isBanned(env, user.id),
      verified: user.email_verified_at !== null,
      tokenHash: hash,
      deviceId: s_device_id,
    };
  }
  const svc = await env.DB.prepare("SELECT id, name, role FROM service_tokens WHERE token_hash = ? AND revoked_at IS NULL")
    .bind(hash)
    .first<{ id: string; name: string; role: ServiceRole }>();
  if (svc) return { kind: "service", id: svc.id, name: svc.name, role: svc.role };
  throw new ApiError(401, "unauthenticated", "Session expired or invalid");
}

// ---- guards -------------------------------------------------------------------------------------

/** A signed-in human (account session). Service tokens get 403 agent_forbidden. */
export function requireSession(p: Principal): UserPrincipal {
  if (p.kind === "anon") throw new ApiError(401, "unauthenticated", "Sign in first");
  if (p.kind === "service") throw new ApiError(403, "agent_forbidden", "Service tokens cannot do this");
  return p;
}

/** A signed-in, verified, non-banned human, for writes. `min` is the official-board role. */
export function requireWriter(p: Principal, min: UserRole = "user"): UserPrincipal {
  const u = requireSession(p);
  if (!u.verified) throw new ApiError(403, "email_unverified", "Verify your email address first");
  if (u.banned) throw new ApiError(403, "banned", "This account is banned");
  if (!atLeast(u.role, min)) throw new ApiError(403, "forbidden", `Requires role ${min}`);
  return u;
}

export function requireRole(p: Principal, ...anyOf: AccountRole[]): UserPrincipal {
  const u = requireWriter(p);
  if (!anyOf.some((r) => u.roles.has(r))) throw new ApiError(403, "forbidden", `Requires role ${anyOf.join(" or ")}`);
  return u;
}

export function requireAuthenticated(p: Principal): Exclude<Principal, { kind: "anon" }> {
  if (p.kind === "anon") throw new ApiError(401, "unauthenticated", "Sign in first");
  return p;
}

export const isDevPlus = (p: Principal) => p.kind === "user" && atLeast(p.role, "developer");

// ---- sessions, devices, refresh tokens ------------------------------------------------------------

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  device_id: string;
}

async function insertPair(env: Env, userId: string, deviceId: string): Promise<TokenPair> {
  const access = randomToken();
  const refresh = randomToken();
  const t = now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?").bind(userId, t),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, device_id) VALUES (?, ?, ?, ?, ?)").bind(
      await sha256Hex(access),
      userId,
      t,
      t + ACCESS_TTL,
      deviceId,
    ),
    env.DB.prepare("INSERT INTO refresh_tokens (token_hash, device_id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").bind(
      await sha256Hex(refresh),
      deviceId,
      userId,
      t,
      t + REFRESH_TTL,
    ),
    env.DB.prepare("UPDATE devices SET last_used_at = ? WHERE id = ?").bind(t, deviceId),
  ]);
  return { access_token: access, refresh_token: refresh, expires_in: ACCESS_TTL, device_id: deviceId };
}

export async function newDeviceSession(env: Env, userId: string, name: string, platform: string): Promise<TokenPair> {
  const id = crypto.randomUUID();
  const t = now();
  await env.DB.prepare("INSERT INTO devices (id, user_id, name, platform, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, userId, name.slice(0, 80) || "device", platform.slice(0, 40) || "unknown", t, t)
    .run();
  return insertPair(env, userId, id);
}

export async function revokeDevice(env: Env, deviceId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").bind(now(), deviceId),
    env.DB.prepare("DELETE FROM sessions WHERE device_id = ?").bind(deviceId),
    env.DB.prepare("DELETE FROM refresh_tokens WHERE device_id = ?").bind(deviceId),
    env.DB.prepare("DELETE FROM step_up_tokens WHERE device_id = ?").bind(deviceId),
  ]);
}

export async function revokeAllDevices(env: Env, userId: string, exceptDeviceId: string | null = null): Promise<void> {
  const rows = await env.DB.prepare("SELECT id FROM devices WHERE user_id = ? AND revoked_at IS NULL").bind(userId).all<{ id: string }>();
  for (const r of rows.results) if (r.id !== exceptDeviceId) await revokeDevice(env, r.id);
  if (!exceptDeviceId) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId),
      env.DB.prepare("DELETE FROM step_up_tokens WHERE user_id = ?").bind(userId),
    ]);
  }
}

/** Rotates a refresh token. Presenting an already-rotated token revokes that device (reuse detection). */
export async function rotateRefresh(env: Env, refreshToken: string): Promise<TokenPair & { user_id: string }> {
  const hash = await sha256Hex(refreshToken);
  const t = now();
  const claimed = await env.DB.prepare(
    "UPDATE refresh_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING device_id, user_id",
  )
    .bind(t, hash, t)
    .first<{ device_id: string; user_id: string }>();
  if (!claimed) {
    const old = await env.DB.prepare("SELECT device_id, used_at FROM refresh_tokens WHERE token_hash = ?")
      .bind(hash)
      .first<{ device_id: string; used_at: number | null }>();
    if (old && old.used_at !== null) {
      await revokeDevice(env, old.device_id);
      throw new ApiError(401, "refresh_reused", "Refresh token reuse detected; this device was signed out");
    }
    throw new ApiError(401, "unauthenticated", "Refresh token invalid or expired");
  }
  const dev = await env.DB.prepare(
    "SELECT d.revoked_at, u.deleted_at FROM devices d JOIN users u ON u.id = d.user_id WHERE d.id = ?",
  )
    .bind(claimed.device_id)
    .first<{ revoked_at: number | null; deleted_at: number | null }>();
  if (!dev || dev.revoked_at !== null || dev.deleted_at !== null) throw new ApiError(401, "unauthenticated", "Device signed out");
  return { ...(await insertPair(env, claimed.user_id, claimed.device_id)), user_id: claimed.user_id };
}

// ---- step-up -------------------------------------------------------------------------------------

export async function createStepUp(env: Env, userId: string, deviceId: string | null): Promise<string> {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO step_up_tokens (token_hash, user_id, device_id, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), userId, deviceId, now() + STEP_UP_TTL)
    .run();
  return token;
}

/** Requires a valid `X-Step-Up` token of this user (10 min, from POST /v1/account/reauth). */
export async function requireStepUp(env: Env, request: Request, p: UserPrincipal): Promise<void> {
  const v = request.headers.get("X-Step-Up");
  if (!v || !/^[A-Za-z0-9_-]{20,128}$/.test(v)) throw new ApiError(403, "step_up_required", "Confirm your password first (X-Step-Up)");
  const row = await env.DB.prepare("SELECT user_id FROM step_up_tokens WHERE token_hash = ? AND expires_at > ?")
    .bind(await sha256Hex(v), now())
    .first<{ user_id: string }>();
  if (!row || row.user_id !== p.user.id) throw new ApiError(403, "step_up_required", "Step-up token invalid or expired");
}

// ---- users ---------------------------------------------------------------------------------------

export async function getUser(env: Env, id: string): Promise<UserRow | null> {
  return env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>();
}

export const displayName = (u: Pick<UserRow, "nickname" | "login" | "deleted_at">) =>
  u.deleted_at ? DELETED_NICKNAME : (u.nickname ?? u.login);
