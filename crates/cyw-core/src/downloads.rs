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
use std::path::{Path, PathBuf};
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
    /// Companion files of this release (asset packs, …) with their own progress; see `companion`.
    #[serde(default)]
    pub companions: Vec<crate::companion::CompanionPlan>,
}

/// How a queued install treats the versions already installed.
#[derive(Debug, Clone, Copy, Default)]
pub struct EnqueueOpts {
    pub make_default: Option<bool>,
    pub keep: bool,
}

pub(crate) struct Slot {
    pub(crate) info: JobInfo,
    ctrl: Arc<AtomicU8>,
    pub(crate) running: bool,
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

pub(crate) enum End {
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
        let mut dropped = false;
        for mut info in p.jobs {
            // CYW 0.1.x kept its own update in this queue; it now has its own store and is never restored here
            if info.purpose == "self-update" {
                dropped = true;
                continue;
            }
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
        if dropped {
            // rewrite the product queue once so the old self-update record is gone from it for good
            self.persist_locked(&slots);
        }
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

    pub(crate) fn with<R>(&self, id: u64, persist: bool, f: impl FnOnce(&mut Slot) -> R) -> Option<R> {
        let mut slots = self.slots.lock().unwrap();
        let r = slots.iter_mut().find(|s| s.info.id == id).map(f);
        if persist {
            self.persist_locked(&slots);
        }
        r
    }

    pub(crate) fn info(&self, id: u64) -> Option<JobInfo> {
        self.with(id, false, |s| s.info.clone())
    }

    /// Add a job (fresh id) that the caller runs itself; returns its id and control flag.
    pub(crate) fn add(&self, mut info: JobInfo) -> (u64, Arc<AtomicU8>) {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        info.id = id;
        let ctrl = Arc::new(AtomicU8::new(RUN));
        let mut slots = self.slots.lock().unwrap();
        slots.push(Slot { info, ctrl: ctrl.clone(), running: true });
        self.persist_locked(&slots);
        (id, ctrl)
    }

    pub fn clear_finished(&self) {
        let mut slots = self.slots.lock().unwrap();
        slots.retain(|s| s.info.state.is_active() || s.running);
        self.persist_locked(&slots);
    }
}

/// Product download jobs. CYW's own self-update uses `selfupdate::JOB_TOPIC` and its own job store.
pub const JOB_TOPIC: &str = "downloads://job";

fn emit(app: &App, info: &JobInfo) {
    emit_to(app, JOB_TOPIC, info);
}

pub(crate) fn emit_to(app: &App, topic: &str, info: &JobInfo) {
    let _ = app.emit(topic, info);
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
    let companions = crate::companion::resolve(&product, &release, &core.platform)?;
    for c in &companions {
        check_asset_url(&c.url)?;
        if let Some(u) = &c.sig_url {
            check_asset_url(u)?;
        }
        if c.name == asset.name {
            return Err(anyhow!("{} 同時符合主程式與附屬檔規則，拒絕安裝", c.name));
        }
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
        companions,
    };
    // clear error now rather than after a long download (checked again when the job starts)
    crate::companion::check_space(&space_needs(core, &info, None))?;
    {
        let mut slots = core.jobs.slots.lock().unwrap();
        slots.push(Slot { info: info.clone(), ctrl: Arc::new(AtomicU8::new(RUN)), running: false });
        core.jobs.persist_locked(&slots);
    }
    emit(app, &info);
    pump(core, app);
    Ok(id)
}

/// Only HTTPS GitHub URLs. Test builds (debug or `test-feed`) with a test feed may also use `file:` URLs inside it;
/// release builds never.
fn check_asset_url(url: &str) -> anyhow::Result<()> {
    #[cfg(any(debug_assertions, feature = "test-feed"))]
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
    let sums_text = match (&info.sums_url, info.companions.is_empty()) {
        (Some(u), false) => Some(fetch_text(core, u).await.map_err(|e| e.to_string())),
        _ => None,
    };
    let sums_ok = sums_text.as_ref().and_then(|r| r.as_ref().ok()).map(String::as_str);
    crate::companion::check_space(&space_needs(core, &info, sums_ok)).map_err(|e| End::Failed(format!("{e:#}")))?;
    let file = download(core, app, &info, ctrl).await?;

    // ---- verification --------------------------------------------------------------
    set_state(core, app, id, JobState::Verifying);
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

    // ---- companion files: downloaded (or reused from the store) and verified before anything is installed ----
    let ready = prepare_companions(core, app, id, ctrl, &product, &info, sums_text).await?;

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

    // companions go into the new version folder (after the shared-store pass, so they are not hashed twice); on
    // any failure the new version is removed again and the installed versions stay as they were
    let owner = crate::shared::owner(&info.product_id, &info.tag);
    let placed = {
        let (paths, plans, d2, l2, o2) = (core.paths.clone(), info.companions.clone(), dir.clone(), launch.clone(), owner.clone());
        tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<crate::companion::InstalledCompanion>> {
            let mut out = vec![];
            for r in ready {
                out.push(crate::companion::place(&paths, &plans[r.idx], &r.sha, &d2, &l2, r.reused, r.report)?);
            }
            crate::companion::add_refs(&paths, &o2, &out.iter().map(|c| c.sha256.clone()).collect::<Vec<_>>())?;
            Ok(out)
        })
        .await
        .map_err(|e| anyhow!(e.to_string()))
        .and_then(|r| r)
    };
    let placed = match placed {
        Ok(p) => p,
        Err(e) => {
            let _ = install::uninstall_dir(&dir, info.asset.kind);
            let _ = crate::shared::release(&core.paths, &owner);
            return Err(End::Failed(format!("安裝附屬檔失敗（原有版本未受影響）：{e:#}")));
        }
    };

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
            accepted: false,
            companions: placed.clone(),
        });
        let make = match info.make_default {
            Some(true) => true,
            Some(false) => first,
            None => first || !entry.default_pinned,
        };
        if make {
            entry.current = info.tag.clone();
        }
        // products that require acceptance keep every older version until the new one has started successfully
        // (`launch::accept`); the others prune right away
        if !info.keep && !product.accept_before_prune {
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
        let _ = crate::hub::open_default(core, app, &info.product_id);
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

async fn fetch_text(core: &SharedCore, url: &str) -> anyhow::Result<String> {
    #[cfg(any(debug_assertions, feature = "test-feed"))]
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
    let checksum_file = if product.require_checksum_file { verify::required(checksum_file) } else { checksum_file };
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
    fetch_to(core, app, &core.jobs, JOB_TOPIC, info, ctrl, part_path(core, info)).await
}

/// The byte transport only (resumable HTTPS download with progress into `jobs` / `topic`). Shared by product
/// installs and CYW's self-update, which each keep their own job store, state, verification and UI.
pub(crate) async fn fetch_to(core: &SharedCore, app: &App, jobs: &DownloadManager, topic: &str, info: &JobInfo, ctrl: &Arc<AtomicU8>, part: PathBuf) -> Result<PathBuf, End> {
    let mut on = |p: Progress| {
        if let Some(i) = jobs.with(info.id, p.persist, |s| {
            s.info.downloaded = p.have;
            s.info.speed = p.speed;
            s.info.resumed_from = p.resumed_from;
            s.info.clone()
        }) {
            emit_to(app, topic, &i);
        }
    };
    transfer(core, &info.asset.url, info.total, &part, ctrl, &mut on).await?;
    Ok(part)
}

/// Progress of one transfer.
pub(crate) struct Progress {
    pub have: u64,
    pub speed: u64,
    pub resumed_from: u64,
    /// Worth writing to the job store (start / end), not just showing.
    pub persist: bool,
}

/// Download `url` into `part`, continuing from what `part` already holds (HTTP `Range`). Honors pause / cancel,
/// gives up after 60 s without data; the `.part` file is kept so the next attempt resumes.
pub(crate) async fn transfer(core: &SharedCore, url: &str, total: u64, part: &Path, ctrl: &Arc<AtomicU8>, on: &mut (dyn FnMut(Progress) + Send)) -> Result<(), End> {
    let mut have = tokio::fs::metadata(part).await.map(|m| m.len()).unwrap_or(0);
    if total > 0 && have > total {
        have = 0;
        let _ = tokio::fs::remove_file(part).await;
    }
    if total > 0 && have == total {
        on(Progress { have, speed: 0, resumed_from: have, persist: false });
        return Ok(());
    }
    #[cfg(any(debug_assertions, feature = "test-feed"))]
    if let Some(src) = crate::github::test_file_url(url) {
        // tests: a local release folder stands in for GitHub (debug / test-feed builds only)
        let cut = std::env::var("PIKARA_CYW_TEST_FEED_CUT").ok().and_then(|v| v.parse().ok());
        return copy_local(&src, part, total, have, ctrl, cut, on).await;
    }

    let mut req = core.http.get(url).header(ACCEPT, "application/octet-stream");
    if have > 0 {
        req = req.header(RANGE, format!("bytes={have}-"));
    }
    let resp = req.send().await.map_err(|e| End::Failed(format!("下載失敗：{}", crate::github::short_err(&e))))?;
    let status = resp.status();
    let mut file = if status == StatusCode::PARTIAL_CONTENT && have > 0 {
        tokio::fs::OpenOptions::new().append(true).open(part).await?
    } else if status.is_success() {
        have = 0; // server ignored the range: start over
        tokio::fs::File::create(part).await?
    } else if status == StatusCode::RANGE_NOT_SATISFIABLE {
        let _ = tokio::fs::remove_file(part).await;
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
    on(Progress { have, speed: 0, resumed_from, persist: false });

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
            on(Progress { have, speed: speed as u64, resumed_from, persist: false });
        }
    }
    file.flush().await?;
    drop(file);
    if total > 0 && have != total {
        return Err(End::Failed(format!("下載不完整（{have}/{total} 位元組），可按「重試」繼續")));
    }
    on(Progress { have, speed: 0, resumed_from, persist: true });
    Ok(())
}

/// Test feed (debug / test-feed builds only): copy a local file the way a download would arrive — resuming from
/// `have`, honoring pause / cancel. `PIKARA_CYW_TEST_FEED_CUT=<bytes>` breaks every attempt on a file larger than
/// that after that many bytes ("connection lost"), to test resume and retry.
#[cfg(any(debug_assertions, feature = "test-feed"))]
async fn copy_local(src: &Path, part: &Path, total: u64, mut have: u64, ctrl: &Arc<AtomicU8>, cut: Option<u64>, on: &mut (dyn FnMut(Progress) + Send)) -> Result<(), End> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let len = tokio::fs::metadata(src).await?.len();
    if have > len {
        have = 0;
    }
    let mut input = tokio::fs::File::open(src).await?;
    input.seek(std::io::SeekFrom::Start(have)).await?;
    let mut out = if have > 0 { tokio::fs::OpenOptions::new().append(true).open(part).await? } else { tokio::fs::File::create(part).await? };
    let resumed_from = have;
    on(Progress { have, speed: 0, resumed_from, persist: false });
    let cut = cut.filter(|n| *n > 0 && len > *n);
    let mut buf = vec![0u8; 1 << 20];
    let mut this_run = 0u64;
    loop {
        match ctrl.load(Ordering::SeqCst) {
            PAUSE => {
                out.flush().await?;
                return Err(End::Paused);
            }
            CANCEL => return Err(End::Canceled),
            _ => {}
        }
        let mut want = buf.len();
        if let Some(c) = cut {
            if this_run >= c {
                out.flush().await?;
                on(Progress { have, speed: 0, resumed_from, persist: true });
                return Err(End::Failed(format!("連線中斷（測試來源：每次最多傳 {c} 位元組），可按「重試」從中斷處繼續")));
            }
            want = want.min((c - this_run) as usize);
        }
        let n = input.read(&mut buf[..want]).await?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).await?;
        have += n as u64;
        this_run += n as u64;
        on(Progress { have, speed: 0, resumed_from, persist: false });
    }
    out.flush().await?;
    on(Progress { have, speed: 0, resumed_from, persist: true });
    if total > 0 && have != total {
        return Err(End::Failed(format!("下載不完整（{have}/{total} 位元組）")));
    }
    Ok(())
}

// ------------------------------------------------------------------------------------------ companions

/// Download attempts per companion file (each resumes from the `.part` of the previous one).
const COMPANION_ATTEMPTS: u32 = 4;

fn retry_delay(attempt: u32) -> Duration {
    Duration::from_secs((1u64 << attempt.saturating_sub(1).min(3)).min(8))
}

/// `.part` of a companion download, named by its expected content so an interrupted download is resumed by any
/// later install that needs the same file.
fn companion_part(paths: &crate::paths::Paths, plan: &crate::companion::CompanionPlan, expected: Option<&str>) -> PathBuf {
    let key = match expected {
        Some(sha) => sha.to_string(),
        None => format!("{}-{}", sanitize_component(&plan.name), plan.size),
    };
    paths.downloads.join(format!("companion-{}-{key}.part", sanitize_component(&plan.id)))
}

/// What a job will write, per folder (see `companion::check_space`, which adds up folders on one volume).
pub fn space_needs(core: &crate::hub::Core, info: &JobInfo, sums: Option<&str>) -> Vec<(PathBuf, u64)> {
    let part_len = |p: &Path| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    let main_part = core.paths.downloads.join(format!(
        "{}-{}-{}.part",
        crate::source::fs_key(&info.product_id),
        sanitize_component(&info.tag),
        sanitize_component(&info.asset.name)
    ));
    let mut needs = vec![(core.paths.downloads.clone(), info.total.saturating_sub(part_len(&main_part)))];
    // installed size: a single file is copied once; archives / installers unpack to (roughly) up to 3×
    let factor = match info.asset.kind {
        install::InstallKind::Portable | install::InstallKind::AppImage => 1,
        _ => 3,
    };
    needs.push((core.paths.apps.clone(), info.total.saturating_mul(factor)));
    let store = crate::companion::store_dir(&core.paths);
    let other_volume = crate::companion::volume_key(&store) != crate::companion::volume_key(&core.paths.downloads);
    for c in &info.companions {
        let expected = crate::companion::expected_sha(c, sums).ok().flatten().or_else(|| c.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")).map(str::to_ascii_lowercase));
        if expected.as_deref().is_some_and(|sha| crate::companion::lookup(&core.paths, sha, c.size).is_some()) {
            continue; // already stored: placed with a hard link, nothing to download
        }
        let part = companion_part(&core.paths, c, expected.as_deref());
        needs.push((core.paths.downloads.clone(), c.size.saturating_sub(part_len(&part))));
        if other_volume {
            needs.push((store.clone(), c.size));
        }
    }
    needs
}

/// A companion ready to be placed: in the store and verified.
pub(crate) struct ReadyCompanion {
    idx: usize,
    sha: String,
    reused: bool,
    report: VerifyReport,
}

fn set_companion(core: &SharedCore, app: &App, id: u64, idx: usize, persist: bool, f: impl FnOnce(&mut crate::companion::CompanionPlan)) {
    if let Some(info) = core.jobs.with(id, persist, |s| {
        if let Some(c) = s.info.companions.get_mut(idx) {
            f(c);
        }
        s.info.clone()
    }) {
        emit(app, &info);
    }
}

/// Verify a companion file (hashing on a worker thread).
async fn verify_companion(core: &SharedCore, plan: &crate::companion::CompanionPlan, product: &crate::catalog::Product, file: &Path, sums: &Option<Result<String, String>>) -> Result<VerifyReport, End> {
    let key = product.minisign_public_key.clone();
    let sig = match (&key, &plan.sig_url) {
        (Some(_), Some(u)) => Some(fetch_text(core, u).await.map_err(|e| e.to_string())),
        _ => None,
    };
    let (plan, file, sums, require_sums) = (plan.clone(), file.to_path_buf(), sums.clone(), product.require_checksum_file);
    tokio::task::spawn_blocking(move || -> anyhow::Result<VerifyReport> {
        let sha = verify::sha256_file(&file)?;
        let proofs = crate::companion::Proofs {
            sums: sums.as_ref().map(|r| r.as_ref().map(String::as_str).map_err(Clone::clone)),
            require_sums,
            key: key.as_deref(),
            sig,
        };
        Ok(crate::companion::evaluate(&plan, &file, &sha, &proofs))
    })
    .await
    .map_err(|e| End::Failed(e.to_string()))?
    .map_err(|e| End::Failed(format!("{e:#}")))
}

/// Bring every companion of the job into the store, verified: reuse a stored blob with the expected content (after
/// re-verifying it), otherwise download it (resuming, with retries) and verify it. A file that fails verification
/// is deleted and the job fails before anything is installed.
async fn prepare_companions(core: &SharedCore, app: &App, id: u64, ctrl: &Arc<AtomicU8>, product: &crate::catalog::Product, info: &JobInfo, sums: Option<Result<String, String>>) -> Result<Vec<ReadyCompanion>, End> {
    let mut ready = vec![];
    for (idx, plan) in info.companions.iter().enumerate() {
        let sums_ok = sums.as_ref().and_then(|r| r.as_ref().ok()).map(String::as_str);
        let expected = crate::companion::expected_sha(plan, sums_ok).map_err(|e| End::Failed(format!("{e:#}")))?;
        if let Some(blob) = expected.as_deref().and_then(|sha| crate::companion::lookup(&core.paths, sha, plan.size)) {
            set_companion(core, app, id, idx, false, |c| c.state = crate::companion::CompanionState::Verifying);
            let report = verify_companion(core, plan, product, &blob, &sums).await?;
            if !report.any_failed() && Some(report.sha256.as_str()) == expected.as_deref() {
                let sha = report.sha256.clone();
                let r2 = report.clone();
                set_companion(core, app, id, idx, true, |c| {
                    c.state = crate::companion::CompanionState::Reused;
                    c.sha256 = Some(sha);
                    c.downloaded = c.size;
                    c.verification = Some(r2);
                });
                ready.push(ReadyCompanion { idx, sha: report.sha256.clone(), reused: true, report });
                continue;
            }
            // the stored copy no longer matches (changed on disk): drop it and download again
            crate::companion::forget(&core.paths, expected.as_deref().unwrap_or_default());
        }

        let part = companion_part(&core.paths, plan, expected.as_deref());
        let mut attempt = 0;
        loop {
            attempt += 1;
            let have = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0).min(plan.size);
            set_companion(core, app, id, idx, true, |c| {
                c.state = crate::companion::CompanionState::Downloading;
                c.attempts = attempt;
                c.resumed_from = have;
                c.downloaded = have;
            });
            let mut on = |p: Progress| {
                if let Some(i) = core.jobs.with(id, p.persist, |s| {
                    if let Some(c) = s.info.companions.get_mut(idx) {
                        c.downloaded = p.have;
                        c.resumed_from = p.resumed_from;
                    }
                    s.info.speed = p.speed;
                    s.info.clone()
                }) {
                    emit(app, &i);
                }
            };
            match transfer(core, &plan.url, plan.size, &part, ctrl, &mut on).await {
                Ok(()) => break,
                Err(End::Failed(msg)) if attempt < COMPANION_ATTEMPTS => {
                    let _ = msg;
                    tokio::time::sleep(retry_delay(attempt)).await;
                }
                Err(End::Failed(msg)) => {
                    set_companion(core, app, id, idx, true, |c| c.state = crate::companion::CompanionState::Failed);
                    return Err(End::Failed(format!("附屬檔 {} 下載失敗（已重試 {} 次，已下載的部分會保留，重試時從中斷處繼續）：{msg}", plan.name, attempt - 1)));
                }
                Err(other) => return Err(other),
            }
        }

        set_companion(core, app, id, idx, false, |c| c.state = crate::companion::CompanionState::Verifying);
        let report = verify_companion(core, plan, product, &part, &sums).await?;
        let mismatch = expected.as_deref().is_some_and(|e| e != report.sha256);
        if report.any_failed() || mismatch {
            let _ = std::fs::remove_file(&part);
            let why = if mismatch { "SHA-256 與發布記錄不符".to_string() } else { crate::companion::first_failure(&report) };
            let r2 = report.clone();
            set_companion(core, app, id, idx, true, |c| {
                c.state = crate::companion::CompanionState::Failed;
                c.verification = Some(r2);
            });
            return Err(End::Failed(format!("附屬檔 {} 驗證失敗，已刪除下載的檔案，沒有安裝任何東西：{why}", plan.name)));
        }
        let (paths, p2, sha, f) = (core.paths.clone(), plan.clone(), report.sha256.clone(), part.clone());
        tokio::task::spawn_blocking(move || crate::companion::adopt(&paths, &p2, &sha, &f))
            .await
            .map_err(|e| End::Failed(e.to_string()))?
            .map_err(|e| End::Failed(format!("{e:#}")))?;
        let (sha, r2) = (report.sha256.clone(), report.clone());
        set_companion(core, app, id, idx, true, |c| {
            c.state = crate::companion::CompanionState::Ready;
            c.sha256 = Some(sha);
            c.verification = Some(r2);
        });
        ready.push(ReadyCompanion { idx, sha: report.sha256.clone(), reused: false, report });
    }
    Ok(ready)
}

#[cfg(test)]
mod restore_tests {
    #[test]
    fn a_0_1_x_self_update_job_is_removed_from_the_product_queue_file() {
        let dir = std::env::temp_dir().join(format!("cyw-restore-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("downloads.json");
        let job = |id: u64, purpose: &str| serde_json::json!({"id": id, "productId": "create-your-world", "productName": "CYW", "tag": "0.2.0-alpha", "purpose": purpose,
            "asset": {"name": "x", "size": 1, "url": "https://github.com/x", "digest": null, "kind": "nsis", "launch": null},
            "sumsUrl": null, "sigUrl": null, "state": "completed", "downloaded": 1, "total": 1, "speed": 0, "resumedFrom": 0, "error": null,
            "verification": null, "createdAt": 1, "finishedAt": 1});
        let mut product = job(2, "install");
        product["productId"] = "runX".into();
        std::fs::write(&f, serde_json::to_vec(&serde_json::json!({"next_id": 3, "jobs": [job(1, "self-update"), product]})).unwrap()).unwrap();
        let m = super::DownloadManager::new(f.clone());
        m.restore(&crate::catalog::load());
        assert_eq!(m.list().len(), 1);
        let on_disk = std::fs::read_to_string(&f).unwrap();
        assert!(!on_disk.contains("self-update") && on_disk.contains("runX"), "{on_disk}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod transfer_tests {
    use super::*;

    /// A transfer cut off mid-way keeps its `.part`; the next attempt continues from there (no byte re-read from
    /// the start) and the result is byte-identical.
    #[tokio::test]
    async fn interrupted_copy_resumes_from_the_part_file() {
        let dir = crate::testhttp::tmpdir("resume");
        let src = dir.join("pack.bin");
        let data: Vec<u8> = (0..(3 * 1024 * 1024 + 123)).map(|i| (i * 7 % 251) as u8).collect();
        std::fs::write(&src, &data).unwrap();
        let part = dir.join("pack.part");
        let ctrl = Arc::new(AtomicU8::new(RUN));
        let total = data.len() as u64;
        let mut starts = vec![];
        let mut attempts = 0;
        loop {
            attempts += 1;
            let have = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
            let mut on = |p: Progress| {
                if !p.persist && p.have == p.resumed_from {
                    starts.push(p.resumed_from);
                }
            };
            match copy_local(&src, &part, total, have, &ctrl, Some(1024 * 1024), &mut on).await {
                Ok(()) => break,
                Err(End::Failed(m)) => assert!(m.contains("連線中斷"), "{m}"),
                Err(_) => panic!("unexpected end"),
            }
            assert!(attempts < 10);
        }
        assert_eq!(attempts, 4, "1 MiB per attempt: 3 cut attempts + the last one");
        assert_eq!(starts, vec![0, 1 << 20, 2 << 20, 3 << 20], "each attempt resumed where the previous stopped");
        assert_eq!(std::fs::read(&part).unwrap(), data);
        // a .part longer than the source is discarded, not appended to
        std::fs::write(&part, vec![0u8; data.len() + 10]).unwrap();
        let mut on = |_: Progress| {};
        copy_local(&src, &part, total, data.len() as u64 + 10, &ctrl, None, &mut on).await.ok().unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), data);
        // cancel stops at once
        ctrl.store(CANCEL, Ordering::SeqCst);
        std::fs::remove_file(&part).unwrap();
        assert!(matches!(copy_local(&src, &part, total, 0, &ctrl, None, &mut on).await, Err(End::Canceled)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn retry_back_off() {
        assert_eq!([1, 2, 3, 4, 9].map(|a| retry_delay(a).as_secs()), [1, 2, 4, 8, 8]);
    }
}
