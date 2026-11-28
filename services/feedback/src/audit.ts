// Hash-chained audit log: hash = SHA-256(prev_hash || canonical_json(entry)).
import { sha256Hex } from "./crypto";
import type { Env } from "./env";
import { now } from "./ratelimit";

export const GENESIS = "0".repeat(64);

/** JSON with object keys sorted recursively (no whitespace). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

export interface AuditEntry {
  at: number;
  actor_id: string | null;
  action: string;
  target: string | null;
  details: Record<string, unknown>;
}

export async function entryHash(prev: string, e: AuditEntry): Promise<string> {
  return sha256Hex(prev + canonicalJson(e));
}

/** Appends an entry; retries if another writer extended the chain concurrently. */
export async function audit(
  env: Env,
  actorId: string | null,
  action: string,
  target: string | null,
  details: Record<string, unknown> = {},
): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await env.DB.prepare("SELECT hash FROM audit_log ORDER BY seq DESC LIMIT 1").first<{ hash: string }>();
    const prev = last?.hash ?? GENESIS;
    const entry: AuditEntry = { at: now(), actor_id: actorId, action, target, details };
    const hash = await entryHash(prev, entry);
    const r = await env.DB.prepare(
      `INSERT INTO audit_log (at, actor_id, action, target, details, prev_hash, hash)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
        WHERE COALESCE((SELECT hash FROM audit_log ORDER BY seq DESC LIMIT 1), ?8) = ?6`,
    )
      .bind(entry.at, actorId, action, target, canonicalJson(details), prev, hash, GENESIS)
      .run();
    if (r.meta.changes) return;
  }
  throw new Error("audit log contention");
}

export interface AuditRow {
  seq: number;
  at: number;
  actor_id: string | null;
  action: string;
  target: string | null;
  details: string;
  prev_hash: string;
  hash: string;
}

/** Verifies the whole chain; returns the first broken seq or null. */
export async function verifyChain(rows: AuditRow[]): Promise<number | null> {
  let prev = GENESIS;
  for (const r of rows) {
    const e: AuditEntry = { at: r.at, actor_id: r.actor_id, action: r.action, target: r.target, details: JSON.parse(r.details) };
    if (r.prev_hash !== prev || (await entryHash(prev, e)) !== r.hash) return r.seq;
    prev = r.hash;
  }
  return null;
}
