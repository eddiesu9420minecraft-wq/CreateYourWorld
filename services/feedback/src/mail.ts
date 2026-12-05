// Mail: Resend HTTPS API in production (secret RESEND_API_KEY), dev mailbox (D1 table) with ENVIRONMENT=development.
// Mail bodies contain one-time tokens: they are never logged.
import type { Env } from "./env";
import { isDevelopment } from "./env";
import { outboundFetch } from "./outbound";
import { now } from "./ratelimit";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export async function sendMail(env: Env, mail: Mail): Promise<void> {
  if (isDevelopment(env)) {
    await env.DB.prepare("INSERT INTO dev_mailbox (id, to_addr, subject, body, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), mail.to, mail.subject, mail.text, now())
      .run();
    return;
  }
  await sendViaResend(env, mail);
}

export async function sendViaResend(env: Env, mail: Mail): Promise<void> {
  if (!env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not configured");
  const res = await outboundFetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM || "CYW <no-reply@example.test>", to: [mail.to], subject: mail.subject, text: mail.text }),
  });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`Resend answered ${res.status}`);
}

const base = (env: Env, origin: string) => (env.PUBLIC_BASE_URL || origin).replace(/\/+$/, "");

export const mails = {
  verify: (env: Env, origin: string, to: string, token: string): Mail => ({
    to,
    subject: "CYW：請驗證你的電子郵件",
    text:
      `請在 Create Your World 中輸入以下驗證碼以完成註冊（24 小時內有效）：\n\n${token}\n\n` +
      `或開啟：${base(env, origin)}/v1/account/verify-email?token=${token}\n\n如果不是你本人操作，請忽略此郵件。`,
  }),
  alreadyRegistered: (to: string): Mail => ({
    to,
    subject: "CYW：有人嘗試用你的電子郵件註冊",
    text: "有人嘗試用這個電子郵件地址註冊 Create Your World 帳號，但此地址已有帳號。\n如果是你本人，請直接登入或使用「忘記密碼」。如果不是你，可以忽略此郵件。",
  }),
  reset: (to: string, token: string): Mail => ({
    to,
    subject: "CYW：重設密碼",
    text: `請在 Create Your World 中輸入以下代碼重設密碼（1 小時內有效）：\n\n${token}\n\n重設後所有裝置都會被登出。如果不是你本人操作，請忽略此郵件。`,
  }),
};
