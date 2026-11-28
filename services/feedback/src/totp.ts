// RFC 4226 / RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30 s) and RFC 4648 base32.
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const v = B32.indexOf(ch);
    if (v < 0) throw new Error("invalid base32");
    value = ((value << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export async function hotp(
  key: Uint8Array,
  counter: number,
  digits = 6,
  hash: "SHA-1" | "SHA-256" | "SHA-512" = "SHA-1",
): Promise<string> {
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    msg[i] = c % 256;
    c = Math.floor(c / 256);
  }
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg));
  const off = mac[mac.length - 1] & 15;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const totpStep = (t = Date.now(), period = 30) => Math.floor(t / 1000 / period);

/** Returns the matched time step (±1 window) or null. Steps ≤ `lastStep` are refused (no replay). */
export async function verifyTotp(key: Uint8Array, code: string, lastStep: number, t = Date.now()): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const step = totpStep(t);
  for (const s of [step - 1, step, step + 1]) {
    if (s <= lastStep) continue;
    if ((await hotp(key, s)) === code) return s;
  }
  return null;
}

export function otpauthUri(secret: string, label: string): string {
  return `otpauth://totp/${encodeURIComponent("CYW:" + label)}?secret=${secret}&issuer=CYW&algorithm=SHA1&digits=6&period=30`;
}
