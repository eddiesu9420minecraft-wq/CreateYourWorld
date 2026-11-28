import { describe, expect, it } from "vitest";
import { argon2id } from "@noble/hashes/argon2.js";
import { canonicalJson, entryHash, GENESIS, verifyChain, type AuditRow } from "../../src/audit";
import { ApiError } from "../../src/http";
import { ipHash, utcDay } from "../../src/iphash";
import { ARGON2, checkPasswordPolicy, hashPassword, verifyPassword } from "../../src/password";
import { LOGIN_DELAYS, loginDelay } from "../../src/ratelimit";
import { base32Decode, base32Encode, hotp, verifyTotp } from "../../src/totp";
import { ulid, ULID_RE } from "../../src/ulid";

describe("argon2id", () => {
  it("uses m = 19 MiB, t = 2, p = 1, 16-byte salt, PHC encoding", () => {
    const h = hashPassword("a long enough passphrase");
    const m = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(h);
    expect(m).not.toBeNull();
    const salt = Uint8Array.from(atob(m![1] + "=".repeat((4 - (m![1].length % 4)) % 4)), (c) => c.charCodeAt(0));
    expect(salt.length).toBe(16);
    expect(ARGON2).toMatchObject({ m: 19456, t: 2, p: 1 });
    expect(hashPassword("a long enough passphrase")).not.toBe(h); // random salt
  });
  it("verifies the right password only", () => {
    const h = hashPassword("correct horse battery staple");
    expect(verifyPassword("correct horse battery staple", h)).toBe(true);
    expect(verifyPassword("correct horse battery stapl3", h)).toBe(false);
    expect(verifyPassword("anything", null)).toBe(false);
    expect(verifyPassword("anything", "$argon2i$v=19$m=1,t=1,p=1$AAAA$BBBB")).toBe(false);
  });
  it("is deterministic for fixed inputs with the production parameters", () => {
    const a = argon2id("password", "somesalt12345678", { t: 2, m: 19456, p: 1, dkLen: 32 });
    const b = argon2id("password", "somesalt12345678", { t: 2, m: 19456, p: 1, dkLen: 32 });
    expect(a).toEqual(b);
    expect(a.length).toBe(32);
  });
  it("password policy: 10..256 chars, common passwords rejected", () => {
    const code = (p: unknown) => {
      try {
        checkPasswordPolicy(p);
        return null;
      } catch (e) {
        return (e as ApiError).code;
      }
    };
    expect(code("short")).toBe("weak_password");
    expect(code("password123")).toBe("weak_password");
    expect(code("Qwertyuiop")).toBe("weak_password");
    expect(code("aaaaaaaaaaaa")).toBe("weak_password");
    expect(code("x".repeat(257))).toBe("too_long");
    expect(code("tea-kettle-orbit-42")).toBeNull();
    expect(code(42)).toBe("invalid_body");
  });
});

describe("TOTP (RFC 6238 test vectors, SHA-1)", () => {
  const key = new TextEncoder().encode("12345678901234567890");
  const vectors: [number, string][] = [
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ];
  for (const [t, code] of vectors) {
    it(`T=${t}`, async () => {
      expect(await hotp(key, Math.floor(t / 30), 8)).toBe(code);
    });
  }
  it("RFC 4226 HOTP vectors (6 digits)", async () => {
    const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    for (let i = 0; i < 10; i++) expect(await hotp(key, i)).toBe(expected[i]);
  });
  it("accepts ±1 step and refuses replays", async () => {
    const t = 1_764_300_000_000;
    const step = Math.floor(t / 30000);
    const now = await hotp(key, step);
    const prev = await hotp(key, step - 1);
    expect(await verifyTotp(key, now, 0, t)).toBe(step);
    expect(await verifyTotp(key, prev, 0, t)).toBe(step - 1);
    expect(await verifyTotp(key, await hotp(key, step - 2), 0, t)).toBeNull();
    expect(await verifyTotp(key, now, step, t)).toBeNull(); // already used
    expect(await verifyTotp(key, "12345", 0, t)).toBeNull();
  });
  it("base32 round trip (RFC 4648)", () => {
    expect(base32Encode(new TextEncoder().encode("foobar"))).toBe("MZXW6YTBOI");
    expect(new TextDecoder().decode(base32Decode("MZXW6YTBOI"))).toBe("foobar");
    const r = crypto.getRandomValues(new Uint8Array(20));
    expect(base32Decode(base32Encode(r))).toEqual(r);
  });
});

describe("ip_h", () => {
  it("rotates daily, is stable within a day, depends on the secret and never contains the IP", async () => {
    const day1 = Date.UTC(2026, 10, 28, 1, 0, 0);
    const day1b = Date.UTC(2026, 10, 28, 23, 59, 0);
    const day2 = Date.UTC(2026, 10, 29, 0, 0, 1);
    const a = await ipHash("s1", "203.0.113.7", day1);
    expect(await ipHash("s1", "203.0.113.7", day1b)).toBe(a);
    expect(await ipHash("s1", "203.0.113.7", day2)).not.toBe(a);
    expect(await ipHash("s2", "203.0.113.7", day1)).not.toBe(a);
    expect(await ipHash("s1", "203.0.113.8", day1)).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toContain("203");
    expect(utcDay(day2)).toBe("2026-11-29");
  });
});

describe("login cooldown schedule", () => {
  it("0,0,0,0,30 s,1 m,2 m,5 m,15 m (cap)", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 50].map(loginDelay)).toEqual([0, 0, 0, 0, 30, 60, 120, 300, 900, 900, 900]);
    expect(LOGIN_DELAYS).toHaveLength(9);
  });
});

describe("ULID", () => {
  it("is 26 Crockford base32 chars and sorts by time", () => {
    const a = ulid(1_700_000_000_000);
    const b = ulid(1_700_000_000_001);
    expect(a).toMatch(ULID_RE);
    expect(a < b).toBe(true);
  });
});

describe("audit hash chain", () => {
  it("canonical JSON sorts keys recursively", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"x":2,"y":1}]},"b":1}');
  });
  it("detects tampering", async () => {
    const rows: AuditRow[] = [];
    let prev = GENESIS;
    for (let i = 1; i <= 3; i++) {
      const e = { at: 1000 + i, actor_id: "u1", action: `a${i}`, target: null, details: { i } };
      const hash = await entryHash(prev, e);
      rows.push({ seq: i, at: e.at, actor_id: e.actor_id, action: e.action, target: null, details: canonicalJson(e.details), prev_hash: prev, hash });
      prev = hash;
    }
    expect(await verifyChain(rows)).toBeNull();
    const tampered = rows.map((r) => ({ ...r }));
    tampered[1].details = canonicalJson({ i: 99 });
    expect(await verifyChain(tampered)).toBe(2);
  });
});
