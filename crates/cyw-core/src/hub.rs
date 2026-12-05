//! Shared application state and the product / installed-app views served to the UI.

use crate::catalog::Product;
use crate::downloads::DownloadManager;
use crate::github::{classify, compare_tags, Channel, GhRelease, GithubClient};
use crate::install::{self, InstalledApp, InstalledDb, InstalledVersion};
use crate::paths::Paths;
use crate::platform::{select_asset, Platform, SelectedAsset};
use crate::runtime::HardwareReport;
use crate::settings::Settings;
use anyhow::{anyhow, bail};
use pikara_secure::doh::DohResolver;
use pikara_secure::net::{self, ClientOptions};
use serde::Serialize;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use crate::host::{App, HostExt};

pub struct Core {
    pub paths: Paths,
    pub catalog: Vec<Product>,
    pub platform: Platform,
    /// Download client (no overall timeout). DoH + HTTPS-only + allow-list.
    pub http: reqwest::Client,
    /// Small-request client (20 s timeout). Same security properties.
    pub api_http: reqwest::Client,
    pub resolver: DohResolver,
    pub github: GithubClient,
    pub selfupdate: crate::selfupdate::SelfUpdater,
    /// Products whose update waits for the user to quit the running app.
    pub pending_updates: Mutex<std::collections::BTreeSet<String>>,
    pub settings: RwLock<Settings>,
    pub installed: Mutex<InstalledDb>,
    /// Product download jobs (installs / updates of software). Never contains CYW's own update.
    pub jobs: DownloadManager,
    /// CYW's own self-update job — a separate store (`<data>/self-update/jobs.json`), worker and event topic.
    pub self_jobs: DownloadManager,
    pub hardware: tokio::sync::OnceCell<HardwareReport>,
    /// Last PATH-sync problem per product (shown on the product; cleared when a sync succeeds).
    pub cli_problems: Mutex<std::collections::BTreeMap<String, String>>,
    installed_mtime: Mutex<Option<std::time::SystemTime>>,
    settings_mtime: Mutex<Option<std::time::SystemTime>>,
    /// Verified CYW-CE index (see `ce`). Separate from the official `catalog`.
    pub ce: RwLock<crate::ce::CeState>,
}

fn mtime(p: &std::path::Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(p).and_then(|m| m.modified()).ok()
}

pub type SharedCore = Arc<Core>;

impl Core {
    pub fn new(paths: Paths) -> anyhow::Result<Self> {
        Self::with_jobs_file(paths, None)
    }

    /// Each `cyw` process keeps its jobs to itself (a throwaway file removed on exit), so the GUI's queue is
    /// never rewritten and a crashed `cyw` can't leave a stale job behind. Installed apps, settings, install
    /// folders and versions are shared; the cross-process product lock serialises installs.
    pub fn new_cli(paths: Paths) -> anyhow::Result<Self> {
        let f = paths.data.join("cli-jobs").join(format!("{}.json", std::process::id()));
        Self::with_jobs_file(paths, Some(f))
    }

    fn with_jobs_file(paths: Paths, jobs_file: Option<std::path::PathBuf>) -> anyhow::Result<Self> {
        // Pikara Secure Network: DoH-only resolution, HTTPS-only, allow-listed GitHub hosts.
        let resolver = DohResolver::default();
        let ua = concat!("CreateYourWorld/", env!("CARGO_PKG_VERSION")).to_string();
        let http = net::secure_client(resolver.clone(), ClientOptions { allowed_hosts: net::GITHUB_HOSTS, user_agent: ua.clone(), timeout: None })?;
        let api_http = net::secure_client(resolver.clone(), ClientOptions { allowed_hosts: net::GITHUB_HOSTS, user_agent: ua, timeout: Some(Duration::from_secs(20)) })?;
        Ok(Self {
            github: GithubClient::new(api_http.clone(), paths.cache.clone()),
            api_http,
            resolver,
            selfupdate: crate::selfupdate::SelfUpdater::new(),
            pending_updates: Mutex::new(std::collections::BTreeSet::new()),
            self_jobs: DownloadManager::new(match &jobs_file {
                Some(f) => f.with_extension("self.json"),
                None => paths.data.join("self-update").join("jobs.json"),
            }),
            jobs: DownloadManager::new(jobs_file.unwrap_or_else(|| paths.jobs_file())),
            catalog: crate::catalog::load(),
            platform: Platform::detect(),
            settings: RwLock::new(Settings::default()),
            installed: Mutex::new(InstalledDb::default()),
            hardware: tokio::sync::OnceCell::new(),
            cli_problems: Mutex::new(Default::default()),
            installed_mtime: Mutex::new(None),
            settings_mtime: Mutex::new(None),
            ce: RwLock::new(crate::ce::CeState::default()),
            http,
            paths,
        })
    }

    /// Look a package up by its identifier. Official ids (full product name, case-insensitive; no aliases) come
    /// only from the bundled catalog; `ce:<namespace>/<Name>` ids come only from the verified CE index.
    pub fn product(&self, id: &str) -> anyhow::Result<Product> {
        if crate::source::looks_ce(id) {
            let st = self.ce.read().unwrap();
            let idx = st.index.as_ref().ok_or_else(|| anyhow!("社群軟體索引尚未載入：{}", st.error.clone().unwrap_or_else(|| "請先重新整理 CE 軟體庫".into())))?;
            let s = idx.find(id).ok_or_else(|| anyhow!("CE 軟體庫中沒有 {id}"))?;
            return idx.product(s).ok_or_else(|| anyhow!("{id} 的作者金鑰未經驗證"));
        }
        if crate::selfupdate::is_self_id(id) {
            bail!("Create Your World 本身不是軟體庫中的產品：更新 CYW 請用 `cyw self update`，版本請用 `cyw self versions`");
        }
        crate::ids::find(&self.catalog, id).cloned().ok_or_else(|| {
            let s = crate::ids::suggestions(&self.catalog, id);
            if s.is_empty() { anyhow!("未知的產品：{id}") } else { anyhow!("未知的產品：{id}（是不是：{}？）", s.join("、")) }
        })
    }

    /// The package for a recorded source. A record's source must match its id's form; trust is taken from the
    /// record's source, never from the current mode.
    pub fn product_for(&self, id: &str, source: crate::source::Source) -> anyhow::Result<Product> {
        let is_ce = crate::source::looks_ce(id);
        match (source, is_ce) {
            (crate::source::Source::Official, false) | (crate::source::Source::Ce, true) => {}
            _ => bail!("{id} 的來源紀錄（{}）與 ID 不符，拒絕處理", source.as_str()),
        }
        let p = self.product(id)?;
        if p.source != source {
            bail!("{id} 的來源不符，拒絕處理");
        }
        Ok(p)
    }

    /// Re-read settings.json if another process (the `cyw` CLI, e.g. `cyw mode ce`) changed it.
    /// Returns true when the settings changed.
    pub fn refresh_settings(&self) -> bool {
        let m = mtime(&self.paths.settings_file());
        let mut last = self.settings_mtime.lock().unwrap();
        if *last == m {
            return false;
        }
        *last = m;
        let (mut s, _) = crate::statefile::load_settings(&self.paths.settings_file());
        crate::ids::migrate_settings(&mut s, &self.catalog);
        *self.settings.write().unwrap() = s.clamp();
        true
    }

    /// Load installed.json and settings.json from disk (migrating legacy identifiers and the multi-version fields
    /// under the cross-process lock), then sync PATH copies. Call once at startup.
    ///
    /// When the migration changes a file on disk, the originals are backed up to `backups/` first and both files
    /// are replaced as one transaction (see `statefile::commit`); on failure nothing changes and CYW does not start.
    /// The written form stays readable by CYW 0.1.x and keeps every entry (see `statefile`).
    pub fn load_state(&self) -> anyhow::Result<()> {
        let _g = crate::lock::state(&self.paths)?;
        let (mut s, s_before) = crate::statefile::load_settings(&self.paths.settings_file());
        crate::ids::migrate_settings(&mut s, &self.catalog);
        let (mut db, db_before) = crate::statefile::load_installed(&self.paths.installed_file());
        crate::ids::migrate_db(&mut db, &self.catalog);
        let mut changes = vec![];
        if let Some(before) = s_before {
            let after = crate::statefile::to_bytes(&crate::statefile::settings_to_disk(&s, &self.catalog));
            if after != before {
                changes.push(crate::statefile::Change { path: self.paths.settings_file(), before: Some(before), after });
            }
        }
        if let Some(before) = db_before {
            let after = crate::statefile::to_bytes(&crate::statefile::installed_to_disk(&db, &self.catalog));
            if after != before {
                changes.push(crate::statefile::Change { path: self.paths.installed_file(), before: Some(before), after });
            }
        }
        if !changes.is_empty() {
            let backups = crate::statefile::commit(&changes, &self.paths.data.join(crate::statefile::BACKUP_DIR))?;
            for b in backups {
                eprintln!("[cyw] data format updated; previous file backed up to {}", b.display());
            }
        }
        *self.settings.write().unwrap() = s.clamp();
        *self.settings_mtime.lock().unwrap() = mtime(&self.paths.settings_file());
        crate::ce::load_cached(self);
        let problems = crate::cli_path::sync(&self.paths, &self.catalog, &db);
        self.set_cli_problems(problems);
        *self.installed.lock().unwrap() = db;
        *self.installed_mtime.lock().unwrap() = mtime(&self.paths.installed_file());
        Ok(())
    }

    /// Re-read installed.json if another process (GUI or `cyw`) changed it.
    pub fn refresh_installed(&self) {
        let m = mtime(&self.paths.installed_file());
        let mut last = self.installed_mtime.lock().unwrap();
        if *last == m {
            return;
        }
        let (mut db, _) = crate::statefile::load_installed(&self.paths.installed_file());
        crate::ids::migrate_db(&mut db, &self.catalog);
        *self.installed.lock().unwrap() = db;
        *last = m;
    }

    /// Read-modify-write installed.json under the cross-process lock: always starts from the file on disk, so a
    /// change made meanwhile by another process is never lost. Also keeps PATH copies in sync.
    pub fn modify_installed<R>(&self, f: impl FnOnce(&mut InstalledDb) -> anyhow::Result<R>) -> anyhow::Result<R> {
        let _g = crate::lock::state(&self.paths)?;
        let (mut db, _) = crate::statefile::load_installed(&self.paths.installed_file());
        crate::ids::migrate_db(&mut db, &self.catalog);
        let r = f(&mut db)?;
        self.save_installed(&db)?;
        *self.installed.lock().unwrap() = db;
        *self.installed_mtime.lock().unwrap() = mtime(&self.paths.installed_file());
        Ok(r)
    }

    /// Read-modify-write settings.json under the cross-process lock.
    pub fn modify_settings<R>(&self, f: impl FnOnce(&mut Settings) -> R) -> anyhow::Result<R> {
        let _g = crate::lock::state(&self.paths)?;
        let (mut s, _) = crate::statefile::load_settings(&self.paths.settings_file());
        crate::ids::migrate_settings(&mut s, &self.catalog);
        let r = f(&mut s);
        let s = s.clamp();
        crate::statefile::save_settings(&self.paths.settings_file(), &s, &self.catalog)?;
        *self.settings.write().unwrap() = s;
        *self.settings_mtime.lock().unwrap() = mtime(&self.paths.settings_file());
        Ok(r)
    }

    fn set_cli_problems(&self, problems: Vec<(String, String)>) {
        let mut m = self.cli_problems.lock().unwrap();
        m.clear();
        for (id, msg) in problems {
            m.insert(id, msg);
        }
    }

    /// Write installed.json (caller holds the state lock) and sync PATH copies.
    fn save_installed(&self, db: &InstalledDb) -> anyhow::Result<()> {
        crate::statefile::save_installed(&self.paths.installed_file(), db, &self.catalog)?;
        // every install / update / switch / rollback / uninstall passes here: keep PATH copies current
        let problems = crate::cli_path::sync(&self.paths, &self.catalog, db);
        self.set_cli_problems(problems);
        Ok(())
    }

    /// The release channel for a product: the user's choice, else the catalog default, else the global default.
    pub fn channel_for(&self, p: &Product) -> Channel {
        let s = self.settings.read().unwrap();
        match s.channels.get(&p.id) {
            Some(c) => *c,
            None => p.default_channel.unwrap_or(s.default_channel),
        }
    }

    pub fn installed_app(&self, id: &str) -> Option<InstalledApp> {
        self.refresh_installed();
        self.installed.lock().unwrap().apps.get(id).cloned()
    }

    pub fn notify_apps_changed(&self, app: &App) {
        let _ = app.emit("apps://changed", ());
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseView {
    pub tag: String,
    pub name: String,
    pub channel: Channel,
    pub published_at: Option<String>,
    pub html_url: String,
    pub notes: String,
    pub asset: Option<SelectedAsset>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductView {
    pub id: String,
    pub name: String,
    pub tagline: String,
    pub description: String,
    pub glyph: Option<String>,
    /// Official icon bundled with the GUI (`src/assets/products/<icon>.svg`).
    pub icon: Option<String>,
    /// Texts in other languages (the GUI picks one by the system language).
    pub i18n: std::collections::BTreeMap<String, crate::catalog::LocalizedText>,
    pub repo: Option<String>,
    /// "available" | "in-development" | "no-platform-build" | "offline"
    pub status: &'static str,
    pub channel: Channel,
    /// Releases visible in the selected channel, newest first.
    pub releases: Vec<ReleaseView>,
    pub latest: Option<ReleaseView>,
    pub installed: Option<InstalledApp>,
    pub update: Option<ReleaseView>,
    pub warning: Option<String>,
    pub fetched_at: Option<u64>,
    pub source: Option<&'static str>,
    pub signing: bool,
    /// Update deferred until the app is closed.
    pub pending_update: bool,
    pub running: bool,
    pub category: crate::catalog::Category,
    /// Command-line binary name (`runxc.exe`) for developer tools; `None` for apps with a window.
    pub cli: Option<String>,
    pub on_path: bool,
    pub path_problem: Option<String>,
    /// Official or CE. Shown on every product so community software is never presented as official.
    pub origin: crate::source::Source,
    /// CE only: publisher information from the signed index.
    pub ce: Option<CeMeta>,
    /// Default launch version (`installed.current`), if installed.
    pub default_version: Option<String>,
    /// Number of installed versions.
    pub installed_count: usize,
    /// The product can give prerelease versions their own data directory.
    pub data_separable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CeMeta {
    pub namespace: String,
    pub author: String,
    pub author_user_id: String,
    pub author_verified: bool,
    pub author_key_id: String,
    pub license: String,
    pub homepage: Option<String>,
    pub feedback_mode: String,
    pub feedback_url: Option<String>,
    pub maintainers: Vec<String>,
}

fn release_view(p: &Product, r: &GhRelease, plat: &Platform) -> ReleaseView {
    ReleaseView {
        tag: r.tag_name.clone(),
        name: r.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| r.tag_name.clone()),
        channel: classify(r),
        published_at: r.published_at.clone(),
        html_url: r.html_url.clone(),
        notes: r.body.clone().unwrap_or_default(),
        asset: select_asset(p, r, plat),
    }
}

pub async fn product_views(core: &SharedCore, force: bool) -> Vec<ProductView> {
    let futures = core.catalog.iter().map(|p| {
        let core = core.clone();
        let p = p.clone();
        async move { product_view(&core, &p, force).await }
    });
    futures_util::future::join_all(futures).await
}

pub async fn product_view(core: &SharedCore, p: &Product, force: bool) -> ProductView {
    let channel = core.channel_for(p);
    let installed = core.installed_app(&p.id);
    let cli_problem = {
        let m = core.cli_problems.lock().unwrap();
        m.get(&p.id).or_else(|| m.get("")).cloned()
    };
    let mut view = ProductView {
        id: p.id.clone(),
        name: p.name.clone(),
        tagline: p.tagline.clone(),
        description: p.description.clone(),
        glyph: p.glyph.clone(),
        icon: p.icon.clone(),
        i18n: p.i18n.clone(),
        repo: p.repo.clone(),
        status: "in-development",
        channel,
        releases: vec![],
        latest: None,
        installed,
        update: None,
        warning: None,
        fetched_at: None,
        source: None,
        signing: p.minisign_public_key.is_some(),
        pending_update: core.pending_updates.lock().unwrap().contains(&p.id),
        running: is_running(core, &p.id),
        category: p.category,
        cli: crate::cli_path::binary_name(p),
        on_path: installed_on_path(core, p),
        path_problem: if p.cli.is_some() { cli_problem } else { None },
        origin: p.source,
        ce: None,
        default_version: None,
        installed_count: 0,
        data_separable: p.data.is_some(),
    };
    if let Some(a) = &view.installed {
        view.default_version = Some(a.current.clone());
        view.installed_count = a.versions.len();
    }
    if p.source == crate::source::Source::Ce {
        // community software: versions come only from the verified CE index, never from a GitHub listing
        let st = core.ce.read().unwrap();
        let Some(idx) = st.index.as_ref() else { view.status = "offline"; view.warning = st.error.clone(); return view };
        let Some(s) = idx.find(&p.id) else { view.status = "offline"; return view };
        let a = idx.authors.get(&s.namespace);
        view.ce = Some(CeMeta {
            namespace: s.namespace.clone(),
            author: a.map(|a| a.nickname.clone()).unwrap_or_default(),
            author_user_id: a.map(|a| a.user_id.clone()).unwrap_or_default(),
            author_verified: a.is_some_and(|a| a.verified),
            author_key_id: a.map(|a| a.key_id.clone()).unwrap_or_default(),
            license: s.license.clone(),
            homepage: s.homepage.clone(),
            feedback_mode: s.feedback.mode.clone(),
            feedback_url: s.feedback.url.clone(),
            maintainers: s.maintainers.clone(),
        });
        view.source = Some("ce-index");
        let rels = idx.releases(s);
        drop(st);
        fill_releases(core, p, &mut view, rels);
        return view;
    }
    let Some(repo) = &p.repo else { return view };
    if !supports_platform(p, &core.platform) {
        // the catalog lists every platform the product is built for: this one is not among them, so it is never
        // offered for installation (no network request needed to know)
        view.status = "no-platform-build";
        return view;
    }

    let result = match core.github.releases(repo, force).await {
        Ok(r) => r,
        Err(e) => {
            view.status = "offline";
            view.warning = Some(e.to_string());
            return view;
        }
    };
    view.warning = result.warning;
    view.fetched_at = Some(result.fetched_at);
    view.source = Some(result.source);
    fill_releases(core, p, &mut view, result.releases);
    view
}

/// Products with explicit asset rules are installable only on the platforms those rules name (Rosetta may use
/// x86_64 macOS builds); products without rules are judged per release by the heuristics.
pub fn supports_platform(p: &Product, plat: &Platform) -> bool {
    p.assets.is_empty() || p.assets.contains_key(&plat.key()) || (plat.rosetta && p.assets.contains_key(&format!("{}-x86_64", plat.os)))
}

fn fill_releases(core: &Core, p: &Product, view: &mut ProductView, list: Vec<GhRelease>) {
    let channel = view.channel;
    if list.is_empty() {
        return; // in development: nothing published yet
    }
    let mut releases: Vec<ReleaseView> = list
        .iter()
        .map(|r| release_view(p, r, &core.platform))
        .filter(|r| channel.includes(r.channel))
        .collect();
    releases.sort_by(|a, b| compare_tags(&b.tag, &a.tag));
    view.latest = releases.iter().find(|r| r.asset.is_some()).cloned();
    view.status = if view.latest.is_some() { "available" } else { "no-platform-build" };
    if let (Some(inst), Some(latest)) = (&view.installed, &view.latest) {
        view.update = update_for(inst, latest);
    }
    view.releases = releases;
}

/// Products of the verified CE index (no network access: versions are in the signed index).
pub async fn ce_views(core: &SharedCore) -> Vec<ProductView> {
    let products: Vec<Product> = {
        let st = core.ce.read().unwrap();
        st.index.as_ref().map(|i| i.software.iter().filter_map(|s| i.product(s)).collect()).unwrap_or_default()
    };
    let mut v = Vec::new();
    for p in products {
        v.push(product_view(core, &p, false).await);
    }
    v
}

/// Releases of a package from its own source only.
async fn source_releases(core: &SharedCore, p: &Product) -> anyhow::Result<Vec<GhRelease>> {
    if p.source == crate::source::Source::Ce {
        let st = core.ce.read().unwrap();
        let idx = st.index.as_ref().ok_or_else(|| anyhow!("社群軟體索引尚未載入"))?;
        let s = idx.find(&p.id).ok_or_else(|| anyhow!("CE 軟體庫中沒有 {}", p.id))?;
        return Ok(idx.releases(s));
    }
    let repo = p.repo.clone().ok_or_else(|| anyhow!("{} 仍在開發中，尚無發布版本", p.name))?;
    Ok(core.github.releases(&repo, false).await?.releases)
}

/// Find a specific release (or the channel's latest) together with its asset for this machine.
pub async fn resolve_release(core: &SharedCore, product_id: &str, tag: Option<&str>) -> anyhow::Result<(Product, GhRelease, SelectedAsset)> {
    let p = core.product(product_id)?;
    let all = source_releases(core, &p).await?;
    let channel = core.channel_for(&p);
    let release = match tag {
        Some(t) => all.into_iter().find(|r| !r.draft && crate::versions::tags_equal(&r.tag_name, t)).ok_or_else(|| anyhow!("找不到版本 {t}（可用 cyw versions {} 查看所有版本）", p.id))?,
        None => {
            let mut rs: Vec<GhRelease> = all
                .into_iter()
                .filter(|r| channel.includes(classify(r)) && select_asset(&p, r, &core.platform).is_some())
                .collect();
            rs.sort_by(|a, b| compare_tags(&b.tag_name, &a.tag_name));
            rs.into_iter().next().ok_or_else(|| anyhow!("此平台目前沒有可用的發布版本"))?
        }
    };
    let asset = select_asset(&p, &release, &core.platform)
        .ok_or_else(|| anyhow!("{} 沒有適用於 {} 的檔案", release.tag_name, core.platform.key()))?;
    Ok((p, release, asset))
}

/// Is `latest` an update for this product? Never a downgrade, never a version already installed and default.
/// * not pinned: newer than the default → update (switches to it if it is already on disk);
/// * pinned (the user chose the default): only a version newer than *every* installed version of that channel,
///   which is installed alongside without moving the default.
pub fn update_for(inst: &InstalledApp, latest: &ReleaseView) -> Option<ReleaseView> {
    if !compare_tags(&latest.tag, &inst.current).is_gt() {
        return None;
    }
    if inst.default_pinned && inst.versions.iter().any(|v| !compare_tags(&latest.tag, &v.tag).is_gt()) {
        return None;
    }
    Some(latest.clone())
}

pub fn launch_current(core: &Core, product_id: &str) -> anyhow::Result<()> {
    launch_version(core, product_id, None).map(|_| ())
}

/// GUI "Open" of the default version, followed by the acceptance check where the product needs one (the app
/// list is refreshed when it finishes, since accepted updates may have removed expired versions).
pub fn open_default(core: &SharedCore, app: &App, product_id: &str) -> anyhow::Result<crate::launch::Started> {
    let st = launch_version(core, product_id, None)?;
    let app = app.clone();
    crate::launch::accept_in_background(core, product_id, &st, move |_| {
        let _ = app.emit("apps://changed", ());
    });
    Ok(st)
}

/// GUI "Open" for the default version (`tag = None`) or a specific installed version.
pub fn launch_version(core: &Core, product_id: &str, tag: Option<&str>) -> anyhow::Result<crate::launch::Started> {
    if let Some(bin) = crate::cli_path::binary_name(&core.product(product_id)?) {
        bail!("這是命令列工具，沒有視窗可以開啟：請在終端機執行 {bin}（可先「加入 PATH」）");
    }
    crate::launch::launch_ref(core, product_id, tag, &[], crate::launch::Mode::Detach, crate::dataguard::DataChoice::Default)
}

pub fn uninstall(core: &Core, product_id: &str) -> anyhow::Result<()> {
    if is_running(core, product_id) {
        bail!("應用程式正在執行，請先關閉後再解除安裝");
    }
    let id = core.product(product_id)?.id.clone();
    let legacy = core.product(product_id)?.legacy_ids.clone();
    core.modify_installed(|db| {
        let app = db.apps.get(&id).cloned().ok_or_else(|| anyhow!("尚未安裝"))?;
        // only CYW's own install folders; the app's user data (projects, settings, databases) lives elsewhere
        for v in &app.versions {
            install::uninstall_dir(&v.dir, v.kind)?;
            let _ = crate::shared::release(&core.paths, &crate::shared::owner(&id, &v.tag));
        }
        for name in std::iter::once(&id).chain(legacy.iter()) {
            let pdir = install::product_dir(&core.paths.apps, name);
            if pdir.exists() {
                let _ = std::fs::remove_dir_all(&pdir);
            }
        }
        db.apps.remove(&id);
        Ok(())
    })
}

/// Make an already-installed version current (no download). Returns false if it isn't kept on disk.
pub fn switch_to(core: &Core, product_id: &str, tag: &str) -> anyhow::Result<bool> {
    let id = core.product(product_id)?.id.clone();
    core.modify_installed(|db| {
        let Some(app) = db.apps.get_mut(&id) else { return Ok(false) };
        let Some(v) = app.version(tag).filter(|v| v.launch.exists()) else { return Ok(false) };
        if v.verification.any_failed() {
            bail!("{} 的驗證紀錄有失敗項目，拒絕使用", v.tag);
        }
        app.current = v.tag.clone();
        Ok(true)
    })
}

/// `cyw use P@tag` / "set as default": make an installed version the default launch version. `pin` keeps it
/// the default when updates arrive (they install alongside); without it the default follows updates again.
pub fn set_default(core: &Core, product_id: &str, tag: &str, pin: bool) -> anyhow::Result<String> {
    let id = core.product(product_id)?.id.clone();
    core.modify_installed(|db| {
        let app = db.apps.get_mut(&id).ok_or_else(|| anyhow!("{id} 尚未安裝"))?;
        let v = app.version(tag).ok_or_else(|| anyhow!("{id} 尚未安裝版本 {tag}（可用 cyw install {id}@{tag} 安裝）"))?;
        if !v.launch.exists() {
            bail!("找不到程式檔：{}", v.launch.display());
        }
        if v.verification.any_failed() {
            bail!("{} 的驗證紀錄有失敗項目，拒絕使用", v.tag);
        }
        let t = v.tag.clone();
        app.current = t.clone();
        app.default_pinned = pin;
        Ok(t)
    })
}

/// Switch back to the previous version still on disk: the newest one older than the default, preferring the
/// default's own channel (a stable rollback never jumps to a beta). The choice is pinned, so the next update
/// check does not move the default forward again.
pub fn rollback(core: &Core, product_id: &str) -> anyhow::Result<String> {
    let id = core.product(product_id)?.id.clone();
    core.modify_installed(|db| {
        let app = db.apps.get_mut(&id).ok_or_else(|| anyhow!("尚未安裝"))?;
        let cur = app.current.clone();
        let ch = app.current_version().map(|v| v.channel());
        let older = |v: &&InstalledVersion| !crate::versions::tags_equal(&v.tag, &cur) && v.launch.exists() && compare_tags(&v.tag, &cur).is_lt() && !v.verification.any_failed();
        let pick = |same: bool| app.versions.iter().filter(older).filter(|v| !same || Some(v.channel()) == ch).max_by(|a, b| compare_tags(&a.tag, &b.tag)).map(|v| v.tag.clone());
        let target = pick(true).or_else(|| pick(false)).ok_or_else(|| anyhow!("沒有可回復的舊版本"))?;
        app.current = target.clone();
        app.default_pinned = true;
        Ok(target)
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionRemoved {
    pub product: String,
    pub removed: String,
    /// The new default when the removed version was the default.
    pub new_default: Option<String>,
    /// It was the last installed version: the product is no longer installed.
    pub product_removed: bool,
}

/// Uninstall one version (its install folder only; user data, data profiles and other versions stay).
/// Removing the default makes the newest remaining version of the same channel (else the newest) the default.
pub fn uninstall_version(core: &Core, product_id: &str, tag: &str) -> anyhow::Result<VersionRemoved> {
    let p = core.product(product_id)?;
    let id = p.id.clone();
    let app = core.installed_app(&id).ok_or_else(|| anyhow!("{id} 尚未安裝"))?;
    let v = app.version(tag).cloned().ok_or_else(|| anyhow!("{id} 尚未安裝版本 {tag}"))?;
    if crate::procs::running_under(&v.dir) {
        bail!("{id} {} 正在執行，請先關閉後再解除安裝", v.tag);
    }
    if app.versions.len() == 1 {
        uninstall(core, &id)?;
        return Ok(VersionRemoved { product: id, removed: v.tag, new_default: None, product_removed: true });
    }
    core.modify_installed(|db| {
        let app = db.apps.get_mut(&id).ok_or_else(|| anyhow!("{id} 尚未安裝"))?;
        install::uninstall_dir(&v.dir, v.kind)?;
        let _ = crate::shared::release(&core.paths, &crate::shared::owner(&id, &v.tag));
        app.versions.retain(|x| x.tag != v.tag);
        let mut new_default = None;
        if crate::versions::tags_equal(&app.current, &v.tag) {
            let ch = v.channel();
            let best = |same: bool| app.versions.iter().filter(|x| !same || x.channel() == ch).max_by(|a, b| compare_tags(&a.tag, &b.tag)).map(|x| x.tag.clone());
            let t = best(true).or_else(|| best(false)).ok_or_else(|| anyhow!("沒有其他版本"))?;
            app.current = t.clone();
            app.default_pinned = false;
            new_default = Some(t);
        }
        Ok(VersionRemoved { product: id.clone(), removed: v.tag.clone(), new_default, product_removed: false })
    })
}

/// Automatic retention after an update: of the versions an update installed (not `keep`), in the channel of
/// the new version, keep `keep_previous` older ones. Never the default, never one installed on purpose, never
/// another channel's version, never a running one. Returns the removed tags.
pub fn prune_versions(paths: &crate::paths::Paths, app: &mut InstalledApp, keep_previous: usize, channel: crate::github::Channel, newest: &str) -> Vec<String> {
    prune_inner(paths, app, keep_previous, channel, newest, false)
}

/// Retention for products with `acceptBeforePrune`, run once `newest` has been accepted: like `prune_versions`,
/// but at least one previous version is always kept for rollback, and accepted versions (known to start) take
/// the kept places before versions that never passed the check.
pub fn prune_after_accept(paths: &crate::paths::Paths, app: &mut InstalledApp, keep_previous: usize, channel: crate::github::Channel, newest: &str) -> Vec<String> {
    prune_inner(paths, app, keep_previous.max(1), channel, newest, true)
}

fn prune_inner(paths: &crate::paths::Paths, app: &mut InstalledApp, keep_previous: usize, channel: crate::github::Channel, newest: &str, accepted_first: bool) -> Vec<String> {
    let cur = app.current.clone();
    app.versions.sort_by(|a, b| compare_tags(&b.tag, &a.tag));
    let mut order: Vec<&InstalledVersion> = app.versions.iter().collect();
    if accepted_first {
        order.sort_by(|a, b| b.accepted.cmp(&a.accepted).then_with(|| compare_tags(&b.tag, &a.tag)));
    }
    let mut kept = 0;
    let mut remove = vec![];
    for v in order {
        if v.tag == cur || v.keep || v.channel() != channel || !compare_tags(&v.tag, newest).is_lt() {
            continue;
        }
        if kept < keep_previous {
            kept += 1;
        } else {
            remove.push(v.clone());
        }
    }
    let mut removed = vec![];
    for v in remove {
        if crate::procs::running_under(&v.dir) {
            continue; // still in use: keep it, prune on a later update
        }
        if install::uninstall_dir(&v.dir, v.kind).is_ok() {
            let _ = crate::shared::release(paths, &crate::shared::owner(&app.product_id, &v.tag));
            app.versions.retain(|x| x.tag != v.tag);
            removed.push(v.tag);
        }
    }
    removed
}

/// At startup: drop records whose files vanished, and clean stale staging dirs.
pub fn verify_installed(core: &Core) -> usize {
    core.modify_installed(|db| Ok(verify_installed_db(core, db))).unwrap_or(0)
}

fn verify_installed_db(core: &Core, db: &mut InstalledDb) -> usize {
    let mut broken = 0;
    for app in db.apps.values_mut() {
        let before = app.versions.len();
        app.versions.retain(|v| v.launch.exists());
        broken += before - app.versions.len();
        if app.current_version().is_none() {
            if let Some(v) = app.versions.iter().max_by(|a, b| compare_tags(&a.tag, &b.tag)) {
                app.current = v.tag.clone();
            }
        }
        let pdir = install::product_dir(&core.paths.apps, &app.product_id);
        if let Ok(rd) = std::fs::read_dir(&pdir) {
            for e in rd.filter_map(|e| e.ok()) {
                let n = e.file_name().to_string_lossy().to_string();
                if n.starts_with(".staging-") || n.starts_with(".replaced-") {
                    let _ = std::fs::remove_dir_all(e.path());
                }
            }
        }
    }
    db.apps.retain(|_, a| !a.versions.is_empty());
    broken
}

/// Is this installed version running?
pub fn version_running(core: &Core, product_id: &str, tag: &str) -> bool {
    core.installed_app(product_id).and_then(|a| a.version(tag).map(|v| crate::procs::running_under(&v.dir))).unwrap_or(false)
}

/// Is any installed version of this product currently running?
/// The tool is on PATH: the user enabled it and `<data>/bin` is registered.
fn installed_on_path(core: &Core, p: &Product) -> bool {
    p.cli.is_some() && core.installed_app(&p.id).is_some_and(|a| a.on_path) && crate::cli_path::registered(&core.paths)
}

/// Put a command-line tool on the user's PATH (or take it off). Returns the problem, if any.
pub fn set_on_path(core: &Core, product_id: &str, enabled: bool) -> anyhow::Result<Option<String>> {
    if core.product(product_id)?.cli.is_none() {
        bail!("這個產品不是命令列工具");
    }
    let id = core.product(product_id)?.id.clone();
    core.modify_installed(|db| {
        let app = db.apps.get_mut(&id).ok_or_else(|| anyhow!("尚未安裝"))?;
        app.on_path = enabled;
        Ok(())
    })?;
    let m = core.cli_problems.lock().unwrap();
    Ok(m.get(&id).or_else(|| m.get("")).cloned())
}

pub fn is_running(core: &Core, product_id: &str) -> bool {
    core.installed_app(product_id).is_some_and(|a| a.versions.iter().any(|v| crate::procs::running_under(&v.dir)))
}

pub fn ensure_not_busy(core: &Core, product_id: &str) -> anyhow::Result<()> {
    if core.jobs.has_active(product_id) {
        bail!("此應用程式已有進行中的工作");
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallOutcome {
    pub job_id: Option<u64>,
    pub switched_to: Option<String>,
    pub deferred: bool,
}

/// Install / update / switch a product — the one decision path for the GUI and `cyw`.
/// * A running app is never touched: with `defer_if_running` the update waits until the app is closed (GUI),
///   otherwise it's an error (CLI).
/// * A version still kept on disk (e.g. after a rollback) is switched to instead of downloaded again.
/// * Otherwise the release is downloaded, verified (SHA-256, GitHub digest, signature) and installed.
pub async fn request_install(core: &SharedCore, app: &App, product_id: &str, tag: Option<String>, defer_if_running: bool) -> anyhow::Result<InstallOutcome> {
    let opts = crate::downloads::EnqueueOpts { make_default: if tag.is_some() { Some(true) } else { None }, keep: false };
    request_install_with(core, app, product_id, tag, defer_if_running, opts).await
}

/// Install one more version next to the installed ones (`cyw install P@tag`, the versions page). Nothing that is
/// installed is replaced or removed; the new version becomes the default only when `make_default` (or when it is
/// the product's first version). Running versions are not affected, so this never waits for the app to close.
pub async fn install_version(core: &SharedCore, app: &App, product_id: &str, tag: Option<String>, make_default: bool) -> anyhow::Result<InstallOutcome> {
    let id = core.product(product_id)?.id.clone();
    if let (Some(t), Some(a)) = (&tag, core.installed_app(&id)) {
        if let Some(v) = a.version(t) {
            if v.launch.exists() {
                if make_default {
                    let t = set_default(core, &id, t, true)?;
                    core.notify_apps_changed(app);
                    return Ok(InstallOutcome { job_id: None, switched_to: Some(t), deferred: false });
                }
                bail!("{id} {} 已安裝（可用 cyw use {id}@{} 設為預設版本）", v.tag, v.tag);
            }
        }
    }
    ensure_not_busy(core, &id)?;
    let opts = crate::downloads::EnqueueOpts { make_default: Some(make_default), keep: true };
    let job = crate::downloads::enqueue_with(core, app, &id, tag, opts).await?;
    Ok(InstallOutcome { job_id: Some(job), switched_to: None, deferred: false })
}

pub async fn request_install_with(core: &SharedCore, app: &App, product_id: &str, tag: Option<String>, defer_if_running: bool, opts: crate::downloads::EnqueueOpts) -> anyhow::Result<InstallOutcome> {
    let id = core.product(product_id)?.id.clone();
    if core.installed_app(&id).is_some() && is_running(core, &id) {
        if !defer_if_running {
            bail!("{id} 正在執行；請先關閉它再更新（執行中的程式不會被更換）");
        }
        core.pending_updates.lock().unwrap().insert(id.clone());
        core.notify_apps_changed(app);
        return Ok(InstallOutcome { job_id: None, switched_to: None, deferred: true });
    }
    if let Some(t) = &tag {
        ensure_not_busy(core, &id)?;
        if switch_to(core, &id, t)? {
            core.notify_apps_changed(app);
            return Ok(InstallOutcome { job_id: None, switched_to: Some(t.clone()), deferred: false });
        }
    }
    let job = crate::downloads::enqueue_with(core, app, &id, tag, opts).await?;
    Ok(InstallOutcome { job_id: Some(job), switched_to: None, deferred: false })
}

// ------------------------------------------------------------------------------------------- versions

/// Verification summary of one version, as shown next to it.
/// `signed` = SHA-256 and signature passed · `checksum` = SHA-256 passed, no signature configured for the product ·
/// `unverified` = no check could be made (records from old CYW builds) · `failed` · `not-installed`.
pub fn verify_summary(r: &crate::verify::VerifyReport) -> &'static str {
    use crate::verify::CheckStatus::*;
    if r.any_failed() {
        return "failed";
    }
    let sha_ok = r.github_digest.status == Passed || r.checksum_file.status == Passed;
    match (r.signature.status, sha_ok) {
        (Passed, _) => "signed",
        (_, true) => "checksum",
        _ => "unverified",
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionView {
    pub tag: String,
    pub name: String,
    pub channel: Channel,
    pub published_at: Option<String>,
    pub notes: String,
    pub html_url: Option<String>,
    /// Release file for this platform (None: no build for this platform, or the release is gone).
    pub asset: Option<SelectedAsset>,
    /// Download size (release) or installed size.
    pub size: u64,
    pub installed: bool,
    pub is_default: bool,
    pub installed_at: Option<u64>,
    pub kept_on_purpose: bool,
    pub running: bool,
    pub dir: Option<std::path::PathBuf>,
    pub verification: Option<crate::verify::VerifyReport>,
    /// `verify_summary`, or `not-installed`.
    pub verify: &'static str,
    pub data_compat: String,
    /// Data profile this version starts with by default (or the refusal reason).
    pub data_profile: Option<String>,
    pub data_problem: Option<String>,
    /// Bytes this version shares with other versions through the shared store.
    pub shared_bytes: u64,
    /// The release no longer lists this version (installed only).
    pub release_missing: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductVersions {
    pub product: ProductView,
    pub default: Option<String>,
    pub default_pinned: bool,
    /// Every version: releases of all channels plus installed ones, newest first.
    pub versions: Vec<VersionView>,
    pub policy: crate::dataguard::DataPolicy,
    pub profiles: Vec<crate::dataguard::ProfileView>,
    pub shared: crate::shared::Stats,
}

/// All versions of one product (every channel; the channel setting only decides what counts as an update).
pub async fn versions_view(core: &SharedCore, product_id: &str, force: bool) -> anyhow::Result<ProductVersions> {
    let p = core.product(product_id)?;
    let view = product_view(core, &p, force).await;
    let releases = if p.repo.is_some() || p.source == crate::source::Source::Ce { source_releases(core, &p).await.unwrap_or_default() } else { vec![] };
    let inst = core.installed_app(&p.id);
    let mut out: Vec<VersionView> = vec![];
    for r in releases.iter().filter(|r| !r.draft) {
        let asset = select_asset(&p, r, &core.platform);
        let iv = inst.as_ref().and_then(|a| a.version(&r.tag_name));
        let notes = r.body.clone().unwrap_or_default();
        out.push(VersionView {
            tag: r.tag_name.clone(),
            name: r.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| r.tag_name.clone()),
            channel: classify(r),
            published_at: r.published_at.clone(),
            html_url: Some(r.html_url.clone()),
            size: iv.map(|v| v.size).or(asset.as_ref().map(|a| a.size)).unwrap_or(0),
            asset,
            installed: iv.is_some(),
            is_default: inst.as_ref().is_some_and(|a| iv.is_some_and(|v| v.tag == a.current)),
            installed_at: iv.map(|v| v.installed_at),
            kept_on_purpose: iv.is_some_and(|v| v.keep),
            running: iv.is_some_and(|v| crate::procs::running_under(&v.dir)),
            dir: iv.map(|v| v.dir.clone()),
            verification: iv.map(|v| v.verification.clone()),
            verify: iv.map(|v| verify_summary(&v.verification)).unwrap_or("not-installed"),
            data_compat: iv.map(|v| v.compat()).unwrap_or_else(|| crate::versions::derive_compat(&r.tag_name, crate::versions::declared_schema(&notes))),
            notes,
            data_profile: None,
            data_problem: None,
            shared_bytes: iv.map(|v| crate::shared::shared_bytes(&core.paths, &crate::shared::owner(&p.id, &v.tag))).unwrap_or(0),
            release_missing: false,
        });
    }
    if let Some(a) = &inst {
        for v in &a.versions {
            if out.iter().any(|x| crate::versions::tags_equal(&x.tag, &v.tag)) {
                continue;
            }
            out.push(VersionView {
                tag: v.tag.clone(),
                name: v.tag.clone(),
                channel: v.channel(),
                published_at: v.published_at.clone(),
                notes: v.notes.clone().unwrap_or_default(),
                html_url: None,
                asset: None,
                size: v.size,
                installed: true,
                is_default: v.tag == a.current,
                installed_at: Some(v.installed_at),
                kept_on_purpose: v.keep,
                running: crate::procs::running_under(&v.dir),
                dir: Some(v.dir.clone()),
                verification: Some(v.verification.clone()),
                verify: verify_summary(&v.verification),
                data_compat: v.compat(),
                data_profile: None,
                data_problem: None,
                shared_bytes: crate::shared::shared_bytes(&core.paths, &crate::shared::owner(&p.id, &v.tag)),
                release_missing: !releases.is_empty(),
            });
        }
    }
    // where each installed version would keep its data (guard applied, nothing created)
    if let Some(a) = &inst {
        for vv in out.iter_mut().filter(|x| x.installed) {
            if let Some(v) = a.version(&vv.tag) {
                match crate::dataguard::plan(core, &p, v, crate::dataguard::DataChoice::Default) {
                    Ok(pl) => vv.data_profile = Some(pl.profile),
                    Err(e) => vv.data_problem = Some(e.to_string()),
                }
            }
        }
    }
    out.sort_by(|a, b| compare_tags(&b.tag, &a.tag));
    Ok(ProductVersions {
        default: inst.as_ref().map(|a| a.current.clone()),
        default_pinned: inst.as_ref().is_some_and(|a| a.default_pinned),
        versions: out,
        policy: crate::dataguard::policy(core, &p.id),
        profiles: crate::dataguard::profiles(core, &p.id),
        shared: crate::shared::stats(&core.paths),
        product: view,
    })
}

/// Change a product's data policy (settings.json, under the cross-process lock).
pub fn set_data_policy(core: &Core, product_id: &str, policy: crate::dataguard::DataPolicy) -> anyhow::Result<()> {
    let id = core.product(product_id)?.id.clone();
    core.modify_settings(|s| {
        if policy == crate::dataguard::DataPolicy::default() {
            s.data_policies.remove(&id);
        } else {
            s.data_policies.insert(id.clone(), policy);
        }
    })
}

#[cfg(test)]
mod version_tests {
    use super::*;
    use crate::github::Channel;
    use crate::verify::{Check, CheckStatus, VerifyReport};

    fn v(tag: &str, keep: bool) -> InstalledVersion {
        InstalledVersion { tag: tag.into(), channel: Some(crate::github::classify_tag(tag, false)), keep, dir: std::env::temp_dir().join("cyw-nonexistent-version-dir").join(tag), ..Default::default() }
    }

    #[test]
    fn retention_only_touches_older_auto_installed_versions_of_the_same_channel() {
        let root = std::env::temp_dir().join(format!("cyw-prune-{}", std::process::id()));
        let paths = crate::paths::Paths::for_test(&root);
        let mut app = InstalledApp {
            product_id: "X".into(),
            current: "v1.3.0".into(),
            versions: vec![v("v1.0.0", false), v("v1.1.0", true), v("v1.2.0", false), v("v1.3.0", false), v("v2.0.0-beta", false), v("v0.9.0", false)],
            ..Default::default()
        };
        let removed = prune_versions(&paths, &mut app, 1, Channel::Stable, "v1.3.0");
        // keeps: default v1.3.0, one previous (v1.2.0), the explicitly installed v1.1.0, the beta
        assert_eq!(removed, vec!["v1.0.0".to_string(), "v0.9.0".to_string()]);
        let tags: Vec<&str> = app.versions.iter().map(|v| v.tag.as_str()).collect();
        assert_eq!(tags, vec!["v2.0.0-beta", "v1.3.0", "v1.2.0", "v1.1.0"]);
        // a pinned older default is never pruned even when a newer version arrives
        let mut app = InstalledApp { product_id: "X".into(), current: "v1.0.0".into(), default_pinned: true, versions: vec![v("v1.0.0", false), v("v1.1.0", false), v("v1.2.0", false)], ..Default::default() };
        prune_versions(&paths, &mut app, 0, Channel::Stable, "v1.2.0");
        assert!(app.version("v1.0.0").is_some() && app.version("v1.2.0").is_some());
    }

    #[test]
    fn retention_after_acceptance_keeps_a_working_previous_version() {
        let root = std::env::temp_dir().join(format!("cyw-prune-acc-{}", std::process::id()));
        let paths = crate::paths::Paths::for_test(&root);
        let acc = |t: &str, a: bool| InstalledVersion { accepted: a, ..v(t, false) };
        // v0.4.0 is new and accepted; v0.3.0 never started successfully; v0.2.0 is the last version known to work
        let mut app = InstalledApp {
            product_id: "X".into(),
            current: "v0.4.0-alpha".into(),
            versions: vec![acc("v0.1.0-alpha", true), acc("v0.2.0-alpha", true), acc("v0.3.0-alpha", false), acc("v0.4.0-alpha", true)],
            ..Default::default()
        };
        // keepPreviousVersions = 0 still keeps one previous version for rollback, and it is the accepted one
        let mut removed = prune_after_accept(&paths, &mut app, 0, Channel::Alpha, "v0.4.0-alpha");
        removed.sort();
        assert_eq!(removed, vec!["v0.1.0-alpha".to_string(), "v0.3.0-alpha".to_string()]);
        let tags: Vec<&str> = app.versions.iter().map(|v| v.tag.as_str()).collect();
        assert_eq!(tags, vec!["v0.4.0-alpha", "v0.2.0-alpha"]);
        // the plain retention is unchanged: the newest older version is kept whether accepted or not
        let mut app = InstalledApp {
            product_id: "X".into(),
            current: "v0.4.0-alpha".into(),
            versions: vec![acc("v0.2.0-alpha", true), acc("v0.3.0-alpha", false), acc("v0.4.0-alpha", true)],
            ..Default::default()
        };
        assert_eq!(prune_versions(&paths, &mut app, 1, Channel::Alpha, "v0.4.0-alpha"), vec!["v0.2.0-alpha".to_string()]);
    }

    #[test]
    fn update_is_never_a_downgrade_and_respects_a_pinned_default() {
        let rel = |t: &str| ReleaseView { tag: t.into(), name: t.into(), channel: Channel::Stable, published_at: None, html_url: String::new(), notes: String::new(), asset: None };
        let mut a = InstalledApp { product_id: "X".into(), current: "v1.0.0".into(), versions: vec![v("v1.0.0", false), v("v1.1.0", false)], ..Default::default() };
        assert!(update_for(&a, &rel("v1.1.0")).is_some(), "not pinned: switch forward to the kept newer version");
        assert!(update_for(&a, &rel("v0.9.0")).is_none());
        a.default_pinned = true;
        assert!(update_for(&a, &rel("v1.1.0")).is_none(), "pinned: no nagging about a version already installed");
        assert!(update_for(&a, &rel("v1.2.0")).is_some(), "pinned: a genuinely new release is still offered");
    }

    #[test]
    fn verification_summary() {
        let c = |s| Check::new(s, "");
        let mut r = VerifyReport { sha256: "x".into(), github_digest: c(CheckStatus::Passed), checksum_file: c(CheckStatus::NotAvailable), signature: c(CheckStatus::Passed) };
        assert_eq!(verify_summary(&r), "signed");
        r.signature = c(CheckStatus::NotConfigured);
        assert_eq!(verify_summary(&r), "checksum");
        r.github_digest = c(CheckStatus::NotAvailable);
        assert_eq!(verify_summary(&r), "unverified");
        r.checksum_file = c(CheckStatus::Failed);
        assert_eq!(verify_summary(&r), "failed");
    }
}
