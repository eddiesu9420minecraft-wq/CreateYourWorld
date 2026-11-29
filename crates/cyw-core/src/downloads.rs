//! Download queue: resumable HTTP downloads → verification → installation.

use crate::hub::{prune_versions, resolve_release, SharedCore};
use crate::github::GhRelease;
use crate::install::{self, InstalledApp, InstalledVersion};
use crate::platform::SelectedAsset;
use crate::util::{load_json, now_secs, sanitize_component, save_json};
use crate::verify::{self, Check, CheckStatus, VerifyReport};
use anyhow::anyhow;
use futures_util::StreamExt;
use reqwest::header::{ACCEPT, RANGE};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use crate::host::{App, HostExt};
use tokio::io::AsyncWriteExt;

const RUN: u8 = 0;
const PAUSE: u8 = 1;
const CANCEL: u8 = 2;
const STALL_SECS: u32 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Queued,
    Downloading,
    Paused,
    Verifying,
    Installing,
    Completed,
    Failed,
    Canceled,
}

impl JobState {
    fn is_active(self) -> bool {
        matches!(self, JobState::Queued | JobState::Downloading | JobState::Verifying | JobState::Installing | JobState::Paused)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobInfo {
    pub id: u64,
    pub product_id: String,
    pub product_name: String,
    pub tag: String,
    /// "install" | "update"
    pub purpose: String,
    pub asset: SelectedAsset,
    pub sums_url: Option<String>,
    pub sig_url: Option<String>,
    pub state: JobState,
    pub downloaded: u64,
    pub total: u64,
    /// Bytes per second, measured.
    pub speed: u64,
    pub resumed_from: u64,
    pub error: Option<String>,
    pub verification: Option<VerifyReport>,
    pub created_at: u64,
    pub finished_at: Option<u64>,
    /// Self-update only: expected SHA-256 and minisign signature from the signed manifest.
    #[serde(default)]
    pub expected_sha256: Option<String>,
    #[serde(default)]
    pub signature: Option<String>,
    /// Source of the package, fixed when the job is created. Verification and installation use this,
    /// never the UI mode at the time the job runs.
    #[serde(default)]
    pub source: crate::source::Source,
    /// CE only: the reviewed author key the artifact must be signed with (from the verified index at enqueue).
    #[serde(default)]
    pub signer_key: Option<String>,
    /// `None`: the new version becomes the default unless the user pinned another one (updates).
    /// `Some(true)`: always. `Some(false)`: only if the product has no version yet (install alongside).
    #[serde(default)]
    pub make_default: Option<bool>,
    /// Installed on purpose: exempt from automatic retention.
    #[serde(default)]
    pub keep: bool,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    /// Data schema declared by the release notes, if any.
    #[serde(default)]
    pub data_schema: Option<u32>,
    #[serde(default)]
    pub channel: Option<crate::github::Channel>,
}

/// How a queued install treats the versions already installed.
#[derive(Debug, Clone, Copy, Default)]
pub struct EnqueueOpts {
    pub make_default: Option<bool>,
    pub keep: bool,
}

struct Slot {
    info: JobInfo,
    ctrl: Arc<AtomicU8>,
    running: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Persisted {
    next_id: u64,
    jobs: Vec<JobInfo>,
}

pub struct DownloadManager {
    slots: Mutex<Vec<Slot>>,
    next_id: AtomicU64,
    store: PathBuf,
}

enum End {
    Paused,
    Canceled,
    Failed(String),
}

impl<E: std::fmt::Display> From<E> for End {
    fn from(e: E) -> Self {
        End::Failed(e.to_string())
    }
}

impl DownloadManager {
    pub fn new(store: PathBuf) -> Self {
        Self { slots: Mutex::new(vec![]), next_id: AtomicU64::new(1), store }
    }

    /// Restore persisted jobs. Anything that was in flight comes back as paused (resumable).
    pub fn restore(&self, catalog: &[crate::catalog::Product]) -> usize {
        let p: Persisted = load_json(&self.store);
        let mut slots = self.slots.lock().unwrap();
        let mut resumable = 0;
        for mut info in p.jobs {
            info.product_id = crate::ids::canonical_id(catalog, &info.product_id);
            if matches!(info.state, JobState::Queued | JobState::Downloading | JobState::Verifying | JobState::Installing) {
                info.state = JobState::Paused;
                info.speed = 0;
            }
            if info.state == JobState::Paused {
                resumable += 1;
            }
            slots.push(Slot { info, ctrl: Arc::new(AtomicU8::new(RUN)), running: false });
        }
        let max_id = slots.iter().map(|s| s.info.id).max().unwrap_or(0);
        self.next_id.store(p.next_id.max(max_id + 1), Ordering::SeqCst);
        resumable
    }

    fn persist_locked(&self, slots: &[Slot]) {
        let p = Persisted {
            next_id: self.next_id.load(Ordering::SeqCst),
            jobs: slots.iter().map(|s| s.info.clone()).collect(),
        };
        let _ = save_json(&self.store, &p);
    }

    pub fn list(&self) -> Vec<JobInfo> {
        self.slots.lock().unwrap().iter().map(|s| s.info.clone()).collect()
    }

    pub fn has_active(&self, product_id: &str) -> bool {
        self.slots.lock().unwrap().iter().any(|s| s.info.product_id == product_id && s.info.state.is_active())
    }

    fn with<R>(&self, id: u64, persist: bool, f: impl FnOnce(&mut Slot) -> R) -> Option<R> {
        let mut slots = self.slots.lock().unwrap();
        let r = slots.iter_mut().find(|s| s.info.id == id).map(f);
        if persist {
            self.persist_locked(&slots);
        }
        r
    }

    fn info(&self, id: u64) -> Option<JobInfo> {
        self.with(id, false, |s| s.info.clone())
    }

    pub fn clear_finished(&self) {
        let mut slots = self.slots.lock().unwrap();
        slots.retain(|s| s.info.state.is_active() || s.running);
        self.persist_locked(&slots);
    }
}

fn emit(app: &App, info: &JobInfo) {
    let _ = app.emit("downloads://job", info);
}

fn part_path(core: &SharedCore, info: &JobInfo) -> PathBuf {
    core.paths.downloads.join(format!(
        "{}-{}-{}.part",
        crate::source::fs_key(&info.product_id),
        sanitize_component(&info.tag),
        sanitize_component(&info.asset.name)
    ))
}

fn find_aux(release: &GhRelease, asset_name: &str) -> (Option<String>, Option<String>) {
    let sums = release
        .assets
        .iter()
        .find(|a| {
            let n = a.name.to_ascii_lowercase();
            n.contains("sha256sums") || n == "checksums.txt" || n.ends_with("checksums.sha256")
        })
        .map(|a| a.browser_download_url.clone());
    let sig_name = format!("{asset_name}.sig");
    let sig = release.assets.iter().find(|a| a.name == sig_name).map(|a| a.browser_download_url.clone());
    (sums, sig)
}

/// Queue an install (or update) of `product_id`. `tag = None` means the channel's latest.
pub async fn enqueue(core: &SharedCore, app: &App, product_id: &str, tag: Option<String>) -> anyhow::Result<u64> {
    enqueue_with(core, app, product_id, tag, EnqueueOpts::default()).await
}

pub async fn enqueue_with(core: &SharedCore, app: &App, product_id: &str, tag: Option<String>, opts: EnqueueOpts) -> anyhow::Result<u64> {
    crate::hub::ensure_not_busy(core, product_id)?;
    let (product, release, asset) = resolve_release(core, product_id, tag.as_deref()).await?;
    let installed = core.installed_app(&product.id);
    if installed.as_ref().is_some_and(|a| a.version(&release.tag_name).is_some()) {
        return Err(anyhow!("{} {} 已安裝；可用 cyw use {}@{} 或在版本管理中設為預設", product.id, release.tag_name, product.id, release.tag_name));
    }
    check_asset_url(&asset.url)?;
    let (mut sums_url, mut sig_url) = find_aux(&release, &asset.name);
    let mut signer_key = None;
    if product.source == crate::source::Source::Ce {
        // CE: the signed index names the signature file and the author key; no SHA256SUMS lookup by name guessing
        let repo = product.repo.clone().unwrap_or_default();
        let st = core.ce.read().unwrap();
        let idx = st.index.as_ref().ok_or_else(|| anyhow!("社群軟體索引尚未載入"))?;
        let sw = idx.find(&product.id).ok_or_else(|| anyhow!("CE 軟體庫中沒有 {}", product.id))?;
        let a = sw
            .versions
            .iter()
            .find(|v| v.tag == release.tag_name)
            .and_then(|v| v.assets.iter().find(|a| a.name == asset.name))
            .ok_or_else(|| anyhow!("CE 索引中找不到 {}", asset.name))?;
        sums_url = None;
        sig_url = Some(crate::ce::asset_url(&repo, &release.tag_name, &a.signature));
        signer_key = product.minisign_public_key.clone();
    }
    let id = core.jobs.next_id.fetch_add(1, Ordering::SeqCst);
    let info = JobInfo {
        id,
        product_id: product.id.clone(),
        product_name: product.name.clone(),
        tag: release.tag_name.clone(),
        purpose: if installed.is_some() { "update".into() } else { "install".into() },
        total: asset.size,
        asset,
        sums_url,
        sig_url,
        state: JobState::Queued,
        downloaded: 0,
        speed: 0,
        resumed_from: 0,
        error: None,
        verification: None,
        created_at: now_secs(),
        finished_at: None,
        expected_sha256: None,
        signature: None,
        source: product.source,
        signer_key,
        make_default: opts.make_default,
        keep: opts.keep,
        published_at: release.published_at.clone(),
        data_schema: release.body.as_deref().and_then(crate::versions::declared_schema),
        notes: release.body.as_deref().map(crate::versions::clip_notes),
        channel: Some(crate::github::classify(&release)),
    };
    {
        let mut slots = core.jobs.slots.lock().unwrap();
        slots.push(Slot { info: info.clone(), ctrl: Arc::new(AtomicU8::new(RUN)), running: false });
        core.jobs.persist_locked(&slots);
    }
    emit(app, &info);
    pump(core, app);
    Ok(id)
}

/// Only HTTPS GitHub URLs. Debug builds running an integration test with a local release folder
/// (`PIKARA_CYW_TEST_RELEASES`) may also use `file:` URLs inside that folder; release builds never.
fn check_asset_url(url: &str) -> anyhow::Result<()> {
    #[cfg(debug_assertions)]
    if crate::github::test_file_url(url).is_some() {
        return Ok(());
    }
    pikara_secure::net::check_url(url, pikara_secure::net::GITHUB_HOSTS)?;
    Ok(())
}

pub fn pause(core: &SharedCore, app: &App, id: u64) {
    if let Some(info) = core.jobs.with(id, true, |s| {
        if s.running {
            if s.info.state == JobState::Downloading {
                s.ctrl.store(PAUSE, Ordering::SeqCst);
            }
        } else if s.info.state == JobState::Queued {
            s.info.state = JobState::Paused;
        }
        s.info.clone()
    }) {
        emit(app, &info);
    }
}

pub fn resume(core: &SharedCore, app: &App, id: u64) {
    if let Some(info) = core.jobs.with(id, true, |s| {
        if !s.running && matches!(s.info.state, JobState::Paused | JobState::Failed) {
            s.info.state = JobState::Queued;
            s.info.error = None;
            s.ctrl.store(RUN, Ordering::SeqCst);
        }
        s.info.clone()
    }) {
        emit(app, &info);
    }
    pump(core, app);
}

pub fn cancel(core: &SharedCore, app: &App, id: u64) {
    let info = core.jobs.with(id, true, |s| {
        if s.running {
            if matches!(s.info.state, JobState::Downloading) {
                s.ctrl.store(CANCEL, Ordering::SeqCst);
            }
        } else if s.info.state.is_active() {
            s.info.state = JobState::Canceled;
            s.info.finished_at = Some(now_secs());
        }
        s.info.clone()
    });
    if let Some(info) = info {
        if info.state == JobState::Canceled {
            let _ = std::fs::remove_file(part_path(core, &info));
        }
        emit(app, &info);
    }
}

/// Queue a CYW self-update whose URL, SHA-256 and signature come from the verified manifest.
pub fn enqueue_self_update(core: &SharedCore, app: &App, version: &str, entry: &pikara_secure::manifest::PlatformEntry, kind: crate::install::InstallKind) -> anyhow::Result<u64> {
    use crate::selfupdate::PRODUCT_ID;
    crate::hub::ensure_not_busy(core, PRODUCT_ID)?;
    pikara_secure::net::check_url(&entry.url, pikara_secure::net::GITHUB_HOSTS)?;
    let name = entry.url.rsplit('/').next().unwrap_or("cyw-update").to_string();
    let id = core.jobs.next_id.fetch_add(1, Ordering::SeqCst);
    let info = JobInfo {
        id,
        product_id: PRODUCT_ID.into(),
        product_name: "Create Your World.".into(),
        tag: version.trim_start_matches('v').to_string(),
        purpose: "self-update".into(),
        total: entry.size,
        asset: SelectedAsset { name, size: entry.size, url: entry.url.clone(), digest: Some(format!("sha256:{}", entry.sha256)), kind, launch: None },
        sums_url: None,
        sig_url: None,
        state: JobState::Queued,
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
        make_default: Some(true),
        keep: false,
        published_at: None,
        notes: None,
        data_schema: None,
        channel: None,
    };
    {
        let mut slots = core.jobs.slots.lock().unwrap();
        slots.push(Slot { info: info.clone(), ctrl: Arc::new(AtomicU8::new(RUN)), running: false });
        core.jobs.persist_locked(&slots);
    }
    emit(app, &info);
    pump(core, app);
    Ok(id)
}

/// Start queued jobs while there is capacity.
pub fn pump(core: &SharedCore, app: &App) {
    let max = core.settings.read().unwrap().max_concurrent_downloads.max(1) as usize;
    let mut start = vec![];
    {
        let mut slots = core.jobs.slots.lock().unwrap();
        let mut running = slots.iter().filter(|s| s.running).count();
        for s in slots.iter_mut() {
            if running >= max {
                break;
            }
            if !s.running && s.info.state == JobState::Queued {
                s.running = true;
                s.info.state = JobState::Downloading;
                s.ctrl.store(RUN, Ordering::SeqCst);
                running += 1;
                start.push((s.info.id, s.ctrl.clone()));
            }
        }
    }
    for (id, ctrl) in start {
        let core = core.clone();
        let app2 = app.clone();
        app.spawn(Box::pin(async move { run_job(core, app2, id, ctrl).await }));
    }
}

async fn run_job(core: SharedCore, app: App, id: u64, ctrl: Arc<AtomicU8>) {
    let outcome = process(&core, &app, id, &ctrl).await;
    let info = core.jobs.with(id, true, |s| {
        s.running = false;
        s.info.speed = 0;
        match &outcome {
            Ok(()) => {
                s.info.state = JobState::Completed;
                s.info.finished_at = Some(now_secs());
            }
            Err(End::Paused) => s.info.state = JobState::Paused,
            Err(End::Canceled) => {
                s.info.state = JobState::Canceled;
                s.info.finished_at = Some(now_secs());
            }
            Err(End::Failed(msg)) => {
                s.info.state = JobState::Failed;
                s.info.error = Some(msg.clone());
                s.info.finished_at = Some(now_secs());
            }
        }
        s.info.clone()
    });
    if let Some(info) = info {
        if info.state == JobState::Canceled {
            let _ = std::fs::remove_file(part_path(&core, &info));
        }
        emit(&app, &info);
        if info.state == JobState::Completed {
            core.notify_apps_changed(&app);
        }
    }
    pump(&core, &app);
}

fn set_state(core: &SharedCore, app: &App, id: u64, state: JobState) {
    if let Some(info) = core.jobs.with(id, true, |s| {
        s.info.state = state;
        s.info.speed = 0;
        s.info.clone()
    }) {
        emit(app, &info);
    }
}

async fn process(core: &SharedCore, app: &App, id: u64, ctrl: &Arc<AtomicU8>) -> Result<(), End> {
    let info = core.jobs.info(id).ok_or(End::Canceled)?;
    // one download + install per product across all CYW processes (GUI, cyw, SSH sessions)
    let _product_lock = crate::lock::product(&core.paths, &info.product_id)
        .map_err(|e| End::Failed(e.to_string()))?
        .ok_or_else(|| End::Failed(format!("{} 正在由另一個 Create Your World 程序安裝或更新，請稍後再試", info.product_name)))?;
    let file = download(core, app, &info, ctrl).await?;

    // ---- verification --------------------------------------------------------------
    set_state(core, app, id, JobState::Verifying);
    if info.purpose == "self-update" {
        return finish_self_update(core, app, &info, file).await;
    }
    // the job's own source decides the trust root (not the current mode)
    let product = match trusted_product(core, &info) {
        Ok(p) => p,
        Err(e) => {
            let _ = std::fs::remove_file(&file);
            return Err(End::Failed(format!("{e:#}")));
        }
    };
    let report = verify_download(core, &info, &product, &file).await?;
    core.jobs.with(id, true, |s| s.info.verification = Some(report.clone()));
    if report.any_failed() {
        // A corrupted or tampered file must not be resumed from — throw it away.
        let _ = std::fs::remove_file(&file);
        let why = [&report.github_digest, &report.checksum_file, &report.signature]
            .iter()
            .find(|c| c.status == CheckStatus::Failed)
            .map(|c| c.detail.clone())
            .unwrap_or_default();
        return Err(End::Failed(format!("驗證失敗，已刪除下載的檔案：{why}")));
    }

    // ---- installation --------------------------------------------------------------
    set_state(core, app, id, JobState::Installing);
    let apps_root = core.paths.apps.clone();
    let (pid, tag, asset, f2) = (info.product_id.clone(), info.tag.clone(), info.asset.clone(), file.clone());
    let (dir, launch) = tokio::task::spawn_blocking(move || install::install(&apps_root, &pid, &tag, &asset, &f2))
        .await
        .map_err(|e| End::Failed(e.to_string()))?
        .map_err(|e| End::Failed(format!("安裝失敗（原有版本未受影響）：{e:#}")))?;

    // large files identical to another version's become links to one shared copy (see `shared`)
    let (paths, owner, d2) = (core.paths.clone(), crate::shared::owner(&info.product_id, &info.tag), dir.clone());
    let shared = tokio::task::spawn_blocking(move || crate::shared::link_version(&paths, &owner, &d2)).await.ok().and_then(|r| r.ok()).unwrap_or_default();

    let keep = core.settings.read().unwrap().keep_previous_versions as usize;
    let channel = info.channel.unwrap_or_else(|| crate::github::classify_tag(&info.tag, false));
    let compat = crate::versions::derive_compat(&info.tag, info.data_schema);
    let installed = core.modify_installed(|db| {
        let entry = db.apps.entry(info.product_id.clone()).or_insert_with(|| InstalledApp {
            product_id: info.product_id.clone(),
            current: info.tag.clone(),
            versions: vec![],
            on_path: false,
            source: info.source,
            default_pinned: false,
        });
        // official and CE records never mix: a version signed under one trust root can't join the other's record
        if entry.source != info.source {
            anyhow::bail!("{} 已以另一個來源安裝，拒絕覆蓋", info.product_id);
        }
        let first = entry.current_version().is_none() || entry.versions.is_empty();
        entry.versions.retain(|v| v.tag != info.tag);
        entry.versions.push(InstalledVersion {
            tag: info.tag.clone(),
            dir: dir.clone(),
            launch: launch.clone(),
            kind: info.asset.kind,
            asset_name: info.asset.name.clone(),
            size: info.total,
            verification: report.clone(),
            installed_at: now_secs(),
            channel: Some(channel),
            published_at: info.published_at.clone(),
            notes: info.notes.clone(),
            keep: info.keep,
            data_compat: Some(compat.clone()),
            shared: shared.clone(),
        });
        let make = match info.make_default {
            Some(true) => true,
            Some(false) => first,
            None => first || !entry.default_pinned,
        };
        if make {
            entry.current = info.tag.clone();
        }
        if !info.keep {
            prune_versions(&core.paths, entry, keep, channel, &info.tag);
        }
        Ok(())
    });
    if let Err(e) = installed {
        // the record was not written: don't leave an orphaned folder (or shared-store references) behind
        let _ = install::uninstall_dir(&dir, info.asset.kind);
        let _ = crate::shared::release(&core.paths, &crate::shared::owner(&info.product_id, &info.tag));
        return Err(End::Failed(format!("{e:#}")));
    }
    let _ = std::fs::remove_file(&file);
    if info.source == crate::source::Source::Ce {
        crate::ce::report_download(core, &info.product_id, &info.tag).await;
    }

    if core.settings.read().unwrap().launch_after_install && info.make_default != Some(false) {
        let _ = crate::hub::launch_current(core, &info.product_id);
    }
    Ok(())
}

/// The package to verify a job against, chosen by the job's recorded source:
/// * official → the bundled catalog entry (its own catalog key, if any); never a CE key;
/// * ce → the verified CE index entry; the signature is mandatory and must come from the author key recorded at
///   enqueue, which must still be the reviewed key in the current index (a rotated key needs a fresh download).
pub fn trusted_product(core: &crate::hub::Core, info: &JobInfo) -> anyhow::Result<crate::catalog::Product> {
    let p = core.product_for(&info.product_id, info.source)?;
    match info.source {
        crate::source::Source::Official => {
            if info.signer_key.is_some() {
                anyhow::bail!("官方軟體的下載工作不可指定其他簽章金鑰");
            }
        }
        crate::source::Source::Ce => {
            let key = p.minisign_public_key.as_deref().ok_or_else(|| anyhow!("CE 軟體缺少作者金鑰"))?;
            let recorded = info.signer_key.as_deref().ok_or_else(|| anyhow!("CE 下載工作缺少作者金鑰紀錄"))?;
            if !pikara_secure::keys::same_key(key, recorded) {
                anyhow::bail!("作者金鑰已變更，請重新下載");
            }
            if pikara_secure::keys::same_key(key, pikara_secure::keys::PIKARA_RELEASE_PUBKEY) {
                anyhow::bail!("CE 軟體不可使用 Pikara 官方金鑰");
            }
            if info.sig_url.is_none() {
                anyhow::bail!("CE 軟體必須附有作者簽章");
            }
        }
    }
    Ok(p)
}

/// SHA-256 + minisign (compiled-in Pikara key) in one streaming pass; neither can be skipped.
async fn finish_self_update(core: &SharedCore, app: &App, info: &JobInfo, file: PathBuf) -> Result<(), End> {
    let (sha, sig) = match (&info.expected_sha256, &info.signature) {
        (Some(a), Some(b)) => (a.clone(), b.clone()),
        _ => {
            let _ = std::fs::remove_file(&file);
            return Err(End::Failed("缺少 SHA-256 或簽章，拒絕安裝".into()));
        }
    };
    let f = file.clone();
    let res = tokio::task::spawn_blocking(move || pikara_secure::artifact::verify_file(&f, &sha, &sig, pikara_secure::keys::PIKARA_RELEASE_PUBKEY))
        .await
        .map_err(|e| End::Failed(e.to_string()))?;
    match res {
        Ok(actual) => {
            let report = VerifyReport {
                sha256: actual,
                github_digest: Check::new(CheckStatus::Passed, "與已簽章 update.json 中的 SHA-256 相符"),
                checksum_file: Check::new(CheckStatus::NotAvailable, "自身更新以已簽章的 update.json 為準"),
                signature: Check::new(CheckStatus::Passed, "Pikara 發布簽章有效（內建公鑰）"),
            };
            core.jobs.with(info.id, true, |s| s.info.verification = Some(report));
            crate::selfupdate::staged(core, app, &info.tag, file, info.asset.kind).map_err(|e| End::Failed(e.to_string()))?;
            Ok(())
        }
        Err(e) => {
            let _ = std::fs::remove_file(&file);
            let msg = format!("安全驗證失敗，已刪除下載的檔案且不會安裝：{e}");
            crate::selfupdate::failed(core, app, msg.clone(), true);
            Err(End::Failed(msg))
        }
    }
}

async fn fetch_text(core: &SharedCore, url: &str) -> anyhow::Result<String> {
    #[cfg(debug_assertions)]
    if let Some(p) = crate::github::test_file_url(url) {
        return Ok(std::fs::read_to_string(p)?);
    }
    let resp = core.http.get(url).timeout(Duration::from_secs(30)).send().await?;
    if !resp.status().is_success() {
        return Err(anyhow!("HTTP {}", resp.status().as_u16()));
    }
    Ok(resp.text().await?)
}

async fn verify_download(core: &SharedCore, info: &JobInfo, product: &crate::catalog::Product, file: &PathBuf) -> Result<VerifyReport, End> {
    let f = file.clone();
    let sha = tokio::task::spawn_blocking(move || verify::sha256_file(&f)).await.map_err(|e| End::Failed(e.to_string()))??;

    let github_digest = verify::check_github_digest(&sha, info.asset.digest.as_deref());
    let checksum_file = match &info.sums_url {
        Some(url) => match fetch_text(core, url).await {
            Ok(text) => verify::check_sums_file(&sha, Some(&text), &info.asset.name),
            Err(e) => Check::new(CheckStatus::Failed, format!("無法下載 SHA256SUMS：{e}")),
        },
        None => verify::check_sums_file(&sha, None, &info.asset.name),
    };
    let signature = match (&product.minisign_public_key, &info.sig_url) {
        (None, Some(_)) => Check::new(CheckStatus::NotConfigured, "發布附有簽章，但產品清單未設定公鑰，無法驗證"),
        (None, None) => Check::new(CheckStatus::NotConfigured, "此產品尚未設定發布簽章公鑰"),
        (Some(_), None) => Check::new(CheckStatus::Failed, "產品要求簽章，但此版本缺少 .sig 檔"),
        (Some(key), Some(url)) => match fetch_text(core, url).await {
            Ok(sig) => {
                let (key, f, sha2) = (key.clone(), file.clone(), sha.clone());
                match tokio::task::spawn_blocking(move || verify::verify_minisign(&key, &sig, &f, &sha2)).await {
                    Ok(Ok(())) => Check::new(CheckStatus::Passed, "minisign 簽章有效"),
                    Ok(Err(e)) => Check::new(CheckStatus::Failed, format!("簽章無效：{e}")),
                    Err(e) => Check::new(CheckStatus::Failed, e.to_string()),
                }
            }
            Err(e) => Check::new(CheckStatus::Failed, format!("無法下載簽章：{e}")),
        },
    };
    Ok(VerifyReport { sha256: sha, github_digest, checksum_file, signature })
}

async fn download(core: &SharedCore, app: &App, info: &JobInfo, ctrl: &Arc<AtomicU8>) -> Result<PathBuf, End> {
    let part = part_path(core, info);
    let total = info.total;
    let mut have = tokio::fs::metadata(&part).await.map(|m| m.len()).unwrap_or(0);
    if total > 0 && have > total {
        have = 0;
        let _ = tokio::fs::remove_file(&part).await;
    }
    if total > 0 && have == total {
        core.jobs.with(info.id, false, |s| s.info.downloaded = have);
        return Ok(part);
    }
    #[cfg(debug_assertions)]
    if let Some(src) = crate::github::test_file_url(&info.asset.url) {
        // integration tests: a local release folder stands in for GitHub (debug builds only)
        tokio::fs::copy(&src, &part).await?;
        let n = tokio::fs::metadata(&part).await?.len();
        core.jobs.with(info.id, true, |s| s.info.downloaded = n);
        if total > 0 && n != total {
            return Err(End::Failed(format!("下載不完整（{n}/{total} 位元組）")));
        }
        return Ok(part);
    }

    let mut req = core.http.get(&info.asset.url).header(ACCEPT, "application/octet-stream");
    if have > 0 {
        req = req.header(RANGE, format!("bytes={have}-"));
    }
    let resp = req.send().await.map_err(|e| End::Failed(format!("下載失敗：{}", crate::github::short_err(&e))))?;
    let status = resp.status();
    let mut file = if status == StatusCode::PARTIAL_CONTENT && have > 0 {
        tokio::fs::OpenOptions::new().append(true).open(&part).await?
    } else if status.is_success() {
        have = 0; // server ignored the range: start over
        tokio::fs::File::create(&part).await?
    } else if status == StatusCode::RANGE_NOT_SATISFIABLE {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(End::Failed("伺服器拒絕續傳，已清除暫存檔，請按「重試」重新下載".into()));
    } else {
        return Err(End::Failed(format!("下載失敗：HTTP {}", status.as_u16())));
    };

    let resumed_from = have;
    let mut stream = resp.bytes_stream();
    let mut last_emit = Instant::now();
    let mut last_bytes = have;
    let mut speed: f64 = 0.0;
    let mut idle = 0u32;
    core.jobs.with(info.id, false, |s| {
        s.info.resumed_from = resumed_from;
        s.info.downloaded = have;
    });

    loop {
        match ctrl.load(Ordering::SeqCst) {
            PAUSE => {
                file.flush().await?;
                return Err(End::Paused);
            }
            CANCEL => return Err(End::Canceled),
            _ => {}
        }
        let next = match tokio::time::timeout(Duration::from_secs(1), stream.next()).await {
            Err(_) => {
                idle += 1;
                if idle >= STALL_SECS {
                    file.flush().await?;
                    return Err(End::Failed("下載停滯超過 60 秒，可按「重試」從中斷處繼續".into()));
                }
                continue;
            }
            Ok(n) => n,
        };
        idle = 0;
        match next {
            None => break,
            Some(Err(e)) => {
                file.flush().await?;
                return Err(End::Failed(format!("連線中斷：{}，可按「重試」從中斷處繼續", crate::github::short_err(&e))));
            }
            Some(Ok(chunk)) => {
                file.write_all(&chunk).await?;
                have += chunk.len() as u64;
            }
        }
        let dt = last_emit.elapsed();
        if dt >= Duration::from_millis(250) {
            let inst = (have - last_bytes) as f64 / dt.as_secs_f64();
            speed = if speed == 0.0 { inst } else { speed * 0.7 + inst * 0.3 };
            last_emit = Instant::now();
            last_bytes = have;
            if let Some(i) = core.jobs.with(info.id, false, |s| {
                s.info.downloaded = have;
                s.info.speed = speed as u64;
                s.info.clone()
            }) {
                emit(app, &i);
            }
        }
    }
    file.flush().await?;
    drop(file);
    if total > 0 && have != total {
        return Err(End::Failed(format!("下載不完整（{have}/{total} 位元組），可按「重試」繼續")));
    }
    if let Some(i) = core.jobs.with(info.id, true, |s| {
        s.info.downloaded = have;
        s.info.clone()
    }) {
        emit(app, &i);
    }
    Ok(part)
}
