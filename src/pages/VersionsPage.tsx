import { useCallback, useEffect, useMemo, useState } from "react";
import { api, localized, CHANNEL_LABEL, errText, formatBytes, formatDate, type Channel, type DataPolicy, type ProductVersions, type VersionView, type VerifySummary } from "../api";
import { useStore } from "../store";
import { ProductGlyph, Icon } from "../components/Icon";
import { OriginBadge } from "../components/Product";
import { Badge, Button, Empty, JobProgress, VerifyDetails, useConfirm } from "../components/ui";

const VERIFY_LABEL: Record<VerifySummary, [string, "ok" | "gold" | "warn" | "danger" | "neutral", string]> = {
  signed: ["已驗證簽章", "ok", "SHA-256 與發布簽章都通過"],
  checksum: ["已驗證 SHA-256", "gold", "SHA-256 通過；此產品尚未設定發布簽章公鑰"],
  unverified: ["未驗證", "warn", "這個版本沒有可比對的 SHA-256 或簽章紀錄（舊版 CYW 安裝的）"],
  failed: ["驗證失敗", "danger", "驗證紀錄有失敗項目：此版本不能啟動或設為預設"],
  "not-installed": ["安裝時驗證", "neutral", "下載後、安裝前會各自驗證 SHA-256 與簽章"],
};

const CHANNEL_TONE: Record<Channel, "ok" | "gold" | "warn" | "danger"> = { stable: "ok", beta: "gold", alpha: "warn", nightly: "danger" };
const FILTERS: ("all" | "installed" | Channel)[] = ["all", "installed", "stable", "beta", "alpha", "nightly"];

function filterLabel(f: (typeof FILTERS)[number]) {
  return f === "all" ? "全部" : f === "installed" ? "已安裝" : CHANNEL_LABEL[f];
}

/** Per-product version management: several versions side by side, default, rollback, per-version uninstall. */
export function VersionsPage({ productId, onBack, onDetails }: { productId: string; onBack: () => void; onDetails: (id: string) => void }) {
  const { run, toast, refresh, activeJobFor, jobs } = useStore();
  const { ask, element } = useConfirm();
  const [pv, setPv] = useState<ProductVersions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const [open, setOpen] = useState<string | null>(null);
  const job = activeJobFor(productId);

  const load = useCallback(async (force = false) => {
    try {
      setPv(await api.versions(productId, force));
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [productId]);
  useEffect(() => { void load(); }, [load]);
  // reload when a job of this product ends or another process changed the installed apps
  const jobKey = jobs.filter((j) => j.productId === productId).map((j) => `${j.id}:${j.state}`).join(",");
  useEffect(() => { void load(); }, [jobKey, load]);
  useEffect(() => {
    const un = api.onAppsChanged(() => { void load(); });
    return () => { un.then((f) => f()); };
  }, [load]);

  const list = useMemo(() => (pv?.versions ?? []).filter((v) => filter === "all" ? true : filter === "installed" ? v.installed : v.channel === filter), [pv, filter]);
  if (error && !pv) return <div className="page"><Button kind="ghost" icon="undo" onClick={onBack}>返回</Button><div className="callout warn mt-16">{error}</div></div>;
  if (!pv) return <div className="page"><div className="muted">載入版本資訊中…</div></div>;
  const p = pv.product;
  const installed = pv.versions.filter((v) => v.installed);
  const isCli = !!p.cli;

  const after = async () => { await load(); await refresh(false); };
  const install = async (v: VersionView, makeDefault: boolean) => {
    const r = await run(() => api.installVersion(p.id, v.tag, makeDefault));
    if (r?.switchedTo) toast("ok", `${p.name} 預設版本：${r.switchedTo}`);
    else if (r?.jobId) toast("info", `正在下載 ${p.name} ${v.tag}；完成後與其他版本並存${makeDefault ? "並設為預設" : ""}`);
    await after();
  };
  const setDefault = async (v: VersionView, pin: boolean) => {
    const t = await run(() => api.setDefaultVersion(p.id, v.tag, pin));
    if (t) toast("ok", `${p.name} 預設版本：${t}${pin ? "（已固定）" : "（跟隨更新）"}`);
    await after();
  };
  const rollback = async () => {
    const t = await run(() => api.rollback(p.id));
    if (t) toast("ok", `${p.name} 已回復至 ${t}（已固定為預設）`);
    await after();
  };
  const remove = async (v: VersionView) => {
    const last = installed.length === 1;
    const ok = await ask(`解除安裝 ${p.name} ${v.tag}？`, (
      <>只刪除這個版本的安裝資料夾{v.dir ? <>（<span className="mono">{v.dir}</span>）</> : null}。
        {last ? "這是最後一個已安裝的版本，解除後產品會顯示為未安裝。" : "其他版本不受影響。"}
        軟體自己的使用者資料與各頻道的資料設定檔都會保留。{v.isDefault && !last ? "預設版本會改為同頻道最新的已安裝版本。" : ""}</>
    ), "解除安裝此版本", true);
    if (!ok) return;
    const r = await run(() => api.uninstallVersion(p.id, v.tag));
    if (r) toast("ok", `已解除安裝 ${p.name} ${v.tag}${r.newDefault ? `；新的預設版本：${r.newDefault}` : ""}`);
    await after();
  };
  const launch = async (v: VersionView, isolated = false) => {
    try {
      const s = await api.launchVersion(p.id, v.tag, isolated);
      toast("ok", `已開啟 ${p.name} ${s.version} · 資料：${s.data.profile}`);
      for (const n of s.data.notes) toast("info", n);
      await load();
    } catch (e) {
      const msg = errText(e);
      if (msg.includes("--data isolated") && v.installed) {
        const ok = await ask(`${p.name} ${v.tag} 與目前的資料不相容`, <>{msg}<br /><br />要改用這個版本專屬的獨立資料啟動嗎？既有資料不會被開啟或修改。</>, "以獨立資料開啟");
        if (ok) await launch(v, true);
      } else toast("error", msg);
    }
  };
  const setPolicy = async (policy: DataPolicy) => {
    await run(() => api.setDataPolicy(p.id, policy));
    await load();
  };

  return (
    <div className="page versions-page" data-product={p.id}>
      {element}
      <div className="row gap-8 mb-8"><Button kind="ghost" small icon="undo" onClick={onBack}>返回</Button></div>
      <div className="card versions-head">
        <div className="row gap-14 top">
          <ProductGlyph glyph={p.glyph} icon={p.icon} size={52} />
          <div className="grow">
            <div className="row gap-8 wrap">
              <h2 className="m-0">{p.name}</h2>
              <OriginBadge p={p} />
              {p.installed ? <Badge tone="ok">已安裝 {installed.length} 個版本</Badge> : <Badge>未安裝</Badge>}
            </div>
            <div className="muted small">{localized(p).tagline}</div>
            <div className="small mt-8">
              {pv.default ? <>預設啟動版本 <b className="mono">{pv.default}</b> · {pv.defaultPinned ? "已固定（更新會另外安裝，不改變預設）" : "跟隨更新"}</> : "尚未安裝任何版本"}
              <span className="muted"> · 更新頻道：{CHANNEL_LABEL[p.channel]}</span>
            </div>
          </div>
          <div className="row gap-8 wrap">
            {installed.length > 1 && <Button icon="undo" onClick={rollback} disabled={!!job} title="切換到預設版本之前的已安裝版本（同頻道優先）">回復上一版</Button>}
            <Button kind="ghost" icon="refresh" onClick={() => load(true)}>重新整理</Button>
            <Button kind="ghost" onClick={() => onDetails(p.id)}>詳細資料</Button>
          </div>
        </div>
        {job && <div className="mt-8"><JobProgress job={job} /></div>}
        {p.warning && <div className="callout warn small mt-8">{p.warning}</div>}
      </div>

      <div className="card small versions-data">
        <div className="row gap-8 wrap">
          <Icon name="shield" size={16} />
          <b className="grow">資料與相容性</b>
        </div>
        {p.dataSeparable ? (
          <>
            <label className="row gap-8 mt-8">
              <input type="checkbox" checked={!pv.policy.shareWithStable} onChange={(e) => setPolicy({ ...pv.policy, shareWithStable: !e.target.checked })} />
              Beta / Alpha / Nightly 使用與正式版分開的資料（建議）
            </label>
            <label className="row gap-8 mt-8">
              版本與資料格式不相容時
              <select value={pv.policy.onMismatch} onChange={(e) => setPolicy({ ...pv.policy, onMismatch: e.target.value as DataPolicy["onMismatch"] })}>
                <option value="refuse">拒絕啟動（由我決定）</option>
                <option value="isolate">自動改用該版本專屬的獨立資料</option>
              </select>
            </label>
          </>
        ) : (
          <div className="muted mt-8">{p.name} 無法由 CYW 指定資料位置：所有版本共用同一份資料；較舊的資料格式版本仍會被擋下，以免損壞較新的資料。</div>
        )}
        <div className="muted mt-8">
          每個版本有資料格式類別（發布說明宣告的 <span className="mono">cyw-data-schema</span>，否則依版本號：0.x 每個次版本、1.0 起每個主版本）。資料被較新格式開啟過後，較舊格式的版本不會再開啟同一份資料。
        </div>
        {pv.profiles.length > 0 && (
          <div className="mt-8">
            {pv.profiles.map((pr) => (
              <div key={pr.profile} className="row gap-8 small">
                <Badge>{pr.profile}</Badge>
                <span className="mono muted">{pr.highest}</span>
                <span className="muted">最後由 {pr.lastVersion} 開啟 · {formatDate(pr.lastUsed)}</span>
                <span className="muted mono grow">{pr.dir ?? "軟體預設位置"}</span>
              </div>
            ))}
          </div>
        )}
        <div className="muted mt-8">
          共用儲存：{pv.shared.blobs} 個大型檔案（{formatBytes(pv.shared.bytes)}）由所有版本共用，省下 {formatBytes(pv.shared.saved)}。AI 模型與執行環境的共用資料夾：<span className="mono">{pv.shared.modelsDir}</span>
        </div>
      </div>

      <div className="row gap-8 category-tabs" role="tablist" aria-label="版本篩選">
        {FILTERS.map((f) => (
          <button key={f} role="tab" aria-selected={filter === f} className={`chip category-tab${filter === f ? " active" : ""}`} onClick={() => setFilter(f)}>
            {filterLabel(f)}
            {f === "installed" ? ` ${installed.length}` : ""}
          </button>
        ))}
      </div>

      {list.length === 0 ? <Empty icon="layers" title="沒有符合的版本">{p.repo ? "此頻道沒有發布版本。" : "此產品仍在開發中，尚未建立發布版本。"}</Empty> : (
        <div className="card list versions-list">
          {list.map((v) => {
            const [vl, vt, vd] = VERIFY_LABEL[v.verify];
            const expanded = open === v.tag;
            return (
              <div key={v.tag} className={`list-block version-row${v.isDefault ? " is-default" : ""}`} data-tag={v.tag}>
                <div className="list-row">
                  <div className="grow">
                    <div className="row gap-8 wrap">
                      <b className="mono">{v.tag}</b>
                      <Badge tone={CHANNEL_TONE[v.channel]}>{CHANNEL_LABEL[v.channel]}</Badge>
                      {v.isDefault && <Badge tone="ok">預設{pv.defaultPinned ? " · 已固定" : ""}</Badge>}
                      {v.installed && !v.isDefault && <Badge>已安裝</Badge>}
                      {v.running && <Badge tone="gold">執行中</Badge>}
                      {v.releaseMissing && <Badge tone="warn">發布已下架</Badge>}
                      <span title={vd}><Badge tone={vt}>{vl}</Badge></span>
                    </div>
                    <div className="small muted">
                      {formatDate(v.publishedAt)} · {v.size > 0 ? formatBytes(v.size) : "大小不明"}
                      {!v.installed && !v.asset && " · 無此平台的檔案"}
                      {v.installed && v.installedAt ? ` · 安裝於 ${formatDate(v.installedAt)}` : ""}
                      {v.sharedBytes > 0 && ` · ${formatBytes(v.sharedBytes)} 與其他版本共用`}
                      {" · 資料 "}<span className="mono">{v.dataCompat}</span>
                      {v.dataProfile && <> → {v.dataProfile === "stable" ? "正式版資料" : `「${v.dataProfile}」獨立資料`}</>}
                    </div>
                    {v.dataProblem && <div className="small warn-text">{v.dataProblem}</div>}
                  </div>
                  <div className="row gap-6 wrap version-actions">
                    {v.installed && !isCli && <Button small kind={v.isDefault ? "primary" : "secondary"} icon="play" disabled={v.verify === "failed"} onClick={() => launch(v)}>開啟</Button>}
                    {v.installed && !v.isDefault && <Button small icon="star" disabled={!!job || v.verify === "failed"} onClick={() => setDefault(v, true)}>設為預設</Button>}
                    {v.installed && v.isDefault && pv.defaultPinned && <Button small kind="ghost" onClick={() => setDefault(v, false)} title="之後的更新會自動成為預設版本">跟隨更新</Button>}
                    {!v.installed && v.asset && <Button small disabled={!!job} onClick={() => install(v, false)} title="與已安裝的版本並存，不改變預設版本">安裝</Button>}
                    {!v.installed && v.asset && <Button small kind="ghost" disabled={!!job} onClick={() => install(v, true)}>安裝並設為預設</Button>}
                    <Button small kind="ghost" onClick={() => setOpen(expanded ? null : v.tag)}>{expanded ? "收合" : "更新說明與驗證"}</Button>
                    {v.installed && <Button small kind="ghost" icon="folder" onClick={() => run(() => api.openVersionFolder(p.id, v.tag))} title="開啟安裝位置" />}
                    {v.installed && <Button small kind="ghost" icon="trash" disabled={!!job || v.running} onClick={() => remove(v)} title={v.running ? "執行中，請先關閉" : "解除安裝此版本"} />}
                  </div>
                </div>
                {expanded && (
                  <div className="list-extra">
                    {v.notes.trim() ? <pre className="notes">{v.notes}</pre> : <div className="muted small">沒有更新說明。</div>}
                    {v.verification ? <VerifyDetails report={v.verification} /> : <div className="small muted">{vd}</div>}
                    {v.asset && <div className="small muted mono">{v.asset.name}{v.asset.digest ? ` · ${v.asset.digest}` : ""}</div>}
                    {v.dir && <div className="small muted mono">{v.dir}</div>}
                    {v.htmlUrl && <Button kind="ghost" small icon="github" onClick={() => run(() => api.openReleasePage(v.htmlUrl!))}>在 GitHub 上檢視</Button>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
