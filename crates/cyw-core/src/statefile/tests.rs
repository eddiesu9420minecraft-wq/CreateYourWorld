use super::*;
use crate::hub::Core;
use crate::paths::Paths;

/// The serde types CYW v0.1.3-alpha uses to read its files, copied from the v0.1.3-alpha tag
/// (`src-tauri/src/install.rs`, `settings.rs`, `verify.rs`, `github.rs`), together with its reader: the whole file
/// must parse or CYW 0.1.3 moves it aside as corrupt (`util::load_json`), and an app is found by its exact
/// catalog id (`pikara-science-studio`, `runx`).
mod v013 {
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
}

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("cyw-statefile-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// installed.json and settings.json exactly as CYW 0.1.3 writes them (pretty JSON of the v013 types): Pikara
/// Science Studio (two versions) and runX (command-line tool on PATH).
fn fixture_013(data: &Path) -> (Vec<u8>, Vec<u8>) {
    let apps = data.join("apps");
    let ver = |pid: &str, tag: &str, exe: &str, kind: v013::InstallKind| v013::InstalledVersion {
        tag: tag.into(),
        dir: apps.join(pid).join(tag),
        launch: apps.join(pid).join(tag).join(exe),
        kind,
        asset_name: exe.into(),
        size: 123,
        verification: v013::VerifyReport {
            sha256: "ab".repeat(32),
            github_digest: v013::Check { status: v013::CheckStatus::Passed, detail: "與 GitHub 記錄的 SHA-256 相符".into() },
            checksum_file: v013::Check { status: v013::CheckStatus::Passed, detail: "與 SHA256SUMS 相符".into() },
            signature: v013::Check { status: v013::CheckStatus::NotConfigured, detail: String::new() },
        },
        installed_at: 1_795_000_000,
    };
    let mut db = v013::InstalledDb::default();
    db.apps.insert(
        "pikara-science-studio".into(),
        v013::InstalledApp {
            product_id: "pikara-science-studio".into(),
            current: "v0.3.1".into(),
            versions: vec![ver("pikara-science-studio", "v0.3.1", "PikaraScienceStudio.exe", v013::InstallKind::Portable), ver("pikara-science-studio", "v0.3.0", "PikaraScienceStudio.exe", v013::InstallKind::Portable)],
            on_path: false,
        },
    );
    db.apps.insert(
        "runx".into(),
        v013::InstalledApp {
            product_id: "runx".into(),
            current: "v0.1.0-alpha".into(),
            versions: vec![ver("runx", "v0.1.0-alpha", "runxc.exe", v013::InstallKind::Archive)],
            on_path: true,
        },
    );
    let mut st = v013::Settings { max_concurrent_downloads: 3, keep_previous_versions: 2, ..Default::default() };
    st.channels.insert("pikara-science-studio".into(), v013::Channel::Beta);
    st.channels.insert("runx".into(), v013::Channel::Alpha);
    (serde_json::to_vec_pretty(&db).unwrap(), serde_json::to_vec_pretty(&st).unwrap())
}

fn write_fixture(data: &Path) -> (Vec<u8>, Vec<u8>) {
    let (i, s) = fixture_013(data);
    std::fs::write(data.join("installed.json"), &i).unwrap();
    std::fs::write(data.join("settings.json"), &s).unwrap();
    (i, s)
}

fn assert_013_reads_everything(data: &Path) {
    let db: v013::InstalledDb = v013::read(&data.join("installed.json"));
    let pss = db.apps.get("pikara-science-studio").expect("CYW 0.1.3 finds Pikara Science Studio under its own id");
    assert_eq!(pss.product_id, "pikara-science-studio");
    assert_eq!(pss.current, "v0.3.1");
    assert_eq!(pss.versions.iter().map(|v| v.tag.as_str()).collect::<Vec<_>>(), ["v0.3.1", "v0.3.0"]);
    assert_eq!(pss.versions[0].dir, data.join("apps").join("pikara-science-studio").join("v0.3.1"), "no folder moved");
    let runx = db.apps.get("runx").expect("CYW 0.1.3 finds runx under its own id");
    assert_eq!((runx.product_id.as_str(), runx.current.as_str(), runx.on_path), ("runx", "v0.1.0-alpha", true));
    assert_eq!(runx.versions[0].kind, v013::InstallKind::Archive);
    let st: v013::Settings = v013::read(&data.join("settings.json"));
    assert_eq!((st.max_concurrent_downloads, st.keep_previous_versions), (3, 2));
    assert_eq!(st.channels.get("pikara-science-studio"), Some(&v013::Channel::Beta));
    assert_eq!(st.channels.get("runx"), Some(&v013::Channel::Alpha));
}

/// (iii) + (iv): a CYW 0.1.3 data folder processed by this version (startup migration, then normal writes:
/// an install record change and a nightly channel choice) stays readable by CYW 0.1.3 and keeps every entry;
/// the migration made a byte-exact backup first.
#[test]
fn files_from_cyw_013_stay_readable_by_cyw_013_and_keep_every_entry() {
    let data = tmp("compat");
    let (inst_before, set_before) = write_fixture(&data);

    let core = Core::new(Paths::for_test(&data)).unwrap();
    core.load_state().unwrap();
    // this version sees both products under their current ids, migrated in memory
    let db = core.installed.lock().unwrap().clone();
    assert_eq!(db.apps.keys().cloned().collect::<Vec<_>>(), ["PikaraScienceStudio", "runX"]);
    assert_eq!(db.apps["runX"].versions[0].channel, Some(crate::github::Channel::Alpha));
    assert_eq!(core.settings.read().unwrap().channels.get("runX"), Some(&crate::github::Channel::Alpha));
    assert_013_reads_everything(&data);

    // automatic backup of the exact original bytes, before anything was rewritten
    let backups: Vec<PathBuf> = std::fs::read_dir(data.join(BACKUP_DIR)).unwrap().map(|e| e.unwrap().path()).collect();
    assert_eq!(backups.len(), 2, "{backups:?}");
    let backup_of = |name: &str| std::fs::read(backups.iter().find(|p| p.file_name().unwrap().to_string_lossy().starts_with(name)).unwrap()).unwrap();
    assert_eq!(backup_of("installed.json."), inst_before);
    assert_eq!(backup_of("settings.json."), set_before);

    // normal writes by this version keep the CYW 0.1.3 form, including a choice CYW 0.1.3 cannot express
    core.modify_settings(|s| {
        s.channels.insert("runX".into(), crate::github::Channel::Nightly);
        s.channels.insert("RunLlama".into(), crate::github::Channel::Alpha);
    })
    .unwrap();
    core.modify_installed(|db| {
        db.apps.get_mut("PikaraScienceStudio").unwrap().versions[0].accepted = true;
        Ok(())
    })
    .unwrap();
    let db: v013::InstalledDb = v013::read(&data.join("installed.json"));
    assert_eq!(db.apps.len(), 2);
    assert!(db.apps.contains_key("pikara-science-studio") && db.apps.contains_key("runx"));
    let st: v013::Settings = v013::read(&data.join("settings.json"));
    assert_eq!(st.channels.get("runx"), None, "nightly is not written where CYW 0.1.3 would reject the file");
    assert_eq!(st.channels.get("RunLlama"), Some(&v013::Channel::Alpha));
    // and this version reads its own choices back
    let core2 = Core::new(Paths::for_test(&data)).unwrap();
    core2.load_state().unwrap();
    assert_eq!(core2.settings.read().unwrap().channels.get("runX"), Some(&crate::github::Channel::Nightly));
    assert!(core2.installed.lock().unwrap().apps["PikaraScienceStudio"].versions[0].accepted);
    assert_eq!(std::fs::read_dir(data.join(BACKUP_DIR)).unwrap().count(), 2, "an already migrated folder is not migrated (or backed up) again");
    let _ = std::fs::remove_dir_all(&data);
}

/// (iv): entries this version does not understand, and unknown fields, are never dropped or rewritten.
#[test]
fn entries_this_version_cannot_parse_are_kept_verbatim() {
    let data = tmp("opaque");
    let (inst, _) = fixture_013(&data);
    let mut v: Value = serde_json::from_slice(&inst).unwrap();
    let alien = serde_json::json!({"productId": "FutureApp", "current": "v9", "versions": [{"tag": "v9", "kind": "flatpak-from-the-future"}]});
    v["apps"]["FutureApp"] = alien.clone();
    v["writtenBy"] = Value::String("CYW 9".into());
    std::fs::write(data.join("installed.json"), serde_json::to_vec_pretty(&v).unwrap()).unwrap();
    std::fs::write(data.join("settings.json"), br#"{"channels":{"runx":"alpha"},"futureSetting":{"a":1}}"#).unwrap();

    let core = Core::new(Paths::for_test(&data)).unwrap();
    core.load_state().unwrap();
    core.modify_installed(|db| {
        db.apps.remove("runX"); // a real removal by the user is still possible
        Ok(())
    })
    .unwrap();
    core.modify_settings(|s| s.keep_previous_versions = 3).unwrap();

    let saved: Value = serde_json::from_slice(&std::fs::read(data.join("installed.json")).unwrap()).unwrap();
    assert_eq!(saved["apps"]["FutureApp"], alien, "unparseable entry kept byte-for-byte in content");
    assert_eq!(saved["writtenBy"], "CYW 9");
    assert!(saved["apps"]["pikara-science-studio"].is_object());
    let st: Value = serde_json::from_slice(&std::fs::read(data.join("settings.json")).unwrap()).unwrap();
    assert_eq!(st["futureSetting"], serde_json::json!({"a": 1}));
    assert_eq!(st["channels"]["runx"], "alpha");
    assert!(!data.read_dir().unwrap().any(|e| e.unwrap().file_name().to_string_lossy().contains("corrupt")), "nothing moved aside");
    let _ = std::fs::remove_dir_all(&data);
}

/// Migration never re-keys onto (and overwrites) an entry it kept verbatim.
#[test]
fn projection_never_overwrites_a_kept_entry() {
    let c = crate::catalog::load();
    let mut db = InstalledDb::default();
    db.opaque.insert("runx".into(), serde_json::json!({"weird": true}));
    db.apps.insert("runX".into(), InstalledApp { product_id: "runX".into(), current: "v1".into(), ..Default::default() });
    let v = installed_to_disk(&db, &c);
    assert_eq!(v["apps"]["runx"], serde_json::json!({"weird": true}));
    assert_eq!(v["apps"]["runX"]["productId"], "runX");
}

/// (ii): a failure at any step of the migration leaves both files byte-identical (and no temp files behind).
#[test]
fn failure_mid_migration_rolls_back_byte_identical() {
    let steps = [Step::Backup(0), Step::Backup(1), Step::Temp(0), Step::Temp(1), Step::Rename(0), Step::Rename(1)];
    for fail_at in steps {
        let data = tmp("rollback");
        let (inst, set) = write_fixture(&data);
        let changes = vec![
            Change { path: data.join("settings.json"), before: Some(set.clone()), after: b"{\"new\":\"settings\"}".to_vec() },
            Change { path: data.join("installed.json"), before: Some(inst.clone()), after: b"{\"new\":\"installed\"}".to_vec() },
        ];
        let err = commit_with(&changes, &data.join(BACKUP_DIR), &|s| if s == fail_at { Err(std::io::Error::other(format!("injected at {s:?}"))) } else { Ok(()) }).unwrap_err();
        assert!(err.to_string().contains("原始檔案未變更"), "{fail_at:?}: {err}");
        assert_eq!(std::fs::read(data.join("settings.json")).unwrap(), set, "{fail_at:?}: settings.json byte-identical");
        assert_eq!(std::fs::read(data.join("installed.json")).unwrap(), inst, "{fail_at:?}: installed.json byte-identical");
        let leftovers: Vec<String> = std::fs::read_dir(&data).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.contains(".migrate-") || n.contains(".tmp-")).collect();
        assert!(leftovers.is_empty(), "{fail_at:?}: {leftovers:?}");
        let _ = std::fs::remove_dir_all(&data);
    }
    // and without a fault both files are replaced, with backups of the originals
    let data = tmp("rollback-ok");
    let (inst, set) = write_fixture(&data);
    let changes = vec![
        Change { path: data.join("settings.json"), before: Some(set.clone()), after: b"{}".to_vec() },
        Change { path: data.join("installed.json"), before: Some(inst.clone()), after: b"{\"apps\":{}}".to_vec() },
    ];
    let backups = commit(&changes, &data.join(BACKUP_DIR)).unwrap();
    assert_eq!(std::fs::read(&backups[0]).unwrap(), set);
    assert_eq!(std::fs::read(&backups[1]).unwrap(), inst);
    assert_eq!(std::fs::read(data.join("installed.json")).unwrap(), b"{\"apps\":{}}");
    let _ = std::fs::remove_dir_all(&data);
}

/// A file changed by another process after it was read is not overwritten by a migration.
#[test]
fn migration_refuses_a_file_changed_meanwhile() {
    let data = tmp("race");
    let (inst, _) = write_fixture(&data);
    std::fs::write(data.join("installed.json"), b"{\"apps\":{}}").unwrap();
    let changes = vec![Change { path: data.join("installed.json"), before: Some(inst), after: b"{}".to_vec() }];
    assert!(commit(&changes, &data.join(BACKUP_DIR)).is_err());
    assert_eq!(std::fs::read(data.join("installed.json")).unwrap(), b"{\"apps\":{}}");
    let _ = std::fs::remove_dir_all(&data);
}

/// Startup on a folder whose migration cannot be written fails without changing anything.
#[test]
fn load_state_fails_closed_when_the_migration_cannot_be_backed_up() {
    let data = tmp("failclosed");
    let (inst, set) = write_fixture(&data);
    std::fs::write(data.join(BACKUP_DIR), b"a file where the backup folder should be").unwrap();
    let core = Core::new(Paths::for_test(&data)).unwrap();
    let err = core.load_state().unwrap_err().to_string();
    assert!(err.contains("原始檔案未變更"), "{err}");
    assert_eq!(std::fs::read(data.join("installed.json")).unwrap(), inst);
    assert_eq!(std::fs::read(data.join("settings.json")).unwrap(), set);
    let _ = std::fs::remove_dir_all(&data);
}
