// node --test tools/keys/cyw-keys.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { blake2b, keygen, sign, verify, issueCert, revoke, verifyChain, officialManifest, parseSecret, MAX_DAYS } from "./cyw-keys.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..");

test("BLAKE2b matches node:crypto (512) and the RFC 7693 / reference vectors", () => {
  for (const n of [0, 1, 3, 127, 128, 129, 255, 256, 1000, 5000]) {
    const d = Buffer.alloc(n, 0x61 + (n % 7));
    assert.equal(blake2b(d, 64).toString("hex"), createHash("blake2b512").update(d).digest("hex"), `len ${n}`);
  }
  // BLAKE2b-256("abc") reference value
  assert.equal(blake2b(Buffer.from("abc"), 32).toString("hex"), "bddd813c634239723171ef3fee98579b94964e3bb1cb3e427262c8c068d52319");
});

test("keys: sign/verify, checksum, tamper", () => {
  const k = keygen("test");
  parseSecret(k.secretText);
  const s = sign("hello", k.secretText, "t");
  assert.ok(verify("hello", s, k.publicText));
  assert.ok(!verify("hellp", s, k.publicText));
  assert.ok(!verify("hello", s, keygen().publicText));
  const broken = k.secretText.replace(/\n([A-Za-z0-9+/]{20})/, (m, p) => "\n" + (p[0] === "A" ? "B" : "A") + p.slice(1));
  assert.throws(() => parseSecret(broken));
});

test("CE chain: issue, verify, lifetime cap, purposes, revocation, rollback-safe sequence", () => {
  const root = keygen("root"), signer = keygen("signer"), other = keygen("other");
  const cert = issueCert(root.secretText, signer.publicText, { serial: 3, days: 30 });
  const rev1 = revoke(root.secretText, { sequence: 1 });
  assert.equal(verifyChain(root.publicText, cert, rev1, "ce-index"), null);
  assert.equal(verifyChain(root.publicText, cert, rev1, "ce-legal"), null);
  assert.equal(verifyChain(other.publicText, cert, rev1, "ce-index"), "revocation list not signed by the root");
  assert.throws(() => issueCert(root.secretText, signer.publicText, { serial: 3, days: MAX_DAYS + 1 }));
  assert.throws(() => issueCert(root.secretText, root.publicText, { serial: 4 }), /must not be the root/);
  assert.throws(() => issueCert(root.secretText, signer.publicText, { serial: 0 }));
  const idxOnly = issueCert(root.secretText, signer.publicText, { serial: 5, purposes: ["ce-index"] });
  assert.match(verifyChain(root.publicText, idxOnly, rev1, "ce-legal"), /not certified/);
  const rev2 = revoke(root.secretText, { sequence: 2, previous: rev1, add: { serial: 3, reason: "rotated" } });
  assert.equal(verifyChain(root.publicText, cert, rev2, "ce-index"), "revoked");
  assert.throws(() => revoke(root.secretText, { sequence: 2, previous: rev2 }), /greater/);
  // a tampered certificate (longer validity) no longer verifies
  const t = { ...cert, cert: cert.cert.replace(/"not_after":(\d+)/, (m, n) => `"not_after":${Number(n) + 86400 * 60}`) };
  assert.equal(verifyChain(root.publicText, t, rev1, "ce-index"), "certificate not signed by the root");

  // hand a real chain to the Rust tests (cyw-core: ce::tests::chain_from_offline_tool_verifies)
  const index = JSON.stringify({ version: 1, sequence: 1, generated_at: 1, authors: {}, software: [] });
  mkdirSync(path.join(repo, ".tmp"), { recursive: true });
  writeFileSync(path.join(repo, ".tmp", "cyw-keys-chain.json"), JSON.stringify({ root_public_key: root.publicLine, cert, revocations: rev1, index, signature: sign(index, signer.secretText, "test") }));
});

test("official legal manifest covers only official-scope docs and is deterministic", () => {
  const a = officialManifest(), b = officialManifest();
  assert.equal(a, b);
  const m = JSON.parse(a);
  assert.equal(m.scope, "official");
  assert.ok(m.docs.length > 0 && m.docs.every((d) => !["community", "developer", "publishing"].includes(d.doc)));
});

test("CLI refuses to write a secret key inside the repository", () => {
  const r = spawnSync(process.execPath, [path.join(here, "cyw-keys.mjs"), "keygen", "--out", path.join(repo, "should-not-exist")], { encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refusing to write a secret key inside the repository/);
});
