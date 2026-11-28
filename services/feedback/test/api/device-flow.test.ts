// GitHub OAuth device flow with a mocked GitHub: start, pending, slow_down, success, errors.
import { describe, expect, it } from "vitest";
import { callJson, env, jsonRes, login, mockGitHub, uniq } from "../helpers";

describe("device flow", () => {
  it("start → pending → slow_down → success; the GitHub user token is never returned or stored", async () => {
    const ghLogin = uniq("gh");
    const ghId = Math.floor(Math.random() * 1e9);
    const USER_TOKEN = "gho_" + "Z".repeat(36);
    let polls = 0;
    const calls = mockGitHub((c) => {
      if (c.url === "https://github.com/login/device/code") {
        return jsonRes({
          device_code: "dev-code-123",
          user_code: "ABCD-1234",
          verification_uri: "https://github.com/login/device",
          interval: 5,
          expires_in: 900,
        });
      }
      if (c.url === "https://github.com/login/oauth/access_token") {
        polls++;
        if (polls === 1) return jsonRes({ error: "authorization_pending" });
        if (polls === 2) return jsonRes({ error: "slow_down", interval: 10 });
        return jsonRes({ access_token: USER_TOKEN, token_type: "bearer", scope: "" });
      }
      if (c.url === "https://api.github.com/user") {
        expect(c.headers.get("Authorization")).toBe(`Bearer ${USER_TOKEN}`);
        return jsonRes({ id: ghId, login: ghLogin, avatar_url: "https://avatars.example/u.png", created_at: "2015-01-01T00:00:00Z" });
      }
      return jsonRes({}, 404);
    });

    const start = await callJson("POST", "/v1/auth/device");
    expect(start.status).toBe(200);
    expect(start.body).toEqual({
      device_code: "dev-code-123",
      user_code: "ABCD-1234",
      verification_uri: "https://github.com/login/device",
      interval: 5,
      expires_in: 900,
    });
    expect(calls[0].body).toEqual({ client_id: "Iv1.test-client-id", scope: "" });
    expect(calls[0].headers.get("User-Agent")).toBe("cyw-feedback");
    expect(calls[0].body).not.toHaveProperty("client_secret");

    const p1 = await callJson("POST", "/v1/auth/token", { body: { device_code: "dev-code-123" } });
    expect(p1.status).toBe(202);
    expect(p1.body).toEqual({ pending: true, interval: 5 });

    const p2 = await callJson("POST", "/v1/auth/token", { body: { device_code: "dev-code-123", interval: 5 } });
    expect(p2.status).toBe(202);
    expect(p2.body).toEqual({ pending: true, interval: 10 });

    // GitHub sign-in only works for an account that linked this GitHub id first
    const unlinked = await callJson("POST", "/v1/auth/token", { body: { device_code: "dev-code-123", interval: 10 } });
    expect(unlinked.status).toBe(404);
    expect(unlinked.body.error.code).toBe("github_not_linked");
    const acct = await login("user", uniq("acct"), { github_login: ghLogin, github_id: ghId });

    const ok = await callJson("POST", "/v1/auth/github/poll", { body: { device_code: "dev-code-123", interval: 10, device_name: "Laptop", platform: "windows" } });
    expect(ok.status).toBe(200);
    expect(ok.body.access_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(ok.body.refresh_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(ok.body.expires_in).toBe(900);
    expect(ok.body.user).toMatchObject({ user_id: acct.user_id, github: { github_id: ghId, login: ghLogin } });
    expect(JSON.stringify(ok.body)).not.toContain(USER_TOKEN);
    const tokenCall = calls.find((c) => c.url.endsWith("/access_token"))!;
    expect(tokenCall.body.grant_type).toBe("urn:ietf:params:oauth:grant-type:device_code");

    const me = await callJson("GET", "/v1/me", { token: ok.body.access_token });
    expect(me.body.user).toMatchObject({ user_id: acct.user_id, github_id: ghId, role: "user" });

    // nothing in D1 contains the GitHub user token or the raw access / refresh tokens
    const dump = JSON.stringify([
      (await env.DB.prepare("SELECT * FROM users").all()).results,
      (await env.DB.prepare("SELECT * FROM sessions").all()).results,
      (await env.DB.prepare("SELECT * FROM refresh_tokens").all()).results,
    ]);
    expect(dump).not.toContain(USER_TOKEN);
    expect(dump).not.toContain(ok.body.access_token);
    expect(dump).not.toContain(ok.body.refresh_token);
  });

  it("linking GitHub to the signed-in account (token discarded) and the taken case", async () => {
    const ghId = Math.floor(Math.random() * 1e9) + 5;
    const ghLogin = uniq("ghl");
    mockGitHub((c) => {
      if (c.url.endsWith("/access_token")) return jsonRes({ access_token: "gho_" + "Y".repeat(36) });
      if (c.url === "https://api.github.com/user") return jsonRes({ id: ghId, login: ghLogin, avatar_url: null, created_at: "2016-01-01T00:00:00Z" });
      return jsonRes({}, 404);
    });
    const a = await login("user");
    const r = await callJson("POST", "/v1/account/github/poll", { token: a.token, body: { device_code: "x" } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ github_id: ghId, login: ghLogin });
    const me = await callJson("GET", "/v1/account/me", { token: a.token });
    expect(me.body.user.github).toEqual({ github_id: ghId, login: ghLogin });
    const b = await login("user");
    const taken = await callJson("POST", "/v1/account/github/poll", { token: b.token, body: { device_code: "x" } });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe("github_taken");
  });

  it("expired_token and access_denied → 400", async () => {
    for (const error of ["expired_token", "access_denied"]) {
      mockGitHub(() => jsonRes({ error }));
      const r = await callJson("POST", "/v1/auth/token", { body: { device_code: "x" } });
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe(error);
    }
    mockGitHub(() => jsonRes({ error: "incorrect_device_code" }));
    const r = await callJson("POST", "/v1/auth/token", { body: { device_code: "x" } });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("device_flow_failed");
  });

  it("missing device_code → 400 invalid_body", async () => {
    mockGitHub(() => jsonRes({}));
    const r = await callJson("POST", "/v1/auth/token", { body: {} });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("invalid_body");
  });

  it("not configured → 503", async () => {
    const r = await callJson("POST", "/v1/auth/device", { env: { GITHUB_OAUTH_CLIENT_ID: "" } });
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe("not_configured");
  });
});
