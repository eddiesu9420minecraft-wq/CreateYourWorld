// Shared pieces for the CYW online services (account, legal consent, step-up, human verification).
// Everything the backend returns is untrusted text: it is rendered as plain text only, never as HTML.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  account, errText, isStepUpRequired, legal, LEGAL_DOC_LABEL, LEGAL_LANG_LABEL, LEGAL_LANGS, toConsentInput,
  type AccountStatus, type ConsentInput, type HumanPurpose, type LegalDoc, type LegalLanguage,
} from "../api";
import { AnimatePresence } from "../motion";
import { Badge, Button, Modal } from "../components/ui";
import { Icon } from "../components/Icon";

export const NOT_DEPLOYED = "CYW 線上服務尚未部署";
export const NEED_SIGN_IN = "需要登入 CYW 線上服務";

/** Thrown when the user closes a step-up / human-check prompt. Never shown as an error. */
export class Cancelled extends Error {
  constructor() { super("已取消"); }
}

/** Error text for display, or null for a user cancellation. */
export function showError(e: unknown): string | null {
  return e instanceof Cancelled ? null : errText(e);
}

export const when = (t: number | null | undefined) =>
  t ? new Date(t * 1000).toLocaleString("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Error box. A 429 says so and is never retried automatically. */
export function ErrorNote({ error }: { error: string | null | undefined }) {
  if (!error) return null;
  return (
    <div className="callout warn small fb-text" role="alert">
      {error}
      {error.includes("秒後再試") && <div className="mt-8">請求次數過多：請等候上述時間後再手動重試（不會自動重試）。</div>}
    </div>
  );
}

/** Account state; refreshed on `account://changed` (sign-in, sign-out, deletion). */
export function useAccountStatus() {
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const reload = useCallback(() => account.status().then(setStatus).catch(() => {}), []);
  useEffect(() => {
    reload();
    const un = account.onChanged(() => { reload(); });
    return () => { un.then((f) => f()); };
  }, [reload]);
  return { status, reload };
}

/** "Not deployed" / "local backend" banners. */
export function ServiceBanner({ status }: { status: AccountStatus | null }) {
  if (!status) return null;
  if (!status.configured) {
    return (
      <div className="callout warn">
        <b>{NOT_DEPLOYED}。</b>帳號、反饋與開發者中心需要線上服務；安裝、更新與啟動軟體不需要帳號，也能離線使用。
        {status.error && <div className="small mono mt-8">{status.error}</div>}
      </div>
    );
  }
  if (status.base && /^http:\/\//.test(status.base)) {
    return <div className="callout small">已連線到本機開發用線上服務：<span className="mono">{status.base}</span></div>;
  }
  return null;
}

// ------------------------------------------------------------------ human verification ----

/**
 * Human verification: `account_human_start` opens the backend page in the system browser, then
 * `account_human_passed` is polled every 2 s for up to 5 minutes. Any error (incl. 429) stops the polling.
 */
export function useHumanCheck() {
  const [waiting, setWaiting] = useState(false);
  const cancelled = useRef(false);
  useEffect(() => () => { cancelled.current = true; }, []);

  const run = useCallback(async (purpose: HumanPurpose): Promise<string> => {
    cancelled.current = false;
    const id = await account.humanStart(purpose);
    setWaiting(true);
    try {
      const deadline = Date.now() + 5 * 60 * 1000;
      while (Date.now() < deadline) {
        await sleep(2000);
        if (cancelled.current) throw new Cancelled();
        if (await account.humanPassed(id)) return id;
      }
      throw new Error("人機驗證逾時（5 分鐘），請重新開始。");
    } finally {
      setWaiting(false);
    }
  }, []);
  const cancel = useCallback(() => { cancelled.current = true; }, []);

  const element = waiting ? (
    <div className="callout acct-human row gap-8">
      <Icon name="shield" size={16} />
      <span className="grow">在瀏覽器完成人機驗證（已開啟 CYW 線上服務的驗證頁面）。完成後這裡會自動繼續。</span>
      <Button small kind="ghost" onClick={cancel}>取消</Button>
    </div>
  ) : null;
  return { run, cancel, waiting, element };
}

// ------------------------------------------------------------------ step-up ----

/**
 * Step-up re-authentication. `withStepUp(fn)` asks for the password (and 2FA code) when no step-up is valid,
 * calls `account_reauth`, runs `fn` (which must call the API with `stepUp: true`), and asks once more when the
 * server still answers `step_up_required`.
 */
export function useStepUp() {
  const [asking, setAsking] = useState<((ok: boolean) => void) | null>(null);
  const ask = useCallback(() => new Promise<boolean>((resolve) => setAsking(() => resolve)), []);
  const withStepUp = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    if (!(await account.stepUpValid().catch(() => false))) {
      if (!(await ask())) throw new Cancelled();
    }
    try {
      return await fn();
    } catch (e) {
      if (!isStepUpRequired(e)) throw e;
      if (!(await ask())) throw new Cancelled();
      return await fn();
    }
  }, [ask]);
  const element = (
    <AnimatePresence>
      {asking && <StepUpModal key="step-up" onDone={(ok) => { asking(ok); setAsking(null); }} />}
    </AnimatePresence>
  );
  return { withStepUp, element };
}

export function StepUpModal({ onDone }: { onDone: (ok: boolean) => void }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [twofa, setTwofa] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { account.status().then((s) => setTwofa(!!s.user?.twofa)).catch(() => setTwofa(null)); }, []);

  const confirm = async () => {
    setBusy(true); setError(null);
    try {
      // a 6–8 digit code is a TOTP code; anything else is a one-time recovery code
      const c = code.trim();
      const totp = /^\d{6,8}$/.test(c);
      await account.reauth(password, totp ? c : null, !totp && c ? c : null);
      setPassword("");
      onDone(true);
    } catch (e) { setError(errText(e)); setBusy(false); }
  };
  return (
    <Modal title="確認是你本人" onClose={() => onDone(false)} footer={<>
      <Button kind="ghost" onClick={() => onDone(false)}>取消</Button>
      <Button kind="primary" icon="lock" disabled={!password || busy || (twofa === true && !code.trim())} onClick={confirm}>{busy ? "確認中…" : "確認"}</Button>
    </>}>
      <div className="fb-form">
        <div className="muted small">這個操作會變更權限、發布內容或帳號安全設定，需要再次輸入密碼。確認後 10 分鐘內有效，密碼不會被保存。</div>
        <label>密碼
          <input className="fb-input" type="password" autoComplete="current-password" value={password} autoFocus
            onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && password && twofa !== true) confirm(); }} />
        </label>
        {twofa !== false && (
          <label>兩步驟驗證碼{twofa === null ? "（若已啟用）" : ""}
            <input className="fb-input mono" autoComplete="one-time-code" maxLength={40} placeholder="驗證碼或備用復原碼" value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
        )}
        <ErrorNote error={error} />
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ legal documents + consent ----

export const docKey = (d: LegalDoc) => `${d.doc}|${d.language}|${d.version}|${d.sha256}`;

export function LangPicker({ value, onChange }: { value: LegalLanguage; onChange: (l: LegalLanguage) => void }) {
  return (
    <div className="row gap-6 wrap" role="radiogroup" aria-label="文件語言">
      {LEGAL_LANGS.map((l) => (
        <button key={l} role="radio" aria-checked={value === l} className={`chip category-tab small${value === l ? " active" : ""}`} onClick={() => onChange(l)}>{LEGAL_LANG_LABEL[l]}</button>
      ))}
    </div>
  );
}

export function DocBadges({ d }: { d: LegalDoc }) {
  return (
    <>
      <Badge>版本 {d.version}</Badge>
      {d.status === "draft" ? <Badge tone="warn">draft / 草稿／待人工審核</Badge> : <Badge tone="ok">{d.status === "effective" ? "已生效" : d.status}</Badge>}
      {d.origin === "remote" && <Badge tone="gold">已驗證的線上更新</Badge>}
    </>
  );
}

/** One document with its own (initially unticked) consent checkbox. */
export function LegalDocConsent({ d, checked, onToggle, extra }: { d: LegalDoc; checked: boolean; onToggle: (v: boolean) => void; extra?: ReactNode }) {
  const name = LEGAL_DOC_LABEL[d.doc] ?? d.doc;
  return (
    <div className="card legal-doc">
      <div className="row gap-6 wrap">
        <b>{name}</b><DocBadges d={d} />
        <span className="grow" />
        <span className="muted small mono" title={d.sha256}>SHA-256 {d.sha256.slice(0, 12)}…</span>
      </div>
      <pre className="notes fb-text legal-text">{d.text}</pre>
      <label className="row gap-8 fb-check">
        <input type="checkbox" className="switch" checked={checked} onChange={(e) => onToggle(e.target.checked)} />
        <span>我已閱讀並同意《{name}》（{d.language}，版本 {d.version}）{extra}</span>
      </label>
    </div>
  );
}

/**
 * Consent state for a set of documents. Keys include version + hash + language, so switching language or a new
 * version always starts unticked.
 */
export function useConsents(docs: LegalDoc[], scope: string) {
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const isChecked = (d: LegalDoc) => checked[docKey(d)] === true;
  const toggle = (d: LegalDoc, v: boolean) => setChecked((c) => ({ ...c, [docKey(d)]: v }));
  const all = docs.length > 0 && docs.every(isChecked);
  const inputs: ConsentInput[] = docs.filter(isChecked).map((d) => toConsentInput(d, scope));
  const reset = () => setChecked({});
  return { isChecked, toggle, all, inputs, reset };
}

/** Current documents `ids` in `lang` (from `legal_docs`). */
export function useLegalDocs(ids: string[], lang: LegalLanguage) {
  const [docs, setDocs] = useState<LegalDoc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = ids.join(",");
  useEffect(() => {
    let alive = true;
    legal.docs(lang).then((all) => {
      if (!alive) return;
      const want = key.split(",");
      setDocs(all.filter((d) => want.includes(d.doc)).sort((a, b) => want.indexOf(a.doc) - want.indexOf(b.doc)));
      setError(null);
    }).catch((e) => alive && setError(errText(e)));
    return () => { alive = false; };
  }, [key, lang]);
  const missing = docs ? ids.filter((id) => !docs.some((d) => d.doc === id)) : [];
  return { docs: docs ?? [], loaded: docs !== null, error, missing };
}

/** Consent block: language picker + each document with its own checkbox. */
export function ConsentBlock({ ids, lang, setLang, docs, consents, missing, error }: {
  ids: string[]; lang: LegalLanguage; setLang: (l: LegalLanguage) => void; docs: LegalDoc[];
  consents: ReturnType<typeof useConsents>; missing: string[]; error: string | null;
}) {
  return (
    <div className="fb-section">
      <div className="row gap-8 wrap">
        <div className="fb-section-title grow">需要閱讀並同意的文件（{ids.map((i) => LEGAL_DOC_LABEL[i] ?? i).join("、")}）</div>
        <LangPicker value={lang} onChange={setLang} />
      </div>
      {docs.map((d) => <LegalDocConsent key={docKey(d)} d={d} checked={consents.isChecked(d)} onToggle={(v) => consents.toggle(d, v)} />)}
      {missing.length > 0 && <div className="callout warn small">本機找不到文件：{missing.join("、")}</div>}
      <ErrorNote error={error} />
    </div>
  );
}
