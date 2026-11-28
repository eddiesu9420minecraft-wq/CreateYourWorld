#!/usr/bin/env node
// Fallback secret scanner for machines without gitleaks.
//
//   node tools/hooks/scan-history.mjs            scan every blob reachable from any ref (full history)
//   node tools/hooks/scan-history.mjs --staged   scan only the files staged for the next commit
//
// It mirrors the main gitleaks rule families (see .gitleaks.toml) but is NOT a replacement for
// gitleaks: CI always runs the real gitleaks. Findings are printed with a redacted prefix only
// (first 4 characters + length); a secret is never printed in full.
// Exit code: 0 = clean, 1 = findings, 2 = error.

import { execFileSync } from "node:child_process";

const RULES = [
  { id: "private-key-pem", re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
  { id: "minisign-secret-key", re: /untrusted comment: minisign (?:encrypted )?secret key/gi },
  { id: "minisign-secret-key-body", re: /\bRWRTY0Iy[A-Za-z0-9+/=]{100,}/g },
  { id: "openssh-private-key", re: /-----BEGIN OPENSSH PRIVATE KEY-----/g },
  { id: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { id: "github-fine-grained-pat", re: /\bgithub_pat_[A-Za-z0-9_]{60,255}\b/g },
  { id: "aws-access-key-id", re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { id: "slack-token", re: /\bxox[abpors]-[A-Za-z0-9-]{10,}\b/g },
  { id: "anthropic-api-key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { id: "openai-api-key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g },
  { id: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: "stripe-key", re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g },
  { id: "resend-api-key", re: /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}\b/g },
  { id: "npm-token", re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { id: "url-credentials", re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"`]{1,64}:[^\s:/@'"`]{3,128}@[A-Za-z0-9.-]+/g },
  {
    id: "generic-secret-assignment",
    // key = "value" with a long, high-entropy value (placeholders and code references are filtered below)
    re: /\b(?:api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|client[_-]?secret|password|passwd|token|auth[_-]?token|webhook[_-]?secret|ip[_-]?hash[_-]?secret)\b\s*[:=]\s*["'`]([A-Za-z0-9+/_=.-]{20,})["'`]/gi,
    group: 1,
    entropy: 3.5,
  },
];

// Paths whose contents are deliberate fake secrets (keep in sync with .gitleaks.toml).
const ALLOW_PATHS = [
  /^crates\/pikara-secure\/tests\/fixtures\//,
  /^crates\/cyw-core\/src\/feedback\/(?:redact|tests|store|client)\.rs$/,
  /^services\/feedback\/test\//,
  /^tools\/test\/feedback-e2e\.mjs$/,
  /^tools\/hooks\/scan-history\.mjs$/,
  /^\.gitleaks\.toml$/,
];

const SENSITIVE_NAMES = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.dev\.vars|[^/]*\.(?:pem|key|p12|pfx|sqlite3?|db|har|dump|bak)|id_(?:rsa|ed25519|ecdsa)|[^/]*secret[^/]*)$/i;
const NAME_OK = /(?:\.example|\.sample|\.template)$|^crates\/pikara-secure\/tests\/fixtures\//;

function git(args, opts = {}) {
  return execFileSync("git", args, { maxBuffer: 1 << 30, ...opts });
}

function entropy(s) {
  const m = new Map();
  for (const c of s) m.set(c, (m.get(c) || 0) + 1);
  let h = 0;
  for (const n of m.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

const redact = (s) => `${s.slice(0, 4)}… (${s.length} chars)`;

function scanText(text, path, where, out) {
  const allowed = ALLOW_PATHS.some((r) => r.test(path));
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text))) {
      const value = rule.group ? m[rule.group] : m[0];
      if (rule.entropy && entropy(value) < rule.entropy) continue;
      if (/^(?:x+|\*+|0+|example|placeholder|changeme|redacted)/i.test(value)) continue;
      const line = text.slice(0, m.index).split("\n").length;
      out.push({ rule: rule.id, path, line, where, preview: redact(value), allowed });
    }
  }
}

function main() {
  const staged = process.argv.includes("--staged");
  const findings = [];
  const names = [];
  if (staged) {
    const files = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]).toString().split("\0").filter(Boolean);
    for (const f of files) {
      if (SENSITIVE_NAMES.test(f) && !NAME_OK.test(f)) names.push({ path: f, where: "staged" });
      const blob = git(["show", `:${f}`]);
      if (blob.includes(0)) continue; // binary
      scanText(blob.toString("utf8"), f, "staged", findings);
    }
  } else {
    const objs = git(["rev-list", "--objects", "--all"]).toString().trim().split("\n");
    const seen = new Set();
    for (const l of objs) {
      const sp = l.indexOf(" ");
      if (sp < 0) continue;
      const sha = l.slice(0, sp);
      const path = l.slice(sp + 1);
      if (seen.has(sha)) continue;
      seen.add(sha);
      if (git(["cat-file", "-t", sha]).toString().trim() !== "blob") continue;
      const commit = git(["log", "--all", "--format=%h", `--find-object=${sha}`]).toString().trim().split("\n").pop() || "?";
      if (SENSITIVE_NAMES.test(path) && !NAME_OK.test(path)) names.push({ path, where: commit });
      const blob = git(["cat-file", "-p", sha]);
      // binaries are scanned as latin1 so PEM/minisign markers inside archives are still found
      scanText(blob.includes(0) ? blob.toString("latin1") : blob.toString("utf8"), path, `blob ${sha.slice(0, 8)} first in ${commit}`, findings);
    }
    // commit messages
    const log = git(["log", "--all", "--format=%h%x00%B%x01"]).toString();
    for (const entry of log.split("\x01")) {
      const [h, msg] = entry.trim().split("\0");
      if (h && msg) scanText(msg, "(commit message)", h, findings);
    }
  }
  const real = findings.filter((f) => !f.allowed);
  const allowed = findings.filter((f) => f.allowed);
  for (const f of real) console.log(`FINDING ${f.rule}  ${f.path}:${f.line}  [${f.where}]  ${f.preview}`);
  for (const n of names) console.log(`SENSITIVE-FILENAME ${n.path}  [${n.where}]`);
  console.log(`allow-listed (fixtures/tests): ${allowed.length}`);
  for (const f of allowed) console.log(`  allowed ${f.rule}  ${f.path}:${f.line}  ${f.preview}`);
  console.log(`findings: ${real.length}, sensitive filenames: ${names.length}`);
  process.exit(real.length || names.length ? 1 : 0);
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(2);
}
