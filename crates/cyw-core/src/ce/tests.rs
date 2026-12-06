//! Official / CE trust isolation (real minisign signatures with throwaway keys).

use super::*;
use crate::downloads::{trusted_product, JobInfo, JobState};
use crate::hub::Core;
use crate::paths::Paths;
use crate::platform::SelectedAsset;
use crate::source::{Mode, Source};
use crate::testkeys::{install_test_ce_root, TestKey, CE_ROOT_SEED};
use serde_json::json;

const ALICE_SEED: u8 = 0xA1;
const MALLORY_SEED: u8 = 0x66;

fn index_json(seq: u64, extra: Vec<serde_json::Value>, alice_key: &str) -> String {
    let mut software = vec![json!({
        "id": "ce:alice/Hello", "name": "Hello", "kind": "app", "namespace": "alice", "repo": "alice/hello",
        "license": "MIT", "tagline": "hi", "description": "d", "maintainers": ["01HXALICE"],
        "feedback": {"mode": "cyw"},
        "versions": [{"version": "1.0.0", "tag": "v1.0.0", "published_at": 1,
            "assets": [{"platform": "windows-x86_64", "name": "Hello.exe", "sha256": "a".repeat(64), "kind": "portable", "signature": "Hello.exe.minisig", "size": 3}]}]
    })];
    software.extend(extra);
    json!({
        "version": 1, "sequence": seq, "generated_at": 1,
        "authors": {
            "alice": {"user_id": "01HXALICE", "nickname": "Alice", "key_id": "A1", "public_key": alice_key, "verified": true},
            "bob": {"user_id": "01HXBOB", "nickname": "Bob", "key_id": "B0", "public_key": TestKey::new(0xB0).public(), "verified": false},
            "pikara-fan": {"user_id": "01HXP", "nickname": "P", "key_id": "PK", "public_key": pikara_secure::keys::PIKARA_RELEASE_PUBKEY, "verified": true}
        },
        "software": software
    })
    .to_string()
}

fn signed(seq: u64, extra: Vec<serde_json::Value>) -> Signed {
    let index = index_json(seq, extra, &TestKey::new(ALICE_SEED).public());
    let ch = crate::testkeys::chain();
    let signature = ch.signer.sign(index.as_bytes());
    Signed { index, signature, cert: ch.cert, revocations: ch.revocations }
}

fn v(s: &Signed, root: &str, min_seq: u64) -> anyhow::Result<(CeIndex, Vec<String>)> {
    verify(s, root, &official(), min_seq, 0, crate::testkeys::now()).map(|(i, d, _)| (i, d))
}

fn root() -> String {
    TestKey::new(CE_ROOT_SEED).public()
}

fn official() -> Vec<String> {
    vec!["PikaraScienceStudio".into(), "runX".into(), "Pikara Science Studio".into()]
}

fn core() -> (std::sync::Arc<Core>, std::path::PathBuf) {
    install_test_ce_root();
    let dir = std::env::temp_dir().join(format!("cyw-ce-{}-{:?}", std::process::id(), std::time::SystemTime::now()).replace([':', ' '], "_"));
    let c = Core::new(Paths::for_test(&dir)).unwrap();
    (std::sync::Arc::new(c), dir)
}

#[test]
fn index_signature_and_entry_rules() {
    let s = signed(5, vec![
        json!({"id": "ce:alice/runX", "name": "runX", "namespace": "alice", "repo": "alice/runx", "license": "MIT", "versions": []}),
        json!({"id": "ce:bob/Tool", "name": "Tool", "namespace": "bob", "repo": "bob/tool", "license": "MIT", "versions": []}),
        json!({"id": "ce:pikara-fan/X", "name": "X", "namespace": "pikara-fan", "repo": "p/x", "license": "MIT", "versions": []}),
        json!({"id": "ce:alice/Bad", "name": "Bad", "namespace": "eve", "repo": "a/b", "license": "MIT", "versions": []}),
        json!({"id": "ce:alice/Esc", "name": "Esc", "namespace": "alice", "repo": "alice/esc", "license": "MIT",
               "versions": [{"version": "1", "tag": "v1", "assets": [{"platform": "windows-x86_64", "name": "../evil.exe", "sha256": "b".repeat(64), "kind": "portable", "signature": "x.minisig"}]}]}),
        json!({"id": "PikaraScienceStudio", "name": "Studio", "namespace": "alice", "repo": "alice/s", "license": "MIT", "versions": []}),
    ]);
    let (idx, dropped) = v(&s, &root(), 0).unwrap();
    let ids: Vec<_> = idx.software.iter().map(|s| s.id.as_str()).collect();
    assert_eq!(ids, vec!["ce:alice/Hello", "ce:bob/Tool"], "dropped: {dropped:?}");
    assert!(!idx.authors["bob"].verified, "an author without the developer badge stays listed (key was reviewed) and is shown as unverified");
    assert!(!idx.authors.contains_key("pikara-fan"), "reserved namespace / Pikara key dropped");
    assert_eq!(dropped.len(), 1 + 5, "{dropped:?}"); // 1 author + 5 software

    // a tampered index fails
    let mut t = s.clone();
    t.index = t.index.replace("Hello.exe", "Hellp.exe");
    assert!(v(&t, &root(), 0).is_err());
    // signed by anyone but the certified signing key fails (an author, any other key, or the root itself:
    // the offline root never signs indexes directly)
    let mut m = s.clone();
    for seed in [MALLORY_SEED, ALICE_SEED, CE_ROOT_SEED] {
        m.signature = TestKey::new(seed).sign(m.index.as_bytes());
        assert!(v(&m, &root(), 0).is_err(), "seed {seed:#x}");
    }
    // the Pikara key can never act as the CE root
    assert!(v(&s, pikara_secure::keys::PIKARA_RELEASE_PUBKEY, 0).is_err());
    // rollback
    assert!(v(&s, &root(), 6).is_err());
    assert!(v(&s, &root(), 5).is_ok());
}

#[test]
fn ce_products_are_namespaced_and_signed_by_their_author() {
    let (idx, _) = v(&signed(1, vec![]), &root(), 0).unwrap();
    let p = idx.product(&idx.software[0]).unwrap();
    assert_eq!(p.source, Source::Ce);
    assert_eq!(p.id, "ce:alice/Hello");
    assert!(pikara_secure::keys::same_key(p.minisign_public_key.as_deref().unwrap(), &TestKey::new(ALICE_SEED).public()));
    let r = &idx.releases(&idx.software[0])[0];
    assert_eq!(r.assets[0].browser_download_url, "https://github.com/alice/hello/releases/download/v1.0.0/Hello.exe");
    assert_eq!(r.assets[0].digest.as_deref(), Some(&*format!("sha256:{}", "a".repeat(64))));
    pikara_secure::net::check_url(&r.assets[0].browser_download_url, pikara_secure::net::GITHUB_HOSTS).unwrap();
}

#[test]
fn accept_persists_and_blocks_rollback() {
    let (c, dir) = core();
    assert_eq!(accept(&c, signed(7, vec![])).unwrap(), 1);
    assert!(accept(&c, signed(6, vec![])).is_err(), "older index refused");
    assert!(accept(&c, signed(7, vec![])).is_ok(), "same sequence (re-fetch) is fine");
    // reload from disk in a fresh core (as the CLI does)
    let c2 = Core::new(Paths::for_test(&dir)).unwrap();
    load_cached(&c2);
    assert!(c2.ce.read().unwrap().index.is_some());
    // a cache file swapped for an older signed index is refused on load
    crate::util::save_json(&dir.join("ce").join("index.json"), &signed(3, vec![])).unwrap();
    load_cached(&c2);
    assert!(c2.ce.read().unwrap().index.is_none());
    assert!(c2.ce.read().unwrap().error.as_deref().unwrap().contains("重放"));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn same_name_official_and_ce_never_mix() {
    let (c, dir) = core();
    accept(&c, signed(1, vec![])).unwrap();
    // official lookups never return CE entries and vice versa
    let off = c.product("runX").unwrap();
    assert_eq!(off.source, Source::Official);
    assert_eq!(c.product("ce:alice/Hello").unwrap().source, Source::Ce);
    assert!(c.product("Hello").is_err(), "a CE package is not reachable by its bare name");
    assert!(c.product("ce:alice/runX").is_err(), "reserved name was dropped from the index");
    // record/source mismatches are refused
    assert!(c.product_for("runX", Source::Ce).is_err());
    assert!(c.product_for("ce:alice/Hello", Source::Official).is_err());
    // different install folders and locks
    assert_ne!(crate::install::product_dir(&c.paths.apps, "ce:alice/Hello"), crate::install::product_dir(&c.paths.apps, "Hello"));
    let _ = std::fs::remove_dir_all(dir);
}

fn job(id: &str, source: Source, signer: Option<String>, sig: bool) -> JobInfo {
    JobInfo {
        id: 1,
        product_id: id.into(),
        product_name: id.into(),
        tag: "v1.0.0".into(),
        purpose: "install".into(),
        asset: SelectedAsset { name: "Hello.exe".into(), size: 3, url: "https://github.com/alice/hello/releases/download/v1.0.0/Hello.exe".into(), digest: None, kind: crate::install::InstallKind::Portable, launch: None },
        sums_url: None,
        sig_url: sig.then(|| "https://github.com/alice/hello/releases/download/v1.0.0/Hello.exe.minisig".into()),
        state: JobState::Queued,
        downloaded: 0,
        total: 3,
        speed: 0,
        resumed_from: 0,
        error: None,
        verification: None,
        created_at: 0,
        finished_at: None,
        expected_sha256: None,
        signature: None,
        source,
        signer_key: signer,
        make_default: None,
        keep: false,
        published_at: None,
        notes: None,
        data_schema: None,
        channel: None,
        companions: vec![],
    }
}

#[test]
fn job_trust_follows_the_job_source_not_the_mode() {
    let (c, dir) = core();
    accept(&c, signed(1, vec![])).unwrap();
    let alice = TestKey::new(ALICE_SEED).public();
    for mode in [Mode::Official, Mode::Ce] {
        c.modify_settings(|s| s.mode = mode).unwrap();
        // official job → official catalog entry, no CE key accepted
        let p = trusted_product(&c, &job("runX", Source::Official, None, false)).unwrap();
        assert_eq!(p.source, Source::Official);
        assert!(trusted_product(&c, &job("runX", Source::Official, Some(alice.clone()), false)).is_err());
        // CE job → author key, signature mandatory, recorded key must match
        let p = trusted_product(&c, &job("ce:alice/Hello", Source::Ce, Some(alice.clone()), true)).unwrap();
        assert!(pikara_secure::keys::same_key(p.minisign_public_key.as_deref().unwrap(), &alice));
        assert!(trusted_product(&c, &job("ce:alice/Hello", Source::Ce, Some(alice.clone()), false)).is_err(), "no signature");
        assert!(trusted_product(&c, &job("ce:alice/Hello", Source::Ce, Some(TestKey::new(MALLORY_SEED).public()), true)).is_err(), "other key");
        assert!(trusted_product(&c, &job("ce:alice/Hello", Source::Ce, None, true)).is_err());
        assert!(trusted_product(&c, &job("ce:alice/Hello", Source::Official, None, false)).is_err(), "source mismatch");
    }
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn artifacts_signed_by_the_other_trust_system_are_rejected() {
    let dir = std::env::temp_dir().join(format!("cyw-ce-art-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join("app.exe");
    std::fs::write(&f, b"binary").unwrap();
    let sha = crate::verify::sha256_file(&f).unwrap();
    let official_key = TestKey::new(0x0F); // stands in for an official product key
    let author = TestKey::new(ALICE_SEED);
    let ce_root = TestKey::new(CE_ROOT_SEED);
    // the right key passes
    crate::verify::verify_minisign(&official_key.public(), &official_key.sign(b"binary"), &f, &sha).unwrap();
    crate::verify::verify_minisign(&author.public(), &author.sign(b"binary"), &f, &sha).unwrap();
    // official artifact signed with a CE key (author or CE root) → rejected by the official key
    assert!(crate::verify::verify_minisign(&official_key.public(), &author.sign(b"binary"), &f, &sha).is_err());
    assert!(crate::verify::verify_minisign(&official_key.public(), &ce_root.sign(b"binary"), &f, &sha).is_err());
    // CE artifact signed with an official key → rejected by the author key
    assert!(crate::verify::verify_minisign(&author.public(), &official_key.sign(b"binary"), &f, &sha).is_err());
    // CE self-update style: the official update path only knows the Pikara key; a CE-signed manifest fails
    assert!(pikara_secure::keys::verify_bytes(pikara_secure::keys::PIKARA_RELEASE_PUBKEY, &ce_root.sign(b"{}"), b"{}").is_err());
    let _ = std::fs::remove_dir_all(dir);
}

/// Cross-implementation check: an index signed by the real Worker (`services/feedback`, `npm test` writes the fixture
/// after its own Node verifier accepted it) verifies here with `minisign-verify`, and fails once tampered.
#[test]
fn index_signed_by_the_worker_verifies_in_rust() {
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../services/feedback/test/fixtures/ce-index.generated.json");
    let Ok(raw) = std::fs::read_to_string(&p) else {
        eprintln!("skipped: run `npm test` (or `npm run fixture:ce`) in services/feedback first");
        return;
    };
    let f: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let Some(root) = f["root_public_key"].as_str() else {
        eprintln!("skipped: fixture predates the CE signing chain; rerun `npm test` in services/feedback");
        return;
    };
    let signed: Signed = serde_json::from_value(serde_json::json!({"index": f["index"], "signature": f["signature"], "cert": f["cert"], "revocations": f["revocations"]})).unwrap();
    let (idx, dropped) = v(&signed, root, 0).unwrap();
    assert!(dropped.is_empty(), "{dropped:?}");
    assert!(!idx.software.is_empty());
    let s = &idx.software[0];
    let p = idx.product(s).unwrap();
    assert_eq!(p.source, Source::Ce);
    assert!(!pikara_secure::keys::same_key(p.minisign_public_key.as_deref().unwrap(), root), "author key differs from the CE root");
    let mut t = signed.clone();
    t.index = t.index.replacen("\"sequence\":", "\"sequence\": ", 1);
    assert!(v(&t, root, 0).is_err(), "one changed byte must fail");
    assert!(v(&signed, &TestKey::new(CE_ROOT_SEED).public(), 0).is_err(), "another root must fail");
}

// ------------------------------------------------------------------ offline root → signing key chain ----

fn with_chain(cert: pikara_secure::chain::CertBlob, revs: pikara_secure::chain::RevocationBlob, signer: &TestKey) -> Signed {
    let index = index_json(3, vec![], &TestKey::new(ALICE_SEED).public());
    Signed { signature: signer.sign(index.as_bytes()), index, cert, revocations: revs }
}

#[test]
fn signing_key_chain_rules() {
    use crate::testkeys::{cert, now, revocations};
    let root_k = TestKey::new(CE_ROOT_SEED);
    let signer = TestKey::new(0x52);
    let t = now();
    let ok_cert = || cert(&root_k, &signer, 9, t - 60, t + 7 * 86400, &["ce-index"]);
    let empty = || revocations(&root_k, 5, &[]);
    assert!(v(&with_chain(ok_cert(), empty(), &signer), &root(), 0).is_ok(), "valid chain");
    // expired / not yet valid / too long-lived / wrong purpose
    assert!(v(&with_chain(cert(&root_k, &signer, 9, t - 10 * 86400, t - 3600, &["ce-index"]), empty(), &signer), &root(), 0).unwrap_err().to_string().contains("過期"));
    assert!(v(&with_chain(cert(&root_k, &signer, 9, t + 3600, t + 86400, &["ce-index"]), empty(), &signer), &root(), 0).unwrap_err().to_string().contains("尚未生效"));
    assert!(v(&with_chain(cert(&root_k, &signer, 9, t - 60, t + 365 * 86400, &["ce-index"]), empty(), &signer), &root(), 0).is_err(), "> 90 days refused");
    assert!(v(&with_chain(cert(&root_k, &signer, 9, t - 60, t + 86400, &["ce-legal"]), empty(), &signer), &root(), 0).is_err(), "purpose");
    // revoked by serial, or by key id
    assert!(v(&with_chain(ok_cert(), revocations(&root_k, 6, &[(9, "")]), &signer), &root(), 0).unwrap_err().to_string().contains("撤銷"));
    assert!(v(&with_chain(ok_cert(), revocations(&root_k, 6, &[(1, &format!("{:02X}01020304050607", signer.id[0]))]), &signer), &root(), 0).is_err());
    // a cert or revocation list signed by anyone but the root (e.g. the signing key certifying itself)
    assert!(v(&with_chain(cert(&signer, &signer, 9, t - 60, t + 86400, &["ce-index"]), empty(), &signer), &root(), 0).is_err());
    assert!(v(&with_chain(ok_cert(), revocations(&signer, 99, &[]), &signer), &root(), 0).is_err());
    // the signing key can't be the root or the Pikara key
    assert!(v(&with_chain(cert(&root_k, &root_k, 9, t - 60, t + 86400, &["ce-index"]), empty(), &root_k), &root(), 0).is_err());
    // revocation-list rollback: an older (pre-revocation) list is refused once a newer one was seen
    let s = with_chain(ok_cert(), empty(), &signer);
    assert!(verify(&s, &root(), &official(), 0, 6, t).is_err(), "list sequence 5 < seen 6");
    assert!(verify(&s, &root(), &official(), 0, 5, t).is_ok());
    // tampered cert bytes (e.g. extend not_after) break the root signature
    let mut c = ok_cert();
    c.cert = c.cert.replace(&format!("\"not_after\":{}", t + 7 * 86400), &format!("\"not_after\":{}", t + 80 * 86400));
    assert!(v(&with_chain(c, empty(), &signer), &root(), 0).is_err());
}

#[test]
fn revocation_sequence_is_persisted() {
    use crate::testkeys::{cert, now, revocations};
    let (c, dir) = core();
    let root_k = TestKey::new(CE_ROOT_SEED);
    let signer = TestKey::new(0x53);
    let t = now();
    let good = cert(&root_k, &signer, 11, t - 60, t + 86400, &["ce-index"]);
    accept(&c, with_chain(good.clone(), revocations(&root_k, 8, &[]), &signer)).unwrap();
    assert_eq!(min_revocation_sequence(&c.paths), 8);
    // replaying an older revocation list (from before a revocation) is refused
    assert!(accept(&c, with_chain(good, revocations(&root_k, 7, &[]), &signer)).is_err());
    // after the signing key is revoked, its cached index is no longer accepted on load
    let s2 = with_chain(cert(&root_k, &signer, 11, t - 60, t + 86400, &["ce-index"]), revocations(&root_k, 9, &[(11, "")]), &signer);
    assert!(accept(&c, s2).is_err());
    let _ = std::fs::remove_dir_all(dir);
}

/// Cross-implementation: a chain made by the Owner's offline tool (`tools/keys/cyw-keys.mjs`, written by its
/// `node --test`) verifies with the client's chain verifier, and fails under any other root.
#[test]
fn chain_from_offline_tool_verifies() {
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/cyw-keys-chain.json");
    let Ok(raw) = std::fs::read_to_string(&p) else {
        eprintln!("skipped: run `node --test tools/keys/cyw-keys.test.mjs` first");
        return;
    };
    let f: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let root = f["root_public_key"].as_str().unwrap();
    let s: Signed = serde_json::from_value(serde_json::json!({"index": f["index"], "signature": f["signature"], "cert": f["cert"], "revocations": f["revocations"]})).unwrap();
    verify(&s, root, &official(), 0, 0, crate::testkeys::now()).expect("offline-tool chain must verify in Rust");
    assert!(verify(&s, &TestKey::new(CE_ROOT_SEED).public(), &official(), 0, 0, crate::testkeys::now()).is_err());
}

/// Signature forgery: a legacy (non-prehashed) minisign signature, otherwise valid, is never accepted —
/// not for artifacts, not for the CE index, not for the signing-key certificate.
#[test]
fn legacy_signatures_are_rejected_everywhere() {
    let dir = crate::testhttp::tmpdir("legacy");
    let f = dir.join("a.exe");
    std::fs::write(&f, b"bin").unwrap();
    let sha = crate::verify::sha256_file(&f).unwrap();
    let author = TestKey::new(ALICE_SEED);
    assert!(crate::verify::verify_minisign(&author.public(), &author.sign(b"bin"), &f, &sha).is_ok());
    assert!(crate::verify::verify_minisign(&author.public(), &author.sign_legacy(b"bin"), &f, &sha).is_err());
    let mut s = signed(1, vec![]);
    s.signature = TestKey::new(crate::testkeys::SIGNER_SEED).sign_legacy(s.index.as_bytes());
    assert!(v(&s, &root(), 0).is_err(), "legacy index signature");
    let mut s = signed(1, vec![]);
    s.cert.signature = TestKey::new(CE_ROOT_SEED).sign_legacy(s.cert.cert.as_bytes());
    assert!(v(&s, &root(), 0).is_err(), "legacy certificate signature");
    let _ = std::fs::remove_dir_all(dir);
}

/// CE impersonating official software: an index entry that uses an official id, an official name (any
/// spelling), or a reserved namespace is dropped; nothing in a CE entry can make it `Source::Official`.
#[test]
fn ce_entries_can_never_pass_as_official() {
    let s = signed(2, vec![
        json!({"id": "runX", "name": "runX", "namespace": "alice", "repo": "alice/x", "license": "MIT", "versions": []}),
        json!({"id": "ce:alice/Pikara-Science-Studio", "name": "Pikara Science Studio", "namespace": "alice", "repo": "alice/pss", "license": "MIT", "versions": []}),
        json!({"id": "ce:alice/Studio2", "name": "PIKARA science_studio", "namespace": "alice", "repo": "alice/pss2", "license": "MIT", "versions": []}),
        json!({"id": "ce:alice/Tools", "name": "Tools", "namespace": "alice", "repo": "alice/t", "license": "MIT", "source": "official", "versions": []}),
    ]);
    let (idx, _) = v(&s, &root(), 0).unwrap();
    let ids: Vec<_> = idx.software.iter().map(|x| x.id.as_str()).collect();
    assert_eq!(ids, vec!["ce:alice/Hello", "ce:alice/Tools"]);
    for sw in &idx.software {
        assert_eq!(idx.product(sw).unwrap().source, Source::Ce, "a `source` field in the index is ignored");
    }
}
