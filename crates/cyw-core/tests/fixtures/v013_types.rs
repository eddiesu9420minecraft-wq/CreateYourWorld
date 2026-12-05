//! The serde types CYW v0.1.3-alpha uses to read installed.json and settings.json, copied from tag v0.1.3-alpha
//! (`src-tauri/src/install.rs`, `settings.rs`, `verify.rs`, `github.rs`), with its reading rule: the whole file must
//! parse, or CYW 0.1.3 renames it to `.corrupt-<ts>` and starts with an EMPTY list (`util::load_json`). An app is
//! found by its exact 0.1.3 catalog id (`pikara-science-studio`, `runx`).
//!
//! Test fixture only (included with `#[path]` by cyw-core unit tests and cyw-cli integration tests). Never edit
//! these types to make a test pass: they describe a released version.
#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    #[default]
    Stable,
    Beta,
    Alpha,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum UpdateMode {
    Auto,
    #[default]
    Notify,
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum UiMotion {
    #[default]
    System,
    On,
    Off,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub max_concurrent_downloads: u8,
    pub keep_previous_versions: u8,
    pub launch_after_install: bool,
    pub default_channel: Channel,
    pub channels: BTreeMap<String, Channel>,
    pub self_update_mode: UpdateMode,
    pub apps_update_mode: UpdateMode,
    pub ui_motion: UiMotion,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum CheckStatus {
    Passed,
    Failed,
    #[default]
    NotAvailable,
    NotConfigured,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub status: CheckStatus,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VerifyReport {
    pub sha256: String,
    pub github_digest: Check,
    pub checksum_file: Check,
    pub signature: Check,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum InstallKind {
    Portable,
    Nsis,
    Dmg,
    AppTar,
    AppImage,
    Archive,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledVersion {
    pub tag: String,
    pub dir: PathBuf,
    pub launch: PathBuf,
    pub kind: InstallKind,
    pub asset_name: String,
    pub size: u64,
    pub verification: VerifyReport,
    pub installed_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledApp {
    pub product_id: String,
    pub current: String,
    pub versions: Vec<InstalledVersion>,
    #[serde(default)]
    pub on_path: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct InstalledDb {
    #[serde(default)]
    pub apps: BTreeMap<String, InstalledApp>,
}

/// CYW 0.1.3 reads a file only if all of it parses.
pub fn read<T: serde::de::DeserializeOwned>(path: &std::path::Path) -> T {
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap_or_else(|e| panic!("CYW 0.1.3 would move {} aside as corrupt: {e}", path.display()))
}

/// Every app and version in a file, as raw JSON (what the new version wrote) and as CYW 0.1.3 reads it.
/// Panics (with the reason) if CYW 0.1.3 could not read the file.
pub fn check_files(data: &std::path::Path) -> (usize, usize) {
    let inst = data.join("installed.json");
    let mut counted = (0, 0);
    if inst.is_file() {
        let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(&inst).unwrap()).unwrap();
        let db: InstalledDb = read(&inst);
        let raw_apps = raw["apps"].as_object().map(|m| m.len()).unwrap_or(0);
        let raw_versions: usize = raw["apps"].as_object().map(|m| m.values().map(|a| a["versions"].as_array().map(|v| v.len()).unwrap_or(0)).sum()).unwrap_or(0);
        let versions: usize = db.apps.values().map(|a| a.versions.len()).sum();
        assert_eq!((db.apps.len(), versions), (raw_apps, raw_versions), "CYW 0.1.3 must see every app and version in {}", inst.display());
        counted = (raw_apps, raw_versions);
    }
    let set = data.join("settings.json");
    if set.is_file() {
        let _: Settings = read(&set);
    }
    counted
}
