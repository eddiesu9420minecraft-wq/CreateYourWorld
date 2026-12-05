// Verifies a CE release on GitHub before it can enter review: every asset exists, the GitHub digest equals the
// submitted sha256, the downloaded bytes hash to it, and the asset's .minisig verifies (prehashed "ED") with the
// author's approved key. Legacy "Ed" signatures are rejected.
import { blake2b } from "@noble/hashes/blake2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { Env } from "./env";
import { verify, type PublicKey } from "./minisign";
import { downloadFromGitHub, outboundFetch } from "./outbound";

export const MAX_ASSET_BYTES = 512 * 1024 * 1024;
const MAX_SIG_BYTES = 8 * 1024;

export interface SubmittedAsset {
  platform: string;
  name: string;
  sha256: string;
  kind: string;
  launch: string | null;
  signature: string;
}

export interface VerifiedAsset extends SubmittedAsset {
  size: number;
}

export interface Reason {
  asset: string | null;
  code: string;
  message: string;
}

const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

export const releaseDownloadUrl = (repo: string, tag: string, name: string) =>
  `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;

interface ReleaseAsset {
  name: string;
  digest: string | null;
  size: number;
}

async function fetchRelease(env: Env, repo: string, tag: string): Promise<{ draft: boolean; assets: ReleaseAsset[] } | null> {
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  const res = await outboundFetch(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, { headers });
  if (res.status === 404) {
    await res.body?.cancel();
    return null;
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`GitHub release lookup failed (${res.status})`);
  }
  const j = (await res.json()) as { draft?: boolean; assets?: { name?: unknown; digest?: unknown; size?: unknown }[] };
  return {
    draft: j.draft === true,
    assets: (j.assets ?? []).map((a) => ({
      name: String(a.name ?? ""),
      digest: typeof a.digest === "string" ? a.digest : null,
      size: typeof a.size === "number" ? a.size : 0,
    })),
  };
}

async function readSmall(res: Response, max: number): Promise<Uint8Array | null> {
  if (!res.ok || !res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const ch of chunks) {
    out.set(ch, o);
    o += ch.byteLength;
  }
  return out;
}

/** Streams an asset and returns its SHA-256 (hex), BLAKE2b-512 and size. */
async function hashAsset(res: Response): Promise<{ sha256: string; blake: Uint8Array; size: number } | "too_large" | null> {
  if (!res.ok || !res.body) return null;
  const s = sha256.create();
  const b = blake2b.create({ dkLen: 64 });
  const reader = res.body.getReader();
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ASSET_BYTES) {
      await reader.cancel();
      return "too_large";
    }
    s.update(value);
    b.update(value);
  }
  return { sha256: toHex(s.digest()), blake: b.digest(), size };
}

export async function verifyRelease(
  env: Env,
  repo: string,
  tag: string,
  assets: SubmittedAsset[],
  key: PublicKey,
): Promise<{ reasons: Reason[]; verified: VerifiedAsset[] }> {
  const reasons: Reason[] = [];
  const verified: VerifiedAsset[] = [];
  let release: Awaited<ReturnType<typeof fetchRelease>>;
  try {
    release = await fetchRelease(env, repo, tag);
  } catch {
    return { reasons: [{ asset: null, code: "github_unavailable", message: "Could not read the GitHub release" }], verified };
  }
  if (!release) return { reasons: [{ asset: null, code: "release_not_found", message: `No release ${tag} in ${repo}` }], verified };
  if (release.draft) return { reasons: [{ asset: null, code: "release_is_draft", message: "Draft releases cannot be submitted" }], verified };

  for (const a of assets) {
    const ra = release.assets.find((x) => x.name === a.name);
    if (!ra) {
      reasons.push({ asset: a.name, code: "asset_missing", message: "Asset is not in the GitHub release" });
      continue;
    }
    if (!ra.digest) {
      reasons.push({ asset: a.name, code: "github_digest_missing", message: "GitHub reports no digest for this asset" });
      continue;
    }
    if (ra.digest.toLowerCase() !== `sha256:${a.sha256}`) {
      reasons.push({ asset: a.name, code: "digest_mismatch", message: "GitHub digest does not equal the submitted sha256" });
      continue;
    }
    const sigAsset = release.assets.find((x) => x.name === a.signature);
    if (!sigAsset) {
      reasons.push({ asset: a.name, code: "signature_missing", message: `Signature ${a.signature} is not in the release` });
      continue;
    }
    let sigText: string;
    try {
      const bytes = await readSmall(await downloadFromGitHub(releaseDownloadUrl(repo, tag, a.signature)), MAX_SIG_BYTES);
      if (!bytes) throw new Error("bad signature download");
      sigText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
    } catch {
      reasons.push({ asset: a.name, code: "signature_unreadable", message: "Could not download the signature" });
      continue;
    }
    let hashed: Awaited<ReturnType<typeof hashAsset>>;
    try {
      hashed = await hashAsset(await downloadFromGitHub(releaseDownloadUrl(repo, tag, a.name)));
    } catch {
      hashed = null;
    }
    if (hashed === "too_large") {
      reasons.push({ asset: a.name, code: "asset_too_large", message: "Asset is larger than 512 MiB" });
      continue;
    }
    if (!hashed) {
      reasons.push({ asset: a.name, code: "asset_unreadable", message: "Could not download the asset" });
      continue;
    }
    if (hashed.sha256 !== a.sha256) {
      reasons.push({ asset: a.name, code: "sha256_mismatch", message: "Downloaded bytes do not match the submitted sha256" });
      continue;
    }
    const v = await verify(sigText, key, { blake2b512: hashed.blake });
    if (!v.ok) {
      const msg: Record<string, string> = {
        legacy_algorithm: "Legacy (non-prehashed) minisign signatures are not accepted; sign with a current minisign",
        key_mismatch: "Signed with a different key than your approved author key",
        bad_signature: "Signature does not verify",
        bad_trusted_comment: "Trusted comment signature does not verify",
        malformed: "Signature file is malformed",
      };
      reasons.push({ asset: a.name, code: `signature_${v.reason}`, message: msg[v.reason] });
      continue;
    }
    verified.push({ ...a, size: hashed.size });
  }
  return { reasons, verified };
}
