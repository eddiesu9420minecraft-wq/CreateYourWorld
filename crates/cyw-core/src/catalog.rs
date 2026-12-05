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
    /// The software's `vault://` root (persistent data, Pikara storage spec). CYW never deletes it: not on update,
    /// not on uninstall, not in cleanup. Absent means the default: a folder named like the product id.
    #[serde(default)]
    pub vault: Option<VaultSpec>,
}

/// Where a product keeps its `vault://` data (see `docs/dev-spec/STORAGE_URIS.md`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VaultSpec {
    /// Folder name under the OS data folder (`%APPDATA%`, `~/Library/Application Support`, `~/.local/share`).
    /// Default: the product id. The software's `storage.json` pointer there, if any, names a moved root.
    #[serde(default)]
    pub dir: Option<String>,
    /// Environment variable that replaces the vault root outright, if the software reads one.
    #[serde(default)]
    pub env: Option<String>,
    /// Further absolute folders (`~/` allowed) that hold the software's persistent data.
    #[serde(default)]
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataSpec {
    /// Environment variable the software reads for its data directory (e.g. `PIKARA_STUDIO_DATA`). CYW sets it
    /// when a version must use a separate data directory (beta / alpha / nightly, or an isolated profile).
    pub env: String,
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
}
