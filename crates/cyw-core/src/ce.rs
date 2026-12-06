//! CYW-CE community index: fetched from the CYW API and verified through the CE trust chain (never the Pikara
//! key), rollback-protected (`sequence` and the revocation list's sequence never decrease), cached on disk and
//! re-verified on every load (an expired or revoked signing key invalidates the cache).
//!
//! Trust chain: **offline** CE root key → certifies a short-lived, revocable signing key (`pikara_secure::chain`)
//! → the signing key signs the index → the index lists each reviewed author's key → the author key signs the
//! release assets. Entries that break any rule (malformed id, unknown or unverified author, reserved name,
//! author key equal to the Pikara key, unsafe asset names) are dropped, never "repaired".

use crate::catalog::{AssetRule, Category, Product};
use crate::github::{GhAsset, GhRelease};
use crate::hub::Core;
use crate::install::InstallKind;
use crate::source::{self, Source};
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Signed {
    /// The exact signed bytes (a JSON document as a string).
    pub index: String,
    /// Signature by the certified signing key.
    pub signature: String,
    /// Signing-key certificate, signed by the offline CE root.
    pub cert: pikara_secure::chain::CertBlob,
    /// Revocation list, signed by the offline CE root.
    pub revocations: pikara_secure::chain::RevocationBlob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CeIndex {
    pub version: u32,
    pub sequence: u64,
    #[serde(default)]
    pub generated_at: u64,
    pub authors: BTreeMap<String, CeAuthor>,
    pub software: Vec<CeSoftware>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CeAuthor {
    pub user_id: String,
    #[serde(default)]
    pub nickname: String,
    #[serde(default)]
    pub key_id: String,
    pub public_key: String,
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CeFeedback {
    /// "cyw" | "github" | "external"
    pub mode: String,
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CeSoftware {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub kind: String,
    pub namespace: String,
    pub repo: String,
    pub license: String,
    #[serde(default)]
    pub homepage: Option<String>,
    #[serde(default)]
    pub tagline: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub maintainers: Vec<String>,
    #[serde(default)]
    pub feedback: CeFeedback,
    pub versions: Vec<CeVersion>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CeVersion {
    pub version: String,
    pub tag: String,
    #[serde(default)]
    pub published_at: Option<u64>,
    pub assets: Vec<CeAsset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CeAsset {
    /// `{os}-{arch}`, e.g. `windows-x86_64`.
    pub platform: String,
    pub name: String,
    pub sha256: String,
    pub kind: InstallKind,
    #[serde(default)]
    pub launch: Option<String>,
    /// File name of the minisign signature asset (required).
    pub signature: String,
    #[serde(default)]
    pub size: u64,
}

/// In-memory CE state (index + why it is missing).
#[derive(Debug, Clone, Default)]
pub struct CeState {
    pub index: Option<CeIndex>,
    pub signed: Option<Signed>,
    pub error: Option<String>,
    pub dropped: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Persisted {
    max_sequence: u64,
    #[serde(default)]
    max_revocation_sequence: u64,
}

/// CE is usable only when this build has both an online service and a CE trust root. Release builds of
/// v0.2.0-alpha have neither (both are set after the Owner's key ceremony and deployment), so the app hides
/// the mode switch; the CLI still lets you switch but says nothing can be listed or installed.
pub fn available() -> bool {
    crate::feedback::client::configured_base().is_some() && pikara_secure::keys::ce_root_pubkey().is_some()
}

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn safe_file_name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 200 && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'))
}

fn valid_repo(s: &str) -> bool {
    let mut it = s.split('/');
    let ok = |p: Option<&str>| p.is_some_and(|p| !p.is_empty() && p.len() <= 100 && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) && p != "." && p != "..");
    ok(it.next()) && ok(it.next()) && it.next().is_none()
}

fn valid_tag(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'))
}

/// What a verification established besides the index (persisted for rollback protection).
#[derive(Debug, Clone)]
pub struct ChainInfo {
    pub cert_serial: u64,
    pub cert_not_after: u64,
    pub revocation_sequence: u64,
}

/// Verify a signed index through the CE chain and apply all entry rules.
/// `min_sequence` / `min_revocation_sequence` = highest ones seen before; `now` = current Unix time.
pub fn verify(signed: &Signed, root: &str, official_names: &[String], min_sequence: u64, min_revocation_sequence: u64, now: u64) -> Result<(CeIndex, Vec<String>, ChainInfo)> {
    if pikara_secure::keys::same_key(root, pikara_secure::keys::PIKARA_RELEASE_PUBKEY) {
        bail!("CE 根金鑰不可與 Pikara 官方金鑰相同");
    }
    let (cert, revs) = pikara_secure::chain::verify_chain(root, &signed.cert, &signed.revocations, "ce-index", now, min_revocation_sequence).map_err(|e| anyhow!("CE 簽署鏈無效：{e}"))?;
    pikara_secure::chain::verify_signed_by(&cert, &signed.signature, signed.index.as_bytes()).map_err(|e| anyhow!("CE 軟體索引簽章無效：{e}"))?;
    let info = ChainInfo { cert_serial: cert.serial, cert_not_after: cert.not_after, revocation_sequence: revs.sequence };
    let mut idx: CeIndex = serde_json::from_str(&signed.index).context("CE 軟體索引格式錯誤")?;
    if idx.version != 1 {
        bail!("不支援的 CE 索引版本 {}", idx.version);
    }
    if idx.sequence < min_sequence {
        bail!("CE 軟體索引比已見過的舊（{} < {}），可能是重放攻擊，已拒絕", idx.sequence, min_sequence);
    }
    let mut dropped = Vec::new();
    // Authors: being listed in the root-signed index means the platform reviewed this author's key.
    // `verified` (the developer badge) is shown to the user but is not needed to install.
    // The key must parse, and must never be the Pikara key; the namespace must not be reserved.
    idx.authors.retain(|ns, a| {
        let ok = !source::is_reserved(ns, official_names)
            && pikara_secure::keys::public_key(&a.public_key).is_ok()
            && !pikara_secure::keys::same_key(&a.public_key, pikara_secure::keys::PIKARA_RELEASE_PUBKEY);
        if !ok {
            dropped.push(format!("作者 {ns}：名稱保留或金鑰無效"));
        }
        ok
    });
    let mut seen = std::collections::BTreeSet::new();
    let authors = idx.authors.clone();
    idx.software.retain(|s| {
        let why = (|| -> Option<String> {
            let id = source::parse_ce(&s.id).ok_or_else(|| "ID 格式錯誤".to_string()).ok();
            let Some(id) = id else { return Some("ID 格式錯誤".into()) };
            if id.namespace != s.namespace {
                return Some("命名空間不符".into());
            }
            if !authors.contains_key(&s.namespace) {
                return Some("作者不在已簽署的作者清單中".into());
            }
            if source::is_reserved(&id.name, official_names) || source::is_reserved(&s.name, official_names) {
                return Some("名稱與官方軟體或平台名稱衝突".into());
            }
            if !valid_repo(&s.repo) {
                return Some("repo 格式錯誤".into());
            }
            if !seen.insert(s.id.to_ascii_lowercase()) {
                return Some("ID 重複".into());
            }
            for v in &s.versions {
                if !valid_tag(&v.tag) {
                    return Some(format!("版本標籤無效：{}", v.tag));
                }
                for a in &v.assets {
                    let hex = a.sha256.len() == 64 && a.sha256.chars().all(|c| c.is_ascii_hexdigit());
                    if !safe_file_name(&a.name) || !safe_file_name(&a.signature) || !hex || a.platform.split('-').count() != 2 {
                        return Some(format!("檔案資訊無效：{}", a.name));
                    }
                }
            }
            None
        })();
        if let Some(w) = &why {
            dropped.push(format!("{}：{w}", s.id));
        }
        why.is_none()
    });
    Ok((idx, dropped, info))
}

impl CeIndex {
    pub fn find(&self, id: &str) -> Option<&CeSoftware> {
        self.software.iter().find(|s| s.id.eq_ignore_ascii_case(id.trim()))
    }

    pub fn author_key(&self, namespace: &str) -> Option<&str> {
        self.authors.get(namespace).map(|a| a.public_key.as_str())
    }

    /// The CE entry as a catalog `Product` (source = ce, signature key = the author's reviewed key).
    pub fn product(&self, s: &CeSoftware) -> Option<Product> {
        let key = self.author_key(&s.namespace)?.to_string();
        let mut assets: BTreeMap<String, Vec<AssetRule>> = BTreeMap::new();
        for v in &s.versions {
            for a in &v.assets {
                let rules = assets.entry(a.platform.clone()).or_default();
                let pattern = format!("^{}$", regex::escape(&a.name));
                if !rules.iter().any(|r| r.pattern == pattern) {
                    rules.push(AssetRule { pattern, kind: a.kind, launch: a.launch.clone() });
                }
            }
        }
        Some(Product {
            id: s.id.clone(),
            legacy_ids: vec![],
            name: s.name.clone(),
            tagline: s.tagline.clone(),
            description: s.description.clone(),
            repo: Some(s.repo.clone()),
            glyph: None,
            assets,
            ignore_assets: vec![r"\.minisig$".into(), r"\.sig$".into()],
            minisign_public_key: Some(key),
            category: if s.kind == "devtool" { Category::DevTool } else { Category::App },
            cli: None,
            default_channel: None,
            plugin_index: None,
            source: Source::Ce,
            data: None,
            icon: None,
            i18n: Default::default(),
            require_checksum_file: false,
            accept_before_prune: false,
            // the CE index cannot declare companion files (official catalog only)
            companions: vec![],
        })
    }

    /// Approved versions as GitHub-shaped releases (download URLs are always github.com release assets of the
    /// listed repo; the digest is the index's SHA-256, which the download is checked against).
    pub fn releases(&self, s: &CeSoftware) -> Vec<GhRelease> {
        s.versions
            .iter()
            .map(|v| GhRelease {
                tag_name: v.tag.clone(),
                name: Some(v.version.clone()),
                prerelease: false,
                draft: false,
                published_at: v.published_at.map(|t| t.to_string()),
                html_url: format!("https://github.com/{}/releases/tag/{}", s.repo, v.tag),
                body: None,
                assets: v
                    .assets
                    .iter()
                    .map(|a| GhAsset {
                        name: a.name.clone(),
                        size: a.size,
                        browser_download_url: asset_url(&s.repo, &v.tag, &a.name),
                        digest: Some(format!("sha256:{}", a.sha256.to_ascii_lowercase())),
                    })
                    .collect(),
            })
            .collect()
    }
}

pub fn asset_url(repo: &str, tag: &str, name: &str) -> String {
    format!("https://github.com/{repo}/releases/download/{tag}/{name}")
}

// ------------------------------------------------------------------ disk + network ----

fn dir(core: &Core) -> std::path::PathBuf {
    core.paths.data.join("ce")
}

fn official_names(core: &Core) -> Vec<String> {
    core.catalog.iter().flat_map(|p| [p.id.clone(), p.name.clone()].into_iter().chain(p.legacy_ids.clone())).collect()
}

/// Load and re-verify the cached index (startup; GUI and CLI).
pub fn load_cached(core: &Core) {
    let mut st = CeState::default();
    match pikara_secure::keys::ce_root_pubkey() {
        None => st.error = Some("CE 平台根金鑰尚未設定：目前無法驗證及安裝社群軟體".into()),
        Some(root) => {
            let signed: Option<Signed> = std::fs::read(dir(core).join("index.json")).ok().and_then(|b| serde_json::from_slice(&b).ok());
            if let Some(signed) = signed {
                let p: Persisted = crate::util::load_json(&dir(core).join("state.json"));
                match verify(&signed, &root, &official_names(core), p.max_sequence, p.max_revocation_sequence, now()) {
                    Ok((idx, dropped, _)) => {
                        st.index = Some(idx);
                        st.signed = Some(signed);
                        st.dropped = dropped;
                    }
                    Err(e) => st.error = Some(format!("快取的 CE 索引無法驗證，已忽略：{e:#}")),
                }
            }
        }
    }
    *core.ce.write().unwrap() = st;
}

/// Highest revocation-list sequence this installation has seen (shared by the CE index and CE legal manifests).
pub fn min_revocation_sequence(paths: &crate::paths::Paths) -> u64 {
    let p: Persisted = crate::util::load_json(&paths.data.join("ce").join("state.json"));
    p.max_revocation_sequence
}

/// Accept a signed index (from the API, or a test): verify, enforce rollback protection, cache.
pub fn accept(core: &Core, signed: Signed) -> Result<usize> {
    let root = pikara_secure::keys::ce_root_pubkey().ok_or_else(|| anyhow!("CE 平台根金鑰尚未設定：無法驗證社群軟體索引"))?;
    let state_file = dir(core).join("state.json");
    let p: Persisted = crate::util::load_json(&state_file);
    let (idx, dropped, info) = verify(&signed, &root, &official_names(core), p.max_sequence, p.max_revocation_sequence, now())?;
    std::fs::create_dir_all(dir(core))?;
    crate::util::save_json(&dir(core).join("index.json"), &signed)?;
    crate::util::save_json(&state_file, &Persisted { max_sequence: idx.sequence.max(p.max_sequence), max_revocation_sequence: info.revocation_sequence.max(p.max_revocation_sequence) })?;
    let n = idx.software.len();
    *core.ce.write().unwrap() = CeState { index: Some(idx), signed: Some(signed), error: None, dropped };
    Ok(n)
}

/// Fetch the index from the CYW API (`GET /v1/ce/index`).
pub async fn refresh(core: &Core) -> Result<usize> {
    let base = crate::feedback::client::configured_base().ok_or_else(|| anyhow!("CYW 線上服務尚未設定（無法取得社群軟體索引）"))?;
    let c = crate::feedback::client::Client::new(&base, core.resolver.clone())?;
    let (_, v) = c.json(reqwest::Method::GET, "/v1/ce/index", &[], None, None).await?;
    let signed: Signed = serde_json::from_value(v).context("CE 索引回應格式錯誤")?;
    match accept(core, signed) {
        Ok(n) => Ok(n),
        Err(e) => {
            core.ce.write().unwrap().error = Some(format!("{e:#}"));
            Err(e)
        }
    }
}

/// Anonymous download count — only when the user opted in (Settings → 分享匿名下載次數, default off).
pub async fn report_download(core: &Core, id: &str, version: &str) {
    if !core.settings.read().unwrap().ce_download_stats {
        return;
    }
    let Some(base) = crate::feedback::client::configured_base() else { return };
    let Ok(c) = crate::feedback::client::Client::new(&base, core.resolver.clone()) else { return };
    let body = serde_json::json!({ "software_id": id, "version": version });
    let _ = c.json(reqwest::Method::POST, "/v1/ce/stats/download", &[], Some(&body), None).await;
}

#[cfg(test)]
pub(crate) mod tests;
