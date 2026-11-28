// End-to-end: the real CYW window (CDP :9333) + the real local CYW API (`services/feedback`, `npm run dev`,
// ENVIRONMENT=development, CE index signed with a throwaway CE root) + the real `cyw` CLI on the same data folder.
// Covers: account registration with consents, login, routed feedback with preview/consent/recipient, private
// security report, official ↔ CE mode switch (community terms gate, live CLI ↔ GUI sync), signed CE index,
// developer center, permission isolation, privacy center, and a real official download that keeps its source
// across a mode switch.
//
// usage: node cyw-online-e2e.mjs <shots-dir> <cyw.exe> <data-dir>   → JSON report; exit 1 on any failure.
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const [shotsArg, cywExe, dataDir] = process.argv.slice(2);
const shots = path.resolve(shotsArg);
mkdirSync(shots, { recursive: true });
const API = "http://127.0.0.1:8787";
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const report = { checks: [], errors: [] };
// Reports are committed: one-time codes, tokens and session values must never appear in them.
const scrub = (v) => JSON.parse(J(v ?? null).replace(/(token|code|session|access_token|refresh_token|step_up_token|mfa_token)(["=:\\]+)[A-Za-z0-9_\-.]{12,}/gi, "$1$2<redacted>"));
const ok = (name, pass, detail) => { detail = detail === undefined ? undefined : scrub(detail);
  report.checks.push({ name, pass: !!pass, ...(detail !== undefined ? { detail } : {}) }); if (!pass) console.error("FAIL", name, JSON.stringify(detail ?? "").slice(0, 400)); };
const J = JSON.stringify;

// ---- CDP ----
const targets = (await (await fetch("http://127.0.0.1:9333/json")).json()).filter((t) => t.type === "page");
let c;
for (const t of targets) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map(); const listeners = [];
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) pend.get(d.id)?.(d); else listeners.forEach((f) => f(d)); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text); return r.result?.result?.value; };
  if ((await ev("window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label")) === "main") { c = { send, ev, listeners }; break; }
}
if (!c) { console.error("main window not found"); process.exit(1); }
await c.send("Runtime.enable");
c.listeners.push((d) => {
  if (d.method === "Runtime.exceptionThrown") report.errors.push(d.params.exceptionDetails?.exception?.description ?? "exception");
  if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") report.errors.push(d.params.args.map((a) => a.value ?? a.description).join(" "));
});
const invoke = (cmd, args = {}) => c.ev(`window.__TAURI_INTERNALS__.invoke(${J(cmd)}, ${J(args)}).then(v => ({ ok: v }), e => ({ err: String(e) }))`);
const text = () => c.ev("document.body.innerText");
const clickNow = (sel, label) => c.ev(`(() => { const b = [...document.querySelectorAll(${J(sel)})].find(b => b.innerText.includes(${J(label)}) && !b.disabled); if (!b) return false; b.click(); return true; })()`);
const click = async (sel, label) => { for (let i = 0; i < 40; i++) { if (await clickNow(sel, label)) return true; await sleep(150); } return false; };
const until = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(200); } return false; };
const setField = (selector, value, index = 0) => c.ev(`(() => { const el = document.querySelectorAll(${J(selector)})[${index}]; if (!el) return false;
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${J(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return true; })()`);
const shot = async (name) => { await sleep(500); const r = await c.send("Page.captureScreenshot", { format: "png" }); writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.result.data, "base64")); };
const nav = (label) => click(".nav-item", label);
const closeModal = () => c.ev(`document.querySelector('.modal-head .icon-btn')?.click()`);
const api = async (method, p, body, headers = {}) => { const r = await fetch(API + p, { method, headers: { "content-type": "application/json", ...headers }, body: body ? J(body) : undefined }); let j = null; try { j = await r.json(); } catch {} return { status: r.status, body: j }; };
const cli = (...args) => { const r = spawnSync(cywExe, ["--json", ...args], { env: { ...process.env, PIKARA_CYW_DATA_DIR: dataDir, NO_COLOR: "1", CYW_LANG: "en" }, encoding: "utf8" }); try { return JSON.parse(r.stdout); } catch { return { raw: r.stdout, err: r.stderr, code: r.status }; } };
const bridge = (method, p, body = null, query = null, stepUp = false) => invoke("feedback_api", { method, path: p, query, body, stepUp });

// ---- 0. fresh state ----
await invoke("account_logout");
const st0 = await invoke("account_status");
ok("online service configured (local)", st0.ok?.configured && st0.ok.base === API, st0);
ok("refresh token storage is the OS credential store", st0.ok?.storage === "keychain", st0.ok?.storage);
ok("starts in official mode", (await invoke("get_settings")).ok?.mode === "official");

// ---- 1. register with consents (unticked boxes, real draft documents), human check, email verification ----
const docs = (await invoke("legal_docs", { language: "zh-TW" })).ok ?? [];
ok("legal documents are bundled drafts", docs.length >= 7 && docs.every((d) => d.status === "draft"), docs.map((d) => d.doc));
const consentOf = (id) => { const d = docs.find((x) => x.doc === id); return { doc: d.doc, version: d.version, sha256: d.sha256, language: d.language, scope: d.scope }; };
const email = `e2e-${Date.now()}@example.test`;
const pw = "e2e correct horse battery";
const h = await api("POST", "/v1/human/start", { purpose: "register" });
await api("POST", `/v1/human/${h.body.human_id}/dev-pass`, {});
const noConsent = await invoke("account_register", { email, password: pw, nickname: "E2E 使用者", humanId: h.body.human_id, consents: [consentOf("terms")] });
ok("registration refused without accepting the privacy policy", !!noConsent.err && /privacy|必須/.test(noConsent.err), noConsent);
const tampered = await invoke("account_register", { email, password: pw, nickname: "E2E 使用者", humanId: h.body.human_id, consents: [consentOf("terms"), { ...consentOf("privacy"), sha256: "0".repeat(64) }] });
ok("registration refused for a document the user did not see (hash mismatch)", !!tampered.err, tampered);
const reg = await invoke("account_register", { email, password: pw, nickname: "E2E 使用者", humanId: h.body.human_id, consents: [consentOf("terms"), consentOf("privacy")] });
ok("registration accepted (no account enumeration: generic answer)", reg.ok?.status === "check_email", reg);
const loginUnverified = await invoke("account_login", { email, password: pw, humanId: null });
ok("login refused before email verification", !!loginUnverified.err && /verif|驗證/i.test(loginUnverified.err), loginUnverified);
const mail = await api("GET", `/v1/dev/mailbox?to=${encodeURIComponent(email)}`);
const bodyText = mail.body?.items?.[0]?.body ?? "";
const token = (bodyText.match(/token=([A-Za-z0-9_\-]{16,})/) ?? bodyText.match(/([A-Za-z0-9_\-]{24,})/))?.[1];
ok("verification mail delivered (dev mailbox)", !!token, { mailLength: bodyText.length }); // never put the code itself in the report
const ver = await api("POST", "/v1/account/verify-email", { token });
ok("email verified", ver.body?.verified === true, ver);
const wrong = await invoke("account_login", { email, password: "wrong password 123", humanId: null });
ok("wrong password refused", !!wrong.err, wrong);
const login = await invoke("account_login", { email, password: pw, humanId: null });
ok("login works", login.ok?.kind === "signedIn", login);
const localConsents = (await invoke("legal_consents")).ok ?? [];
ok("consent recorded locally with version + hash + time", localConsents.some((r) => r.doc === "privacy" && r.sha256.length === 64 && r.accepted_at > 0 && r.method === "gui-checkbox"), localConsents);
const me = (await invoke("account_refresh_me")).ok;
ok("account has an immutable ULID user id", /^[0-9A-HJKMNP-TV-Z]{26}$/.test(me?.user_id ?? ""), me);
const pub = await api("GET", `/v1/users/${me?.user_id}`);
ok("public profile never contains email", pub.status === 200 && !J(pub.body).includes("@example.test"), pub.body);
await nav("帳號");
await until(async () => (await text()).includes("E2E 使用者"));
await shot("online-account");

// ---- 2. official feedback: recipient shown, preview, consent, upload ----
await nav("反饋中心");
await click("button", "新增反饋");
await until(async () => !!(await c.ev("!!document.querySelector('.fb-form')")));
ok("recipient is shown before writing", await until(async () => (await text()).includes("收件") || !!(await c.ev("!!document.querySelector('.fb-recipient')"))), (await text()).slice(0, 300));
await setField(".fb-form input.fb-input", "E2E: CYW crashes when password=hunter2-e2e is in the log");
await setField(".fb-form textarea", "Steps: run with token ghp_E2Eabcdefghijklmnopqrstuvwxyz012345 from 203.0.113.77, mail e2e.person@example.com");
await click("button", "預覽將上傳的內容");
ok("preview shown with recipient", await until(async () => (await text()).includes("確認將上傳的內容")), (await text()).slice(0, 400));
const pv = await text();
ok("preview hides secrets", !["hunter2-e2e", "ghp_E2E", "203.0.113.77", "e2e.person@example.com"].some((s) => pv.includes(s)));
ok("consent text names the recipient", /交給「[^」]+」/.test(pv), pv.match(/我已檢查.{0,80}/)?.[0]);
ok("confirm disabled before ticking consent", await c.ev(`[...document.querySelectorAll('button')].find(b => b.innerText.includes('確認並上傳'))?.disabled`) === true);
await shot("online-preview");
await c.ev(`document.querySelector('.fb-agree input').click()`);
await click("button", "確認並上傳");
ok("feedback submitted", await until(async () => (await text()).includes("留言（"), 12000));
await closeModal();
const mine = (await bridge("GET", "/v1/feedback", null, { mine: "1", status: "" })).ok;
const fbItem = mine?.items?.[0];
ok("stored on the official board, redacted", fbItem && (fbItem.board ?? "official") === "official" && !J(fbItem).includes("hunter2-e2e"), fbItem);

// ---- 3. private security report ----
const secPrev = await invoke("feedback_prepare", { draft: { product: "runX", category: "bug", title: "Security: path traversal in runX", body: "Details only for maintainers, reproduction attached", includeEnvironment: false, includeDiagnostics: false, attachments: [], visibility: "security" } });
ok("security report preview", secPrev.ok?.payload?.visibility === "security", secPrev);
const secSub = await invoke("feedback_submit", { previewId: secPrev.ok?.id, confirmedSha256: secPrev.ok?.sha256 });
ok("security report submitted", !!secSub.ok?.feedback?.id, secSub);
const anonList = await api("GET", "/v1/feedback?status=");
ok("security report invisible to the public", !J(anonList.body).includes("path traversal"), anonList.body?.items?.map((i) => i.title));

// ---- 4. permission isolation through the bridge (server-enforced) ----
const deny1 = await bridge("PATCH", `/v1/feedback/${fbItem?.id}`, { status: "closed" });
ok("plain user can't change status", !!deny1.err && /403|forbidden|權限/i.test(deny1.err), deny1);
const deny2 = await bridge("GET", "/v1/admin/abuse");
ok("plain user can't read admin abuse data", !!deny2.err, deny2);
const deny3 = await bridge("POST", "/v1/review/submissions/x", { decision: "approve" }, null, true);
ok("plain user can't review CE submissions", !!deny3.err, deny3);
const deny4 = await bridge("POST", "/v1/feedback", { title: "x" });
ok("bridge can't create feedback without the preview flow", !!deny4.err, deny4);

// ---- 5. official download that keeps its source across a mode switch ----
const inst = await invoke("install_app", { productId: "runX", tag: null });
ok("official runX download queued", inst.ok?.jobId != null, inst);
const jobId = inst.ok?.jobId;
await until(async () => ((await invoke("list_jobs")).ok ?? []).some((j) => j.id === jobId && ["downloading", "verifying", "installing", "completed"].includes(j.state)), 30000);

// ---- 6. switch to CE: community terms gate (unticked), live sync with the CLI ----
await click(".mode-switch button", "社群 CE");
ok("community terms shown on first CE switch", await until(async () => (await text()).includes("社群") && !!(await c.ev("!!document.querySelector('.modal input[type=checkbox]')"))), (await text()).slice(0, 300));
ok("community terms checkbox starts unticked", (await c.ev(`[...document.querySelectorAll('.modal input[type=checkbox]')].every(x => !x.checked)`)) === true);
await shot("online-community-terms");
await c.ev(`document.querySelectorAll('.modal input[type=checkbox]').forEach(x => x.click())`);
await click(".modal button", "同意");
ok("mode is CE after accepting", await until(async () => (await invoke("get_settings")).ok?.mode === "ce"));
const jobDuring = ((await invoke("list_jobs")).ok ?? []).find((j) => j.id === jobId);
ok("download job kept its official source after the switch", jobDuring?.source === "official", jobDuring?.state);
ok("CLI sees the GUI's mode", cli("mode", "status").mode === "ce");
const ceRefresh = await invoke("ce_refresh");
ok("CE index verified with the CE root (signed, sequence ≥ 1)", ceRefresh.ok?.loaded && ceRefresh.ok.sequence >= 1, ceRefresh);
await nav("首頁");
ok("CE home is labelled as community software", await until(async () => (await text()).includes("非 Pikara 官方軟體")));
await shot("online-ce-home");
cli("mode", "official");
ok("GUI follows `cyw mode official` live (no restart)", await until(async () => (await c.ev(`document.querySelector('.mode-switch [aria-checked=true]')?.innerText`)) === "官方", 6000));
ok("official job finished and verified against its own source", await until(async () => { const j = ((await invoke("list_jobs")).ok ?? []).find((x) => x.id === jobId); return j?.state === "completed" && j.verification?.sha256; }, 180000), ((await invoke("list_jobs")).ok ?? []).find((x) => x.id === jobId)?.error);
const prods = (await invoke("get_products", { force: false })).ok ?? [];
const runx = prods.find((p) => p.id === "runX");
ok("installed runX recorded as official", runx?.installed?.source === "official" && runx.origin === "official", runx?.installed?.source);
const cliList = cli("list", "installed");
ok("CLI lists runX with source official", (cliList.installed ?? cliList.packages ?? cliList.rows ?? Object.values(cliList).find(Array.isArray) ?? []).some?.((r) => r.package === "runX" && r.source === "official"), cliList);
await c.ev("void 0");
await invoke("set_mode", { mode: "ce" });

// ---- 7. developer center: consents, namespace, key review, draft, submission refused by verification ----
const devDocs = ["developer", "publishing"].map(consentOf);
const accDev = await invoke("legal_accept", { inputs: devDocs, required: ["developer", "publishing"], scope: "ce" });
ok("developer + publishing agreements accepted explicitly", (accDev.ok ?? []).length === 2, accDev);
const ns = `e2e${Date.now().toString(36)}`;
const reserved = await bridge("POST", "/v1/developer/apply", { namespace: "pikara-tools", display_name: "Fake", accept: devDocs });
ok("reserved namespace refused", !!reserved.err, reserved);
const apply = await bridge("POST", "/v1/developer/apply", { namespace: ns, display_name: "E2E Dev", accept: devDocs });
ok("developer profile created", !!apply.ok, apply);
const keyNoStep = await bridge("PUT", "/v1/developer/key", { public_key: readFileSync(path.resolve(".tmp/fbkeys/author.pub"), "utf8").trim() });
ok("key change needs step-up", !!keyNoStep.err && /step|驗證/i.test(keyNoStep.err), keyNoStep);
const reauth = await invoke("account_reauth", { password: pw, code: null, recoveryCode: null });
ok("step-up with password", !reauth.err, reauth);
const keySet = await bridge("PUT", "/v1/developer/key", { public_key: readFileSync(path.resolve(".tmp/fbkeys/author.pub"), "utf8").trim() }, null, true);
ok("author key submitted for review", !!keySet.ok, keySet);
const sw = await bridge("POST", "/v1/developer/software", { name: "HelloE2E", kind: "app", repo: "example-e2e/hello", license: "MIT", tagline: "e2e", description: "e2e test software", feedback: { mode: "cyw" }, security: { private_reports: true } }, null, true);
ok("CE software draft created with namespaced id", (sw.ok?.software?.id ?? sw.ok?.id ?? "").startsWith(`ce:${ns}/`), sw);
const officialName = await bridge("POST", "/v1/developer/software", { name: "runX", kind: "app", repo: "example-e2e/runx", license: "MIT", tagline: "x", description: "x", feedback: { mode: "cyw" } }, null, true);
ok("CE software can't take an official product name", !!officialName.err, officialName);
const swId = sw.ok?.software?.id ?? sw.ok?.id;
const sub = await bridge("POST", `/v1/developer/software/${encodeURIComponent(swId)}/submissions`, { kind: "listing", version: "1.0.0", tag: "v1.0.0", assets: [{ platform: "windows-x86_64", name: "Hello.exe", sha256: "a".repeat(64), kind: "portable", signature: "Hello.exe.minisig" }] }, null, true);
ok("submission refused before ownership/key/release verification passes (reasons shown)", !!sub.err || sub.ok?.submission?.status === "rejected", sub);
const selfReview = await bridge("GET", "/v1/review/queue", null, null, true);
ok("a developer without ce_reviewer can't open the review queue", !!selfReview.err, selfReview);
await nav("開發者中心");
await until(async () => (await text()).includes(ns));
await shot("online-developer");
await invoke("set_mode", { mode: "official" });

// ---- 8. privacy center ----
await nav("法律與隱私");
ok("privacy center lists documents and consent records", await until(async () => (await text()).includes("草稿")));
const inv = (await invoke("legal_inventory")).ok ?? "";
ok("data inventory compiled in", inv.length > 500, inv.length);
const exp = await invoke("account_export");
ok("data export written to Downloads", !!exp.ok && existsSync(exp.ok) && readFileSync(exp.ok, "utf8").includes(email), exp);
ok("telemetry (anonymous download counts) is off by default", (await invoke("get_settings")).ok?.ceDownloadStats === false);
const upd = await invoke("legal_check_updates", { scope: "official" });
ok("unsigned official terms update refused (needs the Pikara key)", !!upd.err, upd);
await shot("online-privacy");

// ---- 9. sign out: the credential store entry is removed ----
await invoke("account_logout");
ok("signed out", (await invoke("account_status")).ok?.signedIn === false);

report.errors = report.errors.filter((e) => !/favicon/i.test(e));
ok("no console errors", report.errors.length === 0, report.errors);
const failed = report.checks.filter((x) => !x.pass).length;
console.log(JSON.stringify({ passed: report.checks.length - failed, failed, ...report }, null, 1));
process.exit(failed ? 1 : 0);
