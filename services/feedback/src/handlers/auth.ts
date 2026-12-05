// Development shortcuts (ENVIRONMENT = "development" only, 404 otherwise) and phase-1 compatibility aliases.
import { meView } from "../accounts";
import { ACCOUNT_ROLES, createStepUp, getUser, newDeviceSession, type AccountRole, type UserRow } from "../auth";
import { bootstrapMaintainers, isDevelopment } from "../env";
import { ApiError, json, readJson } from "../http";
import { hashPassword } from "../password";
import { hit, now } from "../ratelimit";
import type { Ctx } from "../router";
import { ulid, ULID_RE } from "../ulid";
import { normalizeText } from "../validate";

const DEV_ROLE_MAP: Record<string, AccountRole[]> = {
  user: [],
  developer: ["official_staff"],
  maintainer: ["official_maintainer"],
  official_staff: ["official_staff"],
  official_maintainer: ["official_maintainer"],
  ce_reviewer: ["ce_reviewer"],
  ce_admin: ["ce_admin"],
};

/**
 * POST /v1/auth/dev {login, role?, roles?[], email?, password?, user_id?, github_login?, github_id?,
 * github_created_at?, unverified?} → same body as a login, plus `session` (= access_token) and `step_up_token`.
 * Creates (or updates) a verified account; the default email is <login>@example.test.
 */
export async function devLogin(c: Ctx) {
  if (!isDevelopment(c.env)) throw new ApiError(404, "not_found", "Not found");
  await hit(c.env.DB, "auth", `ip:${c.ipKey}`);
  const body = await readJson(c.request);
  const login = typeof body.login === "string" ? normalizeText(body.login).slice(0, 40) : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(login)) throw new ApiError(400, "invalid_body", "login must be 1-40 of A-Z a-z 0-9 . _ -");
  const roleNames = [...(typeof body.role === "string" ? [body.role] : []), ...(Array.isArray(body.roles) ? body.roles : [])];
  const roles = new Set<AccountRole>();
  for (const r of roleNames) {
    const mapped = typeof r === "string" ? DEV_ROLE_MAP[r] : undefined;
    if (!mapped) throw new ApiError(400, "invalid_body", `unknown role ${String(r)}`);
    mapped.forEach((x) => roles.add(x));
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : `${login.toLowerCase()}@example.test`;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "invalid_body", "bad email");
  const t = now();
  let u = await c.env.DB.prepare("SELECT * FROM users WHERE email_norm = ?").bind(email).first<UserRow>();
  if (!u) {
    const id = typeof body.user_id === "string" && ULID_RE.test(body.user_id) ? body.user_id : ulid();
    await c.env.DB.prepare(
      `INSERT INTO users (id, github_id, login, login_lc, avatar_url, github_created_at, created_at, updated_at, email_norm, nickname, email_verified_at)
       VALUES (?, NULL, ?, ?, NULL, 0, ?, ?, ?, ?, ?)`,
    )
      .bind(id, login, `id:${id.toLowerCase()}`, t, t, email, login, body.unverified === true ? null : t)
      .run();
    u = (await getUser(c.env, id))!;
  }
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  if (typeof body.password === "string") {
    sets.push("password_hash = ?");
    args.push(hashPassword(body.password));
  }
  if (typeof body.github_login === "string") {
    sets.push("github_login = ?", "github_id = ?");
    args.push(body.github_login, typeof body.github_id === "number" ? body.github_id : Math.floor(Math.random() * 1e9) + 1e9);
  }
  if (typeof body.github_created_at === "number" && Number.isInteger(body.github_created_at)) {
    sets.push("github_created_at = ?");
    args.push(body.github_created_at);
  }
  if (sets.length) await c.env.DB.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).bind(...args, u.id).run();
  if (!bootstrapMaintainers(c.env).has(u.id)) {
    await c.env.DB.prepare("DELETE FROM account_roles WHERE user_id = ?").bind(u.id).run();
  }
  for (const r of roles) {
    if (!(ACCOUNT_ROLES as readonly string[]).includes(r)) continue;
    await c.env.DB.prepare("INSERT OR IGNORE INTO account_roles (user_id, role, granted_by, granted_at) VALUES (?, ?, 'dev-auth', ?)")
      .bind(u.id, r, t)
      .run();
  }
  u = (await getUser(c.env, u.id))!;
  const pair = await newDeviceSession(c.env, u.id, "dev", "dev");
  return json({
    ...pair,
    user: await meView(c.env, u),
    session: pair.access_token,
    expires_at: t + pair.expires_in,
    step_up_token: await createStepUp(c.env, u.id, pair.device_id),
  });
}

/** GET /v1/dev/mailbox?to=<address> — development only. */
export async function devMailbox(c: Ctx) {
  if (!isDevelopment(c.env)) throw new ApiError(404, "not_found", "Not found");
  const to = c.url.searchParams.get("to");
  const rows = to
    ? await c.env.DB.prepare("SELECT id, to_addr AS \"to\", subject, body, created_at FROM dev_mailbox WHERE to_addr = ? ORDER BY created_at DESC, rowid DESC LIMIT 100")
        .bind(to.trim().toLowerCase())
        .all()
    : await c.env.DB.prepare("SELECT id, to_addr AS \"to\", subject, body, created_at FROM dev_mailbox ORDER BY created_at DESC, rowid DESC LIMIT 100").all();
  return json({ items: rows.results });
}
