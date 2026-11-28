#!/usr/bin/env node
// Regenerates legal/manifest.json: one entry per legal document and language, with the SHA-256 of the
// exact file bytes. The CYW client embeds this file at build time and verifies the hashes.
//
//   node tools/legal/manifest.mjs           rewrite legal/manifest.json
//   node tools/legal/manifest.mjs --check   exit 1 if the manifest is missing, malformed or any hash is stale (CI)
//
// Rules:
// * `status` is always written as "draft". Only the Owner may change a document to "effective" (by hand, together
//   with `effective_at`), and this script keeps an Owner-set status only while that file's hash is unchanged:
//   editing an effective document turns it back into a draft.
// * Signing is the Owner's step and is never done by this script, CI or an AI. See legal/README.md.
// * Files are hashed byte for byte. .gitattributes forces LF in the working tree, so Windows and CI agree.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LEGAL = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "legal");
const MANIFEST = join(LEGAL, "manifest.json");
const VERSION = "0.1.0-draft";
const LANGUAGES = ["zh-TW", "zh-CN", "en"];
const DOCS = [
  { doc: "terms", file: "TERMS_OF_SERVICE.md", scope: "official" },
  { doc: "privacy", file: "PRIVACY_POLICY.md", scope: "official" },
  { doc: "community", file: "COMMUNITY_GUIDELINES.md", scope: "ce" },
  { doc: "developer", file: "DEVELOPER_AGREEMENT.md", scope: "ce" },
  { doc: "publishing", file: "PUBLISHING_POLICY.md", scope: "ce" },
  { doc: "notices", file: "THIRD_PARTY_NOTICES.md", scope: "official" },
  { doc: "security", file: "SECURITY.md", scope: "official" },
];

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

function previous() {
  if (!existsSync(MANIFEST)) return new Map();
  try {
    const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
    return new Map((m.docs || []).map((d) => [d.file, d]));
  } catch {
    return new Map();
  }
}

function build() {
  const prev = previous();
  const docs = [];
  for (const { doc, file, scope } of DOCS) {
    for (const language of LANGUAGES) {
      const rel = `${language}/${file}`;
      const abs = join(LEGAL, language, file);
      if (!existsSync(abs)) throw new Error(`missing legal/${rel}`);
      const hash = sha256(abs);
      const p = prev.get(rel);
      // keep the Owner's own version/status only while the bytes are unchanged
      const keep = p && p.sha256 === hash && p.status === "effective";
      const entry = { doc, file: rel, language, version: keep ? p.version : VERSION, sha256: hash, status: keep ? "effective" : "draft", scope };
      if (keep && p.effective_at) entry.effective_at = p.effective_at;
      docs.push(entry);
    }
  }
  return JSON.stringify({ version: 1, docs }, null, 2) + "\n";
}

const next = build();
if (process.argv.includes("--check")) {
  const cur = existsSync(MANIFEST) ? readFileSync(MANIFEST, "utf8") : "";
  if (cur !== next) {
    let detail = "manifest missing or malformed";
    try {
      const a = new Map(JSON.parse(cur).docs.map((d) => [d.file, d.sha256]));
      const stale = JSON.parse(next).docs.filter((d) => a.get(d.file) !== d.sha256).map((d) => d.file);
      detail = stale.length ? `stale hashes: ${stale.join(", ")}` : "manifest fields differ from the generated form";
    } catch {}
    console.error(`legal/manifest.json is out of date (${detail}). Run: node tools/legal/manifest.mjs`);
    process.exit(1);
  }
  console.log(`legal/manifest.json OK (${JSON.parse(next).docs.length} documents)`);
} else {
  writeFileSync(MANIFEST, next);
  console.log(`wrote legal/manifest.json (${JSON.parse(next).docs.length} documents)`);
}
