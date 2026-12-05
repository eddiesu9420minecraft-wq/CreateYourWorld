// CYW Account (docs/api/ACCOUNT_CE.md §1). Only online services need an account; installing, updating and
// launching software never do. The server decides every permission; this page only calls real commands.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  account, api, errText, fb, isLocalBase, isMfaRequired,
  type AccountDevice, type AccountStatus, type AccountUser, type DevRole, type LegalLanguage,
} from "../api";
import type { Page } from "../App";
import { useStore } from "../store";
import { Badge, Button, Empty, PageHeader, useConfirm } from "../components/ui";
import { Icon } from "../components/Icon";
import { StaggerItem } from "../motion";
import {
  ConsentBlock, ErrorNote, NOT_DEPLOYED, ServiceBanner, showError, useAccountStatus, useConsents, useHumanCheck, useLegalDocs,
  useStepUp, when,
} from "./online";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLE_LABEL: Record<string, string> = {
  official_staff: "官方開發者", official_maintainer: "官方維護者", ce_reviewer: "CE 審核員", ce_admin: "CE 管理員",
};
const BADGE_LABEL: Record<string, string> = { official: "官方", ce_reviewer: "CE 審核員", verified_developer: "已驗證開發者" };

export function AccountPage({ go }: { go: (p: Page) => void }) {
  const { status } = useAccountStatus();
  return (
    <div className="page">
      <PageHeader
        title="帳號"
        subtitle="CYW 帳號只用於線上服務：反饋、留言、投票與開發者中心。安裝、更新與啟動軟體不需要帳號。"
        actions={status?.signedIn ? <LogoutButton /> : undefined}
      />
      <ServiceBanner status={status} />
      {!status && <div className="muted">載入中…</div>}
      {status && !status.signedIn && <SignedOut status={status} />}
      {status?.signedIn && status.user && <SignedIn status={status} go={go} />}
    </div>
  );
}

function LogoutButton() {
  const { toast } = useStore();
  const [busy, setBusy] = useState(false);
  return (
    <Button kind="ghost" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await account.logout(); toast("info", "已登出此裝置"); } catch (e) { toast("error", errText(e)); } finally { setBusy(false); }
    }}>登出</Button>
  );
}

function Card({ title, icon, children, actions }: { title: string; icon: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="card acct-card">
      <div className="row gap-8 acct-card-head">
        <Icon name={icon} size={16} /><b className="grow">{title}</b>{actions}
      </div>
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ signed out ----

type OutTab = "login" | "register" | "forgot" | "verify";

function SignedOut({ status }: { status: AccountStatus }) {
  const [tab, setTab] = useState<OutTab>("login");
  const off = !status.configured;
  return (
    <>
      <div className="row gap-8 wrap category-tabs">
        {([["login", "登入"], ["register", "註冊"], ["forgot", "忘記密碼"], ["verify", "驗證信箱"]] as [OutTab, string][]).map(([id, label]) => (
          <button key={id} className={`chip category-tab${tab === id ? " active" : ""}`} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>
      <div className="acct-narrow">
        {tab === "login" && <LoginForm off={off} />}
        {tab === "register" && <RegisterForm off={off} />}
        {tab === "forgot" && <ForgotForm off={off} />}
        {tab === "verify" && <VerifyEmailForm off={off} />}
        {isLocalBase(status.base) && <DevSignIn />}
      </div>
    </>
  );
}

function LoginForm({ off }: { off: boolean }) {
  const { toast } = useStore();
  const human = useHumanCheck();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [needHuman, setNeedHuman] = useState(false);
  const [stage, setStage] = useState<"form" | "mfa">("form");
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);

  const submit = async () => {
    setBusy(true); setError(null); setUnverified(false);
    try {
      const hid = needHuman ? await human.run("login") : null;
      const r = await account.login(email.trim(), password, hid);
      if (isMfaRequired(r)) { setStage("mfa"); setPassword(""); }
      else toast("ok", `已登入：${"user" in r ? r.user.nickname : ""}`);
    } catch (e) {
      const t = errText(e);
      if (t.includes("human_required")) { setNeedHuman(true); setError("線上服務要求先完成人機驗證。請再按一次「登入」，並在瀏覽器完成驗證。"); }
      else { if (t.includes("email_unverified")) setUnverified(true); setError(showError(e)); }
    } finally { setBusy(false); }
  };
  const submit2fa = async () => {
    setBusy(true); setError(null);
    try {
      const u = await account.login2fa(useRecovery ? null : code.trim(), useRecovery ? code.trim() : null);
      toast("ok", `已登入：${u.nickname}`);
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  const resend = async () => {
    try {
      await fb.call("POST", "/v1/account/resend-verification", undefined, { email: email.trim() });
      toast("info", "若此信箱已註冊且尚未驗證，會收到新的驗證信。");
    } catch (e) { setError(errText(e)); }
  };

  if (stage === "mfa") {
    return (
      <Card title="兩步驟驗證" icon="lock">
        <div className="fb-form">
          <label>{useRecovery ? "復原碼" : "驗證器 App 顯示的 6 位數代碼"}
            <input className="fb-input mono" autoComplete="one-time-code" value={code} maxLength={useRecovery ? 32 : 8} autoFocus onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && code.trim()) submit2fa(); }} />
          </label>
          <div className="row gap-8">
            <button className="linkish small" onClick={() => { setUseRecovery(!useRecovery); setCode(""); }}>{useRecovery ? "改用驗證碼" : "改用復原碼"}</button>
            <span className="grow" />
            <Button kind="ghost" onClick={() => { setStage("form"); setCode(""); }}>返回</Button>
            <Button kind="primary" disabled={!code.trim() || busy} onClick={submit2fa}>{busy ? "驗證中…" : "完成登入"}</Button>
          </div>
          <ErrorNote error={error} />
        </div>
      </Card>
    );
  }
  return (
    <Card title="以電子郵件登入" icon="user">
      <div className="fb-form">
        <label>電子郵件<input className="fb-input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>密碼<input className="fb-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !off && EMAIL_RE.test(email.trim()) && password) submit(); }} /></label>
        {human.element}
        <div className="row gap-8">
          {needHuman && <Badge tone="warn">需要人機驗證</Badge>}
          <span className="grow" />
          <Button kind="primary" disabled={off || busy || !EMAIL_RE.test(email.trim()) || !password} title={off ? NOT_DEPLOYED : undefined} onClick={submit}>
            {human.waiting ? "等待人機驗證…" : busy ? "登入中…" : "登入"}
          </Button>
        </div>
        <ErrorNote error={error} />
        {unverified && <div className="row gap-8 small"><span className="muted grow">還沒收到驗證信？</span><Button small onClick={resend}>重新寄送驗證信</Button></div>}
      </div>
    </Card>
  );
}

function RegisterForm({ off }: { off: boolean }) {
  const human = useHumanCheck();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [nickname, setNickname] = useState("");
  const [lang, setLang] = useState<LegalLanguage>("zh-TW");
  const ids = ["terms", "privacy"];
  const { docs, missing, error: docsError } = useLegalDocs(ids, lang);
  const consents = useConsents(docs, "official");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const pwOk = password.length >= 10 && password.length <= 256;
  const valid = EMAIL_RE.test(email.trim()) && pwOk && password === password2 && nickname.trim().length >= 1 && nickname.trim().length <= 40
    && missing.length === 0 && consents.all;

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const hid = await human.run("register");
      await account.register(email.trim(), password, nickname.trim(), hid, consents.inputs);
      setPassword(""); setPassword2("");
      setDone(true);
    } catch (e) { setError(showError(e)); } finally { setBusy(false); }
  };

  if (done) {
    return (
      <Card title="請到信箱收取驗證信" icon="check">
        <p className="muted">如果 <span className="mono">{email.trim()}</span> 可以註冊，我們已寄出驗證信。點信中的連結（或把驗證碼貼到「驗證信箱」分頁）完成驗證後，就可以登入。</p>
        <p className="muted small">為了避免有人藉此查詢信箱是否已註冊，無論信箱是否已有帳號，這裡都會顯示相同的訊息。</p>
      </Card>
    );
  }
  return (
    <Card title="註冊 CYW 帳號" icon="user">
      <div className="fb-form">
        <label>電子郵件<input className="fb-input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <div className="fb-form-row">
          <label>密碼 <span className="muted small">至少 10 個字元</span>
            <input className="fb-input" type="password" autoComplete="new-password" value={password} maxLength={256} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label>再次輸入密碼
            <input className="fb-input" type="password" autoComplete="new-password" value={password2} maxLength={256} onChange={(e) => setPassword2(e.target.value)} />
          </label>
        </div>
        {password && !pwOk && <div className="danger small">密碼長度需為 10–256 個字元。</div>}
        {password2 && password !== password2 && <div className="danger small">兩次輸入的密碼不一致。</div>}
        <label>暱稱 <span className="muted small">公開顯示，之後可以修改；不會用來判斷擁有權</span>
          <input className="fb-input" value={nickname} maxLength={40} onChange={(e) => setNickname(e.target.value)} />
        </label>
        <ConsentBlock ids={ids} lang={lang} setLang={setLang} docs={docs} consents={consents} missing={missing} error={docsError} />
        {human.element}
        <div className="row gap-8">
          <span className="muted small grow">按下註冊後會先在瀏覽器開啟人機驗證頁面。</span>
          <Button kind="primary" disabled={off || busy || !valid} title={off ? NOT_DEPLOYED : undefined} onClick={submit}>
            {human.waiting ? "等待人機驗證…" : busy ? "註冊中…" : "註冊"}
          </Button>
        </div>
        <ErrorNote error={error} />
      </div>
    </Card>
  );
}

function ForgotForm({ off }: { off: boolean }) {
  const { toast } = useStore();
  const human = useHumanCheck();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const request = async () => {
    setBusy(true); setError(null);
    try {
      const hid = await human.run("forgot");
      await account.forgotPassword(email.trim(), hid);
      setSent(true);
    } catch (e) { setError(showError(e)); } finally { setBusy(false); }
  };
  const reset = async () => {
    setBusy(true); setError(null);
    try {
      await fb.call("POST", "/v1/account/password/reset", undefined, { token: token.trim(), password });
      setPassword(""); setToken("");
      toast("ok", "密碼已重設，所有裝置都已登出。請用新密碼登入。");
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Card title="忘記密碼" icon="lock">
      <div className="fb-form">
        <label>電子郵件<input className="fb-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        {human.element}
        <div className="row"><span className="grow" />
          <Button disabled={off || busy || !EMAIL_RE.test(email.trim())} title={off ? NOT_DEPLOYED : undefined} onClick={request}>{human.waiting ? "等待人機驗證…" : "寄送重設密碼郵件"}</Button>
        </div>
        {sent && <div className="callout small">如果這個信箱有註冊，會收到重設密碼的郵件（1 小時內有效）。</div>}
        <div className="fb-section-title mt-8">已收到重設碼</div>
        <label>重設碼<input className="fb-input mono" value={token} maxLength={128} onChange={(e) => setToken(e.target.value)} /></label>
        <label>新密碼 <span className="muted small">至少 10 個字元</span><input className="fb-input" type="password" autoComplete="new-password" value={password} maxLength={256} onChange={(e) => setPassword(e.target.value)} /></label>
        <div className="row"><span className="grow" />
          <Button kind="primary" disabled={off || busy || !token.trim() || password.length < 10} title={off ? NOT_DEPLOYED : undefined} onClick={reset}>重設密碼</Button>
        </div>
        <ErrorNote error={error} />
      </div>
    </Card>
  );
}

function VerifyEmailForm({ off }: { off: boolean }) {
  const { toast } = useStore();
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const verify = async () => {
    setError(null);
    try { await fb.call("POST", "/v1/account/verify-email", undefined, { token: token.trim() }); setToken(""); toast("ok", "信箱已驗證，現在可以登入。"); }
    catch (e) { setError(errText(e)); }
  };
  const resend = async () => {
    setError(null);
    try { await fb.call("POST", "/v1/account/resend-verification", undefined, { email: email.trim() }); toast("info", "若此信箱已註冊且尚未驗證，會收到新的驗證信。"); }
    catch (e) { setError(errText(e)); }
  };
  return (
    <Card title="驗證信箱" icon="check">
      <div className="fb-form">
        <label>驗證信中的驗證碼<input className="fb-input mono" value={token} maxLength={128} onChange={(e) => setToken(e.target.value)} /></label>
        <div className="row"><span className="grow" /><Button kind="primary" disabled={off || !token.trim()} title={off ? NOT_DEPLOYED : undefined} onClick={verify}>驗證</Button></div>
        <label>重新寄送驗證信到<input className="fb-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <div className="row"><span className="grow" /><Button disabled={off || !EMAIL_RE.test(email.trim())} title={off ? NOT_DEPLOYED : undefined} onClick={resend}>重新寄送</Button></div>
        <ErrorNote error={error} />
      </div>
    </Card>
  );
}

function DevSignIn() {
  const { toast } = useStore();
  const [login, setLogin] = useState("tester");
  const [role, setRole] = useState<DevRole>("user");
  const [error, setError] = useState<string | null>(null);
  return (
    <details className="mt-16 small card acct-card">
      <summary>本機開發登入（僅限 127.0.0.1 / localhost 的開發用服務）</summary>
      <div className="row gap-8 mt-8 wrap">
        <input className="fb-input fb-inline" value={login} maxLength={40} onChange={(e) => setLogin(e.target.value)} aria-label="測試帳號" />
        <select value={role} onChange={(e) => setRole(e.target.value as DevRole)} aria-label="角色">
          <option value="user">一般使用者（user）</option>
          <option value="developer">官方開發者（developer）</option>
          <option value="maintainer">官方維護者（maintainer）</option>
          <option value="ce_reviewer">CE 審核員（ce_reviewer）</option>
        </select>
        <Button small onClick={async () => {
          setError(null);
          try { const u = await account.devSignIn(login.trim(), role); toast("ok", `已以測試帳號登入：${u.nickname}`); } catch (e) { setError(errText(e)); }
        }}>登入</Button>
      </div>
      <ErrorNote error={error} />
    </details>
  );
}

// ------------------------------------------------------------------ signed in ----

function SignedIn({ status, go }: { status: AccountStatus; go: (p: Page) => void }) {
  const [me, setMe] = useState<AccountUser | null>(status.user);
  const [error, setError] = useState<string | null>(null);
  const stepUp = useStepUp();
  const reloadMe = useCallback(async () => {
    try {
      const r = await fb.call<{ user: AccountUser }>("GET", "/v1/account/me");
      setMe(r.user); setError(null);
      account.refreshMe().catch(() => {}); // keeps the stored copy (topbar chip) in sync
    } catch (e) { setError(errText(e)); }
  }, []);
  useEffect(() => { reloadMe(); }, [reloadMe]);
  if (!me) return <ErrorNote error={error} />;
  return (
    <div className="acct-grid">
      {stepUp.element}
      <ErrorNote error={error} />
      <ProfileCard me={me} onSaved={reloadMe} />
      <EmailCard me={me} onChanged={reloadMe} />
      <TwoFactorCard me={me} withStepUp={stepUp.withStepUp} onChanged={reloadMe} />
      <PasswordCard withStepUp={stepUp.withStepUp} />
      <DevicesCard />
      <GitHubCard me={me} onChanged={reloadMe} />
      <DeviceApproveCard withStepUp={stepUp.withStepUp} />
      <DataCard me={me} withStepUp={stepUp.withStepUp} go={go} />
      <div className="muted small">工作階段儲存在：{status.storage === "keychain" ? "作業系統的認證儲存區" : "記憶體（關閉 CYW 後需重新登入）"}</div>
    </div>
  );
}

type WithStepUp = <T>(fn: () => Promise<T>) => Promise<T>;

const isHttps = (s: string) => { try { const u = new URL(s); return u.protocol === "https:" && !u.username && !u.password; } catch { return false; } };

function ProfileCard({ me, onSaved }: { me: AccountUser; onSaved: () => void }) {
  const { toast } = useStore();
  const [nickname, setNickname] = useState(me.nickname ?? "");
  const [bio, setBio] = useState(me.bio ?? "");
  const [avatar, setAvatar] = useState(me.avatar_url ?? "");
  const [homepage, setHomepage] = useState(me.homepage ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const urlsOk = (!avatar.trim() || isHttps(avatar.trim())) && (!homepage.trim() || isHttps(homepage.trim()));
  const save = async () => {
    setBusy(true); setError(null);
    try {
      await fb.call("PATCH", "/v1/account/profile", undefined, {
        nickname: nickname.trim(), bio: bio.trim(), avatar_url: avatar.trim() || null, homepage: homepage.trim() || null,
      });
      toast("ok", "個人資料已更新");
      onSaved();
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Card title="個人資料" icon="user">
      <div className="fb-form">
        <div className="small"><span className="muted">使用者 ID（不可變更）：</span><span className="mono">{me.user_id}</span></div>
        <div className="row gap-6 wrap small">
          {(me.badges ?? []).map((b) => <Badge key={b} tone="gold">{BADGE_LABEL[b] ?? b}</Badge>)}
          {(me.roles ?? []).map((r) => <Badge key={r}>{ROLE_LABEL[r] ?? r}</Badge>)}
          {me.created_at && <span className="muted">建立於 {when(me.created_at)}</span>}
        </div>
        <label>暱稱 <span className="muted small">公開顯示</span><input className="fb-input" value={nickname} maxLength={40} onChange={(e) => setNickname(e.target.value)} /></label>
        <label>自我介紹<textarea className="fb-input fb-textarea small-area" value={bio} maxLength={500} onChange={(e) => setBio(e.target.value)} /></label>
        <div className="fb-form-row">
          <label>頭像網址（https）<input className="fb-input" value={avatar} placeholder="https://…" onChange={(e) => setAvatar(e.target.value)} /></label>
          <label>個人網站（https）<input className="fb-input" value={homepage} placeholder="https://…" onChange={(e) => setHomepage(e.target.value)} /></label>
        </div>
        {!urlsOk && <div className="danger small">網址必須是 https，且不能包含帳號密碼。</div>}
        <div className="row"><span className="grow" /><Button kind="primary" disabled={busy || !nickname.trim() || !urlsOk} onClick={save}>儲存</Button></div>
        <ErrorNote error={error} />
      </div>
    </Card>
  );
}

function EmailCard({ me, onChanged }: { me: AccountUser; onChanged: () => void }) {
  const { toast } = useStore();
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title="電子郵件" icon="check" actions={me.email_verified ? <Badge tone="ok">已驗證</Badge> : <Badge tone="warn">尚未驗證</Badge>}>
      <div className="small"><span className="mono">{me.email ?? "—"}</span> <span className="muted">（只有你看得到）</span></div>
      {!me.email_verified && (
        <div className="fb-form mt-8">
          <div className="muted small">驗證信箱後才能送出反饋、留言與使用開發者中心。</div>
          <div className="row gap-8">
            <input className="fb-input grow" value={token} placeholder="驗證碼" maxLength={128} onChange={(e) => setToken(e.target.value)} />
            <Button small disabled={!token.trim()} onClick={async () => {
              setError(null);
              try { await fb.call("POST", "/v1/account/verify-email", undefined, { token: token.trim() }); setToken(""); toast("ok", "信箱已驗證"); onChanged(); }
              catch (e) { setError(errText(e)); }
            }}>驗證</Button>
            <Button small kind="ghost" disabled={!me.email} onClick={async () => {
              setError(null);
              try { await fb.call("POST", "/v1/account/resend-verification", undefined, { email: me.email }); toast("info", "已要求重新寄送驗證信"); }
              catch (e) { setError(errText(e)); }
            }}>重新寄送</Button>
          </div>
        </div>
      )}
      <ErrorNote error={error} />
    </Card>
  );
}

function TwoFactorCard({ me, withStepUp, onChanged }: { me: AccountUser; withStepUp: WithStepUp; onChanged: () => void }) {
  const { toast } = useStore();
  const confirm = useConfirm();
  const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(showError(e)); } finally { setBusy(false); }
  };
  return (
    <Card title="兩步驟驗證（TOTP）" icon="lock" actions={me.twofa ? <Badge tone="ok">已啟用</Badge> : <Badge>未啟用</Badge>}>
      {confirm.element}
      {recovery && (
        <div className="callout acct-recovery">
          <b>復原碼（只會顯示這一次）</b>
          <div className="muted small">請把它們抄寫或存放在安全的地方。遺失驗證器時，每組復原碼可以使用一次。</div>
          <pre className="notes mono acct-codes">{recovery.join("\n")}</pre>
          <Button small onClick={() => setRecovery(null)}>我已保存，隱藏復原碼</Button>
        </div>
      )}
      {!me.twofa && !setup && !recovery && (
        <div className="row gap-8">
          <span className="muted small grow">登入時除了密碼，還需要驗證器 App 產生的代碼。</span>
          <Button small disabled={busy} onClick={() => act(async () => {
            setSetup(await withStepUp(() => fb.call<{ secret: string; otpauth_uri: string }>("POST", "/v1/account/2fa/setup", undefined, {}, true)));
          })}>設定兩步驟驗證</Button>
        </div>
      )}
      {!me.twofa && setup && (
        <div className="fb-form">
          <div className="muted small">在驗證器 App（例如 1Password、Google Authenticator）中手動加入這組金鑰，或使用下方的 otpauth URI：</div>
          <div className="small">金鑰：<span className="mono acct-secret">{setup.secret}</span></div>
          <div className="small">URI：<span className="mono acct-secret">{setup.otpauth_uri}</span></div>
          <div className="row gap-8">
            <input className="fb-input fb-inline mono" inputMode="numeric" maxLength={8} placeholder="6 位數代碼" value={code} onChange={(e) => setCode(e.target.value)} />
            <Button small kind="primary" disabled={busy || !code.trim()} onClick={() => act(async () => {
              const r = await fb.call<{ recovery_codes: string[] }>("POST", "/v1/account/2fa/enable", undefined, { code: code.trim() });
              setRecovery(r.recovery_codes); setSetup(null); setCode("");
              toast("ok", "兩步驟驗證已啟用");
              onChanged();
            })}>啟用</Button>
            <Button small kind="ghost" onClick={() => { setSetup(null); setCode(""); }}>取消</Button>
          </div>
        </div>
      )}
      {me.twofa && (
        <div className="row gap-8">
          <span className="muted small grow">停用後，登入只需要密碼。</span>
          <Button small kind="danger" disabled={busy} onClick={() => act(async () => {
            if (!(await confirm.ask("停用兩步驟驗證？", "停用後帳號只受密碼保護。", "停用", true))) return;
            await withStepUp(() => fb.call("POST", "/v1/account/2fa/disable", undefined, {}, true));
            toast("ok", "兩步驟驗證已停用");
            onChanged();
          })}>停用</Button>
        </div>
      )}
      <ErrorNote error={error} />
    </Card>
  );
}

function PasswordCard({ withStepUp }: { withStepUp: WithStepUp }) {
  const { toast } = useStore();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = pw.length >= 10 && pw.length <= 256 && pw === pw2;
  return (
    <Card title="變更密碼" icon="lock">
      <div className="fb-form">
        <div className="fb-form-row">
          <label>新密碼 <span className="muted small">至少 10 個字元</span><input className="fb-input" type="password" autoComplete="new-password" value={pw} maxLength={256} onChange={(e) => setPw(e.target.value)} /></label>
          <label>再次輸入<input className="fb-input" type="password" autoComplete="new-password" value={pw2} maxLength={256} onChange={(e) => setPw2(e.target.value)} /></label>
        </div>
        {pw2 && pw !== pw2 && <div className="danger small">兩次輸入的密碼不一致。</div>}
        <div className="row"><span className="muted small grow">需要先確認目前的密碼。</span>
          <Button kind="primary" disabled={!ok || busy} onClick={async () => {
            setBusy(true); setError(null);
            try { await withStepUp(() => account.changePassword(pw)); setPw(""); setPw2(""); toast("ok", "密碼已變更"); }
            catch (e) { setError(showError(e)); } finally { setBusy(false); }
          }}>變更密碼</Button>
        </div>
        <ErrorNote error={error} />
      </div>
    </Card>
  );
}

function DevicesCard() {
  const { toast } = useStore();
  const [items, setItems] = useState<AccountDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    fb.call<{ items: AccountDevice[] }>("GET", "/v1/account/devices").then((r) => { setItems(r.items); setError(null); }).catch((e) => setError(errText(e)));
  }, []);
  useEffect(load, [load]);
  return (
    <Card title="已登入的裝置" icon="device" actions={<Button small kind="ghost" icon="refresh" onClick={load}>重新整理</Button>}>
      {items && items.length === 0 && <div className="muted small">沒有其他裝置。</div>}
      {items && items.length > 0 && (
        <div className="list">
          {items.map((d, i) => (
            <StaggerItem key={d.id} index={Math.min(i, 8)} className="list-row acct-row">
              <div className="grow">
                <div>{d.name}{d.current && <> <Badge tone="gold">此裝置</Badge></>}</div>
                <div className="muted small">{d.platform} · 登入於 {when(d.created_at)} · 最近使用 {when(d.last_used_at)}</div>
              </div>
              {!d.current && <Button small kind="ghost" onClick={async () => {
                try { await fb.call("DELETE", `/v1/account/devices/${encodeURIComponent(d.id)}`); toast("ok", `已登出「${d.name}」`); load(); }
                catch (e) { toast("error", errText(e)); }
              }}>遠端登出</Button>}
            </StaggerItem>
          ))}
        </div>
      )}
      <ErrorNote error={error} />
    </Card>
  );
}

interface GhDevice { device_code: string; user_code: string; verification_uri: string; interval: number; expires_in: number }

/** GitHub device flow driven by the backend: shows the code, opens github.com/login/device, polls `pollPath`. */
export function useGitHubDeviceFlow() {
  const [dev, setDev] = useState<GhDevice | null>(null);
  const stop = useRef(false);
  useEffect(() => () => { stop.current = true; }, []);
  const run = useCallback(async <T,>(pollPath: string, stepUp = false): Promise<T> => {
    stop.current = false;
    const d = await fb.call<GhDevice>("POST", "/v1/account/github/start", undefined, {});
    setDev(d);
    try {
      await api.openReleasePage("https://github.com/login/device").catch(() => {});
      const deadline = Date.now() + Math.min(d.expires_in, 900) * 1000;
      let interval = Math.max(d.interval, 5);
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, interval * 1000));
        if (stop.current) throw new Error("已取消 GitHub 授權");
        const r = await fb.call<T & { pending?: boolean; interval?: number }>("POST", pollPath, undefined, { device_code: d.device_code, interval }, stepUp);
        if (r && (r as { pending?: boolean }).pending) { interval = Math.max(interval, (r as { interval?: number }).interval ?? interval); continue; }
        return r;
      }
      throw new Error("GitHub 驗證碼已過期，請重新開始。");
    } finally { setDev(null); }
  }, []);
  const element = dev ? (
    <div className="fb-device">
      <div className="muted small">已在瀏覽器開啟 <span className="mono">github.com/login/device</span>，請輸入下列代碼：</div>
      <div className="fb-code mono">{dev.user_code}</div>
      <div className="row gap-8">
        <Button small kind="ghost" onClick={() => api.openReleasePage("https://github.com/login/device").catch(() => {})}>再次開啟 GitHub</Button>
        <Button small kind="ghost" onClick={() => { stop.current = true; }}>取消</Button>
      </div>
      <div className="muted small">等待 GitHub 授權…（GitHub 的權杖只用一次就丟棄，不會被保存）</div>
    </div>
  ) : null;
  return { run, element, active: dev !== null };
}

function GitHubCard({ me, onChanged }: { me: AccountUser; onChanged: () => void }) {
  const { toast } = useStore();
  const flow = useGitHubDeviceFlow();
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title="連結 GitHub（選用）" icon="github" actions={me.github ? <Badge tone="ok">已連結 {me.github.login}</Badge> : <Badge>未連結</Badge>}>
      <div className="muted small">連結後可以用 GitHub 證明 CE 軟體儲存庫的擁有權，或用 GitHub 登入。CYW 不會保存你的 GitHub 權杖。</div>
      {!me.github && !flow.active && (
        <div className="row mt-8"><span className="grow" />
          <Button small icon="github" onClick={async () => {
            setError(null);
            try {
              const r = await flow.run<{ github_id: number; login: string }>("/v1/account/github/poll");
              toast("ok", `已連結 GitHub 帳號 ${r.login}`);
              onChanged();
            } catch (e) { setError(errText(e)); }
          }}>連結 GitHub 帳號</Button>
        </div>
      )}
      {me.github && <div className="muted small mt-8">線上服務目前沒有提供解除連結的 API；刪除帳號時會一併移除連結。</div>}
      {flow.element}
      <ErrorNote error={error} />
    </Card>
  );
}

function DeviceApproveCard({ withStepUp }: { withStepUp: WithStepUp }) {
  const { toast } = useStore();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title="核准命令列（cyw）登入" icon="terminal">
      <div className="muted small">在命令列執行 <span className="mono">cyw login</span> 後，輸入它顯示的代碼來核准該裝置登入你的帳號。只核准你自己正在操作的裝置。</div>
      <div className="row gap-8 mt-8">
        <input className="fb-input fb-inline mono" value={code} maxLength={16} placeholder="ABCD-1234" onChange={(e) => setCode(e.target.value.toUpperCase())} />
        <Button small kind="primary" disabled={!code.trim()} onClick={async () => {
          setError(null);
          try {
            await withStepUp(() => fb.call("POST", "/v1/account/device-login/approve", undefined, { user_code: code.trim() }, true));
            setCode(""); toast("ok", "已核准該裝置登入");
          } catch (e) { setError(showError(e)); }
        }}>核准</Button>
      </div>
      <ErrorNote error={error} />
    </Card>
  );
}

function DataCard({ me, withStepUp, go }: { me: AccountUser; withStepUp: WithStepUp; go: (p: Page) => void }) {
  const { toast } = useStore();
  const [path, setPath] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [owns, setOwns] = useState(false);
  const phrase = "刪除我的帳號";
  return (
    <Card title="我的資料" icon="folder">
      <div className="row gap-8 wrap">
        <span className="muted small grow">匯出線上服務保存的所有個人資料（個人資料、同意紀錄、裝置、反饋、留言、投票、開發者紀錄），存到「下載」資料夾。</span>
        <Button small icon="downloads" disabled={busy} onClick={async () => {
          setBusy(true); setError(null);
          try { setPath(await account.exportData()); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
        }}>匯出資料</Button>
      </div>
      {path && <div className="callout small mt-8">已儲存：<span className="mono">{path}</span></div>}
      <div className="acct-danger mt-16">
        <div className="fb-section-title danger">刪除帳號</div>
        <div className="muted small">會刪除電子郵件、個人資料、裝置與 GitHub 連結；你發表的內容會保留並顯示為「已刪除的使用者」。此操作無法復原。</div>
        <div className="row gap-8 mt-8 wrap">
          <input className="fb-input fb-inline" value={typed} placeholder={`輸入「${phrase}」`} onChange={(e) => setTyped(e.target.value)} />
          <Button small kind="danger" disabled={busy || typed.trim() !== phrase} onClick={async () => {
            setBusy(true); setError(null); setOwns(false);
            try {
              await withStepUp(() => account.deleteAccount());
              toast("info", `帳號 ${me.nickname} 已刪除，此裝置已登出`);
              go("home");
            } catch (e) {
              const t = showError(e);
              if (t?.includes("owns_software")) setOwns(true);
              setError(t);
            } finally { setBusy(false); }
          }}>永久刪除帳號</Button>
        </div>
        {owns && <div className="callout warn small mt-8"><b>無法刪除：你是 CE 軟體的唯一擁有者。</b>請先在開發者中心把擁有權轉移給另一位成員（設為 owner），再刪除帳號。</div>}
      </div>
      <ErrorNote error={error} />
    </Card>
  );
}

export function NeedAccount({ go, text }: { go: (p: Page) => void; text?: string }) {
  return (
    <Empty icon="user" title="需要登入 CYW 線上服務">
      <div>{text ?? "登入或註冊 CYW 帳號後即可使用。"}</div>
      <div className="mt-8"><Button kind="primary" icon="user" onClick={() => go("account")}>前往帳號頁</Button></div>
    </Empty>
  );
}
