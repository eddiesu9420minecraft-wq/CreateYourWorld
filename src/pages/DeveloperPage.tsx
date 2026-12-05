// Developer Center (CE mode; docs/api/ACCOUNT_CE.md §5, services/feedback/src/handlers/developer.ts + ce.ts).
// Every permission is decided by the server; errors are shown verbatim. Publishing actions use step-up.
import { useCallback, useEffect, useMemo, useState } from "react";
import { errText, fb, legal, toFbUser, type AccountUser, type LegalLanguage } from "../api";
import type { Page } from "../App";
import { useStore } from "../store";
import { Badge, Button, Empty, PageHeader } from "../components/ui";
import { Icon } from "../components/Icon";
import { AnimatePresence, StaggerItem } from "../motion";
import { NeedAccount, useGitHubDeviceFlow } from "./AccountPage";
import { FeedbackDetail, FeedbackList } from "./FeedbackPage";
import {
  ConsentBlock, ErrorNote, NOT_DEPLOYED, ServiceBanner, showError, useAccountStatus, useConsents, useLegalDocs, useStepUp, when,
} from "./online";

// Allow-lists mirrored from services/feedback/src/handlers/developer.ts (the server re-checks everything).
const SPDX = [
  "MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MPL-2.0", "GPL-2.0-only", "GPL-2.0-or-later",
  "GPL-3.0-only", "GPL-3.0-or-later", "LGPL-2.1-only", "LGPL-2.1-or-later", "LGPL-3.0-only", "LGPL-3.0-or-later",
  "AGPL-3.0-only", "AGPL-3.0-or-later", "Unlicense", "CC0-1.0", "Zlib", "BSL-1.0", "0BSD", "EUPL-1.2",
];
const KINDS = ["app", "cli", "game", "plugin", "library", "other"];
const KIND_LABEL: Record<string, string> = { app: "應用程式", cli: "命令列工具", game: "遊戲", plugin: "外掛", library: "函式庫", other: "其他" };
const PLATFORMS = ["windows-x86_64", "windows-aarch64", "macos-x86_64", "macos-aarch64", "linux-x86_64", "linux-aarch64", "any"];
const ASSET_KINDS = ["portable", "installer", "archive"];
const MEMBER_ROLES = ["owner", "maintainer", "triager"] as const;
const MEMBER_ROLE_LABEL: Record<string, string> = { owner: "擁有者", maintainer: "維護者", triager: "分類員" };
const STATUS_LABEL: Record<string, string> = { draft: "草稿（未上架）", listed: "已上架", delisted: "已下架", pending_review: "等待審核", approved: "已核准", rejected: "已退回" };
const NAMESPACE_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

type WithStepUp = <T>(fn: () => Promise<T>) => Promise<T>;
const swPath = (id: string) => `/v1/developer/software/${encodeURIComponent(id)}`;

interface SoftwareView {
  id: string; name: string; kind: string; namespace: string; repo: string; license: string; homepage: string | null;
  tagline: string; description: string; status: string;
  feedback: { mode: string; url: string | null }; categories: { id: string; label: string }[];
  templates: { bug?: string; feature?: string }; security: { private_reports: boolean; contact_url: string | null };
  ownership: { verified: boolean; method: string | null; verified_at: number | null; file: { path: string; content: unknown } };
  created_at: number; updated_at: number;
}
interface Member { user_id: string; nickname: string; role: string; badges?: string[] }
interface Asset { platform: string; name: string; sha256: string; kind: string; launch?: string | null; signature: string }
interface QueueSubmission { id: string; software_id: string; name: string; repo: string; namespace: string; kind: string; version: string; tag: string; key_id: string; assets: Asset[]; created_at: number }
interface QueueKey { id: string; developer_id: string; key_id: string; public_key: string; created_at: number; namespace: string; replaces: string | null }

type Tab = "profile" | "software" | "review";

export function DeveloperPage({ go }: { go: (p: Page) => void }) {
  const { status } = useAccountStatus();
  const [me, setMe] = useState<AccountUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("profile");
  const stepUp = useStepUp();
  const reloadMe = useCallback(async () => {
    try { const r = await fb.call<{ user: AccountUser }>("GET", "/v1/account/me"); setMe(r.user); setError(null); }
    catch (e) { setError(errText(e)); }
  }, []);
  useEffect(() => { if (status?.signedIn) reloadMe(); else setMe(null); }, [status?.signedIn, reloadMe]);
  const reviewer = !!me?.roles?.includes("ce_reviewer");

  return (
    <div className="page">
      <PageHeader title="開發者中心" subtitle="在 CYW-CE 發布你的軟體：申請開發者、登記簽章金鑰、證明儲存庫擁有權、提交版本，並處理使用者的反饋。" />
      <ServiceBanner status={status} />
      {stepUp.element}
      {status && status.configured && !status.signedIn && <NeedAccount go={go} text="開發者中心需要 CYW 帳號（並驗證電子郵件）。" />}
      {status && !status.configured && <Empty icon="code" title={NOT_DEPLOYED}>部署線上服務後才能申請開發者與發布軟體。</Empty>}
      <ErrorNote error={error} />
      {me && (
        <>
          {!me.email_verified && <div className="callout warn small">請先到帳號頁驗證電子郵件；開發者中心的所有寫入動作都需要已驗證的信箱。</div>}
          <div className="row gap-8 wrap category-tabs">
            {([["profile", "開發者資料"], ...(me.developer ? [["software", "我的軟體"]] : []), ...(reviewer ? [["review", "審核佇列"]] : [])] as [Tab, string][]).map(([id, label]) => (
              <button key={id} className={`chip category-tab${tab === id ? " active" : ""}`} onClick={() => setTab(id)}>{label}</button>
            ))}
          </div>
          {tab === "profile" && (me.developer ? <DeveloperProfile me={me} withStepUp={stepUp.withStepUp} onChanged={reloadMe} /> : <ApplyForm onApplied={reloadMe} />)}
          {tab === "software" && me.developer && <MySoftware me={me} withStepUp={stepUp.withStepUp} />}
          {tab === "review" && reviewer && <ReviewQueue withStepUp={stepUp.withStepUp} />}
        </>
      )}
    </div>
  );
}

function Card({ title, icon, children, actions }: { title: string; icon: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="card acct-card">
      <div className="row gap-8 acct-card-head"><Icon name={icon} size={16} /><b className="grow">{title}</b>{actions}</div>
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ apply ----

function ApplyForm({ onApplied }: { onApplied: () => void }) {
  const { toast } = useStore();
  const [namespace, setNamespace] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [lang, setLang] = useState<LegalLanguage>("zh-TW");
  const ids = ["developer", "publishing"];
  const { docs, missing, error: docsError } = useLegalDocs(ids, lang);
  const consents = useConsents(docs, "ce");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nsOk = NAMESPACE_RE.test(namespace);
  const valid = nsOk && displayName.trim().length >= 1 && displayName.trim().length <= 60 && understood && consents.all && missing.length === 0;

  const apply = async () => {
    setBusy(true); setError(null);
    try {
      const recs = await legal.accept(consents.inputs, ids, "ce");
      await fb.call("POST", "/v1/developer/apply", undefined, {
        namespace, display_name: displayName.trim(),
        accept: recs.map((r) => ({ doc: r.doc, version: r.version, sha256: r.sha256, language: r.language })),
      });
      toast("ok", `已建立開發者資料：${namespace}`);
      onApplied();
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Card title="申請成為 CE 開發者" icon="code">
      <div className="fb-form">
        <label>命名空間 <span className="muted small">3–32 個小寫英數字或連字號；你的軟體 ID 會是 ce:命名空間/名稱</span>
          <input className="fb-input mono" value={namespace} maxLength={32} onChange={(e) => setNamespace(e.target.value.toLowerCase())} />
        </label>
        {namespace && !nsOk && <div className="danger small">格式不符：只能使用 a–z、0–9 與「-」，開頭與結尾必須是英數字，長度 3–32。</div>}
        <div className="callout warn small"><b>命名空間一經建立就無法修改。</b>它會永久出現在你所有軟體的 ID 中；官方產品名稱、pikara、cyw 等保留字（以及相似寫法）無法使用。</div>
        <label className="row gap-8 fb-check"><input type="checkbox" className="switch" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />我了解命名空間之後不能修改</label>
        <label>顯示名稱 <span className="muted small">公開顯示，1–60 字</span>
          <input className="fb-input" value={displayName} maxLength={60} onChange={(e) => setDisplayName(e.target.value)} />
        </label>
        <ConsentBlock ids={ids} lang={lang} setLang={setLang} docs={docs} consents={consents} missing={missing} error={docsError} />
        <div className="row"><span className="grow" /><Button kind="primary" disabled={!valid || busy} onClick={apply}>{busy ? "送出中…" : "同意並申請"}</Button></div>
        <ErrorNote error={error} />
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ profile + key ----

function DeveloperProfile({ me, withStepUp, onChanged }: { me: AccountUser; withStepUp: WithStepUp; onChanged: () => void }) {
  const { toast } = useStore();
  const d = me.developer!;
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitKey = async () => {
    setBusy(true); setError(null);
    try {
      const r = await withStepUp(() => fb.call<{ key: { key_id: string; status: string } }>("PUT", "/v1/developer/key", undefined, { public_key: key.trim() }, true));
      toast("info", `金鑰 ${r.key.key_id} 已送出，等待 CE 審核員核准後才能使用`);
      setKey("");
      onChanged();
    } catch (e) { setError(showError(e)); } finally { setBusy(false); }
  };
  return (
    <div className="acct-grid">
      <Card title="開發者資料" icon="code">
        <div className="fb-env small">
          <span>命名空間（不可修改）</span><span className="mono">{d.namespace}</span>
          <span>顯示名稱</span><span>{d.display_name}</span>
          <span>開發者 ID</span><span className="mono">{d.developer_id}</span>
          <span>建立時間</span><span>{when(d.created_at)}</span>
        </div>
      </Card>
      <Card title="我的簽章金鑰（minisign）" icon="key">
        <div className="fb-env small">
          <span>已核准</span><span className="mono">{d.key.approved ?? "—"}</span>
          <span>等待審核</span><span className="mono">{d.key.pending ?? "—"}</span>
        </div>
        <div className="row gap-6 wrap small mt-8">
          {d.key.approved ? <Badge tone="ok">可以用來簽署發布</Badge> : <Badge tone="warn">尚無已核准的金鑰，無法提交版本</Badge>}
          {d.key.pending && <Badge tone="gold">新金鑰審核中（核准前不可使用）</Badge>}
        </div>
        <div className="fb-form mt-8">
          <label>公開金鑰 <span className="muted small">minisign 的 .pub 內容（以 RW 開頭的那一行）。只貼公開金鑰，絕對不要貼私鑰。</span>
            <textarea className="fb-input fb-textarea small-area mono" value={key} maxLength={400} placeholder="RWQ…" onChange={(e) => setKey(e.target.value)} />
          </label>
          <div className="row"><span className="muted small grow">更換金鑰會重新進入審核；舊金鑰簽署但尚未核准的提交會失效。需要再次確認密碼。</span>
            <Button kind="primary" icon="key" disabled={busy || !key.trim()} onClick={submitKey}>{d.key.approved || d.key.pending ? "更換金鑰" : "登記金鑰"}</Button>
          </div>
          <ErrorNote error={error} />
        </div>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ software ----

const storeKey = (uid: string) => `cyw.developer.software.${uid}`;
function loadIds(uid: string): string[] {
  try { const v = JSON.parse(localStorage.getItem(storeKey(uid)) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
}

function MySoftware({ me, withStepUp }: { me: AccountUser; withStepUp: WithStepUp }) {
  const ns = me.developer!.namespace;
  const [ids, setIds] = useState<string[]>(() => loadIds(me.user_id));
  const [open, setOpen] = useState<string | null>(ids[0] ?? null);
  const [creating, setCreating] = useState(false);
  const [lookup, setLookup] = useState(`ce:${ns}/`);
  const remember = (id: string) => {
    setIds((cur) => {
      const next = cur.includes(id) ? cur : [...cur, id];
      localStorage.setItem(storeKey(me.user_id), JSON.stringify(next));
      return next;
    });
    setOpen(id);
  };
  const forget = (id: string) => {
    setIds((cur) => { const next = cur.filter((x) => x !== id); localStorage.setItem(storeKey(me.user_id), JSON.stringify(next)); return next; });
    if (open === id) setOpen(null);
  };
  return (
    <>
      <div className="row gap-8 wrap fb-filters">
        {ids.map((id) => <button key={id} className={`chip category-tab mono small${open === id ? " active" : ""}`} onClick={() => { setOpen(id); setCreating(false); }}>{id}</button>)}
        <span className="grow" />
        <input className="fb-input fb-inline mono" value={lookup} maxLength={120} onChange={(e) => setLookup(e.target.value)} aria-label="軟體 ID" />
        <Button small disabled={!/^ce:[a-z0-9-]+\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(lookup)} onClick={() => { remember(lookup.trim()); setCreating(false); }}>開啟</Button>
        <Button small kind="primary" icon="apps" onClick={() => setCreating(true)}>新增軟體</Button>
      </div>
      <div className="muted small">線上服務目前沒有「列出我的軟體」的 API：這裡記得你在此裝置上建立或開啟過的軟體，也可以輸入軟體 ID 開啟。</div>
      {creating && <CreateSoftware ns={ns} onCreated={(id) => { setCreating(false); remember(id); }} onCancel={() => setCreating(false)} />}
      {!creating && open && <SoftwareDetail key={open} id={open} me={me} withStepUp={withStepUp} onForget={() => forget(open)} />}
      {!creating && !open && <Empty icon="apps" title="還沒有軟體">按「新增軟體」建立第一個草稿。</Empty>}
    </>
  );
}

function CreateSoftware({ ns, onCreated, onCancel }: { ns: string; onCreated: (id: string) => void; onCancel: () => void }) {
  const { toast } = useStore();
  const [f, setF] = useState({
    name: "", kind: "app", owner: "", repoName: "", license: "MIT", homepage: "", tagline: "", description: "",
    mode: "cyw", url: "", categories: "", bug: "", feature: "", contact: "",
  });
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cats = f.categories.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const i = l.indexOf(":");
    return i > 0 ? { id: l.slice(0, i).trim(), label: l.slice(i + 1).trim() } : { id: l, label: l };
  });
  const nameOk = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(f.name);
  const repoOk = /^[A-Za-z0-9-]{1,39}$/.test(f.owner) && /^[A-Za-z0-9._-]{1,100}$/.test(f.repoName);
  const valid = nameOk && repoOk && f.tagline.trim() && f.description.trim() && (f.mode === "cyw" || f.url.trim().startsWith("https://"));

  const create = async () => {
    setBusy(true); setError(null);
    try {
      const r = await fb.call<{ software: SoftwareView }>("POST", "/v1/developer/software", undefined, {
        name: f.name, kind: f.kind, repo: `${f.owner}/${f.repoName}`, license: f.license,
        homepage: f.homepage.trim() || null, tagline: f.tagline.trim(), description: f.description.trim(),
        feedback: { mode: f.mode, url: f.mode === "cyw" ? null : f.url.trim() },
        categories: cats, templates: { ...(f.bug.trim() ? { bug: f.bug } : {}), ...(f.feature.trim() ? { feature: f.feature } : {}) },
        security: { private_reports: true, contact_url: f.contact.trim() || null },
      });
      toast("ok", `已建立草稿 ${r.software.id}`);
      onCreated(r.software.id);
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Card title="新增軟體（草稿）" icon="apps" actions={<Button small kind="ghost" onClick={onCancel}>取消</Button>}>
      <div className="fb-form">
        <div className="fb-form-row">
          <label>名稱 <span className="muted small mono">ce:{ns}/{f.name || "…"}</span>
            <input className="fb-input" value={f.name} maxLength={64} onChange={(e) => set("name", e.target.value)} />
          </label>
          <label>類型
            <select value={f.kind} onChange={(e) => set("kind", e.target.value)}>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
          </label>
        </div>
        {f.name && !nameOk && <div className="danger small">名稱只能使用英數字與 . _ -，並以英數字開頭（最多 64 字）。</div>}
        <div className="fb-form-row">
          <label>GitHub 儲存庫擁有者<input className="fb-input mono" value={f.owner} maxLength={39} placeholder="owner" onChange={(e) => set("owner", e.target.value)} /></label>
          <label>儲存庫名稱<input className="fb-input mono" value={f.repoName} maxLength={100} placeholder="repo" onChange={(e) => set("repoName", e.target.value)} /></label>
        </div>
        <div className="fb-form-row">
          <label>授權（SPDX）<select value={f.license} onChange={(e) => set("license", e.target.value)}>{SPDX.map((l) => <option key={l} value={l}>{l}</option>)}</select></label>
          <label>首頁（https，選填）<input className="fb-input" value={f.homepage} placeholder="https://…" onChange={(e) => set("homepage", e.target.value)} /></label>
        </div>
        <label>一句話介紹<input className="fb-input" value={f.tagline} maxLength={120} onChange={(e) => set("tagline", e.target.value)} /></label>
        <label>說明<textarea className="fb-input fb-textarea" value={f.description} maxLength={8000} onChange={(e) => set("description", e.target.value)} /></label>
        <div className="fb-section">
          <div className="fb-section-title">反饋管道</div>
          <div className="fb-form-row">
            <label>使用者回報到
              <select value={f.mode} onChange={(e) => set("mode", e.target.value)}>
                <option value="cyw">CYW 反饋中心</option><option value="github">GitHub Issues</option><option value="external">外部網站</option>
              </select>
            </label>
            {f.mode !== "cyw" && <label>回報網址（https）<input className="fb-input" value={f.url} placeholder="https://github.com/owner/repo/issues" onChange={(e) => set("url", e.target.value)} /></label>}
          </div>
          {f.mode !== "cyw" && <div className="muted small">選擇外部管道時，CYW 不會代收回報，只會引導使用者開啟這個網址。</div>}
          {f.mode === "cyw" && (
            <>
              <label>自訂類別（選填，每行一個「id:顯示名稱」，最多 20 個）
                <textarea className="fb-input fb-textarea small-area mono" value={f.categories} placeholder={"bug:錯誤\nui:介面問題"} onChange={(e) => set("categories", e.target.value)} />
              </label>
              <label>Bug 回報範本（選填）<textarea className="fb-input fb-textarea small-area" value={f.bug} maxLength={4000} placeholder={"## 重現步驟\n1.\n\n## 預期結果\n\n## 實際結果"} onChange={(e) => set("bug", e.target.value)} /></label>
              <label>功能建議範本（選填）<textarea className="fb-input fb-textarea small-area" value={f.feature} maxLength={4000} onChange={(e) => set("feature", e.target.value)} /></label>
            </>
          )}
        </div>
        <div className="fb-section">
          <div className="fb-section-title">安全性回報</div>
          <label className="row gap-8 fb-check"><input type="checkbox" className="switch" checked disabled readOnly />接受私密安全漏洞回報（CE 規定必須開啟：只有回報者與此軟體的擁有者、維護者看得到）</label>
          <label>另外的安全聯絡網址（https，選填）<input className="fb-input" value={f.contact} placeholder="https://…/security" onChange={(e) => set("contact", e.target.value)} /></label>
        </div>
        <div className="row"><span className="grow" /><Button kind="primary" disabled={!valid || busy} onClick={create}>{busy ? "建立中…" : "建立草稿"}</Button></div>
        <ErrorNote error={error} />
      </div>
    </Card>
  );
}

function SoftwareDetail({ id, me, withStepUp, onForget }: { id: string; me: AccountUser; withStepUp: WithStepUp; onForget: () => void }) {
  const [sw, setSw] = useState<SoftwareView | null>(null);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<"info" | "members" | "submit" | "board">("info");
  const load = useCallback(async () => {
    try {
      const r = await fb.call<{ software: SoftwareView }>("GET", swPath(id));
      setSw(r.software); setError(null);
    } catch (e) { setError(errText(e)); }
    fb.call<{ software: { maintainers: Member[] } }>("GET", `/v1/ce/software/${encodeURIComponent(id)}`)
      .then((r) => setMembers(r.software.maintainers)).catch(() => setMembers(null));
  }, [id]);
  useEffect(() => { load(); }, [load]);
  const myRole = members?.find((m) => m.user_id === me.user_id)?.role ?? null;

  if (!sw) {
    return (
      <div className="mt-16">
        <ErrorNote error={error} />
        {error && <Button small kind="ghost" onClick={onForget}>從清單移除 {id}</Button>}
        {!error && <div className="muted">載入中…</div>}
      </div>
    );
  }
  return (
    <div className="mt-16">
      <div className="row gap-8 wrap">
        <b>{sw.name}</b><span className="mono muted small">{sw.id}</span>
        <Badge tone={sw.status === "listed" ? "ok" : "neutral"}>{STATUS_LABEL[sw.status] ?? sw.status}</Badge>
        {sw.ownership.verified ? <Badge tone="ok">擁有權已驗證（{sw.ownership.method === "github" ? "GitHub" : "owner 檔案"}）</Badge> : <Badge tone="warn">擁有權未驗證</Badge>}
        {myRole && <Badge tone="gold">我的角色：{MEMBER_ROLE_LABEL[myRole] ?? myRole}</Badge>}
        <span className="grow" />
        <Button small kind="ghost" icon="refresh" onClick={load}>重新整理</Button>
      </div>
      <div className="row gap-8 wrap category-tabs mt-8">
        {([["info", "資料與擁有權"], ["members", "成員"], ["submit", "提交版本"], ["board", "反饋"]] as const).map(([k, label]) => (
          <button key={k} className={`chip category-tab${section === k ? " active" : ""}`} onClick={() => setSection(k)}>{label}</button>
        ))}
      </div>
      {section === "info" && <SoftwareInfo sw={sw} onChanged={load} />}
      {section === "members" && <Members sw={sw} members={members} me={me} withStepUp={withStepUp} onChanged={load} />}
      {section === "submit" && <SubmitVersion sw={sw} withStepUp={withStepUp} />}
      {section === "board" && <SoftwareBoard sw={sw} me={me} myRole={myRole} />}
    </div>
  );
}

function SoftwareInfo({ sw, onChanged }: { sw: SoftwareView; onChanged: () => void }) {
  const { toast } = useStore();
  const flow = useGitHubDeviceFlow();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ownerJson = JSON.stringify(sw.ownership.file.content, null, 2);
  const verifyFile = async () => {
    setBusy(true); setError(null);
    try { await fb.call("POST", `${swPath(sw.id)}/verify/file`, undefined, {}); toast("ok", "已透過 owner 檔案驗證擁有權"); onChanged(); }
    catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  const verifyGitHub = async () => {
    setError(null);
    try { await flow.run(`${swPath(sw.id)}/verify/github`); toast("ok", "已透過 GitHub 驗證擁有權"); onChanged(); }
    catch (e) { setError(errText(e)); }
  };
  return (
    <div className="acct-grid">
      <Card title="軟體資料" icon="apps">
        <div className="fb-env small">
          <span>類型</span><span>{KIND_LABEL[sw.kind] ?? sw.kind}</span>
          <span>儲存庫</span><span className="mono">{sw.repo}</span>
          <span>授權</span><span className="mono">{sw.license}</span>
          <span>首頁</span><span className="mono">{sw.homepage ?? "—"}</span>
          <span>介紹</span><span>{sw.tagline}</span>
          <span>反饋管道</span><span>{sw.feedback.mode === "cyw" ? "CYW 反饋中心" : `${sw.feedback.mode}：${sw.feedback.url ?? ""}`}</span>
          <span>自訂類別</span><span>{sw.categories.length ? sw.categories.map((c) => `${c.label}（${c.id}）`).join("、") : "使用預設類別"}</span>
          <span>私密安全回報</span><span>{sw.security.private_reports ? "接受" : "不接受"}{sw.security.contact_url ? ` · ${sw.security.contact_url}` : ""}</span>
          <span>建立 / 更新</span><span>{when(sw.created_at)} / {when(sw.updated_at)}</span>
        </div>
        <pre className="notes fb-text">{sw.description}</pre>
      </Card>
      <Card title="儲存庫擁有權驗證" icon="shield" actions={sw.ownership.verified ? <Badge tone="ok">已驗證 {when(sw.ownership.verified_at)}</Badge> : <Badge tone="warn">未驗證</Badge>}>
        <div className="muted small">擁有權、帳號驗證與發布簽章是三份獨立的紀錄。提交版本前必須先證明你能管理 <span className="mono">{sw.repo}</span>。擇一即可：</div>
        <div className="fb-section mt-8">
          <div className="fb-section-title">方法一：GitHub（需要先在帳號頁連結 GitHub，且對儲存庫有 admin 或 maintain 權限）</div>
          <div className="row"><span className="grow" /><Button small icon="github" disabled={flow.active} onClick={verifyGitHub}>以 GitHub 驗證</Button></div>
          {flow.element}
        </div>
        <div className="fb-section mt-8">
          <div className="fb-section-title">方法二：在預設分支加入 <span className="mono">{sw.ownership.file.path}</span>，內容必須完全是：</div>
          <pre className="notes mono acct-codes">{ownerJson}</pre>
          <div className="row"><span className="muted small grow">推送到預設分支後再按驗證。</span><Button small disabled={busy} onClick={verifyFile}>驗證 owner 檔案</Button></div>
        </div>
        <ErrorNote error={error} />
      </Card>
    </div>
  );
}

function Members({ sw, members, me, withStepUp, onChanged }: { sw: SoftwareView; members: Member[] | null; me: AccountUser; withStepUp: WithStepUp; onChanged: () => void }) {
  const { toast } = useStore();
  const [uid, setUid] = useState("");
  const [role, setRole] = useState<string>("maintainer");
  const [error, setError] = useState<string | null>(null);
  const put = async (userId: string, r: string): Promise<boolean> => {
    setError(null);
    try {
      await withStepUp(() => fb.call("PUT", `${swPath(sw.id)}/members/${encodeURIComponent(userId)}`, undefined, { role: r }, true));
      toast("ok", `已設定成員角色：${MEMBER_ROLE_LABEL[r] ?? r}`);
      onChanged();
      return true;
    } catch (e) { setError(showError(e)); return false; }
  };
  const remove = async (userId: string) => {
    setError(null);
    try { await withStepUp(() => fb.call("DELETE", `${swPath(sw.id)}/members/${encodeURIComponent(userId)}`, undefined, undefined, true)); toast("ok", "已移除成員"); onChanged(); }
    catch (e) { setError(showError(e)); }
  };
  return (
    <Card title="成員" icon="user">
      <div className="muted small">只有擁有者可以新增、移除成員或變更角色（需要再次確認密碼）。擁有者與維護者可以提交版本並處理反饋；分類員可以處理反饋。</div>
      {members === null && <div className="muted small mt-8">無法取得成員清單。</div>}
      {members && (
        <div className="list mt-8">
          {members.map((m, i) => (
            <StaggerItem key={m.user_id} index={Math.min(i, 8)} className="list-row acct-row">
              <div className="grow">
                <div>{m.nickname}{m.user_id === me.user_id && <> <Badge tone="gold">我</Badge></>}</div>
                <div className="muted small mono">{m.user_id}</div>
              </div>
              <select value={m.role} onChange={(e) => put(m.user_id, e.target.value)} aria-label="角色">
                {MEMBER_ROLES.map((r) => <option key={r} value={r}>{MEMBER_ROLE_LABEL[r]}</option>)}
              </select>
              <Button small kind="ghost" icon="trash" onClick={() => remove(m.user_id)}>移除</Button>
            </StaggerItem>
          ))}
        </div>
      )}
      <div className="row gap-8 wrap mt-8">
        <input className="fb-input fb-inline mono" value={uid} placeholder="成員的使用者 ID" maxLength={64} onChange={(e) => setUid(e.target.value.trim())} />
        <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="新成員角色">{MEMBER_ROLES.map((r) => <option key={r} value={r}>{MEMBER_ROLE_LABEL[r]}</option>)}</select>
        <Button small kind="primary" disabled={!uid} onClick={() => put(uid, role).then((ok) => { if (ok) setUid(""); })}>新增成員</Button>
      </div>
      <div className="muted small mt-4">對方可以在帳號頁的「個人資料」看到自己的使用者 ID；對方必須已驗證電子郵件。</div>
      <ErrorNote error={error} />
    </Card>
  );
}

const emptyAsset = (): Asset => ({ platform: "windows-x86_64", name: "", sha256: "", kind: "portable", launch: "", signature: "" });

function SubmitVersion({ sw, withStepUp }: { sw: SoftwareView; withStepUp: WithStepUp }) {
  const { toast } = useStore();
  const [kind, setKind] = useState<"listing" | "update">(sw.status === "listed" ? "update" : "listing");
  const [version, setVersion] = useState("");
  const [tag, setTag] = useState("");
  const [assets, setAssets] = useState<Asset[]>([emptyAsset()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ id: string; status: string; version: string; key_id: string } | null>(null);
  const setA = (i: number, k: keyof Asset, v: string) => setAssets((cur) => cur.map((a, j) => (j === i ? { ...a, [k]: v } : a)));
  const valid = version.trim() && tag.trim() && assets.length > 0 && assets.every((a) => a.name.trim() && /^[0-9a-fA-F]{64}$/.test(a.sha256.trim()) && a.signature.trim().endsWith(".minisig"));
  const submit = async () => {
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await withStepUp(() => fb.call<{ submission: { id: string; status: string; version: string; key_id: string } }>("POST", `${swPath(sw.id)}/submissions`, undefined, {
        kind, version: version.trim(), tag: tag.trim(),
        assets: assets.map((a) => ({ platform: a.platform, name: a.name.trim(), sha256: a.sha256.trim().toLowerCase(), kind: a.kind, launch: a.launch?.trim() || null, signature: a.signature.trim() })),
      }, true));
      setResult(r.submission);
      toast("info", `已提交 ${r.submission.version}，等待 CE 審核`);
    } catch (e) { setError(showError(e)); } finally { setBusy(false); }
  };
  return (
    <Card title="提交版本" icon="upload">
      <div className="fb-form">
        <div className="muted small">伺服器會讀取 GitHub Release <span className="mono">{sw.repo}</span>，確認每個檔案都存在、GitHub 摘要等於你填的 SHA-256，且 .minisig 由你<b>已核准</b>的金鑰簽署，然後才進入人工審核。需要再次確認密碼。</div>
        <div className="fb-form-row">
          <label>提交類型
            <select value={kind} onChange={(e) => setKind(e.target.value as "listing" | "update")}>
              <option value="listing">首次上架（listing）</option><option value="update">版本更新（update）</option>
            </select>
          </label>
          <div className="fb-form-row">
            <label>版本<input className="fb-input mono" value={version} maxLength={64} placeholder="1.2.0" onChange={(e) => setVersion(e.target.value)} /></label>
            <label>Git 標籤<input className="fb-input mono" value={tag} maxLength={100} placeholder="v1.2.0" onChange={(e) => setTag(e.target.value)} /></label>
          </div>
        </div>
        <div className="fb-section">
          <div className="fb-section-title">檔案（{assets.length}/20）</div>
          {assets.map((a, i) => (
            <div key={i} className="card dev-asset">
              <div className="dev-asset-grid">
                <label>平台<select value={a.platform} onChange={(e) => setA(i, "platform", e.target.value)}>{PLATFORMS.map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
                <label>類型<select value={a.kind} onChange={(e) => setA(i, "kind", e.target.value)}>{ASSET_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
                <label>檔名<input className="fb-input mono" value={a.name} maxLength={128} placeholder="Hello.exe" onChange={(e) => setA(i, "name", e.target.value)} /></label>
                <label>簽章檔名<input className="fb-input mono" value={a.signature} maxLength={140} placeholder="Hello.exe.minisig" onChange={(e) => setA(i, "signature", e.target.value)} /></label>
                <label className="span-2">SHA-256<input className="fb-input mono" value={a.sha256} maxLength={64} onChange={(e) => setA(i, "sha256", e.target.value)} /></label>
                <label className="span-2">啟動路徑（壓縮檔內的相對路徑，選填）<input className="fb-input mono" value={a.launch ?? ""} maxLength={200} onChange={(e) => setA(i, "launch", e.target.value)} /></label>
              </div>
              {a.sha256 && !/^[0-9a-fA-F]{64}$/.test(a.sha256.trim()) && <div className="danger small">SHA-256 必須是 64 個十六進位字元。</div>}
              {assets.length > 1 && <div className="row"><span className="grow" /><Button small kind="ghost" icon="trash" onClick={() => setAssets((cur) => cur.filter((_, j) => j !== i))}>移除此檔案</Button></div>}
            </div>
          ))}
          <div className="row"><Button small icon="apps" disabled={assets.length >= 20} onClick={() => setAssets((cur) => [...cur, emptyAsset()])}>加入檔案</Button></div>
        </div>
        <div className="row"><span className="grow" /><Button kind="primary" disabled={!valid || busy} onClick={submit}>{busy ? "驗證並提交中…" : "提交審核"}</Button></div>
        {result && <div className="callout small">已提交 <span className="mono">{result.id}</span>：版本 {result.version}，簽章金鑰 <span className="mono">{result.key_id}</span>，狀態 <Badge tone="gold">{STATUS_LABEL[result.status] ?? result.status}</Badge></div>}
        <ErrorNote error={error} />
        <div className="muted small">線上服務目前沒有「列出提交紀錄」的 API；審核結果會反映在軟體狀態與 CE 索引中。</div>
      </div>
    </Card>
  );
}

function SoftwareBoard({ sw, me, myRole }: { sw: SoftwareView; me: AccountUser; myRole: string | null }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const user = useMemo(() => toFbUser(me), [me]);
  const products = useMemo(() => [{ id: sw.id, name: sw.name, installed: null }], [sw.id, sw.name]);
  const productName = useCallback(() => sw.name, [sw.name]);
  const access = { staff: myRole !== null, maintainer: myRole === "owner" || myRole === "maintainer" };
  if (sw.feedback.mode !== "cyw") {
    return <div className="callout small mt-8">此軟體的反饋管道設定為 {sw.feedback.mode}（<span className="mono">{sw.feedback.url}</span>），使用者不會透過 CYW 回報。</div>;
  }
  return (
    <>
      {sw.status !== "listed" && <div className="callout small mt-8">軟體尚未上架；上架後使用者才能在反饋中心回報。</div>}
      <FeedbackList key={reload} mine={false} signedIn products={products} productName={productName} onOpen={setOpenId} fixedProduct={sw.id} />
      <AnimatePresence>
        {openId && <FeedbackDetail key={openId} id={openId} user={user} productName={productName} access={access} onClose={() => { setOpenId(null); setReload((n) => n + 1); }} />}
      </AnimatePresence>
    </>
  );
}

// ------------------------------------------------------------------ review (ce_reviewer) ----

function ReviewQueue({ withStepUp }: { withStepUp: WithStepUp }) {
  const { toast } = useStore();
  const [data, setData] = useState<{ submissions: QueueSubmission[]; keys: QueueKey[] } | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    fb.call<{ submissions: QueueSubmission[]; keys: QueueKey[] }>("GET", "/v1/review/queue").then((d) => { setData(d); setError(null); }).catch((e) => setError(errText(e)));
  }, []);
  useEffect(load, [load]);
  const decide = async (id: string, path: string, body: Record<string, unknown>, ok: string) => {
    setBusy(id); setError(null);
    try { await withStepUp(() => fb.call("POST", path, undefined, body, true)); toast("ok", ok); load(); }
    catch (e) { setError(showError(e)); } finally { setBusy(null); }
  };
  return (
    <>
      <div className="row fb-filters"><span className="muted small grow">你不能審核自己或自己參與的軟體與金鑰；每個決定都需要再次確認密碼，並寫入稽核紀錄。</span><Button small kind="ghost" icon="refresh" onClick={load}>重新整理</Button></div>
      <ErrorNote error={error} />
      <div className="section-title"><Icon name="apps" />待審核的版本（{data?.submissions.length ?? 0}）</div>
      {data && data.submissions.length === 0 && <Empty icon="check" title="沒有待審核的版本" />}
      {data?.submissions.map((s, i) => (
        <StaggerItem key={s.id} index={Math.min(i, 8)} className="card acct-card">
          <div className="row gap-8 wrap">
            <b>{s.name}</b><span className="mono muted small">{s.software_id}</span>
            <Badge>{s.kind === "listing" ? "首次上架" : "版本更新"}</Badge><Badge tone="gold">{s.version}</Badge>
            <span className="grow" /><span className="muted small">{when(s.created_at)}</span>
          </div>
          <div className="fb-env small mt-8">
            <span>儲存庫 / 標籤</span><span className="mono">{s.repo} @ {s.tag}</span>
            <span>簽章金鑰</span><span className="mono">{s.key_id}</span>
          </div>
          <div className="dev-assets mt-8">
            {(s.assets ?? []).map((a) => (
              <div key={a.name} className="small fb-file">
                <div className="row gap-6 wrap"><Badge>{a.platform}</Badge><Badge>{a.kind}</Badge><b className="mono">{a.name}</b><span className="muted mono">{a.signature}</span></div>
                <div className="mono muted">SHA-256 {a.sha256}</div>
              </div>
            ))}
          </div>
          <textarea className="fb-input fb-textarea small-area mt-8" value={notes[s.id] ?? ""} maxLength={2000} placeholder="審核備註（會提供給開發者）"
            onChange={(e) => setNotes((n) => ({ ...n, [s.id]: e.target.value }))} />
          <div className="row gap-8 mt-8"><span className="grow" />
            <Button small kind="danger" disabled={busy === s.id} onClick={() => decide(s.id, `/v1/review/submissions/${encodeURIComponent(s.id)}`, { decision: "reject", notes: notes[s.id] || undefined }, `已退回 ${s.name} ${s.version}`)}>退回</Button>
            <Button small kind="primary" disabled={busy === s.id} onClick={() => decide(s.id, `/v1/review/submissions/${encodeURIComponent(s.id)}`, { decision: "approve", notes: notes[s.id] || undefined }, `已核准 ${s.name} ${s.version}，CE 索引已更新`)}>核准</Button>
          </div>
        </StaggerItem>
      ))}
      <div className="section-title"><Icon name="key" />待審核的簽章金鑰（{data?.keys.length ?? 0}）</div>
      {data && data.keys.length === 0 && <Empty icon="key" title="沒有待審核的金鑰" />}
      {data?.keys.map((k, i) => (
        <StaggerItem key={k.id} index={Math.min(i, 8)} className="card acct-card">
          <div className="row gap-8 wrap">
            <b className="mono">{k.namespace}</b><Badge tone="gold">{k.key_id}</Badge>
            {k.replaces ? <Badge tone="warn">取代已核准的 {k.replaces}</Badge> : <Badge>第一把金鑰</Badge>}
            <span className="grow" /><span className="muted small">{when(k.created_at)}</span>
          </div>
          <pre className="notes mono acct-codes">{k.public_key}</pre>
          <div className="row gap-8"><span className="muted small grow">請透過開發者的公開管道（例如儲存庫）確認這把公開金鑰屬於本人。</span>
            <Button small kind="danger" disabled={busy === k.id} onClick={() => decide(k.id, `/v1/review/keys/${encodeURIComponent(k.developer_id)}`, { decision: "reject" }, `已退回 ${k.namespace} 的金鑰`)}>退回</Button>
            <Button small kind="primary" disabled={busy === k.id} onClick={() => decide(k.id, `/v1/review/keys/${encodeURIComponent(k.developer_id)}`, { decision: "approve" }, `已核准 ${k.namespace} 的金鑰 ${k.key_id}`)}>核准</Button>
          </div>
        </StaggerItem>
      ))}
    </>
  );
}
