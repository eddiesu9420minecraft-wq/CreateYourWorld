// CE online signing with a short-term, rotatable, revocable key (ACCOUNT_CE.md §5 "CE signing keys").
//
// The Worker NEVER holds a root private key. The Owner keeps the CE root key offline and issues, also offline:
//   CE_SIGNING_CERT  = {"cert":"<json>","signature":"<minisign by CE ROOT>"}
//   CE_REVOCATIONS   = {"list":"<json>","signature":"<minisign by CE ROOT>"}
// The Worker signs with the short-term secret CE_SIGNING_KEY and passes cert + revocations through byte-for-byte;
// clients verify root → cert → content. The Worker cannot verify against the root (it has no root key), so it only does
// sanity checks and FAILS CLOSED (503 ce_signing_unavailable, nothing signed) when anything is off.
import type { Env } from "./env";
import { isDevelopment } from "./env";
import { ApiError } from "./http";
import { parseSecretKey, parseSignature, publicOf, sign, type SecretKey } from "./minisign";
import { now } from "./ratelimit";

export type CePurpose = "ce-index" | "ce-legal";

export interface CeSigner {
  key: SecretKey;
  serial: number;
  cert: { cert: string; signature: string };
  revocations: { list: string; signature: string };
}

const unavailable = (why: string) => new ApiError(503, "ce_signing_unavailable", `CE signing is unavailable: ${why}`);

function parseEnvelope(raw: string | undefined, field: "cert" | "list", name: string): { body: string; signature: string; parsed: Record<string, unknown> } {
  if (!raw || !raw.trim()) throw unavailable(`${name} is not configured`);
  let env: Record<string, unknown>;
  try {
    env = JSON.parse(raw);
  } catch {
    throw unavailable(`${name} is not valid JSON`);
  }
  const body = env[field];
  const signature = env.signature;
  if (typeof body !== "string" || typeof signature !== "string") throw unavailable(`${name} must be {"${field}": "<json>", "signature": "<minisign>"}`);
  try {
    if (parseSignature(signature).algorithm !== "ED") throw new Error("legacy");
  } catch {
    throw unavailable(`${name} signature is not a prehashed minisign signature`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw unavailable(`${name}.${field} is not valid JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw unavailable(`${name}.${field} must be an object`);
  return { body, signature, parsed: parsed as Record<string, unknown> };
}

const isU64 = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** True when nothing CE-signing related is configured (development may then serve unsigned content). */
export function ceSigningUnconfigured(env: Env): boolean {
  return !env.CE_SIGNING_KEY && !env.CE_SIGNING_CERT && !env.CE_REVOCATIONS;
}

/** Validates the short-term key, its cert and the revocation list for `purpose`; throws 503 when unusable. */
export function ceSigner(env: Env, purpose: CePurpose, t = now()): CeSigner {
  let key: SecretKey;
  try {
    if (!env.CE_SIGNING_KEY || !env.CE_SIGNING_KEY.trim()) throw new Error("missing");
    key = parseSecretKey(env.CE_SIGNING_KEY);
  } catch {
    throw unavailable("CE_SIGNING_KEY is missing or not an unencrypted minisign secret key");
  }
  const pub = publicOf(key);

  const cert = parseEnvelope(env.CE_SIGNING_CERT, "cert", "CE_SIGNING_CERT");
  const c = cert.parsed;
  if (c.version !== 1 || c.type !== "cyw-ce-signing-key") throw unavailable("certificate has the wrong version/type");
  if (!isU64(c.serial) || !isU64(c.not_before) || !isU64(c.not_after)) throw unavailable("certificate fields are malformed");
  if (c.public_key !== pub.line || c.key_id !== pub.keyIdHex) throw unavailable("certificate does not match CE_SIGNING_KEY");
  if (t < c.not_before || t > c.not_after) throw unavailable("certificate is not valid now");
  if (!Array.isArray(c.purposes) || !c.purposes.includes(purpose)) throw unavailable(`certificate is not valid for ${purpose}`);

  const rev = parseEnvelope(env.CE_REVOCATIONS, "list", "CE_REVOCATIONS");
  const r = rev.parsed;
  if (r.version !== 1 || r.type !== "cyw-ce-revocations" || !isU64(r.sequence) || !isU64(r.issued_at) || !Array.isArray(r.revoked)) {
    throw unavailable("revocation list is malformed");
  }
  for (const item of r.revoked as unknown[]) {
    const o = (item ?? {}) as Record<string, unknown>;
    if (o.serial === c.serial || o.key_id === c.key_id) throw unavailable("the signing certificate is revoked");
  }
  return {
    key,
    serial: c.serial,
    cert: { cert: cert.body, signature: cert.signature },
    revocations: { list: rev.body, signature: rev.signature },
  };
}

export interface CeSignedResponse {
  signature: string | null;
  cert: { cert: string; signature: string } | null;
  revocations: { list: string; signature: string } | null;
}

/**
 * Signs `content` for `purpose`. Development with nothing configured → unsigned (all null; clients treat it as
 * untrusted). Otherwise any problem → 503 before anything is signed.
 */
export async function ceSign(env: Env, purpose: CePurpose, content: string, trustedComment: string): Promise<CeSignedResponse> {
  if (isDevelopment(env) && ceSigningUnconfigured(env)) return { signature: null, cert: null, revocations: null };
  const s = ceSigner(env, purpose);
  const signature = await sign(new TextEncoder().encode(content), s.key, `${trustedComment}\tcert:${s.serial}`, `cyw ${purpose} (short-term key ${publicOf(s.key).keyIdHex})`);
  return { signature, cert: s.cert, revocations: s.revocations };
}
