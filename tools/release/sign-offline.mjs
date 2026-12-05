#!/usr/bin/env node
// Offline release signing (Owner only). The Pikara release private key stays on this machine.
//
//   node tools/release/sign-offline.mjs vX.Y.Z --key <path-to-encrypted-tauri-key> [--assets <dir>] [--upload]
//
// 1. Downloads the DRAFT release's unsigned packages (or uses --assets <dir>).
// 2. Signs each package with `npx tauri signer sign -f <key>` (asks for the key password; the key is never copied).
// 3. Verifies every signature with the public key compiled into CYW (pikara-secure) — a wrong key aborts.
// 4. Builds SHA256SUMS.txt + update.json (release_manifest example: refuses unless every platform verifies),
//    signs update.json, verifies it like a client would.
// 5. Only with --upload: uploads the .sig files, SHA256SUMS.txt, update.json and update.json.sig to the draft.
//    Publishing is a separate, manual step (release workflow, workflow_dispatch) after review.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const argv = process.argv.slice(2);
const tag = argv.find((a) => /^v\d/.test(a));
const opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (n) => argv.includes(`--${n}`);
const key = opt("key");
const fail = (m) => { console.error(`error: ${m}`); process.exit(1); };
if (!tag || !key) fail("usage: sign-offline.mjs vX.Y.Z --key <key-file> [--assets <dir>] [--upload]");
if (!existsSync(key)) fail(`key file not found: ${key}`);
if ((path.resolve(key) + path.sep).toLowerCase().startsWith((repo + path.sep).toLowerCase())) fail("the signing key must not live inside the repository");

const run = (cmd, args, o = {}) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: false, ...o });
  if (r.status !== 0) fail(`${cmd} ${args.join(" ")} failed (${r.status})`);
};
const version = tag.slice(1);
// the repo's own Tauri CLI, through node (no npx / shell PATH assumptions)
const tauri = (args) => run(process.execPath, [path.join(repo, "node_modules", "@tauri-apps", "cli", "tauri.js"), ...args], { cwd: repo, shell: false });
const assets = path.resolve(opt("assets") ?? path.join(repo, ".tmp", "release", tag));
mkdirSync(assets, { recursive: true });

if (!opt("assets")) run("gh", ["release", "download", tag, "-D", assets, "--clobber", "--pattern", "CreateYourWorld_*"]);
const packages = readdirSync(assets).filter((f) => /(-setup\.exe|\.app\.tar\.gz)$/.test(f));
if (packages.length === 0) fail(`no packages in ${assets}`);

for (const p of packages) {
  // tauri signer prompts for the password (TAURI_SIGNING_PRIVATE_KEY_PASSWORD may be set in this shell instead)
  tauri(["signer", "sign", "-f", key, path.join(assets, p)]);
  run("cargo", ["run", "-q", "--manifest-path", "crates/pikara-secure/Cargo.toml", "--example", "verify_artifact", "--", path.join(assets, p), path.join(assets, `${p}.sig`)], { cwd: repo });
}
const out = path.join(assets, "manifest");
mkdirSync(out, { recursive: true });
run("cargo", ["run", "-q", "--manifest-path", "crates/pikara-secure/Cargo.toml", "--example", "release_manifest", "--", assets, version, "eddiesu9420minecraft-wq/CreateYourWorld", path.join(repo, "docs", "release-notes", `${tag}.md`), out], { cwd: repo });
tauri(["signer", "sign", "-f", key, path.join(out, "update.json")]);
run("cargo", ["run", "-q", "--manifest-path", "crates/pikara-secure/Cargo.toml", "--example", "verify_manifest", "--", path.join(out, "update.json"), path.join(out, "update.json.sig"), "0.0.0"], { cwd: repo });
console.log(`\nAll signatures verify with the compiled-in Pikara key.\n  packages: ${packages.join(", ")}\n  manifest: ${out}`);

if (flag("upload")) {
  const files = packages.map((p) => path.join(assets, `${p}.sig`)).concat(["update.json", "update.json.sig", "SHA256SUMS.txt"].map((f) => path.join(out, f)));
  run("gh", ["release", "upload", tag, ...files, "--clobber"]);
  console.log(`Uploaded signatures to the DRAFT ${tag}. Publishing is separate: run the release workflow (workflow_dispatch) after review.`);
} else {
  console.log("Dry run: nothing uploaded (add --upload).");
}
