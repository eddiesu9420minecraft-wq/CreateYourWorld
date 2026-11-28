// GET /v1/tasks: (updated_at, id) cursor, next_cursor, updated_since alias, ETag / If-None-Match, repo = owner/name.
import { describe, expect, it } from "vitest";
import { BOOTSTRAP_MAINTAINER, call, callJson, createFeedback, env, login, serviceToken } from "../helpers";

describe("task polling", () => {
  it("cursor never misses two updates in the same second; ETag → 304", async () => {
    const maint = await login("maintainer", BOOTSTRAP_MAINTAINER);
    const cyws = await serviceToken(maint, "cyws");
    const reporter = await login("user");
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const fb = await createFeedback(reporter, { title: `Cursor task ${i} ${Date.now()}` });
      const t = await callJson("POST", `/v1/feedback/${fb.id}/tasks`, { token: cyws, body: {} });
      expect(t.body.task.repo).toMatch(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/);
      expect(t.body.task.repo).toBe("eddiesu9420minecraft-wq/PikaraScienceStudio");
      ids.push(t.body.task.id);
    }
    // put all three tasks into the same second, far in the future, so ordering is by id
    const T = Math.floor(Date.now() / 1000) + 100000;
    for (const id of ids) await env.DB.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").bind(T, id).run();
    const sorted = [...ids].sort();

    const first = await callJson("GET", `/v1/tasks?updated_since=${T}&limit=2`, { token: cyws });
    expect(first.body.items.map((t: any) => t.id)).toEqual(sorted.slice(0, 2));
    expect(first.body.items[0].updated_at).toBe(T);
    expect(first.body.next_cursor).toBe(`${T}:${sorted[1]}`);
    const second = await callJson("GET", `/v1/tasks?cursor=${encodeURIComponent(first.body.next_cursor)}`, { token: cyws });
    expect(second.body.items.map((t: any) => t.id)).toEqual([sorted[2]]);
    expect(second.body.next_cursor).toBe(`${T}:${sorted[2]}`);
    const empty = await callJson("GET", `/v1/tasks?cursor=${encodeURIComponent(second.body.next_cursor)}`, { token: cyws });
    expect(empty.body).toEqual({ items: [], next_cursor: second.body.next_cursor });

    // ETag / If-None-Match
    const a = await call("GET", `/v1/tasks?cursor=${encodeURIComponent(first.body.next_cursor)}`, { token: cyws });
    const etag = a.headers.get("ETag")!;
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    const b = await call("GET", `/v1/tasks?cursor=${encodeURIComponent(first.body.next_cursor)}`, { token: cyws, headers: { "If-None-Match": etag } });
    expect(b.status).toBe(304);
    expect(await b.text()).toBe("");
    await env.DB.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").bind(T + 1, sorted[0]).run();
    const c = await call("GET", `/v1/tasks?cursor=${encodeURIComponent(first.body.next_cursor)}`, { token: cyws, headers: { "If-None-Match": etag } });
    expect(c.status).toBe(200);
    expect(((await c.json()) as any).items.map((t: any) => t.id)).toEqual([sorted[2], sorted[0]]);

    expect((await callJson("GET", "/v1/tasks?cursor=bogus", { token: cyws })).status).toBe(400);
  });
});
