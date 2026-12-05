// Argon2id password hashing (m = 19 MiB, t = 2, p = 1, 16-byte salt, PHC string).
// @noble/hashes is pure JS: workerd forbids runtime WebAssembly compilation, so hash-wasm cannot run there.
import { argon2id } from "@noble/hashes/argon2.js";
import { ApiError } from "./http";
import { charLength } from "./validate";

export const ARGON2 = { m: 19456, t: 2, p: 1, dkLen: 32, saltLen: 16 } as const;

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/=+$/, "");
function unb64(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function hashPassword(password: string): string {
  const salt = crypto.getRandomValues(new Uint8Array(ARGON2.saltLen));
  const hash = argon2id(password, salt, { t: ARGON2.t, m: ARGON2.m, p: ARGON2.p, dkLen: ARGON2.dkLen });
  return `$argon2id$v=19$m=${ARGON2.m},t=${ARGON2.t},p=${ARGON2.p}$${b64(salt)}$${b64(hash)}`;
}

const PHC_RE = /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{16,})\$([A-Za-z0-9+/]{16,})$/;

export function verifyPassword(password: string, phc: string | null): boolean {
  const m = phc ? PHC_RE.exec(phc) : null;
  if (!m) {
    // same work for unknown accounts, so timing does not reveal whether an address is registered
    argon2id(password, new Uint8Array(16), { t: ARGON2.t, m: ARGON2.m, p: ARGON2.p, dkLen: 32 });
    return false;
  }
  const expected = unb64(m[5]);
  const got = argon2id(password, unb64(m[4]), { m: Number(m[1]), t: Number(m[2]), p: Number(m[3]), dkLen: expected.length });
  let diff = got.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) diff |= got[i] ^ expected[i];
  return diff === 0;
}

/** A small built-in list of very common passwords (lower-case). */
const COMMON = new Set([
  "password", "password1", "password12", "password123", "passw0rd", "1234567890", "12345678910", "qwertyuiop",
  "qwerty1234", "qwerty12345", "1q2w3e4r5t", "1qaz2wsx3edc", "iloveyou12", "admin12345", "administrator",
  "welcome123", "letmein123", "football12", "baseball12", "sunshine12", "princess12", "abcd123456",
  "abc1234567", "1111111111", "0000000000", "zaq12wsxcde", "trustno1234", "superman12", "changeme12",
  "minecraft1", "minecraft123", "starwars12", "whatever12", "asdfghjkl1", "asdfghjkl;", "1234qwerasdf",
  "qazwsxedcrfv", "p@ssw0rd12", "password!!", "loveyou123", "computer12", "internet12", "createyourworld",
  "pikarascience", "iloveyou123", "q1w2e3r4t5", "a1b2c3d4e5", "aaaaaaaaaa", "1234512345", "9876543210",
]);

export function checkPasswordPolicy(password: unknown): string {
  if (typeof password !== "string") throw new ApiError(400, "invalid_body", "password must be a string");
  const len = charLength(password);
  if (len < 10) throw new ApiError(400, "weak_password", "Password must be at least 10 characters");
  if (len > 256) throw new ApiError(400, "too_long", "Password must be at most 256 characters");
  if (COMMON.has(password.toLowerCase()) || /^(.)\1+$/.test(password)) {
    throw new ApiError(400, "weak_password", "This password is too common");
  }
  return password;
}
