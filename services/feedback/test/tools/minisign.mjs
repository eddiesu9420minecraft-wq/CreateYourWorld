#!/usr/bin/env node
// Tiny minisign implementation for Node, independent from the Worker code (node:crypto Ed25519 + BLAKE2b-512).
// Used by the vitest globalSetup to create THROWAWAY test keys and to verify what the server signed.
//
//   node test/tools/minisign.mjs keygen                   → prints an unencrypted secret key + public key (throwaway)
//   node test/tools/minisign.mjs verify <pubkey-file|RW..> <file> <file.minisig>
//   node test/tools/minisign.mjs verify-fixture [path]    → verifies test/fixtures/ce-index.generated.json
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as edSign, verify as edVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import { blake2b } from "@noble/hashes/blake2.js";

const b64 = (b) => Buffer.from(b).toString("base64");
const b64url = (b) => Buffer.from(b).toString("base64url");
const blake512 = (data) => createHash("blake2b512").update(data).digest();

export function keyIdHex(keyId) {
  return Buffer.from(keyId).reverse().toString("hex").toUpperCase();
}

/** Generates a throwaway minisign key pair. */
export function keygen() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  const seed = Buffer.from(jwk.d, "base64url");
  const pk = Buffer.from(jwk.x, "base64url");
  const keyId = randomBytes(8);
  const sk = Buffer.concat([seed, pk]);
  const head = Buffer.from([0x45, 0x64, 0, 0, 0x42, 0x32]); // "Ed", kdf none, "B2"
  const chk = Buffer.from(blake2b(Buffer.concat([head.subarray(0, 2), keyId, sk]), { dkLen: 32 }));
  const secretLine = b64(Buffer.concat([head, Buffer.alloc(48), keyId, sk, chk]));
  const publicLine = b64(Buffer.concat([Buffer.from("Ed"), keyId, pk]));
  void publicKey;
  return {
    keyIdHex: keyIdHex(keyId),
    secretKey: `untrusted comment: THROWAWAY test key (unencrypted) — never use for real releases\n${secretLine}\n`,
    publicKey: `untrusted comment: minisign public key ${keyIdHex(keyId)}\n${publicLine}\n`,
    publicLine,
  };
}

function payload(text) {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^(untrusted|trusted) comment:/.test(l))[0];
}

export function parsePublicKey(text) {
  const b = Buffer.from(payload(text), "base64");
  if (b.length !== 42 || b.subarray(0, 2).toString() !== "Ed") throw new Error("not a minisign public key");
  return { keyId: b.subarray(2, 10), pk: b.subarray(10, 42) };
}

function secretFromText(text) {
  const b = Buffer.from(payload(text), "base64");
  if (b.length !== 158) throw new Error("bad secret key");
  return { keyId: b.subarray(54, 62), seed: b.subarray(62, 94), pk: b.subarray(94, 126) };
}

/** Prehashed ("ED") signature, like `minisign -S`. */
export function sign(message, secretText, trustedComment, untrusted = "signature from cyw test tool") {
  const sk = secretFromText(secretText);
  const key = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: b64url(sk.seed), x: b64url(sk.pk) }, format: "jwk" });
  const sig = edSign(null, blake512(message), key);
  const global = edSign(null, Buffer.concat([sig, Buffer.from(trustedComment, "utf8")]), key);
  return `untrusted comment: ${untrusted}\n${b64(Buffer.concat([Buffer.from("ED"), sk.keyId, sig]))}\ntrusted comment: ${trustedComment}\n${b64(global)}\n`;
}

/** Legacy (non-prehashed, "Ed") signature — only to test that the server rejects it. */
export function signLegacy(message, secretText, trustedComment) {
  const sk = secretFromText(secretText);
  const key = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: b64url(sk.seed), x: b64url(sk.pk) }, format: "jwk" });
  const sig = edSign(null, Buffer.from(message), key);
  const global = edSign(null, Buffer.concat([sig, Buffer.from(trustedComment, "utf8")]), key);
  return `untrusted comment: legacy\n${b64(Buffer.concat([Buffer.from("Ed"), sk.keyId, sig]))}\ntrusted comment: ${trustedComment}\n${b64(global)}\n`;
}

/** Verifies a minisign signature; prehashed only (legacy "Ed" is rejected, like the CYW client). */
export function verify(message, sigText, pubText) {
  const pub = parsePublicKey(pubText);
  const lines = sigText.replace(/\r/g, "").split("\n");
  if (!lines[0].startsWith("untrusted comment:") || !lines[2]?.startsWith("trusted comment: ")) return { ok: false, reason: "malformed" };
  const sb = Buffer.from(lines[1], "base64");
  if (sb.length !== 74) return { ok: false, reason: "malformed" };
  if (sb.subarray(0, 2).toString() !== "ED") return { ok: false, reason: "legacy_or_unknown_algorithm" };
  if (!sb.subarray(2, 10).equals(pub.keyId)) return { ok: false, reason: "key_mismatch" };
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: b64url(pub.pk) }, format: "jwk" });
  const sig = sb.subarray(10, 74);
  if (!edVerify(null, blake512(message), key, sig)) return { ok: false, reason: "bad_signature" };
  const trusted = lines[2].slice("trusted comment: ".length);
  if (!edVerify(null, Buffer.concat([sig, Buffer.from(trusted, "utf8")]), key, Buffer.from(lines[3], "base64"))) {
    return { ok: false, reason: "bad_trusted_comment" };
  }
  return { ok: true, trustedComment: trusted };
}

// ---- CLI ------------------------------------------------------------------------------------------------
const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());
if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "keygen") {
    const k = keygen();
    process.stdout.write(`# THROWAWAY key pair (key id ${k.keyIdHex}) — for local testing only\n# secret key:\n${k.secretKey}# public key:\n${k.publicKey}`);
  } else if (cmd === "verify") {
    const [pub, file, sig] = args;
    const pubText = pub.startsWith("RW") ? pub : readFileSync(pub, "utf8");
    const r = verify(readFileSync(file), readFileSync(sig, "utf8"), pubText);
    console.log(JSON.stringify(r));
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === "verify-fixture") {
    const path = args[0] ?? new URL("../fixtures/ce-index.generated.json", import.meta.url);
    const f = JSON.parse(readFileSync(path, "utf8"));
    const r = verify(Buffer.from(f.index, "utf8"), f.signature, f.public_key);
    console.log(JSON.stringify({ ...r, sequence: JSON.parse(f.index).sequence }));
    process.exit(r.ok ? 0 : 1);
  } else {
    console.error("usage: minisign.mjs keygen | verify <pub> <file> <sig> | verify-fixture [path]");
    process.exit(2);
  }
}
