use super::*;
use crate::hub::Core;
use crate::paths::Paths;

#[path = "../../tests/fixtures/v013_types.rs"]
mod v013;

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

/// Every installed.json / settings.json this version writes must be readable by CYW 0.1.3 without losing an app
/// or a version, whatever it contains: every install kind, every channel (including nightly, unknown to 0.1.3),
/// CE apps, pinned / kept / accepted / shared versions, every settings value.
#[test]
fn every_file_this_version_writes_is_readable_by_cyw_013() {
    use crate::github::Channel;
    use crate::install::{InstallKind, InstalledVersion};
    let c = crate::catalog::load();
    let data = tmp("allwrites");
    let kinds = [InstallKind::Portable, InstallKind::Nsis, InstallKind::Dmg, InstallKind::AppTar, InstallKind::AppImage, InstallKind::Archive];
    let channels = [Channel::Stable, Channel::Beta, Channel::Alpha, Channel::Nightly];
    let mut db = InstalledDb { schema: crate::install::DB_SCHEMA, ..Default::default() };
    let ids: Vec<String> = c.iter().map(|p| p.id.clone()).chain(["ce:alice/Hello".to_string(), "UnknownToThisCatalog".to_string()]).collect();
    for (n, id) in ids.iter().enumerate() {
        let versions: Vec<InstalledVersion> = (0..kinds.len())
            .map(|i| InstalledVersion {
                tag: format!("v{n}.{i}.0-nightly.{i}"),
                dir: data.join("apps").join(n.to_string()).join(i.to_string()),
                launch: data.join("apps").join(n.to_string()).join(i.to_string()).join("x.exe"),
                kind: kinds[(i + n) % kinds.len()],
                channel: Some(channels[i % channels.len()]),
                keep: i % 2 == 0,
                accepted: i % 3 == 0,
                shared: vec!["ab".repeat(32)],
                data_compat: Some(format!("schema:{i}")),
                notes: Some("說明\n- 修正".into()),
                ..Default::default()
            })
            .collect();
        let source = if id.starts_with("ce:") { crate::source::Source::Ce } else { crate::source::Source::Official };
        db.apps.insert(id.clone(), InstalledApp { product_id: id.clone(), current: versions[1].tag.clone(), default_pinned: n % 2 == 0, on_path: n % 2 == 1, source, versions, ..Default::default() });
    }
    let expect_apps = db.apps.len();
    let expect_versions: usize = db.apps.values().map(|a| a.versions.len()).sum();
    save_installed(&data.join("installed.json"), &db, &c).unwrap();
    assert_eq!(v013::check_files(&data), (expect_apps, expect_versions));
    let on_disk: v013::InstalledDb = v013::read(&data.join("installed.json"));
    assert!(on_disk.apps.contains_key("pikara-science-studio") && on_disk.apps.contains_key("runx"), "0.1.3 ids for its products");
    for ch in channels {
        let mut s = Settings { default_channel: ch, mode: crate::source::Mode::Ce, ce_download_stats: true, ..Default::default() };
        for (i, id) in ids.iter().enumerate() {
            s.channels.insert(id.clone(), channels[i % channels.len()]);
            s.data_policies.insert(id.clone(), Default::default());
        }
        s.extra.insert("fromTheFuture".into(), serde_json::json!([1, 2]));
        save_settings(&data.join("settings.json"), &s, &c).unwrap();
        let old: v013::Settings = v013::read(&data.join("settings.json"));
        assert_eq!(old.default_channel, if ch == Channel::Nightly { v013::Channel::Alpha } else { serde_json::from_value(serde_json::to_value(ch).unwrap()).unwrap() });
        // and this version reads back exactly what it wrote
        let (mut back, _) = load_settings(&data.join("settings.json"));
        crate::ids::migrate_settings(&mut back, &c);
        assert_eq!(back.default_channel, ch);
        assert_eq!(back.channels, s.channels);
        assert_eq!(back.extra, s.extra);
    }
    let (mut back, _) = load_installed(&data.join("installed.json"));
    crate::ids::migrate_db(&mut back, &c);
    assert_eq!(back.apps.keys().collect::<Vec<_>>(), db.apps.keys().collect::<Vec<_>>());
    let _ = std::fs::remove_dir_all(&data);
}

/// Recursive listing (path, size, modified time) of a folder.
fn snapshot(dir: &Path) -> Vec<(PathBuf, u64, Option<std::time::SystemTime>)> {
    let mut out = vec![];
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let m = e.metadata().unwrap();
            if m.is_dir() {
                stack.push(e.path());
            }
            out.push((e.path(), if m.is_dir() { 0 } else { m.len() }, m.modified().ok()));
        }
    }
    out.sort();
    out
}

/// A snapshot that no longer changes (NTFS may update a folder's time shortly after the files in it were written).
fn settled_snapshot(dir: &Path) -> Vec<(PathBuf, u64, Option<std::time::SystemTime>)> {
    let mut last = snapshot(dir);
    loop {
        std::thread::sleep(std::time::Duration::from_millis(300));
        let now = snapshot(dir);
        if now == last {
            return now;
        }
        last = now;
    }
}

/// A test-mode run with an isolated data folder derives every location from it (apps, bin, locks, downloads,
/// cli-jobs, cache, runtimes, backups, self-update) and creates nothing in the (fake) real folder.
#[test]
fn test_mode_run_creates_nothing_in_the_real_folder() {
    let root = tmp("noreal");
    // a fake %LOCALAPPDATA%\com.pikara.cyw holding a CYW 0.1.3 install (never the real one)
    let real = crate::paths::RealDirs { data: root.join("LocalAppData").join(crate::paths::IDENTIFIER), cache: root.join("LocalAppData").join(crate::paths::IDENTIFIER).join("cache") };
    std::fs::create_dir_all(real.data.join("apps").join("runx").join("v0.1.0-alpha")).unwrap();
    write_fixture(&real.data);
    let before = settled_snapshot(&root.join("LocalAppData"));

    let iso = root.join("isolated");
    let paths = Paths::resolve_with(Some(iso.clone()), real.clone(), Some("單元測試")).unwrap();
    for p in [&paths.data, &paths.apps, &paths.cache, &paths.downloads, &paths.runtimes, &crate::cli_path::bin_dir(&paths), &paths.installed_file(), &paths.settings_file(), &paths.jobs_file()] {
        assert!(p.starts_with(&iso), "{} must be inside the isolated folder", p.display());
    }
    paths.ensure().unwrap();
    write_fixture(&iso);
    let core = Core::new_cli(paths.clone()).unwrap();
    core.load_state().unwrap();
    core.modify_settings(|s| s.keep_previous_versions = 3).unwrap();
    core.modify_installed(|_| Ok(())).unwrap();
    let _lock = crate::lock::state(&paths).unwrap();
    let _ = crate::cli_path::sync(&paths, &core.catalog, &core.installed.lock().unwrap().clone());
    drop(_lock);
    drop(core);

    assert_eq!(snapshot(&root.join("LocalAppData")), before, "nothing created or changed in the real folder");
    assert!(iso.join("backups").is_dir(), "migration backup in the isolated folder");
    assert!(iso.join(".state.lock").is_file(), "state lock in the isolated folder");
    let _ = std::fs::remove_dir_all(&root);
}
