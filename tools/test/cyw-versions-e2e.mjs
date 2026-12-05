// GUI end-to-end for software / version management, driven over CDP against an ISOLATED CYW
// (PIKARA_CYW_DATA_DIR + the debug-only local release folder prepared by
// `cargo test --test multiversion prepare_gui_fixture -- --ignored`).
//
// usage: CDP_PORT=9341 node tools/test/cyw-versions-e2e.mjs <shots dir> <cyw data dir>
// Writes <shots>/report.json and PNG screenshots. Exit code 1 when a check fails.
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";

const [shotsArg, dataDir] = process.argv.slice(2);
const shots = path.resolve(shotsArg);
mkdirSync(shots, { recursive: true });
const PORT = process.env.CDP_PORT || 9341;
const P = "CywTestApp";
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const J = JSON.stringify;
const report = { checks: [], errors: [] };
const ok = (name, pass, detail) => { report.checks.push({ name, pass: !!pass, ...(detail !== undefined ? { detail } : {}) }); console.log(pass ? "ok  " : "FAIL", name, pass ? "" : J(detail ?? "").slice(0, 300)); };

const targets = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter((t) => t.type === "page");
let c;
for (const t of targets) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map(); const listeners = [];
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) pend.get(d.id)?.(d); else listeners.forEach((f) => f(d)); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(J({ id: i, method, params })); });
  const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text); return r.result?.result?.value; };
  if ((await ev("window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label")) === "main") { c = { send, ev, listeners }; break; }
}
if (!c) { console.error("main window not found"); process.exit(1); }
await c.send("Runtime.enable");
c.listeners.push((d) => {
  if (d.method === "Runtime.exceptionThrown") report.errors.push(d.params.exceptionDetails?.exception?.description ?? "exception");
  if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") report.errors.push(d.params.args.map((a) => a.value ?? a.description).join(" "));
});
await c.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });

const invoke = (cmd, args = {}) => c.ev(`window.__TAURI_INTERNALS__.invoke(${J(cmd)}, ${J(args)}).then(v => ({ ok: v }), e => ({ err: String(e) }))`);
const text = (sel = "body") => c.ev(`document.querySelector(${J(sel)})?.innerText ?? ""`);
const until = async (fn, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(200); } return false; };
// click the first enabled button inside `scope` whose text contains `label` (or whose title does)
const clickIn = (scope, label) => c.ev(`(() => { const root = document.querySelector(${J(scope)}); if (!root) return false;
  const b = [...root.querySelectorAll("button")].find(b => !b.disabled && (b.innerText.trim().includes(${J(label)}) || (b.title||"").includes(${J(label)}))); if (!b) return false; b.click(); return true; })()`);
const click = async (scope, label) => { for (let i = 0; i < 50; i++) { if (await clickIn(scope, label)) return true; await sleep(150); } return false; };
const shot = async (name) => { await sleep(600); const r = await c.send("Page.captureScreenshot", { format: "png" }); writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.result.data, "base64")); };
const nav = (label) => click("nav", label);
const row = (tag) => `.version-row[data-tag="${tag}"]`;
const versions = async () => (await invoke("get_versions", { productId: P, force: false })).ok;

// ------------------------------------------------------------------ home: products, not versions
await until(async () => (await text()).includes("CYW Test App"));
await nav("首頁");
await sleep(400);
const home = await text("main");
ok("home has no release list", !home.includes("最新發布"), home.slice(0, 400));
await shot("01-home");
await nav("所有應用程式");
await until(async () => (await c.ev(`!!document.querySelector('.product-card[data-product="${P}"]')`)));
const card = await text(`.product-card[data-product="${P}"]`);
ok("card: name, short description, install state", card.includes("CYW Test App") && card.includes("multi-version fixture") && card.includes("已安裝"), card);
ok("card: Open / Manage versions / Details", ["開啟", "管理版本", "詳細資料"].every((l) => card.includes(l)), card);
ok("card: no version numbers on the card", !/v\d+\.\d+\.\d+/.test(card), card);
const studio = await text(`.product-card[data-product="PikaraScienceStudio"]`);
ok("uninstalled product card offers Install", studio.includes("安裝") && studio.includes("管理版本"), studio);
await shot("02-all-apps");

// ------------------------------------------------------------------ versions page
await click(`.product-card[data-product="${P}"]`, "管理版本");
await until(async () => (await c.ev(`document.querySelectorAll('.version-row').length`)) >= 6);
const vp = await text(".versions-page");
ok("versions page lists every channel", ["Stable", "Beta", "Nightly"].every((l) => vp.includes(l)), vp.slice(0, 600));
ok("default is v2.0.0", (await text(row("v2.0.0"))).includes("預設"));
ok("shows verification per version", (await text(row("v1.0.0"))).includes("已驗證簽章"));
ok("shows size and date", /\d+(\.\d)? (KB|MB)/.test(await text(row("v1.0.0"))) && (await text(row("v1.0.0"))).includes("2026"));
ok("older data class flagged up front", (await text(row("v1.1.0"))).includes("拒絕啟動"), await text(row("v1.1.0")));
ok("beta uses its own data", (await text(row("v2.1.0-beta.1"))).includes("「beta」獨立資料"), await text(row("v2.1.0-beta.1")));
await shot("03-versions");
await click(row("v1.0.0"), "更新說明與驗證");
await sleep(300);
const ex = await text(row("v1.0.0"));
ok("changelog + SHA-256 + signature details", ex.includes("First stable") && ex.includes("SHA-256") && ex.includes("發布簽章"), ex);
await shot("04-changelog-verify");
await click(row("v1.0.0"), "收合");

// launch an incompatible older version: refused, then opened with isolated data after confirming
await click(row("v1.1.0"), "開啟");
const asked = await until(async () => (await text()).includes("以獨立資料開啟"), 8000);
ok("incompatible launch asks to isolate", asked);
await shot("05-isolate-ask");
await click(".modal-foot", "以獨立資料開啟");
await sleep(1200);
const pv1 = await versions();
ok("isolated profile created for class semver:1", pv1.profiles.some((p) => p.profile === "stable@semver-1"), pv1.profiles);

// set default (pinned), then follow updates
await click(row("v1.1.0"), "設為預設");
ok("set default", await until(async () => (await versions()).default === "v1.1.0"));
ok("pinned", (await versions()).defaultPinned === true);
await click(row("v1.1.0"), "跟隨更新");
ok("follow updates", await until(async () => (await versions()).defaultPinned === false));

// rollback from the header
await invoke("set_default_version", { productId: P, tag: "v2.0.0", pin: false });
await sleep(400);
await click(".versions-head", "回復上一版");
ok("rollback within stable", await until(async () => (await versions()).default === "v1.1.0"));

// install another version alongside (download + verify + install), default unchanged
await click(row("v2.2.0-nightly.20261129"), "安裝");
ok("nightly installed alongside", await until(async () => (await versions())?.versions.find((v) => v.tag === "v2.2.0-nightly.20261129")?.installed, 30000));
ok("default unchanged by install", (await versions()).default === "v1.1.0");
await sleep(500);
ok("nightly row shows installed + verified", (await text(row("v2.2.0-nightly.20261129"))).includes("已驗證簽章"));

// uninstall a single version
await click(row("v1.0.0"), "解除安裝此版本");
await until(async () => (await text(".modal")).includes("只刪除這個版本"));
await shot("06-uninstall-confirm");
await click(".modal-foot", "解除安裝此版本");
ok("v1.0.0 removed, others kept", await until(async () => { const v = await versions(); return !v.versions.find((x) => x.tag === "v1.0.0")?.installed && v.versions.filter((x) => x.installed).length === 4; }));
ok("install folder gone", !existsSync(path.join(dataDir, "apps", P, "v1.0.0")));

// filters + data policy
await click(".category-tabs", "已安裝");
await sleep(300);
ok("installed filter", (await c.ev(`document.querySelectorAll('.version-row').length`)) === 4);
await c.ev(`(() => { const s = document.querySelector('.versions-data select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'isolate'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
ok("policy saved", await until(() => { try { return JSON.parse(readFileSync(path.join(dataDir, "settings.json"), "utf8")).dataPolicies?.[P]?.onMismatch === "isolate"; } catch { return false; } }));
await shot("07-versions-after");

// back, installed page, details modal
await click(".versions-page", "返回");
await nav("已安裝應用程式");
await sleep(500);
const inst = await text("main");
ok("installed page: default + version count", inst.includes("預設 v1.1.0") && inst.includes("4 個版本"), inst.slice(0, 500));
await shot("08-installed");
await nav("所有應用程式");
await click(`.product-card[data-product="${P}"]`, "詳細資料");
await until(async () => (await text(".modal")).includes("管理版本"));
ok("details modal links to versions", (await text(".modal")).includes("已安裝 4 個版本"));
await shot("09-details");
await c.ev(`document.querySelector('.modal-head .icon-btn')?.click()`);

ok("no console errors", report.errors.length === 0, report.errors);
writeFileSync(path.join(shots, "report.json"), J(report, null, 1));
const failed = report.checks.filter((x) => !x.pass).length;
console.log(`${report.checks.length - failed}/${report.checks.length} passed`);
process.exit(failed ? 1 : 0);
