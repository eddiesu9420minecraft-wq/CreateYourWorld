// The signed CE index (ACCOUNT_CE.md §5). `sequence` only grows (rollback protection on the client).
// Signed with CE_ROOT_SIGNING_KEY (minisign, prehashed "ED"); an empty key yields `signature: null`.
import type { Env } from "./env";
import { badgesOf } from "./auth";
import { loadSigningKey, sign } from "./minisign";
import { now } from "./ratelimit";

interface Row {
  [k: string]: unknown;
}

export async function buildIndexObject(env: Env, sequence: number, generatedAt: number) {
  const sw = await env.DB.prepare("SELECT * FROM ce_software WHERE status = 'listed' ORDER BY id").all<Row>();
  const software = [];
  const authorDevIds = new Set<string>();
  for (const s of sw.results) {
    const versions = await env.DB.prepare(
      "SELECT version, tag, published_at, assets_json FROM ce_versions WHERE software_id = ? ORDER BY published_at DESC, version DESC",
    )
      .bind(s.id)
      .all<{ version: string; tag: string; published_at: number; assets_json: string }>();
    if (!versions.results.length) continue;
    const maintainers = await env.DB.prepare(
      "SELECT user_id FROM ce_members WHERE software_id = ? AND role IN ('owner', 'maintainer') ORDER BY created_at, user_id",
    )
      .bind(s.id)
      .all<{ user_id: string }>();
    const fb = JSON.parse(String(s.feedback_json)) as { mode: string; url?: string | null };
    authorDevIds.add(String(s.developer_id));
    software.push({
      id: s.id,
      name: s.name,
      kind: s.kind,
      namespace: s.namespace,
      repo: s.repo,
      license: s.license,
      homepage: s.homepage ?? null,
      tagline: s.tagline,
      description: s.description,
      maintainers: maintainers.results.map((m) => m.user_id),
      feedback: { mode: fb.mode, url: fb.url ?? null },
      versions: versions.results.map((v) => ({
        version: v.version,
        tag: v.tag,
        published_at: v.published_at,
        assets: (JSON.parse(v.assets_json) as Row[]).map((a) => ({
          platform: a.platform,
          name: a.name,
          sha256: a.sha256,
          size: a.size,
          kind: a.kind,
          launch: a.launch ?? null,
          signature: a.signature,
        })),
      })),
    });
  }
  const authors: Record<string, unknown> = {};
  for (const devId of authorDevIds) {
    const d = await env.DB.prepare(
      `SELECT d.namespace, d.user_id, u.nickname, u.login, k.key_id, k.public_key
         FROM developers d JOIN users u ON u.id = d.user_id
         JOIN developer_keys k ON k.developer_id = d.id AND k.status = 'approved'
        WHERE d.id = ? ORDER BY k.reviewed_at DESC LIMIT 1`,
    )
      .bind(devId)
      .first<{ namespace: string; user_id: string; nickname: string | null; login: string; key_id: string; public_key: string }>();
    if (!d) continue;
    const badges = await badgesOf(env, d.user_id);
    authors[d.namespace] = {
      user_id: d.user_id,
      nickname: d.nickname ?? d.login,
      key_id: d.key_id,
      public_key: d.public_key,
      verified: badges.includes("verified_developer"),
    };
  }
  // software whose author has no approved key cannot be verified by clients: leave it out
  const installable = software.filter((s) => authors[String(s.namespace)]);
  return { version: 1, sequence, generated_at: generatedAt, authors, software: installable };
}

/** Regenerates the index with sequence + 1 and stores it. */
export async function regenerateIndex(env: Env): Promise<{ sequence: number }> {
  const cur = await env.DB.prepare("SELECT sequence FROM ce_index_state WHERE id = 1").first<{ sequence: number }>();
  const sequence = (cur?.sequence ?? 0) + 1;
  const t = Math.max(now(), 1);
  const index = JSON.stringify(await buildIndexObject(env, sequence, t));
  const key = loadSigningKey(env.CE_ROOT_SIGNING_KEY);
  const signature = key
    ? await sign(new TextEncoder().encode(index), key, `timestamp:${t}\tfile:ce-index.json\tsequence:${sequence}`, "cyw ce index")
    : null;
  await env.DB.prepare(
    `INSERT INTO ce_index_state (id, sequence, generated_at, index_json, signature) VALUES (1, ?1, ?2, ?3, ?4)
     ON CONFLICT(id) DO UPDATE SET sequence = excluded.sequence, generated_at = excluded.generated_at,
       index_json = excluded.index_json, signature = excluded.signature
     WHERE excluded.sequence > ce_index_state.sequence`,
  )
    .bind(sequence, t, index, signature)
    .run();
  return { sequence };
}

export async function currentIndex(env: Env): Promise<{ index: string; signature: string | null }> {
  let row = await env.DB.prepare("SELECT index_json, signature FROM ce_index_state WHERE id = 1").first<{ index_json: string; signature: string | null }>();
  if (!row) {
    await regenerateIndex(env);
    row = await env.DB.prepare("SELECT index_json, signature FROM ce_index_state WHERE id = 1").first<{ index_json: string; signature: string | null }>();
  }
  return { index: row!.index_json, signature: row!.signature };
}
