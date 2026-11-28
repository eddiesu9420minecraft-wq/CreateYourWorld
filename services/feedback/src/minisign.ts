// minisign signatures (https://jedisct1.github.io/minisign/), compatible with the Rust `minisign-verify` crate.
// Signing always uses the prehashed algorithm "ED": Ed25519 over BLAKE2b-512(message).
// Verification rejects the legacy "Ed" (non-prehashed) algorithm unless explicitly allowed.
// Ed25519 via crypto.subtle; BLAKE2b via @noble/hashes.
import { blake2b } from "@noble/hashes/blake2.js";

const enc = new TextEncoder();

export function b64decode(s: string): Uint8Array {
  const bin = atob(s.trim());
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
export function b64encode(b: Uint8Array): string {
  let bin = "";
  for (const x of b) bin += String.fromCharCode(x);
  return btoa(bin);
}
const b64url = (b: Uint8Array) => b64encode(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Key id as minisign prints it: the 8 bytes read as a little-endian u64, upper-case hex. */
export function keyIdHex(keyId: Uint8Array): string {
  let s = "";
  for (let i = keyId.length - 1; i >= 0; i--) s += keyId[i].toString(16).padStart(2, "0");
  return s.toUpperCase();
}

/** Takes either the whole file (with comment lines) or just the base64 line. */
function payloadLine(text: string, index = 0): string {
  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !/^(untrusted|trusted) comment:/.test(l));
  const line = lines[index];
  if (!line) throw new Error("missing key/signature line");
  return line;
}

export interface PublicKey {
  keyId: Uint8Array;
  pk: Uint8Array;
  keyIdHex: string;
  /** canonical base64 line ("RW...") */
  line: string;
}

export function parsePublicKey(text: string): PublicKey {
  const line = payloadLine(text);
  if (!/^[A-Za-z0-9+/]{56}$/.test(line)) throw new Error("not a minisign public key");
  const b = b64decode(line);
  if (b.length !== 42 || b[0] !== 0x45 || b[1] !== 0x64) throw new Error("not an Ed25519 minisign public key");
  const keyId = b.slice(2, 10);
  return { keyId, pk: b.slice(10, 42), keyIdHex: keyIdHex(keyId), line };
}

export function encodePublicKey(keyId: Uint8Array, pk: Uint8Array): string {
  return b64encode(concat(new Uint8Array([0x45, 0x64]), keyId, pk));
}

export function publicKeyFile(pub: PublicKey): string {
  return `untrusted comment: minisign public key ${pub.keyIdHex}\n${pub.line}\n`;
}

export interface SecretKey {
  keyId: Uint8Array;
  seed: Uint8Array;
  pk: Uint8Array;
}

/**
 * Parses an *unencrypted* minisign secret key (as written by `minisign -G -W`): 158 bytes
 * sig_alg "Ed" | kdf "\0\0" | cksum "B2" | salt(32) | ops(8) | mem(8) | key_id(8) | sk(64) | blake2b-256 checksum(32).
 */
export function parseSecretKey(text: string): SecretKey {
  const b = b64decode(payloadLine(text));
  if (b.length !== 158) throw new Error("unexpected minisign secret key length");
  if (b[0] !== 0x45 || b[1] !== 0x64) throw new Error("not an Ed25519 secret key");
  if (b[2] !== 0 || b[3] !== 0) throw new Error("encrypted minisign secret keys are not supported (use minisign -W)");
  if (b[4] !== 0x42 || b[5] !== 0x32) throw new Error("unknown checksum algorithm");
  const keyId = b.slice(54, 62);
  const sk = b.slice(62, 126);
  const chk = b.slice(126, 158);
  const expected = blake2b(concat(b.slice(0, 2), keyId, sk), { dkLen: 32 });
  if (!eq(chk, expected)) throw new Error("minisign secret key checksum mismatch");
  return { keyId, seed: sk.slice(0, 32), pk: sk.slice(32, 64) };
}

/** Builds an unencrypted minisign secret key file body (base64) — used by tests and fixture generators. */
export function encodeSecretKey(keyId: Uint8Array, seed: Uint8Array, pk: Uint8Array): string {
  const sk = concat(seed, pk);
  const head = new Uint8Array([0x45, 0x64, 0, 0, 0x42, 0x32]);
  const chk = blake2b(concat(head.slice(0, 2), keyId, sk), { dkLen: 32 });
  return b64encode(concat(head, new Uint8Array(32 + 8 + 8), keyId, sk, chk));
}

async function importPrivate(sk: SecretKey): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "jwk",
    { kty: "OKP", crv: "Ed25519", d: b64url(sk.seed), x: b64url(sk.pk) },
    { name: "Ed25519" },
    false,
    ["sign"],
  );
}

async function importPublic(pk: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", pk, { name: "Ed25519" }, false, ["verify"]);
}

/** Signs `message` (prehashed "ED"). Trusted comments must be a single line. */
export async function sign(
  message: Uint8Array,
  sk: SecretKey,
  trustedComment: string,
  untrustedComment = "signature from cyw-feedback",
): Promise<string> {
  if (/[\r\n]/.test(trustedComment + untrustedComment)) throw new Error("comments must be single-line");
  const key = await importPrivate(sk);
  const digest = blake2b(message, { dkLen: 64 });
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", key, digest));
  const global = new Uint8Array(await crypto.subtle.sign("Ed25519", key, concat(sig, enc.encode(trustedComment))));
  const sigLine = b64encode(concat(new Uint8Array([0x45, 0x44]), sk.keyId, sig));
  return `untrusted comment: ${untrustedComment}\n${sigLine}\ntrusted comment: ${trustedComment}\n${b64encode(global)}\n`;
}

export interface ParsedSignature {
  algorithm: "ED" | "Ed";
  keyId: Uint8Array;
  sig: Uint8Array;
  trustedComment: string;
  globalSig: Uint8Array;
}

export function parseSignature(text: string): ParsedSignature {
  const lines = text.replace(/\r/g, "").split("\n");
  if (lines.length < 4 || !lines[0].startsWith("untrusted comment:") || !lines[2].startsWith("trusted comment: ")) {
    throw new Error("malformed minisign signature");
  }
  const b = b64decode(lines[1]);
  if (b.length !== 74) throw new Error("malformed minisign signature");
  const alg = String.fromCharCode(b[0], b[1]);
  if (alg !== "ED" && alg !== "Ed") throw new Error("unknown signature algorithm");
  const globalSig = b64decode(lines[3]);
  if (globalSig.length !== 64) throw new Error("malformed global signature");
  return {
    algorithm: alg,
    keyId: b.slice(2, 10),
    sig: b.slice(10, 74),
    trustedComment: lines[2].slice("trusted comment: ".length),
    globalSig,
  };
}

export type VerifyResult =
  | { ok: true; trustedComment: string; keyIdHex: string }
  | { ok: false; reason: "malformed" | "legacy_algorithm" | "key_mismatch" | "bad_signature" | "bad_trusted_comment" };

/**
 * Verifies a minisign signature. Pass either `message` or its precomputed `blake2b512` digest
 * (for streamed downloads). Legacy "Ed" signatures are rejected unless `allowLegacy` (only possible with `message`).
 */
export async function verify(
  sigText: string,
  pub: PublicKey,
  input: { message?: Uint8Array; blake2b512?: Uint8Array; allowLegacy?: boolean },
): Promise<VerifyResult> {
  let s: ParsedSignature;
  try {
    s = parseSignature(sigText);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (s.algorithm === "Ed" && !(input.allowLegacy && input.message)) return { ok: false, reason: "legacy_algorithm" };
  if (!eq(s.keyId, pub.keyId)) return { ok: false, reason: "key_mismatch" };
  const key = await importPublic(pub.pk);
  let signed: Uint8Array;
  if (s.algorithm === "Ed") signed = input.message!;
  else signed = input.blake2b512 ?? blake2b(input.message ?? new Uint8Array(0), { dkLen: 64 });
  if (!(await crypto.subtle.verify("Ed25519", key, s.sig, signed))) return { ok: false, reason: "bad_signature" };
  if (!(await crypto.subtle.verify("Ed25519", key, s.globalSig, concat(s.sig, enc.encode(s.trustedComment))))) {
    return { ok: false, reason: "bad_trusted_comment" };
  }
  return { ok: true, trustedComment: s.trustedComment, keyIdHex: keyIdHex(s.keyId) };
}

/** Configured signing key (secret), or null when the value is empty (→ unsigned). */
export function loadSigningKey(value: string | undefined): SecretKey | null {
  if (!value || !value.trim()) return null;
  return parseSecretKey(value);
}

export function publicOf(sk: SecretKey): PublicKey {
  const line = encodePublicKey(sk.keyId, sk.pk);
  return { keyId: sk.keyId, pk: sk.pk, keyIdHex: keyIdHex(sk.keyId), line };
}
