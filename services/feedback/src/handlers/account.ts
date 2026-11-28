// Accounts (ACCOUNT_CE.md §1): register, verify, login (+2FA), refresh rotation, devices, password reset/change,
// TOTP, step-up, profile, public profile, export, deletion, CLI device login, optional GitHub link/login, consents.
import {
  consumeHuman,
  decryptSecret,
  developerOf,
  emailKey,
  encryptSecret,
  httpsUrl,
  mails,
  meView,
  normalizeEmail,
  publicProfile,
  randomCode,
  sendLimitedMail,
} from "../accounts";
import {
  createStepUp,
  DELETED_NICKNAME,
  getUser,
  newDeviceSession,
  requireSession,
  requireStepUp,
  revokeAllDevices,
  revokeDevice,
  rotateRefresh,
  type UserPrincipal,
  type UserRow,
} from "../auth";
import { audit } from "../audit";
import { randomToken, sha256Hex } from "../crypto";
import * as gh from "../github";
import { ApiError, json, noContent, readJson } from "../http";
import { isScope, manifestDocs, requireManifestEntry } from "../legal";
import { checkPasswordPolicy, hashPassword, verifyPassword } from "../password";
import {
  clearLoginFailures,
  hit,
  loginCooldown,
  now,
  attemptFailed,
  attemptGuard,
  peek,
  rateLimited,
  recordLoginFailure,
  tryHit,
} from "../ratelimit";
import type { Ctx } from "../router";
import { base32Decode, base32Encode, otpauthUri, verifyTotp } from "../totp";
import { ulid, ULID_RE } from "../ulid";
import { normalizeText, optionalString, requireString } from "../validate";

const VERIFY_TTL = 24 * 3600;
const RESET_TTL = 3600;
const MFA_TTL = 300;

const origin = (c: Ctx) => c.url.origin;

function str(body: Record<string, unknown>, field: string, max: number, def = ""): string {
  const v = body[field];
  if (v === undefined || v === null) return def;
  if (typeof v !== "string") throw new ApiError(400, "invalid_body", `${field} must be a string`);
  return normalizeText(v).slice(0, max);
}

async function issueEmailToken(c: Ctx, userId: string, purpose: "verify" | "reset"): Promise<string> {
  const token = randomToken();
  const t = now();
  await c.env.DB.prepare("INSERT INTO email_tokens (token_hash, user_id, purpose, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await sha256Hex(token), userId, purpose, t, t + (purpose === "verify" ? VERIFY_TTL : RESET_TTL))
    .run();
  return token;
}

async function consumeEmailToken(c: Ctx, token: unknown, purpose: "verify" | "reset"): Promise<string> {
  const subject = `ip:${c.ipKey}`;
  await attemptGuard(c.env.DB, "verify.attempt", subject);
  const r =
    typeof token === "string" && /^[A-Za-z0-9_-]{20,128}$/.test(token)
      ? await c.env.DB.prepare(
          "UPDATE email_tokens SET used_at = ? WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id",
        )
          .bind(now(), await sha256Hex(token), purpose, now())
          .first<{ user_id: string }>()
      : null;
  if (!r) {
    await attemptFailed(c.env.DB, "verify.attempt", subject);
    throw new ApiError(400, "invalid_token", "Invalid or expired code");
  }
  return r.user_id;
}

async function userByEmail(c: Ctx, email: string): Promise<UserRow | null> {
  return c.env.DB.prepare("SELECT * FROM users WHERE email_norm = ? AND deleted_at IS NULL").bind(email).first<UserRow>();
}

async function storeConsents(c: Ctx, userId: string, scope: "official" | "ce", list: unknown, required: string[]): Promise<void> {
  if (!Array.isArray(list) || list.length > 20) throw new ApiError(400, "consent_required", "consents must be an array");
  const seen = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  for (const raw of list) {
    const o = (raw ?? {}) as Record<string, unknown>;
    const entry = await requireManifestEntry(c.env, scope, o);
    const language = typeof o.language === "string" && o.language.length <= 20 ? o.language : entry.language;
    seen.add(entry.doc);
    stmts.push(
      c.env.DB.prepare(
        "INSERT INTO consents (id, user_id, scope, doc, version, sha256, language, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(crypto.randomUUID(), userId, scope, entry.doc, entry.version, entry.sha256, language, now()),
    );
  }
  for (const doc of required) {
    if (!seen.has(doc)) throw new ApiError(400, "consent_required", `Consent to ${doc} is required`);
  }
  if (stmts.length) await c.env.DB.batch(stmts);
}

/** Checks the consents before the account exists (register); returns the inserts to run afterwards. */
async function validateConsents(c: Ctx, list: unknown, required: string[]) {
  if (!Array.isArray(list) || list.length > 20) throw new ApiError(400, "consent_required", "consents must be an array");
  const out: { doc: string; version: string; sha256: string; language: string }[] = [];
  for (const raw of list) {
    const o = (raw ?? {}) as Record<string, unknown>;
    const entry = await requireManifestEntry(c.env, "official", o);
    out.push({ doc: entry.doc, version: entry.version, sha256: entry.sha256, language: typeof o.language === "string" ? o.language.slice(0, 20) : entry.language });
  }
  for (const doc of required) if (!out.some((x) => x.doc === doc)) throw new ApiError(400, "consent_required", `Consent to ${doc} is required`);
  return out;
}

// ---- register / verify ------------------------------------------------------------------------------

export async function register(c: Ctx) {
  const body = await readJson(c.request);
  const email = normalizeEmail(body.email);
  const password = checkPasswordPolicy(body.password);
  const nickname = requireString(body, "nickname", 1, 40);
  const consents = await validateConsents(c, body.consents, ["terms", "privacy"]);
  await consumeHuman(c.env, body.human_id, "register");
  // 3 sign-ups / 24 h per ip_h: slows, never bans
  const lim = await tryHit(c.env.DB, "signup.ip", `ip:${c.ipKey}`);
  if (!lim.allowed) throw rateLimited("signup.ip", lim.retryAfter);

  const existing = await c.env.DB.prepare("SELECT * FROM users WHERE email_norm = ?").bind(email).first<UserRow>();
  if (existing) {
    // no enumeration: same answer, the owner gets a notice (or a fresh verification mail if still unverified)
    if (existing.email_verified_at === null && !existing.deleted_at) {
      await sendLimitedMail(c.env, c.ipKey, mails.verify(c.env, origin(c), email, await issueEmailToken(c, existing.id, "verify")));
    } else {
      await sendLimitedMail(c.env, c.ipKey, mails.alreadyRegistered(email));
    }
    return json({ status: "check_email" }, 202);
  }
  const id = ulid();
  const t = now();
  const ins = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO users (id, github_id, login, login_lc, avatar_url, github_created_at, created_at, updated_at,
                                  email_norm, password_hash, nickname)
     VALUES (?, NULL, ?, ?, NULL, 0, ?, ?, ?, ?, ?)`,
  )
    .bind(id, nickname, `id:${id.toLowerCase()}`, t, t, email, hashPassword(password), nickname)
    .run();
  if (!ins.meta.changes) return json({ status: "check_email" }, 202); // lost a race on the same address
  await c.env.DB.batch(
    consents.map((x) =>
      c.env.DB.prepare(
        "INSERT INTO consents (id, user_id, scope, doc, version, sha256, language, created_at) VALUES (?, ?, 'official', ?, ?, ?, ?, ?)",
      ).bind(crypto.randomUUID(), id, x.doc, x.version, x.sha256, x.language, t),
    ),
  );
  await sendLimitedMail(c.env, c.ipKey, mails.verify(c.env, origin(c), email, await issueEmailToken(c, id, "verify")));
  return json({ status: "check_email" }, 202);
}

export async function verifyEmail(c: Ctx) {
  const token = c.request.method === "GET" ? c.url.searchParams.get("token") : (await readJson(c.request)).token;
  const userId = await consumeEmailToken(c, token, "verify");
  await c.env.DB.prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?")
    .bind(now(), now(), userId)
    .run();
  return json({ verified: true });
}

export async function resendVerification(c: Ctx) {
  const body = await readJson(c.request);
  const email = normalizeEmail(body.email);
  const u = await userByEmail(c, email);
  if (u && u.email_verified_at === null) {
    await sendLimitedMail(c.env, c.ipKey, mails.verify(c.env, origin(c), email, await issueEmailToken(c, u.id, "verify")));
  } else {
    // same cost for unknown / verified addresses (only the per-IP limit is visible)
    const ip = await tryHit(c.env.DB, "mail.send.ip", `ip:${c.ipKey}`);
    if (!ip.allowed) throw rateLimited("mail.send.ip", ip.retryAfter);
  }
  return json({ status: "check_email" }, 202);
}

// ---- login -------------------------------------------------------------------------------------------

async function tokensResponse(c: Ctx, u: UserRow, deviceName: string, platform: string) {
  const pair = await newDeviceSession(c.env, u.id, deviceName, platform);
  return json({ ...pair, user: await meView(c.env, u) });
}

export async function login(c: Ctx) {
  const body = await readJson(c.request);
  const email = normalizeEmail(body.email);
  if (typeof body.password !== "string" || body.password.length > 1024) throw new ApiError(400, "invalid_body", "password is required");
  const deviceName = str(body, "device_name", 80, "device");
  const platform = str(body, "platform", 40, "unknown");
  const u = await userByEmail(c, email);
  const accountKey = u ? u.id : `e:${await emailKey(email)}`;

  // progressive cooldown per (account, ip_h): an attacker on another IP never locks the owner out
  const wait = await loginCooldown(c.env.DB, accountKey, c.ipKey);
  if (wait > 0) throw new ApiError(429, "login_cooldown", "Too many failed attempts, wait a moment", { "Retry-After": String(wait) });
  // many failures across IPs → Turnstile required (never a hard lock)
  if ((await peek(c.env.DB, "login.account", `account:${accountKey}`)) >= 20) {
    await consumeHuman(c.env, body.human_id, "login");
  }

  const ok = verifyPassword(body.password, u?.password_hash ?? null);
  if (!ok || !u) {
    await recordLoginFailure(c.env.DB, accountKey, c.ipKey);
    await tryHit(c.env.DB, "login.account", `account:${accountKey}`);
    throw new ApiError(401, "invalid_credentials", "Email or password is wrong");
  }
  await clearLoginFailures(c.env.DB, accountKey, c.ipKey);
  if (u.email_verified_at === null) throw new ApiError(403, "email_unverified", "Verify your email address first");
  if (u.totp_enabled) return json({ mfa_required: true, mfa_token: await createMfa(c, u, deviceName, platform) });
  return tokensResponse(c, u, deviceName, platform);
}

async function createMfa(c: Ctx, u: UserRow, deviceName: string, platform: string): Promise<string> {
  const token = randomToken();
  await c.env.DB.prepare("INSERT INTO mfa_challenges (token_hash, user_id, device_name, platform, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await sha256Hex(token), u.id, deviceName, platform, now() + MFA_TTL)
    .run();
  return token;
}

/** Checks a TOTP code or an unused recovery code; consumes it. Failures count against verify.attempt. */
async function checkSecondFactor(c: Ctx, u: UserRow, code: unknown, recovery: unknown): Promise<boolean> {
  await attemptGuard(c.env.DB, "verify.attempt", `user:${u.id}`);
  const ok = await checkSecondFactorInner(c, u, code, recovery);
  if (!ok) await attemptFailed(c.env.DB, "verify.attempt", `user:${u.id}`);
  return ok;
}

async function checkSecondFactorInner(c: Ctx, u: UserRow, code: unknown, recovery: unknown): Promise<boolean> {
  if (typeof code === "string" && code) {
    if (!u.totp_secret_enc) return false;
    const key = base32Decode(await decryptSecret(c.env, u.totp_secret_enc));
    const step = await verifyTotp(key, code.replace(/\s/g, ""), u.totp_last_step);
    if (step === null) return false;
    const r = await c.env.DB.prepare("UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?").bind(step, u.id, step).run();
    return !!r.meta.changes;
  }
  if (typeof recovery === "string" && recovery) {
    const h = await sha256Hex(`recovery:${recovery.trim().toLowerCase()}`);
    const r = await c.env.DB.prepare("UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL")
      .bind(now(), u.id, h)
      .run();
    return !!r.meta.changes;
  }
  return false;
}

export async function login2fa(c: Ctx) {
  const body = await readJson(c.request);
  if (typeof body.mfa_token !== "string") throw new ApiError(400, "invalid_body", "mfa_token is required");
  const ch = await c.env.DB.prepare("SELECT * FROM mfa_challenges WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
    .bind(await sha256Hex(body.mfa_token), now())
    .first<{ token_hash: string; user_id: string; device_name: string; platform: string }>();
  if (!ch) throw new ApiError(401, "unauthenticated", "Sign-in challenge expired, sign in again");
  const u = await getUser(c.env, ch.user_id);
  if (!u || u.deleted_at) throw new ApiError(401, "unauthenticated", "Sign in again");
  if (!(await checkSecondFactor(c, u, body.code, body.recovery_code))) throw new ApiError(401, "invalid_code", "Wrong code");
  const used = await c.env.DB.prepare("UPDATE mfa_challenges SET used_at = ? WHERE token_hash = ? AND used_at IS NULL").bind(now(), ch.token_hash).run();
  if (!used.meta.changes) throw new ApiError(401, "unauthenticated", "Sign in again");
  return tokensResponse(c, u, ch.device_name, ch.platform);
}

export async function refresh(c: Ctx) {
  const body = await readJson(c.request);
  if (typeof body.refresh_token !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(body.refresh_token)) {
    throw new ApiError(400, "invalid_body", "refresh_token is required");
  }
  const { user_id, ...pair } = await rotateRefresh(c.env, body.refresh_token);
  void user_id;
  return json(pair);
}

export async function logout(c: Ctx) {
  const p = requireSession(c.principal);
  if (p.deviceId) await revokeDevice(c.env, p.deviceId);
  else await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(p.tokenHash).run();
  return noContent();
}

export async function listDevices(c: Ctx) {
  const p = requireSession(c.principal);
  const rows = await c.env.DB.prepare(
    "SELECT id, name, platform, created_at, last_used_at FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_used_at DESC",
  )
    .bind(p.user.id)
    .all<{ id: string; name: string; platform: string; created_at: number; last_used_at: number }>();
  return json({ items: rows.results.map((d) => ({ ...d, current: d.id === p.deviceId })) });
}

export async function deleteDevice(c: Ctx) {
  const p = requireSession(c.principal);
  const d = await c.env.DB.prepare("SELECT id FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
    .bind(c.params.id, p.user.id)
    .first();
  if (!d) throw new ApiError(404, "not_found", "Device not found");
  await revokeDevice(c.env, c.params.id);
  return noContent();
}

// ---- passwords -----------------------------------------------------------------------------------------

export async function forgotPassword(c: Ctx) {
  const body = await readJson(c.request);
  const email = normalizeEmail(body.email);
  await consumeHuman(c.env, body.human_id, "forgot");
  const u = await userByEmail(c, email);
  if (u) {
    const lim = await tryHit(c.env.DB, "password.reset", `account:${u.id}`);
    if (lim.allowed) await sendLimitedMail(c.env, c.ipKey, mails.reset(email, await issueEmailToken(c, u.id, "reset")));
  } else {
    const ip = await tryHit(c.env.DB, "mail.send.ip", `ip:${c.ipKey}`);
    if (!ip.allowed) throw rateLimited("mail.send.ip", ip.retryAfter);
  }
  return json({ status: "check_email" }, 202);
}

export async function resetPassword(c: Ctx) {
  const body = await readJson(c.request);
  const password = checkPasswordPolicy(body.password);
  const userId = await consumeEmailToken(c, body.token, "reset");
  await c.env.DB.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").bind(hashPassword(password), now(), userId).run();
  await revokeAllDevices(c.env, userId);
  await clearLoginFailures(c.env.DB, userId);
  return json({ reset: true });
}

export async function changePassword(c: Ctx) {
  const p = requireSession(c.principal);
  await requireStepUp(c.env, c.request, p);
  const body = await readJson(c.request);
  const password = checkPasswordPolicy(body.password);
  await c.env.DB.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").bind(hashPassword(password), now(), p.user.id).run();
  await revokeAllDevices(c.env, p.user.id, p.deviceId);
  return json({ changed: true });
}

// ---- 2FA -------------------------------------------------------------------------------------------------

export async function twofaSetup(c: Ctx) {
  const p = requireSession(c.principal);
  await requireStepUp(c.env, c.request, p);
  if (p.user.totp_enabled) throw new ApiError(409, "twofa_enabled", "Two-factor authentication is already on");
  const secret = base32Encode(crypto.getRandomValues(new Uint8Array(20)));
  await c.env.DB.prepare("UPDATE users SET totp_secret_enc = ?, totp_last_step = 0 WHERE id = ?").bind(await encryptSecret(c.env, secret), p.user.id).run();
  return json({ secret, otpauth_uri: otpauthUri(secret, p.user.nickname ?? "account") });
}

export async function twofaEnable(c: Ctx) {
  const p = requireSession(c.principal);
  if (p.user.totp_enabled) throw new ApiError(409, "twofa_enabled", "Two-factor authentication is already on");
  if (!p.user.totp_secret_enc) throw new ApiError(409, "twofa_not_setup", "Call /v1/account/2fa/setup first");
  const body = await readJson(c.request);
  if (!(await checkSecondFactor(c, p.user, body.code, undefined))) throw new ApiError(400, "invalid_code", "Wrong code");
  const codes = Array.from({ length: 10 }, () => `${randomCode(5)}-${randomCode(5)}`);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET totp_enabled = 1 WHERE id = ?").bind(p.user.id),
    c.env.DB.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(p.user.id),
    ...(await Promise.all(
      codes.map(async (code) =>
        c.env.DB.prepare("INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)").bind(p.user.id, await sha256Hex(`recovery:${code}`)),
      ),
    )),
  ]);
  return json({ recovery_codes: codes });
}

export async function twofaDisable(c: Ctx) {
  const p = requireSession(c.principal);
  await requireStepUp(c.env, c.request, p);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, totp_last_step = 0 WHERE id = ?").bind(p.user.id),
    c.env.DB.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(p.user.id),
  ]);
  return json({ twofa: false });
}

export async function reauth(c: Ctx) {
  const p = requireSession(c.principal);
  const body = await readJson(c.request);
  await attemptGuard(c.env.DB, "verify.attempt", `user:${p.user.id}`);
  const u = (await getUser(c.env, p.user.id))!;
  if (typeof body.password !== "string" || !verifyPassword(body.password, u.password_hash)) {
    await attemptFailed(c.env.DB, "verify.attempt", `user:${p.user.id}`);
    throw new ApiError(401, "invalid_credentials", "Password is wrong");
  }
  if (u.totp_enabled && !(await checkSecondFactor(c, u, body.code, body.recovery_code))) {
    throw new ApiError(401, "invalid_code", "Two-factor code required");
  }
  return json({ step_up_token: await createStepUp(c.env, u.id, p.deviceId), expires_in: 600 });
}

// ---- profile ----------------------------------------------------------------------------------------------

export async function me(c: Ctx) {
  const p = requireSession(c.principal);
  return json({ user: await meView(c.env, p.user) });
}

/** Phase-1 shape of GET /v1/me, kept for compatibility. */
export async function legacyMe(c: Ctx) {
  const p = requireSession(c.principal);
  return json({
    user: { user_id: p.user.id, login: p.user.nickname ?? p.user.login, github_id: p.user.github_id, role: p.role, avatar_url: p.user.avatar_url },
  });
}

export async function patchProfile(c: Ctx) {
  const p = requireSession(c.principal);
  const body = await readJson(c.request); // badge / role fields are ignored on purpose
  const sets: string[] = [];
  const args: (string | null)[] = [];
  if (body.nickname !== undefined) {
    sets.push("nickname = ?", "login = ?");
    const n = requireString(body, "nickname", 1, 40);
    args.push(n, n);
  }
  if (body.bio !== undefined) {
    sets.push("bio = ?");
    args.push(optionalString(body, "bio", 500, { multiline: true }));
  }
  if (body.avatar_url !== undefined) {
    sets.push("avatar_url = ?");
    args.push(httpsUrl(body.avatar_url, "avatar_url"));
  }
  if (body.homepage !== undefined) {
    sets.push("homepage = ?");
    args.push(httpsUrl(body.homepage, "homepage"));
  }
  if (sets.length) {
    await c.env.DB.prepare(`UPDATE users SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).bind(...args, now(), p.user.id).run();
  }
  return json({ user: await meView(c.env, (await getUser(c.env, p.user.id))!) });
}

export async function getPublicProfile(c: Ctx) {
  const id = c.params.user_id;
  const u = ULID_RE.test(id) || id.length <= 64 ? await getUser(c.env, id) : null;
  if (!u) throw new ApiError(404, "not_found", "User not found");
  return json(await publicProfile(c.env, u));
}

// ---- export / delete -----------------------------------------------------------------------------------------

export async function exportData(c: Ctx) {
  const p = requireSession(c.principal);
  const id = p.user.id;
  const q = (sql: string) => c.env.DB.prepare(sql).bind(id).all().then((r) => r.results);
  const u = (await getUser(c.env, id))!;
  const developer = await developerOf(c.env, id);
  const devId = developer?.developer_id ?? "";
  const qd = (sql: string) => c.env.DB.prepare(sql).bind(devId).all().then((r) => r.results);
  return json(
    {
      exported_at: now(),
      profile: {
        user_id: u.id,
        nickname: u.nickname,
        email: u.email_norm,
        email_verified_at: u.email_verified_at,
        bio: u.bio,
        homepage: u.homepage,
        avatar_url: u.avatar_url,
        twofa: !!u.totp_enabled,
        github: u.github_id !== null ? { github_id: u.github_id, login: u.github_login } : null,
        created_at: u.created_at,
      },
      roles: await q("SELECT role, granted_at FROM account_roles WHERE user_id = ?"),
      badges: await q("SELECT badge, granted_at FROM account_badges WHERE user_id = ?"),
      consents: await q("SELECT scope, doc, version, sha256, language, created_at FROM consents WHERE user_id = ? ORDER BY created_at"),
      devices: await q("SELECT id, name, platform, created_at, last_used_at, revoked_at FROM devices WHERE user_id = ?"),
      feedback: await q(
        "SELECT id, number, board, product, category, subcategory, title, body, environment, visibility, status, created_at FROM feedback WHERE author_id = ?",
      ),
      comments: await q("SELECT id, feedback_id, body, official, created_at FROM comments WHERE author_id = ?"),
      votes: await q("SELECT feedback_id, created_at FROM votes WHERE user_id = ?"),
      subscriptions: await q("SELECT feedback_id, created_at FROM subscriptions WHERE user_id = ?"),
      notifications: await q("SELECT id, feedback_id, kind, title, body, created_at, read_at FROM notifications WHERE user_id = ?"),
      attachments: await q("SELECT id, feedback_id, filename, content_type, size, created_at FROM attachments WHERE uploader_id = ?"),
      developer: developer
        ? {
            ...developer,
            keys: await qd("SELECT key_id, public_key, status, created_at FROM developer_keys WHERE developer_id = ?"),
            software: await qd("SELECT id, name, repo, status, created_at FROM ce_software WHERE developer_id = ?"),
          }
        : null,
      memberships: await q("SELECT software_id, role, created_at FROM ce_members WHERE user_id = ?"),
      submissions: await q("SELECT id, software_id, kind, version, tag, status, created_at FROM ce_submissions WHERE submitted_by = ?"),
    },
    200,
    { "Content-Disposition": 'attachment; filename="cyw-account-export.json"' },
  );
}

export async function deleteAccount(c: Ctx) {
  const p = requireSession(c.principal);
  await requireStepUp(c.env, c.request, p);
  const sole = await c.env.DB.prepare(
    `SELECT s.id FROM ce_software s JOIN ce_members m ON m.software_id = s.id AND m.user_id = ?1 AND m.role = 'owner'
      WHERE s.status = 'listed'
        AND NOT EXISTS (SELECT 1 FROM ce_members o WHERE o.software_id = s.id AND o.role = 'owner' AND o.user_id <> ?1)`,
  )
    .bind(p.user.id)
    .all<{ id: string }>();
  if (sole.results.length) {
    throw new ApiError(409, "owns_software", "Transfer ownership of your listed CE software first", {}, { software: sole.results.map((r) => r.id) });
  }
  const id = p.user.id;
  await revokeAllDevices(c.env, id);
  const atts = await c.env.DB.prepare("SELECT r2_key FROM attachments WHERE uploader_id = ?").bind(id).all<{ r2_key: string }>();
  for (const a of atts.results) await c.env.ATTACHMENTS.delete(a.r2_key);
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE users SET email_norm = NULL, password_hash = NULL, email_verified_at = NULL, nickname = ?, login = ?, bio = NULL,
              homepage = NULL, avatar_url = NULL, github_id = NULL, github_login = NULL, github_created_at = 0,
              totp_secret_enc = NULL, totp_enabled = 0, deleted_at = ?, updated_at = ? WHERE id = ?`,
    ).bind(DELETED_NICKNAME, DELETED_NICKNAME, t, t, id),
    c.env.DB.prepare("UPDATE feedback SET environment = NULL WHERE author_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM attachments WHERE uploader_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM consents WHERE user_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM notifications WHERE user_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM subscriptions WHERE user_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM mfa_challenges WHERE user_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM account_roles WHERE user_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM account_badges WHERE user_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM login_failures WHERE account_key = ?").bind(id),
    c.env.DB.prepare("DELETE FROM devices WHERE user_id = ?").bind(id),
  ]);
  await audit(c.env, id, "account.delete", id, {});
  return json({ deleted: true });
}

// ---- CLI device login -----------------------------------------------------------------------------------------

const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

export async function deviceLoginStart(c: Ctx) {
  await hit(c.env.DB, "device_login", `ip:${c.ipKey}`);
  const deviceCode = randomToken();
  const raw = randomCode(8, USER_CODE_ALPHABET);
  const userCode = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  const t = now();
  await c.env.DB.prepare("INSERT INTO cli_device_logins (device_code_hash, user_code, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(deviceCode), userCode, t, t + 900)
    .run();
  return json({ device_code: deviceCode, user_code: userCode, interval: 5, expires_in: 900 });
}

export async function deviceLoginApprove(c: Ctx) {
  const p = requireSession(c.principal);
  await requireStepUp(c.env, c.request, p);
  const body = await readJson(c.request);
  const code = typeof body.user_code === "string" ? body.user_code.trim().toUpperCase() : "";
  await attemptGuard(c.env.DB, "verify.attempt", `user:${p.user.id}`);
  const r = await c.env.DB.prepare(
    "UPDATE cli_device_logins SET approved_user_id = ?, approved_at = ? WHERE user_code = ? AND approved_user_id IS NULL AND expires_at > ?",
  )
    .bind(p.user.id, now(), code, now())
    .run();
  if (!r.meta.changes) {
    await attemptFailed(c.env.DB, "verify.attempt", `user:${p.user.id}`);
    throw new ApiError(400, "invalid_code", "Unknown or expired code");
  }
  return json({ approved: true });
}

export async function deviceLoginToken(c: Ctx) {
  await hit(c.env.DB, "auth.poll", `ip:${c.ipKey}`);
  const body = await readJson(c.request);
  if (typeof body.device_code !== "string" || body.device_code.length > 128) throw new ApiError(400, "invalid_body", "device_code is required");
  const hash = await sha256Hex(body.device_code);
  const row = await c.env.DB.prepare("SELECT * FROM cli_device_logins WHERE device_code_hash = ?")
    .bind(hash)
    .first<{ approved_user_id: string | null; expires_at: number; consumed_at: number | null }>();
  if (!row || row.consumed_at !== null) throw new ApiError(400, "invalid_code", "Unknown device code");
  if (row.expires_at <= now()) throw new ApiError(400, "expired_token", "The code expired");
  if (!row.approved_user_id) return json({ pending: true, interval: 5 }, 202);
  const claim = await c.env.DB.prepare("UPDATE cli_device_logins SET consumed_at = ? WHERE device_code_hash = ? AND consumed_at IS NULL")
    .bind(now(), hash)
    .run();
  if (!claim.meta.changes) throw new ApiError(400, "invalid_code", "Unknown device code");
  const u = await getUser(c.env, row.approved_user_id);
  if (!u || u.deleted_at) throw new ApiError(400, "invalid_code", "Unknown device code");
  return tokensResponse(c, u, "cyw CLI", "cli");
}

// ---- GitHub (optional) -----------------------------------------------------------------------------------------

function requireClientId(c: Ctx): string {
  if (!c.env.GITHUB_OAUTH_CLIENT_ID) throw new ApiError(503, "not_configured", "GitHub sign-in is not configured on this server");
  return c.env.GITHUB_OAUTH_CLIENT_ID;
}

export async function githubStart(c: Ctx) {
  await hit(c.env.DB, "auth", `ip:${c.ipKey}`);
  const clientId = requireClientId(c);
  try {
    return json(await gh.requestDeviceCode(clientId));
  } catch {
    throw new ApiError(502, "github_unavailable", "GitHub did not answer");
  }
}

/**
 * Polls GitHub; returns the GitHub user or a 202 response. The user token is used for /user (and, if given,
 * `withToken` — e.g. one repository permission check) inside this call and then dropped; it is never stored.
 */
export async function pollGitHubUser(
  c: Ctx,
  body: Record<string, unknown>,
  withToken?: (token: string) => Promise<void>,
): Promise<gh.GitHubUser | Response> {
  const clientId = requireClientId(c);
  const deviceCode = body.device_code;
  if (typeof deviceCode !== "string" || deviceCode.length < 1 || deviceCode.length > 200) {
    throw new ApiError(400, "invalid_body", "device_code is required");
  }
  const prev = typeof body.interval === "number" && Number.isFinite(body.interval) ? Math.min(Math.max(body.interval, 1), 120) : 5;
  let r: gh.TokenPoll;
  try {
    r = await gh.pollDeviceToken(clientId, deviceCode);
  } catch {
    throw new ApiError(502, "github_unavailable", "GitHub did not answer");
  }
  if (r.kind === "pending") return json({ pending: true, interval: prev }, 202);
  if (r.kind === "slow_down") return json({ pending: true, interval: r.interval ?? prev + 5 }, 202);
  if (r.kind === "error") {
    const code = r.error === "expired_token" || r.error === "access_denied" ? r.error : "device_flow_failed";
    throw new ApiError(400, code, `GitHub device flow: ${code}`);
  }
  let token: string | null = r.accessToken;
  try {
    const user = await gh.fetchUser(token);
    if (withToken) await withToken(token);
    return user;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(502, "github_unavailable", "Could not read the GitHub user");
  } finally {
    token = null;
  }
}

export async function githubLinkPoll(c: Ctx) {
  const p = requireSession(c.principal);
  await hit(c.env.DB, "auth.poll", `ip:${c.ipKey}`);
  const body = await readJson(c.request);
  const r = await pollGitHubUser(c, body);
  if (r instanceof Response) return r;
  const other = await c.env.DB.prepare("SELECT id FROM users WHERE github_id = ? AND id <> ?").bind(r.id, p.user.id).first();
  if (other) throw new ApiError(409, "github_taken", "This GitHub account is linked to another CYW account");
  await c.env.DB.prepare("UPDATE users SET github_id = ?, github_login = ?, github_created_at = ?, avatar_url = COALESCE(avatar_url, ?), updated_at = ? WHERE id = ?")
    .bind(r.id, r.login, r.created_at, r.avatar_url, now(), p.user.id)
    .run();
  return json({ github_id: r.id, login: r.login });
}

export async function githubLoginPoll(c: Ctx) {
  await hit(c.env.DB, "auth.poll", `ip:${c.ipKey}`);
  const body = await readJson(c.request);
  const r = await pollGitHubUser(c, body);
  if (r instanceof Response) return r;
  const u = await c.env.DB.prepare("SELECT * FROM users WHERE github_id = ? AND deleted_at IS NULL").bind(r.id).first<UserRow>();
  if (!u) throw new ApiError(404, "github_not_linked", "No CYW account is linked to this GitHub account; sign in with email and link it first");
  if (u.email_verified_at === null) throw new ApiError(403, "email_unverified", "Verify your email address first");
  const deviceName = str(body, "device_name", 80, "device");
  const platform = str(body, "platform", 40, "unknown");
  if (u.totp_enabled) return json({ mfa_required: true, mfa_token: await createMfa(c, u, deviceName, platform) });
  return tokensResponse(c, u, deviceName, platform);
}

// ---- consents -------------------------------------------------------------------------------------------------------

export async function postConsent(c: Ctx) {
  const p = requireSession(c.principal);
  const body = await readJson(c.request);
  const scope = body.scope ?? "official";
  if (!isScope(scope)) throw new ApiError(400, "invalid_body", "scope must be official or ce");
  await storeConsents(c, p.user.id, scope, [body], []);
  return json({ consent: { doc: body.doc, version: body.version, sha256: body.sha256, scope, created_at: now() } }, 201);
}

export async function listConsents(c: Ctx) {
  const p = requireSession(c.principal);
  const rows = await c.env.DB.prepare(
    "SELECT scope, doc, version, sha256, language, created_at, withdrawn_at FROM consents WHERE user_id = ? ORDER BY created_at, rowid",
  )
    .bind(p.user.id)
    .all<{ withdrawn_at: number | null }>();
  return json({ items: rows.results.map((r) => ({ ...r, withdrawn: r.withdrawn_at !== null })) });
}

/** DELETE /v1/account/consents/:doc?scope= — withdraws; rows stay as history (withdrawn_at set). */
export async function withdrawConsent(c: Ctx) {
  const p = requireSession(c.principal);
  const doc = c.params.doc;
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(doc)) throw new ApiError(400, "invalid_body", "bad document id");
  const scope = c.url.searchParams.get("scope");
  if (scope !== null && !isScope(scope)) throw new ApiError(400, "invalid_body", "scope must be official or ce");
  const r = await c.env.DB.prepare(
    `UPDATE consents SET withdrawn_at = ? WHERE user_id = ? AND doc = ? AND withdrawn_at IS NULL ${scope ? "AND scope = ?" : ""}`,
  )
    .bind(...[now(), p.user.id, doc, ...(scope ? [scope] : [])])
    .run();
  if (!r.meta.changes) throw new ApiError(404, "not_found", "No active consent for this document");
  return json({ doc, withdrawn: true, withdrawn_rows: r.meta.changes });
}

/** DELETE /v1/account/github — unlink (step-up). */
export async function githubUnlink(c: Ctx) {
  const p = requireSession(c.principal);
  await requireStepUp(c.env, c.request, p);
  if (p.user.github_id === null) throw new ApiError(404, "not_found", "No GitHub account is linked");
  await c.env.DB.prepare("UPDATE users SET github_id = NULL, github_login = NULL, github_created_at = 0, updated_at = ? WHERE id = ?")
    .bind(now(), p.user.id)
    .run();
  await audit(c.env, p.user.id, "account.github.unlink", p.user.id, {});
  return json({ github: null });
}

/** Stores consents for the given scope (used by developer apply). */
export async function storeScopedConsents(c: Ctx, userId: string, scope: "official" | "ce", list: unknown, required: string[]) {
  return storeConsents(c, userId, scope, list, required);
}

export async function requireSessionStepUp(c: Ctx): Promise<UserPrincipal> {
  const p = requireSession(c.principal);
  await requireStepUp(c.env, c.request, p);
  return p;
}

export { manifestDocs };
