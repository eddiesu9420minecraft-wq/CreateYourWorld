// Scheduled cleanup (cron trigger in wrangler.toml): expired limiter rows (≤ 48 h), login failures, tokens,
// human checks, download dedupe keys, old webhook deliveries and old dev-mailbox entries.
import type { Env } from "./env";
import { now } from "./ratelimit";

export async function cleanup(env: Env, t = now()): Promise<Record<string, number>> {
  const stmts: [string, string, unknown[]][] = [
    ["rate_limits", "DELETE FROM rate_limits WHERE expires_at > 0 AND expires_at < ?", [t]],
    ["login_failures", "DELETE FROM login_failures WHERE expires_at < ?", [t]],
    ["limiter_blocks", "DELETE FROM limiter_blocks WHERE hour < ?", [t - 7 * 86400]],
    ["sessions", "DELETE FROM sessions WHERE expires_at < ?", [t]],
    ["refresh_tokens", "DELETE FROM refresh_tokens WHERE expires_at < ?", [t]],
    ["step_up_tokens", "DELETE FROM step_up_tokens WHERE expires_at < ?", [t]],
    ["mfa_challenges", "DELETE FROM mfa_challenges WHERE expires_at < ?", [t]],
    ["email_tokens", "DELETE FROM email_tokens WHERE expires_at < ?", [t]],
    ["human_checks", "DELETE FROM human_checks WHERE expires_at < ?", [t]],
    ["cli_device_logins", "DELETE FROM cli_device_logins WHERE expires_at < ?", [t]],
    ["ce_download_dedupe", "DELETE FROM ce_download_dedupe WHERE expires_at < ?", [t]],
    ["webhook_deliveries", "DELETE FROM webhook_deliveries WHERE received_at < ?", [t - 30 * 86400]],
    ["dev_mailbox", "DELETE FROM dev_mailbox WHERE created_at < ?", [t - 7 * 86400]],
  ];
  const res = await env.DB.batch(stmts.map(([, sql, args]) => env.DB.prepare(sql).bind(...args)));
  const out: Record<string, number> = {};
  stmts.forEach(([name], i) => (out[name] = res[i].meta.changes ?? 0));
  return out;
}
