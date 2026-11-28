#!/usr/bin/env node
// Regenerates the dependency tables inside legal/<lang>/THIRD_PARTY_NOTICES.md.
//
//   node tools/legal/notices.mjs          rewrite the generated block in every language
//   node tools/legal/notices.mjs --check  exit 1 if a generated block is out of date
//
// Sources (read only, nothing is downloaded):
//   * Rust: every tracked Cargo.lock; the license comes from the crate's Cargo.toml in the local
//     cargo registry cache (~/.cargo/registry/src/*/<name>-<version>/Cargo.toml).
//   * npm: package-lock.json and services/feedback/package-lock.json (`license` field per package).
// Anything not determinable this way is written as "UNKNOWN (待人工確認)".
// After running it, run `node tools/legal/manifest.mjs` so the manifest hashes match again.

import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LANGS = ["zh-TW", "zh-CN", "en"];
const BEGIN = "<!-- BEGIN GENERATED DEPENDENCIES (tools/legal/notices.mjs) -->";
const END = "<!-- END GENERATED DEPENDENCIES -->";
const UNKNOWN = "UNKNOWN (待人工確認)";

const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n");
const cargoLocks = tracked.filter((f) => /(^|\/)Cargo\.lock$/.test(f)).sort();
const npmLocks = ["package-lock.json", "services/feedback/package-lock.json"].filter((f) => existsSync(join(ROOT, f)));

// ---------------------------------------------------------------- Rust
const registryRoots = (() => {
  const base = join(process.env.CARGO_HOME || join(homedir(), ".cargo"), "registry", "src");
  return existsSync(base) ? readdirSync(base).map((d) => join(base, d)) : [];
})();

function crateLicense(name, version) {
  for (const r of registryRoots) {
    const toml = join(r, `${name}-${version}`, "Cargo.toml");
    if (!existsSync(toml)) continue;
    const text = readFileSync(toml, "utf8");
    // first `license = "..."` in the [package] table
    const pkg = text.split(/^\[(?!package\])/m)[0];
    const m = pkg.match(/^license\s*=\s*"([^"]+)"/m);
    if (m) return m[1];
    const f = pkg.match(/^license-file\s*=\s*"([^"]+)"/m);
    if (f) return `see ${f[1]} in the crate (待人工確認)`;
  }
  return UNKNOWN;
}

const rust = new Map(); // key name@version -> { name, version, license, usedBy:Set }
for (const lock of cargoLocks) {
  const text = readFileSync(join(ROOT, lock), "utf8");
  for (const block of text.split("[[package]]").slice(1)) {
    const name = block.match(/^name = "([^"]+)"/m)?.[1];
    const version = block.match(/^version = "([^"]+)"/m)?.[1];
    const source = block.match(/^source = "([^"]+)"/m)?.[1];
    if (!name || !version || !source) continue; // local workspace crates have no source
    const key = `${name}@${version}`;
    if (!rust.has(key)) {
      const license = source.startsWith("registry+") ? crateLicense(name, version) : `${UNKNOWN}, source ${source.split("#")[0]}`;
      rust.set(key, { name, version, license, usedBy: new Set() });
    }
    rust.get(key).usedBy.add(dirname(lock) === "." ? "/" : dirname(lock));
  }
}

// ---------------------------------------------------------------- npm
const npm = [];
for (const lock of npmLocks) {
  const j = JSON.parse(readFileSync(join(ROOT, lock), "utf8"));
  for (const [path, p] of Object.entries(j.packages || {})) {
    if (!path) continue; // the root project
    const name = p.name || path.replace(/^.*node_modules\//, "");
    let license = p.license;
    if (license && typeof license === "object") license = license.type;
    npm.push({ lock, name, version: p.version || "?", license: license || UNKNOWN, dev: !!p.dev, optional: !!p.optional });
  }
}

// ---------------------------------------------------------------- render
const esc = (s) => String(s).replace(/\|/g, "\\|");
function table() {
  const out = [];
  const rs = [...rust.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const counts = (arr) => {
    const m = new Map();
    for (const x of arr) m.set(x.license, (m.get(x.license) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  out.push(`Generated from: ${[...cargoLocks, ...npmLocks].map((f) => "`" + f + "`").join(", ")}.`, "");
  out.push(`### Rust crates (${rs.length})`, "");
  out.push("| License | Crates |", "|---|---|");
  for (const [l, n] of counts(rs)) out.push(`| ${esc(l)} | ${n} |`);
  out.push("", "| Crate | Version | License | Lockfile(s) |", "|---|---|---|---|");
  for (const r of rs) out.push(`| ${esc(r.name)} | ${r.version} | ${esc(r.license)} | ${[...r.usedBy].sort().join(", ")} |`);
  for (const lock of npmLocks) {
    const ps = npm.filter((p) => p.lock === lock).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
    out.push("", `### npm packages from \`${lock}\` (${ps.length})`, "");
    out.push("`dev` = build/test tool, not shipped in the app or Worker bundle.", "");
    out.push("| License | Packages |", "|---|---|");
    for (const [l, n] of counts(ps)) out.push(`| ${esc(l)} | ${n} |`);
    out.push("", "| Package | Version | License | Scope |", "|---|---|---|---|");
    for (const p of ps) out.push(`| ${esc(p.name)} | ${p.version} | ${esc(p.license)} | ${p.dev ? "dev" : "runtime"}${p.optional ? ", optional" : ""} |`);
  }
  return out.join("\n");
}

const generated = `${BEGIN}\n\n${table()}\n\n${END}`;
const check = process.argv.includes("--check");
let stale = 0;
for (const lang of LANGS) {
  const file = join(ROOT, "legal", lang, "THIRD_PARTY_NOTICES.md");
  const text = readFileSync(file, "utf8");
  const a = text.indexOf(BEGIN);
  const b = text.indexOf(END);
  if (a < 0 || b < 0) throw new Error(`${file}: generated markers missing`);
  const next = text.slice(0, a) + generated + text.slice(b + END.length);
  if (next === text) continue;
  stale++;
  if (check) console.error(`out of date: legal/${lang}/THIRD_PARTY_NOTICES.md`);
  else writeFileSync(file, next);
}
const unknown = [...rust.values()].filter((r) => r.license.startsWith("UNKNOWN")).length + npm.filter((p) => p.license === UNKNOWN).length;
console.log(`rust crates: ${rust.size}, npm packages: ${npm.length}, unknown licenses: ${unknown}${check ? `, stale files: ${stale}` : `, files updated: ${stale}`}`);
process.exit(check && stale ? 1 : 0);
