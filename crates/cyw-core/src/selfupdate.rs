//! Secure self-update of Create Your World. itself.
//!
//! 1. Fetch `update.json` + `update.json.sig` from the repo (raw.githubusercontent.com) through
//!    Pikara Secure Network (DoH, HTTPS-only, allow-listed hosts).
//! 2. Verify the manifest signature with the compiled-in Pikara key, plus product, SemVer,
//!    anti-downgrade and anti-replay rules (`pikara_secure::manifest`).
//! 3. Download through the regular download queue (resumable), then verify SHA-256 *and* the
//!    minisign signature in one streaming pass. Any failure deletes the file.
//! 4. Apply with a helper process after CYW exits: back up → install → check the new binary
//!    reports the expected version → otherwise restore the backup. User data is never touched.

use crate::hub::SharedCore;
use crate::install::InstallKind;
use crate::settings::UpdateMode;
use crate::util::{hidden_command, load_json, now_secs, save_json};
use pikara_secure::manifest::{self, Policy, ReplayState, Verdict};
use pikara_secure::{keys, net, SecureError};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use crate::host::{App, HostExt};

pub const PRODUCT_ID: &str = "create-your-world";
pub const VERSION: &str = crate::VERSION;
const MANIFEST_URL: &str = "https://raw.githubusercontent.com/eddiesu9420minecraft-wq/CreateYourWorld/main/update.json";
const RELEASE_PREFIX: &str = "https://github.com/eddiesu9420minecraft-wq/CreateYourWorld/releases/download/";

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SelfUpdateStatus {
    pub current: String,
    /// idle | checking | up-to-date | available | downloading | ready | error | unsupported
    pub state: String,
    pub latest: Option<String>,
    pub notes: Option<String>,
    pub error: Option<String>,
    /// The failure was a security check (bad signature, downgrade, replay, URL), not a network issue.
    pub security_alert: bool,
    pub checked_at: Option<u64>,
    pub job_id: Option<u64>,
    /// Why this build cannot update itself (dev build, unsupported platform).
    pub unsupported_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Staged {
    pub version: String,
    pub file: PathBuf,
    pub kind: InstallKind,
}

pub struct SelfUpdater {
    status: Mutex<SelfUpdateStatus>,
    offer: Mutex<Option<(String, String, manifest::PlatformEntry)>>, // version, notes, entry
    staged: Mutex<Option<Staged>>,
}

impl SelfUpdater {
    pub fn new() -> Self {
        let mut s = SelfUpdateStatus { current: VERSION.into(), state: "idle".into(), ..Default::default() };
        if let Err(reason) = install_target() {
            s.state = "unsupported".into();
            s.unsupported_reason = Some(reason);
        }
        Self { status: Mutex::new(s), offer: Mutex::new(None), staged: Mutex::new(None) }
    }
    pub fn status(&self) -> SelfUpdateStatus {
        self.status.lock().unwrap().clone()
    }
    pub fn staged(&self) -> Option<Staged> {
        self.staged.lock().unwrap().clone()
    }
}

fn set(core: &SharedCore, app: &App, f: impl FnOnce(&mut SelfUpdateStatus)) {
    let s = {
        let mut st = core.selfupdate.status.lock().unwrap();
        f(&mut st);
        st.clone()
    };
    let _ = app.emit("selfupdate://status", s);
}

/// Where the running CYW is installed, if it was installed by our installer.
pub fn install_target() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    if manifest::platform_key().is_none() {
        return Err("此平台尚不支援自動更新".into());
    }
    #[cfg(windows)]
    {
        let dir = exe.parent().ok_or("無法取得安裝位置")?.to_path_buf();
        if dir.join("uninstall.exe").exists() {
            return Ok(dir);
        }
        return Err("目前執行的不是安裝版（開發版本不會自動更新）".into());
    }
    #[cfg(target_os = "macos")]
    {
        // …/Create Your World.app/Contents/MacOS/create-your-world
        if let Some(app) = exe.ancestors().find(|p| p.extension().is_some_and(|x| x == "app")) {
            return Ok(app.to_path_buf());
        }
        return Err("目前執行的不是 .app 套件，無法自動更新".into());
    }
    #[allow(unreachable_code)]
    Err("此平台尚不支援自動更新".into())
}

fn state_file(core: &SharedCore) -> PathBuf {
    core.paths.data.join("update-state.json")
}

fn is_security(e: &SecureError) -> bool {
    matches!(e, SecureError::BadSignature(_) | SecureError::Sha256Mismatch { .. } | SecureError::Downgrade { .. } | SecureError::Replay(_) | SecureError::UrlRejected(_) | SecureError::Manifest(_))
}

/// Check for a CYW update. Never blocks startup; network failure is just a status.
pub async fn check(core: &SharedCore, app: &App, mode: UpdateMode) {
    if core.selfupdate.status().state == "unsupported" {
        return;
    }
    if matches!(core.selfupdate.status().state.as_str(), "downloading" | "ready") {
        return;
    }
    set(core, app, |s| {
        s.state = "checking".into();
        s.error = None;
        s.security_alert = false;
    });

    let result: Result<Verdict, SecureError> = async {
        let (json, sig) = fetch_manifest(core).await?;
        let sig = String::from_utf8(sig).map_err(|_| SecureError::BadSignature("簽章不是文字".into()))?;
        let platform_key = manifest::platform_key().unwrap_or_default();
        let pubkey = release_pubkey();
        let policy = Policy { product: PRODUCT_ID, pubkey: &pubkey, current_version: VERSION, release_prefix: RELEASE_PREFIX, platform_key };
        let replay: ReplayState = load_json(&state_file(core));
        let (verdict, new_state) = manifest::verify(&json, &sig, &policy, &replay)?;
        save_json(&state_file(core), &new_state).map_err(SecureError::from)?;
        Ok(verdict)
    }
    .await;

    match result {
        Ok(Verdict::UpToDate { latest }) => set(core, app, |s| {
            s.state = "up-to-date".into();
            s.latest = Some(latest);
            s.checked_at = Some(now_secs());
        }),
        Ok(Verdict::Update { manifest, entry }) => {
            *core.selfupdate.offer.lock().unwrap() = Some((manifest.version.clone(), manifest.notes.clone(), entry));
            set(core, app, |s| {
                s.state = "available".into();
                s.latest = Some(manifest.version.clone());
                s.notes = Some(manifest.notes.clone());
                s.checked_at = Some(now_secs());
            });
            // a version whose install already failed (and was restored) is not retried automatically on every exit;
            // the user can still install it from the self-update card / `cyw self update`
            if mode == UpdateMode::Auto && !failed_before(&core.paths.data.join("self-update"), &manifest.version) {
                let _ = download(core, app).await;
            }
        }
        Err(e) => {
            let sec = is_security(&e);
            set(core, app, |s| {
                s.state = "error".into();
                s.error = Some(e.to_string());
                s.security_alert = sec;
                s.checked_at = Some(now_secs());
            });
        }
    }
}

/// Events of the self-update job (product downloads use `downloads://job`).
pub const JOB_TOPIC: &str = "selfupdate://job";

/// Ids that name CYW itself. They are never product ids: product commands (`cyw install`, `cyw versions`, the
/// versions page) refuse them, and CYW updates only through `cyw self …` / the self-update card.
pub fn is_self_id(id: &str) -> bool {
    let n: String = id.trim().chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect();
    n == "createyourworld" || n == "cyw"
}

/// The signed manifest and its signature. Release builds: only the public feed. The `test-feed` cargo feature
/// (upgrade tests on throwaway machines; never enabled for a release) reads `$PIKARA_CYW_TEST_FEED/update.json`.
async fn fetch_manifest(core: &SharedCore) -> Result<(Vec<u8>, Vec<u8>), SecureError> {
    #[cfg(feature = "test-feed")]
    if let Some(dir) = test_feed() {
        return Ok((std::fs::read(dir.join("update.json"))?, std::fs::read(dir.join("update.json.sig"))?));
    }
    let json = net::fetch_small(&core.api_http, MANIFEST_URL, net::GITHUB_HOSTS, 256 * 1024).await?;
    let sig = net::fetch_small(&core.api_http, &format!("{MANIFEST_URL}.sig"), net::GITHUB_HOSTS, 16 * 1024).await?;
    Ok((json, sig))
}

/// The key that must sign update.json and every package: the compiled-in Pikara release key (test feed: its own
/// throwaway key, which a release build never accepts).
fn release_pubkey() -> String {
    #[cfg(feature = "test-feed")]
    if let Some(dir) = test_feed() {
        if let Ok(k) = std::fs::read_to_string(dir.join("pubkey.txt")) {
            return k.trim().to_string();
        }
    }
    keys::PIKARA_RELEASE_PUBKEY.to_string()
}

#[cfg(feature = "test-feed")]
fn test_feed() -> Option<PathBuf> {
    crate::testfeed::feed_dir()
}

/// Download the verified offer as CYW's own job (own store, worker, lock and events — not the product queue).
pub async fn download(core: &SharedCore, app: &App) -> anyhow::Result<u64> {
    let (version, _notes, entry) = core.selfupdate.offer.lock().unwrap().clone().ok_or_else(|| anyhow::anyhow!("沒有可用的更新"))?;
    if core.self_jobs.has_active(PRODUCT_ID) {
        anyhow::bail!("Create Your World 的更新已在進行中");
    }
    net::check_url(&entry.url, net::GITHUB_HOSTS)?;
    let kind = if cfg!(windows) { InstallKind::Nsis } else { InstallKind::AppTar };
    let name = entry.url.rsplit('/').next().unwrap_or("cyw-update").to_string();
    let info = crate::downloads::JobInfo {
        id: 0,
        product_id: PRODUCT_ID.into(),
        product_name: "Create Your World.".into(),
        tag: version.trim_start_matches('v').to_string(),
        purpose: "self-update".into(),
        total: entry.size,
        asset: crate::platform::SelectedAsset { name, size: entry.size, url: entry.url.clone(), digest: Some(format!("sha256:{}", entry.sha256)), kind, launch: None },
        sums_url: None,
        sig_url: None,
        state: crate::downloads::JobState::Downloading,
        downloaded: 0,
        speed: 0,
        resumed_from: 0,
        error: None,
        verification: None,
        created_at: now_secs(),
        finished_at: None,
        expected_sha256: Some(entry.sha256.clone()),
        signature: Some(entry.signature.clone()),
        source: crate::source::Source::Official,
        signer_key: None,
        make_default: None,
        keep: false,
        published_at: None,
        notes: None,
        data_schema: None,
        channel: None,
    };
    let (id, ctrl) = core.self_jobs.add(info);
    set(core, app, |s| {
        s.state = "downloading".into();
        s.job_id = Some(id);
    });
    let (c, a) = (core.clone(), app.clone());
    app.spawn(Box::pin(async move { run_job(c, a, id, ctrl).await }));
    Ok(id)
}

/// The self-update job: download, verify (SHA-256 + Pikara signature, one streaming pass), stage.
async fn run_job(core: SharedCore, app: App, id: u64, ctrl: std::sync::Arc<std::sync::atomic::AtomicU8>) {
    use crate::downloads::{End, JobState};
    let outcome: Result<(), String> = async {
        let dir = core.paths.data.join("self-update");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let _lock = crate::lock::FileLock::try_acquire(&dir.join(".download.lock"))
            .map_err(|e| e.to_string())?
            .ok_or("另一個 Create Your World 程序正在下載更新")?;
        let info = core.self_jobs.info(id).ok_or("job vanished")?;
        let part = dir.join(format!("{}.part", crate::util::sanitize_component(&info.asset.name)));
        let file = fetch_package(&core, &app, &info, &ctrl, part).await.map_err(|e| match e {
            End::Failed(m) => m,
            End::Paused => "已暫停".into(),
            End::Canceled => "已取消".into(),
        })?;
        set_job(&core, &app, id, |j| j.state = JobState::Verifying);
        verify_and_stage(&core, &app, &info, file).await
    }
    .await;
    if let Err(e) = &outcome {
        if core.selfupdate.status().state == "downloading" {
            failed(&core, &app, e.clone(), false);
        }
    }
    set_job(&core, &app, id, |j| {
        j.speed = 0;
        j.finished_at = Some(now_secs());
        match &outcome {
            Ok(()) => j.state = JobState::Completed,
            Err(e) => {
                j.state = JobState::Failed;
                j.error = Some(e.clone());
            }
        }
    });
}

fn set_job(core: &SharedCore, app: &App, id: u64, f: impl FnOnce(&mut crate::downloads::JobInfo)) {
    if let Some(i) = core.self_jobs.with(id, true, |s| {
        f(&mut s.info);
        if s.info.state != crate::downloads::JobState::Downloading && s.info.state != crate::downloads::JobState::Verifying {
            s.running = false;
        }
        s.info.clone()
    }) {
        crate::downloads::emit_to(app, JOB_TOPIC, &i);
    }
}

async fn fetch_package(core: &SharedCore, app: &App, info: &crate::downloads::JobInfo, ctrl: &std::sync::Arc<std::sync::atomic::AtomicU8>, part: PathBuf) -> Result<PathBuf, crate::downloads::End> {
    #[cfg(feature = "test-feed")]
    if let Some(dir) = test_feed() {
        // upgrade tests: the package named in the (verified) manifest URL is served from the local feed folder
        let src = dir.join("assets").join(&info.asset.name);
        std::fs::copy(&src, &part).map_err(|e| crate::downloads::End::Failed(format!("{}: {e}", src.display())))?;
        let n = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        set_job(core, app, info.id, |j| j.downloaded = n);
        return Ok(part);
    }
    crate::downloads::fetch_to(core, app, &core.self_jobs, JOB_TOPIC, info, ctrl, part).await
}

/// SHA-256 + minisign (compiled-in Pikara key) in one streaming pass; neither can be skipped.
async fn verify_and_stage(core: &SharedCore, app: &App, info: &crate::downloads::JobInfo, file: PathBuf) -> Result<(), String> {
    let (sha, sig) = match (&info.expected_sha256, &info.signature) {
        (Some(a), Some(b)) => (a.clone(), b.clone()),
        _ => {
            let _ = std::fs::remove_file(&file);
            return Err("缺少 SHA-256 或簽章，拒絕安裝".into());
        }
    };
    let (f, key) = (file.clone(), release_pubkey());
    let res = tokio::task::spawn_blocking(move || pikara_secure::artifact::verify_file(&f, &sha, &sig, &key)).await.map_err(|e| e.to_string())?;
    match res {
        Ok(actual) => {
            use crate::verify::{Check, CheckStatus, VerifyReport};
            let report = VerifyReport {
                sha256: actual,
                github_digest: Check::new(CheckStatus::Passed, "與已簽章 update.json 中的 SHA-256 相符"),
                checksum_file: Check::new(CheckStatus::NotAvailable, "自身更新以已簽章的 update.json 為準"),
                signature: Check::new(CheckStatus::Passed, "Pikara 發布簽章有效（內建公鑰）"),
            };
            set_job(core, app, info.id, |j| j.verification = Some(report));
            staged(core, app, &info.tag, file, info.asset.kind).map_err(|e| e.to_string())
        }
        Err(e) => {
            let _ = std::fs::remove_file(&file);
            let msg = format!("安全驗證失敗，已刪除下載的檔案且不會安裝：{e}");
            failed(core, app, msg.clone(), true);
            Err(msg)
        }
    }
}

/// The self-update job (progress for the self-update card and `cyw self update`).
pub fn job(core: &SharedCore) -> Option<crate::downloads::JobInfo> {
    let id = core.selfupdate.status().job_id?;
    core.self_jobs.info(id)
}

/// Called by the download pipeline once the file passed SHA-256 + signature verification.
pub fn staged(core: &SharedCore, app: &App, version: &str, file: PathBuf, kind: InstallKind) -> anyhow::Result<()> {
    let dir = core.paths.data.join("self-update").join(crate::util::sanitize_component(version));
    std::fs::create_dir_all(&dir)?;
    // Drop the download's ".part" suffix and product/version prefix: stage under the real asset name.
    let name = file.file_name().unwrap_or_default().to_string_lossy().trim_end_matches(".part").to_string();
    let dst = dir.join(name);
    if std::fs::rename(&file, &dst).is_err() {
        std::fs::copy(&file, &dst)?;
        let _ = std::fs::remove_file(&file);
    }
    *core.selfupdate.staged.lock().unwrap() = Some(Staged { version: version.into(), file: dst, kind });
    set(core, app, |s| s.state = "ready".into());
    Ok(())
}

pub fn failed(core: &SharedCore, app: &App, error: String, security: bool) {
    set(core, app, |s| {
        s.state = "error".into();
        s.error = Some(error);
        s.security_alert = security;
    });
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ApplyPlan {
    pub parent_pid: u32,
    pub kind: InstallKind,
    pub package: PathBuf,
    pub target: PathBuf,
    pub exe_name: String,
    pub expected_version: String,
    pub relaunch: bool,
    pub log: PathBuf,
}

/// Spawn the helper; the caller must exit CYW right after so files can be replaced.
pub fn spawn_apply(core: &SharedCore, relaunch: bool) -> anyhow::Result<()> {
    let staged = core.selfupdate.staged().ok_or_else(|| anyhow::anyhow!("沒有已驗證的更新"))?;
    let target = install_target().map_err(|e| anyhow::anyhow!(e))?;
    let exe = std::env::current_exe()?;
    let work = core.paths.data.join("self-update");
    let helper = work.join(format!("cyw-update-helper-{}{}", now_secs(), std::env::consts::EXE_SUFFIX));
    std::fs::copy(&exe, &helper)?;
    let plan = ApplyPlan {
        parent_pid: std::process::id(),
        kind: staged.kind,
        package: staged.file,
        target,
        exe_name: exe.file_name().unwrap_or_default().to_string_lossy().into(),
        expected_version: staged.version,
        relaunch,
        log: work.join("helper.log"),
    };
    // one plan file per helper: a second spawn must not rewrite the plan another helper is reading
    let plan_path = work.join(format!("apply-plan-{}-{}.json", std::process::id(), now_secs()));
    save_json(&plan_path, &plan)?;
    hidden_command(&helper).arg("--pikara-apply-update").arg(&plan_path).spawn()?;
    Ok(())
}

// ------------------------------------------------------------------------------------------
// Helper mode (runs from a temporary copy of the CYW binary, before Tauri starts)
// ------------------------------------------------------------------------------------------

fn log(plan: &ApplyPlan, msg: &str) {
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&plan.log) {
        let _ = writeln!(f, "[{}] {msg}", now_secs());
    }
}

#[cfg(windows)]
fn copy_dir(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for e in std::fs::read_dir(src)? {
        let e = e?;
        let to = dst.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_dir(&e.path(), &to)?;
        } else {
            std::fs::copy(e.path(), to)?;
        }
    }
    Ok(())
}

fn reported_version(exe: &Path) -> Option<String> {
    let out = hidden_command(exe).arg("--pikara-version").output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// The helper restored the previous version after installing `version` failed.
fn mark_failed(plan: &ApplyPlan) {
    if let Some(dir) = plan.log.parent() {
        let _ = std::fs::write(dir.join(format!("failed-{}", crate::util::sanitize_component(plan.expected_version.trim_start_matches('v')))), now_secs().to_string());
    }
}

pub fn failed_before(self_update_dir: &Path, version: &str) -> bool {
    self_update_dir.join(format!("failed-{}", crate::util::sanitize_component(version.trim_start_matches('v')))).exists()
}

pub fn run_helper(plan_path: &Path) -> i32 {
    let plan: ApplyPlan = match std::fs::read(plan_path).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
        Some(p) => p,
        None => return 2,
    };
    log(&plan, &format!("helper start: {} -> {}", plan.package.display(), plan.target.display()));
    // One apply at a time per installation: two CYW processes that both staged an update must never run two
    // installers into the same folder (found by the upgrade test: concurrent installs corrupted the binary).
    let lock_path = plan.log.with_file_name(".apply.lock");
    let _apply_lock = match crate::lock::FileLock::try_acquire(&lock_path) {
        Ok(Some(l)) => l,
        _ => {
            log(&plan, "another update helper is applying an update; aborting (nothing changed)");
            return 4;
        }
    };
    if !crate::procs::wait_pid_exit(plan.parent_pid, std::time::Duration::from_secs(90)) {
        log(&plan, "CYW did not exit; aborting (nothing changed)");
        return 3;
    }
    let ok = apply(&plan);
    log(&plan, if ok { "update applied" } else { "update failed; previous version restored" });
    if !ok {
        mark_failed(&plan);
    }
    if plan.relaunch || !ok {
        relaunch(&plan);
    }
    if ok { 0 } else { 1 }
}

fn backup_path(target: &Path) -> PathBuf {
    let name = target.file_name().unwrap_or_default().to_string_lossy().to_string();
    target.with_file_name(format!("{name}.cyw-backup"))
}

#[cfg(windows)]
fn apply(plan: &ApplyPlan) -> bool {
    use std::os::windows::process::CommandExt;
    let backup = backup_path(&plan.target);
    let _ = crate::vault::remove_dir_all(&backup);
    if let Err(e) = copy_dir(&plan.target, &backup) {
        log(plan, &format!("backup failed: {e}; not updating"));
        return false;
    }
    let status = std::process::Command::new(&plan.package)
        .arg("/S")
        .raw_arg(format!("/D={}", plan.target.display()))
        .status();
    let new_exe = plan.target.join(&plan.exe_name);
    let installed_ok = matches!(&status, Ok(s) if s.success());
    let version = reported_version(&new_exe);
    log(plan, &format!("installer status {status:?}, new binary reports {version:?}"));
    if installed_ok && version.as_deref() == Some(plan.expected_version.as_str()) {
        let _ = crate::vault::remove_dir_all(&backup);
        let _ = std::fs::remove_file(&plan.package);
        return true;
    }
    // Roll back: put the previous files back exactly as they were.
    let _ = crate::vault::remove_dir_all(&plan.target);
    if let Err(e) = std::fs::rename(&backup, &plan.target).or_else(|_| copy_dir(&backup, &plan.target)) {
        log(plan, &format!("ROLLBACK FAILED: {e}; backup kept at {}", backup.display()));
    }
    false
}

#[cfg(target_os = "macos")]
fn apply(plan: &ApplyPlan) -> bool {
    let parent = match plan.target.parent() {
        Some(p) => p.to_path_buf(),
        None => return false,
    };
    let staging = parent.join(format!(".cyw-staging-{}", now_secs()));
    let _ = crate::vault::remove_dir_all(&staging);
    if let Err(e) = std::fs::create_dir_all(&staging).map_err(anyhow::Error::from).and_then(|_| crate::archive::extract_tar_gz(&plan.package, &staging)) {
        log(plan, &format!("extract failed: {e}"));
        let _ = crate::vault::remove_dir_all(&staging);
        return false;
    }
    let new_app = std::fs::read_dir(&staging).ok().and_then(|rd| rd.filter_map(|e| e.ok()).map(|e| e.path()).find(|p| p.extension().is_some_and(|x| x == "app")));
    let Some(new_app) = new_app else {
        log(plan, "no .app in archive");
        let _ = crate::vault::remove_dir_all(&staging);
        return false;
    };
    let backup = backup_path(&plan.target);
    let _ = crate::vault::remove_dir_all(&backup);
    if let Err(e) = std::fs::rename(&plan.target, &backup) {
        log(plan, &format!("cannot move current app aside: {e}"));
        let _ = crate::vault::remove_dir_all(&staging);
        return false;
    }
    if std::fs::rename(&new_app, &plan.target).is_ok() {
        let exe = plan.target.join("Contents/MacOS").join(&plan.exe_name);
        let v = reported_version(&exe);
        log(plan, &format!("new binary reports {v:?}"));
        if v.as_deref() == Some(plan.expected_version.as_str()) {
            let _ = crate::vault::remove_dir_all(&backup);
            let _ = crate::vault::remove_dir_all(&staging);
            let _ = std::fs::remove_file(&plan.package);
            return true;
        }
        let _ = crate::vault::remove_dir_all(&plan.target);
    }
    let _ = std::fs::rename(&backup, &plan.target);
    let _ = crate::vault::remove_dir_all(&staging);
    false
}

#[cfg(not(any(windows, target_os = "macos")))]
fn apply(plan: &ApplyPlan) -> bool {
    log(plan, "self-update not supported on this platform");
    false
}

fn relaunch(plan: &ApplyPlan) {
    #[cfg(target_os = "macos")]
    {
        let r = std::process::Command::new("open").arg(&plan.target).status();
        log(plan, &format!("relaunch via open: {r:?}"));
    }
    #[cfg(not(target_os = "macos"))]
    {
        // The previous instance's WebView2 processes can linger for a moment after it exits;
        // verify the relaunched app stays up and retry a few times if it does not.
        let exe = plan.target.join(&plan.exe_name);
        for attempt in 1..=5 {
            match std::process::Command::new(&exe).current_dir(&plan.target).spawn() {
                Ok(mut child) => {
                    std::thread::sleep(std::time::Duration::from_secs(6));
                    match child.try_wait() {
                        Ok(None) => {
                            log(plan, &format!("relaunched (attempt {attempt}), pid {} is running", child.id()));
                            return;
                        }
                        Ok(Some(st)) => log(plan, &format!("relaunch attempt {attempt}: process exited early ({st})")),
                        Err(e) => log(plan, &format!("relaunch attempt {attempt}: {e}")),
                    }
                }
                Err(e) => log(plan, &format!("relaunch attempt {attempt}: spawn failed: {e}")),
            }
            std::thread::sleep(std::time::Duration::from_secs(3));
        }
        log(plan, "relaunch failed after 5 attempts; the updated app can be started normally");
    }
}

/// The compiled-in Pikara release key parses (used by `cyw doctor`).
pub fn pubkey_ok() -> bool {
    pikara_secure::keys::public_key(keys::PIKARA_RELEASE_PUBKEY).is_ok()
}

#[cfg(test)]
mod separation_tests {
    #[test]
    fn cyw_itself_is_never_a_product() {
        for id in ["CreateYourWorld", "createyourworld", "create-your-world", "Create Your World", "cyw", "CYW"] {
            assert!(super::is_self_id(id), "{id}");
        }
        for id in ["PikaraScienceStudio", "runX", "cyws", "ce:alice/cyw"] {
            assert!(!super::is_self_id(id), "{id}");
        }
    }

    #[test]
    fn product_lookups_refuse_cyw_and_its_jobs_live_apart() {
        let root = std::env::temp_dir().join(format!("cyw-self-sep-{}", std::process::id()));
        let paths = crate::paths::Paths::for_test(&root);
        let core = crate::hub::Core::new(paths).unwrap();
        for id in ["CreateYourWorld", "create-your-world", "cyw"] {
            let e = core.product(id).unwrap_err().to_string();
            assert!(e.contains("cyw self update"), "{e}");
        }
        // two different stores: product jobs never list CYW's own update
        assert!(core.jobs.list().iter().all(|j| j.purpose != "self-update"));
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod helper_tests {
    use super::*;

    #[test]
    fn a_second_helper_never_applies_while_another_one_holds_the_lock() {
        let dir = std::env::temp_dir().join(format!("cyw-helper-lock-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let plan = ApplyPlan {
            parent_pid: std::process::id(),
            kind: InstallKind::Nsis,
            package: dir.join("pkg.exe"),
            target: dir.join("app"),
            exe_name: "app.exe".into(),
            expected_version: "9.9.9".into(),
            relaunch: false,
            log: dir.join("helper.log"),
        };
        let plan_path = dir.join("plan.json");
        save_json(&plan_path, &plan).unwrap();
        let held = crate::lock::FileLock::try_acquire(&dir.join(".apply.lock")).unwrap().unwrap();
        assert_eq!(run_helper(&plan_path), 4, "second helper aborts without touching the installation");
        assert!(std::fs::read_to_string(dir.join("helper.log")).unwrap().contains("another update helper"));
        assert!(!dir.join("app").exists());
        drop(held);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod failed_update_tests {
    #[test]
    fn a_restored_version_is_not_auto_retried() {
        let dir = std::env::temp_dir().join(format!("cyw-failed-mark-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let plan = super::ApplyPlan {
            parent_pid: 0,
            kind: crate::install::InstallKind::Nsis,
            package: dir.join("p"),
            target: dir.join("t"),
            exe_name: "x".into(),
            expected_version: "0.3.0-alpha".into(),
            relaunch: false,
            log: dir.join("helper.log"),
        };
        assert!(!super::failed_before(&dir, "v0.3.0-alpha"));
        super::mark_failed(&plan);
        assert!(super::failed_before(&dir, "v0.3.0-alpha") && super::failed_before(&dir, "0.3.0-alpha"));
        assert!(!super::failed_before(&dir, "0.3.1-alpha"), "a newer fixed release is offered again");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
