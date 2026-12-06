use crate::github::Channel;
use crate::install::InstallKind;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// One entry of the product list. The list is bundled with the app
/// (`catalog/products.json`); versions and downloads always come from GitHub Releases.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Product {
    /// The full product name, used everywhere as the package identifier (case-insensitive, unique; see `ids`).
    pub id: String,
    /// Identifiers earlier CYW versions used; only for migrating existing records, never accepted as input.
    #[serde(default)]
    pub legacy_ids: Vec<String>,
    pub name: String,
    pub tagline: String,
    pub description: String,
    /// `owner/name`. `None` means the product is still in development and has no repo yet.
    #[serde(default)]
    pub repo: Option<String>,
    #[serde(default)]
    pub glyph: Option<String>,
    /// Official product icon bundled with CYW (`src/assets/products/<icon>.svg`); shown instead of the glyph.
    #[serde(default)]
    pub icon: Option<String>,
    /// Name / tagline / description in other languages, keyed by BCP 47 tag (`en`, `zh-CN`). The top-level fields
    /// are Traditional Chinese (zh-TW).
    #[serde(default)]
    pub i18n: BTreeMap<String, LocalizedText>,
    /// Asset rules keyed by `"{os}-{arch}"`, tried in order.
    #[serde(default)]
    pub assets: BTreeMap<String, Vec<AssetRule>>,
    /// Asset name regexes that are never installable (checksums, signatures, extras).
    #[serde(default)]
    pub ignore_assets: Vec<String>,
    /// Minisign / Tauri-updater public key. When set, a matching `.sig` asset is REQUIRED.
    #[serde(default)]
    pub minisign_public_key: Option<String>,
    /// Where the product is listed (applications or developer tools).
    #[serde(default)]
    pub category: Category,
    /// Command-line tools: the binary CYW can put on the user's PATH. Such products have no window to open.
    #[serde(default)]
    pub cli: Option<CliSpec>,
    /// Channel used until the user picks one (e.g. alpha for a product that only has prereleases so far).
    #[serde(default)]
    pub default_channel: Option<Channel>,
    /// HTTPS URL of the signed plugin index (`plugins.json` + `plugins.json.sig`), if the software has plugins.
    #[serde(default)]
    pub plugin_index: Option<String>,
    /// Official (bundled catalog) or CE (built from the verified community index). Never from the UI mode.
    #[serde(default)]
    pub source: crate::source::Source,
    /// Where the software keeps its user data, if CYW can redirect it (per-channel isolation, data guard).
    #[serde(default)]
    pub data: Option<DataSpec>,
    /// A release must publish a SHA256SUMS file listing the package; without one the download is rejected
    /// (by default a missing checksum file only counts as "not available").
    #[serde(default)]
    pub require_checksum_file: bool,
    /// Automatic retention waits until the new version has been *accepted*: started through CYW and still running
    /// after a short check (see `launch::accept`). Only then are expired versions removed, and the previous
    /// accepted version is always kept for rollback.
    #[serde(default)]
    pub accept_before_prune: bool,
    /// Extra release files installed with the program (asset packs, models), each with its own identity and
    /// content-addressed storage; see `companion` and `docs/companion-assets.md`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub companions: Vec<crate::companion::CompanionSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalizedText {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub tagline: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

impl Product {
    /// Tagline and description in `lang` (`en`, `zh-CN`, `zh-TW`, or a longer tag such as `en-US`), falling back
    /// to the language part, then to the zh-TW text.
    pub fn localized(&self, lang: &str) -> (String, String, String) {
        let base = lang.split(['-', '_']).next().unwrap_or(lang);
        let t = self
            .i18n
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(lang))
            .or_else(|| self.i18n.iter().find(|(k, _)| k.eq_ignore_ascii_case(base)))
            .map(|(_, v)| v);
        let pick = |o: Option<&Option<String>>, d: &String| o.and_then(|x| x.clone()).filter(|x| !x.trim().is_empty()).unwrap_or_else(|| d.clone());
        (pick(t.map(|t| &t.name), &self.name), pick(t.map(|t| &t.tagline), &self.tagline), pick(t.map(|t| &t.description), &self.description))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataSpec {
    /// Environment variable the software reads for its data directory (e.g. `PIKARA_STUDIO_DATA`). CYW sets it
    /// when a version must use a separate data directory (beta / alpha / nightly, or an isolated profile).
    pub env: String,
    /// Prerelease versions share the stable data unless the user turns that off (the product's own storage is
    /// already safe for every channel, e.g. RunLlama's movable `ssd://` root). Used when the user has not set a
    /// data policy for the product.
    #[serde(default)]
    pub share_with_stable_by_default: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    #[default]
    App,
    DevTool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliSpec {
    /// Binary name without extension (`runxc`); `.exe` is added on Windows.
    pub binary: String,
    /// Operating systems (`windows`, `macos`, `linux`) where the product *is* a command-line tool; empty = all.
    /// e.g. PikaraScienceStudio is a GUI app on Windows / macOS and CLI-only on Linux.
    #[serde(default)]
    pub platforms: Vec<String>,
}

impl CliSpec {
    pub fn applies_here(&self) -> bool {
        self.platforms.is_empty() || self.platforms.iter().any(|p| p.eq_ignore_ascii_case(crate::platform::current_os()))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRule {
    pub pattern: String,
    pub kind: InstallKind,
    /// Relative path (or file name) of the executable to launch, for installers / archives.
    #[serde(default)]
    pub launch: Option<String>,
}

pub fn load() -> Vec<Product> {
    #[allow(unused_mut)]
    let mut c: Vec<Product> = serde_json::from_str(include_str!("../catalog/products.json")).expect("bundled catalog/products.json must be valid");
    // Debug builds only (compiled out of release builds): integration tests add throwaway products whose
    // releases come from a local folder (`PIKARA_CYW_TEST_RELEASES`), so multi-version install / switch /
    // rollback / launch can be tested end to end on every OS without publishing anything.
#[cfg(any(debug_assertions, feature = "test-feed"))]
    {
        c = crate::testfeed::merge(c, crate::testfeed::catalog());
    }
    official_only(c).expect("bundled catalog must contain official products only")
}

/// The official catalog can only hold official entries: no CE source, no `ce:` ids.
pub fn official_only(c: Vec<Product>) -> Result<Vec<Product>, String> {
    for p in &c {
        if p.source != crate::source::Source::Official || crate::source::looks_ce(&p.id) || p.legacy_ids.iter().any(|l| crate::source::looks_ce(l)) {
            return Err(format!("{} is not an official product", p.id));
        }
    }
    Ok(c)
}

#[cfg(test)]
mod tests {
    #[test]
    fn official_catalog_refuses_ce_entries() {
        let mut c = super::load();
        let mut ce = c[0].clone();
        ce.id = "ce:alice/Hello".into();
        c.push(ce);
        assert!(super::official_only(c.clone()).is_err());
        let mut c = super::load();
        c[0].source = crate::source::Source::Ce;
        assert!(super::official_only(c).is_err());
        let json = r#"[{"id":"X1","name":"X","tagline":"","description":"","source":"ce"}]"#;
        let parsed: Vec<super::Product> = serde_json::from_str(json).unwrap();
        assert!(super::official_only(parsed).is_err());
    }

    #[test]
    fn catalog_parses() {
        let c = super::load();
        assert!(c.iter().any(|p| p.id == "PikaraScienceStudio"));
        crate::ids::check_unique(&c).unwrap();
        for p in &c {
            for rules in p.assets.values() {
                for r in rules {
                    regex::Regex::new(&r.pattern).unwrap();
                }
            }
        }
    }

    fn plat(os: &str, arch: &str) -> crate::platform::Platform {
        crate::platform::Platform { os: os.into(), arch: arch.into(), build_arch: arch.into(), rosetta: false }
    }

    /// A GitHub release shaped like RunLlama's: the Tauri NSIS installer, its minisign signature, SHA256SUMS.
    fn runllama_release(tag: &str) -> crate::github::GhRelease {
        let v = tag.trim_start_matches('v');
        let asset = |name: String| serde_json::json!({"name": name, "size": 1, "browser_download_url": format!("https://github.com/eddiesu9420minecraft-wq/RunLlama/releases/download/{tag}/{name}")});
        serde_json::from_value(serde_json::json!({
            "tag_name": tag, "prerelease": true, "draft": false, "html_url": "",
            "assets": [asset(format!("RunLlama_{v}_x64-setup.exe")), asset(format!("RunLlama_{v}_x64-setup.exe.sig")), asset("SHA256SUMS.txt".into())]
        }))
        .unwrap()
    }

    #[test]
    fn runllama_entry() {
        let c = super::load();
        let p = c.iter().find(|p| p.id == "RunLlama").expect("RunLlama is in the official catalog");
        assert_eq!(p.repo.as_deref(), Some("eddiesu9420minecraft-wq/RunLlama"));
        assert_eq!(p.source, crate::source::Source::Official);
        assert_eq!(p.default_channel, Some(crate::github::Channel::Alpha));
        // signed with the Pikara release key (same key id as the other official products), checksums required
        let key = p.minisign_public_key.as_deref().unwrap();
        assert!(pikara_secure::keys::same_key(key, c.iter().find(|x| x.id == "runX").unwrap().minisign_public_key.as_deref().unwrap()));
        assert!(p.require_checksum_file && p.accept_before_prune);
        // data: never redirected for any channel unless the user asks (RunLlama's own ssd:// root is shared)
        let d = p.data.as_ref().unwrap();
        assert_eq!(d.env, "RUNLLAMA_STORAGE_BASE");
        assert!(d.share_with_stable_by_default);
        // official icon + three languages
        assert_eq!(p.icon.as_deref(), Some("runllama"));
        let (_, en_tag, en_desc) = p.localized("en-US");
        assert!(en_tag.starts_with("Local AI model manager") && en_desc.contains("ssd://"));
        let (_, cn_tag, _) = p.localized("zh-CN");
        assert!(cn_tag.contains("本机"));
        assert_eq!(p.localized("zh-TW").1, p.tagline);
        assert_eq!(p.localized("fr").1, p.tagline, "unknown languages fall back to the originals");

        // installable only on Windows x64: the NSIS installer is picked, never the signature or checksum file
        let r = runllama_release("v0.2.0-alpha");
        let a = crate::platform::select_asset(p, &r, &plat("windows", "x86_64")).unwrap();
        assert_eq!(a.name, "RunLlama_0.2.0-alpha_x64-setup.exe");
        assert_eq!(a.kind, crate::install::InstallKind::Nsis);
        assert_eq!(a.launch.as_deref(), Some("runllama-desktop.exe"));
        for (os, arch) in [("windows", "aarch64"), ("macos", "aarch64"), ("macos", "x86_64"), ("linux", "x86_64"), ("linux", "aarch64")] {
            assert!(crate::platform::select_asset(p, &r, &plat(os, arch)).is_none(), "{os}-{arch} must not be offered");
            assert!(!crate::hub::supports_platform(p, &plat(os, arch)), "{os}-{arch}");
        }
        assert!(crate::hub::supports_platform(p, &plat("windows", "x86_64")));
        assert_eq!(crate::github::classify(&r), crate::github::Channel::Alpha);
    }
}
