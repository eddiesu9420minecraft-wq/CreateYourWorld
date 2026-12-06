//! **Companion assets**: extra release files a product needs besides its program — asset packs, models, data
//! bundles — that are too large (or change too rarely) to ship inside the executable.
//!
//! The catalog declares them per product (`companions`, see `docs/companion-assets.md`). When CYW installs or
//! updates the product it also downloads, verifies and installs the companions of that release:
//!
//! * **Selection.** Each declaration has a release-asset regex (anchored), the platforms it applies to (empty =
//!   all), whether a release must have it (`required`, `since`). Exactly one release asset may match.
//! * **Own identity and version.** A companion is identified by its declaration `id` and its content (SHA-256);
//!   an optional `version` / `sha256` named group in the pattern labels it (and `sha256` must be a prefix of the
//!   real SHA-256). It is independent of the program version: an update whose companion has the same SHA-256 does
//!   not download it again.
//! * **Verification** (never weaker than the program's): GitHub `digest` + `SHA256SUMS` (at least one of them must
//!   prove the SHA-256, and the two must agree), and — when the product has a `minisignPublicKey` — a valid
//!   `<asset>.sig` is mandatory, exactly as for the program.
//! * **Content-addressed store** `<cyw data>/companions/blobs/<sha256>`, shared by every version (and every
//!   product) that uses the same file; `refs.json` counts users. A stored blob is re-hashed and fully re-verified
//!   before it is reused.
//! * **Delivery to the product**: hard link (copy if impossible) at a declared place in the version's folder
//!   (`place`), and/or an environment variable set at launch to the file's path (`env`).
//! * **Downloads** resume from a `.part` file and are retried with back-off; free space is checked first.
//! * **Atomic**: everything is downloaded and verified before the version is installed; if anything fails the new
//!   version is removed and every installed version stays as it was.

use crate::catalog::Product;
use crate::github::GhRelease;
use crate::install::InstalledVersion;
use crate::paths::Paths;
use crate::platform::Platform;
use crate::util::{load_json, now_secs, save_json};
use crate::verify::{self, Check, CheckStatus, VerifyReport};
use anyhow::{anyhow, bail, Context};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsString;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// At most this many companion declarations per product.
pub const MAX_COMPANIONS: usize = 16;
/// Kept free on every volume CYW writes to (the disk is never filled to the last byte).
pub const SPACE_RESERVE: u64 = 32 * 1024 * 1024;
/// Unreferenced blobs younger than this are kept (an install in another CYW process may be about to use them).
const ORPHAN_GRACE_SECS: u64 = 24 * 3600;

// ------------------------------------------------------------------------------------------ catalog

/// One companion declaration of a catalog product.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompanionSpec {
    /// Stable identifier (`[A-Za-z0-9._-]`, ≤ 64), unique within the product.
    pub id: String,
    /// Release asset name regex, anchored (`^…$`). Optional named groups: `version` (label shown to the user) and
    /// `sha256` (hex prefix of the file's SHA-256, checked).
    pub pattern: String,
    /// `windows`, `macos`, `linux` or `{os}-{arch}` (`windows-x86_64`). Empty: every platform.
    #[serde(default)]
    pub platforms: Vec<String>,
    /// Where the file appears inside the installed version.
    #[serde(default)]
    pub place: Option<Placement>,
    /// Environment variable set to the file's absolute path when CYW starts the product.
    #[serde(default)]
    pub env: Option<String>,
    /// A release without a matching asset cannot be installed (default). `false`: installed without it.
    #[serde(default = "yes")]
    pub required: bool,
    /// Releases older than this tag have no such companion (ignored for them, even if `required`).
    #[serde(default)]
    pub since: Option<String>,
    /// Refuse a matching asset larger than this (bytes).
    #[serde(default)]
    pub max_size: Option<u64>,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum PlaceBase {
    /// The folder of the program CYW starts (for a macOS `.app`, the folder holding the bundle — CYW never writes
    /// inside a signed bundle).
    #[default]
    LaunchDir,
    /// The version's install folder.
    InstallDir,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    #[serde(default)]
    pub base: PlaceBase,
    /// Relative path (`/`-separated, no `..`), e.g. `pikara-assets.pak` or `resources/pikara-assets.pak`.
    pub path: String,
}

impl CompanionSpec {
    pub fn applies_to(&self, plat: &Platform) -> bool {
        self.platforms.is_empty()
            || self.platforms.iter().any(|p| p.eq_ignore_ascii_case(&plat.os) || p.eq_ignore_ascii_case(&plat.key()))
    }
}

/// Variables a companion may never set: they change how programs are found or loaded, or belong to CYW.
fn env_forbidden(name: &str) -> bool {
    const EXACT: &[&str] = &[
        "PATH", "PATHEXT", "HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR", "COMSPEC", "SYSTEMROOT", "WINDIR", "APPDATA",
        "LOCALAPPDATA", "PROGRAMDATA", "SHELL", "PYTHONPATH", "NODE_OPTIONS", "RUST_LOG",
    ];
    const PREFIX: &[&str] = &["LD_", "DYLD_", "PIKARA_CYW_", "PIKARA_SHARED_"];
    EXACT.contains(&name) || PREFIX.iter().any(|p| name.starts_with(p))
}

fn valid_rel_path(p: &str) -> anyhow::Result<()> {
    if p.is_empty() || p.len() > 200 || p.contains('\\') || p.contains(':') || p.starts_with('/') {
        bail!("位置必須是相對路徑（以 / 分隔）：{p}");
    }
    let parts: Vec<&str> = p.split('/').collect();
    if parts.len() > 8 {
        bail!("位置層數過多：{p}");
    }
    for c in parts {
        if c.is_empty() || c == "." || c == ".." || c.to_ascii_lowercase().ends_with(".app") {
            bail!("位置不可含 .、..、空白段或 .app 套件：{p}");
        }
    }
    Ok(())
}

/// Check a product's declarations (catalog entries are data: a malformed one is refused, not guessed at).
pub fn validate(p: &Product) -> anyhow::Result<()> {
    if p.companions.len() > MAX_COMPANIONS {
        bail!("{}：附屬檔宣告過多（上限 {MAX_COMPANIONS}）", p.id);
    }
    let id_re = Regex::new(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$").unwrap();
    let env_re = Regex::new(r"^[A-Z][A-Z0-9_]{0,63}$").unwrap();
    let mut ids = BTreeSet::new();
    let mut envs = BTreeSet::new();
    for c in &p.companions {
        let ctx = || format!("{} 的附屬檔 {}", p.id, c.id);
        if !id_re.is_match(&c.id) || !ids.insert(c.id.to_ascii_lowercase()) {
            bail!("{}：id 無效或重複", ctx());
        }
        if !(c.pattern.starts_with('^') && c.pattern.ends_with('$')) {
            bail!("{}：pattern 必須以 ^ 開頭、$ 結尾", ctx());
        }
        Regex::new(&c.pattern).with_context(ctx)?;
        if c.place.is_none() && c.env.is_none() {
            bail!("{}：必須宣告 place 或 env（否則產品找不到它）", ctx());
        }
        if let Some(pl) = &c.place {
            valid_rel_path(&pl.path).with_context(ctx)?;
        }
        if let Some(e) = &c.env {
            if !env_re.is_match(e) || env_forbidden(e) || p.data.as_ref().is_some_and(|d| d.env.eq_ignore_ascii_case(e)) || !envs.insert(e.clone()) {
                bail!("{}：不允許的環境變數名稱 {e}", ctx());
            }
        }
        if let Some(s) = &c.since {
            crate::github::parse_version(s).ok_or_else(|| anyhow!("{}：since 不是有效版本 {s}", ctx()))?;
        }
        for pl in &c.platforms {
            let ok = ["windows", "macos", "linux"].iter().any(|os| pl == os || pl.strip_prefix(os).is_some_and(|r| r == "-x86_64" || r == "-aarch64"));
            if !ok {
                bail!("{}：未知的平台 {pl}", ctx());
            }
        }
    }
    Ok(())
}

/// Every asset name some companion of `p` claims (so it is never mistaken for the program package).
pub fn claims(p: &Product, name: &str) -> bool {
    p.companions.iter().any(|c| Regex::new(&c.pattern).is_ok_and(|r| r.is_match(name)))
}

// ------------------------------------------------------------------------------------------ plan

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum CompanionState {
    #[default]
    Pending,
    /// Already in the store with the right content: not downloaded again.
    Reused,
    Downloading,
    Verifying,
    /// Verified and in the store.
    Ready,
    Failed,
}

/// A companion of one release, chosen at enqueue; the job keeps its progress here.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionPlan {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub url: String,
    #[serde(default)]
    pub digest: Option<String>,
    #[serde(default)]
    pub sig_url: Option<String>,
    /// From the pattern's `version` (or `sha256`) group.
    #[serde(default)]
    pub version: Option<String>,
    /// From the pattern's `sha256` group: must prefix the real SHA-256.
    #[serde(default)]
    pub content_id: Option<String>,
    #[serde(default)]
    pub place: Option<Placement>,
    #[serde(default)]
    pub env: Option<String>,
    #[serde(default)]
    pub state: CompanionState,
    #[serde(default)]
    pub downloaded: u64,
    #[serde(default)]
    pub resumed_from: u64,
    /// Download attempts made (retries = attempts - 1).
    #[serde(default)]
    pub attempts: u32,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub verification: Option<VerifyReport>,
}

/// The companions `release` must bring along on `plat`. Errors when a required one is missing or ambiguous.
pub fn resolve(p: &Product, release: &GhRelease, plat: &Platform) -> anyhow::Result<Vec<CompanionPlan>> {
    validate(p)?;
    let mut out = vec![];
    for c in p.companions.iter().filter(|c| c.applies_to(plat)) {
        if let Some(since) = &c.since {
            if crate::github::compare_tags(&release.tag_name, since).is_lt() {
                continue;
            }
        }
        let re = Regex::new(&c.pattern)?;
        let found: Vec<_> = release.assets.iter().filter(|a| re.is_match(&a.name) && !a.name.ends_with(".sig")).collect();
        let a = match found.as_slice() {
            [] if c.required => bail!("{} {} 缺少必要的附屬檔 {}（{}），無法安裝", p.id, release.tag_name, c.id, c.pattern),
            [] => continue,
            [a] => *a,
            many => bail!("{} {} 有多個檔案符合附屬檔 {}：{}", p.id, release.tag_name, c.id, many.iter().map(|a| a.name.as_str()).collect::<Vec<_>>().join("、")),
        };
        if a.size == 0 {
            bail!("{} 的大小為 0，拒絕", a.name);
        }
        if let Some(max) = c.max_size {
            if a.size > max {
                bail!("附屬檔 {} 大小 {} 超過宣告上限 {}", a.name, a.size, max);
            }
        }
        let caps = re.captures(&a.name).unwrap();
        let content_id = caps.name("sha256").map(|m| m.as_str().to_ascii_lowercase());
        let version = caps.name("version").map(|m| m.as_str().to_string()).or_else(|| content_id.clone());
        let sig_name = format!("{}.sig", a.name);
        out.push(CompanionPlan {
            id: c.id.clone(),
            name: a.name.clone(),
            size: a.size,
            url: a.browser_download_url.clone(),
            digest: a.digest.clone(),
            sig_url: release.assets.iter().find(|s| s.name == sig_name).map(|s| s.browser_download_url.clone()),
            version,
            content_id,
            place: c.place.clone(),
            env: c.env.clone(),
            state: CompanionState::Pending,
            downloaded: 0,
            resumed_from: 0,
            attempts: 0,
            sha256: None,
            verification: None,
        });
    }
    Ok(out)
}

// ------------------------------------------------------------------------------------------ verification

fn digest_hex(d: Option<&str>) -> Option<String> {
    d.and_then(|d| d.strip_prefix("sha256:")).filter(|h| h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit())).map(|h| h.to_ascii_lowercase())
}

/// The SHA-256 the file must have, known before downloading it (GitHub digest and/or SHA256SUMS). The two must
/// agree; `None` when neither is published (the file is then downloaded and its proof checked afterwards).
pub fn expected_sha(plan: &CompanionPlan, sums: Option<&str>) -> anyhow::Result<Option<String>> {
    let a = digest_hex(plan.digest.as_deref());
    let b = sums.and_then(|t| verify::find_in_sums(t, &plan.name));
    match (a, b) {
        (Some(a), Some(b)) if a != b => bail!("附屬檔 {} 的 GitHub digest 與 SHA256SUMS 不一致（{a} ≠ {b}），拒絕", plan.name),
        (Some(a), _) => Ok(Some(a)),
        (None, b) => Ok(b),
    }
}

/// What the verification of one companion file needs besides the file.
pub struct Proofs<'a> {
    /// `None`: the release has no SHA256SUMS. `Some(Err)`: it has one that could not be fetched.
    pub sums: Option<Result<&'a str, String>>,
    pub require_sums: bool,
    /// The catalog's key for the product (official) — when set, the signature is mandatory.
    pub key: Option<&'a str>,
    /// The fetched `.sig` (only fetched when there is a key and the release has one).
    pub sig: Option<Result<String, String>>,
}

/// Verify `file` (whose SHA-256 is `sha`) as companion `plan`. Same checks as the program package, plus: at least
/// one SHA-256 proof must pass, and a `sha256` group in the name must prefix the SHA-256.
pub fn evaluate(plan: &CompanionPlan, file: &Path, sha: &str, pr: &Proofs) -> VerifyReport {
    let github_digest = verify::check_github_digest(sha, plan.digest.as_deref());
    let mut checksum_file = match &pr.sums {
        None => verify::check_sums_file(sha, None, &plan.name),
        Some(Ok(t)) => verify::check_sums_file(sha, Some(t), &plan.name),
        Some(Err(e)) => Check::new(CheckStatus::Failed, format!("無法下載 SHA256SUMS：{e}")),
    };
    if pr.require_sums {
        checksum_file = verify::required(checksum_file);
    }
    if github_digest.status != CheckStatus::Passed && checksum_file.status != CheckStatus::Passed && checksum_file.status != CheckStatus::Failed && github_digest.status != CheckStatus::Failed {
        checksum_file = Check::new(CheckStatus::Failed, "附屬檔必須有 SHA-256 依據（GitHub digest 或 SHA256SUMS），此版本兩者皆無");
    }
    if let Some(cid) = &plan.content_id {
        if !sha.starts_with(cid.as_str()) {
            checksum_file = Check::new(CheckStatus::Failed, format!("檔名中的內容 ID {cid} 與 SHA-256 {sha} 不符"));
        }
    }
    let signature = match (pr.key, &plan.sig_url) {
        (None, Some(_)) => Check::new(CheckStatus::NotConfigured, "發布附有簽章，但產品清單未設定公鑰，無法驗證"),
        (None, None) => Check::new(CheckStatus::NotConfigured, "此產品尚未設定發布簽章公鑰"),
        (Some(_), None) => Check::new(CheckStatus::Failed, format!("產品要求簽章，但附屬檔 {} 缺少 .sig 檔", plan.name)),
        (Some(key), Some(_)) => match &pr.sig {
            Some(Ok(sig)) => match verify::verify_minisign(key, sig, file, sha) {
                Ok(()) => Check::new(CheckStatus::Passed, "minisign 簽章有效"),
                Err(e) => Check::new(CheckStatus::Failed, format!("簽章無效：{e}")),
            },
            Some(Err(e)) => Check::new(CheckStatus::Failed, format!("無法下載簽章：{e}")),
            None => Check::new(CheckStatus::Failed, "簽章未取得"),
        },
    };
    VerifyReport { sha256: sha.to_string(), github_digest, checksum_file, signature }
}

pub fn first_failure(r: &VerifyReport) -> String {
    [&r.github_digest, &r.checksum_file, &r.signature].iter().find(|c| c.status == CheckStatus::Failed).map(|c| c.detail.clone()).unwrap_or_default()
}

// ------------------------------------------------------------------------------------------ store

pub fn store_dir(paths: &Paths) -> PathBuf {
    paths.data.join("companions")
}
fn blobs_dir(paths: &Paths) -> PathBuf {
    store_dir(paths).join("blobs")
}
fn refs_file(paths: &Paths) -> PathBuf {
    store_dir(paths).join("refs.json")
}
pub fn blob_path(paths: &Paths, sha: &str) -> PathBuf {
    blobs_dir(paths).join(sha)
}
fn lock(paths: &Paths) -> anyhow::Result<crate::lock::FileLock> {
    crate::lock::FileLock::acquire(&store_dir(paths).join(".store.lock"), std::time::Duration::from_secs(60))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StoredBlob {
    pub size: u64,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub added_at: u64,
    /// `product@tag` of every installed version using it.
    #[serde(default)]
    pub refs: BTreeSet<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Refs {
    #[serde(default)]
    pub blobs: BTreeMap<String, StoredBlob>,
}

pub fn refs(paths: &Paths) -> Refs {
    load_json(&refs_file(paths))
}

fn valid_sha(sha: &str) -> bool {
    sha.len() == 64 && sha.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

/// The stored blob for `sha`, if present with the expected size (its content is re-verified by the caller).
pub fn lookup(paths: &Paths, sha: &str, size: u64) -> Option<PathBuf> {
    if !valid_sha(sha) {
        return None;
    }
    let p = blob_path(paths, sha);
    (fs::metadata(&p).ok()?.len() == size).then_some(p)
}

/// Move a verified download into the store (or drop it when the blob is already there). Returns the blob path.
pub fn adopt(paths: &Paths, plan: &CompanionPlan, sha: &str, file: &Path) -> anyhow::Result<PathBuf> {
    if !valid_sha(sha) {
        bail!("無效的 SHA-256");
    }
    fs::create_dir_all(blobs_dir(paths))?;
    let _g = lock(paths)?;
    let blob = blob_path(paths, sha);
    let size = fs::metadata(file)?.len();
    // an existing blob is kept only if its content really is `sha` (never trust a size match alone)
    if fs::metadata(&blob).map(|m| m.len() == size).unwrap_or(false) && verify::sha256_file(&blob).ok().as_deref() == Some(sha) {
        let _ = fs::remove_file(file);
    } else {
        let _ = fs::remove_file(&blob);
        if fs::rename(file, &blob).is_err() {
            // another volume: copy under a temporary name, then rename (no half-written blob is ever visible)
            let tmp = blobs_dir(paths).join(format!(".in-{sha}"));
            fs::copy(file, &tmp).context("無法寫入附屬檔儲存區")?;
            fs::rename(&tmp, &blob)?;
            let _ = fs::remove_file(file);
        }
    }
    let mut r = refs(paths);
    let e = r.blobs.entry(sha.to_string()).or_default();
    e.size = size;
    e.id = plan.id.clone();
    e.name = plan.name.clone();
    e.added_at = now_secs();
    save_json(&refs_file(paths), &r)?;
    Ok(blob)
}

/// A stored blob failed re-verification (changed on disk): remove it so it is downloaded again.
pub fn forget(paths: &Paths, sha: &str) {
    if !valid_sha(sha) {
        return;
    }
    if let Ok(_g) = lock(paths) {
        let _ = fs::remove_file(blob_path(paths, sha));
        let mut r = refs(paths);
        if r.blobs.get(sha).is_some_and(|b| b.refs.is_empty()) {
            r.blobs.remove(sha);
        }
        let _ = save_json(&refs_file(paths), &r);
    }
}

/// Record that version `owner` uses these blobs.
pub fn add_refs(paths: &Paths, owner: &str, shas: &[String]) -> anyhow::Result<()> {
    if shas.is_empty() {
        return Ok(());
    }
    let _g = lock(paths)?;
    let mut r = refs(paths);
    for s in shas {
        r.blobs.entry(s.clone()).or_default().refs.insert(owner.to_string());
    }
    Ok(save_json(&refs_file(paths), &r)?)
}

/// Version `owner` is gone: drop its references; blobs nobody uses any more are deleted (orphans from failed
/// installs after a grace period).
pub fn release(paths: &Paths, owner: &str) -> anyhow::Result<()> {
    if !refs_file(paths).exists() {
        return Ok(());
    }
    let _g = lock(paths)?;
    let mut r = refs(paths);
    let now = now_secs();
    let mut gone = vec![];
    for (sha, b) in r.blobs.iter_mut() {
        let had = b.refs.remove(owner);
        if b.refs.is_empty() && (had || now.saturating_sub(b.added_at) > ORPHAN_GRACE_SECS) {
            gone.push(sha.clone());
        }
    }
    for sha in gone {
        let p = blob_path(paths, &sha);
        if fs::remove_file(&p).is_ok() || !p.exists() {
            r.blobs.remove(&sha);
        }
    }
    Ok(save_json(&refs_file(paths), &r)?)
}

// ------------------------------------------------------------------------------------------ install

/// What an installed version records about one of its companions.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InstalledCompanion {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub version: Option<String>,
    pub sha256: String,
    pub size: u64,
    /// Where it was placed in the version folder (`place`), if anywhere.
    #[serde(default)]
    pub path: Option<PathBuf>,
    #[serde(default)]
    pub env: Option<String>,
    #[serde(default)]
    pub verification: VerifyReport,
    /// Taken from the store (no download) when this version was installed.
    #[serde(default)]
    pub reused: bool,
}

/// The folder a placement is relative to.
fn base_dir(base: PlaceBase, install_dir: &Path, launch: &Path) -> PathBuf {
    match base {
        PlaceBase::InstallDir => install_dir.to_path_buf(),
        PlaceBase::LaunchDir => {
            // never inside a macOS bundle: the folder that holds the .app
            let mut l = launch.to_path_buf();
            if let Some(app) = launch.ancestors().find(|a| a.extension().is_some_and(|x| x.eq_ignore_ascii_case("app"))) {
                l = app.to_path_buf();
            }
            l.parent().map(Path::to_path_buf).unwrap_or_else(|| install_dir.to_path_buf())
        }
    }
}

/// Hard link `blob` at `dest` (copy where links are impossible), via a temporary name.
fn link_or_copy(blob: &Path, dest: &Path) -> anyhow::Result<()> {
    let tmp = dest.with_file_name(format!(".cyw-companion-{}", dest.file_name().unwrap_or_default().to_string_lossy()));
    let _ = fs::remove_file(&tmp);
    if fs::hard_link(blob, &tmp).is_err() {
        let size = fs::metadata(blob)?.len();
        check_space(&[(dest.parent().unwrap_or(dest).to_path_buf(), size)])?;
        fs::copy(blob, &tmp).with_context(|| format!("無法複製附屬檔到 {}", dest.display()))?;
    }
    if let Err(e) = fs::rename(&tmp, dest) {
        let _ = fs::remove_file(&tmp);
        return Err(e).with_context(|| format!("無法放置附屬檔 {}", dest.display()));
    }
    Ok(())
}

/// Put a ready companion into a freshly installed version folder. Refuses to replace a file the package itself
/// brought.
pub fn place(paths: &Paths, plan: &CompanionPlan, sha: &str, install_dir: &Path, launch: &Path, reused: bool, report: VerifyReport) -> anyhow::Result<InstalledCompanion> {
    let blob = blob_path(paths, sha);
    let mut path = None;
    if let Some(pl) = &plan.place {
        valid_rel_path(&pl.path)?;
        let base = base_dir(pl.base, install_dir, launch);
        if !base.starts_with(install_dir) {
            bail!("附屬檔位置不在安裝資料夾內：{}", base.display());
        }
        let dest = base.join(&pl.path);
        if fs::symlink_metadata(&dest).is_ok() {
            bail!("安裝套件內已有 {}，拒絕以附屬檔覆蓋", dest.display());
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        link_or_copy(&blob, &dest)?;
        path = Some(dest);
    }
    Ok(InstalledCompanion {
        id: plan.id.clone(),
        name: plan.name.clone(),
        version: plan.version.clone(),
        sha256: sha.to_string(),
        size: plan.size,
        path,
        env: plan.env.clone(),
        verification: report,
        reused,
    })
}

/// Environment for starting version `v`: one variable per companion that declares one. A placed file that went
/// missing is restored from the store; a companion that cannot be found refuses the start (the product would fail
/// in a less clear way).
pub fn launch_env(paths: &Paths, product_id: &str, v: &InstalledVersion) -> anyhow::Result<Vec<(String, OsString)>> {
    let mut env = vec![];
    for c in &v.companions {
        if c.verification.any_failed() {
            bail!("{product_id} {} 的附屬檔 {} 驗證紀錄有失敗項目，拒絕啟動", v.tag, c.id);
        }
        let file = match &c.path {
            Some(p) => {
                if fs::metadata(p).map(|m| m.len()).ok() != Some(c.size) {
                    let blob = lookup(paths, &c.sha256, c.size).ok_or_else(|| anyhow!("{product_id} {} 的附屬檔 {} 遺失，請重新安裝此版本（cyw install {product_id}@{}）", v.tag, c.id, v.tag))?;
                    if crate::verify::sha256_file(&blob)? != c.sha256 {
                        bail!("{product_id} {} 的附屬檔 {} 在儲存區中已損毀，請重新安裝此版本", v.tag, c.id);
                    }
                    let _ = fs::remove_file(p);
                    link_or_copy(&blob, p)?;
                }
                p.clone()
            }
            None => lookup(paths, &c.sha256, c.size).ok_or_else(|| anyhow!("{product_id} {} 的附屬檔 {} 遺失，請重新安裝此版本", v.tag, c.id))?,
        };
        if let Some(k) = &c.env {
            env.push((k.clone(), file.into_os_string()));
        }
    }
    Ok(env)
}

// ------------------------------------------------------------------------------------------ disk space

/// Free bytes on the volume holding `path` (or its nearest existing ancestor).
pub fn free_space(path: &Path) -> std::io::Result<u64> {
    let p = existing_ancestor(path);
    fs4::available_space(&p)
}

fn existing_ancestor(path: &Path) -> PathBuf {
    path.ancestors().find(|a| a.exists()).map(Path::to_path_buf).unwrap_or_else(|| path.to_path_buf())
}

/// Identifies the volume of `path`, to add up what goes onto the same disk.
pub fn volume_key(path: &Path) -> String {
    let p = existing_ancestor(path);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let Ok(m) = fs::metadata(&p) {
            return format!("dev:{}", m.dev());
        }
    }
    let c = fs::canonicalize(&p).unwrap_or(p);
    match c.components().next() {
        Some(Component::Prefix(x)) => x.as_os_str().to_string_lossy().to_ascii_lowercase(),
        Some(other) => other.as_os_str().to_string_lossy().to_string(),
        None => String::new(),
    }
}

fn human(b: u64) -> String {
    const U: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = b as f64;
    let mut i = 0;
    while v >= 1024.0 && i < U.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 { format!("{b} B") } else { format!("{v:.1} {}", U[i]) }
}

/// Fail with a clear message unless every volume has room for what goes onto it (plus `SPACE_RESERVE`).
pub fn check_space(needs: &[(PathBuf, u64)]) -> anyhow::Result<()> {
    check_space_with(needs, free_space, volume_key)
}

pub fn check_space_with(needs: &[(PathBuf, u64)], free: impl Fn(&Path) -> std::io::Result<u64>, key: impl Fn(&Path) -> String) -> anyhow::Result<()> {
    let mut by_vol: BTreeMap<String, (PathBuf, u64)> = BTreeMap::new();
    for (dir, n) in needs {
        let e = by_vol.entry(key(dir)).or_insert_with(|| (dir.clone(), 0));
        e.1 = e.1.saturating_add(*n);
    }
    for (dir, need) in by_vol.values() {
        if *need == 0 {
            continue;
        }
        let have = match free(dir) {
            Ok(h) => h,
            Err(_) => continue, // cannot measure (unusual file system): the write itself will report a full disk
        };
        let total = need.saturating_add(SPACE_RESERVE);
        if have < total {
            bail!(
                "磁碟空間不足：{} 所在的磁碟需要 {}（另保留 {}），目前只有 {} 可用。請釋放空間後再試，已安裝的版本沒有變動。",
                dir.display(),
                human(*need),
                human(SPACE_RESERVE),
                human(have)
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
