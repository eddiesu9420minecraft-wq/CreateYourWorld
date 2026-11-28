#!/usr/bin/env node
// Opt-in installer for the secret-scanning pre-commit hook.
//
//   node tools/hooks/install.mjs              install (sets core.hooksPath to tools/hooks)
//   node tools/hooks/install.mjs --uninstall  restore the default hooks path
//   node tools/hooks/install.mjs --status     show what is configured
//
// It only changes this clone's local git config (core.hooksPath). Nothing is installed globally.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";

const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const root = git("rev-parse", "--show-toplevel");
const hook = join(root, "tools", "hooks", "pre-commit");
const current = (() => {
  try {
    return git("config", "--local", "--get", "core.hooksPath");
  } catch {
    return "";
  }
})();

const arg = process.argv[2] ?? "";
if (arg === "--status") {
  console.log(`core.hooksPath = ${current || "(default .git/hooks)"}`);
  console.log(`pre-commit hook present: ${existsSync(hook)}`);
} else if (arg === "--uninstall") {
  if (current === "tools/hooks") git("config", "--local", "--unset", "core.hooksPath");
  console.log("Secret-scan hook removed (core.hooksPath restored to default).");
} else if (arg === "") {
  if (current && current !== "tools/hooks") {
    console.error(`core.hooksPath is already set to "${current}". Not overwriting; merge the hooks by hand.`);
    process.exit(1);
  }
  if (process.platform !== "win32") chmodSync(hook, 0o755);
  git("config", "--local", "core.hooksPath", "tools/hooks");
  let gl = "not found";
  try {
    gl = execFileSync("gitleaks", ["version"], { encoding: "utf8" }).trim();
  } catch {}
  console.log("Installed: git will run tools/hooks/pre-commit before each commit.");
  console.log(`gitleaks: ${gl}${gl === "not found" ? "  (commits will be blocked until it is installed; see SECURITY.md, section Secret scanning)" : ""}`);
} else {
  console.error("usage: node tools/hooks/install.mjs [--status | --uninstall]");
  process.exit(2);
}
