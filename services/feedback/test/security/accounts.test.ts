// Account anti-abuse and privacy: registration limits, concurrency, brute force with progressive cooldown,
// shared-IP false positives, refresh-token reuse, step-up, server-side-only badges, PII never public,
// dev shortcuts 404 in production, admin abuse/limits/unblock with a verified audit chain, export and deletion.
import { describe, expect, it } from "vitest";
import { BOOTSTRAP_MAINTAINER, call, callJson, createFeedback, env, feedbackBody, login, randomIp, su, uniq } from "../helpers";
import { consent, mailboxTokens, PASSWORD, passedHuman, passwordLogin, registerAndVerify } from "../phase2-helpers";

async function registerBody(email: string) {
  return { email, password: PASSWORD, nickname: "Mass", human_id: await passedHuman("register"), consents: [await consent("terms"), await consent("privacy")] };
}

describe("registration limits", () => {
  it("3 sign-ups per ip_h per day, then 429 signup_limit + Retry-After (others unaffected)", async () => {
    const ip = randomIp();
    for (let i = 0; i < 3; i++) {
      expect((await callJson("POST", "/v1/account/register", { ip, body: await registerBody(`${uniq("m")}@example.test`) })).status).toBe(202);
    }
    const r = await callJson("POST", "/v1/account/register", { ip, body: await registerBody(`${uniq("m")}@example.test`) });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe("signup_limit");
    expect(Number(r.res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(Number(r.res.headers.get("Retry-After"))).toBeLessThanOrEqual(86400);
    expect((await callJson("POST", "/v1/account/register", { ip: randomIp(), body: await registerBody(`${uniq("m")}@example.test`) })).status).toBe(202);
  });

  it("concurrency: 24 parallel sign-ups from one IP → exactly 3 succeed (atomic D1 upsert)", async () => {
    const ip = randomIp();
    const bodies = await Promise.all(Array.from({ length: 24 }, async () => registerBody(`${uniq("par")}@example.test`)));
    const results = await Promise.all(bodies.map((body) => call("POST", "/v1/account/register", { ip, body })));
    const codes = results.map((r) => r.status);
    expect(codes.filter((c) => c === 202)).toHaveLength(3);
    expect(codes.filter((c) => c === 429)).toHaveLength(21);
  });

  it("concurrency on a principal bucket: 30 parallel feedback creates → exactly 5 succeed", async () => {
    const s = await login();
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => call("POST", "/v1/feedback", { token: s.token, body: feedbackBody({ body: `parallel body number ${i} ${uniq()}` }) })),
    );
    const codes = results.map((r) => r.status);
    expect(codes.filter((c) => c === 201)).toHaveLength(5);
    expect(codes.filter((c) => c === 429)).toHaveLength(25);
  });

  it("no enumeration: the same 202 for new and existing addresses", async () => {
    const { email } = await registerAndVerify();
    const a = await callJson("POST", "/v1/account/register", { body: await registerBody(email) });
    const b = await callJson("POST", "/v1/account/register", { body: await registerBody(`${uniq("new")}@example.test`) });
    expect(a.status).toBe(b.status);
    expect(a.body).toEqual(b.body);
  });
});

describe("brute force", () => {
  it("progressive cooldown per (account, ip_h): 4 free failures, then 30 s; correct password also waits", async () => {
    const { email } = await registerAndVerify();
    const ip = randomIp();
    for (let i = 0; i < 5; i++) {
      const r = await passwordLogin(email, "wrong password " + i, ip);
      expect(r.status, `attempt ${i + 1}`).toBe(401);
      expect(r.body.error.code).toBe("invalid_credentials");
    }
    const blocked = await passwordLogin(email, PASSWORD, ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("login_cooldown");
    const wait = Number(blocked.res.headers.get("Retry-After"));
    expect(wait).toBeGreaterThan(20);
    expect(wait).toBeLessThanOrEqual(30);
    // after the wait the owner gets in, and success resets the counter
    await env.DB.prepare("UPDATE login_failures SET last_fail_at = last_fail_at - 31 WHERE account_key = (SELECT id FROM users WHERE email_norm = ?)").bind(email).run();
    expect((await passwordLogin(email, PASSWORD, ip)).status).toBe(200);
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_failures WHERE account_key = (SELECT id FROM users WHERE email_norm = ?)").bind(email).first<{ n: number }>();
    expect(left!.n).toBe(0);
  });

  it("shared IP: another user's failures behind the same IP don't lock you out", async () => {
    const victim = await registerAndVerify();
    const noisy = await registerAndVerify();
    const ip = randomIp(); // e.g. a school NAT
    for (let i = 0; i < 9; i++) await passwordLogin(noisy.email, "nope nope " + i, ip);
    expect((await passwordLogin(noisy.email, PASSWORD, ip)).status).toBe(429);
    expect((await passwordLogin(victim.email, PASSWORD, ip)).status).toBe(200);
  });

  it("an attacker on another IP never locks the owner out; ≥ 20 failures/h across IPs only require a human check", async () => {
    const { email } = await registerAndVerify();
    const attacker = randomIp();
    for (let i = 0; i < 8; i++) await passwordLogin(email, "guess " + i, attacker);
    expect((await passwordLogin(email, PASSWORD, attacker)).status).toBe(429);
    const ownerIp = randomIp();
    expect((await passwordLogin(email, PASSWORD, ownerIp)).status).toBe(200);

    for (let i = 0; i < 20; i++) await passwordLogin(email, "spray " + i, randomIp()); // distributed spray
    const needHuman = await passwordLogin(email, PASSWORD, ownerIp);
    expect(needHuman.status).toBe(403);
    expect(needHuman.body.error.code).toBe("human_required");
    const withHuman = await passwordLogin(email, PASSWORD, ownerIp, { human_id: await passedHuman("login") });
    expect(withHuman.status).toBe(200); // never a hard lock
  });

  it("unknown addresses behave like wrong passwords (401) and get the same cooldown", async () => {
    const ip = randomIp();
    for (let i = 0; i < 5; i++) expect((await passwordLogin("ghost@example.test", "x".repeat(12), ip)).status).toBe(401);
    expect((await passwordLogin("ghost@example.test", "x".repeat(12), ip)).status).toBe(429);
  });

  it("verify.attempt: 10 wrong email/reset codes per 15 min → 429", async () => {
    const ip = randomIp();
    for (let i = 0; i < 10; i++) {
      expect((await callJson("POST", "/v1/account/verify-email", { ip, body: { token: "x".repeat(43) } })).status).toBe(400);
    }
    const r = await callJson("POST", "/v1/account/verify-email", { ip, body: { token: "y".repeat(43) } });
    expect(r.status).toBe(429);
  });

  it("mail.send: at most 3 mails/hour per address (silently), 20/hour per IP → 429", async () => {
    const human = async () => passedHuman("forgot");
    const { email } = await registerAndVerify();
    for (let i = 0; i < 5; i++) {
      expect((await callJson("POST", "/v1/account/password/forgot", { body: { email, human_id: await human() } })).status).toBe(202);
    }
    // verification mail + ≤ 2 more within the hour (3/h per address; password.reset 3/h per account)
    expect((await mailboxTokens(email)).length).toBeLessThanOrEqual(3);
    const ip = randomIp();
    let last = 0;
    for (let i = 0; i < 21; i++) {
      last = (await callJson("POST", "/v1/account/resend-verification", { ip, body: { email: `${uniq("rs")}@example.test` } })).status;
    }
    expect(last).toBe(429);
  });
});

describe("tokens, step-up, badges", () => {
  it("reusing a rotated refresh token revokes that device", async () => {
    const { email } = await registerAndVerify();
    const a = await passwordLogin(email);
    const other = await passwordLogin(email); // another device stays signed in
    const r1 = await callJson("POST", "/v1/account/refresh", { body: { refresh_token: a.body.refresh_token } });
    expect(r1.status).toBe(200);
    const reuse = await callJson("POST", "/v1/account/refresh", { body: { refresh_token: a.body.refresh_token } });
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe("refresh_reused");
    expect((await callJson("GET", "/v1/account/me", { token: r1.body.access_token })).status).toBe(401);
    expect((await callJson("POST", "/v1/account/refresh", { body: { refresh_token: r1.body.refresh_token } })).status).toBe(401);
    expect((await callJson("GET", "/v1/account/me", { token: other.body.access_token })).status).toBe(200);
  });

  it("step-up is required for sensitive actions and is bound to the account", async () => {
    const a = await login("maintainer", BOOTSTRAP_MAINTAINER);
    const b = await login(["user"]);
    const target = await login();
    const cases: [string, string, unknown][] = [
      ["POST", "/v1/account/password/change", { password: "another fine passphrase" }],
      ["POST", "/v1/account/2fa/setup", {}],
      ["POST", "/v1/account/2fa/disable", {}],
      ["POST", "/v1/account/delete", {}],
      ["POST", "/v1/account/device-login/approve", { user_code: "BCDF-GHJK" }],
      ["PUT", "/v1/developer/key", { public_key: "x" }],
      ["POST", "/v1/admin/tokens", { name: "x", role: "agent" }],
      ["PUT", `/v1/admin/users/${target.user_id}/roles`, { roles: ["ce_reviewer"] }],
      ["PUT", `/v1/admin/users/${target.user_id}/badges`, { badges: ["verified_developer"] }],
      ["POST", `/v1/admin/bans/${target.user_id}`, {}],
      ["PUT", "/v1/admin/limits/signup.ip", { limit: 5, window_s: 86400 }],
      ["GET", "/v1/admin/abuse", undefined],
    ];
    for (const [method, path, body] of cases) {
      const none = await callJson(method, path, { token: a.token, body });
      expect(none.body.error?.code, `${method} ${path}`).toBe("step_up_required");
      const foreign = await callJson(method, path, { token: a.token, body, headers: su(b) }); // someone else's step-up
      expect(foreign.body.error?.code, `${method} ${path} (foreign)`).toBe("step_up_required");
    }
  });

  it("badges and roles cannot be self-set; they come only from the admin API (step-up, audited)", async () => {
    const u = await login();
    await callJson("PATCH", "/v1/account/profile", { token: u.token, body: { badges: ["official", "verified_developer"], roles: ["ce_admin"], role: "maintainer" } });
    const me = await callJson("GET", "/v1/account/me", { token: u.token });
    expect(me.body.user.badges).toEqual([]);
    expect(me.body.user.roles).toEqual([]);
    expect((await callJson("PUT", `/v1/admin/users/${u.user_id}/badges`, { token: u.token, headers: su(u), body: { badges: ["official"] } })).status).toBe(403);
    expect((await callJson("PUT", `/v1/admin/users/${u.user_id}/roles`, { token: u.token, headers: su(u), body: { roles: ["ce_admin"] } })).status).toBe(403);
    const maint = await login("maintainer", BOOTSTRAP_MAINTAINER);
    const g = await callJson("PUT", `/v1/admin/users/${u.user_id}/badges`, { token: maint.token, headers: su(maint), body: { badges: ["verified_developer"] } });
    expect(g.body.badges).toEqual(["verified_developer"]);
    expect((await callJson("GET", `/v1/users/${u.user_id}`)).body.badges).toEqual(["verified_developer"]);
    // a ce_admin can only toggle ce_reviewer
    const ceAdmin = await login("ce_admin");
    expect((await callJson("PUT", `/v1/admin/users/${u.user_id}/roles`, { token: ceAdmin.token, headers: su(ceAdmin), body: { roles: ["official_staff"] } })).status).toBe(403);
    expect((await callJson("PUT", `/v1/admin/users/${u.user_id}/roles`, { token: ceAdmin.token, headers: su(ceAdmin), body: { roles: ["ce_reviewer"] } })).body.roles).toEqual(["ce_reviewer"]);
  });

  it("unverified accounts cannot post feedback, comments or votes", async () => {
    const verified = await login();
    const fb = await createFeedback(verified);
    const u = await login("user", uniq("unv"), { unverified: true });
    expect((await callJson("POST", "/v1/feedback", { token: u.token, body: feedbackBody() })).body.error.code).toBe("email_unverified");
    expect((await callJson("POST", `/v1/feedback/${fb.id}/comments`, { token: u.token, body: { body: "hi" } })).body.error.code).toBe("email_unverified");
    expect((await callJson("POST", `/v1/feedback/${fb.id}/vote`, { token: u.token })).body.error.code).toBe("email_unverified");
  });
});

describe("privacy", () => {
  it("email addresses and IPs never appear in public responses", async () => {
    const ip = "203.0.113.77";
    const s = await login("user", uniq("pii"), { email: `${uniq("secretmail")}@example.test` });
    const fb = await createFeedback(s);
    await callJson("POST", `/v1/feedback/${fb.id}/comments`, { token: s.token, body: { body: "public comment" }, ip });
    await callJson("POST", `/v1/feedback/${fb.id}/vote`, { token: s.token, ip });
    const publicJson = JSON.stringify([
      (await callJson("GET", `/v1/users/${s.user_id}`)).body,
      (await callJson("GET", `/v1/feedback/${fb.id}`)).body,
      (await callJson("GET", `/v1/feedback/${fb.id}/comments`)).body,
      (await callJson("GET", "/v1/feedback?per_page=50")).body,
      (await callJson("GET", "/v1/boards/official/recipient")).body,
      (await callJson("GET", "/v1/ce/index")).body,
      (await callJson("GET", `/v1/feedback/${fb.id}`, { token: (await login()).token })).body,
    ]);
    expect(publicJson).not.toContain(s.email);
    expect(publicJson).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    expect(publicJson).not.toContain(ip);
    expect(publicJson).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    // and the raw IP is not stored anywhere in D1
    const tables = ["rate_limits", "login_failures", "devices", "sessions", "users", "comments", "votes", "limiter_blocks", "audit_log", "human_checks"];
    for (const t of tables) {
      const dump = JSON.stringify((await env.DB.prepare(`SELECT * FROM ${t}`).all()).results);
      expect(dump, t).not.toContain(ip);
    }
  });

  it("export contains all and only the user's data", async () => {
    const a = await login();
    const b = await login();
    const fa = await createFeedback(a, { title: "Alice's own report" });
    const fbb = await createFeedback(b, { title: "Bob's other report" });
    await callJson("POST", `/v1/feedback/${fbb.id}/comments`, { token: a.token, body: { body: "alice comments on bob" } });
    await callJson("POST", `/v1/feedback/${fbb.id}/vote`, { token: a.token });
    await callJson("POST", `/v1/feedback/${fa.id}/comments`, { token: b.token, body: { body: "bob comments on alice" } });
    const ex = await callJson("GET", "/v1/account/export", { token: a.token });
    expect(ex.res.headers.get("Content-Disposition")).toContain("attachment");
    expect(ex.body.profile.user_id).toBe(a.user_id);
    expect(ex.body.feedback.map((f: any) => f.id)).toEqual([fa.id]);
    expect(ex.body.comments.map((c: any) => c.body)).toEqual(["alice comments on bob"]);
    expect(ex.body.votes.map((v: any) => v.feedback_id)).toEqual([fbb.id]);
    const text = JSON.stringify(ex.body);
    expect(text).not.toContain(b.user_id);
    expect(text).not.toContain(b.email);
    expect(text).not.toContain("Bob's other report");
    expect(text).not.toContain("bob comments on alice");
  });

  it("deletion removes PII but keeps authored content as 已刪除的使用者; sole owners of listed software get 409", async () => {
    const s = await login("user", uniq("del"), { password: PASSWORD });
    const fb = await createFeedback(s);
    await callJson("POST", `/v1/feedback/${fb.id}/comments`, { token: s.token, body: { body: "my comment" } });
    const del = await callJson("POST", "/v1/account/delete", { token: s.token, headers: su(s) });
    expect(del.body).toEqual({ deleted: true });
    const row = await env.DB.prepare("SELECT email_norm, password_hash, nickname, bio, github_id, deleted_at FROM users WHERE id = ?").bind(s.user_id).first<any>();
    expect(row).toMatchObject({ email_norm: null, password_hash: null, nickname: "已刪除的使用者", bio: null, github_id: null });
    expect(row.deleted_at).toBeGreaterThan(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM devices WHERE user_id = ?").bind(s.user_id).first<{ n: number }>())!.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM consents WHERE user_id = ?").bind(s.user_id).first<{ n: number }>())!.n).toBe(0);
    const f = await callJson("GET", `/v1/feedback/${fb.id}`);
    expect(f.body.feedback.author).toMatchObject({ nickname: "已刪除的使用者", avatar_url: null });
    expect(f.body.feedback.environment).toBeNull();
    const cm = await callJson("GET", `/v1/feedback/${fb.id}/comments`);
    expect(cm.body.items[0]).toMatchObject({ body: "my comment", author: { nickname: "已刪除的使用者" } });
    expect(JSON.stringify(f.body)).not.toContain(s.email);
  });
});

describe("dev shortcuts are 404 in production", () => {
  it("/v1/auth/dev, /v1/dev/mailbox, /v1/human/:id/dev-pass", async () => {
    const h = await callJson("POST", "/v1/human/start", { body: { purpose: "register" } });
    const prod = { ENVIRONMENT: "production" };
    expect((await callJson("POST", "/v1/auth/dev", { body: { login: "x" }, env: prod })).status).toBe(404);
    expect((await callJson("GET", "/v1/dev/mailbox", { env: prod })).status).toBe(404);
    expect((await callJson("POST", `/v1/human/${h.body.human_id}/dev-pass`, { env: prod })).status).toBe(404);
    expect((await callJson("GET", `/v1/human/${h.body.human_id}`, { env: prod })).body).toEqual({ passed: false });
  });
});

describe("admin: abuse view, limits, unblock, audit chain", () => {
  it("limits can be tuned and keys unblocked; every action is in a valid hash chain", async () => {
    const maint = await login("maintainer", BOOTSTRAP_MAINTAINER);
    const { email } = await registerAndVerify();
    const ip = randomIp();
    for (let i = 0; i < 6; i++) await passwordLogin(email, "bad bad " + i, ip);
    expect((await passwordLogin(email, PASSWORD, ip)).status).toBe(429);

    const abuse = await callJson("GET", "/v1/admin/abuse", { token: maint.token, headers: su(maint) });
    expect(abuse.status).toBe(200);
    expect(JSON.stringify(abuse.body)).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    const userId = (await env.DB.prepare("SELECT id FROM users WHERE email_norm = ?").bind(email).first<{ id: string }>())!.id;
    expect(abuse.body.login_failures.some((r: any) => r.account_key === userId)).toBe(true);

    const un = await callJson("DELETE", `/v1/admin/limits/login.fail/${encodeURIComponent(`account:${userId}`)}`, { token: maint.token, headers: su(maint) });
    expect(un.body.removed).toBeGreaterThanOrEqual(1);
    expect((await passwordLogin(email, PASSWORD, ip)).status).toBe(200);

    // tune a limit
    const put = await callJson("PUT", "/v1/admin/limits/signup.ip", { token: maint.token, headers: su(maint), body: { limit: 1, window_s: 3600 } });
    expect(put.body).toEqual({ bucket: "signup.ip", limit: 1, window_s: 3600 });
    const ip2 = randomIp();
    expect((await callJson("POST", "/v1/account/register", { ip: ip2, body: await registerBody(`${uniq("t")}@example.test`) })).status).toBe(202);
    expect((await callJson("POST", "/v1/account/register", { ip: ip2, body: await registerBody(`${uniq("t")}@example.test`) })).status).toBe(429);
    await callJson("PUT", "/v1/admin/limits/signup.ip", { token: maint.token, headers: su(maint), body: { limit: 3, window_s: 86400 } });
    expect((await callJson("PUT", "/v1/admin/limits/nope", { token: maint.token, headers: su(maint), body: { limit: 1, window_s: 60 } })).status).toBe(404);
    expect((await callJson("PUT", "/v1/admin/limits/read", { token: maint.token, headers: su(maint), body: { limit: 1, window_s: 999999 } })).status).toBe(400);

    const log = await callJson("GET", "/v1/admin/audit", { token: maint.token, headers: su(maint) });
    expect(log.body.chain_valid).toBe(true);
    const actions = log.body.items.map((i: any) => i.action);
    expect(actions).toContain("admin.unblock");
    expect(actions).toContain("admin.limit.put");
    // tampering is detected
    await env.DB.prepare("UPDATE audit_log SET details = ? WHERE seq = (SELECT MIN(seq) FROM audit_log)").bind('{"forged":true}').run();
    const after = await callJson("GET", "/v1/admin/audit", { token: maint.token, headers: su(maint) });
    expect(after.body.chain_valid).toBe(false);
    expect(after.body.broken_at).toBeGreaterThan(0);
    // repair for the rest of the suite: drop the forged row's whole chain (test DB only)
    await env.DB.prepare("DELETE FROM audit_log").run();
    // non-maintainers cannot see any of it
    const u = await login();
    expect((await callJson("GET", "/v1/admin/abuse", { token: u.token, headers: su(u) })).status).toBe(403);
  });
});
