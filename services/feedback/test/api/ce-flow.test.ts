// CE publish → review → signed index, ownership checks, public detail, download stats, boards routing.
// Also writes test/fixtures/ce-index.generated.json (throwaway CE root key) for the Rust minisign-verify tests.
import { beforeEach, describe, expect, it } from "vitest";
import { parsePublicKey, verify } from "../../src/minisign";
import { call, callJson, env, feedbackBody, login, su, uniq } from "../helpers";
import { consent, gh, installGitHubMock, newDeveloper, newSoftware, reviewer, signedRelease, submitAndApprove } from "../phase2-helpers";

beforeEach(() => installGitHubMock());

async function index() {
  const r = await callJson("GET", "/v1/ce/index");
  expect(r.status).toBe(200);
  return { ...r.body, parsed: JSON.parse(r.body.index) };
}

describe("CE publishing", () => {
  it("developer → key review → draft → ownership → submission → review → signed index (+ Node-verified fixture)", async () => {
    const before = await index();
    const dev = await newDeveloper({ approveKey: false });
    const me = await callJson("GET", "/v1/account/me", { token: dev.author.token });
    expect(me.body.user.developer).toMatchObject({ namespace: dev.namespace, key: { approved: null, pending: dev.key.keyIdHex } });

    // the key is not usable before review
    const sw = await newSoftware(dev, { name: "Hello" });
    expect(sw.id).toBe(`ce:${dev.namespace}/Hello`);
    expect(sw.status).toBe("draft");
    expect(sw.ownership).toMatchObject({ verified: false, file: { path: ".cyw-ce/owner.json" } });
    const assets = await signedRelease(sw.repo, "v1.0.0", dev.key);
    const early = await callJson("POST", `/v1/developer/software/${sw.path}/submissions`, {
      token: dev.author.token,
      headers: su(dev.author),
      body: { kind: "listing", version: "1.0.0", tag: "v1.0.0", assets },
    });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe("no_approved_key");

    const rv = await reviewer();
    const queue = await callJson("GET", "/v1/review/queue", { token: rv.token });
    expect(queue.body.keys.map((k: any) => k.developer_id)).toContain(dev.developerId);
    const kr = await callJson("POST", `/v1/review/keys/${dev.developerId}`, { token: rv.token, headers: su(rv), body: { decision: "approve" } });
    expect(kr.body.key).toEqual({ key_id: dev.key.keyIdHex, status: "approved" });

    // submission: the server fetches the release, checks digests, downloads, verifies the minisig
    const sub = await callJson("POST", `/v1/developer/software/${sw.path}/submissions`, {
      token: dev.author.token,
      headers: su(dev.author),
      body: { kind: "listing", version: "1.0.0", tag: "v1.0.0", assets },
    });
    expect(sub.status, JSON.stringify(sub.body)).toBe(201);
    expect(sub.body.submission).toMatchObject({ status: "pending_review", key_id: dev.key.keyIdHex, needs_human_review: false });
    expect(sub.body.submission.assets[0].size).toBeGreaterThan(0);
    expect(gh.calls.some((c) => c.startsWith(`GET https://github.com/${sw.repo}/releases/download/v1.0.0/Hello.exe.minisig`))).toBe(true);
    expect(gh.calls.some((c) => c.startsWith("GET https://objects.githubusercontent.com/"))).toBe(true);

    // not public before approval
    expect((await callJson("GET", `/v1/ce/software/${sw.path}`)).status).toBe(404);
    expect((await index()).parsed.software.some((s: any) => s.id === sw.id)).toBe(false);

    const q2 = await callJson("GET", "/v1/review/queue", { token: rv.token });
    const item = q2.body.submissions.find((s: any) => s.id === sub.body.submission.id);
    expect(item).toMatchObject({ software_id: sw.id, version: "1.0.0", tag: "v1.0.0", key_id: dev.key.keyIdHex });
    const appr = await callJson("POST", `/v1/review/submissions/${sub.body.submission.id}`, { token: rv.token, headers: su(rv), body: { decision: "approve", notes: "looks fine" } });
    expect(appr.status).toBe(200);
    expect(appr.body.index_sequence).toBeGreaterThan(before.parsed.sequence);

    // ---- the signed index --------------------------------------------------------------------------------
    const idx = await index();
    expect(idx.parsed.version).toBe(1);
    expect(idx.parsed.sequence).toBe(appr.body.index_sequence);
    expect(idx.parsed.authors[dev.namespace]).toEqual({
      user_id: dev.author.user_id,
      nickname: dev.author.login,
      key_id: dev.key.keyIdHex,
      public_key: dev.key.publicLine,
      verified: false,
    });
    const entry = idx.parsed.software.find((s: any) => s.id === sw.id);
    expect(entry).toMatchObject({
      name: "Hello",
      kind: "app",
      namespace: dev.namespace,
      repo: sw.repo,
      license: "MIT",
      maintainers: [dev.author.user_id],
      feedback: { mode: "cyw", url: null },
    });
    expect(entry.versions[0]).toMatchObject({ version: "1.0.0", tag: "v1.0.0" });
    expect(entry.versions[0].assets[0]).toEqual({
      platform: "windows-x86_64",
      name: "Hello.exe",
      sha256: assets[0].sha256,
      size: expect.any(Number),
      kind: "portable",
      launch: null,
      signature: "Hello.exe.minisig",
    });
    // the index is signed by the short-term key (prehashed) and carries the root-issued cert + revocations unmodified
    expect(idx.cert).toEqual(JSON.parse(env.CE_SIGNING_CERT!));
    expect(idx.revocations).toEqual(JSON.parse(env.CE_REVOCATIONS!));
    const pub = parsePublicKey(JSON.parse(idx.cert.cert).public_key);
    expect(pub.keyIdHex).toBe(env.TEST_CE_SIGNING_KEY_ID);
    const v = await verify(idx.signature, pub, { message: new TextEncoder().encode(idx.index) });
    expect(v).toMatchObject({ ok: true });
    expect((v as { trustedComment: string }).trustedComment).toContain(`sequence:${idx.parsed.sequence}`);
    expect((v as { trustedComment: string }).trustedComment).toContain("cert:7");
    // the root key cannot have signed it (it is not in the Worker)
    expect(await verify(idx.signature, parsePublicKey(env.TEST_CE_ROOT_PUBLIC), { message: new TextEncoder().encode(idx.index) })).toMatchObject({ ok: false, reason: "key_mismatch" });
    // …full chain root → cert → index in the independent Node verifier, which also writes the fixture for the Rust tests
    const fx = await fetch(`${env.TEST_COLLECTOR_URL}/ce-index`, {
      method: "POST",
      body: JSON.stringify({ index: idx.index, signature: idx.signature, cert: idx.cert, revocations: idx.revocations }),
    });
    const fxr = (await fx.json()) as { ok: boolean; path: string; serial: number };
    expect(fxr).toMatchObject({ ok: true, serial: 7 });
    expect(fxr.path).toMatch(/ce-index\.generated\.json$/);
    // a tampered index fails
    expect(await verify(idx.signature, pub, { message: new TextEncoder().encode(idx.index.replace("Hello", "Hellx")) })).toMatchObject({ ok: false });

    // ---- public detail, stats -------------------------------------------------------------------------
    const detail = await callJson("GET", `/v1/ce/software/${sw.path}`);
    expect(detail.body.software).toMatchObject({
      id: sw.id,
      status: "listed",
      downloads_total: 0,
      verification: { ownership: { verified: true, method: "file" }, author_key: { approved: true, key_id: dev.key.keyIdHex }, developer_verified: false },
    });
    expect(detail.body.software.maintainers[0]).toMatchObject({ user_id: dev.author.user_id, role: "owner" });
    const ip = "198.51.100.23";
    const d1 = await callJson("POST", "/v1/ce/stats/download", { ip, body: { software_id: sw.id, version: "1.0.0" } });
    const d2 = await callJson("POST", "/v1/ce/stats/download", { ip, body: { software_id: sw.id, version: "1.0.0" } });
    const d3 = await callJson("POST", "/v1/ce/stats/download", { ip: "198.51.100.24", body: { software_id: sw.id, version: "1.0.0" } });
    expect([d1.body.counted, d2.body.counted, d3.body.counted]).toEqual([true, false, true]);
    expect((await callJson("GET", `/v1/ce/software/${sw.path}`)).body.software.downloads_total).toBe(2);
    expect((await callJson("POST", "/v1/ce/stats/download", { body: { software_id: sw.id, version: "9.9.9" } })).status).toBe(404);
    const dd = await env.DB.prepare("SELECT key, expires_at FROM ce_download_dedupe").all<{ key: string; expires_at: number }>();
    expect(dd.results.every((r) => !r.key.includes("198.51") && r.expires_at <= Math.floor(Date.now() / 1000) + 48 * 3600)).toBe(true);

    // ---- update → sequence grows ------------------------------------------------------------------------
    const up = await submitAndApprove(dev, sw, "1.1.0", "update");
    expect(up.sequence).toBeGreaterThan(idx.parsed.sequence);
    const idx2 = await index();
    expect(idx2.parsed.software.find((s: any) => s.id === sw.id).versions.map((x: any) => x.version)).toEqual(["1.1.0", "1.0.0"]);
    const dupVersion = await callJson("POST", `/v1/developer/software/${sw.path}/submissions`, {
      token: dev.author.token,
      headers: su(dev.author),
      body: { kind: "update", version: "1.1.0", tag: "v1.1.0", assets: await signedRelease(sw.repo, "v1.1.0", dev.key) },
    });
    expect(dupVersion.body.error.code).toBe("version_exists");
  });

  it("ownership via GitHub permissions (fresh device flow; token discarded) and the owner file mismatch", async () => {
    const dev = await newDeveloper();
    const ghId = 777000 + Math.floor(Math.random() * 1000);
    await login("user", dev.author.login, { github_login: `${dev.namespace}-gh`, github_id: ghId }); // links GitHub (dev shortcut)
    const name = "Perm" + uniq("").replace(/[^A-Za-z0-9]/g, "").slice(-6);
    const repo = `${dev.namespace}/${name.toLowerCase()}`;
    const r = await callJson("POST", "/v1/developer/software", {
      token: dev.author.token,
      body: {
        name,
        kind: "cli",
        repo,
        license: "Apache-2.0",
        tagline: "t",
        description: "d",
        feedback: { mode: "github", url: `https://github.com/${repo}/issues` },
        security: { private_reports: true },
      },
    });
    expect(r.status).toBe(201);
    const path = encodeURIComponent(r.body.software.id);
    // owner file with a wrong nonce
    gh.ownerFiles.set(repo, { user_id: dev.author.user_id, nonce: "wrong" });
    const bad = await callJson("POST", `/v1/developer/software/${path}/verify/file`, { token: dev.author.token });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("owner_file_mismatch");

    const USER_TOKEN = "gho_" + "P".repeat(36);
    let seenRepoCall = "";
    gh.extra = (url, init) => {
      if (url.endsWith("/access_token")) return new Response(JSON.stringify({ access_token: USER_TOKEN }));
      if (url === "https://api.github.com/user") return new Response(JSON.stringify({ id: ghId, login: `${dev.namespace}-gh`, created_at: "2015-01-01T00:00:00Z" }));
      if (url === `https://api.github.com/repos/${repo}`) {
        seenRepoCall = new Headers(init?.headers).get("Authorization") ?? "";
        return new Response(JSON.stringify({ permissions: { admin: false, maintain: gh.permissions.get(repo)?.maintain ?? false } }));
      }
      return null;
    };
    const denied = await callJson("POST", `/v1/developer/software/${path}/verify/github`, { token: dev.author.token, body: { device_code: "dc" } });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("not_repo_admin");
    gh.permissions.set(repo, { admin: false, maintain: true });
    const ok = await callJson("POST", `/v1/developer/software/${path}/verify/github`, { token: dev.author.token, body: { device_code: "dc" } });
    expect(ok.body).toEqual({ ownership: { verified: true, method: "github" } });
    expect(seenRepoCall).toBe(`Bearer ${USER_TOKEN}`);
    const dump = JSON.stringify((await env.DB.prepare("SELECT * FROM ce_ownership").all()).results);
    expect(dump).not.toContain(USER_TOKEN);
    gh.extra = null;
  });
});

describe("boards routing", () => {
  it("official vs CE boards, external tracker 409, security visibility, recipient, encoded board ids", async () => {
    const dev = await newDeveloper();
    const sw = await newSoftware(dev, { name: "Boardy" });
    await submitAndApprove(dev, sw, "0.1.0", "listing");

    const cfgOfficial = await callJson("GET", "/v1/boards/official/config");
    expect(cfgOfficial.body).toMatchObject({ mode: "cyw", url: null, security: { private_reports: true } });
    const cfg = await callJson("GET", `/v1/boards/${sw.path}/config`);
    expect(sw.path).toMatch(/^ce%3A/);
    expect(cfg.body).toEqual({
      mode: "cyw",
      url: null,
      categories: [
        { id: "bug", label: "錯誤" },
        { id: "crash", label: "當機" },
      ],
      templates: { bug: "重現步驟：" },
      security: { private_reports: true, contact_url: "https://example.test/security" },
    });
    const rec = await callJson("GET", `/v1/boards/${sw.path}/recipient`);
    expect(rec.body.members).toEqual([dev.author.login]);
    expect(rec.body.label).toContain("Boardy");
    expect(rec.body.visibility_note).toContain("安全性回報");
    expect((await callJson("GET", "/v1/boards/official/recipient")).body.label).toBe("Pikara 官方團隊");
    expect((await callJson("GET", "/v1/boards/ce%3Anobody%2FNothing/config")).status).toBe(404);

    // CE feedback: product = the software, custom categories
    const reporter = await login("user");
    const ok = await callJson("POST", "/v1/feedback", {
      token: reporter.token,
      body: feedbackBody({ board: sw.id, product: undefined, category: "crash", environment: null, consent: { content: true, environment: false, preview_sha256: "a".repeat(64) } }),
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.feedback).toMatchObject({ board: sw.id, product: sw.id, category: "crash", visibility: "public" });
    const badCat = await callJson("POST", "/v1/feedback", { token: reporter.token, body: feedbackBody({ board: sw.id, product: undefined, category: "feature" }) });
    expect(badCat.status).toBe(400);
    // official board accepts only official products
    const notOfficial = await callJson("POST", "/v1/feedback", { token: reporter.token, body: feedbackBody({ board: "official", product: sw.id }) });
    expect(notOfficial.body.error.code).toBe("invalid_body");

    // security report: visible only to the reporter and the software's owners/maintainers
    const sec = await callJson("POST", "/v1/feedback", {
      token: reporter.token,
      body: feedbackBody({ board: sw.id, product: undefined, category: "bug", visibility: "security", title: "Security hole here" }),
    });
    expect(sec.status).toBe(201);
    const stranger = await login("user");
    expect((await callJson("GET", `/v1/feedback/${sec.body.feedback.id}`, { token: stranger.token })).status).toBe(404);
    expect((await callJson("GET", `/v1/feedback/${sec.body.feedback.id}`)).status).toBe(404);
    expect((await callJson("GET", `/v1/feedback/${sec.body.feedback.id}`, { token: reporter.token })).status).toBe(200);
    expect((await callJson("GET", `/v1/feedback/${sec.body.feedback.id}`, { token: dev.author.token })).status).toBe(200);
    const listAnon = await callJson("GET", `/v1/feedback?board=${sw.path}`);
    expect(listAnon.body.items.map((i: any) => i.id)).toEqual([ok.body.feedback.id]);
    const listOwner = await callJson("GET", `/v1/feedback?board=${sw.path}`, { token: dev.author.token });
    expect(listOwner.body.items.map((i: any) => i.id).sort()).toEqual([ok.body.feedback.id, sec.body.feedback.id].sort());
    // board staff (the CE owner) triages; official staff have no rights on a CE board
    const officialDev = await login("developer");
    expect((await callJson("PATCH", `/v1/feedback/${ok.body.feedback.id}`, { token: officialDev.token, body: { status: "triaged" } })).status).toBe(403);
    expect((await callJson("PATCH", `/v1/feedback/${ok.body.feedback.id}`, { token: dev.author.token, body: { status: "triaged" } })).status).toBe(200);
    const reply = await callJson("POST", `/v1/feedback/${ok.body.feedback.id}/comments`, { token: dev.author.token, body: { body: "Thanks!", official: true } });
    expect(reply.status).toBe(201);

    // external tracker → 409 with the url (client shows the link, never "已送出")
    const ext = await newSoftware(dev, { name: "Exty", feedback: { mode: "external", url: "https://tracker.example.test/exty" } });
    await submitAndApprove(dev, ext, "1.0.0", "listing");
    const r409 = await callJson("POST", "/v1/feedback", { token: reporter.token, body: feedbackBody({ board: ext.id, product: undefined, category: "bug" }) });
    expect(r409.status).toBe(409);
    expect(r409.body.error).toMatchObject({ code: "external_tracker", url: "https://tracker.example.test/exty" });
    const cfgExt = await callJson("GET", `/v1/boards/${ext.path}/config`);
    expect(cfgExt.body).toMatchObject({ mode: "external", url: "https://tracker.example.test/exty" });

    // unlisted (draft) software has no board
    const draft = await newSoftware(dev, { name: "Drafty" });
    const reporter2 = await login("user"); // the first reporter used up feedback.create (5/hour)
    expect((await callJson("POST", "/v1/feedback", { token: reporter2.token, body: feedbackBody({ board: draft.id, product: undefined, category: "bug" }) })).status).toBe(404);
    void call;
  });
});

describe("consents for developers", () => {
  it("developer apply needs the CE developer + publishing consents", async () => {
    const u = await login("user");
    const r = await callJson("POST", "/v1/developer/apply", { token: u.token, body: { namespace: `x${uniq("").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10)}`, display_name: "X", accept: [await consent("developer")] } });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("consent_required");
  });
});
