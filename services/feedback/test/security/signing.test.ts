// No root private keys in the Worker: CE content is signed by a short-term key whose root-issued cert and revocation
// list are checked (fail closed, nothing signed); the official legal manifest is served pre-signed; legal texts are
// served only when their SHA-256 matches the served manifest.
import { describe, expect, it } from "vitest";
import { LEGAL_TEXTS } from "../../src/legal-texts.generated";
import { callJson, env, login } from "../helpers";
import { sha256Hex } from "../phase2-helpers";

const CE_ENDPOINTS = ["/v1/ce/index", "/v1/legal/manifest?scope=ce"];

function expectUnavailable(r: { status: number; body: any }) {
  expect(r.status).toBe(503);
  expect(r.body.error.code).toBe("ce_signing_unavailable");
  // nothing was signed or passed through
  expect(Object.keys(r.body)).toEqual(["error"]);
  expect(JSON.stringify(r.body)).not.toContain("untrusted comment");
}

describe("CE short-term signing key", () => {
  it("the Worker has no root private key binding at all", () => {
    for (const name of ["CE_ROOT_SIGNING_KEY", "OFFICIAL_LEGAL_SIGNING_KEY", "PIKARA_SIGNING_KEY"]) {
      expect((env as unknown as Record<string, unknown>)[name], name).toBeUndefined();
    }
  });

  it("a valid cert: index and CE manifest are signed, cert/revocations passed through; the chain verifies in Node", async () => {
    for (const [path, purpose] of [
      ["/v1/ce/index", "ce-index"],
      ["/v1/legal/manifest?scope=ce", "ce-legal"],
    ] as const) {
      const r = await callJson("GET", path);
      expect(r.status).toBe(200);
      const content = r.body.index ?? r.body.manifest;
      const chain = await fetch(`${env.TEST_COLLECTOR_URL}/verify-chain`, {
        method: "POST",
        body: JSON.stringify({ content, signature: r.body.signature, cert: r.body.cert, revocations: r.body.revocations, purpose }),
      });
      expect(await chain.json(), path).toMatchObject({ ok: true, serial: 7, key_id: env.TEST_CE_SIGNING_KEY_ID });
      // and the chain fails for the other purpose' cert or a tampered content
      const tampered = await fetch(`${env.TEST_COLLECTOR_URL}/verify-chain`, {
        method: "POST",
        body: JSON.stringify({ content: content + " ", signature: r.body.signature, cert: r.body.cert, revocations: r.body.revocations, purpose }),
      });
      expect(((await tampered.json()) as { ok: boolean }).ok).toBe(false);
    }
  });

  it("expired, not-yet-valid, wrong-key and revoked certs → 503, nothing signed", async () => {
    const variants: [string, Record<string, string>][] = [
      ["expired", { CE_SIGNING_CERT: env.TEST_CERT_EXPIRED }],
      ["not yet valid", { CE_SIGNING_CERT: env.TEST_CERT_FUTURE }],
      ["cert for another key", { CE_SIGNING_CERT: env.TEST_CERT_WRONG_KEY }],
      ["serial revoked", { CE_REVOCATIONS: env.TEST_REVOCATIONS_SERIAL }],
      ["key id revoked", { CE_REVOCATIONS: env.TEST_REVOCATIONS_KEY_ID }],
      ["no revocation list", { CE_REVOCATIONS: "" }],
      ["no cert", { CE_SIGNING_CERT: "" }],
      ["no key", { CE_SIGNING_KEY: "" }],
      ["cert not JSON", { CE_SIGNING_CERT: "not json" }],
      ["cert body edited", { CE_SIGNING_CERT: JSON.stringify({ ...JSON.parse(env.CE_SIGNING_CERT!), cert: "{}" }) }],
      ["cert signature not minisign", { CE_SIGNING_CERT: JSON.stringify({ ...JSON.parse(env.CE_SIGNING_CERT!), signature: "x" }) }],
      ["revocation list malformed", { CE_REVOCATIONS: JSON.stringify({ ...JSON.parse(env.CE_REVOCATIONS!), list: '{"version":1}' }) }],
    ];
    for (const [name, override] of variants) {
      for (const path of CE_ENDPOINTS) {
        const r = await callJson("GET", path, { env: override });
        expect(r.status, `${name} ${path}`).toBe(503);
        expectUnavailable(r);
      }
    }
  });

  it("a missing purpose → 503 for that purpose only", async () => {
    const indexOnly = { CE_SIGNING_CERT: env.TEST_CERT_INDEX_ONLY };
    expect((await callJson("GET", "/v1/ce/index", { env: indexOnly })).status).toBe(200);
    expectUnavailable(await callJson("GET", "/v1/legal/manifest?scope=ce", { env: indexOnly }));
    const legalOnly = { CE_SIGNING_CERT: env.TEST_CERT_LEGAL_ONLY };
    expectUnavailable(await callJson("GET", "/v1/ce/index", { env: legalOnly }));
    expect((await callJson("GET", "/v1/legal/manifest?scope=ce", { env: legalOnly })).status).toBe(200);
  });

  it("nothing configured: unsigned only in development; production fails closed", async () => {
    const none = { CE_SIGNING_KEY: "", CE_SIGNING_CERT: "", CE_REVOCATIONS: "" };
    const dev = await callJson("GET", "/v1/ce/index", { env: none });
    expect(dev.status).toBe(200);
    expect(dev.body).toMatchObject({ signature: null, cert: null, revocations: null });
    expectUnavailable(await callJson("GET", "/v1/ce/index", { env: { ...none, ENVIRONMENT: "production" } }));
    expectUnavailable(await callJson("GET", "/v1/legal/manifest?scope=ce", { env: { ...none, ENVIRONMENT: "production" } }));
  });
});

describe("official legal manifest (pre-signed offline)", () => {
  const configured = () => JSON.parse(env.LEGAL_MANIFEST_OFFICIAL_SIGNED!) as { manifest: string; signature: string };

  it("tampered or malformed vars → 503 legal_unavailable, never served", async () => {
    const c = configured();
    const bad: [string, string][] = [
      ["not JSON", "{"],
      ["missing signature", JSON.stringify({ manifest: c.manifest })],
      ["signature not minisign", JSON.stringify({ manifest: c.manifest, signature: "nope" })],
      ["manifest not JSON", JSON.stringify({ manifest: "{oops", signature: c.signature })],
      ["wrong scope", JSON.stringify({ manifest: JSON.stringify({ ...JSON.parse(c.manifest), scope: "ce" }), signature: c.signature })],
      ["wrong version", JSON.stringify({ manifest: JSON.stringify({ ...JSON.parse(c.manifest), version: 2 }), signature: c.signature })],
      ["bad entry", JSON.stringify({ manifest: JSON.stringify({ version: 1, scope: "official", docs: [{ doc: "terms" }] }), signature: c.signature })],
    ];
    for (const [name, value] of bad) {
      const r = await callJson("GET", "/v1/legal/manifest", { env: { LEGAL_MANIFEST_OFFICIAL_SIGNED: value } });
      expect(r.status, name).toBe(503);
      expect(r.body.error.code).toBe("legal_unavailable");
      expect(r.body.manifest).toBeUndefined();
    }
  });

  it("with OFFICIAL_LEGAL_PUBLIC_KEY set, an edited manifest (signature no longer matching) is refused", async () => {
    const c = configured();
    const edited = JSON.stringify({ manifest: c.manifest.replace('"status":"draft"', '"status":"effective"'), signature: c.signature });
    expect(edited).not.toBe(env.LEGAL_MANIFEST_OFFICIAL_SIGNED);
    // without the public key the Worker can only check the shape …
    expect((await callJson("GET", "/v1/legal/manifest", { env: { LEGAL_MANIFEST_OFFICIAL_SIGNED: edited } })).status).toBe(200);
    // … with it, the edit is caught
    const r = await callJson("GET", "/v1/legal/manifest", { env: { LEGAL_MANIFEST_OFFICIAL_SIGNED: edited, OFFICIAL_LEGAL_PUBLIC_KEY: env.TEST_PIKARA_PUBLIC } });
    expect(r.status).toBe(503);
    expect((await callJson("GET", "/v1/legal/manifest", { env: { OFFICIAL_LEGAL_PUBLIC_KEY: env.TEST_PIKARA_PUBLIC } })).status).toBe(200);
    expect((await callJson("GET", "/v1/legal/manifest", { env: { OFFICIAL_LEGAL_PUBLIC_KEY: env.TEST_OTHER_PIKARA_PUBLIC } })).status).toBe(503);
  });

  it("empty var: 503 in production; unsigned bundled drafts in development", async () => {
    const prod = await callJson("GET", "/v1/legal/manifest", { env: { LEGAL_MANIFEST_OFFICIAL_SIGNED: "", ENVIRONMENT: "production" } });
    expect(prod.status).toBe(503);
    expect(prod.body.error.code).toBe("legal_unavailable");
    const dev = await callJson("GET", "/v1/legal/manifest", { env: { LEGAL_MANIFEST_OFFICIAL_SIGNED: "" } });
    expect(dev.body.signature).toBeNull();
    const docs = JSON.parse(dev.body.manifest).docs;
    const terms = LEGAL_TEXTS.find((t) => t.doc === "terms" && t.language === "zh-TW")!;
    expect(docs).toContainEqual({ doc: "terms", version: terms.version, language: "zh-TW", sha256: terms.sha256, status: "draft", effective_at: null });
  });

  it("official consents are validated against the signed manifest's entries", async () => {
    const u = await login();
    const terms = LEGAL_TEXTS.find((t) => t.doc === "terms" && t.language === "zh-TW")!;
    const ok = await callJson("POST", "/v1/account/consents", { token: u.token, body: { doc: "terms", version: terms.version, sha256: terms.sha256, language: "zh-TW", scope: "official" } });
    expect(ok.status).toBe(201);
    const community = LEGAL_TEXTS.find((t) => t.doc === "community" && t.language === "en")!;
    const wrongScope = await callJson("POST", "/v1/account/consents", {
      token: u.token,
      body: { doc: "community", version: community.version, sha256: community.sha256, language: "en", scope: "official" },
    });
    expect(wrongScope.body.error.code).toBe("unknown_document");
    // a consent for an entry that is no longer in the served manifest is refused
    const withoutTerms = JSON.parse(env.TEST_OFFICIAL_SIGNED_BAD_HASH);
    const r = await callJson("POST", "/v1/account/consents", {
      token: u.token,
      body: { doc: "terms", version: terms.version, sha256: terms.sha256, language: "zh-TW", scope: "official" },
      env: { LEGAL_MANIFEST_OFFICIAL_SIGNED: JSON.stringify(withoutTerms) },
    });
    expect(r.body.error.code).toBe("unknown_document");
    // and nothing can be consented to while the manifest is unavailable
    const down = await callJson("POST", "/v1/account/consents", {
      token: u.token,
      body: { doc: "terms", version: terms.version, sha256: terms.sha256, language: "zh-TW", scope: "official" },
      env: { LEGAL_MANIFEST_OFFICIAL_SIGNED: "{", ENVIRONMENT: "production" },
    });
    expect(down.status).toBe(503);
  });
});

describe("legal document text API", () => {
  it("serves the bundled text when SHA-256(text) equals the served manifest entry", async () => {
    for (const t of LEGAL_TEXTS) {
      const r = await callJson("GET", `/v1/legal/docs/${t.doc}/${t.language}/${encodeURIComponent(t.version)}`);
      expect(r.status, `${t.doc}/${t.language}`).toBe(200);
      expect(r.body).toMatchObject({ doc: t.doc, language: t.language, version: t.version, sha256: t.sha256, scope: t.scope });
      expect(await sha256Hex(r.body.text)).toBe(t.sha256);
    }
    const terms = await callJson("GET", "/v1/legal/docs/terms/zh-TW/0.1.0-draft");
    expect(terms.body.text.length).toBeGreaterThan(1000);
    expect(terms.res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
  });

  it("a hash mismatch with the served manifest → 404 (never a different text)", async () => {
    const bad = { LEGAL_MANIFEST_OFFICIAL_SIGNED: env.TEST_OFFICIAL_SIGNED_BAD_HASH };
    const r = await callJson("GET", "/v1/legal/docs/terms/zh-TW/0.1.0-draft", { env: bad });
    expect(r.status).toBe(404);
    expect(r.body.text).toBeUndefined();
    expect((await callJson("GET", "/v1/legal/docs/terms/en/0.1.0-draft", { env: bad })).status).toBe(200);
    // CE texts are checked against LEGAL_MANIFEST_CE
    const ce = JSON.parse(env.LEGAL_MANIFEST_CE!).map((e: any) => (e.doc === "community" ? { ...e, sha256: "1".repeat(64) } : e));
    expect((await callJson("GET", "/v1/legal/docs/community/en/0.1.0-draft", { env: { LEGAL_MANIFEST_CE: JSON.stringify(ce) } })).status).toBe(404);
    // a document absent from the served manifest → 404
    const noDev = JSON.parse(env.LEGAL_MANIFEST_CE!).filter((e: any) => e.doc !== "developer");
    expect((await callJson("GET", "/v1/legal/docs/developer/en/0.1.0-draft", { env: { LEGAL_MANIFEST_CE: JSON.stringify(noDev) } })).status).toBe(404);
    // manifest unavailable → 503, no text
    expect((await callJson("GET", "/v1/legal/docs/terms/en/0.1.0-draft", { env: { LEGAL_MANIFEST_OFFICIAL_SIGNED: "{", ENVIRONMENT: "production" } })).status).toBe(503);
  });

  it("unknown doc, language or version → 404; malformed or traversal paths → 400", async () => {
    for (const path of ["/v1/legal/docs/cookies/en/0.1.0-draft", "/v1/legal/docs/terms/fr/0.1.0-draft", "/v1/legal/docs/terms/en/9.9.9", "/v1/legal/docs/terms/zh-TW/2026-11-28"]) {
      expect((await callJson("GET", path)).status, path).toBe(404);
    }
    for (const path of [
      "/v1/legal/docs/..%2F..%2Fetc%2Fpasswd/en/1",
      "/v1/legal/docs/terms/..%2Fen/0.1.0-draft",
      "/v1/legal/docs/terms/en/..",
      "/v1/legal/docs/terms/en/0.1.0..draft",
      "/v1/legal/docs/terms/en/%2E%2E",
      "/v1/legal/docs/Terms/en/0.1.0-draft",
      "/v1/legal/docs/terms/EN/0.1.0-draft",
      "/v1/legal/docs/terms/en/0.1.0-draft%00",
      "/v1/legal/docs/terms%2F..%2Fprivacy/en/0.1.0-draft",
      `/v1/legal/docs/${"a".repeat(40)}/en/1`,
    ]) {
      const r = await callJson("GET", path);
      expect([400, 404], path).toContain(r.status);
      expect(r.body.text, path).toBeUndefined();
    }
    // a literal ".." segment is removed by URL normalisation (→ unknown route 404); one that reaches the handler → 400
    expect((await callJson("GET", "/v1/legal/docs/terms/en/..")).status).toBe(404);
    expect((await callJson("GET", "/v1/legal/docs/terms/en/0.1.0..draft")).status).toBe(400);
    expect((await callJson("GET", "/v1/legal/docs/..%2F..%2Fetc%2Fpasswd/en/1")).status).toBe(400);
  });
});
