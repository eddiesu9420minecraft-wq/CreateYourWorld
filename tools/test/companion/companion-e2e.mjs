#!/usr/bin/env node
// Companion assets end to end, through the real `cyw` command line (no window).
//
//   node tools/test/companion/companion-e2e.mjs <cyw built with --features test-feed> <empty work dir>
//
// * Isolation: every run uses its own `PIKARA_CYW_DATA_DIR` and `PIKARA_CYW_TEST_FEED` inside <work dir>, and
//   `PIKARA_CYW_ENV_KEY` (throwaway PATH key). The real CYW data, the official feed and the Pikara release key are
//   never used. The signature story signs with a one-time Ed25519 key generated here (kept in memory only).
// * Product: the real catalog entry of PikaraScienceStudio (its `companions` declaration); in the signature
//   story the feed catalog replaces it with the same entry plus the throwaway `minisignPublicKey`.
// * The "app" is a tiny native program (rustc) that prints what it finds: $PIKARA_ASSET_PACK, the pack next to
//   the executable, and the pack header. The packs are 120 MiB files in the `.pak` layout (PKPAK1 header).
// * Results: <work>/companion-e2e.log (every command and its output) and <work>/companion-e2e.json (summary).

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const [cyw, workArg] = process.argv.slice(2);
if (!cyw || !workArg) {
  console.error("usage: companion-e2e.mjs <cyw.exe (test-feed build)> <empty work dir>");
  process.exit(2);
}
const work = path.resolve(workArg);
if (fs.existsSync(work) && fs.readdirSync(work).length) {
  console.error(`${work} is not empty`);
  process.exit(2);
}
fs.mkdirSync(work, { recursive: true });
const LOG = path.join(work, "companion-e2e.log");
const log = (s) => fs.appendFileSync(LOG, s + "\n");
const results = [];
const MiB = 1024 * 1024;
const PACK_SIZE = 120 * MiB;
const REPO = "eddiesu9420minecraft-wq__PikaraScienceStudio";
const EXE = process.platform === "win32" ? ".exe" : "";

function check(story, name, ok, detail = "") {
  results.push({ story, name, ok: !!ok, detail });
  log(`${ok ? "PASS" : "FAIL"} [${story}] ${name}${detail ? " — " + detail : ""}`);
  console.log(`${ok ? "PASS" : "FAIL"} [${story}] ${name}`);
}

// ---------------------------------------------------------------------------------------------- fixtures

const FIXTURE = `
use std::io::Read;
fn main() {
    if option_env!("FIX_MODE") == Some("setup") { return; } // a "setup.exe" that installs nothing
    let ver = option_env!("FIX_VER").unwrap_or("?");
    let env = std::env::var("PIKARA_ASSET_PACK").unwrap_or_default();
    let exe = std::env::current_exe().unwrap();
    let beside = exe.with_file_name("pikara-assets.pak");
    let mut header = [0u8; 7];
    let header_ok = std::fs::File::open(&env).and_then(|mut f| f.read_exact(&mut header)).is_ok() && &header == b"PKPAK1\\n";
    let size = std::fs::metadata(&env).map(|m| m.len()).unwrap_or(0);
    println!("CYWFIX version={} pack_env={} env_size={} header_ok={} beside_exists={} same_file={}", ver, env, size, header_ok, beside.exists(),
        std::fs::canonicalize(&env).ok() == std::fs::canonicalize(&beside).ok());
}
`;

function rustc(ver, mode) {
  const dir = path.join(work, "fixture");
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, "fix.rs");
  fs.writeFileSync(src, FIXTURE);
  const out = path.join(dir, `fix-${mode || "app"}-${ver}${EXE}`);
  const r = spawnSync("rustc", ["--edition", "2021", "-O", src, "-o", out], { env: { ...process.env, FIX_VER: ver, FIX_MODE: mode || "" }, windowsHide: true, encoding: "utf8" });
  if (r.status !== 0) throw new Error("rustc failed: " + r.stderr);
  return out;
}

/** A pack in the Studio layout: PKPAK1\n, u64 LE index length, index JSON, file bodies (random). */
function makePack(file, seedName) {
  const body = PACK_SIZE - 1024;
  const index = Buffer.from(JSON.stringify({ files: [{ path: `models/${seedName}.glb`, size: body, sha256: "", offset: 0 }] }).padEnd(1024 - 15, " "));
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(index.length));
  const fd = fs.openSync(file, "w");
  fs.writeSync(fd, Buffer.from("PKPAK1\n"));
  fs.writeSync(fd, len);
  fs.writeSync(fd, index);
  let left = body;
  while (left > 0) {
    const n = Math.min(left, 8 * MiB);
    fs.writeSync(fd, crypto.randomBytes(n));
    left -= n;
  }
  fs.closeSync(fd);
}

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// one-time minisign key (prehashed "ED" signatures, Tauri base64 form) — never written to disk
function newKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const pk = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const id = crypto.randomBytes(8);
  const idHex = Buffer.from(id).reverse().toString("hex").toUpperCase();
  const pubText = `untrusted comment: minisign public key: ${idHex}\n${Buffer.concat([Buffer.from("Ed"), id, pk]).toString("base64")}\n`;
  return {
    pub: Buffer.from(pubText).toString("base64"),
    sign(file) {
      const h = crypto.createHash("blake2b512").update(fs.readFileSync(file)).digest();
      const sig = crypto.sign(null, h, privateKey);
      const tc = `timestamp:${Math.floor(Date.now() / 1000)}\tfile:${path.basename(file)}\thashed`;
      const g = crypto.sign(null, Buffer.concat([sig, Buffer.from(tc)]), privateKey);
      const text = `untrusted comment: signature from throwaway companion-e2e key\n${Buffer.concat([Buffer.from("ED"), id, sig]).toString("base64")}\ntrusted comment: ${tc}\n${g.toString("base64")}\n`;
      return Buffer.from(text).toString("base64");
    },
  };
}

// ---------------------------------------------------------------------------------------------- feed

class Feed {
  constructor(name) {
    this.dir = path.join(work, name, "feed");
    this.data = path.join(work, name, "data");
    fs.mkdirSync(path.join(this.dir, "releases"), { recursive: true });
    fs.mkdirSync(this.data, { recursive: true });
    this.releases = [];
  }
  catalog(entry) {
    fs.writeFileSync(path.join(this.dir, "catalog.json"), JSON.stringify([entry], null, 2));
  }
  /** files: [{name, src, digest?: true|false|"wrong", sig?: key|"none", sums?: true}], tamper?: name */
  release(tag, files, { tamper, sumsOverride } = {}) {
    const dir = path.join(this.dir, "assets", tag);
    fs.mkdirSync(dir, { recursive: true });
    const assets = [];
    let sums = "";
    for (const f of files) {
      const dst = path.join(dir, f.name);
      fs.copyFileSync(f.src, dst);
      const h = sha256(dst);
      sums += `${h}  ${f.name}\n`;
      if (f.key) {
        fs.writeFileSync(`${dst}.sig`, f.key.sign(dst));
        assets.push({ name: `${f.name}.sig`, size: fs.statSync(`${dst}.sig`).size, browser_download_url: `assets/${tag}/${f.name}.sig`, digest: null });
      }
      if (tamper === f.name) {
        // flip one byte in the middle AFTER digest, SHA256SUMS and signature were made
        const fd = fs.openSync(dst, "r+");
        const pos = Math.floor(fs.statSync(dst).size / 2);
        const b = Buffer.alloc(1);
        fs.readSync(fd, b, 0, 1, pos);
        b[0] ^= 0xff;
        fs.writeSync(fd, b, 0, 1, pos);
        fs.closeSync(fd);
      }
      assets.push({ name: f.name, size: f.size ?? fs.statSync(dst).size, browser_download_url: `assets/${tag}/${f.name}`, digest: f.digest === false ? null : `sha256:${h}` });
    }
    fs.writeFileSync(path.join(dir, "SHA256SUMS.txt"), sumsOverride ?? sums);
    assets.push({ name: "SHA256SUMS.txt", size: fs.statSync(path.join(dir, "SHA256SUMS.txt")).size, browser_download_url: `assets/${tag}/SHA256SUMS.txt`, digest: null });
    this.releases = this.releases.filter((r) => r.tag_name !== tag);
    this.releases.unshift({ tag_name: tag, name: tag, prerelease: tag.includes("-"), draft: false, html_url: "", published_at: new Date().toISOString(), body: "companion e2e", assets });
    fs.writeFileSync(path.join(this.dir, "releases", `${REPO}.json`), JSON.stringify(this.releases, null, 2));
  }
  drop(tag) {
    this.releases = this.releases.filter((r) => r.tag_name !== tag);
    fs.writeFileSync(path.join(this.dir, "releases", `${REPO}.json`), JSON.stringify(this.releases, null, 2));
  }
  cyw(args, extraEnv = {}) {
    const env = { ...process.env, PIKARA_CYW_DATA_DIR: this.data, PIKARA_CYW_TEST_FEED: this.dir, PIKARA_CYW_ENV_KEY: "Software\\PikaraCywTest\\companion-e2e", CYW_LANG: "zh-TW", ...extraEnv };
    for (const k of ["GITHUB_TOKEN", "GH_TOKEN"]) delete env[k];
    const t0 = Date.now();
    const r = spawnSync(cyw, args, { env, windowsHide: true, encoding: "utf8", timeout: 15 * 60 * 1000 });
    const ms = Date.now() - t0;
    log(`\n$ cyw ${args.join(" ")}${Object.keys(extraEnv).length ? "   [" + Object.entries(extraEnv).map(([k, v]) => `${k}=${v}`).join(" ") + "]" : ""}\n(exit ${r.status}, ${ms} ms)\n${r.stdout}${r.stderr}`);
    let json = null;
    if (args.includes("--json")) {
      try {
        json = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
      } catch {}
    }
    return { code: r.status, out: r.stdout + r.stderr, json, ms };
  }
  installed() {
    // installed.json keeps the key older CYW builds wrote ("pikara-science-studio"); one product is installed here
    return Object.values(JSON.parse(fs.readFileSync(path.join(this.data, "installed.json"), "utf8")).apps)[0];
  }
  storeRefs() {
    const f = path.join(this.data, "companions", "refs.json");
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")).blobs : {};
  }
  parts() {
    const d = path.join(this.data, "downloads");
    return fs.existsSync(d) ? fs.readdirSync(d).filter((n) => n.startsWith("companion-")) : [];
  }
  runApp(tag) {
    const r = this.cyw(["run", tag ? `PikaraScienceStudio@${tag}` : "PikaraScienceStudio", "--", "check"]);
    const m = /CYWFIX version=(\S+) pack_env=(.*?) env_size=(\d+) header_ok=(\w+) beside_exists=(\w+) same_file=(\w+)/.exec(r.out);
    return m ? { code: r.code, version: m[1], env: m[2], size: Number(m[3]), header: m[4] === "true", beside: m[5] === "true", same: m[6] === "true" } : { code: r.code, out: r.out };
  }
}

function linkCount(file) {
  if (process.platform === "win32") {
    const r = spawnSync("fsutil", ["hardlink", "list", file], { windowsHide: true, encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim().split(/\r?\n/).filter(Boolean).length : -1;
  }
  return fs.statSync(file).nlink;
}

// ---------------------------------------------------------------------------------------------- build inputs

console.log("building fixtures and 120 MiB packs …");
const bundled = JSON.parse(fs.readFileSync(new URL("../../../crates/cyw-core/catalog/products.json", import.meta.url), "utf8")).find((p) => p.id === "PikaraScienceStudio");
const apps = Object.fromEntries(["0.3.4", "0.4.0", "0.4.1", "0.4.2", "0.4.3", "0.4.4", "0.4.5", "0.4.6"].map((v) => [v, rustc(v)]));
const setup = rustc("setup", "setup");
const packA = path.join(work, "packA.pak");
const packB = path.join(work, "packB.pak");
makePack(packA, "A");
makePack(packB, "B");
const shaA = sha256(packA);
const shaB = sha256(packB);
log(`packA ${shaA} (${PACK_SIZE} bytes)\npackB ${shaB}`);
const exe = (v) => ({ name: "PikaraScienceStudio.exe", src: apps[v] });

// ================================================================================ story 1: no signing key (today's Studio)
{
  const S = "1-Studio";
  const f = new Feed("story1");
  check(S, "bundled catalog declares the pack (no feed catalog override)", bundled.companions?.[0]?.env === "PIKARA_ASSET_PACK" && !fs.existsSync(path.join(f.dir, "catalog.json")));

  // 1a: v0.3.4 predates the pack (since v0.4.0-alpha): installs without one
  f.release("v0.3.4", [exe("0.3.4")]);
  let r = f.cyw(["--json", "download", "PikaraScienceStudio", "-r", "v0.3.4"]);
  check(S, "v0.3.4 (before `since`) installs without a pack", r.code === 0 && (r.json?.companions ?? []).length === 0, `exit ${r.code}`);

  // 1b: install / update to v0.4.0 with the pack
  f.release("v0.4.0", [exe("0.4.0"), { name: "pikara-assets.pak", src: packA }]);
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  const c0 = r.json?.companions?.[0];
  check(S, "install: v0.4.0 + pack downloaded and verified", r.code === 0 && c0?.state === "ready" && c0?.sha256 === shaA, `exit ${r.code}, state ${c0?.state}, ${r.ms} ms`);
  check(S, "install: pack verified by GitHub digest and SHA256SUMS; signature not configured", c0?.verification?.githubDigest?.status === "passed" && c0?.verification?.checksumFile?.status === "passed" && c0?.verification?.signature?.status === "not-configured");
  let v = f.installed().versions.find((x) => x.tag === "v0.4.0");
  const placed040 = v?.companions?.[0]?.path;
  check(S, "install: pack placed next to the program", placed040 && path.dirname(placed040) === path.dirname(v.launch) && sha256(placed040) === shaA);
  const blobA = path.join(f.data, "companions", "blobs", shaA);
  check(S, "install: content-addressed store holds the pack", fs.existsSync(blobA));
  check(S, "install: placed file is a hard link to the store (no second copy)", linkCount(blobA) === 2, `links ${linkCount(blobA)}`);
  let run = f.runApp();
  check(S, "launch: PIKARA_ASSET_PACK points at the pack, header PKPAK1, same file as the one beside the exe", run.version === "0.4.0" && run.header && run.size === PACK_SIZE && run.beside && run.same, JSON.stringify(run));

  // 1c: program update, pack unchanged (re-uploaded with its pack id in the name): not downloaded again
  const packIdName = `pikara-assets_${shaA.slice(0, 16)}.pak`;
  f.release("v0.4.1", [exe("0.4.1"), { name: packIdName, src: packA }]);
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  const c1 = r.json?.companions?.[0];
  check(S, "update, same pack: reused from the store, nothing downloaded", r.code === 0 && c1?.state === "reused" && c1?.sha256 === shaA && f.parts().length === 0, `exit ${r.code}, state ${c1?.state}, ${r.ms} ms`);
  check(S, "update, same pack: pack id in the name accepted (prefix of SHA-256)", c1?.version === shaA.slice(0, 16) && c1?.name === packIdName);
  check(S, "update, same pack: still one blob, one more link", Object.keys(f.storeRefs()).length === 1 && linkCount(blobA) >= 3, `links ${linkCount(blobA)}`);
  run = f.runApp();
  check(S, "launch v0.4.1 finds the pack", run.version === "0.4.1" && run.header && run.same, JSON.stringify(run));

  // 1d: pack changed, connection breaks every 20 MiB: 4 attempts (3 retries) each resume, then the job fails
  f.release("v0.4.2", [exe("0.4.2"), { name: "pikara-assets.pak", src: packB }]);
  r = f.cyw(["update", "PikaraScienceStudio"], { PIKARA_CYW_TEST_FEED_CUT: String(20 * MiB) });
  const partB = path.join(f.data, "downloads", `companion-pikara-assets-${shaB}.part`);
  const partLen = fs.existsSync(partB) ? fs.statSync(partB).size : 0;
  check(S, "interrupted: fails after 4 attempts with a clear message, partial download kept", r.code !== 0 && /已重試 3 次/.test(r.out) && partLen === 80 * MiB, `exit ${r.code}, part ${partLen}`);
  check(S, "interrupted: retried with back-off, each attempt resuming where the previous stopped", /attempt 2, resuming at 20\.0 MB/.test(r.out) && /attempt 3, resuming at 40\.0 MB/.test(r.out) && /attempt 4, resuming at 60\.0 MB/.test(r.out) && !/attempt 5/.test(r.out));
  v = f.installed();
  check(S, "interrupted: v0.4.1 still default, v0.4.2 not installed", v.current === "v0.4.1" && !v.versions.some((x) => x.tag === "v0.4.2"));
  run = f.runApp();
  check(S, "interrupted: v0.4.1 still starts with its pack", run.version === "0.4.1" && run.header, JSON.stringify(run));

  // 1e: next run resumes from 80 MiB and finishes (asset changed → downloaded once)
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  const c2 = r.json?.companions?.[0];
  check(S, "resume: continues from the kept 80 MiB and completes", r.code === 0 && c2?.state === "ready" && c2?.resumedFrom === 80 * MiB && c2?.sha256 === shaB, `exit ${r.code}, resumedFrom ${c2?.resumedFrom}`);
  check(S, "resume: .part removed after it moved into the store", f.parts().length === 0);
  run = f.runApp();
  check(S, "launch v0.4.2: the new pack", run.version === "0.4.2" && run.header && sha256(run.env) === shaB, JSON.stringify(run));

  // 1f: retry inside one run: cut every 50 MiB → 3 attempts, succeeds in the same command
  const packD = path.join(work, "packD.pak");
  fs.copyFileSync(packB, packD);
  fs.appendFileSync(packD, "d"); // new content: must be downloaded
  f.release("v0.4.3", [exe("0.4.3"), { name: "pikara-assets.pak", src: packD }]);
  r = f.cyw(["--json", "update", "PikaraScienceStudio"], { PIKARA_CYW_TEST_FEED_CUT: String(50 * MiB) });
  const c3 = r.json?.companions?.[0];
  check(S, "retry: connection lost twice (every 50 MiB), retried and finished in the same run", r.code === 0 && c3?.state === "ready" && c3?.attempts === 3 && c3?.sha256 === sha256(packD), `exit ${r.code}, attempts ${c3?.attempts}`);

  // 1g: tampered pack (digest + SHA256SUMS + name are the original's): refused, nothing installed
  const packC = path.join(work, "packC.pak");
  fs.copyFileSync(packB, packC);
  fs.appendFileSync(packC, "x"); // distinct content so nothing can be reused
  f.release("v0.4.4", [exe("0.4.4"), { name: "pikara-assets.pak", src: packC }], { tamper: "pikara-assets.pak" });
  const before = f.installed().current;
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  check(S, "tampered pack: refused (exit 4, security)", r.code === 4 && /附屬檔 pikara-assets\.pak 驗證失敗/.test(r.out), `exit ${r.code}`);
  check(S, "tampered pack: deleted, default unchanged, v0.4.4 not installed", f.parts().length === 0 && f.installed().current === before && !f.installed().versions.some((x) => x.tag === "v0.4.4"));
  check(S, "tampered pack: nothing from it in the store", !Object.keys(f.storeRefs()).includes(sha256(path.join(f.dir, "assets", "v0.4.4", "pikara-assets.pak"))));
  f.drop("v0.4.4");

  // 1h: not enough disk space: the pack claims 50 TB → refused before anything is downloaded
  // the bundled entry caps the pack at 4 GiB (maxSize): for this step only, the feed catalog lifts the cap
  const { maxSize, ...noCap } = bundled.companions[0];
  f.catalog({ ...bundled, companions: [noCap] });
  f.release("v0.4.5", [exe("0.4.5"), { name: "pikara-assets.pak", src: packC, size: 50 * 1024 ** 4 }]);
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  fs.rmSync(path.join(f.dir, "catalog.json"));
  check(S, "disk full: clear error before downloading", r.code !== 0 && /磁碟空間不足/.test(r.out) && /需要 50\.0 TB/.test(r.out), `exit ${r.code}`);
  check(S, "disk full: nothing downloaded, default unchanged", f.parts().length === 0 && f.installed().current === before && !fs.readdirSync(path.join(f.data, "downloads")).some((n) => n.includes("v0.4.5")));
  f.drop("v0.4.5");

  // 1i: install fails after the pack was fetched (installer that installs nothing): old version kept
  f.release("v0.4.6", [{ name: "Pikara.Science.Studio_0.4.6_x64-setup.exe", src: setup }, { name: "pikara-assets.pak", src: packB }]);
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  check(S, "install failure: reported, v0.4.6 not recorded", r.code !== 0 && /安裝失敗（原有版本未受影響）/.test(r.out) && !f.installed().versions.some((x) => x.tag === "v0.4.6"), `exit ${r.code}`);
  check(S, "install failure: no v0.4.6 folder left behind", !fs.existsSync(path.join(f.data, "apps", "PikaraScienceStudio", "v0.4.6")));
  check(S, "install failure: no store reference to v0.4.6 (the fetched pack stays as an unreferenced cache entry)", !JSON.stringify(f.storeRefs()).includes("@v0.4.6"));
  run = f.runApp();
  check(S, "install failure: previous default still starts with its pack", run.version === before.replace(/^v/, "") && run.header, JSON.stringify(run));
  f.drop("v0.4.6");

  // 1j: uninstalling every version frees the store
  r = f.cyw(["--json", "-y", "uninstall", "PikaraScienceStudio"]);
  const blobs = fs.existsSync(path.join(f.data, "companions", "blobs")) ? fs.readdirSync(path.join(f.data, "companions", "blobs")).filter((n) => !n.startsWith(".")) : [];
  const refs = f.storeRefs();
  const orphans = Object.entries(refs).filter(([, b]) => b.refs.length === 0).map(([k]) => k);
  check(S, "uninstall: every installed pack freed; only unreferenced cache from the failed install remains (≤ 24 h)", r.code === 0 && Object.values(refs).every((b) => b.refs.length === 0) && blobs.every((b) => orphans.includes(b)) && blobs.length <= 1, `exit ${r.code}, blobs ${blobs.length}`);
}

// ================================================================================ story 2: signature required (throwaway key)
{
  const S = "2-signed";
  const key = newKey();
  const other = newKey();
  const f = new Feed("story2");
  f.catalog({ ...bundled, minisignPublicKey: key.pub, requireChecksumFile: true });
  const sexe = (v, k = key) => ({ name: "PikaraScienceStudio.exe", src: apps[v], key: k });

  // 2a: everything signed by the catalog key
  f.release("v0.4.0", [sexe("0.4.0"), { name: "pikara-assets.pak", src: packA, key }]);
  let r = f.cyw(["--json", "download", "PikaraScienceStudio", "-r", "v0.4.0"]);
  const c = r.json?.companions?.[0];
  check(S, "signed: program and pack signatures pass", r.code === 0 && r.json?.verification?.signature?.status === "passed" && c?.verification?.signature?.status === "passed", `exit ${r.code}`);
  let run = f.runApp();
  check(S, "signed: launch finds the pack", run.version === "0.4.0" && run.header, JSON.stringify(run));

  // 2b: pack without .sig → refused although its SHA-256 is right
  f.release("v0.4.1", [sexe("0.4.1"), { name: "pikara-assets.pak", src: packB }]);
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  check(S, "pack without .sig: refused (exit 4)", r.code === 4 && /缺少 \.sig/.test(r.out), `exit ${r.code}`);
  check(S, "pack without .sig: not installed", f.installed().current === "v0.4.0" && !f.installed().versions.some((x) => x.tag === "v0.4.1"));
  f.drop("v0.4.1");

  // 2c: pack signed by another key → refused
  f.release("v0.4.2", [sexe("0.4.2"), { name: "pikara-assets.pak", src: packB, key: other }]);
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  check(S, "pack signed by another key: refused (exit 4)", r.code === 4 && /簽章無效/.test(r.out), `exit ${r.code}`);
  check(S, "pack signed by another key: deleted, not installed", f.parts().length === 0 && f.installed().current === "v0.4.0");
  f.drop("v0.4.2");

  // 2d: pack missing from SHA256SUMS (product requires it) but digest present → refused
  const sums = `${sha256(apps["0.4.3"])}  PikaraScienceStudio.exe\n`;
  f.release("v0.4.3", [sexe("0.4.3"), { name: "pikara-assets.pak", src: packB, key }], { sumsOverride: sums });
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  check(S, "pack not listed in required SHA256SUMS: refused", r.code !== 0 && /產品要求 SHA256SUMS/.test(r.out), `exit ${r.code}`);
  f.drop("v0.4.3");

  // 2e: same pack, new program: reused, but its signature is checked again against the stored copy
  f.release("v0.4.4", [sexe("0.4.4"), { name: "pikara-assets.pak", src: packA, key }]);
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  const c4 = r.json?.companions?.[0];
  check(S, "reuse under signing: stored pack re-verified (signature passed), not downloaded", r.code === 0 && c4?.state === "reused" && c4?.verification?.signature?.status === "passed", `exit ${r.code}, state ${c4?.state}`);

  // 2f: stored pack corrupted on disk (all links share it) → re-verification fails, it is downloaded again
  const blob = path.join(f.data, "companions", "blobs", shaA);
  const fd = fs.openSync(blob, "r+");
  fs.writeSync(fd, Buffer.from("X"), 0, 1, 5000);
  fs.closeSync(fd);
  f.release("v0.4.5", [sexe("0.4.5"), { name: "pikara-assets.pak", src: packA, key }]);
  r = f.cyw(["--json", "update", "PikaraScienceStudio"]);
  const c5 = r.json?.companions?.[0];
  check(S, "corrupted store copy: detected, downloaded again and verified", r.code === 0 && c5?.state === "ready" && sha256(blob) === shaA, `exit ${r.code}, state ${c5?.state}`);
  run = f.runApp();
  check(S, "corrupted store copy: v0.4.5 starts with an intact pack", run.version === "0.4.5" && sha256(run.env) === shaA, JSON.stringify(run));
}

const failed = results.filter((r) => !r.ok);
fs.writeFileSync(path.join(work, "companion-e2e.json"), JSON.stringify({ cyw, platform: `${process.platform}-${process.arch}`, packSha: { A: shaA, B: shaB }, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed — log: ${LOG}`);
process.exit(failed.length ? 1 : 0);
