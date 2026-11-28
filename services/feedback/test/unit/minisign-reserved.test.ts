import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { loadSigningKey, parsePublicKey, parseSecretKey, parseSignature, publicOf, sign, verify } from "../../src/minisign";
import { isReservedName, namespaceProblem } from "../../src/reserved";
import { makeAuthorKey, signLegacy } from "../phase2-helpers";

const enc = new TextEncoder();

describe("minisign", () => {
  it("sign → verify (prehashed ED), with trusted comment", async () => {
    const k = await makeAuthorKey();
    const msg = enc.encode("hello minisign");
    const sig = await sign(msg, k.secret, "timestamp:1\tfile:hello");
    expect(parseSignature(sig).algorithm).toBe("ED");
    const pub = parsePublicKey(k.publicLine);
    expect(pub.keyIdHex).toBe(k.keyIdHex);
    expect(await verify(sig, pub, { message: msg })).toEqual({ ok: true, trustedComment: "timestamp:1\tfile:hello", keyIdHex: k.keyIdHex });
  });

  it("rejects a tampered message, a forged trusted comment, another key and a legacy signature", async () => {
    const k = await makeAuthorKey();
    const other = await makeAuthorKey();
    const msg = enc.encode("payload");
    const sig = await sign(msg, k.secret, "tc");
    const pub = parsePublicKey(k.publicLine);
    expect(await verify(sig, pub, { message: enc.encode("payloaX") })).toEqual({ ok: false, reason: "bad_signature" });
    expect(await verify(sig.replace("trusted comment: tc", "trusted comment: evil"), pub, { message: msg })).toEqual({ ok: false, reason: "bad_trusted_comment" });
    expect(await verify(sig, parsePublicKey(other.publicLine), { message: msg })).toEqual({ ok: false, reason: "key_mismatch" });
    const legacy = await signLegacy(msg, k);
    expect(parseSignature(legacy).algorithm).toBe("Ed");
    expect(await verify(legacy, pub, { message: msg })).toEqual({ ok: false, reason: "legacy_algorithm" });
    expect(await verify("garbage", pub, { message: msg })).toEqual({ ok: false, reason: "malformed" });
  });

  it("parses the throwaway unencrypted secret keys from the test tool (checksum checked)", () => {
    const sk = loadSigningKey(env.CE_ROOT_SIGNING_KEY)!;
    expect(publicOf(sk).line).toBe(parsePublicKey(env.TEST_CE_ROOT_PUBLIC).line);
    expect(publicOf(sk).keyIdHex).toBe(env.TEST_CE_ROOT_KEY_ID);
    expect(loadSigningKey("")).toBeNull();
    const line = env.CE_ROOT_SIGNING_KEY!.split("\n")[1];
    const corrupted = line.slice(0, 100) + (line[100] === "A" ? "B" : "A") + line.slice(101);
    expect(() => parseSecretKey(corrupted)).toThrow();
  });

  it("a server signature verifies with the independent Node implementation", async () => {
    const sk = loadSigningKey(env.CE_ROOT_SIGNING_KEY)!;
    const message = JSON.stringify({ hello: "世界", n: 1 });
    const signature = await sign(enc.encode(message), sk, "file:x.json");
    const r = await fetch(`${env.TEST_COLLECTOR_URL}/verify`, {
      method: "POST",
      body: JSON.stringify({ message, signature, public_key: env.TEST_CE_ROOT_PUBLIC }),
    });
    expect(await r.json()).toEqual({ ok: true, trustedComment: "file:x.json" });
    const bad = await fetch(`${env.TEST_COLLECTOR_URL}/verify`, {
      method: "POST",
      body: JSON.stringify({ message: message + " ", signature, public_key: env.TEST_CE_ROOT_PUBLIC }),
    });
    expect(((await bad.json()) as { ok: boolean }).ok).toBe(false);
  });
});

describe("reserved CE namespaces", () => {
  it("syntax", () => {
    for (const ok of ["alice", "abc", "my-tools", "a1b2c3", "x".repeat(32)]) expect(namespaceProblem(env, ok), ok).toBeNull();
    for (const bad of ["ab", "Alice", "-abc", "abc-", "a--b", "a_b", "a.b", "x".repeat(33), "ａｌｉｃｅ", "", 42]) {
      expect(namespaceProblem(env, bad), String(bad)).not.toBeNull();
    }
  });
  it("reserved names, case-insensitive and after removing non-alphanumerics", () => {
    for (const r of [
      "pikara",
      "pi-kara",
      "cyw",
      "c-y-w",
      "cyws",
      "official",
      "offi-cial",
      "runx",
      "run-x",
      "runx-tools",
      "createyourworld",
      "create-your-world",
      "createyourworld-fans",
      "pikarasciencestudio",
      "pikara-science-studio",
      "createyourworldstudio",
    ]) {
      expect(namespaceProblem(env, r), r).toBe("this namespace is reserved");
    }
    // the check itself also normalises case, punctuation and full-width forms
    expect(isReservedName(env, "Run_X")).toBe(true);
    expect(isReservedName(env, "ＣＹＷ")).toBe(true);
    expect(isReservedName(env, "Pikara Science Studio")).toBe(true);
    // same rule as the CYW client (`source::is_reserved`): anything starting with pikara / createyourworld / runx
    for (const r of ["pikara-tools", "pikara2", "Pikara_Official", "runx-pro", "createyourworld-x"]) {
      expect(isReservedName(env, r), r).toBe(true);
    }
    for (const ok of ["alice", "runner", "pikachu", "cy", "officially-not"]) {
      // "officially-not" → "officiallynot" ≠ "official"; "runner" doesn't start with "runx"
      expect(isReservedName(env, ok), ok).toBe(false);
    }
  });
});
