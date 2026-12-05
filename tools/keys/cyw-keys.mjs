#!/usr/bin/env node
// Offline key ceremony tool for Create Your World (run on the Owner's offline machine; no network access needed).
//
// Trust design (docs/security/KEYS.md):
//   * Pikara official root (release key): offline only. Signs releases, update.json and the OFFICIAL legal
//     manifest. Never placed in CI or any cloud service. Its encrypted Tauri/minisign key is used with
//     `npx tauri signer sign` (password prompt); this tool only prepares and combines the files.
//   * CYW-CE root: offline only. Never signs indexes directly; it certifies short-lived CE signing keys
//     (≤ 90 days, purposes ce-index / ce-legal) and signs the revocation list.
//   * CE signing key: the only CE key the online service holds (Worker secret CE_SIGNING_KEY). Rotate before
//     it expires; revoke at once if exposed.
//
// Commands:
//   keygen --out <path-without-extension> [--label text]          new unencrypted minisign key pair (.key 0600, .pub)
//   issue-cert --root <root.key> --signing-pub <signing.pub> --serial N [--days 30] [--purposes ce-index,ce-legal]
//                                                                  → JSON for CE_SIGNING_CERT
//   revoke --root <root.key> --sequence S [--from <revocations.json>] [--serial N --key-id HEX --reason text]
//                                                                  → JSON for CE_REVOCATIONS (sequence must grow)
//   official-manifest --out <dir>                                  writes the exact official legal manifest to sign
//   combine-official --manifest <file> --sig <file.sig>            → JSON for LEGAL_MANIFEST_OFFICIAL_SIGNED
//   verify-chain --root-pub <root.pub> --cert <cert.json> --revocations <rev.json>
//
// Secret keys are never printed. Files are written with mode 0600 and refused inside the git repository.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as edSign, verify as edVerify } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MAX_DAYS = 90;

// ---------------------------------------------------------------- BLAKE2b (RFC 7693), any output length ----
const IV = [0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n, 0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n];
const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];
const M64 = (1n << 64n) - 1n;
const rotr = (x, n) => ((x >> BigInt(n)) | (x << BigInt(64 - n))) & M64;
export function blake2b(data, outLen = 64) {
  const h = IV.slice();
  h[0] ^= 0x01010000n ^ BigInt(outLen);
  const buf = Buffer.from(data);
  let t = 0n;
  const compress = (block, last) => {
    const m = [];
    for (let i = 0; i < 16; i++) m.push(block.readBigUInt64LE(i * 8));
    const v = h.concat(IV);
    v[12] ^= t & M64;
    v[13] ^= t >> 64n;
    if (last) v[14] ^= M64;
    const G = (a, b, c, d, x, y) => {
      v[a] = (v[a] + v[b] + x) & M64; v[d] = rotr(v[d] ^ v[a], 32);
      v[c] = (v[c] + v[d]) & M64; v[b] = rotr(v[b] ^ v[c], 24);
      v[a] = (v[a] + v[b] + y) & M64; v[d] = rotr(v[d] ^ v[a], 16);
      v[c] = (v[c] + v[d]) & M64; v[b] = rotr(v[b] ^ v[c], 63);
    };
    for (let r = 0; r < 12; r++) {
      const s = SIGMA[r % 10];
      G(0, 4, 8, 12, m[s[0]], m[s[1]]); G(1, 5, 9, 13, m[s[2]], m[s[3]]); G(2, 6, 10, 14, m[s[4]], m[s[5]]); G(3, 7, 11, 15, m[s[6]], m[s[7]]);
      G(0, 5, 10, 15, m[s[8]], m[s[9]]); G(1, 6, 11, 12, m[s[10]], m[s[11]]); G(2, 7, 8, 13, m[s[12]], m[s[13]]); G(3, 4, 9, 14, m[s[14]], m[s[15]]);
    }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  };
  let off = 0;
  while (buf.length - off > 128) { t += 128n; compress(buf.subarray(off, off + 128), false); off += 128; }
  const last = Buffer.alloc(128);
  buf.copy(last, 0, off);
  t += BigInt(buf.length - off);
  compress(last, true);
  const out = Buffer.alloc(64);
  h.forEach((x, i) => out.writeBigUInt64LE(x, i * 8));
  return out.subarray(0, outLen);
}

// ---------------------------------------------------------------- minisign ----
const b64 = (b) => Buffer.from(b).toString("base64");
const b64url = (b) => Buffer.from(b).toString("base64url");
export const keyIdHex = (id) => Buffer.from(id).reverse().toString("hex").toUpperCase();
const payload = (text) => text.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter((l) => l && !/^(untrusted|trusted) comment:/.test(l))[0];

export function keygen(label = "cyw key") {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  const seed = Buffer.from(jwk.d, "base64url");
  const pk = Buffer.from(jwk.x, "base64url");
  const keyId = randomBytes(8);
  const head = Buffer.from([0x45, 0x64, 0, 0, 0x42, 0x32]); // "Ed", no KDF (store the file on encrypted offline media), "B2"
  const sk = Buffer.concat([seed, pk]);
  const chk = blake2b(Buffer.concat([head.subarray(0, 2), keyId, sk]), 32);
  return {
    keyId: keyIdHex(keyId),
    secretText: `untrusted comment: ${label} secret key (unencrypted; keep offline)\n${b64(Buffer.concat([head, Buffer.alloc(48), keyId, sk, chk]))}\n`,
    publicText: `untrusted comment: minisign public key ${keyIdHex(keyId)}\n${b64(Buffer.concat([Buffer.from("Ed"), keyId, pk]))}\n`,
    publicLine: b64(Buffer.concat([Buffer.from("Ed"), keyId, pk])),
  };
}

export function parsePublic(text) {
  const b = Buffer.from(payload(text), "base64");
  if (b.length !== 42 || b.subarray(0, 2).toString() !== "Ed") throw new Error("not a minisign public key");
  return { keyId: b.subarray(2, 10), pk: b.subarray(10, 42), line: payload(text) };
}

export function parseSecret(text) {
  const b = Buffer.from(payload(text), "base64");
  if (b.length !== 158 || b[0] !== 0x45 || b[1] !== 0x64) throw new Error("not a minisign secret key");
  if (b[2] !== 0 || b[3] !== 0) throw new Error("encrypted key: use `npx tauri signer sign` / `minisign -S` for encrypted keys");
  const keyId = b.subarray(54, 62), sk = b.subarray(62, 126);
  if (!blake2b(Buffer.concat([b.subarray(0, 2), keyId, sk]), 32).equals(b.subarray(126, 158))) throw new Error("secret key checksum mismatch");
  return { keyId, seed: sk.subarray(0, 32), pk: sk.subarray(32, 64) };
}

export function sign(message, secretText, trustedComment) {
  const s = parseSecret(secretText);
  const key = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: b64url(s.seed), x: b64url(s.pk) }, format: "jwk" });
  const sig = edSign(null, blake2b(Buffer.from(message), 64), key);
  const global = edSign(null, Buffer.concat([sig, Buffer.from(trustedComment, "utf8")]), key);
  return `untrusted comment: signature from cyw-keys\n${b64(Buffer.concat([Buffer.from("ED"), s.keyId, sig]))}\ntrusted comment: ${trustedComment}\n${b64(global)}\n`;
}

export function verify(message, sigText, pubText) {
  const pub = parsePublic(pubText);
  const lines = sigText.replace(/\r/g, "").split("\n");
  const sb = Buffer.from(lines[1] ?? "", "base64");
  if (!lines[2]?.startsWith("trusted comment: ") || sb.length !== 74 || sb.subarray(0, 2).toString() !== "ED" || !sb.subarray(2, 10).equals(pub.keyId)) return false;
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: b64url(pub.pk) }, format: "jwk" });
  const sig = sb.subarray(10, 74);
  return edVerify(null, blake2b(Buffer.from(message), 64), key, sig) && edVerify(null, Buffer.concat([sig, Buffer.from(lines[2].slice(17), "utf8")]), key, Buffer.from(lines[3] ?? "", "base64"));
}

// ---------------------------------------------------------------- CE chain documents ----
export function issueCert(rootSecretText, signingPubText, { serial, days = 30, purposes = ["ce-index", "ce-legal"], notBefore = Math.floor(Date.now() / 1000) }) {
  if (!Number.isInteger(serial) || serial < 1) throw new Error("--serial must be a positive integer (never reuse one)");
  if (!(days > 0 && days <= MAX_DAYS)) throw new Error(`--days must be 1..${MAX_DAYS}`);
  const sp = parsePublic(signingPubText);
  const root = parseSecret(rootSecretText);
  if (sp.pk.equals(root.pk)) throw new Error("the signing key must not be the root key");
  for (const p of purposes) if (!["ce-index", "ce-legal"].includes(p)) throw new Error(`unknown purpose ${p}`);
  const cert = JSON.stringify({ version: 1, type: "cyw-ce-signing-key", serial, key_id: keyIdHex(sp.keyId), public_key: sp.line, not_before: notBefore, not_after: notBefore + Math.round(days * 86400), purposes });
  return { cert, signature: sign(cert, rootSecretText, `cyw-ce-signing-key serial:${serial}`) };
}

export function revoke(rootSecretText, { sequence, previous = null, add = null }) {
  const prev = previous ? JSON.parse(previous.list) : { sequence: 0, revoked: [] };
  if (!Number.isInteger(sequence) || sequence <= prev.sequence) throw new Error(`--sequence must be greater than the previous list's ${prev.sequence}`);
  const revoked = prev.revoked.slice();
  if (add) revoked.push({ serial: add.serial, key_id: add.keyId ?? "", reason: add.reason ?? "" });
  const list = JSON.stringify({ version: 1, type: "cyw-ce-revocations", sequence, issued_at: Math.floor(Date.now() / 1000), revoked });
  return { list, signature: sign(list, rootSecretText, `cyw-ce-revocations sequence:${sequence}`) };
}

export function verifyChain(rootPubText, certBlob, revBlob, purpose, now = Math.floor(Date.now() / 1000)) {
  if (!verify(revBlob.list, revBlob.signature, rootPubText)) return "revocation list not signed by the root";
  if (!verify(certBlob.cert, certBlob.signature, rootPubText)) return "certificate not signed by the root";
  const c = JSON.parse(certBlob.cert), r = JSON.parse(revBlob.list);
  if (!c.purposes.includes(purpose)) return `not certified for ${purpose}`;
  if (c.not_after - c.not_before > MAX_DAYS * 86400) return "lifetime > 90 days";
  if (now < c.not_before - 300 || now > c.not_after + 300) return "outside validity";
  if (r.revoked.some((x) => x.serial === c.serial || (x.key_id && x.key_id.toUpperCase() === c.key_id.toUpperCase()))) return "revoked";
  return null;
}

/** The exact official legal manifest bytes the Owner signs offline with the Pikara key. */
export function officialManifest() {
  const m = JSON.parse(readFileSync(path.join(REPO, "legal", "manifest.json"), "utf8"));
  const docs = m.docs.filter((d) => d.scope === "official").map(({ doc, version, language, sha256, status }) => ({ doc, version, language, sha256, status, effective_at: null }));
  return JSON.stringify({ version: 1, scope: "official", docs });
}

// ---------------------------------------------------------------- CLI ----
function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) o[argv[i].slice(2)] = argv[i + 1]?.startsWith("--") || argv[i + 1] === undefined ? true : argv[++i];
    else o._.push(argv[i]);
  }
  return o;
}

function writePrivate(file, text) {
  const abs = path.resolve(file);
  if ((abs + path.sep).toLowerCase().startsWith((REPO + path.sep).toLowerCase())) throw new Error(`refusing to write a secret key inside the repository (${REPO})`);
  if (existsSync(abs)) throw new Error(`${abs} exists; refusing to overwrite a key`);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text, { mode: 0o600 });
  try { chmodSync(abs, 0o600); } catch {}
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const a = args(rest);
  const read = (f) => readFileSync(path.resolve(f), "utf8");
  try {
    if (cmd === "keygen") {
      if (!a.out) throw new Error("--out <path-without-extension> is required");
      const k = keygen(a.label ?? "cyw");
      writePrivate(`${a.out}.key`, k.secretText);
      writeFileSync(path.resolve(`${a.out}.pub`), k.publicText);
      console.log(JSON.stringify({ key_id: k.keyId, public_key: k.publicLine, secret_key_file: path.resolve(`${a.out}.key`) }, null, 2));
    } else if (cmd === "issue-cert") {
      const out = issueCert(read(a.root), read(a["signing-pub"]), { serial: Number(a.serial), days: a.days ? Number(a.days) : 30, purposes: a.purposes ? String(a.purposes).split(",") : undefined });
      console.log(JSON.stringify(out));
    } else if (cmd === "revoke") {
      const previous = a.from ? JSON.parse(read(a.from)) : null;
      const add = a.serial ? { serial: Number(a.serial), keyId: a["key-id"], reason: a.reason } : null;
      console.log(JSON.stringify(revoke(read(a.root), { sequence: Number(a.sequence), previous, add })));
    } else if (cmd === "official-manifest") {
      if (!a.out) throw new Error("--out <dir> is required");
      mkdirSync(path.resolve(a.out), { recursive: true });
      const f = path.join(path.resolve(a.out), "legal-manifest-official.json");
      writeFileSync(f, officialManifest());
      console.log(`wrote ${f}\nnext (offline, Pikara key): npx tauri signer sign -f <pikara.key> "${f}"\nthen: node tools/keys/cyw-keys.mjs combine-official --manifest "${f}" --sig "${f}.sig"`);
    } else if (cmd === "combine-official") {
      const manifest = read(a.manifest);
      let sig = read(a.sig).trim();
      if (!sig.startsWith("untrusted comment:")) sig = Buffer.from(sig, "base64").toString("utf8"); // Tauri writes base64 of the text
      console.log(JSON.stringify({ manifest, signature: sig }));
    } else if (cmd === "verify-chain") {
      const why = verifyChain(read(a["root-pub"]), JSON.parse(read(a.cert)), JSON.parse(read(a.revocations)), a.purpose ?? "ce-index");
      console.log(why ? `INVALID: ${why}` : "OK");
      process.exit(why ? 1 : 0);
    } else {
      console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 23).join("\n"));
      process.exit(cmd ? 2 : 0);
    }
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(1);
  }
}
