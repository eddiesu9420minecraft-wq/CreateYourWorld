// Phase-2 helpers: account registration through the real flow, throwaway minisign author keys,
// a mocked GitHub (releases, downloads, repo info, owner file) and CE setup shortcuts.
import { expect } from "vitest";
import { blake2b } from "@noble/hashes/blake2.js";
import { encodeSecretKey, encodePublicKey, parseSecretKey, sign, type SecretKey } from "../src/minisign";
import { setOutboundFetch } from "../src/outbound";
import { callJson, env, login, su, uniq, type Session } from "./helpers";

const enc = new TextEncoder();

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? enc.encode(data) : data));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---- legal consents (fictional test manifest from vitest.config.ts) -------------------------------------------
export async function consent(doc: string) {
  return { doc, version: "2026-11-28", sha256: await sha256Hex(`test:${doc}`), language: "zh-TW" };
}

// ---- accounts through the real flow ----------------------------------------------------------------------------
export async function passedHuman(purpose: "register" | "login" | "forgot", ip?: string): Promise<string> {
  const h = await callJson("POST", "/v1/human/start", { body: { purpose }, ip });
  expect(h.status).toBe(200);
  const p = await callJson("POST", `/v1/human/${h.body.human_id}/dev-pass`, { ip });
  expect(p.status).toBe(200);
  return h.body.human_id;
}

export async function mailboxTokens(email: string): Promise<{ subject: string; token: string | null; body: string }[]> {
  const r = await callJson("GET", `/v1/dev/mailbox?to=${encodeURIComponent(email)}`);
  return r.body.items.map((m: { subject: string; body: string }) => ({
    subject: m.subject,
    body: m.body,
    token: /\n\n([A-Za-z0-9_-]{43})\n/.exec(m.body)?.[1] ?? null,
  }));
}

export const PASSWORD = "correct horse battery staple 9";

export async function registerAndVerify(opts: { email?: string; password?: string; nickname?: string; ip?: string } = {}) {
  const email = opts.email ?? `${uniq("reg")}@example.test`;
  const password = opts.password ?? PASSWORD;
  const human_id = await passedHuman("register", opts.ip);
  const r = await callJson("POST", "/v1/account/register", {
    ip: opts.ip,
    body: { email, password, nickname: opts.nickname ?? "Tester", human_id, consents: [await consent("terms"), await consent("privacy")] },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  const [mail] = await mailboxTokens(email);
  const v = await callJson("POST", "/v1/account/verify-email", { body: { token: mail.token } });
  expect(v.status).toBe(200);
  return { email, password };
}

export async function passwordLogin(email: string, password = PASSWORD, ip?: string, extra: Record<string, unknown> = {}) {
  return callJson("POST", "/v1/account/login", { ip, body: { email, password, device_name: "Test PC", platform: "windows", ...extra } });
}

// ---- throwaway author keys ------------------------------------------------------------------------------------
export interface AuthorKey {
  secret: SecretKey;
  secretText: string;
  publicLine: string;
  keyIdHex: string;
}

export async function makeAuthorKey(): Promise<AuthorKey> {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey;
  const dec = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
  const seed = dec(jwk.d!);
  const pk = dec(jwk.x!);
  const keyId = crypto.getRandomValues(new Uint8Array(8));
  const secretText = encodeSecretKey(keyId, seed, pk);
  const secret = parseSecretKey(secretText);
  let hex = "";
  for (let i = 7; i >= 0; i--) hex += keyId[i].toString(16).padStart(2, "0");
  return { secret, secretText, publicLine: encodePublicKey(keyId, pk), keyIdHex: hex.toUpperCase() };
}

export const signBytes = (bytes: Uint8Array, key: AuthorKey) => sign(bytes, key.secret, `timestamp:1764300000\tfile:asset`, "signature from test author");

/** Legacy non-prehashed "Ed" signature (must be rejected by the server). */
export async function signLegacy(bytes: Uint8Array, key: AuthorKey): Promise<string> {
  const k = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "OKP",
      crv: "Ed25519",
      d: btoa(String.fromCharCode(...key.secret.seed)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
      x: btoa(String.fromCharCode(...key.secret.pk)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    },
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", k, bytes));
  const tc = "legacy";
  const global = new Uint8Array(await crypto.subtle.sign("Ed25519", k, new Uint8Array([...sig, ...enc.encode(tc)])));
  const line = btoa(String.fromCharCode(0x45, 0x64, ...key.secret.keyId, ...sig));
  return `untrusted comment: legacy\n${line}\ntrusted comment: ${tc}\n${btoa(String.fromCharCode(...global))}\n`;
}

void blake2b;

// ---- mocked GitHub ---------------------------------------------------------------------------------------------
export interface ReleaseFile {
  name: string;
  bytes: Uint8Array;
  /** override the digest GitHub reports (null = none) */
  digest?: string | null;
}

interface MockState {
  releases: Map<string, { draft: boolean; files: ReleaseFile[] }>;
  ownerFiles: Map<string, unknown>;
  permissions: Map<string, { admin: boolean; maintain: boolean }>;
  extra: ((url: string, init?: RequestInit) => Response | null) | null;
  calls: string[];
}

export const gh: MockState = { releases: new Map(), ownerFiles: new Map(), permissions: new Map(), extra: null, calls: [] };

const jres = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json" } });

/** Installs the GitHub mock (call in each test: setup.ts resets outbound fetch after every test). */
export function installGitHubMock() {
  setOutboundFetch(async (url, init) => {
    gh.calls.push(`${init?.method ?? "GET"} ${url}`);
    if (gh.extra) {
      const r = gh.extra(url, init);
      if (r) return r;
    }
    const u = new URL(url);
    let m = /^\/repos\/([^/]+\/[^/]+)\/releases\/tags\/(.+)$/.exec(u.pathname);
    if (u.hostname === "api.github.com" && m) {
      const rel = gh.releases.get(`${m[1]}@${decodeURIComponent(m[2])}`);
      if (!rel) return jres({ message: "Not Found" }, 404);
      return jres({
        tag_name: decodeURIComponent(m[2]),
        draft: rel.draft,
        assets: await Promise.all(
          rel.files.map(async (f) => ({
            name: f.name,
            size: f.bytes.length,
            digest: f.digest === undefined ? `sha256:${await sha256Hex(f.bytes)}` : f.digest,
            browser_download_url: `https://github.com/${m![1]}/releases/download/${m![2]}/${encodeURIComponent(f.name)}`,
          })),
        ),
      });
    }
    m = /^\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\/(.+)$/.exec(u.pathname);
    if (u.hostname === "github.com" && m) {
      // GitHub redirects downloads to its object storage
      return new Response(null, { status: 302, headers: { Location: `https://objects.githubusercontent.com/x/${m[1]}/${m[2]}/${m[3]}` } });
    }
    m = /^\/x\/([^/]+\/[^/]+)\/([^/]+)\/(.+)$/.exec(u.pathname);
    if (u.hostname === "objects.githubusercontent.com" && m) {
      const rel = gh.releases.get(`${m[1]}@${decodeURIComponent(m[2])}`);
      const f = rel?.files.find((x) => x.name === decodeURIComponent(m![3]));
      return f ? new Response(f.bytes) : new Response("nope", { status: 404 });
    }
    m = /^\/repos\/([^/]+\/[^/]+)\/contents\/\.cyw-ce\/owner\.json$/.exec(u.pathname);
    if (u.hostname === "api.github.com" && m) {
      const content = gh.ownerFiles.get(m[1]);
      if (content === undefined) return jres({ message: "Not Found" }, 404);
      const text = JSON.stringify(content);
      return jres({ encoding: "base64", size: text.length, content: btoa(text) });
    }
    m = /^\/repos\/([^/]+\/[^/]+)$/.exec(u.pathname);
    if (u.hostname === "api.github.com" && m) {
      return jres({ full_name: m[1], default_branch: "main", permissions: gh.permissions.get(m[1]) ?? { admin: false, maintain: false } });
    }
    return jres({ message: `unmocked ${url}` }, 500);
  });
}

export function addRelease(repo: string, tag: string, files: ReleaseFile[], draft = false) {
  gh.releases.set(`${repo}@${tag}`, { draft, files });
}

// ---- CE setup ---------------------------------------------------------------------------------------------------
export interface Dev {
  author: Session;
  key: AuthorKey;
  namespace: string;
  developerId: string;
}

let reviewerSession: Session | null = null;
export async function reviewer(): Promise<Session> {
  if (!reviewerSession) reviewerSession = await login("ce_reviewer", uniq("rev"));
  return reviewerSession;
}

export async function newDeveloper(opts: { approveKey?: boolean } = {}): Promise<Dev> {
  const author = await login("user", uniq("au"));
  const namespace = `ns-${uniq("").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 20)}`;
  const ap = await callJson("POST", "/v1/developer/apply", {
    token: author.token,
    body: { namespace, display_name: `Dev ${namespace}`, accept: [await consent("developer"), await consent("publishing")] },
  });
  expect(ap.status, JSON.stringify(ap.body)).toBe(201);
  const key = await makeAuthorKey();
  const k = await callJson("PUT", "/v1/developer/key", { token: author.token, headers: su(author), body: { public_key: key.publicLine } });
  expect(k.status, JSON.stringify(k.body)).toBe(202);
  if (opts.approveKey !== false) {
    const rv = await reviewer();
    const r = await callJson("POST", `/v1/review/keys/${ap.body.developer.developer_id}`, { token: rv.token, headers: su(rv), body: { decision: "approve" } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  return { author, key, namespace, developerId: ap.body.developer.developer_id };
}

export function softwareBody(name: string, repo: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    kind: "app",
    repo,
    license: "MIT",
    homepage: "https://example.test/hello",
    tagline: "A tiny test app",
    description: "Says hello. Fictional software for tests.",
    feedback: { mode: "cyw" },
    categories: [
      { id: "bug", label: "錯誤" },
      { id: "crash", label: "當機" },
    ],
    templates: { bug: "重現步驟：" },
    security: { private_reports: true, contact_url: "https://example.test/security" },
    ...overrides,
  };
}

/** Creates a software draft and verifies ownership with the owner file. Call installGitHubMock() first. */
export async function newSoftware(dev: Dev, overrides: Record<string, unknown> = {}) {
  const name = (overrides.name as string) ?? `App${uniq("").replace(/[^A-Za-z0-9]/g, "").slice(-8)}`;
  const repo = `${dev.namespace}/${name.toLowerCase()}`;
  const r = await callJson("POST", "/v1/developer/software", { token: dev.author.token, body: softwareBody(name, repo, overrides) });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const sw = r.body.software;
  gh.ownerFiles.set(repo, { user_id: dev.author.user_id, nonce: sw.ownership.file.content.nonce });
  const v = await callJson("POST", `/v1/developer/software/${encodeURIComponent(sw.id)}/verify/file`, { token: dev.author.token });
  expect(v.status, JSON.stringify(v.body)).toBe(200);
  return { ...sw, repo, path: encodeURIComponent(sw.id) as string };
}

/** Builds a signed release in the mock and returns the submission assets. */
export async function signedRelease(repo: string, tag: string, key: AuthorKey, opts: { content?: string } = {}) {
  const exe = enc.encode(opts.content ?? `fake windows binary for ${repo} ${tag} ${uniq()}`);
  const sig = enc.encode(await signBytes(exe, key));
  addRelease(repo, tag, [
    { name: "Hello.exe", bytes: exe },
    { name: "Hello.exe.minisig", bytes: sig },
  ]);
  return [{ platform: "windows-x86_64", name: "Hello.exe", sha256: await sha256Hex(exe), kind: "portable", launch: null, signature: "Hello.exe.minisig" }];
}

export async function submitAndApprove(dev: Dev, sw: { id: string; path: string; repo: string }, version: string, kind: "listing" | "update") {
  const assets = await signedRelease(sw.repo, `v${version}`, dev.key);
  const s = await callJson("POST", `/v1/developer/software/${sw.path}/submissions`, {
    token: dev.author.token,
    headers: su(dev.author),
    body: { kind, version, tag: `v${version}`, assets },
  });
  expect(s.status, JSON.stringify(s.body)).toBe(201);
  const rv = await reviewer();
  const a = await callJson("POST", `/v1/review/submissions/${s.body.submission.id}`, { token: rv.token, headers: su(rv), body: { decision: "approve", notes: "ok" } });
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  return { submission: s.body.submission, sequence: a.body.index_sequence as number };
}

export { env };
