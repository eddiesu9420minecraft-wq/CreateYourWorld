// CDP helper for the upgrade test (WebView2 started with --remote-debugging-port=$CDP_PORT, default 9333).
//   node cdp-self.mjs wait <state> <timeout-seconds>   → polls self_update_status until `state` (exit 1 on error/timeout)
//   node cdp-self.mjs invoke <command> [json-args]      → prints the command's result as JSON
// Works with any CYW version (only uses commands that exist since v0.1.0-alpha unless asked otherwise).
const PORT = process.env.CDP_PORT || 9333;
const [cmd, a1, a2] = process.argv.slice(2);
const sleep = (n) => new Promise((r) => setTimeout(r, n));

async function mainWindow(deadline) {
  while (Date.now() < deadline) {
    try {
      const targets = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter((t) => t.type === "page");
      for (const t of targets) {
        const ws = new WebSocket(t.webSocketDebuggerUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
        let id = 0; const pend = new Map();
        ws.onmessage = (m) => { const d = JSON.parse(m.data); pend.get(d.id)?.(d); };
        const ev = async (e) => {
          const i = ++id;
          const r = await new Promise((res) => { pend.set(i, res); ws.send(JSON.stringify({ id: i, method: "Runtime.evaluate", params: { expression: e, awaitPromise: true, returnByValue: true } })); });
          if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? "eval failed");
          return r.result?.result?.value;
        };
        if ((await ev("window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label")) === "main") {
          return (c, args = {}) => ev(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(c)}, ${JSON.stringify(args)}).then(v => ({ ok: v }), e => ({ err: String(e) }))`);
        }
        ws.close();
      }
    } catch {}
    await sleep(1000);
  }
  throw new Error("main window not reachable over CDP");
}

const deadline = Date.now() + (cmd === "wait" ? Number(a2 || 300) : 120) * 1000;
const invoke = await mainWindow(deadline);
if (cmd === "invoke") {
  console.log(JSON.stringify(await invoke(a1, a2 ? JSON.parse(a2) : {}), null, 1));
  process.exit(0);
}
let last;
while (Date.now() < deadline) {
  last = (await invoke("self_update_status")).ok;
  if (last?.state === a1) {
    console.log(JSON.stringify({ reached: a1, status: last, appVersion: (await invoke("app_info")).ok?.version }, null, 1));
    process.exit(0);
  }
  if (last?.state === "error" || last?.state === "unsupported") break;
  await sleep(2000);
}
console.error(JSON.stringify({ expected: a1, status: last }, null, 1));
process.exit(1);
