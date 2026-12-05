import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type Channel = "stable" | "beta" | "alpha" | "nightly";
export type InstallKind = "portable" | "nsis" | "dmg" | "app-tar" | "app-image" | "archive";
export type CheckStatus = "passed" | "failed" | "not-available" | "not-configured";

export interface Check { status: CheckStatus; detail: string }
export interface VerifyReport { sha256: string; githubDigest: Check; checksumFile: Check; signature: Check }

export interface SelectedAsset {
  name: string; size: number; url: string; digest: string | null; kind: InstallKind; launch: string | null;
}

export interface ReleaseView {
  tag: string; name: string; channel: Channel; publishedAt: string | null; htmlUrl: string; notes: string;
  asset: SelectedAsset | null;
}

export interface InstalledVersion {
  tag: string; dir: string; launch: string; kind: InstallKind; assetName: string; size: number;
  verification: VerifyReport; installedAt: number;
  channel: Channel | null; publishedAt: string | null; notes: string | null; keep: boolean; dataCompat: string | null;
}
/** `current` is the default launch version (historical name). */
export interface InstalledApp { productId: string; current: string; defaultPinned: boolean; versions: InstalledVersion[]; source: Source }

/** signed = SHA-256 + signature · checksum = SHA-256 only (no key configured) · unverified · failed · not-installed */
export type VerifySummary = "signed" | "checksum" | "unverified" | "failed" | "not-installed";

export interface VersionView {
  tag: string; name: string; channel: Channel; publishedAt: string | null; notes: string; htmlUrl: string | null;
  asset: SelectedAsset | null; size: number; installed: boolean; isDefault: boolean; installedAt: number | null;
  keptOnPurpose: boolean; running: boolean; dir: string | null; verification: VerifyReport | null; verify: VerifySummary;
  dataCompat: string; dataProfile: string | null; dataProblem: string | null; sharedBytes: number; releaseMissing: boolean;
}
export type OnMismatch = "refuse" | "isolate";
export interface DataPolicy { shareWithStable: boolean; onMismatch: OnMismatch }
export interface DataProfileView { profile: string; dir: string | null; highest: string; lastVersion: string; lastUsed: number }
export interface SharedStats { blobs: number; bytes: number; saved: number; modelsDir: string; runtimesDir: string }
export interface ProductVersions {
  product: ProductView; default: string | null; defaultPinned: boolean; versions: VersionView[];
  policy: DataPolicy; profiles: DataProfileView[]; shared: SharedStats;
}
export interface DataPlan { profile: string; dir: string | null; env: string | null; compat: string; separable: boolean; notes: string[] }
export interface Started { kind: "detached" | "exited"; pid?: number; code?: number; program: string; version: string; channel: Channel; data: DataPlan }
export interface VersionRemoved { product: string; removed: string; newDefault: string | null; productRemoved: boolean }

export type ProductStatus = "available" | "in-development" | "no-platform-build" | "offline";

export interface ProductView {
  id: string; name: string; tagline: string; description: string; glyph: string | null; repo: string | null;
  /** Official product icon bundled with CYW (see components/productIcons.ts). */
  icon: string | null;
  /** Name / tagline / description in other languages (`en`, `zh-CN`); the top-level texts are zh-TW. */
  i18n: Record<string, { name?: string | null; tagline?: string | null; description?: string | null }>;
  status: ProductStatus; channel: Channel; releases: ReleaseView[]; latest: ReleaseView | null;
  installed: InstalledApp | null; update: ReleaseView | null; warning: string | null;
  fetchedAt: number | null; source: string | null; signing: boolean;
  pendingUpdate: boolean; running: boolean;
  /** "app" (has a window) or "devtool" (developer tools). */
  category: "app" | "devtool";
  /** Command-line binary (e.g. runxc.exe) for developer tools. */
  cli: string | null; onPath: boolean; pathProblem: string | null;
  /** Official (Pikara) or CE community software — fixed per package, never derived from the mode. */
  origin: Source; ce: CeMeta | null;
  /** Default launch version, number of installed versions, whether prerelease data can be separated. */
  defaultVersion: string | null; installedCount: number; dataSeparable: boolean;
}

export type JobState = "queued" | "downloading" | "paused" | "verifying" | "installing" | "completed" | "failed" | "canceled";

export interface JobInfo {
  id: number; productId: string; productName: string; tag: string; purpose: "install" | "update";
  asset: SelectedAsset; sumsUrl: string | null; sigUrl: string | null; state: JobState;
  downloaded: number; total: number; speed: number; resumedFrom: number; error: string | null;
  verification: VerifyReport | null; createdAt: number; finishedAt: number | null;
  source: Source;
}

export interface InstallOutcome { jobId: number | null; switchedTo: string | null; deferred: boolean }

export type UpdateMode = "auto" | "notify" | "manual";
export type Mode = "official" | "ce";
export type Source = "official" | "ce";
export interface CeMeta {
  namespace: string; author: string; authorUserId: string; authorVerified: boolean; authorKeyId: string;
  license: string; homepage: string | null; feedbackMode: string; feedbackUrl: string | null; maintainers: string[];
}
export interface CeStatus { available: boolean; rootConfigured: boolean; loaded: boolean; sequence: number | null; packages: number; error: string | null; dropped: string[] }
export type UiMotion = "system" | "on" | "off";

export interface Settings {
  maxConcurrentDownloads: number; keepPreviousVersions: number; launchAfterInstall: boolean;
  defaultChannel: Channel; channels: Record<string, Channel>;
  selfUpdateMode: UpdateMode; appsUpdateMode: UpdateMode;
  uiMotion: UiMotion;
  mode: Mode; ceDownloadStats: boolean;
}

export interface SelfUpdateStatus {
  current: string;
  state: "idle" | "checking" | "up-to-date" | "available" | "downloading" | "ready" | "error" | "unsupported";
  latest: string | null; notes: string | null; error: string | null; securityAlert: boolean;
  checkedAt: number | null; jobId: number | null; unsupportedReason: string | null;
}

export interface NetworkStatus { ok: boolean; provider: string | null; addresses: string[]; error: string | null }

export interface Platform { os: string; arch: string; buildArch: string; rosetta: boolean }
export interface AppInfo {
  version: string; platform: Platform;
  paths: { data: string; cache: string; downloads: string; apps: string; runtimes: string };
}

export interface RateInfo { limit: number | null; remaining: number | null; reset: number | null; authenticated: boolean; lastStatus: number | null }
export interface ApiStatus { rate: RateInfo; tokenSource: string | null }

export interface Backend { id: "cuda" | "amd" | "metal" | "cpu"; name: string; available: boolean; detail: string }
export interface HardwareReport {
  os: string; arch: string; logicalCores: number; cpuFeatures: string[];
  gpus: { vendor: string; name: string; driver: string | null }[]; backends: Backend[]; recommended: string;
}

export const api = {
  appInfo: () => invoke<AppInfo>("app_info"),
  products: (force = false) => invoke<ProductView[]>("get_products", { force }),
  ceProducts: () => invoke<ProductView[]>("get_ce_products"),
  ceStatus: () => invoke<CeStatus>("ce_status"),
  ceRefresh: () => invoke<CeStatus>("ce_refresh"),
  setMode: (mode: Mode) => invoke<Settings>("set_mode", { mode }),
  onSettings: (cb: (s: Settings) => void): Promise<UnlistenFn> => listen<Settings>("settings://changed", (e) => cb(e.payload)),
  install: (productId: string, tag?: string) => invoke<InstallOutcome>("install_app", { productId, tag: tag ?? null }),
  launch: (productId: string) => invoke<void>("launch_app", { productId }),
  versions: (productId: string, force = false) => invoke<ProductVersions>("get_versions", { productId, force }),
  installVersion: (productId: string, tag: string, makeDefault: boolean) => invoke<InstallOutcome>("install_version", { productId, tag, makeDefault }),
  setDefaultVersion: (productId: string, tag: string, pin: boolean) => invoke<string>("set_default_version", { productId, tag, pin }),
  uninstallVersion: (productId: string, tag: string) => invoke<VersionRemoved>("uninstall_version", { productId, tag }),
  launchVersion: (productId: string, tag: string, isolated = false) => invoke<Started>("launch_version", { productId, tag, isolated }),
  setDataPolicy: (productId: string, policy: DataPolicy) => invoke<void>("set_data_policy", { productId, policy }),
  openVersionFolder: (productId: string, tag: string) => invoke<void>("open_version_folder", { productId, tag }),
  setOnPath: (productId: string, enabled: boolean) => invoke<string | null>("set_on_path", { productId, enabled }),
  uninstall: (productId: string) => invoke<void>("uninstall_app", { productId }),
  rollback: (productId: string) => invoke<string>("rollback_app", { productId }),
  openFolder: (productId: string) => invoke<void>("open_app_folder", { productId }),
  openDataDir: () => invoke<void>("open_data_dir"),
  openReleasePage: (url: string) => invoke<void>("open_release_page", { url }),
  jobs: () => invoke<JobInfo[]>("list_jobs"),
  pauseJob: (id: number) => invoke<void>("pause_job", { id }),
  resumeJob: (id: number) => invoke<void>("resume_job", { id }),
  cancelJob: (id: number) => invoke<void>("cancel_job", { id }),
  clearFinished: () => invoke<void>("clear_finished_jobs"),
  settings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<Settings>("save_settings", { settings }),
  setChannel: (productId: string, channel: Channel) => invoke<void>("set_channel", { productId, channel }),
  githubStatus: () => invoke<ApiStatus>("github_status"),
  clearApiCache: () => invoke<void>("clear_api_cache"),
  hardware: () => invoke<HardwareReport>("detect_hardware"),
  selfUpdateStatus: () => invoke<SelfUpdateStatus>("self_update_status"),
  /** CYW own update job: separate from product downloads (list_jobs). */
  selfUpdateJob: () => invoke<JobInfo | null>("self_update_job"),
  onSelfUpdateJob: (cb: (j: JobInfo) => void): Promise<UnlistenFn> => listen<JobInfo>("selfupdate://job", (e) => cb(e.payload)),
  checkSelfUpdate: () => invoke<SelfUpdateStatus>("check_self_update"),
  downloadSelfUpdate: () => invoke<number>("download_self_update"),
  applySelfUpdate: () => invoke<void>("apply_self_update"),
  networkStatus: () => invoke<NetworkStatus>("network_status"),
  onSelfUpdate: (cb: (s: SelfUpdateStatus) => void): Promise<UnlistenFn> => listen<SelfUpdateStatus>("selfupdate://status", (e) => cb(e.payload)),
  onJob: (cb: (j: JobInfo) => void): Promise<UnlistenFn> => listen<JobInfo>("downloads://job", (e) => cb(e.payload)),
  onAppsChanged: (cb: () => void): Promise<UnlistenFn> => listen("apps://changed", () => cb()),
};

export const ACTIVE_STATES: JobState[] = ["queued", "downloading", "paused", "verifying", "installing"];

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}

export function formatDate(iso: string | number | null): string {
  if (iso === null) return "—";
  const d = typeof iso === "number" ? new Date(iso * 1000) : new Date(iso);
  return d.toLocaleDateString("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit" });
}

export function errText(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e);
}

export const CHANNEL_LABEL: Record<Channel, string> = { stable: "Stable 穩定版", beta: "Beta 測試版", alpha: "Alpha 搶先版", nightly: "Nightly 每日建置" };
export const OS_LABEL: Record<string, string> = { windows: "Windows", macos: "macOS", linux: "Linux" };
export const ARCH_LABEL: Record<string, string> = { x86_64: "x64", aarch64: "ARM64" };

// ------------------------------------------------------------------ Feedback Center (docs/feedback/API.md) ----

export type FbCategory = "bug" | "feature" | "performance" | "compatibility" | "general";
export type FbStatus = "open" | "triaged" | "in_progress" | "fixed" | "released" | "closed";
export type FbResolution = "completed" | "duplicate" | "wont_fix" | "invalid" | "spam";
export type FbRole = "user" | "developer" | "maintainer";
export type TaskStatus = "todo" | "in_progress" | "in_review" | "done" | "wont_do";

/** Public view of an account (never email or IP). `login` = nickname. */
export interface FbUser { user_id?: string; login: string; nickname?: string; role: FbRole; avatar_url?: string | null }
export interface FbProduct { id: string; name: string; installed: string | null; origin?: Source }
export interface FbEnvironment { product_version: string | null; cyw_version: string; os: string; os_version: string | null; arch: string }
export interface FbSummary {
  id: string; number: number; product: string; category: string; title: string; status: FbStatus;
  board?: string; visibility?: FbVisibility;
  resolution: FbResolution | null; votes: number; comments: number; author: FbUser | null;
  created_at: number; updated_at: number; github: { repo: string; number: number; url: string } | null;
  fixed_in: string | null; my_vote: boolean;
}
export interface FbAttachment { id: string; filename: string; content_type: string; size: number; created_at: number }
export interface FbEvent { id: string; kind: string; actor: FbUser | null; from: string | null; to: string | null; note: string | null; created_at: number }
export interface FbFull extends FbSummary {
  body: string; environment: FbEnvironment | null; attachments: FbAttachment[]; events: FbEvent[];
  assignee: FbUser | null; labels: string[]; duplicate_of: string | null; subscribed: boolean;
}
export interface FbComment { id: string; author: FbUser | null; body: string; official: boolean; source: "cyw" | "github"; github_author: string | null; hidden: boolean; created_at: number }
export interface FbNotification { id: string; feedback_id: string; kind: "reply" | "status" | "released"; title: string; body: string; created_at: number; read: boolean }
export interface FbTask {
  id: string; feedback_id: string; feedback_number: number; product: string; repo: string; title: string; status: TaskStatus;
  assignee: FbUser | null; agent_allowed: boolean;
  source: { untrusted: true; handling: string; title: string; body: string; environment: FbEnvironment | null };
  analysis: { id: string; author: { kind: string; name: string }; summary: string; created_at: number }[];
  pull_requests: { url: string; repo: string; number: number; added_by: { kind: string; name: string }; created_at: number }[];
  created_by: FbUser | null; created_at: number; updated_at: number;
}
export type FbVisibility = "public" | "security";
export interface FbDraft {
  product: string; category: string; title: string; body: string;
  includeEnvironment: boolean; includeDiagnostics: boolean;
  attachments: { filename: string; dataBase64: string }[];
  /** "public" (default) or "security": private report, only the reporter + that board's maintainers. */
  visibility?: FbVisibility;
}
export interface FbAttachmentPreview {
  filename: string; contentType: string; size: number; sha256: string; metadataRemoved: number;
  redactions: Record<string, number>; text: string | null; dataUrl: string | null;
}
export interface FbPreview {
  id: string; sha256: string; endpoint: string; payload: Record<string, unknown>;
  redactions: Record<string, number>; attachments: FbAttachmentPreview[]; warnings: string[];
  /** Who receives it (fetched by the backend before the preview; part of the confirmed hash). */
  recipient: FbRecipient | null;
}
export interface FbSubmitResult { feedback: FbFull; serverRedactions: number; attachments: FbAttachment[]; attachmentErrors: string[] }

export const fb = {
  /** Software that can be reported on: official mode → Pikara software + CYW; CE mode → CE software. */
  products: (mode?: Mode) => invoke<FbProduct[]>("feedback_products", { mode: mode ?? null }),
  /** Who would receive a report about `product`, or the author's external tracker (then nothing is sent via CYW). */
  recipient: (product: string) => invoke<FbRecipientView>("feedback_recipient", { product }),
  prepare: (draft: FbDraft) => invoke<FbPreview>("feedback_prepare", { draft }),
  submit: (previewId: string, confirmedSha256: string) => invoke<FbSubmitResult>("feedback_submit", { previewId, confirmedSha256 }),
  discard: (previewId: string) => invoke<void>("feedback_discard", { previewId }),
  /** Generic online-service call. `stepUp` attaches the step-up token from `account.reauth` (the server decides). */
  call: <T,>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, query?: Record<string, string>, body?: unknown, stepUp = false) =>
    invoke<T>("feedback_api", { method, path, query: query ?? null, body: body ?? null, stepUp }),
  /** Opens an https link (external tracker, author page) in the browser. */
  openExternal: (url: string) => invoke<void>("open_external_link", { url }),
  attachment: (id: string) => invoke<{ contentType: string; dataBase64: string }>("feedback_attachment", { id }),
  onNotifications: (cb: (n: { items: FbNotification[]; unread: number }) => void): Promise<UnlistenFn> =>
    listen<{ items: FbNotification[]; unread: number }>("feedback://notifications", (e) => cb(e.payload)),
};

export const FB_CATEGORY: Record<FbCategory, string> = { bug: "Bug 回報", feature: "功能建議", performance: "效能問題", compatibility: "相容性問題", general: "一般反饋" };
export const FB_STATUS: Record<FbStatus, string> = { open: "待處理", triaged: "已確認", in_progress: "處理中", fixed: "已修復（待發布）", released: "已發布修復", closed: "已關閉" };
export const FB_RESOLUTION: Record<FbResolution, string> = { completed: "已完成", duplicate: "重複", wont_fix: "不修正", invalid: "無效", spam: "垃圾訊息" };
export const TASK_STATUS: Record<TaskStatus, string> = { todo: "待辦", in_progress: "進行中", in_review: "審核中", done: "完成", wont_do: "不處理" };
export const FB_REDACTION: Record<string, string> = {
  private_key: "私鑰", token: "Token／密碼", url_credentials: "網址內的帳密", email: "電子郵件", ip: "IP 位址",
  mac: "MAC 位址", user: "使用者名稱", host: "電腦名稱", path: "敏感路徑",
};
export const ROLE_RANK: Record<FbRole, number> = { user: 0, developer: 1, maintainer: 2 };

// ------------------------------------------------------------------ CYW account (docs/api/ACCOUNT_CE.md §1) ----

export interface FbRecipient { board: string; label: string; members: string[]; visibilityNote: string }
/** serde `tag = "kind"` with camelCase variants ("cyw" / "external"); compared case-insensitively. */
export type FbRecipientView =
  | { kind: "cyw" | "Cyw"; recipient: FbRecipient }
  | { kind: "external" | "External"; mode: string; url: string | null };
export const isExternalRecipient = (r: FbRecipientView): r is Extract<FbRecipientView, { mode: string }> => r.kind.toLowerCase() === "external";

export interface DeveloperView {
  developer_id: string; namespace: string; display_name: string;
  key: { approved: string | null; pending: string | null }; created_at: number;
}
/** Private view of the signed-in account (GET /v1/account/me). */
export interface AccountUser {
  user_id: string; nickname: string; email?: string; email_verified?: boolean; twofa?: boolean;
  roles?: string[]; badges?: string[]; avatar_url?: string | null; bio?: string | null; homepage?: string | null;
  developer?: DeveloperView | null; github?: { github_id: number; login: string } | null; created_at?: number;
}
export interface AccountStatus {
  configured: boolean; base: string | null; signedIn: boolean; user: AccountUser | null;
  storage: "keychain" | "memory"; error: string | null;
}
export type LoginResult = { kind: "signedIn" | "SignedIn"; user: AccountUser } | { kind: "mfaRequired" | "MfaRequired" };
export const isMfaRequired = (r: LoginResult) => r.kind.toLowerCase() === "mfarequired";
export type DevRole = "user" | "developer" | "maintainer" | "ce_reviewer";
export type HumanPurpose = "register" | "login" | "forgot";
export interface AccountDevice { id: string; name: string; platform: string; created_at: number; last_used_at: number; current: boolean }

export const account = {
  status: () => invoke<AccountStatus>("account_status"),
  /** Opens the backend's human-verification page in the system browser; returns its id. */
  humanStart: (purpose: HumanPurpose) => invoke<string>("account_human_start", { purpose }),
  humanPassed: (id: string) => invoke<boolean>("account_human_passed", { id }),
  register: (email: string, password: string, nickname: string, humanId: string, consents: ConsentInput[]) =>
    invoke<{ status?: string }>("account_register", { email, password, nickname, humanId, consents }),
  login: (email: string, password: string, humanId?: string | null) => invoke<LoginResult>("account_login", { email, password, humanId: humanId ?? null }),
  login2fa: (code: string | null, recoveryCode: string | null) => invoke<AccountUser>("account_login_2fa", { code, recoveryCode }),
  /** Local development backend only (http on loopback). */
  devSignIn: (login: string, role: DevRole) => invoke<AccountUser>("account_dev_sign_in", { login, role }),
  logout: () => invoke<void>("account_logout"),
  refreshMe: () => invoke<AccountUser>("account_refresh_me"),
  /** Step-up re-authentication (10 min, kept in memory by the core; the password is not kept). */
  reauth: (password: string, code?: string | null, recoveryCode?: string | null) => invoke<void>("account_reauth", { password, code: code ?? null, recoveryCode: recoveryCode ?? null }),
  stepUpValid: () => invoke<boolean>("account_step_up_valid"),
  /** Needs a valid step-up. */
  changePassword: (password: string) => invoke<void>("account_change_password", { password }),
  forgotPassword: (email: string, humanId: string) => invoke<void>("account_forgot_password", { email, humanId }),
  /** Saves all personal data the server holds into the Downloads folder; returns the file path. */
  exportData: () => invoke<string>("account_export"),
  /** Needs a valid step-up. */
  deleteAccount: () => invoke<{ deleted?: boolean }>("account_delete"),
  onChanged: (cb: () => void): Promise<UnlistenFn> => listen("account://changed", () => cb()),
};

/** Official account roles → the feedback role used on the official board. */
export function feedbackRole(u: AccountUser | null | undefined): FbRole {
  const r = u?.roles ?? [];
  return r.includes("official_maintainer") ? "maintainer" : r.includes("official_staff") ? "developer" : "user";
}
export function toFbUser(u: AccountUser | null | undefined): FbUser | null {
  return u ? { user_id: u.user_id, login: u.nickname, nickname: u.nickname, role: feedbackRole(u), avatar_url: u.avatar_url ?? null } : null;
}

// ------------------------------------------------------------------ legal & privacy (docs/api/ACCOUNT_CE.md §4) ----

export type LegalLanguage = "zh-TW" | "zh-CN" | "en";
export interface LegalDoc {
  doc: string; language: string; version: string; sha256: string;
  /** "draft" until the Owner publishes an effective version. */
  status: string; scope: string; text: string; origin: string;
}
export interface ConsentInput { doc: string; version: string; sha256: string; language: string; scope: string }
export interface ConsentRecord { doc: string; version: string; sha256: string; language: string; scope: string; status: string; accepted_at: number; method: string }

export const legal = {
  docs: (language: string) => invoke<LegalDoc[]>("legal_docs", { language }),
  history: () => invoke<LegalDoc[]>("legal_history"),
  missing: (required: string[], language: string) => invoke<LegalDoc[]>("legal_missing", { required, language }),
  /** Only after the user ticked each document's (initially unticked) checkbox. */
  accept: (inputs: ConsentInput[], required: string[], scope: string) => invoke<ConsentRecord[]>("legal_accept", { inputs, required, scope }),
  consents: () => invoke<ConsentRecord[]>("legal_consents"),
  withdraw: (doc: string) => invoke<number>("legal_withdraw", { doc }),
  inventory: () => invoke<string>("legal_inventory"),
  /** Returns how many new signed document versions were accepted. */
  checkUpdates: (scope: "official" | "ce") => invoke<number>("legal_check_updates", { scope }),
};

export const toConsentInput = (d: LegalDoc, scope: string): ConsentInput => ({ doc: d.doc, version: d.version, sha256: d.sha256, language: d.language, scope: d.scope || scope });

export const LEGAL_DOC_LABEL: Record<string, string> = {
  terms: "服務條款", privacy: "隱私權政策", community: "社群守則", developer: "開發者協議",
  publishing: "發布政策", security: "安全性政策", notices: "第三方授權聲明",
};
export const LEGAL_LANGS: LegalLanguage[] = ["zh-TW", "zh-CN", "en"];
export const LEGAL_LANG_LABEL: Record<LegalLanguage, string> = { "zh-TW": "繁體中文", "zh-CN": "简体中文", en: "English" };

/** HTTP 429 from the online service (the message carries Retry-After). Never retried automatically. */
export const isRateLimited = (e: unknown) => errText(e).includes("秒後再試");
/** The server asked for a fresh step-up (403 step_up_required). */
export const isStepUpRequired = (e: unknown) => errText(e).includes("step_up_required");
export const isLocalBase = (b: string | null | undefined) => !!b && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(b);

/** The product's texts in the system language (exact tag, then its language, else the zh-TW originals). */
export function localized(p: Pick<ProductView, "name" | "tagline" | "description" | "i18n">, lang: string = navigator.language || "zh-TW") {
  const keys = Object.keys(p.i18n || {});
  const base = lang.split(/[-_]/)[0].toLowerCase();
  const k = keys.find((x) => x.toLowerCase() === lang.toLowerCase()) ?? keys.find((x) => x.toLowerCase() === base);
  // Traditional Chinese locales keep the originals even though `zh` alone would match `zh-CN`
  const t = k && !/^zh-(tw|hk|mo|hant)/i.test(lang) ? p.i18n[k] : undefined;
  return { name: t?.name || p.name, tagline: t?.tagline || p.tagline, description: t?.description || p.description };
}
