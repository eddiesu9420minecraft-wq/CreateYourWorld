// CYW backend Worker: Feedback Center + accounts + CE developer center.
// Contracts: docs/feedback/API.md and docs/api/ACCOUNT_CE.md.
import { resolvePrincipal, type Principal } from "./auth";
import type { Env } from "./env";
import * as account from "./handlers/account";
import * as admin from "./handlers/admin";
import * as dev from "./handlers/auth";
import * as ce from "./handlers/ce";
import * as developer from "./handlers/developer";
import * as fb from "./handlers/feedback";
import * as ghh from "./handlers/github";
import * as human from "./handlers/human";
import { postRelease } from "./handlers/releases";
import * as tasks from "./handlers/tasks";
import { ApiError, errorResponse, json } from "./http";
import { ipHash, ipSecret } from "./iphash";
import { hit, type Bucket } from "./ratelimit";
import { Router, type Ctx } from "./router";
import { cleanup } from "./scheduled";

export type { Env } from "./env";

export const router = new Router()
  // ---- accounts -------------------------------------------------------------------------------------
  .add({ method: "POST", path: "/v1/account/register", handler: account.register, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/verify-email", handler: account.verifyEmail, bucket: "none" })
  .add({ method: "GET", path: "/v1/account/verify-email", handler: account.verifyEmail, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/resend-verification", handler: account.resendVerification, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/login", handler: account.login, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/login/2fa", handler: account.login2fa, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/refresh", handler: account.refresh, bucket: "auth.poll", perIp: true })
  .add({ method: "POST", path: "/v1/account/logout", handler: account.logout })
  .add({ method: "GET", path: "/v1/account/devices", handler: account.listDevices })
  .add({ method: "DELETE", path: "/v1/account/devices/:id", handler: account.deleteDevice })
  .add({ method: "POST", path: "/v1/account/password/forgot", handler: account.forgotPassword, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/password/reset", handler: account.resetPassword, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/password/change", handler: account.changePassword })
  .add({ method: "POST", path: "/v1/account/2fa/setup", handler: account.twofaSetup })
  .add({ method: "POST", path: "/v1/account/2fa/enable", handler: account.twofaEnable })
  .add({ method: "POST", path: "/v1/account/2fa/disable", handler: account.twofaDisable })
  .add({ method: "POST", path: "/v1/account/reauth", handler: account.reauth })
  .add({ method: "GET", path: "/v1/account/me", handler: account.me })
  .add({ method: "PATCH", path: "/v1/account/profile", handler: account.patchProfile })
  .add({ method: "GET", path: "/v1/users/:user_id", handler: account.getPublicProfile })
  .add({ method: "GET", path: "/v1/account/export", handler: account.exportData })
  .add({ method: "POST", path: "/v1/account/delete", handler: account.deleteAccount })
  .add({ method: "POST", path: "/v1/account/device-login/start", handler: account.deviceLoginStart, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/device-login/approve", handler: account.deviceLoginApprove })
  .add({ method: "POST", path: "/v1/account/device-login/token", handler: account.deviceLoginToken, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/github/start", handler: account.githubStart, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/github/poll", handler: account.githubLinkPoll, bucket: "none" })
  .add({ method: "POST", path: "/v1/auth/github/start", handler: account.githubStart, bucket: "none" })
  .add({ method: "POST", path: "/v1/auth/github/poll", handler: account.githubLoginPoll, bucket: "none" })
  .add({ method: "POST", path: "/v1/account/consents", handler: account.postConsent })
  .add({ method: "GET", path: "/v1/account/consents", handler: account.listConsents })
  .add({ method: "DELETE", path: "/v1/account/consents/:doc", handler: account.withdrawConsent })
  .add({ method: "DELETE", path: "/v1/account/github", handler: account.githubUnlink })
  // phase-1 aliases
  .add({ method: "POST", path: "/v1/auth/device", handler: account.githubStart, bucket: "none" })
  .add({ method: "POST", path: "/v1/auth/token", handler: account.githubLoginPoll, bucket: "none" })
  .add({ method: "POST", path: "/v1/auth/logout", handler: account.logout })
  .add({ method: "GET", path: "/v1/me", handler: account.legacyMe })
  // development only (404 in production)
  .add({ method: "POST", path: "/v1/auth/dev", handler: dev.devLogin, bucket: "none" })
  .add({ method: "GET", path: "/v1/dev/mailbox", handler: dev.devMailbox, bucket: "none" })
  .add({ method: "POST", path: "/v1/human/:id/dev-pass", handler: human.humanDevPass, bucket: "none" })
  // ---- human verification ------------------------------------------------------------------------------
  .add({ method: "POST", path: "/v1/human/start", handler: human.humanStart, bucket: "none" })
  .add({ method: "GET", path: "/v1/human/:id", handler: human.humanStatus })
  .add({ method: "GET", path: "/v1/human/:id/page", handler: human.humanPage })
  .add({ method: "POST", path: "/v1/human/:id/complete", handler: human.humanComplete, bucket: "write", perIp: true })
  // ---- legal --------------------------------------------------------------------------------------------
  .add({ method: "GET", path: "/v1/legal/manifest", handler: ce.legalManifest })
  .add({ method: "GET", path: "/v1/legal/docs/:doc/:lang/:version", handler: ce.legalDoc })
  // ---- feedback --------------------------------------------------------------------------------------------
  .add({ method: "POST", path: "/v1/feedback", handler: fb.createFeedback, bucket: ["feedback.create.hour", "feedback.create.day"] })
  .add({ method: "GET", path: "/v1/feedback", handler: fb.listFeedback })
  .add({ method: "GET", path: "/v1/feedback/:id", handler: fb.getOne })
  .add({ method: "PATCH", path: "/v1/feedback/:id", handler: fb.patchFeedback })
  .add({ method: "POST", path: "/v1/feedback/:id/close", handler: fb.closeFeedback })
  .add({ method: "POST", path: "/v1/feedback/:id/vote", handler: fb.vote, bucket: "vote" })
  .add({ method: "DELETE", path: "/v1/feedback/:id/vote", handler: fb.unvote, bucket: "vote" })
  .add({ method: "GET", path: "/v1/feedback/:id/comments", handler: fb.listComments })
  .add({ method: "POST", path: "/v1/feedback/:id/comments", handler: fb.createComment, bucket: "comment" })
  .add({ method: "DELETE", path: "/v1/comments/:id", handler: fb.hideComment })
  .add({ method: "POST", path: "/v1/feedback/:id/attachments", handler: fb.uploadAttachment, bucket: "attachment" })
  .add({ method: "GET", path: "/v1/attachments/:id", handler: fb.downloadAttachment })
  .add({ method: "POST", path: "/v1/feedback/:id/subscription", handler: fb.subscribe })
  .add({ method: "DELETE", path: "/v1/feedback/:id/subscription", handler: fb.unsubscribe })
  .add({ method: "GET", path: "/v1/notifications", handler: fb.listNotifications })
  .add({ method: "POST", path: "/v1/notifications/read", handler: fb.markNotificationsRead })
  .add({ method: "GET", path: "/v1/boards/:board/config", handler: ce.boardConfigHandler })
  .add({ method: "GET", path: "/v1/boards/:board/recipient", handler: ce.boardRecipient })
  // GitHub
  .add({ method: "POST", path: "/v1/feedback/:id/github", handler: ghh.linkGitHub })
  .add({ method: "POST", path: "/v1/github/webhook", handler: ghh.webhook, bucket: "none" })
  // releases
  .add({ method: "POST", path: "/v1/releases", handler: postRelease })
  // tasks
  .add({ method: "POST", path: "/v1/feedback/:id/tasks", handler: tasks.createTask })
  .add({ method: "GET", path: "/v1/tasks", handler: tasks.listTasks })
  .add({ method: "GET", path: "/v1/tasks/:id", handler: tasks.getTaskHandler })
  .add({ method: "PATCH", path: "/v1/tasks/:id", handler: tasks.patchTask })
  .add({ method: "POST", path: "/v1/tasks/:id/analysis", handler: tasks.postAnalysis })
  .add({ method: "POST", path: "/v1/tasks/:id/pull-requests", handler: tasks.postPullRequest })
  // ---- CE developer center -------------------------------------------------------------------------------
  .add({ method: "POST", path: "/v1/developer/apply", handler: developer.apply })
  .add({ method: "PUT", path: "/v1/developer/key", handler: developer.putKey })
  .add({ method: "POST", path: "/v1/developer/software", handler: developer.createSoftware })
  .add({ method: "GET", path: "/v1/developer/software", handler: developer.listMySoftware })
  .add({ method: "GET", path: "/v1/developer/software/:id/submissions", handler: developer.listSubmissions })
  .add({ method: "GET", path: "/v1/developer/software/:id", handler: developer.getMySoftware })
  .add({ method: "POST", path: "/v1/developer/software/:id/verify/github", handler: developer.verifyOwnershipGitHub })
  .add({ method: "POST", path: "/v1/developer/software/:id/verify/file", handler: developer.verifyOwnershipFile })
  .add({ method: "PUT", path: "/v1/developer/software/:id/members/:user_id", handler: developer.putMember })
  .add({ method: "DELETE", path: "/v1/developer/software/:id/members/:user_id", handler: developer.deleteMember })
  .add({ method: "POST", path: "/v1/developer/software/:id/submissions", handler: developer.submit })
  .add({ method: "GET", path: "/v1/review/queue", handler: ce.reviewQueue })
  .add({ method: "POST", path: "/v1/review/submissions/:id", handler: ce.reviewSubmission })
  .add({ method: "POST", path: "/v1/review/keys/:developer_id", handler: ce.reviewKey })
  .add({ method: "GET", path: "/v1/ce/index", handler: ce.ceIndex })
  .add({ method: "GET", path: "/v1/ce/software/:id", handler: ce.softwareDetail })
  .add({ method: "POST", path: "/v1/ce/stats/download", handler: ce.statsDownload, bucket: "none" })
  // ---- admin ------------------------------------------------------------------------------------------------
  .add({ method: "POST", path: "/v1/admin/tokens", handler: admin.createToken })
  .add({ method: "GET", path: "/v1/admin/tokens", handler: admin.listTokens })
  .add({ method: "DELETE", path: "/v1/admin/tokens/:id", handler: admin.revokeToken })
  .add({ method: "PUT", path: "/v1/admin/roles/:login", handler: admin.putRoleLegacy })
  .add({ method: "PUT", path: "/v1/admin/users/:user_id/roles", handler: admin.putRoles })
  .add({ method: "PUT", path: "/v1/admin/users/:user_id/badges", handler: admin.putBadges })
  .add({ method: "POST", path: "/v1/admin/bans/:login", handler: admin.ban })
  .add({ method: "DELETE", path: "/v1/admin/bans/:login", handler: admin.unban })
  .add({ method: "GET", path: "/v1/admin/abuse", handler: admin.abuse })
  .add({ method: "PUT", path: "/v1/admin/limits/:bucket", handler: admin.putLimit })
  .add({ method: "DELETE", path: "/v1/admin/limits/:bucket/:key", handler: admin.unblock })
  .add({ method: "GET", path: "/v1/admin/audit", handler: admin.auditLog })
  .add({ method: "GET", path: "/v1/health", handler: async () => json({ ok: true }), bucket: "none" });

function principalKey(p: Principal, ipKey: string): string {
  if (p.kind === "user") return `user:${p.user.id}`;
  if (p.kind === "service") return `svc:${p.id}`;
  return `ip:${ipKey}`;
}

export async function handle(request: Request, env: Env): Promise<Response> {
  try {
    const url = new URL(request.url);
    const { route, params } = router.match(request.method, url.pathname);
    // the raw IP is only used to derive ip_h and is never stored or logged
    const ipKey = await ipHash(ipSecret(env), request.headers.get("CF-Connecting-IP") ?? "unknown");
    const bucket: Bucket | Bucket[] | "none" = route.bucket ?? (route.method === "GET" ? "read" : "write");
    if (bucket !== "none" && (bucket === "read" || route.perIp)) await hit(env.DB, bucket, `ip:${ipKey}`);
    const principal = route.path === "/v1/github/webhook" ? ({ kind: "anon" } as const) : await resolvePrincipal(env, request);
    if (bucket !== "none" && bucket !== "read" && !route.perIp) {
      await hit(env.DB, bucket, principalKey(principal, ipKey));
    }
    const ctx: Ctx = { env, request, url, params, principal, ipKey };
    return await route.handler(ctx);
  } catch (e) {
    if (e instanceof ApiError) return errorResponse(e);
    // never log request data: only the error class/message of our own code
    console.error("unhandled error", e instanceof Error ? e.message.slice(0, 120) : "error");
    return errorResponse(new ApiError(500, "internal", "Internal error"));
  }
}

export async function scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
  ctx.waitUntil(cleanup(env).then(() => undefined));
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env);
  },
  scheduled,
} satisfies ExportedHandler<Env>;
