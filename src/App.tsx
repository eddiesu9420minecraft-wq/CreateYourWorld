import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ACTIVE_STATES, ARCH_LABEL, OS_LABEL, api, errText, fb, type Mode } from "./api";
import { PikaraLogo, RevealOverlay } from "@pikara/splash";
import { MAIN_BACKGROUND, splashBridge, transport } from "./splash";
import { StoreProvider, useStore } from "./store";
import { AnimatePresence, MotionProvider, MotionToast, PageTransition, SPRING, motion, useMotionOff } from "./motion";
import { Icon } from "./components/Icon";
import { ProductDetail } from "./components/Product";
import { AllAppsPage, HomePage, InstalledPage, UpdatesPage } from "./pages/AppsPages";
import { VersionsPage } from "./pages/VersionsPage";
import { DownloadsPage, RuntimePage, SettingsPage } from "./pages/SystemPages";
import { FeedbackPage, type ComposeIntent } from "./pages/FeedbackPage";
import { AccountPage } from "./pages/AccountPage";
import { PrivacyCenter } from "./pages/PrivacyCenter";
import { DeveloperPage } from "./pages/DeveloperPage";
import { CommunityTermsModal, ceMissing } from "./pages/CommunityTerms";
import { useAccountStatus } from "./pages/online";
import type { LegalDoc } from "./api";

export type Page = "home" | "apps" | "installed" | "updates" | "downloads" | "runtime" | "feedback" | "account" | "legal" | "developer" | "settings" | "versions";

const NAV: { id: Page; label: string; icon: string; ceOnly?: boolean }[] = [
  { id: "home", label: "首頁", icon: "home" },
  { id: "apps", label: "所有應用程式", icon: "apps" },
  { id: "installed", label: "已安裝應用程式", icon: "installed" },
  { id: "updates", label: "更新管理", icon: "updates" },
  { id: "downloads", label: "下載管理", icon: "downloads" },
  { id: "runtime", label: "共用運行環境", icon: "runtime" },
  { id: "feedback", label: "反饋中心", icon: "feedback" },
  { id: "developer", label: "開發者中心", icon: "code", ceOnly: true },
  { id: "account", label: "帳號", icon: "user" },
  { id: "legal", label: "法律與隱私", icon: "legal" },
];

function Shell() {
  const { settings } = useStore();
  return (
    <MotionProvider mode={settings?.uiMotion ?? "system"}>
      <ShellInner />
    </MotionProvider>
  );
}

function ShellInner() {
  const { products, jobs, info, loading, refresh, toasts, dismissToast, toast, settings } = useStore();
  const ce = settings?.mode === "ce";
  const { status: acct, reload: reloadAccount } = useAccountStatus();
  const [intent, setIntent] = useState<ComposeIntent | null>(null);
  const clearIntent = useCallback(() => setIntent(null), []);
  const [unread, setUnread] = useState(0);
  const seen = useRef(new Set<string>());
  // background check (Rust, every 10 min while signed in): unread replies / status changes / released fixes
  useEffect(() => {
    const un = fb.onNotifications((n) => {
      setUnread(n.unread);
      for (const item of n.items) {
        if (!item.read && !seen.current.has(item.id)) {
          seen.current.add(item.id);
          if (item.kind === "released") toast("ok", item.title);
        }
      }
    });
    return () => { un.then((f) => f()); };
  }, [toast]);
  const indicator = useMotionOff() ? { duration: 0 } : SPRING;
  const [page, setPage] = useState<Page>("home");
  const [query, setQuery] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);
  const detail = products.find((p) => p.id === detailId) ?? null;

  const counts: Partial<Record<Page, number>> = {
    updates: products.filter((p) => p.update).length,
    downloads: jobs.filter((j) => ACTIVE_STATES.includes(j.state)).length,
    installed: products.filter((p) => p.installed).length,
    feedback: unread,
  };

  const go = useCallback((p: Page) => setPage(p), []);
  // a product's versions page (opened from cards, details and the installed list); "back" returns to where it came from
  const [versionsId, setVersionsId] = useState<string | null>(null);
  const [versionsFrom, setVersionsFrom] = useState<Page>("apps");
  const pageRef = useRef(page);
  pageRef.current = page;
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (pageRef.current !== "versions") setVersionsFrom(pageRef.current);
      setDetailId(null);
      setVersionsId(id);
      setPage("versions");
    };
    window.addEventListener("cyw:versions", on);
    return () => window.removeEventListener("cyw:versions", on);
  }, []);
  // other pages (e.g. Settings → Privacy Center) ask to navigate
  useEffect(() => {
    const on = (e: Event) => setPage((e as CustomEvent<Page>).detail);
    window.addEventListener("cyw:navigate", on);
    return () => window.removeEventListener("cyw:navigate", on);
  }, []);
  // account://changed is handled by useAccountStatus; profile edits refresh the chip on navigation
  useEffect(() => { reloadAccount(); }, [page, reloadAccount]);
  // the Developer Center exists only in CE mode
  useEffect(() => { if (!ce && page === "developer") setPage("home"); }, [ce, page]);
  const report = useCallback((i: ComposeIntent) => { setIntent(i); setPage("feedback"); }, []);
  // A product app asked CYW to open its feedback (`create-your-world --open-feedback <ProductId>`, validated in
  // Rust against compiled-in official products). Official products report to the official board, so the
  // official catalog is shown; nothing is sent until the user previews and confirms.
  const notify = toast;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => {
    const open = async (o: { product: string; name: string }) => {
      if (settingsRef.current?.mode === "ce") { await api.setMode("official").catch(() => {}); notify("info", "已切換到官方模式以回報官方軟體"); }
      report({ visibility: "public", product: o.product });
      notify("info", `回報 ${o.name} 的問題：上傳前會先讓你預覽並確認`);
    };
    const un = listen<{ product: string; name: string }>("cyw://open-feedback", (e) => { void open(e.payload); });
    return () => { un.then((f) => f()); };
  }, [report, notify]);
  // The request this process was started with is taken only once settings have loaded: the shell re-mounts
  // while they load, and a request handled by the discarded mount would be lost.
  const settingsLoaded = !!settings;
  useEffect(() => {
    if (!settingsLoaded) return;
    invoke<{ product: string; name: string } | null>("take_open_feedback").then((o) => {
      if (!o) return;
      if (settingsRef.current?.mode === "ce") void api.setMode("official").catch(() => {});
      report({ visibility: "public", product: o.product });
      notify("info", `回報 ${o.name} 的問題：上傳前會先讓你預覽並確認`);
    }).catch(() => {});
  }, [settingsLoaded, report, notify]);
  const search = (q: string) => {
    setQuery(q);
    if (q && page !== "apps" && page !== "installed") setPage("apps");
  };

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <PikaraLogo size={30} />
          <div>
            <div className="brand-name">Create Your World.</div>
            <div className="brand-tag">Free Forever.</div>
          </div>
        </div>
        <nav>
          {NAV.filter((n) => !n.ceOnly || ce).map((n) => (
            <button key={n.id} className={`nav-item${page === n.id ? " active" : ""}`} onClick={() => go(n.id)}>
              {page === n.id && <motion.span layoutId="nav-indicator" className="nav-indicator" transition={indicator} />}
              <Icon name={n.icon} />
              <span>{n.label}</span>
              {!!counts[n.id] && <span className={`nav-count${n.id === "updates" || n.id === "feedback" ? " gold" : ""}`}>{counts[n.id]}</span>}
            </button>
          ))}
        </nav>
        <div className="grow" />
        <button className={`nav-item${page === "settings" ? " active" : ""}`} onClick={() => go("settings")}>
          {page === "settings" && <motion.span layoutId="nav-indicator" className="nav-indicator" transition={indicator} />}
          <Icon name="settings" />
          <span>設定</span>
        </button>
        <div className="sidebar-foot">— by pikara™</div>
      </aside>

      <div className="content">
        <header className="topbar">
          <div className="search">
            <Icon name="search" size={16} />
            <input placeholder="搜尋 Pikara 應用程式" value={query} onChange={(e) => search(e.target.value)} />
          </div>
          <div className="grow" />
          <ModeSwitch />
          <button className={`chip small acct-chip${page === "account" ? " active" : ""}`} onClick={() => go("account")} title="CYW 帳號（只用於線上服務）">
            <Icon name="user" size={14} />
            <span>{acct?.signedIn && acct.user ? acct.user.nickname : "登入"}</span>
          </button>
          {info && (
            <span className="chip small">{OS_LABEL[info.platform.os] ?? info.platform.os} · {ARCH_LABEL[info.platform.arch] ?? info.platform.arch}{info.platform.rosetta ? "（Rosetta）" : ""}</span>
          )}
          <button className="icon-btn" title="重新整理版本資訊" disabled={loading} onClick={() => refresh(true)}>
            <Icon name="refresh" className={loading ? "spin" : undefined} />
          </button>
        </header>
        <main className="scroll">
          <PageTransition id={page}>
            {page === "home" && <HomePage go={go} onOpen={setDetailId} />}
            {page === "apps" && <AllAppsPage query={query} onOpen={setDetailId} />}
            {page === "installed" && <InstalledPage query={query} onOpen={setDetailId} />}
            {page === "updates" && <UpdatesPage onOpen={setDetailId} />}
            {page === "downloads" && <DownloadsPage />}
            {page === "runtime" && <RuntimePage />}
            {page === "feedback" && <FeedbackPage unread={unread} onUnread={setUnread} go={go} intent={intent} onIntentDone={clearIntent} />}
            {page === "account" && <AccountPage go={go} />}
            {page === "legal" && <PrivacyCenter go={go} report={report} />}
            {page === "developer" && ce && <DeveloperPage go={go} />}
            {page === "settings" && <SettingsPage />}
            {page === "versions" && versionsId && <VersionsPage key={versionsId} productId={versionsId} onBack={() => setPage(versionsFrom)} onDetails={setDetailId} />}
          </PageTransition>
        </main>
      </div>

      <AnimatePresence>{detail && <ProductDetail key={detail.id} p={detail} onClose={() => setDetailId(null)} />}</AnimatePresence>
      <div className="toasts">
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <MotionToast key={t.id} className={`toast toast-${t.kind}`} onClick={() => dismissToast(t.id)}>{t.text}</MotionToast>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}

/**
 * Official / CE community mode. Only changes what is shown by default; every package keeps its own source.
 * The first switch to CE asks for the community guidelines (own unticked checkbox); cancelling stays official.
 */
function ModeSwitch() {
  const { settings, toast } = useStore();
  const [busy, setBusy] = useState(false);
  const [gate, setGate] = useState<LegalDoc[] | null>(null);
  const mode: Mode = settings?.mode ?? "official";
  // Fence: CE needs the online service and the CE root key in this build (neither ships in v0.2.0-alpha).
  // Still shown while already in CE mode (e.g. switched by `cyw mode ce`), so the user can switch back.
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => { api.ceStatus().then((s) => setAvailable(s.available)).catch(() => setAvailable(false)); }, []);
  const pick = async (m: Mode) => {
    if (m === mode || busy) return;
    setBusy(true);
    try {
      if (m === "ce") {
        const missing = await ceMissing("zh-TW");
        if (missing.length) { setGate(missing); return; }
      }
      await api.setMode(m);
      toast("info", m === "ce" ? "已切換到 CYW-CE 社群模式：顯示第三方作者發布的軟體" : "已切換到 Pikara 官方模式");
    } catch (e) { toast("error", errText(e)); } finally { setBusy(false); }
  };
  if (!available && mode !== "ce") return null;
  return (
    <>
    <AnimatePresence>
      {gate && <CommunityTermsModal key="ce-terms" initial={gate} onDone={(switched) => {
        setGate(null);
        if (switched) toast("info", "已切換到 CYW-CE 社群模式：顯示第三方作者發布的軟體");
      }} />}
    </AnimatePresence>
    <div className="mode-switch" role="radiogroup" aria-label="軟體庫模式">
      <button role="radio" aria-checked={mode === "official"} className={mode === "official" ? "on" : ""} onClick={() => pick("official")}>官方</button>
      <button role="radio" aria-checked={mode === "ce"} className={mode === "ce" ? "on ce" : ""} disabled={!available} title={available ? undefined : "這個版本尚未啟用 CE"} onClick={() => pick("ce")}>社群 CE</button>
    </div>
    </>
  );
}

export function App() {
  const onFirstLoad = useCallback(() => { splashBridge.mainReady().catch(() => {}); }, []);
  return (
    <StoreProvider onFirstLoad={onFirstLoad}>
      <Shell />
      <RevealOverlay transport={transport} background={MAIN_BACKGROUND} />
    </StoreProvider>
  );
}
