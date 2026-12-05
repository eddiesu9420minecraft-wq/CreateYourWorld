// ip_h = HMAC-SHA256(IP_HASH_SECRET, ip | UTC date) → rotates daily. The raw IP is never stored or logged.
import type { Env } from "./env";
import { isDevelopment } from "./env";

const enc = new TextEncoder();

export const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

export function ipSecret(env: Env): string {
  if (env.IP_HASH_SECRET) return env.IP_HASH_SECRET;
  if (isDevelopment(env)) return "development-only-ip-hash-secret";
  throw new Error("IP_HASH_SECRET is not configured");
}

export async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  let s = "";
  for (const b of sig) s += b.toString(16).padStart(2, "0");
  return s;
}

export async function ipHash(secret: string, ip: string, t = Date.now()): Promise<string> {
  return (await hmacHex(secret, `${ip}|${utcDay(t)}`)).slice(0, 32);
}
