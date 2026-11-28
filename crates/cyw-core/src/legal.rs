//! Legal documents and the user's consent records (Legal Center & Privacy Center).
//!
//! * The documents in `legal/` are **drafts** until the Owner approves them; CYW never marks anything effective.
//! * Bundled documents are compiled in (offline). Remote updates are accepted only with a valid signature over the
//!   manifest (official → Pikara key, CE → CE root key) and a matching SHA-256 for every document; the transport is
//!   never trusted on its own.
//! * A consent record keeps document id, version, content SHA-256, language, scope and time. Records are created
//!   only by an explicit action in the app (an unticked checkbox the user ticks) — never by `--yes`, never by an agent.
//! * Not accepting online terms never blocks local features (install, update, launch, offline use).

use crate::paths::Paths;
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Copy)]
pub struct DocEntry {
    pub doc: &'static str,
    pub file: &'static str,
    pub language: &'static str,
    pub version: &'static str,
    pub sha256: &'static str,
    pub status: &'static str,
    pub scope: &'static str,
    pub text: &'static str,
}

include!(concat!(env!("OUT_DIR"), "/legal_docs.rs"));

/// A document as shown to the user (bundled or verified remote).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Doc {
    pub doc: String,
    pub language: String,
    pub version: String,
    pub sha256: String,
    pub status: String,
    pub scope: String,
    pub text: String,
    /// "bundled" | "remote"
    pub origin: String,
}

impl From<&DocEntry> for Doc {
    fn from(d: &DocEntry) -> Self {
        Doc { doc: d.doc.into(), language: d.language.into(), version: d.version.into(), sha256: d.sha256.into(), status: d.status.into(), scope: d.scope.into(), text: d.text.into(), origin: "bundled".into() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsentInput {
    pub doc: String,
    pub version: String,
    pub sha256: String,
    pub language: String,
    #[serde(default)]
    pub scope: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ConsentRecord {
    pub doc: String,
    pub version: String,
    pub sha256: String,
    pub language: String,
    pub scope: String,
    /// Document status when accepted ("draft" until the Owner publishes an effective version).
    pub status: String,
    pub accepted_at: u64,
    /// How it was given — always an explicit GUI action.
    pub method: String,
}

fn sha_hex(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}

fn dir(paths: &Paths) -> std::path::PathBuf {
    paths.data.join("legal")
}

/// Every known document: bundled ones, plus verified remote updates cached on disk (newer versions win).
pub fn all_docs(paths: &Paths) -> Vec<Doc> {
    let mut v: Vec<Doc> = BUNDLED.iter().map(Doc::from).collect();
    let remote: Vec<Doc> = crate::util::load_json(&dir(paths).join("remote.json"));
    for r in remote {
        // re-check the cached text against its hash on every load
        if sha_hex(r.text.as_bytes()) == r.sha256 {
            v.push(r);
        }
    }
    v
}

/// The current version of each document for a language (falls back to zh-TW, then en).
pub fn current(paths: &Paths, language: &str) -> Vec<Doc> {
    let all = all_docs(paths);
    let mut ids: Vec<String> = all.iter().map(|d| d.doc.clone()).collect();
    ids.sort();
    ids.dedup();
    ids.iter()
        .filter_map(|id| {
            [language, "zh-TW", "en"].iter().find_map(|lang| {
                all.iter().filter(|d| &d.doc == id && d.language == *lang).max_by(|a, b| crate::github::compare_tags(&a.version, &b.version)).cloned()
            })
        })
        .collect()
}

/// Validate what the UI says the user ticked against known documents. All `required` docs must be present.
pub fn check_inputs_in(known: &[Doc], inputs: &[ConsentInput], required: &[&str], scope: &str) -> Result<Vec<ConsentRecord>> {
    let mut out = Vec::new();
    for i in inputs {
        let d = known
            .iter()
            .find(|d| d.doc == i.doc && d.version == i.version && d.sha256 == i.sha256 && d.language == i.language)
            .ok_or_else(|| anyhow!("條款 {} {} 與本機版本不符，請重新閱讀", i.doc, i.version))?;
        if out.iter().any(|r: &ConsentRecord| r.doc == i.doc) {
            bail!("重複的同意項目：{}", i.doc);
        }
        out.push(ConsentRecord {
            doc: d.doc.clone(),
            version: d.version.clone(),
            sha256: d.sha256.clone(),
            language: d.language.clone(),
            scope: if d.scope.is_empty() { scope.to_string() } else { d.scope.clone() },
            status: d.status.clone(),
            accepted_at: crate::util::now_secs(),
            method: "gui-checkbox".into(),
        });
    }
    for r in required {
        if !out.iter().any(|c| c.doc == *r) {
            bail!("必須閱讀並同意：{r}");
        }
    }
    Ok(out)
}

pub fn check_inputs(inputs: &[ConsentInput], required: &[&str], scope: &str) -> Result<Vec<ConsentRecord>> {
    let known: Vec<Doc> = BUNDLED.iter().map(Doc::from).collect();
    check_inputs_in(&known, inputs, required, scope)
}

pub fn consents(paths: &Paths) -> Vec<ConsentRecord> {
    crate::util::load_json(&dir(paths).join("consents.json"))
}

/// Append consent records (history is kept; nothing is overwritten).
pub fn record(paths: &Paths, records: &[ConsentRecord]) -> Result<()> {
    let _g = crate::lock::state(paths)?;
    std::fs::create_dir_all(dir(paths))?;
    let mut all = consents(paths);
    all.extend(records.iter().cloned());
    Ok(crate::util::save_json(&dir(paths).join("consents.json"), &all)?)
}

/// Documents in `required` that the user has not accepted in their current version (by version + hash).
pub fn missing(paths: &Paths, required: &[&str], language: &str) -> Vec<Doc> {
    let have = consents(paths);
    current(paths, language)
        .into_iter()
        .filter(|d| required.contains(&d.doc.as_str()))
        .filter(|d| !have.iter().any(|c| c.doc == d.doc && c.version == d.version && c.sha256 == d.sha256))
        .collect()
}

/// Withdraw consent for a document (local record; online services will ask again).
pub fn withdraw(paths: &Paths, doc: &str) -> Result<usize> {
    let _g = crate::lock::state(paths)?;
    let mut all = consents(paths);
    let before = all.len();
    all.retain(|c| c.doc != doc);
    crate::util::save_json(&dir(paths).join("consents.json"), &all)?;
    Ok(before - all.len())
}

// ------------------------------------------------------------------ remote updates ----

#[derive(Debug, Clone, Deserialize)]
struct RemoteManifest {
    version: u32,
    scope: String,
    docs: Vec<RemoteEntry>,
}

#[derive(Debug, Clone, Deserialize)]
struct RemoteEntry {
    doc: String,
    version: String,
    language: String,
    sha256: String,
    status: String,
}

/// Who may sign a manifest of each scope:
/// * official → only the Pikara release key (signed **offline** by the Owner; the server just serves the bytes);
/// * ce → a short-lived CE signing key certified by the offline CE root for `ce-legal`, not revoked.
pub enum ManifestAuth<'a> {
    Official,
    Ce { cert: &'a pikara_secure::chain::CertBlob, revocations: &'a pikara_secure::chain::RevocationBlob },
}

fn verify_manifest_signature(paths: &Paths, scope: &str, auth: &ManifestAuth, manifest: &str, signature: &str) -> Result<()> {
    match (scope, auth) {
        ("official", ManifestAuth::Official) => pikara_secure::keys::verify_bytes(pikara_secure::keys::PIKARA_RELEASE_PUBKEY, signature, manifest.as_bytes()).map_err(|e| anyhow!("官方條款清單簽章無效（必須由 Pikara 金鑰離線簽署）：{e}")),
        ("ce", ManifestAuth::Ce { cert, revocations }) => {
            let root = pikara_secure::keys::ce_root_pubkey().ok_or_else(|| anyhow!("CE 平台根金鑰尚未設定，無法驗證社群條款"))?;
            let (c, _) = pikara_secure::chain::verify_chain(&root, cert, revocations, "ce-legal", crate::ce::now(), crate::ce::min_revocation_sequence(paths)).map_err(|e| anyhow!("CE 簽署鏈無效：{e}"))?;
            pikara_secure::chain::verify_signed_by(&c, signature, manifest.as_bytes()).map_err(|e| anyhow!("社群條款清單簽章無效：{e}"))
        }
        (s, _) => bail!("條款範圍 {s} 與簽章方式不符"),
    }
}

/// Verify a signed remote manifest and the documents fetched for it; cache the verified ones.
/// `fetched` = (doc, language, version, text). Anything unsigned, signed by the wrong root or not matching its
/// hash is rejected — a man-in-the-middle can't replace the terms.
pub fn accept_remote(paths: &Paths, expected_scope: &str, auth: &ManifestAuth, manifest: &str, signature: &str, fetched: &[(String, String, String, String)]) -> Result<usize> {
    verify_manifest_signature(paths, expected_scope, auth, manifest, signature)?;
    let m: RemoteManifest = serde_json::from_str(manifest).context("條款清單格式錯誤")?;
    if m.version != 1 || m.scope != expected_scope {
        bail!("條款清單範圍不符（{} ≠ {expected_scope}）", m.scope);
    }
    let mut cached: Vec<Doc> = crate::util::load_json(&dir(paths).join("remote.json"));
    let mut n = 0;
    for (doc, lang, ver, text) in fetched {
        let e = m.docs.iter().find(|e| &e.doc == doc && &e.language == lang && &e.version == ver).ok_or_else(|| anyhow!("{doc} {ver} 不在已簽章的清單中"))?;
        if sha_hex(text.as_bytes()) != e.sha256 {
            bail!("{doc} {ver}（{lang}）的內容與已簽章的雜湊不符，已拒絕");
        }
        cached.retain(|d| !(d.doc == e.doc && d.language == e.language && d.version == e.version));
        cached.push(Doc { doc: e.doc.clone(), language: e.language.clone(), version: e.version.clone(), sha256: e.sha256.clone(), status: e.status.clone(), scope: m.scope.clone(), text: text.clone(), origin: "remote".into() });
        n += 1;
    }
    std::fs::create_dir_all(dir(paths))?;
    crate::util::save_json(&dir(paths).join("remote.json"), &cached)?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkeys::{install_test_ce_root, TestKey, CE_ROOT_SEED};

    fn paths(tag: &str) -> Paths {
        Paths::for_test(&crate::testhttp::tmpdir(tag))
    }

    #[test]
    fn bundled_documents_match_their_hashes_and_are_drafts() {
        for d in BUNDLED {
            assert_eq!(sha_hex(d.text.as_bytes()), d.sha256, "{} ({}) hash in legal/manifest.json is stale", d.file, d.language);
            assert_eq!(d.status, "draft", "{}: only the Owner may mark a document effective", d.file);
        }
    }

    #[test]
    fn consent_needs_exact_documents_and_is_recorded_with_hash() {
        let p = paths("consent");
        let known = vec![
            Doc { doc: "terms".into(), language: "zh-TW".into(), version: "0.1.0-draft".into(), sha256: sha_hex(b"T"), status: "draft".into(), scope: "official".into(), text: "T".into(), origin: "bundled".into() },
            Doc { doc: "privacy".into(), language: "zh-TW".into(), version: "0.1.0-draft".into(), sha256: sha_hex(b"P"), status: "draft".into(), scope: "official".into(), text: "P".into(), origin: "bundled".into() },
        ];
        let input = |doc: &str, h: &str| ConsentInput { doc: doc.into(), version: "0.1.0-draft".into(), sha256: h.into(), language: "zh-TW".into(), scope: "official".into() };
        // missing a required document
        assert!(check_inputs_in(&known, &[input("terms", &sha_hex(b"T"))], &["terms", "privacy"], "official").is_err());
        // a hash of a different text (the UI showed something else)
        assert!(check_inputs_in(&known, &[input("terms", &sha_hex(b"X")), input("privacy", &sha_hex(b"P"))], &["terms", "privacy"], "official").is_err());
        let recs = check_inputs_in(&known, &[input("terms", &sha_hex(b"T")), input("privacy", &sha_hex(b"P"))], &["terms", "privacy"], "official").unwrap();
        record(&p, &recs).unwrap();
        let saved = consents(&p);
        assert_eq!(saved.len(), 2);
        assert!(saved.iter().all(|c| c.method == "gui-checkbox" && c.accepted_at > 0 && c.status == "draft" && c.sha256.len() == 64));
        assert_eq!(withdraw(&p, "terms").unwrap(), 1);
        assert_eq!(consents(&p).len(), 1);
    }

    #[test]
    fn remote_updates_need_the_right_signature_and_hashes() {
        install_test_ce_root();
        let p = paths("remote");
        let text = "社群守則 v2（草稿）";
        let manifest = serde_json::json!({"version": 1, "scope": "ce", "docs": [{"doc": "community", "version": "0.2.0-draft", "language": "zh-TW", "sha256": sha_hex(text.as_bytes()), "status": "draft"}]}).to_string();
        let root = TestKey::new(CE_ROOT_SEED);
        let ch = crate::testkeys::chain();
        let ce = ManifestAuth::Ce { cert: &ch.cert, revocations: &ch.revocations };
        let fetched = vec![("community".to_string(), "zh-TW".to_string(), "0.2.0-draft".to_string(), text.to_string())];
        // tampered text (man-in-the-middle swapped the terms)
        let bad = vec![("community".to_string(), "zh-TW".to_string(), "0.2.0-draft".to_string(), "惡意條款".to_string())];
        assert!(accept_remote(&p, "ce", &ce, &manifest, &ch.signer.sign(manifest.as_bytes()), &bad).is_err());
        // signed by another key (an author, or the offline root used directly) / unsigned
        assert!(accept_remote(&p, "ce", &ce, &manifest, &TestKey::new(0x66).sign(manifest.as_bytes()), &fetched).is_err());
        assert!(accept_remote(&p, "ce", &ce, &manifest, &root.sign(manifest.as_bytes()), &fetched).is_err());
        assert!(accept_remote(&p, "ce", &ce, &manifest, "", &fetched).is_err());
        // a CE-signed manifest can't stand in for official terms (official terms need the Pikara key, signed offline)
        assert!(accept_remote(&p, "official", &ManifestAuth::Official, &manifest, &ch.signer.sign(manifest.as_bytes()), &fetched).is_err());
        assert!(accept_remote(&p, "official", &ce, &manifest, &ch.signer.sign(manifest.as_bytes()), &fetched).is_err(), "scope/auth mismatch");
        // a signing key certified only for the index can't sign legal documents
        let t = crate::testkeys::now();
        let idx_only = crate::testkeys::cert(&root, &ch.signer, 8, t - 60, t + 86400, &["ce-index"]);
        assert!(accept_remote(&p, "ce", &ManifestAuth::Ce { cert: &idx_only, revocations: &ch.revocations }, &manifest, &ch.signer.sign(manifest.as_bytes()), &fetched).is_err());
        // correct
        assert_eq!(accept_remote(&p, "ce", &ce, &manifest, &ch.signer.sign(manifest.as_bytes()), &fetched).unwrap(), 1);
        let all = all_docs(&p);
        assert!(all.iter().any(|d| d.doc == "community" && d.version == "0.2.0-draft" && d.origin == "remote"));
        // a cached file edited on disk is ignored
        let f = p.data.join("legal").join("remote.json");
        let edited = std::fs::read_to_string(&f).unwrap().replace("社群守則", "改過的");
        std::fs::write(&f, edited).unwrap();
        assert!(!all_docs(&p).iter().any(|d| d.origin == "remote"));
    }

    #[test]
    fn missing_lists_unaccepted_current_versions() {
        let p = paths("missing");
        let cur = current(&p, "zh-TW");
        let req: Vec<&str> = cur.iter().map(|d| d.doc.as_str()).collect();
        assert_eq!(missing(&p, &req, "zh-TW").len(), cur.len());
        let recs: Vec<ConsentRecord> = cur
            .iter()
            .map(|d| ConsentRecord { doc: d.doc.clone(), version: d.version.clone(), sha256: d.sha256.clone(), language: d.language.clone(), scope: d.scope.clone(), status: d.status.clone(), accepted_at: 1, method: "gui-checkbox".into() })
            .collect();
        record(&p, &recs).unwrap();
        assert!(missing(&p, &req, "zh-TW").is_empty());
    }
}
