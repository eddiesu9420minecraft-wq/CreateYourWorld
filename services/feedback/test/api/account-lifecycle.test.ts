// Full account lifecycle through the real endpoints (dev mailbox, dev-pass for Turnstile) + Turnstile with a mocked
// siteverify, Resend adapter, legal manifest signature, CLI device login and scheduled cleanup.
import { describe, expect, it } from "vitest";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import worker from "../../src/index";
import { sendViaResend } from "../../src/mail";
import { parsePublicKey, verify } from "../../src/minisign";
import { setOutboundFetch } from "../../src/outbound";
import { cleanup } from "../../src/scheduled";
import { base32Decode, hotp, totpStep } from "../../src/totp";
import { call, callJson, env, feedbackBody, uniq } from "../helpers";
import { consent, mailboxTokens, PASSWORD, passedHuman, passwordLogin, registerAndVerify } from "../phase2-helpers";

describe("account lifecycle", () => {
  it("register → verify → login → refresh → 2FA → profile → consents → export → reset → CLI login → delete", async () => {
    const email = `${uniq("life")}@example.test`;
    // ---- register (consents for terms + privacy required, human check single use) ----------------------
    const human_id = await passedHuman("register");
    const noConsent = await callJson("POST", "/v1/account/register", { body: { email, password: PASSWORD, nickname: "Life", human_id, consents: [] } });
    expect(noConsent.status).toBe(400);
    expect(noConsent.body.error.code).toBe("consent_required");
    const wrongHash = await callJson("POST", "/v1/account/register", {
      body: { email, password: PASSWORD, nickname: "Life", human_id, consents: [{ ...(await consent("terms")), sha256: "0".repeat(64) }, await consent("privacy")] },
    });
    expect(wrongHash.body.error.code).toBe("unknown_document");
    const reg = await callJson("POST", "/v1/account/register", {
      body: { email: `  ${email.toUpperCase()} `, password: PASSWORD, nickname: "Life", human_id, consents: [await consent("terms"), await consent("privacy")] },
    });
    expect(reg.status).toBe(202);
    expect(reg.body).toEqual({ status: "check_email" });
    const reuse = await callJson("POST", "/v1/account/register", {
      body: { email, password: PASSWORD, nickname: "Life", human_id, consents: [await consent("terms"), await consent("privacy")] },
    });
    expect(reuse.body.error.code).toBe("human_required"); // single use

    // unverified: login refused
    const early = await passwordLogin(email);
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe("email_unverified");

    const [mail] = await mailboxTokens(email);
    expect(mail.subject).toContain("驗證");
    const v = await callJson("POST", "/v1/account/verify-email", { body: { token: mail.token } });
    expect(v.body).toEqual({ verified: true });
    expect((await callJson("POST", "/v1/account/verify-email", { body: { token: mail.token } })).status).toBe(400); // single use

    // ---- login / me / refresh rotation ------------------------------------------------------------------
    const li = await passwordLogin(email);
    expect(li.status).toBe(200);
    expect(li.body).toMatchObject({ expires_in: 900 });
    let access = li.body.access_token as string;
    let refresh = li.body.refresh_token as string;
    const me = await callJson("GET", "/v1/account/me", { token: access });
    expect(me.body.user).toMatchObject({ email, email_verified: true, twofa: false, roles: [], developer: null, github: null, nickname: "Life" });
    const userId = me.body.user.user_id;
    expect(userId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);

    const rf = await callJson("POST", "/v1/account/refresh", { body: { refresh_token: refresh } });
    expect(rf.status).toBe(200);
    expect(rf.body.refresh_token).not.toBe(refresh);
    expect(rf.body.device_id).toBe(li.body.device_id);
    access = rf.body.access_token;
    refresh = rf.body.refresh_token;

    const devs = await callJson("GET", "/v1/account/devices", { token: access });
    expect(devs.body.items).toHaveLength(1);
    expect(devs.body.items[0]).toMatchObject({ name: "Test PC", platform: "windows", current: true });
    expect(JSON.stringify(devs.body)).not.toMatch(/\d+\.\d+\.\d+\.\d+/); // no IPs stored

    // ---- step-up + 2FA -----------------------------------------------------------------------------------
    const noStep = await callJson("POST", "/v1/account/2fa/setup", { token: access });
    expect(noStep.body.error.code).toBe("step_up_required");
    const badRe = await callJson("POST", "/v1/account/reauth", { token: access, body: { password: "wrong password!!" } });
    expect(badRe.status).toBe(401);
    const re = await callJson("POST", "/v1/account/reauth", { token: access, body: { password: PASSWORD } });
    expect(re.body.expires_in).toBe(600);
    const step = { "X-Step-Up": re.body.step_up_token };
    const setup = await callJson("POST", "/v1/account/2fa/setup", { token: access, headers: step });
    expect(setup.body.otpauth_uri).toMatch(/^otpauth:\/\/totp\/CYW%3ALife\?secret=[A-Z2-7]+&issuer=CYW/);
    const key = base32Decode(setup.body.secret);
    const wrong = await callJson("POST", "/v1/account/2fa/enable", { token: access, body: { code: "000000" } });
    expect(wrong.status).toBe(400);
    const step0 = totpStep(); // one step for the whole flow: a step boundary mid-test must not turn the replay into a fresh code
    const en = await callJson("POST", "/v1/account/2fa/enable", { token: access, body: { code: await hotp(key, step0) } });
    expect(en.status).toBe(200);
    expect(en.body.recovery_codes).toHaveLength(10);
    // the TOTP secret is stored encrypted
    const row = await env.DB.prepare("SELECT totp_secret_enc FROM users WHERE id = ?").bind(userId).first<{ totp_secret_enc: string }>();
    expect(row!.totp_secret_enc).not.toContain(setup.body.secret);

    const mfa = await passwordLogin(email);
    expect(mfa.body).toMatchObject({ mfa_required: true });
    expect(mfa.body.access_token).toBeUndefined();
    const replay = await callJson("POST", "/v1/account/login/2fa", { body: { mfa_token: mfa.body.mfa_token, code: await hotp(key, step0) } });
    expect(replay.status).toBe(401); // the same step was already used for enable
    const viaRecovery = await callJson("POST", "/v1/account/login/2fa", { body: { mfa_token: mfa.body.mfa_token, recovery_code: en.body.recovery_codes[0] } });
    expect(viaRecovery.status).toBe(200);
    const mfa2 = await passwordLogin(email);
    const reused = await callJson("POST", "/v1/account/login/2fa", { body: { mfa_token: mfa2.body.mfa_token, recovery_code: en.body.recovery_codes[0] } });
    expect(reused.status).toBe(401); // recovery codes are single use
    const viaNext = await callJson("POST", "/v1/account/login/2fa", { body: { mfa_token: mfa2.body.mfa_token, code: await hotp(key, step0 + 1) } });
    expect(viaNext.status).toBe(200);
    access = viaNext.body.access_token;

    // reauth now needs the second factor too
    const re2 = await callJson("POST", "/v1/account/reauth", { token: access, body: { password: PASSWORD } });
    expect(re2.body.error.code).toBe("invalid_code");
    const re3 = await callJson("POST", "/v1/account/reauth", { token: access, body: { password: PASSWORD, recovery_code: en.body.recovery_codes[1] } });
    expect(re3.status).toBe(200);
    const step2 = { "X-Step-Up": re3.body.step_up_token };

    // ---- profile (badge/role fields ignored), public profile ----------------------------------------------
    const pr = await callJson("PATCH", "/v1/account/profile", {
      token: access,
      body: { nickname: "Life2", bio: "我寫程式", homepage: "https://example.test/me", avatar_url: "https://example.test/a.png", badges: ["official"], roles: ["ce_admin"] },
    });
    expect(pr.body.user).toMatchObject({ nickname: "Life2", bio: "我寫程式", badges: [], roles: [] });
    expect((await callJson("PATCH", "/v1/account/profile", { token: access, body: { homepage: "http://example.test" } })).status).toBe(400);
    const pub = await callJson("GET", `/v1/users/${userId}`);
    expect(pub.body).toEqual({ user_id: userId, nickname: "Life2", avatar_url: "https://example.test/a.png", bio: "我寫程式", homepage: "https://example.test/me", badges: [], developer: null });

    // ---- consents ----------------------------------------------------------------------------------------
    const c1 = await callJson("POST", "/v1/account/consents", { token: access, body: { ...(await consent("community")), scope: "ce" } });
    expect(c1.status).toBe(201);
    const c2 = await callJson("POST", "/v1/account/consents", { token: access, body: { ...(await consent("community")), scope: "official" } });
    expect(c2.body.error.code).toBe("unknown_document"); // community is in the CE manifest only
    const cl = await callJson("GET", "/v1/account/consents", { token: access });
    expect(cl.body.items.map((x: any) => `${x.scope}:${x.doc}`).sort()).toEqual(["ce:community", "official:privacy", "official:terms"]);

    // ---- feedback works (verified), export contains it -------------------------------------------------------
    const f = await callJson("POST", "/v1/feedback", { token: access, body: feedbackBody({ title: "Lifecycle feedback" }) });
    expect(f.status).toBe(201);
    const ex = await callJson("GET", "/v1/account/export", { token: access });
    expect(ex.body.profile).toMatchObject({ user_id: userId, email, nickname: "Life2", twofa: true });
    expect(ex.body.feedback.map((x: any) => x.id)).toEqual([f.body.feedback.id]);
    expect(ex.body.consents).toHaveLength(3);
    expect(ex.body.devices.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(ex.body)).not.toContain("password_hash");
    expect(JSON.stringify(ex.body)).not.toContain("argon2");
    expect(JSON.stringify(ex.body)).not.toContain(setup.body.secret);

    // ---- CLI device login ----------------------------------------------------------------------------------
    const start = await callJson("POST", "/v1/account/device-login/start", { body: {} });
    expect(start.body).toMatchObject({ interval: 5, expires_in: 900 });
    expect(start.body.user_code).toMatch(/^[B-DF-HJ-NP-TV-XZ]{4}-[B-DF-HJ-NP-TV-XZ]{4}$/);
    const pending = await callJson("POST", "/v1/account/device-login/token", { body: { device_code: start.body.device_code } });
    expect(pending.status).toBe(202);
    expect((await callJson("POST", "/v1/account/device-login/approve", { token: access, body: { user_code: start.body.user_code } })).body.error.code).toBe(
      "step_up_required",
    );
    const appr = await callJson("POST", "/v1/account/device-login/approve", { token: access, headers: step2, body: { user_code: start.body.user_code.toLowerCase() } });
    expect(appr.body).toEqual({ approved: true });
    const cli = await callJson("POST", "/v1/account/device-login/token", { body: { device_code: start.body.device_code } });
    expect(cli.status).toBe(200);
    expect(cli.body.user.user_id).toBe(userId);
    expect((await callJson("POST", "/v1/account/device-login/token", { body: { device_code: start.body.device_code } })).status).toBe(400); // once

    // ---- remote logout of the CLI device ------------------------------------------------------------------------
    const list = await callJson("GET", "/v1/account/devices", { token: access });
    const cliDev = list.body.items.find((d: any) => d.platform === "cli");
    expect((await callJson("DELETE", `/v1/account/devices/${cliDev.id}`, { token: access })).status).toBe(204);
    expect((await callJson("GET", "/v1/account/me", { token: cli.body.access_token })).status).toBe(401);
    expect((await callJson("POST", "/v1/account/refresh", { body: { refresh_token: cli.body.refresh_token } })).status).toBe(401);

    // ---- password reset (human check, revokes every device) -----------------------------------------------------
    const forgot = await callJson("POST", "/v1/account/password/forgot", { body: { email, human_id: await passedHuman("forgot") } });
    expect(forgot.status).toBe(202);
    const unknown = await callJson("POST", "/v1/account/password/forgot", { body: { email: "nobody@example.test", human_id: await passedHuman("forgot") } });
    expect(unknown.status).toBe(202); // same answer
    const resetMail = (await mailboxTokens(email)).find((m) => m.subject.includes("重設"))!;
    const weak = await callJson("POST", "/v1/account/password/reset", { body: { token: resetMail.token, password: "password123" } });
    expect(weak.body.error.code).toBe("weak_password");
    const NEW = "a brand new passphrase 77";
    const reset = await callJson("POST", "/v1/account/password/reset", { body: { token: resetMail.token, password: NEW } });
    expect(reset.body).toEqual({ reset: true });
    expect((await callJson("GET", "/v1/account/me", { token: access })).status).toBe(401);
    expect((await passwordLogin(email, PASSWORD)).status).toBe(401);
    const afterReset = await passwordLogin(email, NEW);
    expect(afterReset.body.mfa_required).toBe(true);
    const back = await callJson("POST", "/v1/account/login/2fa", { body: { mfa_token: afterReset.body.mfa_token, recovery_code: en.body.recovery_codes[2] } });
    access = back.body.access_token;

    // ---- delete (step-up) ---------------------------------------------------------------------------------------
    expect((await callJson("POST", "/v1/account/delete", { token: access })).body.error.code).toBe("step_up_required");
    const re4 = await callJson("POST", "/v1/account/reauth", { token: access, body: { password: NEW, recovery_code: en.body.recovery_codes[3] } });
    const del = await callJson("POST", "/v1/account/delete", { token: access, headers: { "X-Step-Up": re4.body.step_up_token } });
    expect(del.body).toEqual({ deleted: true });
    expect((await passwordLogin(email, NEW)).status).toBe(401);
    const gone = await callJson("GET", `/v1/users/${userId}`);
    expect(gone.body).toMatchObject({ nickname: "已刪除的使用者", avatar_url: null, bio: null, homepage: null });
    const fbAfter = await callJson("GET", `/v1/feedback/${f.body.feedback.id}`);
    expect(fbAfter.body.feedback.author.nickname).toBe("已刪除的使用者");
    const pii = await env.DB.prepare("SELECT email_norm, password_hash, bio, homepage, totp_secret_enc FROM users WHERE id = ?").bind(userId).first();
    expect(pii).toEqual({ email_norm: null, password_hash: null, bio: null, homepage: null, totp_secret_enc: null });
    // the address can register again
    await registerAndVerify({ email });
  });

  it("logout revokes the current device", async () => {
    const { email } = await registerAndVerify();
    const li = await passwordLogin(email);
    expect((await call("POST", "/v1/account/logout", { token: li.body.access_token })).status).toBe(204);
    expect((await callJson("GET", "/v1/account/me", { token: li.body.access_token })).status).toBe(401);
    expect((await callJson("POST", "/v1/account/refresh", { body: { refresh_token: li.body.refresh_token } })).status).toBe(401);
  });

  it("registering an existing address answers 202 and mails the owner instead", async () => {
    const { email } = await registerAndVerify();
    const again = await callJson("POST", "/v1/account/register", {
      body: { email, password: PASSWORD, nickname: "Dup", human_id: await passedHuman("register"), consents: [await consent("terms"), await consent("privacy")] },
    });
    expect(again.status).toBe(202);
    expect(again.body).toEqual({ status: "check_email" });
    const mails = await mailboxTokens(email);
    expect(mails[0].subject).toContain("有人嘗試");
  });
});

describe("Turnstile human check", () => {
  it("page with strict CSP; complete calls siteverify; only `passed` is stored", async () => {
    const h = await callJson("POST", "/v1/human/start", { body: { purpose: "login" } });
    expect(h.body.url).toBe(`http://localhost/v1/human/${h.body.human_id}/page`);
    const page = await call("GET", `/v1/human/${h.body.human_id}/page`);
    expect(page.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    const csp = page.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'nonce-");
    expect(csp).toContain("https://challenges.cloudflare.com");
    expect(page.headers.get("X-Frame-Options")).toBe("DENY");
    const html = await page.text();
    expect(html).toContain('data-sitekey="1x00000000000000000000AA"');

    const TOKEN = "turnstile-token-" + "q".repeat(40);
    const calls: { url: string; body: string }[] = [];
    setOutboundFetch(async (url, init) => {
      calls.push({ url, body: String(init?.body) });
      const ok = new URLSearchParams(String(init?.body)).get("response") === TOKEN;
      return new Response(JSON.stringify({ success: ok }), { headers: { "Content-Type": "application/json" } });
    });
    const bad = await callJson("POST", `/v1/human/${h.body.human_id}/complete`, { body: { token: "wrong" } });
    expect(bad.status).toBe(400);
    expect((await callJson("GET", `/v1/human/${h.body.human_id}`)).body).toEqual({ passed: false });
    const ok = await callJson("POST", `/v1/human/${h.body.human_id}/complete`, { body: { token: TOKEN } });
    expect(ok.body).toEqual({ passed: true });
    expect(calls[1].url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    const form = new URLSearchParams(calls[1].body);
    expect(form.get("secret")).toBe("test-turnstile-secret");
    expect((await callJson("GET", `/v1/human/${h.body.human_id}`)).body).toEqual({ passed: true });
    const row = await env.DB.prepare("SELECT * FROM human_checks WHERE id = ?").bind(h.body.human_id).first();
    expect(JSON.stringify(row)).not.toContain(TOKEN);
    // form-encoded variant (plain HTML form post)
    const h2 = await callJson("POST", "/v1/human/start", { body: { purpose: "register" } });
    const form2 = await callJson("POST", `/v1/human/${h2.body.human_id}/complete`, {
      rawBody: `cf-turnstile-response=${TOKEN}`,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    expect(form2.body).toEqual({ passed: true });
  });
});

describe("mail, legal manifest, cleanup", () => {
  it("Resend adapter posts to the HTTPS API with the secret (production path, mocked)", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    setOutboundFetch(async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: "x" }), { status: 200 });
    });
    await sendViaResend({ ...env, ENVIRONMENT: "production", RESEND_API_KEY: "re_test_key", MAIL_FROM: "CYW <no-reply@example.test>" }, {
      to: "someone@example.test",
      subject: "s",
      text: "t",
    });
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    expect(new Headers(calls[0].init!.headers).get("Authorization")).toBe("Bearer re_test_key");
    expect(JSON.parse(String(calls[0].init!.body))).toEqual({ from: "CYW <no-reply@example.test>", to: ["someone@example.test"], subject: "s", text: "t" });
    await expect(sendViaResend({ ...env, RESEND_API_KEY: "" }, { to: "a@example.test", subject: "s", text: "t" })).rejects.toThrow();
  });

  it("official manifest is served pre-signed byte-for-byte; CE manifest is signed by the short-term key (chain verifies)", async () => {
    const off = await callJson("GET", "/v1/legal/manifest?scope=official");
    const configured = JSON.parse(env.LEGAL_MANIFEST_OFFICIAL_SIGNED!);
    expect(off.body).toEqual({ manifest: configured.manifest, signature: configured.signature });
    expect(JSON.parse(off.body.manifest)).toMatchObject({ version: 1, scope: "official" });
    expect(await verify(off.body.signature, parsePublicKey(env.TEST_PIKARA_PUBLIC), { message: new TextEncoder().encode(off.body.manifest) })).toMatchObject({ ok: true });
    const node = await fetch(`${env.TEST_COLLECTOR_URL}/verify`, { method: "POST", body: JSON.stringify({ message: off.body.manifest, signature: off.body.signature, public_key: env.TEST_PIKARA_PUBLIC }) });
    expect(((await node.json()) as { ok: boolean }).ok).toBe(true);

    const ce = await callJson("GET", "/v1/legal/manifest?scope=ce");
    expect(JSON.parse(ce.body.manifest)).toMatchObject({ version: 1, scope: "ce" });
    expect(ce.body.cert).toEqual(JSON.parse(env.CE_SIGNING_CERT!)); // passed through unmodified
    expect(ce.body.revocations).toEqual(JSON.parse(env.CE_REVOCATIONS!));
    const chain = await fetch(`${env.TEST_COLLECTOR_URL}/verify-chain`, {
      method: "POST",
      body: JSON.stringify({ content: ce.body.manifest, signature: ce.body.signature, cert: ce.body.cert, revocations: ce.body.revocations, purpose: "ce-legal" }),
    });
    expect(await chain.json()).toMatchObject({ ok: true, serial: 7 });
  });

  it("scheduled cleanup deletes expired limiter rows, tokens and dedupe keys", async () => {
    const t = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES ('test:old', 0, 5, ?), ('test:new', 0, 5, ?)")
      .bind(t - 10, t + 1000)
      .run();
    await env.DB.prepare("INSERT INTO ce_download_dedupe (key, expires_at) VALUES ('old-dedupe', ?)").bind(t - 1).run();
    const res = await cleanup(env);
    expect(res.rate_limits).toBeGreaterThanOrEqual(1);
    expect(res.ce_download_dedupe).toBeGreaterThanOrEqual(1);
    expect(await env.DB.prepare("SELECT key FROM rate_limits WHERE key LIKE 'test:%'").all().then((r) => r.results.map((x: any) => x.key))).toEqual(["test:new"]);
    // the cron entry point runs the same cleanup
    await env.DB.prepare("INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES ('test:old2', 0, 1, ?)").bind(t - 10).run();
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController({ scheduledTime: Date.now(), cron: "17 * * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await env.DB.prepare("SELECT key FROM rate_limits WHERE key = 'test:old2'").first()).toBeNull();
  });
});
