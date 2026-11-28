// Administration: service tokens, roles and badges (server-side only), bans, abuse view, limits, unblock, audit.
// Every write needs step-up and is written to the hash-chained audit_log.
import { ACCOUNT_ROLES, BADGES, badgesOf, requireRole, requireStepUp, requireWriter, rolesOf, type AccountRole, type Badge, type UserPrincipal } from "../auth";
import { audit, verifyChain, type AuditRow } from "../audit";
import { randomToken, sha256Hex } from "../crypto";
import { bootstrapMaintainers } from "../env";
import { ApiError, json, noContent, readJson } from "../http";
import { loadUsers } from "../model";
import { BUCKETS, now, type Bucket } from "../ratelimit";
import type { Ctx } from "../router";
import { optionalString, requireEnum, requireString, SERVICE_ROLES, USER_ROLES } from "../validate";

async function maintainerStepUp(c: Ctx): Promise<UserPrincipal> {
  const p = requireWriter(c.principal, "maintainer");
  await requireStepUp(c.env, c.request, p);
  return p;
}

async function requireTarget(c: Ctx, id: string) {
  const u = await c.env.DB.prepare("SELECT id FROM users WHERE id = ? AND deleted_at IS NULL").bind(id).first<{ id: string }>();
  if (!u) throw new ApiError(404, "not_found", "User not found");
  return u;
}

// ---- service tokens ---------------------------------------------------------------------------------------

export async function createToken(c: Ctx) {
  const p = await maintainerStepUp(c);
  const body = await readJson(c.request);
  const name = requireString(body, "name", 1, 100);
  const role = requireEnum(body.role, SERVICE_ROLES, "role");
  const token = randomToken();
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO service_tokens (id, name, role, token_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, name, role, await sha256Hex(token), p.user.id, now())
    .run();
  await audit(c.env, p.user.id, "admin.token.create", id, { name, role });
  return json({ token, id }, 201); // shown once; only the SHA-256 is stored
}

export async function listTokens(c: Ctx) {
  requireWriter(c.principal, "maintainer");
  const rows = await c.env.DB.prepare(
    "SELECT id, name, role, created_at, revoked_at, created_by FROM service_tokens ORDER BY created_at DESC",
  ).all<{ id: string; name: string; role: string; created_at: number; revoked_at: number | null; created_by: string }>();
  return json({
    items: rows.results.map((r) => ({ id: r.id, name: r.name, role: r.role, created_by: r.created_by, created_at: r.created_at, revoked: r.revoked_at !== null })),
  });
}

export async function revokeToken(c: Ctx) {
  const p = await maintainerStepUp(c);
  const r = await c.env.DB.prepare("UPDATE service_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(now(), c.params.id).run();
  if (!r.meta.changes) throw new ApiError(404, "not_found", "Token not found");
  await audit(c.env, p.user.id, "admin.token.revoke", c.params.id, {});
  return noContent();
}

// ---- roles / badges ---------------------------------------------------------------------------------------

async function setRoles(c: Ctx, actor: UserPrincipal, userId: string, roles: AccountRole[]) {
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM account_roles WHERE user_id = ?").bind(userId),
    ...roles.map((r) => c.env.DB.prepare("INSERT INTO account_roles (user_id, role, granted_by, granted_at) VALUES (?, ?, ?, ?)").bind(userId, r, actor.user.id, t)),
  ]);
  await audit(c.env, actor.user.id, "admin.roles.set", userId, { roles });
}

/** PUT /v1/admin/users/:user_id/roles {roles:[...]} — official maintainers; ce_admin may only toggle ce_reviewer. */
export async function putRoles(c: Ctx) {
  const p = requireRole(c.principal, "official_maintainer", "ce_admin");
  await requireStepUp(c.env, c.request, p);
  const target = await requireTarget(c, c.params.user_id);
  const body = await readJson(c.request);
  if (!Array.isArray(body.roles) || !body.roles.every((r) => (ACCOUNT_ROLES as readonly unknown[]).includes(r))) {
    throw new ApiError(400, "invalid_body", `roles must be a subset of ${ACCOUNT_ROLES.join(", ")}`);
  }
  const wanted = [...new Set(body.roles as AccountRole[])];
  const current = await rolesOf(c.env, target.id);
  if (!p.roles.has("official_maintainer")) {
    const changed = ACCOUNT_ROLES.filter((r) => current.has(r) !== wanted.includes(r));
    if (changed.some((r) => r !== "ce_reviewer")) throw new ApiError(403, "forbidden", "ce_admin can only grant or remove ce_reviewer");
  }
  if (bootstrapMaintainers(c.env).has(target.id) && !wanted.includes("official_maintainer")) {
    wanted.push("official_maintainer"); // bootstrap maintainers can't be demoted here
  }
  await setRoles(c, p, target.id, wanted.filter((r) => !(bootstrapMaintainers(c.env).has(target.id) && r === "official_maintainer")));
  return json({ user_id: target.id, roles: [...(await rolesOf(c.env, target.id))].sort() });
}

/** Phase-1 endpoint: PUT /v1/admin/roles/:user_id {role: user|developer|maintainer} (official roles only). */
export async function putRoleLegacy(c: Ctx) {
  const p = await maintainerStepUp(c);
  const target = await requireTarget(c, c.params.login);
  const body = await readJson(c.request);
  const role = requireEnum(body.role, USER_ROLES, "role");
  if (bootstrapMaintainers(c.env).has(target.id) && role !== "maintainer") {
    throw new ApiError(403, "forbidden", "Bootstrap maintainers (OFFICIAL_MAINTAINER_USER_IDS) cannot be demoted here");
  }
  const current = [...(await rolesOf(c.env, target.id))].filter((r) => r !== "official_staff" && r !== "official_maintainer");
  const add: AccountRole[] = role === "developer" ? ["official_staff"] : role === "maintainer" ? ["official_maintainer"] : [];
  await setRoles(c, p, target.id, [...current, ...add].filter((r) => !(bootstrapMaintainers(c.env).has(target.id) && r === "official_maintainer")));
  const view = (await loadUsers(c.env, [target.id])).get(target.id)!;
  return json({ user: view });
}

export async function putBadges(c: Ctx) {
  const p = requireRole(c.principal, "official_maintainer", "ce_admin");
  await requireStepUp(c.env, c.request, p);
  const target = await requireTarget(c, c.params.user_id);
  const body = await readJson(c.request);
  const settable: Badge[] = ["ce_reviewer", "verified_developer", "official"];
  if (!Array.isArray(body.badges) || !body.badges.every((b) => (BADGES as readonly unknown[]).includes(b))) {
    throw new ApiError(400, "invalid_body", `badges must be a subset of ${BADGES.join(", ")}`);
  }
  const wanted = [...new Set(body.badges as Badge[])].filter((b) => settable.includes(b));
  if (!p.roles.has("official_maintainer") && wanted.includes("official")) throw new ApiError(403, "forbidden", "Only official maintainers grant the official badge");
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM account_badges WHERE user_id = ?").bind(target.id),
    ...wanted.map((b) => c.env.DB.prepare("INSERT INTO account_badges (user_id, badge, granted_by, granted_at) VALUES (?, ?, ?, ?)").bind(target.id, b, p.user.id, t)),
  ]);
  await audit(c.env, p.user.id, "admin.badges.set", target.id, { badges: wanted });
  return json({ user_id: target.id, badges: await badgesOf(c.env, target.id) });
}

// ---- bans -------------------------------------------------------------------------------------------------

export async function ban(c: Ctx) {
  const p = await maintainerStepUp(c);
  const target = await requireTarget(c, c.params.login);
  if (bootstrapMaintainers(c.env).has(target.id) || target.id === p.user.id) throw new ApiError(403, "forbidden", "This account cannot be banned");
  const body = await readJson(c.request);
  const reason = optionalString(body, "reason", 500, { multiline: true }) ?? "";
  await c.env.DB.prepare(
    "INSERT INTO account_bans (user_id, reason, banned_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET reason = excluded.reason, banned_by = excluded.banned_by",
  )
    .bind(target.id, reason, p.user.id, now())
    .run();
  await audit(c.env, p.user.id, "admin.ban", target.id, { reason });
  return json({ user_id: target.id, banned: true });
}

export async function unban(c: Ctx) {
  const p = await maintainerStepUp(c);
  await c.env.DB.prepare("DELETE FROM account_bans WHERE user_id = ?").bind(c.params.login).run();
  await audit(c.env, p.user.id, "admin.unban", c.params.login, {});
  return json({ user_id: c.params.login, banned: false });
}

// ---- abuse / limits -----------------------------------------------------------------------------------------

/** Recent limiter activity, aggregated. Keys only contain ip_h / hashed emails / ids — never a raw IP. */
export async function abuse(c: Ctx) {
  const p = requireWriter(c.principal, "maintainer");
  await requireStepUp(c.env, c.request, p);
  const since = now() - 48 * 3600;
  const blocks = await c.env.DB.prepare("SELECT bucket, SUM(blocked) AS blocked FROM limiter_blocks WHERE hour >= ? GROUP BY bucket ORDER BY blocked DESC").bind(since).all();
  const hot = await c.env.DB.prepare(
    "SELECT key, count, window_start, expires_at FROM rate_limits WHERE expires_at > ? ORDER BY count DESC LIMIT 50",
  )
    .bind(now())
    .all<{ key: string; count: number; window_start: number; expires_at: number }>();
  const logins = await c.env.DB.prepare(
    "SELECT account_key, ip_h, fails, last_fail_at FROM login_failures WHERE expires_at > ? ORDER BY fails DESC LIMIT 50",
  )
    .bind(now())
    .all();
  return json({
    blocked_by_bucket: blocks.results,
    top_counters: hot.results.map((r) => {
      const [bucket, window, ...rest] = r.key.split(":");
      return { bucket, window_s: Number(window), key: rest.join(":"), count: r.count, expires_at: r.expires_at };
    }),
    login_failures: logins.results,
  });
}

function requireBucket(name: string): Bucket {
  if (!Object.hasOwn(BUCKETS, name)) throw new ApiError(404, "not_found", "Unknown bucket");
  return name as Bucket;
}

export async function putLimit(c: Ctx) {
  const p = await maintainerStepUp(c);
  const bucket = requireBucket(c.params.bucket);
  const body = await readJson(c.request);
  const limit = body.limit;
  const window = body.window_s;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 1_000_000) throw new ApiError(400, "invalid_body", "limit must be 1..1000000");
  if (typeof window !== "number" || !Number.isInteger(window) || window < 1 || window > 48 * 3600) {
    throw new ApiError(400, "invalid_body", "window_s must be 1..172800 (limiter rows expire within 48 h)");
  }
  await c.env.DB.prepare(
    "INSERT INTO limit_overrides (bucket, limit_value, window_s, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(bucket) DO UPDATE SET limit_value = excluded.limit_value, window_s = excluded.window_s, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
  )
    .bind(bucket, limit, window, p.user.id, now())
    .run();
  await audit(c.env, p.user.id, "admin.limit.put", bucket, { limit, window_s: window });
  return json({ bucket, limit, window_s: window });
}

/** DELETE /v1/admin/limits/:bucket/:key — unblock: `key` is the dimension part, e.g. "ip:<ip_h>" or "account:<id>". */
export async function unblock(c: Ctx) {
  const p = await maintainerStepUp(c);
  const bucket = c.params.bucket;
  const key = c.params.key;
  if (key.length > 200) throw new ApiError(400, "invalid_body", "key too long");
  let removed = 0;
  if (bucket === "login.fail") {
    const [kind, ...rest] = key.split(":");
    const value = rest.join(":");
    const r =
      kind === "account"
        ? await c.env.DB.prepare("DELETE FROM login_failures WHERE account_key = ?").bind(value).run()
        : kind === "ip"
          ? await c.env.DB.prepare("DELETE FROM login_failures WHERE ip_h = ?").bind(value).run()
          : null;
    if (!r) throw new ApiError(400, "invalid_body", "login.fail keys are account:<id> or ip:<ip_h>");
    removed = r.meta.changes ?? 0;
    const r2 = await c.env.DB.prepare("DELETE FROM rate_limits WHERE key LIKE ? ESCAPE '\\'")
      .bind(`login.account:%:${key.replace(/[\\%_]/g, (ch) => "\\" + ch)}`)
      .run();
    removed += r2.meta.changes ?? 0;
  } else {
    const b = requireBucket(bucket);
    const r = await c.env.DB.prepare("DELETE FROM rate_limits WHERE key LIKE ? ESCAPE '\\'")
      .bind(`${b.replace(/[\\%_]/g, (ch) => "\\" + ch)}:%:${key.replace(/[\\%_]/g, (ch) => "\\" + ch)}`)
      .run();
    removed = r.meta.changes ?? 0;
  }
  await audit(c.env, p.user.id, "admin.unblock", `${bucket}/${key}`, { removed });
  return json({ removed });
}

export async function auditLog(c: Ctx) {
  const p = requireWriter(c.principal, "maintainer");
  await requireStepUp(c.env, c.request, p);
  const rows = await c.env.DB.prepare("SELECT * FROM audit_log ORDER BY seq").all<AuditRow>();
  const broken = await verifyChain(rows.results);
  return json({
    items: rows.results.slice(-200).map((r) => ({ ...r, details: JSON.parse(r.details) })),
    chain_valid: broken === null,
    broken_at: broken,
  });
}
