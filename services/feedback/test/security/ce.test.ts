// CE security: permission isolation (author A vs B vs official board), reviewer self-review, author key change
// re-review, unsigned / wrongly signed releases, digest checks, declarations rules, asset validation.
import { beforeEach, describe, expect, it } from "vitest";
import { BOOTSTRAP_MAINTAINER, callJson, feedbackBody, login, serviceToken, su, uniq } from "../helpers";
import {
  addRelease,
  gh,
  installGitHubMock,
  makeAuthorKey,
  newDeveloper,
  newSoftware,
  reviewer,
  sha256Hex,
  signBytes,
  signLegacy,
  signedRelease,
  submitAndApprove,
  type Dev,
} from "../phase2-helpers";

beforeEach(() => installGitHubMock());
const enc = new TextEncoder();

function submit(dev: Dev, path: string, body: Record<string, unknown>, headers: Record<string, string> = su(dev.author)) {
  return callJson("POST", `/v1/developer/software/${path}/submissions`, { token: dev.author.token, headers, body });
}

describe("permission isolation", () => {
  it("author B never sees or changes author A's software, private feedback, keys or admin", async () => {
    const A = await newDeveloper();
    const B = await newDeveloper();
    const swA = await newSoftware(A, { name: "Alpha" });
    await submitAndApprove(A, swA, "1.0.0", "listing");
    const reporter = await login("user");
    const sec = await callJson("POST", "/v1/feedback", {
      token: reporter.token,
      body: feedbackBody({ board: swA.id, product: undefined, category: "bug", visibility: "security", title: "Private vuln report" }),
    });
    expect(sec.status).toBe(201);
    const pub = await callJson("POST", "/v1/feedback", { token: reporter.token, body: feedbackBody({ board: swA.id, product: undefined, category: "bug" }) });
    const cm = await callJson("POST", `/v1/feedback/${pub.body.feedback.id}/comments`, { token: reporter.token, body: { body: "hello" } });

    const asB = { token: B.author.token, headers: su(B.author) };
    expect((await callJson("GET", `/v1/developer/software/${swA.path}`, asB)).status).toBe(404);
    expect((await callJson("GET", `/v1/developer/software/${swA.path}/submissions`, asB)).status).toBe(404);
    expect((await callJson("PUT", `/v1/developer/software/${swA.path}/members/${B.author.user_id}`, { ...asB, body: { role: "owner" } })).status).toBe(404);
    expect((await callJson("POST", `/v1/developer/software/${swA.path}/submissions`, { ...asB, body: { kind: "update", version: "9.0.0", tag: "v9", assets: await signedRelease(swA.repo, "v9", B.key) } })).status).toBe(404);
    expect((await callJson("POST", `/v1/developer/software/${swA.path}/verify/file`, asB)).status).toBe(404);
    expect((await callJson("GET", `/v1/feedback/${sec.body.feedback.id}`, asB)).status).toBe(404);
    expect((await callJson("GET", `/v1/feedback?board=${swA.path}`, asB)).body.items.map((i: any) => i.id)).toEqual([pub.body.feedback.id]);
    expect((await callJson("PATCH", `/v1/feedback/${pub.body.feedback.id}`, { ...asB, body: { status: "triaged" } })).status).toBe(403);
    expect((await callJson("POST", `/v1/feedback/${pub.body.feedback.id}/comments`, { ...asB, body: { body: "x", official: true } })).status).toBe(403);
    expect((await callJson("DELETE", `/v1/comments/${cm.body.comment.id}`, asB)).status).toBe(403);
    expect((await callJson("GET", "/v1/review/queue", asB)).status).toBe(403);
    expect((await callJson("POST", `/v1/review/keys/${A.developerId}`, { ...asB, body: { decision: "reject" } })).status).toBe(403);
    expect((await callJson("GET", "/v1/admin/abuse", asB)).status).toBe(403);
    expect((await callJson("GET", "/v1/admin/tokens", asB)).status).toBe(403);
    const mine = await callJson("GET", "/v1/developer/software", asB);
    expect(mine.body.items.map((s: any) => s.id)).not.toContain(swA.id);
    // A sees its own, with role
    const minesA = await callJson("GET", "/v1/developer/software", { token: A.author.token });
    expect(minesA.body.items.find((s: any) => s.id === swA.id)).toMatchObject({ role: "owner", status: "listed" });

    // official board security reports are invisible to CE authors
    const offSec = await callJson("POST", "/v1/feedback", { token: reporter.token, body: feedbackBody({ visibility: "security", title: "Official security issue" }) });
    expect(offSec.status).toBe(201);
    expect((await callJson("GET", `/v1/feedback/${offSec.body.feedback.id}`, { token: A.author.token })).status).toBe(404);
    expect((await callJson("GET", `/v1/feedback/${offSec.body.feedback.id}`, { token: (await login("developer")).token })).status).toBe(404); // staff, not maintainer
    expect((await callJson("GET", `/v1/feedback/${offSec.body.feedback.id}`, { token: (await login("maintainer", BOOTSTRAP_MAINTAINER)).token })).status).toBe(200);
    // a CE admin sees CE security reports
    const ceAdmin = await login("ce_admin");
    expect((await callJson("GET", `/v1/feedback/${sec.body.feedback.id}`, { token: ceAdmin.token })).status).toBe(200);
  });

  it("members: owner adds a triager (step-up); triagers can triage but not submit", async () => {
    const A = await newDeveloper();
    const sw = await newSoftware(A);
    const t = await login("user");
    expect((await callJson("PUT", `/v1/developer/software/${sw.path}/members/${t.user_id}`, { token: A.author.token, body: { role: "triager" } })).body.error.code).toBe(
      "step_up_required",
    );
    const put = await callJson("PUT", `/v1/developer/software/${sw.path}/members/${t.user_id}`, { token: A.author.token, headers: su(A.author), body: { role: "triager" } });
    expect(put.body).toEqual({ member: { user_id: t.user_id, role: "triager" } });
    const sub = await callJson("POST", `/v1/developer/software/${sw.path}/submissions`, {
      token: t.token,
      headers: su(t),
      body: { kind: "listing", version: "1.0.0", tag: "v1", assets: await signedRelease(sw.repo, "v1", A.key) },
    });
    expect(sub.status).toBe(403);
    expect((await callJson("PUT", `/v1/developer/software/${sw.path}/members/${A.author.user_id}`, { token: A.author.token, headers: su(A.author), body: { role: "maintainer" } })).body.error.code).toBe("last_owner");
  });
});

describe("review", () => {
  it("reviewers cannot review their own software or key", async () => {
    const rv = await login("ce_reviewer", uniq("selfrev"));
    // the reviewer is also a developer
    const ns = `self-${uniq("").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12)}`;
    const { consent } = await import("../phase2-helpers");
    expect((await callJson("POST", "/v1/developer/apply", { token: rv.token, body: { namespace: ns, display_name: "Self", accept: [await consent("developer"), await consent("publishing")] } })).status).toBe(201);
    const key = await makeAuthorKey();
    await callJson("PUT", "/v1/developer/key", { token: rv.token, headers: su(rv), body: { public_key: key.publicLine } });
    const devId = (await callJson("GET", "/v1/account/me", { token: rv.token })).body.user.developer.developer_id;
    const own = await callJson("POST", `/v1/review/keys/${devId}`, { token: rv.token, headers: su(rv), body: { decision: "approve" } });
    expect(own.status).toBe(403);
    expect(own.body.error.code).toBe("self_review");
    const other = await reviewer();
    expect((await callJson("POST", `/v1/review/keys/${devId}`, { token: other.token, headers: su(other), body: { decision: "approve" } })).status).toBe(200);
    const dev: Dev = { author: rv, key, namespace: ns, developerId: devId };
    const sw = await newSoftware(dev);
    const s = await submit(dev, sw.path, { kind: "listing", version: "1.0.0", tag: "v1.0.0", assets: await signedRelease(sw.repo, "v1.0.0", key) });
    expect(s.status).toBe(201);
    const q = await callJson("GET", "/v1/review/queue", { token: rv.token });
    expect(q.body.submissions.map((x: any) => x.id)).not.toContain(s.body.submission.id);
    const selfApprove = await callJson("POST", `/v1/review/submissions/${s.body.submission.id}`, { token: rv.token, headers: su(rv), body: { decision: "approve" } });
    expect(selfApprove.status).toBe(403);
    expect(selfApprove.body.error.code).toBe("self_review");
    // a decision needs step-up
    expect((await callJson("POST", `/v1/review/submissions/${s.body.submission.id}`, { token: other.token, body: { decision: "approve" } })).body.error.code).toBe("step_up_required");
  });

  it("an author key change needs re-review before it can sign anything", async () => {
    const A = await newDeveloper();
    const sw = await newSoftware(A);
    await submitAndApprove(A, sw, "1.0.0", "listing");
    const newKey = await makeAuthorKey();
    const put = await callJson("PUT", "/v1/developer/key", { token: A.author.token, headers: su(A.author), body: { public_key: newKey.publicLine } });
    expect(put.body.key).toEqual({ key_id: newKey.keyIdHex, status: "pending_review", usable: false });
    // signed with the new (unreviewed) key → rejected
    const r = await submit(A, sw.path, { kind: "update", version: "1.1.0", tag: "v1.1.0", assets: await signedRelease(sw.repo, "v1.1.0", newKey) });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("submission_invalid");
    expect(r.body.error.reasons[0]).toMatch(/^signature_key_mismatch \(Hello\.exe\)/);
    // the index still lists the old key
    let idx = JSON.parse((await callJson("GET", "/v1/ce/index")).body.index);
    expect(idx.authors[A.namespace].key_id).toBe(A.key.keyIdHex);
    // a pending submission signed with the old key is voided when the new key is approved
    const old = await submit(A, sw.path, { kind: "update", version: "1.2.0", tag: "v1.2.0", assets: await signedRelease(sw.repo, "v1.2.0", A.key) });
    expect(old.status).toBe(201);
    const rv = await reviewer();
    expect((await callJson("POST", `/v1/review/keys/${A.developerId}`, { token: rv.token, headers: su(rv), body: { decision: "approve" } })).status).toBe(200);
    const late = await callJson("POST", `/v1/review/submissions/${old.body.submission.id}`, { token: rv.token, headers: su(rv), body: { decision: "approve" } });
    expect(late.status).toBe(409);
    idx = JSON.parse((await callJson("GET", "/v1/ce/index")).body.index);
    expect(idx.authors[A.namespace]).toMatchObject({ key_id: newKey.keyIdHex, public_key: newKey.publicLine });
    // now the new key works
    const ok = await submit({ ...A, key: newKey }, sw.path, { kind: "update", version: "1.3.0", tag: "v1.3.0", assets: await signedRelease(sw.repo, "v1.3.0", newKey) });
    expect(ok.status).toBe(201);
  });
});

describe("release verification", () => {
  async function setup() {
    const A = await newDeveloper();
    const sw = await newSoftware(A);
    return { A, sw };
  }
  async function attempt(A: Dev, sw: { path: string }, tag: string, assetOverride: Record<string, unknown> = {}) {
    const exeEntry = { platform: "windows-x86_64", name: "Hello.exe", kind: "portable", signature: "Hello.exe.minisig", ...assetOverride };
    return submit(A, sw.path, { kind: "listing", version: tag.slice(1), tag, assets: [exeEntry] });
  }

  it("unsigned, wrongly signed, legacy-signed, tampered and digest-mismatched releases are rejected with reasons", async () => {
    const { A, sw } = await setup();
    const exe = enc.encode(`binary ${uniq()}`);
    const sha = await sha256Hex(exe);
    const other = await makeAuthorKey();
    const cases: [string, () => Promise<void>, string][] = [
      ["v0.0.1", async () => addRelease(sw.repo, "v0.0.1", [{ name: "Hello.exe", bytes: exe }]), "signature_missing"],
      ["v0.0.2", async () => addRelease(sw.repo, "v0.0.2", [{ name: "Hello.exe", bytes: exe }, { name: "Hello.exe.minisig", bytes: enc.encode(await signBytes(exe, other)) }]), "signature_key_mismatch"],
      ["v0.0.3", async () => addRelease(sw.repo, "v0.0.3", [{ name: "Hello.exe", bytes: exe }, { name: "Hello.exe.minisig", bytes: enc.encode(await signLegacy(exe, A.key)) }]), "signature_legacy_algorithm"],
      ["v0.0.4", async () => addRelease(sw.repo, "v0.0.4", [{ name: "Hello.exe", bytes: exe }, { name: "Hello.exe.minisig", bytes: enc.encode(await signBytes(enc.encode("other bytes"), A.key)) }]), "signature_bad_signature"],
      ["v0.0.5", async () => addRelease(sw.repo, "v0.0.5", [{ name: "Hello.exe", bytes: exe, digest: `sha256:${"0".repeat(64)}` }, { name: "Hello.exe.minisig", bytes: enc.encode(await signBytes(exe, A.key)) }]), "digest_mismatch"],
      ["v0.0.6", async () => addRelease(sw.repo, "v0.0.6", [{ name: "Hello.exe", bytes: exe, digest: null }, { name: "Hello.exe.minisig", bytes: enc.encode(await signBytes(exe, A.key)) }]), "github_digest_missing"],
      // GitHub reports the submitted digest but serves other bytes
      ["v0.0.7", async () => addRelease(sw.repo, "v0.0.7", [{ name: "Hello.exe", bytes: enc.encode("swapped"), digest: `sha256:${sha}` }, { name: "Hello.exe.minisig", bytes: enc.encode(await signBytes(exe, A.key)) }]), "sha256_mismatch"],
      ["v0.0.8", async () => undefined, "release_not_found"],
      ["v0.0.9", async () => addRelease(sw.repo, "v0.0.9", [{ name: "Hello.exe", bytes: exe }, { name: "Hello.exe.minisig", bytes: enc.encode(await signBytes(exe, A.key)) }], true), "release_is_draft"],
    ];
    for (const [tag, prepare, code] of cases) {
      await prepare();
      const r = await attempt(A, sw, tag, { sha256: sha });
      expect(r.status, `${tag} ${JSON.stringify(r.body)}`).toBe(400);
      expect(r.body.error.code).toBe("submission_invalid");
      expect(Array.isArray(r.body.error.reasons)).toBe(true);
      expect(typeof r.body.error.reasons[0]).toBe("string");
      expect(r.body.error.reasons[0].startsWith(code), `${tag}: ${r.body.error.reasons[0]}`).toBe(true);
      expect(r.body.error.reason_details[0].code).toBe(code);
    }
    // the developer sees the rejected attempts with their reasons, newest first
    const hist = await callJson("GET", `/v1/developer/software/${sw.path}/submissions`, { token: A.author.token });
    expect(hist.body.items[0]).toMatchObject({ version: "0.0.9", status: "rejected" });
    expect(hist.body.items[0].reasons[0]).toMatch(/^release_is_draft/);
    expect(hist.body.items).toHaveLength(9);
    // nothing reached the index
    const idx = JSON.parse((await callJson("GET", "/v1/ce/index")).body.index);
    expect(idx.software.some((s: any) => s.id === sw.id)).toBe(false);
  });

  it("asset fields are validated so a malformed entry can never reach the signed index", async () => {
    const { A, sw } = await setup();
    const good = { sha256: "a".repeat(64) };
    for (const bad of [
      { platform: "web" },
      { platform: "any" },
      { kind: "installer" },
      { kind: "exe" },
      { name: "Hello World.exe" },
      { name: "../Hello.exe" },
      { name: ".hidden" },
      { signature: "Hello.exe.sig" },
      { signature: "Hello exe.minisig" },
      { sha256: "xyz" },
      { launch: "../../etc/passwd" },
    ]) {
      const r = await attempt(A, sw, "v1.0.0", { ...good, ...bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.error.code).toBe("invalid_body");
    }
    for (const kind of ["portable", "nsis", "dmg", "app-tar", "app-image", "archive"]) {
      const r = await attempt(A, sw, "v1.0.0", { ...good, kind, platform: "linux-aarch64" });
      expect(r.body.error.code, kind).toBe("submission_invalid"); // passes validation, fails the (absent) release
    }
  });

  it("submissions need step-up and an account session; service tokens are refused; nothing in the body approves", async () => {
    const { A, sw } = await setup();
    const assets = await signedRelease(sw.repo, "v2.0.0", A.key);
    expect((await submit(A, sw.path, { kind: "listing", version: "2.0.0", tag: "v2.0.0", assets }, {})).body.error.code).toBe("step_up_required");
    const maint = await login("maintainer", BOOTSTRAP_MAINTAINER);
    for (const role of ["agent", "cyws"] as const) {
      const tok = await serviceToken(maint, role);
      const r = await callJson("POST", `/v1/developer/software/${sw.path}/submissions`, { token: tok, body: { kind: "listing", version: "2.0.0", tag: "v2.0.0", assets } });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe("agent_forbidden");
    }
    const s = await submit(A, sw.path, { kind: "listing", version: "2.0.0", tag: "v2.0.0", assets, status: "approved", approved: true, review: { decision: "approve" } });
    expect(s.status).toBe(201);
    expect(s.body.submission.status).toBe("pending_review");
    const idx = JSON.parse((await callJson("GET", "/v1/ce/index")).body.index);
    expect(idx.software.some((x: any) => x.id === sw.id)).toBe(false);
  });
});

describe("declarations (cyw.declarations/v1)", () => {
  async function decl(assets: { name: string; sha256: string }[], overrides: Record<string, unknown> = {}) {
    return {
      schema: "cyw.declarations/v1",
      project: { name: "Hello", version: "1.0.0", repo: "someone/hello", commit: "0123abc" },
      license: { expression: "MIT", license_file_sha256: "b".repeat(64) },
      third_party: [{ name: "serde", version: "1.0", license: "MIT OR Apache-2.0", source: "crates.io" }],
      permissions: ["network", "filesystem.user"],
      data_collection: { collects: false, data_types: [], purposes: [], shared_with_third_parties: false },
      endorsement: { claims_official: false, flagged_phrases: [] },
      artifacts: assets.map((a) => ({ file: a.name, target: "windows-x86_64", sha256: a.sha256 })),
      author_review: { state: "approved", approved_by: "me", approved_at: 1764300000, record_hash: "c".repeat(64) },
      ...overrides,
    };
  }

  it("valid declarations are stored and shown to reviewers as untrusted data", async () => {
    const A = await newDeveloper();
    const sw = await newSoftware(A);
    const assets = await signedRelease(sw.repo, "v1.0.0", A.key);
    const s = await submit(A, sw.path, { kind: "listing", version: "1.0.0", tag: "v1.0.0", assets, declarations: await decl(assets) });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    expect(s.body.submission).toMatchObject({ status: "pending_review", needs_human_review: false });
    const rv = await reviewer();
    const q = await callJson("GET", "/v1/review/queue", { token: rv.token });
    const item = q.body.submissions.find((x: any) => x.id === s.body.submission.id);
    expect(item.declarations).toMatchObject({ untrusted: true, data: { schema: "cyw.declarations/v1", permissions: ["network", "filesystem.user"] } });
    expect(item.declarations.handling).toMatch(/data only/);
  });

  it("hard rules: claims_official → 400, license mismatch → 400, artifact sha mismatch → 400, bad schema/types → 400", async () => {
    const A = await newDeveloper();
    const sw = await newSoftware(A);
    const assets = await signedRelease(sw.repo, "v1.0.0", A.key);
    const base = { kind: "listing", version: "1.0.0", tag: "v1.0.0", assets };
    const c1 = await submit(A, sw.path, { ...base, declarations: await decl(assets, { endorsement: { claims_official: true, flagged_phrases: [] } }) });
    expect(c1.body.error.code).toBe("claims_official");
    const c2 = await submit(A, sw.path, { ...base, declarations: await decl(assets, { license: { expression: "GPL-3.0-only", license_file_sha256: "b".repeat(64) } }) });
    expect(c2.body.error.code).toBe("license_mismatch");
    const c3 = await submit(A, sw.path, { ...base, declarations: await decl([{ name: "Hello.exe", sha256: "d".repeat(64) }]) });
    expect(c3.body.error.code).toBe("artifact_mismatch");
    for (const bad of [
      { schema: "cyw.declarations/v2" },
      { permissions: ["root"] },
      { permissions: ["network", "network"] },
      { data_collection: { collects: "no", data_types: [], purposes: [], shared_with_third_parties: false } },
      { third_party: Array.from({ length: 1001 }, () => ({ name: "x", version: "1", license: "MIT", source: "s" })) },
      { project: { name: "Hello", version: "1", repo: "not a repo", commit: "0123abc" } },
      { author_review: { state: "approved", record_hash: "short" } },
    ]) {
      const r = await submit(A, sw.path, { ...base, declarations: await decl(assets, bad) });
      expect(r.status, JSON.stringify(bad).slice(0, 80)).toBe(400);
    }
  });

  it("flagged phrases or an official product name → needs_human_review; author_review never approves", async () => {
    const A = await newDeveloper();
    const sw = await newSoftware(A);
    const assets = await signedRelease(sw.repo, "v1.0.0", A.key);
    const s = await submit(A, sw.path, {
      kind: "listing",
      version: "1.0.0",
      tag: "v1.0.0",
      assets,
      declarations: await decl(assets, { endorsement: { claims_official: false, flagged_phrases: ["works with runX"] } }),
    });
    expect(s.body.submission).toMatchObject({ status: "pending_review", needs_human_review: true, flags: ["flagged_phrases"] });

    const B = await newDeveloper();
    const named = await newSoftware(B, { name: "Helper", description: "An unofficial add-on for Pikara Science Studio." });
    const assetsB = await signedRelease(named.repo, "v1.0.0", B.key);
    const sb = await submit(B, named.path, { kind: "listing", version: "1.0.0", tag: "v1.0.0", assets: assetsB });
    expect(sb.body.submission).toMatchObject({ needs_human_review: true, flags: ["official_product_name"] });
    const rv = await reviewer();
    const q = await callJson("GET", "/v1/review/queue", { token: rv.token });
    expect(q.body.submissions.find((x: any) => x.id === sb.body.submission.id)).toMatchObject({ needs_human_review: true });
  });
});

describe("account deletion and CE ownership", () => {
  it("the sole owner of a listed CE software gets 409 owns_software with the ids; after adding an owner it works", async () => {
    const A = await newDeveloper();
    const sw = await newSoftware(A);
    await submitAndApprove(A, sw, "1.0.0", "listing");
    const del = await callJson("POST", "/v1/account/delete", { token: A.author.token, headers: su(A.author) });
    expect(del.status).toBe(409);
    expect(del.body.error).toMatchObject({ code: "owns_software", software: [sw.id] });
    const co = await login("user");
    await callJson("PUT", `/v1/developer/software/${sw.path}/members/${co.user_id}`, { token: A.author.token, headers: su(A.author), body: { role: "owner" } });
    expect((await callJson("POST", "/v1/account/delete", { token: A.author.token, headers: su(A.author) })).body).toEqual({ deleted: true });
    // the software stays listed and its index entry stays verifiable
    expect((await callJson("GET", `/v1/ce/software/${sw.path}`)).body.software.status).toBe("listed");
  });
});

describe("account extras used by the UI", () => {
  it("DELETE /v1/account/github (step-up) and consent withdrawal keeps history", async () => {
    const { consent } = await import("../phase2-helpers");
    const u = await login("user", uniq("ex"), { github_login: uniq("ghx"), github_id: Math.floor(Math.random() * 1e8) + 10 });
    expect((await callJson("DELETE", "/v1/account/github", { token: u.token })).body.error.code).toBe("step_up_required");
    expect((await callJson("DELETE", "/v1/account/github", { token: u.token, headers: su(u) })).body).toEqual({ github: null });
    expect((await callJson("GET", "/v1/account/me", { token: u.token })).body.user.github).toBeNull();
    expect((await callJson("DELETE", "/v1/account/github", { token: u.token, headers: su(u) })).status).toBe(404);

    await callJson("POST", "/v1/account/consents", { token: u.token, body: { ...(await consent("community")), scope: "ce" } });
    const w = await callJson("DELETE", "/v1/account/consents/community?scope=ce", { token: u.token });
    expect(w.body).toMatchObject({ doc: "community", withdrawn: true });
    const list = await callJson("GET", "/v1/account/consents", { token: u.token });
    const row = list.body.items.find((x: any) => x.doc === "community");
    expect(row).toMatchObject({ withdrawn: true });
    expect(row.withdrawn_at).toBeGreaterThan(0);
    expect((await callJson("DELETE", "/v1/account/consents/community", { token: u.token })).status).toBe(404);
    void gh;
  });
});
