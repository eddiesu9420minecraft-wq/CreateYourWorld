// Builds a LOCAL self-update feed for upgrade tests on throwaway machines. Never used for a release.
//
//   node tools/test/upgrade/make-feed.mjs keygen <dir>
//       → <dir>/test.key, <dir>/test.key.pub (throwaway minisign key, password "upgrade-test")
//   node tools/test/upgrade/make-feed.mjs feed <key> <package> <version> <platform-key> <out-dir> [notes-file]
//       → <out-dir>/update.json + update.json.sig (signed with <key>), pubkey.txt, assets/<package name>
//
// The manifest is exactly what `pikara-secure/examples/release_manifest` writes (same product id, the same
// https://github.com/…/releases/download/v<ver>/<name> URL, package signature, SHA-256, size); only the key differs.
// Builds with the `test-feed` feature read it from $PIKARA_CYW_TEST_FEED; release builds cannot.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PASS = "upgrade-test";
const tauri = (args) => {
  const r = spawnSync(process.execPath, [path.join(repo, "node_modules", "@tauri-apps", "cli", "tauri.js"), ...args], { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: PASS } });
  if (r.status !== 0) throw new Error(`tauri ${args.join(" ")} failed`);
};
const [cmd, ...a] = process.argv.slice(2);

if (cmd === "keygen") {
  mkdirSync(a[0], { recursive: true });
  tauri(["signer", "generate", "--ci", "-p", PASS, "-f", "-w", path.join(a[0], "test.key")]);
} else if (cmd === "feed") {
  const [key, pkg, version, platform, out, notesFile] = a;
  const name = path.basename(pkg);
  mkdirSync(path.join(out, "assets"), { recursive: true });
  copyFileSync(pkg, path.join(out, "assets", name));
  const asset = path.join(out, "assets", name);
  tauri(["signer", "sign", "-f", key, "-p", PASS, asset]);
  const sha256 = createHash("sha256").update(readFileSync(asset)).digest("hex");
  const v = version.replace(/^v/, "");
  const manifest = {
    product: "create-your-world",
    version: v,
    notes: notesFile ? readFileSync(notesFile, "utf8") : `upgrade test ${v}`,
    pub_date: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    platforms: {
      [platform]: {
        url: `https://github.com/eddiesu9420minecraft-wq/CreateYourWorld/releases/download/v${v}/${name}`,
        signature: readFileSync(`${asset}.sig`, "utf8").trim(),
        sha256,
        size: statSync(asset).size,
      },
    },
  };
  writeFileSync(path.join(out, "update.json"), JSON.stringify(manifest, null, 2));
  tauri(["signer", "sign", "-f", key, "-p", PASS, path.join(out, "update.json")]);
  writeFileSync(path.join(out, "pubkey.txt"), readFileSync(`${key}.pub`, "utf8").trim());
  console.log(`feed ${out}: ${v} ${platform} ${name} sha256=${sha256}`);
} else {
  console.error("usage: make-feed.mjs keygen <dir> | feed <key> <package> <version> <platform-key> <out-dir> [notes]");
  process.exit(2);
}
