use super::*;
use crate::testkeys::TestKey;
use sha2::Digest;

fn plat(os: &str, arch: &str) -> Platform {
    Platform { os: os.into(), arch: arch.into(), build_arch: arch.into(), rosetta: false }
}

fn studio() -> Product {
    crate::catalog::load().into_iter().find(|p| p.id == "PikaraScienceStudio").unwrap()
}

fn sha_hex(b: &[u8]) -> String {
    hex::encode(sha2::Sha256::digest(b))
}

/// A release shaped like Studio's v0.4.0: every platform package, the asset pack (optionally with its pack id),
/// SHA256SUMS.
fn gh_release(tag: &str, pack_names: &[&str], extra: &[&str]) -> GhRelease {
    let v = tag.trim_start_matches('v');
    let mut names: Vec<String> = vec![
        "PikaraScienceStudio.exe".into(),
        format!("Pikara.Science.Studio_{v}_x64-setup.exe"),
        format!("Pikara.Science.Studio_{v}_aarch64.app.tar.gz"),
        format!("Pikara.Science.Studio_{v}_x64.app.tar.gz"),
        format!("PikaraScienceStudio_{v}_linux-x86_64.tar.gz"),
        format!("PikaraScienceStudio_{v}_linux-aarch64.tar.gz"),
        "SHA256SUMS.txt".into(),
    ];
    names.extend(pack_names.iter().map(|s| s.to_string()));
    names.extend(extra.iter().map(|s| s.to_string()));
    let assets: Vec<_> = names
        .iter()
        .map(|n| serde_json::json!({"name": n, "size": 120_000_000u64, "browser_download_url": format!("https://github.com/eddiesu9420minecraft-wq/PikaraScienceStudio/releases/download/{tag}/{n}"), "digest": null}))
        .collect();
    serde_json::from_value(serde_json::json!({"tag_name": tag, "prerelease": true, "draft": false, "html_url": "", "assets": assets})).unwrap()
}

fn tmp(tag: &str) -> (PathBuf, Paths) {
    let d = crate::testhttp::tmpdir(tag);
    let p = Paths::for_test(&d);
    p.ensure().unwrap();
    (d, p)
}

// ------------------------------------------------------------------------------------------ catalog / selection

#[test]
fn studio_declares_one_shared_asset_pack_for_every_platform() {
    let p = studio();
    validate(&p).unwrap();
    assert_eq!(p.companions.len(), 1);
    let c = &p.companions[0];
    assert_eq!(c.id, "pikara-assets");
    assert_eq!(c.env.as_deref(), Some("PIKARA_ASSET_PACK"));
    assert!(c.platforms.is_empty(), "one file for every platform");
    let r = gh_release("v0.4.0-alpha", &["pikara-assets.pak"], &[]);
    for (os, arch) in [("windows", "x86_64"), ("macos", "aarch64"), ("macos", "x86_64"), ("linux", "x86_64"), ("linux", "aarch64")] {
        let plans = resolve(&p, &r, &plat(os, arch)).unwrap();
        assert_eq!(plans.len(), 1, "{os}-{arch}");
        assert_eq!(plans[0].name, "pikara-assets.pak");
        assert_eq!(plans[0].place.as_ref().unwrap().path, "pikara-assets.pak");
        // the pack is never chosen as the program
        assert_ne!(crate::platform::select_asset(&p, &r, &plat(os, arch)).unwrap().name, "pikara-assets.pak");
    }
    // pack id form: the 16-hex id is the start of the SHA-256 and becomes the version label
    let r = gh_release("v0.4.0-alpha", &["pikara-assets_0123456789abcdef.pak"], &[]);
    let plans = resolve(&p, &r, &plat("windows", "x86_64")).unwrap();
    assert_eq!(plans[0].content_id.as_deref(), Some("0123456789abcdef"));
    assert_eq!(plans[0].version.as_deref(), Some("0123456789abcdef"));
    // a signature next to it is picked up (used when the product has a key)
    let r = gh_release("v0.4.0-alpha", &["pikara-assets.pak"], &["pikara-assets.pak.sig"]);
    assert!(resolve(&p, &r, &plat("linux", "x86_64")).unwrap()[0].sig_url.as_deref().unwrap().ends_with("pikara-assets.pak.sig"));
}

#[test]
fn required_since_and_ambiguity() {
    let p = studio();
    // v0.4.0 without the pack: refused (Studio would start without its models)
    let e = resolve(&p, &gh_release("v0.4.0-alpha", &[], &[]), &plat("windows", "x86_64")).unwrap_err().to_string();
    assert!(e.contains("缺少必要的附屬檔"), "{e}");
    // v0.3.4 predates the pack: installs without it
    assert!(resolve(&p, &gh_release("v0.3.4", &[], &[]), &plat("windows", "x86_64")).unwrap().is_empty());
    // two candidates: never guess
    let e = resolve(&p, &gh_release("v0.4.0-alpha", &["pikara-assets.pak", "pikara-assets_0123456789abcdef.pak"], &[]), &plat("windows", "x86_64")).unwrap_err().to_string();
    assert!(e.contains("多個檔案"), "{e}");
    // names that only look similar are not the pack
    let e = resolve(&p, &gh_release("v0.4.0-alpha", &["pikara-assets.pak.zip", "pikara-assets_XYZ.pak", "old-pikara-assets.pak"], &[]), &plat("windows", "x86_64")).unwrap_err().to_string();
    assert!(e.contains("缺少"), "{e}");
}

#[test]
fn per_platform_and_optional_companions() {
    let mut p = studio();
    p.companions = serde_json::from_value(serde_json::json!([
        {"id": "common", "pattern": "^common\\.bin$", "env": "X_COMMON"},
        {"id": "win-runtime", "pattern": "^runtime-win-x64\\.zip$", "platforms": ["windows-x86_64"], "place": {"base": "install-dir", "path": "rt/runtime.zip"}},
        {"id": "mac-only", "pattern": "^mac\\.bin$", "platforms": ["macos"], "env": "X_MAC"},
        {"id": "extra", "pattern": "^extra\\.bin$", "env": "X_EXTRA", "required": false, "maxSize": 10}
    ]))
    .unwrap();
    validate(&p).unwrap();
    let r = gh_release("v1.0.0", &["common.bin", "runtime-win-x64.zip", "mac.bin"], &[]);
    let ids = |os: &str, arch: &str| resolve(&p, &r, &plat(os, arch)).unwrap().into_iter().map(|c| c.id).collect::<Vec<_>>();
    assert_eq!(ids("windows", "x86_64"), ["common", "win-runtime"]);
    assert_eq!(ids("windows", "aarch64"), ["common"]);
    assert_eq!(ids("macos", "aarch64"), ["common", "mac-only"]);
    assert_eq!(ids("linux", "x86_64"), ["common"]);
    // an optional companion over its size limit is refused, not silently skipped
    let r = gh_release("v1.0.0", &["common.bin", "runtime-win-x64.zip", "extra.bin"], &[]);
    assert!(resolve(&p, &r, &plat("linux", "x86_64")).unwrap_err().to_string().contains("超過"));
}

#[test]
fn malformed_declarations_are_refused() {
    let base = studio();
    let bad = [
        serde_json::json!({"id": "a", "pattern": "pikara-assets.pak", "env": "A_PACK"}),
        serde_json::json!({"id": "a", "pattern": "^a$", "place": {"path": "../x.pak"}}),
        serde_json::json!({"id": "a", "pattern": "^a$", "place": {"path": "/abs.pak"}}),
        serde_json::json!({"id": "a", "pattern": "^a$", "place": {"path": "C:/x.pak"}}),
        serde_json::json!({"id": "a", "pattern": "^a$", "place": {"path": "x\\y.pak"}}),
        serde_json::json!({"id": "a", "pattern": "^a$", "place": {"path": "Foo.app/Contents/Resources/a.pak"}}),
        serde_json::json!({"id": "a", "pattern": "^a$"}),
        serde_json::json!({"id": "a", "pattern": "^a$", "env": "PATH"}),
        serde_json::json!({"id": "a", "pattern": "^a$", "env": "LD_PRELOAD"}),
        serde_json::json!({"id": "a", "pattern": "^a$", "env": "DYLD_INSERT_LIBRARIES"}),
        serde_json::json!({"id": "a", "pattern": "^a$", "env": "PIKARA_CYW_PRODUCT"}),
        serde_json::json!({"id": "a", "pattern": "^a$", "env": "PIKARA_STUDIO_DATA"}),
        serde_json::json!({"id": "a", "pattern": "^a$", "env": "lower_case"}),
        serde_json::json!({"id": "../a", "pattern": "^a$", "env": "A_PACK"}),
        serde_json::json!({"id": "a", "pattern": "^a$", "env": "A_PACK", "platforms": ["freebsd"]}),
        serde_json::json!({"id": "a", "pattern": "^a$", "env": "A_PACK", "since": "not-a-version"}),
        serde_json::json!({"id": "a", "pattern": "^(a$", "env": "A_PACK"}),
    ];
    for b in bad {
        let mut p = base.clone();
        p.companions = vec![serde_json::from_value(b.clone()).unwrap()];
        assert!(validate(&p).is_err(), "must be refused: {b}");
    }
    let mut p = base.clone();
    p.companions = serde_json::from_value(serde_json::json!([{"id": "a", "pattern": "^a$", "env": "A_X"}, {"id": "A", "pattern": "^b$", "env": "B_X"}])).unwrap();
    assert!(validate(&p).is_err(), "duplicate id (case-insensitive)");
    p.companions = serde_json::from_value(serde_json::json!([{"id": "a", "pattern": "^a$", "env": "A_X"}, {"id": "b", "pattern": "^b$", "env": "A_X"}])).unwrap();
    assert!(validate(&p).is_err(), "duplicate variable");
}

#[test]
fn every_bundled_declaration_is_valid() {
    for p in crate::catalog::load() {
        validate(&p).unwrap_or_else(|e| panic!("{}: {e}", p.id));
    }
}

// ------------------------------------------------------------------------------------------ verification

fn plan_for(name: &str, data: &[u8]) -> CompanionPlan {
    let p = studio();
    let r = gh_release("v0.4.0-alpha", &[name], &[&format!("{name}.sig")]);
    let mut plan = resolve(&p, &r, &plat("windows", "x86_64")).unwrap().remove(0);
    plan.size = data.len() as u64;
    plan
}

#[test]
fn sha256_proofs_must_exist_agree_and_match() {
    let (d, _) = tmp("cmp-verify");
    let data = b"PKPAK1\nfake pack".to_vec();
    let sha = sha_hex(&data);
    let f = d.join("pikara-assets.pak");
    std::fs::write(&f, &data).unwrap();
    let mut plan = plan_for("pikara-assets.pak", &data);
    let sums = format!("{sha}  pikara-assets.pak\n");
    let none = || Proofs { sums: None, require_sums: false, key: None, sig: None };

    // no digest, no SHA256SUMS: refused (a companion always needs a SHA-256 proof)
    let r = evaluate(&plan, &f, &sha, &none());
    assert!(r.any_failed() && first_failure(&r).contains("SHA-256 依據"), "{r:?}");
    // SHA256SUMS alone
    let r = evaluate(&plan, &f, &sha, &Proofs { sums: Some(Ok(&sums)), ..none() });
    assert!(!r.any_failed(), "{r:?}");
    assert_eq!(r.signature.status, CheckStatus::NotConfigured);
    // digest alone
    plan.digest = Some(format!("sha256:{sha}"));
    assert!(!evaluate(&plan, &f, &sha, &none()).any_failed());
    assert_eq!(expected_sha(&plan, Some(&sums)).unwrap().as_deref(), Some(sha.as_str()));
    // tampered file: digest and SHA256SUMS both fail
    let other = sha_hex(b"tampered");
    let r = evaluate(&plan, &f, &other, &Proofs { sums: Some(Ok(&sums)), ..none() });
    assert_eq!((r.github_digest.status, r.checksum_file.status), (CheckStatus::Failed, CheckStatus::Failed));
    // digest and SHA256SUMS disagree: refused before downloading anything
    let bad_sums = format!("{other}  pikara-assets.pak\n");
    assert!(expected_sha(&plan, Some(&bad_sums)).is_err());
    // the product requires SHA256SUMS: a release without one fails even with a digest
    let r = evaluate(&plan, &f, &sha, &Proofs { require_sums: true, ..none() });
    assert_eq!(r.checksum_file.status, CheckStatus::Failed);
    // SHA256SUMS published but unreachable: failure, not "not available"
    let r = evaluate(&plan, &f, &sha, &Proofs { sums: Some(Err("HTTP 500".into())), ..none() });
    assert!(r.any_failed());
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn pack_id_in_the_name_must_prefix_the_sha256() {
    let (d, _) = tmp("cmp-packid");
    let data = b"PKPAK1\npack with id".to_vec();
    let sha = sha_hex(&data);
    let f = d.join("x.pak");
    std::fs::write(&f, &data).unwrap();
    let sums = |n: &str| format!("{sha}  {n}\n");
    let good = format!("pikara-assets_{}.pak", &sha[..16]);
    let plan = plan_for(&good, &data);
    let s = sums(&good);
    assert!(!evaluate(&plan, &f, &sha, &Proofs { sums: Some(Ok(&s)), require_sums: false, key: None, sig: None }).any_failed());
    let wrong = "pikara-assets_0000000000000000.pak";
    let plan = plan_for(wrong, &data);
    let s = sums(wrong);
    let r = evaluate(&plan, &f, &sha, &Proofs { sums: Some(Ok(&s)), require_sums: false, key: None, sig: None });
    assert!(first_failure(&r).contains("內容 ID"), "{r:?}");
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn signature_is_mandatory_when_the_product_has_a_key() {
    let (d, _) = tmp("cmp-sig");
    let data = b"PKPAK1\nsigned pack".to_vec();
    let sha = sha_hex(&data);
    let f = d.join("pikara-assets.pak");
    std::fs::write(&f, &data).unwrap();
    let key = TestKey::new(0x71);
    let pubkey = key.public();
    let sums = format!("{sha}  pikara-assets.pak\n");
    let plan = plan_for("pikara-assets.pak", &data);
    let with = |sig: Option<Result<String, String>>| Proofs { sums: Some(Ok(&sums)), require_sums: true, key: Some(&pubkey), sig };
    // valid signature by the catalog key
    let r = evaluate(&plan, &f, &sha, &with(Some(Ok(key.sign(&data)))));
    assert_eq!(r.signature.status, CheckStatus::Passed, "{r:?}");
    assert!(!r.any_failed());
    // signed by another key, signature of other bytes, legacy (non-prehashed) signature, unreachable .sig
    for sig in [TestKey::new(0x72).sign(&data), key.sign(b"other"), key.sign_legacy(&data)] {
        assert_eq!(evaluate(&plan, &f, &sha, &with(Some(Ok(sig)))).signature.status, CheckStatus::Failed);
    }
    assert_eq!(evaluate(&plan, &f, &sha, &with(Some(Err("HTTP 404".into())))).signature.status, CheckStatus::Failed);
    // the release has no .sig at all
    let mut nosig = plan.clone();
    nosig.sig_url = None;
    let r = evaluate(&nosig, &f, &sha, &with(None));
    assert_eq!(r.signature.status, CheckStatus::Failed);
    assert!(r.signature.detail.contains(".sig"));
    // tampered bytes with the original (valid) signature
    std::fs::write(&f, b"PKPAK1\nsigned pacK").unwrap();
    let tampered_sha = sha_hex(b"PKPAK1\nsigned pacK");
    assert!(evaluate(&plan, &f, &tampered_sha, &with(Some(Ok(key.sign(&data))))).any_failed());
    let _ = std::fs::remove_dir_all(&d);
}

// ------------------------------------------------------------------------------------------ store / placement / launch

fn ready_blob(paths: &Paths, data: &[u8], name: &str) -> (CompanionPlan, String) {
    let sha = sha_hex(data);
    let plan = plan_for(name, data);
    let dl = paths.downloads.join(format!("{name}.part"));
    std::fs::write(&dl, data).unwrap();
    adopt(paths, &plan, &sha, &dl).unwrap();
    assert!(!dl.exists(), "moved into the store");
    (plan, sha)
}

#[test]
fn store_is_content_addressed_and_shared_by_versions() {
    let (d, paths) = tmp("cmp-store");
    let data = vec![42u8; 4096];
    let (plan, sha) = ready_blob(&paths, &data, "pikara-assets.pak");
    assert_eq!(lookup(&paths, &sha, 4096).unwrap(), blob_path(&paths, &sha));
    assert!(lookup(&paths, &sha, 4095).is_none(), "size must match");
    assert!(lookup(&paths, "../../etc/passwd", 4096).is_none());

    // two versions of the product (and the same file re-uploaded with another release) use one blob
    let v1 = paths.apps.join("PikaraScienceStudio").join("v0.4.0-alpha");
    let v2 = paths.apps.join("PikaraScienceStudio").join("v0.4.1-alpha");
    for v in [&v1, &v2] {
        std::fs::create_dir_all(v).unwrap();
        std::fs::write(v.join("PikaraScienceStudio.exe"), b"exe").unwrap();
        let c = place(&paths, &plan, &sha, v, &v.join("PikaraScienceStudio.exe"), false, VerifyReport::default()).unwrap();
        assert_eq!(c.path.as_deref(), Some(v.join("pikara-assets.pak").as_path()));
        assert_eq!(std::fs::read(v.join("pikara-assets.pak")).unwrap(), data);
    }
    // adopting the same content again does not duplicate it
    let again = paths.downloads.join("again.part");
    std::fs::write(&again, &data).unwrap();
    adopt(&paths, &plan, &sha, &again).unwrap();
    assert_eq!(std::fs::read_dir(paths.data.join("companions").join("blobs")).unwrap().count(), 1);
    // a stored copy of the same size but other content (corrupted) is replaced, never trusted
    let other = tmp("cmp-store-corrupt").1;
    let (p2, s2) = ready_blob(&other, &data, "pikara-assets.pak");
    std::fs::write(blob_path(&other, &s2), vec![0u8; 4096]).unwrap();
    let fresh = other.downloads.join("fresh.part");
    std::fs::write(&fresh, &data).unwrap();
    adopt(&other, &p2, &s2, &fresh).unwrap();
    assert_eq!(std::fs::read(blob_path(&other, &s2)).unwrap(), data);
    let _ = std::fs::remove_dir_all(&other.data);

    add_refs(&paths, "PikaraScienceStudio@v0.4.0-alpha", &[sha.clone()]).unwrap();
    add_refs(&paths, "PikaraScienceStudio@v0.4.1-alpha", &[sha.clone()]).unwrap();
    assert_eq!(refs(&paths).blobs[&sha].refs.len(), 2);
    // removing one version keeps the blob for the other; the last one frees it
    std::fs::remove_dir_all(&v1).unwrap();
    crate::shared::release(&paths, "PikaraScienceStudio@v0.4.0-alpha").unwrap();
    assert!(blob_path(&paths, &sha).exists());
    assert_eq!(std::fs::read(v2.join("pikara-assets.pak")).unwrap(), data);
    std::fs::remove_dir_all(&v2).unwrap();
    crate::shared::release(&paths, "PikaraScienceStudio@v0.4.1-alpha").unwrap();
    assert!(!blob_path(&paths, &sha).exists());
    assert!(refs(&paths).blobs.is_empty());
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn fresh_orphans_survive_a_release_old_ones_do_not() {
    let (d, paths) = tmp("cmp-orphan");
    let (_, fresh) = ready_blob(&paths, b"fresh", "pikara-assets.pak");
    let (_, old) = ready_blob(&paths, b"old one", "pikara-assets.pak");
    let mut r = refs(&paths);
    r.blobs.get_mut(&old).unwrap().added_at = 1;
    save_json(&refs_file(&paths), &r).unwrap();
    release(&paths, "Other@v1").unwrap();
    assert!(blob_path(&paths, &fresh).exists(), "may belong to an install in progress");
    assert!(!blob_path(&paths, &old).exists());
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn placement_bases_and_no_overwrite() {
    let (d, paths) = tmp("cmp-place");
    let (mut plan, sha) = ready_blob(&paths, b"pack", "pikara-assets.pak");
    // Linux archive: launch dir is the program's folder inside the version
    let v = paths.apps.join("P").join("v1");
    std::fs::create_dir_all(v.join("PikaraScienceStudio")).unwrap();
    let exe = v.join("PikaraScienceStudio").join("PikaraScienceStudio");
    std::fs::write(&exe, b"x").unwrap();
    let c = place(&paths, &plan, &sha, &v, &exe, false, VerifyReport::default()).unwrap();
    assert_eq!(c.path.unwrap(), v.join("PikaraScienceStudio").join("pikara-assets.pak"));
    // macOS: never inside the .app bundle — next to it
    let v2 = paths.apps.join("P").join("v2");
    let app = v2.join("Pikara Science Studio.app");
    std::fs::create_dir_all(app.join("Contents").join("MacOS")).unwrap();
    let c = place(&paths, &plan, &sha, &v2, &app, false, VerifyReport::default()).unwrap();
    assert_eq!(c.path.unwrap(), v2.join("pikara-assets.pak"));
    // install-dir base with a sub folder
    plan.place = Some(Placement { base: PlaceBase::InstallDir, path: "resources/pikara-assets.pak".into() });
    let c = place(&paths, &plan, &sha, &v, &exe, false, VerifyReport::default()).unwrap();
    assert_eq!(c.path.unwrap(), v.join("resources").join("pikara-assets.pak"));
    // a file the package itself brought is never replaced
    let e = place(&paths, &plan, &sha, &v, &exe, false, VerifyReport::default()).unwrap_err().to_string();
    assert!(e.contains("拒絕以附屬檔覆蓋"), "{e}");
    // a launch target outside the version folder is refused
    plan.place = Some(Placement { base: PlaceBase::LaunchDir, path: "x.pak".into() });
    assert!(place(&paths, &plan, &sha, &v, &d.join("elsewhere").join("app.exe"), false, VerifyReport::default()).is_err());
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn launch_env_points_at_the_pack_and_repairs_a_deleted_link() {
    let (d, paths) = tmp("cmp-launch");
    let data = b"PKPAK1\nlaunch".to_vec();
    let (plan, sha) = ready_blob(&paths, &data, "pikara-assets.pak");
    let v = paths.apps.join("PikaraScienceStudio").join("v0.4.0-alpha");
    std::fs::create_dir_all(&v).unwrap();
    let exe = v.join("PikaraScienceStudio.exe");
    std::fs::write(&exe, b"x").unwrap();
    let c = place(&paths, &plan, &sha, &v, &exe, false, VerifyReport::default()).unwrap();
    let mut ver = InstalledVersion { tag: "v0.4.0-alpha".into(), dir: v.clone(), launch: exe.clone(), companions: vec![c], ..Default::default() };
    let env = launch_env(&paths, "PikaraScienceStudio", &ver).unwrap();
    assert_eq!(env, vec![("PIKARA_ASSET_PACK".to_string(), v.join("pikara-assets.pak").into_os_string())]);
    // the placed file was deleted: restored from the store
    std::fs::remove_file(v.join("pikara-assets.pak")).unwrap();
    launch_env(&paths, "PikaraScienceStudio", &ver).unwrap();
    assert_eq!(std::fs::read(v.join("pikara-assets.pak")).unwrap(), data);
    // gone from both places: refused with a clear message
    std::fs::remove_file(v.join("pikara-assets.pak")).unwrap();
    std::fs::remove_file(blob_path(&paths, &sha)).unwrap();
    let e = launch_env(&paths, "PikaraScienceStudio", &ver).unwrap_err().to_string();
    assert!(e.contains("遺失") && e.contains("cyw install"), "{e}");
    // a failed verification record refuses the start
    ver.companions[0].verification.checksum_file = Check::new(CheckStatus::Failed, "x");
    assert!(launch_env(&paths, "PikaraScienceStudio", &ver).unwrap_err().to_string().contains("驗證"));
    // no companions: nothing to add
    ver.companions.clear();
    assert!(launch_env(&paths, "PikaraScienceStudio", &ver).unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&d);
}

// ------------------------------------------------------------------------------------------ disk space

#[test]
fn space_is_added_up_per_volume() {
    let gb = 1u64 << 30;
    let needs = vec![(PathBuf::from("C:/cyw/downloads"), 2 * gb), (PathBuf::from("C:/cyw/apps"), gb), (PathBuf::from("D:/store"), gb)];
    let key = |p: &Path| p.to_string_lossy()[..1].to_string();
    // C: needs 3 GiB + reserve
    let e = check_space_with(&needs, |p| Ok(if p.starts_with("C:") { 3 * gb } else { 100 * gb }), key).unwrap_err().to_string();
    assert!(e.contains("磁碟空間不足") && e.contains("3.0 GB") && e.contains("已安裝的版本沒有變動"), "{e}");
    check_space_with(&needs, |p| Ok(if p.starts_with("C:") { 4 * gb } else { gb + SPACE_RESERVE }), key).unwrap();
    assert!(check_space_with(&needs, |p| Ok(if p.starts_with("C:") { 4 * gb } else { gb }), key).is_err(), "D: lacks the reserve");
    // unmeasurable volume: not blocked here
    check_space_with(&needs, |_| Err(std::io::Error::other("x")), key).unwrap();
    // the real measurement works on this machine and an absurd need is refused
    let (d, paths) = tmp("cmp-space");
    assert!(free_space(&paths.downloads).unwrap() > 0);
    assert!(free_space(&paths.downloads.join("not").join("yet")).is_ok(), "nearest existing folder");
    assert_eq!(volume_key(&paths.downloads), volume_key(&paths.apps));
    assert!(check_space(&[(paths.downloads.clone(), u64::MAX / 4)]).is_err());
    let _ = std::fs::remove_dir_all(&d);
}
