// Anti-abuse counters (ACCOUNT_CE.md §3): fixed windows in D1 with one atomic
// INSERT … ON CONFLICT … DO UPDATE … RETURNING per hit, so parallel requests can never overshoot a limit.
// Keys are multi-dimensional: "<bucket>:<window>:<dimension>:<value>" where the dimension is user / ip (ip_h,
// never a raw IP) / device / email (hashed) / account / developer / subject.
import { ApiError } from "./http";

export const now = () => Math.floor(Date.now() / 1000);

export const BUCKETS = {
  // phase 1 (docs/feedback/API.md)
  auth: { limit: 20, window: 600 },
  "auth.poll": { limit: 200, window: 600 },
  "feedback.create.hour": { limit: 5, window: 3600 },
  "feedback.create.day": { limit: 20, window: 86400 },
  comment: { limit: 30, window: 3600 },
  vote: { limit: 120, window: 3600 },
  attachment: { limit: 20, window: 3600 },
  write: { limit: 120, window: 3600 },
  read: { limit: 600, window: 600 },
  // accounts (ACCOUNT_CE.md §3)
  "signup.ip": { limit: 3, window: 86400 },
  "login.account": { limit: 20, window: 3600 }, // failures across IPs → Turnstile required (never a lock)
  "mail.send.address.hour": { limit: 3, window: 3600 },
  "mail.send.address.day": { limit: 10, window: 86400 },
  "mail.send.ip": { limit: 20, window: 3600 },
  "verify.attempt": { limit: 10, window: 900 },
  "password.reset": { limit: 3, window: 3600 },
  "human.start": { limit: 30, window: 3600 },
  "device_login": { limit: 30, window: 600 },
  // CE
  "listing.submit": { limit: 10, window: 86400 },
  "stats.download": { limit: 120, window: 3600 },
} as const satisfies Record<string, { limit: number; window: number }>;

export type Bucket = keyof typeof BUCKETS;

/** Error code per bucket when the limit is exceeded. */
const CODES: Partial<Record<Bucket, string>> = { "signup.ip": "signup_limit" };

export async function bucketConfig(db: D1Database, bucket: Bucket): Promise<{ limit: number; window: number }> {
  const o = await db
    .prepare("SELECT limit_value, window_s FROM limit_overrides WHERE bucket = ?")
    .bind(bucket)
    .first<{ limit_value: number; window_s: number }>();
  return o ? { limit: o.limit_value, window: o.window_s } : BUCKETS[bucket];
}

export interface HitResult {
  count: number;
  limit: number;
  retryAfter: number;
  allowed: boolean;
}

/** Counts one hit. Returns the result without throwing. */
export async function tryHit(db: D1Database, bucket: Bucket, key: string): Promise<HitResult> {
  const { limit, window } = await bucketConfig(db, bucket);
  const t = now();
  const start = Math.floor(t / window) * window;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES (?1, ?2, 1, ?3)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start,
         expires_at = excluded.expires_at
       RETURNING count, window_start`,
    )
    .bind(`${bucket}:${window}:${key}`, start, start + window)
    .first<{ count: number; window_start: number }>();
  const c = row?.count ?? 1;
  const allowed = c <= limit;
  if (!allowed) {
    await db
      .prepare(
        "INSERT INTO limiter_blocks (bucket, hour, blocked) VALUES (?, ?, 1) ON CONFLICT(bucket, hour) DO UPDATE SET blocked = blocked + 1",
      )
      .bind(bucket, Math.floor(t / 3600) * 3600)
      .run();
  }
  return { count: c, limit, retryAfter: Math.max(1, (row?.window_start ?? start) + window - t), allowed };
}

/** Reads the current count without incrementing. */
export async function peek(db: D1Database, bucket: Bucket, key: string): Promise<number> {
  const { window } = await bucketConfig(db, bucket);
  const start = Math.floor(now() / window) * window;
  const row = await db
    .prepare("SELECT count FROM rate_limits WHERE key = ? AND window_start = ?")
    .bind(`${bucket}:${window}:${key}`, start)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

export function rateLimited(bucket: Bucket, retryAfter: number): ApiError {
  return new ApiError(429, CODES[bucket] ?? "rate_limited", "Too many requests, try again later", {
    "Retry-After": String(Math.max(1, retryAfter)),
  });
}

/** Counts one hit in every listed bucket for `key`; throws 429 + Retry-After when any is over its limit. */
export async function hit(db: D1Database, buckets: Bucket | Bucket[], key: string): Promise<void> {
  let worst: { bucket: Bucket; retry: number } | null = null;
  for (const b of Array.isArray(buckets) ? buckets : [buckets]) {
    const r = await tryHit(db, b, key);
    if (!r.allowed && (!worst || r.retryAfter > worst.retry)) worst = { bucket: b, retry: r.retryAfter };
  }
  if (worst) throw rateLimited(worst.bucket, worst.retry);
}

/**
 * Attempt buckets (verify.attempt): refuse when the subject already used up its failures, count only failures.
 * Usage: `await attemptGuard(...)` before checking, `await attemptFailed(...)` when the check fails.
 */
export async function attemptGuard(db: D1Database, bucket: Bucket, key: string): Promise<void> {
  const { limit, window } = await bucketConfig(db, bucket);
  if ((await peek(db, bucket, key)) >= limit) {
    const t = now();
    throw rateLimited(bucket, Math.floor(t / window) * window + window - t);
  }
}

export async function attemptFailed(db: D1Database, bucket: Bucket, key: string): Promise<void> {
  await tryHit(db, bucket, key);
}

/** Increments a plain counter (e.g. spam attempts) without enforcing a limit. Expires after 48 h. */
export async function count(db: D1Database, key: string): Promise<void> {
  const t = now();
  await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES (?1, 0, 1, ?2)
       ON CONFLICT(key) DO UPDATE SET count = rate_limits.count + 1, expires_at = excluded.expires_at`,
    )
    .bind(key, t + 48 * 3600)
    .run();
}

// ---- progressive login cooldown per (account, ip_h) ---------------------------------------------------

/** Wait (seconds) after the n-th consecutive failure: 0,0,0,0,30 s,1 m,2 m,5 m,15 m (cap). */
export const LOGIN_DELAYS = [0, 0, 0, 0, 30, 60, 120, 300, 900] as const;
export const loginDelay = (fails: number) => (fails <= 0 ? 0 : LOGIN_DELAYS[Math.min(fails, LOGIN_DELAYS.length) - 1]);

export async function loginCooldown(db: D1Database, accountKey: string, ipH: string): Promise<number> {
  const r = await db
    .prepare("SELECT fails, last_fail_at FROM login_failures WHERE account_key = ? AND ip_h = ? AND expires_at > ?")
    .bind(accountKey, ipH, now())
    .first<{ fails: number; last_fail_at: number }>();
  if (!r) return 0;
  return Math.max(0, r.last_fail_at + loginDelay(r.fails) - now());
}

export async function recordLoginFailure(db: D1Database, accountKey: string, ipH: string): Promise<number> {
  const t = now();
  const r = await db
    .prepare(
      `INSERT INTO login_failures (account_key, ip_h, fails, last_fail_at, expires_at) VALUES (?1, ?2, 1, ?3, ?4)
       ON CONFLICT(account_key, ip_h) DO UPDATE SET fails = login_failures.fails + 1, last_fail_at = excluded.last_fail_at,
         expires_at = excluded.expires_at
       RETURNING fails`,
    )
    .bind(accountKey, ipH, t, t + 24 * 3600)
    .first<{ fails: number }>();
  return r?.fails ?? 1;
}

export async function clearLoginFailures(db: D1Database, accountKey: string, ipH?: string): Promise<void> {
  if (ipH) await db.prepare("DELETE FROM login_failures WHERE account_key = ? AND ip_h = ?").bind(accountKey, ipH).run();
  else await db.prepare("DELETE FROM login_failures WHERE account_key = ?").bind(accountKey).run();
}
