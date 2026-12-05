// An official product without a public repository yet (VeyraEngine): feedback works inside CYW; GitHub sync,
// CYWS tasks and release records are refused with a clear 409 instead of guessing a repository.
import { describe, expect, it } from "vitest";
import { BOOTSTRAP_MAINTAINER, callJson, createFeedback, login } from "../helpers";

describe("official product without a repository", () => {
  it("takes feedback but refuses repo-bound actions", async () => {
    const author = await login("user");
    const dev = await login("developer");
    const maintainer = await login("maintainer", BOOTSTRAP_MAINTAINER);
    const fb = await createFeedback(author, { product: "VeyraEngine" });
    expect(fb.product).toBe("VeyraEngine");
    expect((await callJson("GET", `/v1/feedback?product=VeyraEngine&status=`)).body.items.map((i: any) => i.id)).toContain(fb.id);

    const gh = await callJson("POST", `/v1/feedback/${fb.id}/github`, { token: dev.token });
    expect(gh.status).toBe(409);
    expect(gh.body.error.code).toBe("no_repository");
    const task = await callJson("POST", `/v1/feedback/${fb.id}/tasks`, { token: maintainer.token, body: {} });
    expect(task.status).toBe(409);
    expect(task.body.error.code).toBe("no_repository");
    const rel = await callJson("POST", "/v1/releases", {
      token: maintainer.token,
      body: { product: "VeyraEngine", version: "v0.1.0", url: "https://github.com/x/y/releases/tag/v0.1.0", feedback_numbers: [fb.number], human_approved: true },
    });
    expect(rel.status).toBe(409);
    // unknown products are still refused
    const bad = await callJson("POST", "/v1/feedback", { token: author.token, body: { ...(await import("../helpers")).feedbackBody(), product: "NotAProduct" } });
    expect(bad.status).toBe(400);
  });
});
