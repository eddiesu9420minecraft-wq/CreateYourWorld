// Privacy & Legal Center: documents (all languages + version history), my consent records, signed term updates,
// optional anonymous telemetry, the data inventory, data export/deletion, third-party links, security reports.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  errText, fb, legal, LEGAL_DOC_LABEL,
  type AccountUser, type ConsentRecord, type LegalDoc, type LegalLanguage,
} from "../api";
import type { Page } from "../App";
import type { ComposeIntent } from "./FeedbackPage";
import { useStore } from "../store";
import { Badge, Button, Empty, PageHeader, useConfirm } from "../components/ui";
import { Icon } from "../components/Icon";
import { StaggerItem } from "../motion";
import { DocBadges, ErrorNote, LangPicker, NEED_SIGN_IN, NOT_DEPLOYED, ServiceBanner, useAccountStatus, when } from "./online";

const DOC_ORDER = ["terms", "privacy", "community", "developer", "publishing", "security", "notices"];
const SCOPE_LABEL: Record<string, string> = { official: "官方", ce: "CE 社群" };

export function PrivacyCenter({ go, report }: { go: (p: Page) => void; report: (intent: ComposeIntent) => void }) {
  const { status } = useAccountStatus();
  return (
    <div className="page">
      <PageHeader title="法律與隱私" subtitle="條款與政策、你的同意紀錄、CYW 收集哪些資料，以及你可以怎麼控制它們。拒絕線上條款不會影響安裝、更新與啟動軟體。" />
      <ServiceBanner status={status} />
      <Documents />
      <Consents />
      <Updates configured={!!status?.configured} />
      <Telemetry />
      <Inventory />
      <MyData signedIn={!!status?.signedIn} configured={!!status?.configured} go={go} />
      <ThirdParty signedIn={!!status?.signedIn} go={go} />
      <div className="section-title"><Icon name="shield" />回報安全性或隱私問題</div>
      <div className="card acct-card row gap-12 wrap">
        <span className="muted small grow">發現安全漏洞或隱私問題？請使用私密安全回報：只有你與負責的維護者看得到，不會公開。</span>
        <Button kind="primary" icon="lock" onClick={() => report({ visibility: "security" })}>私密安全回報</Button>
      </div>
    </div>
  );
}

function Documents() {
  const [lang, setLang] = useState<LegalLanguage>("zh-TW");
  const [current, setCurrent] = useState<LegalDoc[]>([]);
  const [history, setHistory] = useState<LegalDoc[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [version, setVersion] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    Promise.all([legal.docs(lang), legal.history()])
      .then(([c, h]) => { setCurrent(c); setHistory(h); setError(null); })
      .catch((e) => setError(errText(e)));
  }, [lang]);
  useEffect(load, [load]);
  const docs = useMemo(() => [...current].sort((a, b) => DOC_ORDER.indexOf(a.doc) - DOC_ORDER.indexOf(b.doc)), [current]);

  return (
    <>
      <div className="section-title row gap-8"><Icon name="legal" /><span className="grow">文件</span><LangPicker value={lang} onChange={setLang} /></div>
      <ErrorNote error={error} />
      <div className="card list">
        {docs.map((d, i) => {
          const versions = history.filter((h) => h.doc === d.doc && h.language === d.language);
          const picked = versions.find((v) => `${v.version}|${v.sha256}` === version[d.doc]) ?? d;
          const expanded = open === d.doc;
          return (
            <StaggerItem key={d.doc} index={Math.min(i, 8)} className="list-block">
              <div className="list-row">
                <button className="fb-row-main" onClick={() => setOpen(expanded ? null : d.doc)} aria-expanded={expanded}>
                  <div className="fb-title">{LEGAL_DOC_LABEL[d.doc] ?? d.doc}</div>
                  <div className="row gap-6 wrap small muted mt-4">
                    <DocBadges d={d} />
                    <Badge>{SCOPE_LABEL[d.scope] ?? d.scope}</Badge>
                    {d.language !== lang && <Badge tone="warn">此語言尚無版本，顯示 {d.language}</Badge>}
                    <span>{versions.length} 個版本</span>
                  </div>
                </button>
                <Icon name={expanded ? "close" : "legal"} size={16} />
              </div>
              {expanded && (
                <div className="list-extra legal-extra">
                  {versions.length > 1 && (
                    <label className="row gap-8 small">版本紀錄
                      <select value={`${picked.version}|${picked.sha256}`} onChange={(e) => setVersion((v) => ({ ...v, [d.doc]: e.target.value }))}>
                        {versions.map((v) => <option key={`${v.version}|${v.sha256}`} value={`${v.version}|${v.sha256}`}>{v.version}（{v.status === "draft" ? "草稿" : v.status}，{v.origin === "remote" ? "線上更新" : "內建"}）</option>)}
                      </select>
                    </label>
                  )}
                  <div className="row gap-6 wrap small"><DocBadges d={picked} /><span className="mono muted">SHA-256 {picked.sha256}</span></div>
                  <pre className="notes fb-text legal-text tall">{picked.text}</pre>
                </div>
              )}
            </StaggerItem>
          );
        })}
      </div>
      {docs.some((d) => d.status === "draft") && <div className="muted small mt-8">標示「草稿／待人工審核」的文件須經 Pikara 人工審核後才會生效；CYW 不會自行把任何文件標示為已生效。</div>}
    </>
  );
}

function Consents() {
  const { toast } = useStore();
  const confirm = useConfirm();
  const [items, setItems] = useState<ConsentRecord[] | null>(null);
  const load = useCallback(() => { legal.consents().then(setItems).catch((e) => toast("error", errText(e))); }, [toast]);
  useEffect(load, [load]);
  const docs = useMemo(() => [...new Set((items ?? []).map((c) => c.doc))], [items]);
  const withdraw = async (doc: string) => {
    const name = LEGAL_DOC_LABEL[doc] ?? doc;
    if (!(await confirm.ask(`撤回對《${name}》的同意？`, (
      <div className="small">
        會刪除這台電腦上對《{name}》所有版本的同意紀錄。之後使用需要此文件的線上服務時，CYW 會再次請你閱讀並同意。
        已傳送到線上服務的同意紀錄不會因此刪除；如需刪除，請匯出或刪除帳號資料。
      </div>
    ), "撤回", true))) return;
    try {
      const n = await legal.withdraw(doc);
      toast("info", `已撤回 ${n} 筆《${name}》的同意紀錄`);
      load();
    } catch (e) { toast("error", errText(e)); }
  };
  return (
    <>
      {confirm.element}
      <div className="section-title"><Icon name="check" />我的同意紀錄</div>
      {items && items.length === 0 && <Empty icon="legal" title="沒有同意紀錄">你還沒有同意任何文件。只有在你勾選文件旁的核取方塊時才會建立紀錄。</Empty>}
      {items && items.length > 0 && (
        <div className="card list">
          {items.map((c, i) => (
            <StaggerItem key={`${c.doc}-${c.version}-${c.accepted_at}-${i}`} index={Math.min(i, 8)} className="list-row">
              <div className="grow">
                <div>{LEGAL_DOC_LABEL[c.doc] ?? c.doc} <span className="muted small">版本 {c.version} · {c.language}</span></div>
                <div className="row gap-6 wrap small muted mt-4">
                  <Badge>{SCOPE_LABEL[c.scope] ?? c.scope}</Badge>
                  {c.status === "draft" && <Badge tone="warn">同意時為草稿</Badge>}
                  <span>{when(c.accepted_at)}</span>
                  <span className="mono" title={c.sha256}>SHA-256 {c.sha256.slice(0, 12)}…</span>
                  <span>方式：{c.method === "gui-checkbox" ? "在 App 中勾選" : c.method}</span>
                </div>
              </div>
            </StaggerItem>
          ))}
        </div>
      )}
      {docs.length > 0 && (
        <div className="row gap-8 wrap mt-8">
          <span className="muted small">撤回同意：</span>
          {docs.map((d) => <Button key={d} small kind="ghost" icon="undo" onClick={() => withdraw(d)}>{LEGAL_DOC_LABEL[d] ?? d}</Button>)}
        </div>
      )}
    </>
  );
}

function Updates({ configured }: { configured: boolean }) {
  const { toast } = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = async () => {
    setBusy(true); setError(null);
    const out: string[] = [];
    const errs: string[] = [];
    for (const scope of ["official", "ce"] as const) {
      try { out.push(`${SCOPE_LABEL[scope]} ${await legal.checkUpdates(scope)} 份`); }
      catch (e) { errs.push(`${SCOPE_LABEL[scope]}：${errText(e)}`); }
    }
    if (out.length) toast("info", `已檢查條款更新：新取得 ${out.join("、")}（皆已驗證簽章）`);
    setError(errs.length ? errs.join("\n") : null);
    setBusy(false);
  };
  return (
    <>
      <div className="section-title"><Icon name="updates" />條款更新</div>
      <div className="card acct-card">
        <div className="row gap-12 wrap">
          <span className="muted small grow">從 CYW 線上服務取得條款的新版本。只接受以 Pikara 金鑰（官方）或 CE 根金鑰（社群）簽署、且每份文件的 SHA-256 都相符的更新。</span>
          <Button icon="refresh" disabled={busy} title={configured ? undefined : NOT_DEPLOYED} onClick={check}>{busy ? "檢查中…" : "檢查條款更新"}</Button>
        </div>
        <ErrorNote error={error} />
      </div>
    </>
  );
}

function Telemetry() {
  const { settings, setSettings } = useStore();
  return (
    <>
      <div className="section-title"><Icon name="chart" />選用的匿名統計</div>
      <div className="card form">
        <div className="form-row">
          <div>
            <div>分享匿名下載次數</div>
            <div className="muted small">預設關閉。開啟後，安裝 CE 社群軟體時只會送出「軟體 ID 與版本」讓作者看到每日下載次數；不含帳號、裝置或 IP（伺服器只用每日輪替的雜湊去除重複，48 小時內刪除）。與任何條款的同意無關，隨時可以關閉。</div>
          </div>
          <input type="checkbox" className="switch" aria-label="分享匿名下載次數" disabled={!settings}
            checked={settings?.ceDownloadStats === true} onChange={(e) => settings && setSettings({ ...settings, ceDownloadStats: e.target.checked })} />
        </div>
      </div>
    </>
  );
}

function Inventory() {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { legal.inventory().then(setText).catch((e) => setError(errText(e))); }, []);
  return (
    <>
      <div className="section-title"><Icon name="folder" />CYW 收集哪些資料</div>
      <ErrorNote error={error} />
      {text !== null && (
        <details className="card acct-card">
          <summary>資料清單（隨 CYW 一起發布）</summary>
          <pre className="notes fb-text legal-text tall">{text}</pre>
        </details>
      )}
    </>
  );
}

function MyData({ signedIn, configured, go }: { signedIn: boolean; configured: boolean; go: (p: Page) => void }) {
  return (
    <>
      <div className="section-title"><Icon name="user" />我的線上資料</div>
      <div className="card acct-card row gap-12 wrap">
        <span className="muted small grow">
          {signedIn ? "可以在帳號頁匯出線上服務保存的所有個人資料，或刪除帳號。"
            : configured ? `匯出與刪除線上資料${NEED_SIGN_IN}。沒有帳號時，線上服務不保存你的個人資料。`
            : `${NOT_DEPLOYED}：目前沒有任何資料保存在線上服務。`}
        </span>
        <Button icon="downloads" disabled={!signedIn} title={signedIn ? undefined : NEED_SIGN_IN} onClick={() => go("account")}>匯出我的資料</Button>
        <Button kind="danger" icon="trash" disabled={!signedIn} title={signedIn ? undefined : NEED_SIGN_IN} onClick={() => go("account")}>刪除帳號</Button>
      </div>
    </>
  );
}

function ThirdParty({ signedIn, go }: { signedIn: boolean; go: (p: Page) => void }) {
  const [me, setMe] = useState<AccountUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!signedIn) { setMe(null); return; }
    fb.call<{ user: AccountUser }>("GET", "/v1/account/me").then((r) => { setMe(r.user); setError(null); }).catch((e) => setError(errText(e)));
  }, [signedIn]);
  return (
    <>
      <div className="section-title"><Icon name="github" />第三方授權</div>
      <div className="card acct-card">
        {!signedIn && <div className="row gap-12"><span className="muted small grow">{NEED_SIGN_IN}後才能查看連結的第三方帳號。</span><Button small onClick={() => go("account")}>前往帳號頁</Button></div>}
        {signedIn && me && (
          <div className="fb-form">
            <div className="row gap-8 wrap">
              <Icon name="github" size={16} /><b>GitHub</b>
              {me.github ? <Badge tone="ok">已連結 {me.github.login}</Badge> : <Badge>未連結</Badge>}
              <span className="grow" />
              {!me.github && <Button small onClick={() => go("account")}>在帳號頁連結</Button>}
            </div>
            <div className="muted small">CYW 只保存 GitHub 帳號的 ID 與名稱；GitHub 權杖只用一次就丟棄，不會被保存。</div>
            {me.github && <div className="muted small">線上服務目前沒有提供「解除 GitHub 連結」的 API，因此這裡無法解除連結；刪除帳號時會一併移除。也可以到 GitHub 的「Settings → Applications」撤銷授權。</div>}
          </div>
        )}
        <ErrorNote error={error} />
      </div>
    </>
  );
}
