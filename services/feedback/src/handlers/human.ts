// Human verification (Cloudflare Turnstile) — ACCOUNT_CE.md §2. The app keeps its CSP closed: it opens a
// backend-hosted page in the system browser; the page posts the widget token here; the server calls siteverify
// and stores only `passed = 1` (never the token). 10-minute expiry, single use.
import { isDevelopment } from "../env";
import { ApiError, html, json, readBodyLimited, readJson } from "../http";
import { outboundFetch } from "../outbound";
import { hit, now } from "../ratelimit";
import type { Ctx } from "../router";
import { ulid } from "../ulid";

const TTL = 600;
const PURPOSES = ["register", "login", "forgot"] as const;

export async function humanStart(c: Ctx) {
  await hit(c.env.DB, "human.start", `ip:${c.ipKey}`);
  const body = await readJson(c.request);
  const purpose = body.purpose;
  if (typeof purpose !== "string" || !(PURPOSES as readonly string[]).includes(purpose)) {
    throw new ApiError(400, "invalid_body", "purpose must be register, login or forgot");
  }
  const id = ulid();
  const t = now();
  await c.env.DB.prepare("INSERT INTO human_checks (id, purpose, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(id, purpose, t, t + TTL).run();
  const base = (c.env.PUBLIC_BASE_URL || c.url.origin).replace(/\/+$/, "");
  return json({ human_id: id, url: `${base}/v1/human/${id}/page`, expires_in: TTL });
}

async function getCheck(c: Ctx) {
  const row = await c.env.DB.prepare("SELECT * FROM human_checks WHERE id = ?")
    .bind(c.params.id)
    .first<{ id: string; purpose: string; expires_at: number; passed: number; used_at: number | null }>();
  if (!row || row.expires_at <= now()) throw new ApiError(404, "not_found", "Unknown or expired check");
  return row;
}

export async function humanStatus(c: Ctx) {
  const row = await getCheck(c);
  return json({ passed: !!row.passed && row.used_at === null });
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export async function humanPage(c: Ctx) {
  const row = await getCheck(c);
  const nonce = crypto.randomUUID().replace(/-/g, "");
  // Cloudflare's public always-pass test site key is only a development fallback
  const configured = c.env.TURNSTILE_SITE_KEY || (isDevelopment(c.env) ? "1x00000000000000000000AA" : "");
  if (!configured) throw new ApiError(503, "not_configured", "Turnstile is not configured");
  const siteKey = escapeHtml(configured);
  const id = escapeHtml(row.id);
  const page = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Create Your World — 真人驗證</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#222}#msg{margin-top:1rem}</style>
<script nonce="${nonce}" src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
</head><body>
<h1>真人驗證</h1>
<p>完成下方驗證後，回到 Create Your World 繼續。</p>
<div class="cf-turnstile" data-sitekey="${siteKey}" data-callback="cywDone"></div>
<p id="msg"></p>
<script nonce="${nonce}">
function cywDone(token){
  fetch("/v1/human/${id}/complete",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:token})})
    .then(function(r){return r.json()}).then(function(j){
      document.getElementById("msg").textContent = j.passed ? "驗證完成，可以關閉此頁並回到 App。" : "驗證失敗，請重新整理再試一次。";
    }).catch(function(){document.getElementById("msg").textContent="連線失敗，請再試一次。";});
}
</script>
</body></html>`;
  return html(page, nonce);
}

export async function humanComplete(c: Ctx) {
  const row = await getCheck(c);
  if (row.used_at !== null) throw new ApiError(409, "already_used", "This check was already used");
  const raw = await readBodyLimited(c.request, 8 * 1024);
  let token: unknown;
  const type = c.request.headers.get("Content-Type") ?? "";
  const text = new TextDecoder().decode(raw);
  if (type.includes("application/x-www-form-urlencoded")) token = new URLSearchParams(text).get("cf-turnstile-response");
  else {
    try {
      token = (JSON.parse(text) as { token?: unknown }).token;
    } catch {
      throw new ApiError(400, "invalid_body", "Body is not valid JSON");
    }
  }
  if (typeof token !== "string" || token.length < 1 || token.length > 2048) throw new ApiError(400, "invalid_body", "token is required");
  if (!c.env.TURNSTILE_SECRET_KEY) throw new ApiError(503, "not_configured", "Turnstile is not configured");
  const form = new URLSearchParams({ secret: c.env.TURNSTILE_SECRET_KEY, response: token, idempotency_key: row.id });
  let ok = false;
  try {
    const res = await outboundFetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const j = (await res.json()) as { success?: boolean };
    ok = res.ok && j.success === true;
  } catch {
    throw new ApiError(502, "turnstile_unavailable", "Could not reach Turnstile");
  }
  if (!ok) return json({ passed: false }, 400);
  await c.env.DB.prepare("UPDATE human_checks SET passed = 1 WHERE id = ? AND used_at IS NULL").bind(row.id).run();
  return json({ passed: true });
}

/** ENVIRONMENT=development only: mark a check passed without Turnstile. */
export async function humanDevPass(c: Ctx) {
  if (!isDevelopment(c.env)) throw new ApiError(404, "not_found", "Not found");
  const row = await getCheck(c);
  await c.env.DB.prepare("UPDATE human_checks SET passed = 1 WHERE id = ?").bind(row.id).run();
  return json({ passed: true });
}
