// The core (download, verification, install, update, PATH) is shared with the `cyw` CLI.
use cyw_core::{account, ce, downloads, feedback, legal, github, hub, paths, platform, runtime, selfupdate, settings, source};
use cyw_core::host::{App, BoxFuture, Host};

/// Tauri as the core's host: events go to the WebView, tasks run on Tauri's runtime.
struct TauriHost(AppHandle);

impl Host for TauriHost {
    fn emit_json(&self, topic: &str, payload: serde_json::Value) {
        let _ = self.0.emit(topic, payload);
    }
    fn spawn(&self, task: BoxFuture) {
        tauri::async_runtime::spawn(task);
    }
}

fn h(app: &AppHandle) -> App {
    Arc::new(TauriHost(app.clone()))
}

use crate::hub::{Core, ProductView, SharedCore};
use crate::downloads::JobInfo;
use crate::github::{Channel, RateInfo};
use crate::settings::{Settings, UpdateMode};
use pikara_splash::{Action, Failure, SplashExt};
use serde::Serialize;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tauri_plugin_opener::OpenerExt;

type Res<T> = Result<T, String>;

/// Non-GUI entry points. Returns an exit code when the process should not start the GUI.
pub fn cli_entry() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("--pikara-version") => {
            println!("{}", selfupdate::VERSION);
            Some(0)
        }
        Some("--pikara-apply-update") => Some(args.get(2).map(|p| selfupdate::run_helper(std::path::Path::new(p))).unwrap_or(2)),
        _ => None,
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Startup steps shown on the splash (shared Pikara splash, `crates/pikara-splash`).
fn splash_config() -> pikara_splash::Config<tauri::Wry> {
    pikara_splash::Config::new()
        .step("paths", "資料目錄")
        .step("settings", "設定")
        .step("installed", "已安裝的應用程式")
        .step("jobs", "下載佇列")
        .step("releases", "最新版本")
        .slow_after(Duration::from_secs(5))
        .slow_action_for("releases", Action::new("skip_network", "略過，先使用快取"))
        .on_action(|app, id| {
            if id == "open_data" {
                if let Some(core) = app.try_state::<SharedCore>() {
                    let dir = core.paths.data.clone();
                    let target = if dir.exists() { dir } else { dir.parent().map(|p| p.to_path_buf()).unwrap_or(dir) };
                    let _ = app.opener().open_path(target.to_string_lossy(), None::<&str>);
                }
            }
        })
}

/// Real startup work, reported step by step to the splash screen. No artificial delays.
async fn initialize(app: AppHandle, core: SharedCore) {
    let splash = app.splash();

    splash.begin("paths", "正在準備資料目錄…");
    loop {
        let r = match splash.injected_failure("paths") {
            Some(e) => Err(std::io::Error::other(e)),
            None => core.paths.ensure(),
        };
        let Err(e) = r else { break };
        let f = Failure::new("paths", "無法建立資料目錄", format!("{}
{e}", core.paths.data.display()))
            .action(Action::new("open_data", "開啟資料夾"))
            .action(Action::new("continue", "仍然啟動"))
            .action(Action::quit("結束"))
            .action(Action::primary("retry", "重試"));
        match splash.fail(f).await.as_str() {
            "continue" => {
                splash.warn("paths", format!("資料目錄無法建立，下載與安裝會失敗：{e}"));
                break;
            }
            _ => continue, // retry, or re-check after the folder was opened
        }
    }

    splash.begin("settings", "正在讀取設定…");
    splash.begin("installed", "正在檢查已安裝的應用程式…");
    // settings + installed apps (legacy package ids migrated under the cross-process lock), PATH copies synced
    if let Err(e) = core.load_state() {
        eprintln!("[cyw] load state: {e:#}");
    }
    let c = core.clone();
    let _ = tokio::task::spawn_blocking(move || hub::verify_installed(&c)).await;
    let n = core.installed.lock().unwrap().apps.len();
    splash.done_with("installed", format!("{n} 個"));

    splash.begin("jobs", "正在恢復下載佇列…");
    core.jobs.restore(&core.catalog);

    splash.begin("releases", "正在向 GitHub 查詢最新版本…");
    // Warms the release cache so the main window opens with real data. Bounded so an unreachable
    // network can't hold the splash; after 5 s the user may also skip it (cached data is used).
    tokio::select! {
        r = tokio::time::timeout(Duration::from_secs(12), hub::product_views(&core, false)) => {
            if r.is_err() {
                splash.warn("releases", "GitHub 沒有在 12 秒內回應，先顯示快取的資料");
            }
        }
        _ = splash.wait_action(&["skip_network"]) => splash.skip("releases", "已略過，先使用快取"),
    }

    splash.backend_done();

    // Update checks run in the background after startup; they never block the splash.
    tauri::async_runtime::spawn(scheduler(app.clone(), core.clone()));
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: &'static str,
    platform: platform::Platform,
    paths: paths::Paths,
}

#[tauri::command]
fn app_info(core: State<'_, SharedCore>) -> AppInfo {
    AppInfo { version: env!("CARGO_PKG_VERSION"), platform: core.platform.clone(), paths: core.paths.clone() }
}

#[tauri::command]
async fn get_products(core: State<'_, SharedCore>, force: bool) -> Res<Vec<ProductView>> {
    Ok(hub::product_views(&core, force).await)
}

/// CYW-CE community software from the verified CE index (no GitHub listing; versions are in the signed index).
#[tauri::command]
async fn get_ce_products(core: State<'_, SharedCore>) -> Res<Vec<ProductView>> {
    Ok(hub::ce_views(&core).await)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CeStatus {
    /// Online service and CE root both present; otherwise the UI hides the Official/CE switch.
    available: bool,
    root_configured: bool,
    loaded: bool,
    sequence: Option<u64>,
    packages: usize,
    error: Option<String>,
    dropped: Vec<String>,
}

fn ce_status_of(core: &hub::Core) -> CeStatus {
    let st = core.ce.read().unwrap();
    CeStatus {
        available: ce::available(),
        root_configured: pikara_secure::keys::ce_root_pubkey().is_some(),
        loaded: st.index.is_some(),
        sequence: st.index.as_ref().map(|i| i.sequence),
        packages: st.index.as_ref().map(|i| i.software.len()).unwrap_or(0),
        error: st.error.clone(),
        dropped: st.dropped.clone(),
    }
}

#[tauri::command]
fn ce_status(core: State<'_, SharedCore>) -> CeStatus {
    ce_status_of(&core)
}

/// Fetch and verify the CE index from the CYW API.
#[tauri::command]
async fn ce_refresh(core: State<'_, SharedCore>) -> Res<CeStatus> {
    ce::refresh(&core).await.map_err(|e| format!("{e:#}"))?;
    Ok(ce_status_of(&core))
}

/// Switch official / CE mode. Installed software, settings and download jobs are kept; nothing restarts.
#[tauri::command]
fn set_mode(app: AppHandle, core: State<'_, SharedCore>, mode: source::Mode) -> Res<Settings> {
    core.modify_settings(|s| s.mode = mode).map_err(err)?;
    let s = core.settings.read().unwrap().clone();
    let _ = app.emit("settings://changed", &s);
    Ok(s)
}

/// Settings changed by another process (e.g. `cyw mode ce`) reach the open window without a restart.
async fn settings_watcher(app: AppHandle, core: SharedCore) {
    loop {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        if core.refresh_settings() {
            let s = core.settings.read().unwrap().clone();
            let _ = app.emit("settings://changed", &s);
        }
    }
}

#[tauri::command]
async fn install_app(app: AppHandle, core: State<'_, SharedCore>, product_id: String, tag: Option<String>) -> Res<hub::InstallOutcome> {
    // the GUI defers updates of a running app until the user quits it
    hub::request_install(&core, &h(&app), &product_id, tag, true).await.map_err(err)
}

#[tauri::command]
fn launch_app(app: AppHandle, core: State<'_, SharedCore>, product_id: String) -> Res<()> {
    hub::open_default(&core, &h(&app), &product_id).map(|_| ()).map_err(|e| format!("{e:#}"))
}

// ---------------------------------------------------------------- versions ----

/// Every version of one product (all channels), with install / default / verification / data state.
#[tauri::command]
async fn get_versions(core: State<'_, SharedCore>, product_id: String, force: bool) -> Res<hub::ProductVersions> {
    hub::versions_view(&core, &product_id, force).await.map_err(|e| format!("{e:#}"))
}

/// Install a version next to the installed ones (nothing installed is replaced).
#[tauri::command]
async fn install_version(app: AppHandle, core: State<'_, SharedCore>, product_id: String, tag: String, make_default: bool) -> Res<hub::InstallOutcome> {
    hub::install_version(&core, &h(&app), &product_id, Some(tag), make_default).await.map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn set_default_version(app: AppHandle, core: State<'_, SharedCore>, product_id: String, tag: String, pin: bool) -> Res<String> {
    hub::ensure_not_busy(&core, &product_id).map_err(err)?;
    let t = hub::set_default(&core, &product_id, &tag, pin).map_err(|e| format!("{e:#}"))?;
    core.notify_apps_changed(&h(&app));
    Ok(t)
}

#[tauri::command]
async fn uninstall_version(app: AppHandle, core: State<'_, SharedCore>, product_id: String, tag: String) -> Res<hub::VersionRemoved> {
    hub::ensure_not_busy(&core, &product_id).map_err(err)?;
    let c = core.inner().clone();
    let r = tokio::task::spawn_blocking(move || hub::uninstall_version(&c, &product_id, &tag)).await.map_err(err)?.map_err(|e| format!("{e:#}"))?;
    core.notify_apps_changed(&h(&app));
    Ok(r)
}

/// Open one installed version (GUI apps only); the data guard may refuse it.
#[tauri::command]
fn launch_version(app: AppHandle, core: State<'_, SharedCore>, product_id: String, tag: String, isolated: bool) -> Res<cyw_core::launch::Started> {
    if let Some(bin) = cyw_core::cli_path::binary_name(&core.product(&product_id).map_err(err)?) {
        return Err(format!("這是命令列工具，沒有視窗可以開啟：請在終端機執行 {bin}"));
    }
    let choice = if isolated { cyw_core::dataguard::DataChoice::Isolated } else { cyw_core::dataguard::DataChoice::Default };
    let r = cyw_core::launch::launch_ref(&core, &product_id, Some(&tag), &[], cyw_core::launch::Mode::Detach, choice).map_err(|e| format!("{e:#}"))?;
    let host = h(&app);
    core.notify_apps_changed(&host);
    cyw_core::launch::accept_in_background(&core, &product_id, &r, move |_| {
        host.emit_json("apps://changed", serde_json::Value::Null);
    });
    Ok(r)
}

#[tauri::command]
fn set_data_policy(core: State<'_, SharedCore>, product_id: String, policy: cyw_core::dataguard::DataPolicy) -> Res<()> {
    hub::set_data_policy(&core, &product_id, policy).map_err(err)
}

#[tauri::command]
fn open_version_folder(app: AppHandle, core: State<'_, SharedCore>, product_id: String, tag: String) -> Res<()> {
    let inst = core.installed_app(&core.product(&product_id).map_err(err)?.id).ok_or("尚未安裝")?;
    let v = inst.version(&tag).ok_or("找不到此版本")?;
    app.opener().reveal_item_in_dir(&v.launch).map_err(err)
}

#[tauri::command]
async fn uninstall_app(app: AppHandle, core: State<'_, SharedCore>, product_id: String) -> Res<()> {
    hub::ensure_not_busy(&core, &product_id).map_err(err)?;
    let c = core.inner().clone();
    let pid = product_id.clone();
    tokio::task::spawn_blocking(move || hub::uninstall(&c, &pid)).await.map_err(err)?.map_err(|e| format!("{e:#}"))?;
    core.notify_apps_changed(&h(&app));
    Ok(())
}

#[tauri::command]
fn rollback_app(app: AppHandle, core: State<'_, SharedCore>, product_id: String) -> Res<String> {
    hub::ensure_not_busy(&core, &product_id).map_err(err)?;
    let tag = hub::rollback(&core, &product_id).map_err(err)?;
    core.notify_apps_changed(&h(&app));
    Ok(tag)
}

#[tauri::command]
fn open_app_folder(app: AppHandle, core: State<'_, SharedCore>, product_id: String) -> Res<()> {
    let inst = core.installed_app(&product_id).ok_or("尚未安裝")?;
    let v = inst.current_version().ok_or("找不到目前版本")?;
    app.opener().reveal_item_in_dir(&v.launch).map_err(err)
}

/// Put a developer tool's binary on the user's PATH, or take it off. Returns a problem message, if any.
#[tauri::command]
fn set_on_path(app: AppHandle, core: State<'_, SharedCore>, product_id: String, enabled: bool) -> Res<Option<String>> {
    let r = hub::set_on_path(&core, &product_id, enabled).map_err(err)?;
    core.notify_apps_changed(&h(&app));
    Ok(r)
}

#[tauri::command]
fn open_data_dir(app: AppHandle, core: State<'_, SharedCore>) -> Res<()> {
    app.opener().open_path(core.paths.data.to_string_lossy(), None::<&str>).map_err(err)
}

#[tauri::command]
fn open_release_page(app: AppHandle, url: String) -> Res<()> {
    // Only GitHub pages; never arbitrary URLs from release text.
    if !url.starts_with("https://github.com/") {
        return Err("只允許開啟 GitHub 頁面".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(err)
}

#[tauri::command]
fn list_jobs(core: State<'_, SharedCore>) -> Vec<JobInfo> {
    core.jobs.list()
}

#[tauri::command]
fn pause_job(app: AppHandle, core: State<'_, SharedCore>, id: u64) {
    downloads::pause(&core, &h(&app), id)
}

#[tauri::command]
fn resume_job(app: AppHandle, core: State<'_, SharedCore>, id: u64) {
    downloads::resume(&core, &h(&app), id)
}

#[tauri::command]
fn cancel_job(app: AppHandle, core: State<'_, SharedCore>, id: u64) {
    downloads::cancel(&core, &h(&app), id)
}

#[tauri::command]
fn clear_finished_jobs(core: State<'_, SharedCore>) {
    core.jobs.clear_finished()
}

#[tauri::command]
fn get_settings(core: State<'_, SharedCore>) -> Settings {
    core.settings.read().unwrap().clone()
}

#[tauri::command]
fn save_settings(app: AppHandle, core: State<'_, SharedCore>, settings: Settings) -> Res<Settings> {
    let s = core.modify_settings(|cur| *cur = settings).map_err(err).map(|_| core.settings.read().unwrap().clone())?;
    downloads::pump(&core, &h(&app)); // concurrency may have increased
    Ok(s)
}

#[tauri::command]
fn set_channel(core: State<'_, SharedCore>, product_id: String, channel: Channel) -> Res<()> {
    let id = core.product(&product_id).map_err(err)?.id.clone();
    core.modify_settings(|s| {
        s.channels.insert(id, channel);
    })
    .map_err(err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ApiStatus {
    rate: RateInfo,
    token_source: Option<&'static str>,
}

#[tauri::command]
fn github_status(core: State<'_, SharedCore>) -> ApiStatus {
    let rate = core.github.rate_info();
    let token_source = rate.authenticated.then_some("環境變數 GITHUB_TOKEN / GH_TOKEN");
    ApiStatus { rate, token_source }
}

#[tauri::command]
fn clear_api_cache(core: State<'_, SharedCore>) -> Res<()> {
    core.github.clear_cache().map_err(err)
}

#[tauri::command]
async fn detect_hardware(core: State<'_, SharedCore>) -> Res<runtime::HardwareReport> {
    let r = core
        .hardware
        .get_or_try_init(|| async { tokio::task::spawn_blocking(runtime::detect).await })
        .await
        .map_err(err)?;
    Ok(r.clone())
}

// ---------------------------------------------------------------- updates ----

/// Startup check, then a full check every 60 minutes; deferred app updates are retried every
/// minute once the app has been closed.
async fn scheduler(app: AppHandle, core: SharedCore) {
    tokio::time::sleep(Duration::from_secs(3)).await;
    let mut last_full: Option<std::time::Instant> = None;
    loop {
        if last_full.is_none_or(|t| t.elapsed() >= Duration::from_secs(60 * 60)) {
            update_cycle(&app, &core).await;
            last_full = Some(std::time::Instant::now());
        }
        process_pending(&app, &core).await;
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

async fn update_cycle(app: &AppHandle, core: &SharedCore) {
    let (self_mode, apps_mode) = {
        let s = core.settings.read().unwrap();
        (s.self_update_mode, s.apps_update_mode)
    };
    if self_mode != UpdateMode::Manual {
        selfupdate::check(core, &h(app), self_mode).await;
    }
    if apps_mode != UpdateMode::Manual {
        let views = hub::product_views(core, true).await;
        let available: Vec<_> = views.iter().filter(|v| v.update.is_some()).collect();
        if apps_mode == UpdateMode::Auto {
            for v in &available {
                request_app_update(app, core, &v.id).await;
            }
        }
        let _ = app.emit("updates://checked", available.len());
        core.notify_apps_changed(&h(app));
    }
}

async fn request_app_update(app: &AppHandle, core: &SharedCore, product_id: &str) {
    if hub::is_running(core, product_id) {
        core.pending_updates.lock().unwrap().insert(product_id.to_string());
        return;
    }
    if !core.jobs.has_active(product_id) {
        let _ = downloads::enqueue(core, &h(app), product_id, None).await;
    }
}

async fn process_pending(app: &AppHandle, core: &SharedCore) {
    let pending: Vec<String> = core.pending_updates.lock().unwrap().iter().cloned().collect();
    for id in pending {
        if !hub::is_running(core, &id) {
            core.pending_updates.lock().unwrap().remove(&id);
            if !core.jobs.has_active(&id) {
                let _ = downloads::enqueue(core, &h(app), &id, None).await;
            }
            core.notify_apps_changed(&h(app));
        }
    }
}

#[tauri::command]
fn self_update_status(core: State<'_, SharedCore>) -> selfupdate::SelfUpdateStatus {
    core.selfupdate.status()
}

/// Progress of CYW's own update (its own job store; never in the product download list).
#[tauri::command]
fn self_update_job(core: State<'_, SharedCore>) -> Option<downloads::JobInfo> {
    selfupdate::job(&core)
}

#[tauri::command]
async fn check_self_update(app: AppHandle, core: State<'_, SharedCore>) -> Res<selfupdate::SelfUpdateStatus> {
    // A manual check never auto-installs; it only reports.
    selfupdate::check(&core, &h(&app), UpdateMode::Notify).await;
    Ok(core.selfupdate.status())
}

#[tauri::command]
async fn download_self_update(app: AppHandle, core: State<'_, SharedCore>) -> Res<u64> {
    selfupdate::download(&core, &h(&app)).await.map_err(err)
}

/// Apply the verified update now and restart CYW.
#[tauri::command]
fn apply_self_update(app: AppHandle, core: State<'_, SharedCore>) -> Res<()> {
    selfupdate::spawn_apply(&core, true).map_err(err)?;
    app.exit(0);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkStatus {
    ok: bool,
    provider: Option<String>,
    addresses: Vec<String>,
    error: Option<String>,
}

/// Resolve api.github.com through Pikara Secure Network (DoH) and report which provider answered.
#[tauri::command]
async fn network_status(core: State<'_, SharedCore>) -> Res<NetworkStatus> {
    Ok(match core.resolver.lookup("api.github.com").await {
        Ok(l) => NetworkStatus { ok: true, provider: Some(l.provider.to_string()), addresses: l.addrs.iter().map(|a| a.to_string()).collect(), error: None },
        Err(e) => NetworkStatus { ok: false, provider: None, addresses: vec![], error: Some(e.to_string()) },
    })
}


// ------------------------------------------------------------ online services ----
// CYW Account + Feedback Center + Developer Center (docs/api/ACCOUNT_CE.md, docs/feedback/API.md).
// Installing, updating and launching software never go through here: they work without an account and offline.

type SharedFeedback = Arc<feedback::Feedback>;

fn online_err(e: anyhow::Error) -> String {
    // 429 keeps its Retry-After in the message (ApiError's Display); the UI never retries automatically
    format!("{e:#}")
}

#[tauri::command]
fn account_status(fb: State<'_, SharedFeedback>) -> account::Status {
    fb.account().status()
}

/// Human verification (Cloudflare Turnstile) opens in the system browser on the CYW API's own page.
#[tauri::command]
async fn account_human_start(app: AppHandle, fb: State<'_, SharedFeedback>, purpose: String) -> Res<String> {
    let (id, url) = fb.account().human_start(&purpose).await.map_err(online_err)?;
    app.opener().open_url(url, None::<&str>).map_err(err)?;
    Ok(id)
}

#[tauri::command]
async fn account_human_passed(fb: State<'_, SharedFeedback>, id: String) -> Res<bool> {
    fb.account().human_passed(&id).await.map_err(online_err)
}

/// Register. The consents are the exact terms/privacy versions the user ticked (validated against the local manifest).
#[tauri::command]
async fn account_register(core: State<'_, SharedCore>, fb: State<'_, SharedFeedback>, email: String, password: String, nickname: String, human_id: String, consents: Vec<legal::ConsentInput>) -> Res<serde_json::Value> {
    let records = legal::check_inputs(&consents, &["terms", "privacy"], "official").map_err(online_err)?;
    let v = fb.account().register(&email, &password, &nickname, &human_id, serde_json::to_value(&records).map_err(err)?).await.map_err(online_err)?;
    legal::record(&core.paths, &records).map_err(online_err)?;
    Ok(v)
}

#[tauri::command]
async fn account_login(app: AppHandle, fb: State<'_, SharedFeedback>, email: String, password: String, human_id: Option<String>) -> Res<account::LoginResult> {
    let r = fb.account().login(&email, &password, human_id.as_deref()).await.map_err(online_err)?;
    let _ = app.emit("account://changed", ());
    Ok(r)
}

#[tauri::command]
async fn account_login_2fa(app: AppHandle, fb: State<'_, SharedFeedback>, code: Option<String>, recovery_code: Option<String>) -> Res<serde_json::Value> {
    let u = fb.account().login_2fa(code.as_deref(), recovery_code.as_deref()).await.map_err(online_err)?;
    let _ = app.emit("account://changed", ());
    Ok(u)
}

/// Local development backend only (http on loopback, `ENVIRONMENT=development`); the backend refuses it otherwise.
#[tauri::command]
async fn account_dev_sign_in(app: AppHandle, fb: State<'_, SharedFeedback>, login: String, role: String) -> Res<serde_json::Value> {
    let local = fb.account().status().base.is_some_and(|b| b.starts_with("http://127.0.0.1") || b.starts_with("http://localhost") || b.starts_with("http://[::1]"));
    if !local {
        return Err("開發登入只能用於本機開發用服務".into());
    }
    let u = fb.account().dev_sign_in(&login, &role).await.map_err(online_err)?;
    let _ = app.emit("account://changed", ());
    Ok(u)
}

#[tauri::command]
async fn account_logout(app: AppHandle, fb: State<'_, SharedFeedback>) -> Res<()> {
    fb.account().logout().await.map_err(online_err)?;
    let _ = app.emit("account://changed", ());
    Ok(())
}

#[tauri::command]
async fn account_refresh_me(fb: State<'_, SharedFeedback>) -> Res<serde_json::Value> {
    fb.account().refresh_me().await.map_err(online_err)
}

/// Step-up re-authentication (publishing, reviews, keys, roles, password/2FA, deletion). Password is not kept.
#[tauri::command]
async fn account_reauth(fb: State<'_, SharedFeedback>, password: String, code: Option<String>, recovery_code: Option<String>) -> Res<()> {
    fb.account().reauth(&password, code.as_deref(), recovery_code.as_deref()).await.map_err(online_err)
}

#[tauri::command]
fn account_step_up_valid(fb: State<'_, SharedFeedback>) -> bool {
    fb.account().step_up_valid()
}

#[tauri::command]
async fn account_change_password(fb: State<'_, SharedFeedback>, password: String) -> Res<()> {
    let body = serde_json::json!({ "password": password });
    fb.account().call(reqwest::Method::POST, "/v1/account/password/change", &[], Some(&body), true).await.map_err(online_err)?;
    Ok(())
}

#[tauri::command]
async fn account_forgot_password(fb: State<'_, SharedFeedback>, email: String, human_id: String) -> Res<()> {
    let body = serde_json::json!({ "email": email.trim(), "human_id": human_id });
    fb.account().client().map_err(online_err)?.json(reqwest::Method::POST, "/v1/account/password/forgot", &[], Some(&body), None).await.map_err(online_err)?;
    Ok(())
}

/// Export all personal data the server holds into the user's Downloads folder. Returns the file path.
#[tauri::command]
async fn account_export(app: AppHandle, fb: State<'_, SharedFeedback>) -> Res<String> {
    let v = fb.account().call(reqwest::Method::GET, "/v1/account/export", &[], None, false).await.map_err(online_err)?;
    let dir = dirs_downloads().ok_or("找不到下載資料夾")?;
    let path = dir.join(format!("cyw-account-export-{}.json", cyw_core::util::now_secs()));
    std::fs::write(&path, serde_json::to_vec_pretty(&v).map_err(err)?).map_err(err)?;
    let _ = app.opener().reveal_item_in_dir(&path);
    Ok(path.to_string_lossy().to_string())
}

fn dirs_downloads() -> Option<std::path::PathBuf> {
    // same resolution as the OS (Known Folder / XDG); falls back to the home folder
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(|h| std::path::PathBuf::from(h).join("Downloads")).filter(|p| p.is_dir())
}

/// Delete the account and personal data (requires a fresh step-up). Local session cleared afterwards.
#[tauri::command]
async fn account_delete(app: AppHandle, fb: State<'_, SharedFeedback>) -> Res<serde_json::Value> {
    let v = fb.account().delete_account().await.map_err(online_err)?;
    let _ = app.emit("account://changed", ());
    Ok(v)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FeedbackProduct {
    id: String,
    name: String,
    installed: Option<String>,
    origin: source::Source,
}

/// Software that can be reported on in the given mode: official mode → Pikara software + CYW; CE mode → CE software.
#[tauri::command]
fn feedback_products(core: State<'_, SharedCore>, mode: Option<source::Mode>) -> Vec<FeedbackProduct> {
    let mode = mode.unwrap_or(core.settings.read().unwrap().mode);
    let mut v = vec![];
    if mode == source::Mode::Official {
        v.push(FeedbackProduct { id: feedback::SELF_PRODUCT.into(), name: "Create Your World".into(), installed: Some(cyw_core::VERSION.into()), origin: source::Source::Official });
        v.extend(core.catalog.iter().map(|p| FeedbackProduct { id: p.id.clone(), name: p.name.clone(), installed: core.installed_app(&p.id).map(|a| a.current), origin: source::Source::Official }));
        v.extend(feedback::OFFICIAL_UNLISTED.iter().map(|(id, name)| FeedbackProduct { id: id.to_string(), name: name.to_string(), installed: None, origin: source::Source::Official }));
    } else if let Some(i) = core.ce.read().unwrap().index.as_ref() {
        v.extend(i.software.iter().map(|s| FeedbackProduct { id: s.id.clone(), name: s.name.clone(), installed: core.installed_app(&s.id).map(|a| a.current), origin: source::Source::Ce }));
    }
    v
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
enum RecipientView {
    Cyw { recipient: feedback::Recipient },
    External { mode: String, url: Option<String> },
}

/// Who would receive a report about `product` — or the author's own tracker (then nothing is sent through CYW).
#[tauri::command]
async fn feedback_recipient(fb: State<'_, SharedFeedback>, product: String) -> Res<RecipientView> {
    Ok(match fb.recipient(&product).await.map_err(online_err)? {
        Ok(r) => RecipientView::Cyw { recipient: r },
        Err(x) => RecipientView::External { mode: x.mode, url: x.url },
    })
}

/// Redact + build the exact upload for the preview, including its recipient (fetched here, not taken from the UI).
#[tauri::command]
async fn feedback_prepare(core: State<'_, SharedCore>, fb: State<'_, SharedFeedback>, draft: feedback::Draft) -> Res<feedback::Preview> {
    let recipient = if fb.account().client().is_ok() {
        match fb.recipient(&draft.product).await.map_err(online_err)? {
            Ok(r) => Some(r),
            Err(x) => return Err(format!("此軟體不使用 CYW 反饋中心，請到作者的官方管道回報：{}", x.url.unwrap_or_else(|| "（作者未提供網址）".into()))),
        }
    } else {
        None
    };
    let env = feedback::environment(&core, &draft.product);
    let diag = draft.include_diagnostics.then(|| feedback::diagnostics(&core));
    fb.prepare(&draft, &feedback::products(&core), env, diag, recipient).map_err(online_err)
}

/// Upload what the user confirmed (must be the previewed payload, identified by its SHA-256).
#[tauri::command]
async fn feedback_submit(fb: State<'_, SharedFeedback>, preview_id: String, confirmed_sha256: String) -> Res<feedback::SubmitResult> {
    fb.submit(&preview_id, &confirmed_sha256).await.map_err(online_err)
}

#[tauri::command]
fn feedback_discard(fb: State<'_, SharedFeedback>, preview_id: String) {
    fb.discard(&preview_id)
}

/// Generic online-service call (feedback, developer center, reviews, admin). The server decides every permission.
#[tauri::command]
async fn feedback_api(fb: State<'_, SharedFeedback>, method: String, path: String, query: Option<std::collections::BTreeMap<String, String>>, body: Option<serde_json::Value>, step_up: Option<bool>) -> Res<serde_json::Value> {
    fb.api(&method, &path, &query.unwrap_or_default(), body, step_up.unwrap_or(false)).await.map_err(online_err)
}

/// Open an external tracker or GitHub page in the browser: https only, never a CYW-internal action.
#[tauri::command]
fn open_external_link(app: AppHandle, url: String) -> Res<()> {
    let u = reqwest::Url::parse(&url).map_err(|_| "網址無效")?;
    if u.scheme() != "https" || u.username() != "" || u.password().is_some() {
        return Err("只允許開啟 https 網址".into());
    }
    app.opener().open_url(u.to_string(), None::<&str>).map_err(err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentData {
    content_type: String,
    data_base64: String,
}

#[tauri::command]
async fn feedback_attachment(fb: State<'_, SharedFeedback>, id: String) -> Res<AttachmentData> {
    use base64::Engine;
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("無效的附件 id".into());
    }
    let (ct, bytes) = fb.attachment(&id).await.map_err(online_err)?;
    // only types the backend accepts are handed to the WebView
    let ct = match ct.split(';').next().unwrap_or_default().trim() {
        t @ ("image/png" | "image/jpeg" | "image/webp") => t.to_string(),
        _ => "text/plain".to_string(),
    };
    Ok(AttachmentData { content_type: ct, data_base64: base64::engine::general_purpose::STANDARD.encode(bytes) })
}

/// Unread notifications (fix released, developer replies, status changes): every 10 minutes while signed in.
async fn feedback_notifier(app: AppHandle, fb: SharedFeedback) {
    tokio::time::sleep(Duration::from_secs(20)).await;
    loop {
        if fb.signed_in() {
            let q = [("unread".to_string(), "1".to_string())].into_iter().collect();
            if let Ok(v) = fb.api("GET", "/v1/notifications", &q, None, false).await {
                let _ = app.emit("feedback://notifications", v);
            }
        }
        tokio::time::sleep(Duration::from_secs(600)).await;
    }
}


// ------------------------------------------------------------ legal & privacy ----

#[tauri::command]
fn legal_docs(core: State<'_, SharedCore>, language: String) -> Vec<legal::Doc> {
    legal::current(&core.paths, &language)
}

/// Every version known (bundled + verified remote), for the history view.
#[tauri::command]
fn legal_history(core: State<'_, SharedCore>) -> Vec<legal::Doc> {
    legal::all_docs(&core.paths)
}

#[tauri::command]
fn legal_missing(core: State<'_, SharedCore>, required: Vec<String>, language: String) -> Vec<legal::Doc> {
    let req: Vec<&str> = required.iter().map(String::as_str).collect();
    legal::missing(&core.paths, &req, &language)
}

/// Record consent after the user ticked each document's checkbox in the app (never from the CLI or an agent flag).
/// For a signed-in account the same records are also sent to the server.
#[tauri::command]
async fn legal_accept(core: State<'_, SharedCore>, fb: State<'_, SharedFeedback>, inputs: Vec<legal::ConsentInput>, required: Vec<String>, scope: String) -> Res<Vec<legal::ConsentRecord>> {
    let req: Vec<&str> = required.iter().map(String::as_str).collect();
    let known = legal::all_docs(&core.paths);
    let recs = legal::check_inputs_in(&known, &inputs, &req, &scope).map_err(online_err)?;
    legal::record(&core.paths, &recs).map_err(online_err)?;
    if fb.account().signed_in() {
        for r in &recs {
            let body = serde_json::json!({ "doc": r.doc, "version": r.version, "sha256": r.sha256, "scope": r.scope, "language": r.language });
            let _ = fb.account().call(reqwest::Method::POST, "/v1/account/consents", &[], Some(&body), false).await;
        }
    }
    Ok(recs)
}

#[tauri::command]
fn legal_consents(core: State<'_, SharedCore>) -> Vec<legal::ConsentRecord> {
    legal::consents(&core.paths)
}

#[tauri::command]
fn legal_withdraw(core: State<'_, SharedCore>, doc: String) -> Res<usize> {
    legal::withdraw(&core.paths, &doc).map_err(online_err)
}

/// What CYW actually collects (docs/privacy/DATA_INVENTORY.md, compiled in).
#[tauri::command]
fn legal_inventory() -> &'static str {
    legal::DATA_INVENTORY
}

/// Check the CYW API for signed updates of the documents (official → Pikara key, CE → CE root key).
#[tauri::command]
async fn legal_check_updates(core: State<'_, SharedCore>, fb: State<'_, SharedFeedback>, scope: String) -> Res<usize> {
    let c = fb.account().client().map_err(online_err)?;
    let (_, v) = c.json(reqwest::Method::GET, "/v1/legal/manifest", &[("scope".into(), scope.clone())], None, None).await.map_err(online_err)?;
    let manifest = v["manifest"].as_str().ok_or("條款清單格式錯誤")?.to_string();
    let signature = v["signature"].as_str().unwrap_or_default().to_string();
    let parsed: serde_json::Value = serde_json::from_str(&manifest).map_err(err)?;
    let known = legal::all_docs(&core.paths);
    let mut fetched = vec![];
    for d in parsed["docs"].as_array().into_iter().flatten() {
        let (doc, lang, ver) = (d["doc"].as_str().unwrap_or_default(), d["language"].as_str().unwrap_or_default(), d["version"].as_str().unwrap_or_default());
        if known.iter().any(|k| k.doc == doc && k.language == lang && k.version == ver) {
            continue;
        }
        let ok = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_'));
        if !(ok(doc) && ok(lang) && ok(ver)) {
            return Err("條款清單含有無效的項目".into());
        }
        let (_, t) = c.json(reqwest::Method::GET, &format!("/v1/legal/docs/{doc}/{lang}/{ver}"), &[], None, None).await.map_err(online_err)?;
        fetched.push((doc.to_string(), lang.to_string(), ver.to_string(), t["text"].as_str().unwrap_or_default().to_string()));
    }
    // official: pre-signed offline with the Pikara key; ce: short-lived CE signing key certified by the offline CE root
    let chain: Option<(pikara_secure::chain::CertBlob, pikara_secure::chain::RevocationBlob)> = if scope == "ce" {
        Some((serde_json::from_value(v["cert"].clone()).map_err(|_| "缺少 CE 簽署金鑰憑證")?, serde_json::from_value(v["revocations"].clone()).map_err(|_| "缺少 CE 撤銷清單")?))
    } else {
        None
    };
    let auth = match &chain {
        Some((cert, revocations)) => legal::ManifestAuth::Ce { cert, revocations },
        None => legal::ManifestAuth::Official,
    };
    legal::accept_remote(&core.paths, &scope, &auth, &manifest, &signature, &fetched).map_err(online_err)
}
// ------------------------------------------------------------ open feedback from a product app ----
// `create-your-world --open-feedback <ProductId>`: product apps (and `cyw feedback`) open CYW's Feedback page
// preselected to their product. The id is validated against compiled-in official products only; it never becomes
// a URL, a path or a command. A second launch is forwarded to the running instance (single-instance plugin).

pub const OPEN_FEEDBACK_ARG: &str = "--open-feedback";

/// The requested product id, if the arguments ask for one (unvalidated).
pub fn open_feedback_arg(argv: &[String]) -> Option<String> {
    let i = argv.iter().position(|a| a == OPEN_FEEDBACK_ARG)?;
    argv.get(i + 1).map(|s| s.chars().take(80).collect())
}

#[derive(Default)]
struct PendingOpen(std::sync::Mutex<Option<String>>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct OpenFeedback {
    product: String,
    name: String,
}

fn resolve_open(core: &hub::Core, raw: &str) -> Option<OpenFeedback> {
    feedback::official_feedback_product(core, raw).map(|(product, name)| OpenFeedback { product, name })
}

/// The Feedback request this process was started with (taken once by the UI after it loads).
#[tauri::command]
fn take_open_feedback(core: State<'_, SharedCore>, pending: State<'_, PendingOpen>) -> Option<OpenFeedback> {
    let raw = pending.0.lock().unwrap().take()?;
    resolve_open(&core, &raw)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // A CYW with its own data folder (PIKARA_CYW_DATA_DIR, tests) is a separate instance: it never hands off to
    // (or receives hand-offs from) the user's real CYW.
    // Otherwise single-instance must be registered first: a second process forwards its arguments here and exits.
    let isolated = std::env::var_os("PIKARA_CYW_DATA_DIR").is_some_and(|d| !d.is_empty());
    // Debug / test runs: check the data folder before anything else starts (single-instance hand-off, WebView,
    // splash), so a run that would use the real CYW data exits without touching it.
    let resolved = paths::Paths::resolve();
    if let (Some(_), Err(e)) = (paths::test_mode(), &resolved) {
        eprintln!("[cyw] {e}");
        std::process::exit(2);
    }
    // Tauri creates the windows of tauri.conf.json with their WebView data folder forced to the real
    // `app_local_data_dir` (%LOCALAPPDATA%\com.pikara.cyw, created if missing; WebView2 adds EBWebView). An isolated
    // run instead builds those windows itself, first thing in `setup`, with the data folder inside the isolated one.
    let mut context = tauri::generate_context!();
    let webview_dir = match (&resolved, isolated) {
        (Ok(p), true) => Some(p.data.clone()),
        _ => None,
    };
    let deferred_windows: Vec<tauri::utils::config::WindowConfig> = match &webview_dir {
        Some(_) => context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .filter(|w| w.create)
            .map(|w| {
                w.create = false;
                w.clone()
            })
            .collect(),
        None => vec![],
    };
    let mut builder = tauri::Builder::default();
    if !isolated {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            pikara_splash::focus(app);
            if let (Some(raw), Some(core)) = (open_feedback_arg(&argv), app.try_state::<SharedCore>()) {
                match resolve_open(&core, &raw) {
                    Some(o) => {
                        let _ = app.emit("cyw://open-feedback", o);
                    }
                    None => eprintln!("[cyw] --open-feedback: not an official product id"),
                }
            }
        }));
    }
    builder
        .manage(PendingOpen(std::sync::Mutex::new(open_feedback_arg(&std::env::args().collect::<Vec<_>>()))))
        .plugin(tauri_plugin_opener::init())
        .plugin(pikara_splash::init(splash_config()))
        .setup(move |app| {
            if let Some(dir) = &webview_dir {
                for w in &deferred_windows {
                    tauri::WebviewWindowBuilder::from_config(app.handle(), w)?.data_directory(dir.clone()).build()?;
                }
            }
            let handle = app.handle().clone();
            let paths = paths::Paths::resolve()?;
            let core: SharedCore = Arc::new(Core::new(paths)?);
            app.manage(core.clone());
            let acct = Arc::new(account::Account::new(feedback::client::configured_base(), core.resolver.clone()));
            let fb: SharedFeedback = Arc::new(feedback::Feedback::new(acct));
            app.manage(fb.clone());
            tauri::async_runtime::spawn(feedback_notifier(handle.clone(), fb));
            tauri::async_runtime::spawn(settings_watcher(handle.clone(), core.clone()));
            tauri::async_runtime::spawn(initialize(handle, core));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            get_products,
            install_app,
            launch_app,
            get_versions,
            install_version,
            set_default_version,
            uninstall_version,
            launch_version,
            set_data_policy,
            open_version_folder,
            uninstall_app,
            rollback_app,
            open_app_folder,
            set_on_path,
            open_data_dir,
            open_release_page,
            list_jobs,
            pause_job,
            resume_job,
            cancel_job,
            clear_finished_jobs,
            get_settings,
            save_settings,
            set_channel,
            github_status,
            clear_api_cache,
            detect_hardware,
            self_update_status,
            self_update_job,
            check_self_update,
            download_self_update,
            apply_self_update,
            network_status,
            take_open_feedback,
            get_ce_products,
            ce_status,
            ce_refresh,
            set_mode,
            account_status,
            account_human_start,
            account_human_passed,
            account_register,
            account_login,
            account_login_2fa,
            account_dev_sign_in,
            account_logout,
            account_refresh_me,
            account_reauth,
            account_step_up_valid,
            account_change_password,
            account_forgot_password,
            account_export,
            account_delete,
            feedback_products,
            feedback_recipient,
            open_external_link,
            legal_docs,
            legal_history,
            legal_missing,
            legal_accept,
            legal_consents,
            legal_withdraw,
            legal_inventory,
            legal_check_updates,
            feedback_prepare,
            feedback_submit,
            feedback_discard,
            feedback_api,
            feedback_attachment,
        ])
        .build(context)
        .expect("error while building Create Your World")
        .run(|app, event| {
            // Auto mode: a verified, staged CYW update is applied when the user quits.
            if let RunEvent::Exit = event {
                if let Some(core) = app.try_state::<SharedCore>() {
                    let auto = core.settings.read().unwrap().self_update_mode == UpdateMode::Auto;
                    if auto && core.selfupdate.staged().is_some() {
                        let _ = selfupdate::spawn_apply(&core, false);
                    }
                }
            }
        });
}

#[cfg(test)]
mod open_feedback_tests {
    #[test]
    fn argument_parsing() {
        let a = |v: &[&str]| super::open_feedback_arg(&v.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(a(&["cyw.exe", "--open-feedback", "runX"]).as_deref(), Some("runX"));
        assert_eq!(a(&["cyw.exe"]), None);
        assert_eq!(a(&["cyw.exe", "--open-feedback"]), None);
        assert_eq!(a(&["cyw.exe", "--open-feedback", &"x".repeat(500)]).map(|s| s.len()), Some(80));
    }
}

#[cfg(test)]
mod version_tests {
    /// The GUI and the CLI ship together: the core's version must be the app's version.
    #[test]
    fn version_matches_app() {
        assert_eq!(cyw_core::VERSION, env!("CARGO_PKG_VERSION"));
    }
}
