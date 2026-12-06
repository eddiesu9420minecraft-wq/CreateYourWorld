//! Shared store: large files (AI models, runtimes, bundled engines) are kept once for all versions.
//!
//! Two parts:
//! * **Shared directories for the software itself.** Every launch gets `PIKARA_SHARED_MODELS_DIR`
//!   (`<cyw data>/shared/models`) and `PIKARA_SHARED_RUNTIMES_DIR` (`<cyw data>/runtimes`). They are the same for every
//!   version and every data profile, so software that downloads models there downloads them once — a beta
//!   with isolated data does not fetch the stable version's models again.
//! * **Content-addressed dedupe of installed files.** After a version is installed, every file of at least
//!   `min_size()` is hashed (SHA-256) and hard-linked to `<cyw data>/shared/blobs/<sha256>`; an identical file in
//!   another version becomes another link to the same blob, so it uses disk space once. `refs.json` counts which
//!   versions use each blob; uninstalling a version drops its references and a blob with none left is deleted.
//!   Where hard links are impossible (another volume, a file system without them) the file simply stays a copy.
//!
//! Limits: release archives that bundle a model are still downloaded once per version (the archive is one
//! signed file); only the installed copies are shared. Software that keeps models in the shared directory
//! avoids the download too.

use crate::paths::Paths;
use crate::util::{load_json, save_json};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

/// Files smaller than this are left alone (hashing them saves nothing worth the work).
pub fn min_size() -> u64 {
    #[cfg(debug_assertions)]
    if let Some(n) = std::env::var("PIKARA_CYW_SHARE_MIN").ok().and_then(|v| v.parse().ok()) {
        return n;
    }
    32 * 1024 * 1024
}

pub fn root(paths: &Paths) -> PathBuf {
    paths.data.join("shared")
}

pub fn models_dir(paths: &Paths) -> PathBuf {
    root(paths).join("models")
}

fn blobs(paths: &Paths) -> PathBuf {
    root(paths).join("blobs")
}

fn refs_file(paths: &Paths) -> PathBuf {
    root(paths).join("refs.json")
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Blob {
    pub size: u64,
    /// `product@tag` of every version linking to it.
    pub refs: BTreeSet<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Refs {
    #[serde(default)]
    pub blobs: BTreeMap<String, Blob>,
}

pub fn owner(product_id: &str, tag: &str) -> String {
    format!("{product_id}@{tag}")
}

fn lock(paths: &Paths) -> anyhow::Result<crate::lock::FileLock> {
    crate::lock::FileLock::acquire(&root(paths).join(".shared.lock"), std::time::Duration::from_secs(60))
}

fn walk_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_symlink() {
            continue; // never follow links out of the install folder
        }
        if ft.is_dir() {
            walk_files(&e.path(), out);
        } else if ft.is_file() {
            out.push(e.path());
        }
    }
}

/// Replace `file` by a hard link to `blob` without a moment where `file` is missing.
fn relink(blob: &Path, file: &Path) -> std::io::Result<()> {
    let tmp = file.with_file_name(format!(".cyw-link-{}", file.file_name().unwrap_or_default().to_string_lossy()));
    let _ = fs::remove_file(&tmp);
    fs::hard_link(blob, &tmp)?;
    if let Err(e) = fs::rename(&tmp, file) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

/// Share the large files of a freshly installed version. Returns the blobs it now references.
pub fn link_version(paths: &Paths, owner: &str, dir: &Path) -> anyhow::Result<Vec<String>> {
    let min = min_size();
    let mut files = vec![];
    walk_files(dir, &mut files);
    files.retain(|f| fs::metadata(f).map(|m| m.len() >= min).unwrap_or(false));
    if files.is_empty() {
        return Ok(vec![]);
    }
    fs::create_dir_all(blobs(paths))?;
    let _g = lock(paths)?;
    let mut refs: Refs = load_json(&refs_file(paths));
    let mut used = vec![];
    for f in files {
        let size = fs::metadata(&f)?.len();
        let sha = crate::verify::sha256_file(&f)?;
        let blob = blobs(paths).join(&sha);
        let ok = if blob.is_file() && fs::metadata(&blob).map(|m| m.len()) .ok() == Some(size) {
            relink(&blob, &f).is_ok()
        } else {
            let _ = fs::remove_file(&blob);
            fs::hard_link(&f, &blob).is_ok()
        };
        if ok {
            let b = refs.blobs.entry(sha.clone()).or_default();
            b.size = size;
            b.refs.insert(owner.to_string());
            used.push(sha);
        }
    }
    save_json(&refs_file(paths), &refs)?;
    Ok(used)
}

/// Drop a version's references (its directory is being removed). Blobs nobody uses any more are deleted.
pub fn release(paths: &Paths, owner: &str) -> anyhow::Result<()> {
    // the version's companion files (asset packs, …) are released with it
    let companions = crate::companion::release(paths, owner);
    release_blobs(paths, owner)?;
    companions
}

fn release_blobs(paths: &Paths, owner: &str) -> anyhow::Result<()> {
    if !refs_file(paths).exists() {
        return Ok(());
    }
    let _g = lock(paths)?;
    let mut refs: Refs = load_json(&refs_file(paths));
    let mut gone = vec![];
    for (sha, b) in refs.blobs.iter_mut() {
        b.refs.remove(owner);
        if b.refs.is_empty() {
            gone.push(sha.clone());
        }
    }
    for sha in gone {
        if fs::remove_file(blobs(paths).join(&sha)).is_ok() || !blobs(paths).join(&sha).exists() {
            refs.blobs.remove(&sha);
        }
    }
    Ok(save_json(&refs_file(paths), &refs)?)
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub blobs: usize,
    pub bytes: u64,
    /// Bytes not stored a second time thanks to sharing.
    pub saved: u64,
    pub models_dir: PathBuf,
    pub runtimes_dir: PathBuf,
}

pub fn stats(paths: &Paths) -> Stats {
    let refs: Refs = load_json(&refs_file(paths));
    Stats {
        blobs: refs.blobs.len(),
        bytes: refs.blobs.values().map(|b| b.size).sum(),
        saved: refs.blobs.values().map(|b| b.size * (b.refs.len().saturating_sub(1) as u64)).sum(),
        models_dir: models_dir(paths),
        runtimes_dir: paths.runtimes.clone(),
    }
}

/// Bytes of this version that are shared with at least one other version.
pub fn shared_bytes(paths: &Paths, owner: &str) -> u64 {
    let refs: Refs = load_json(&refs_file(paths));
    refs.blobs.values().filter(|b| b.refs.contains(owner) && b.refs.len() > 1).map(|b| b.size).sum()
}

/// Environment for a launched program: the shared directories (created on demand).
pub fn launch_env(paths: &Paths) -> Vec<(String, PathBuf)> {
    let m = models_dir(paths);
    let _ = fs::create_dir_all(&m);
    let _ = fs::create_dir_all(&paths.runtimes);
    vec![("PIKARA_SHARED_MODELS_DIR".into(), m), ("PIKARA_SHARED_RUNTIMES_DIR".into(), paths.runtimes.clone())]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn ino(p: &Path) -> u64 {
        use std::os::unix::fs::MetadataExt;
        fs::metadata(p).unwrap().ino()
    }

    #[test]
    fn identical_large_files_are_stored_once_and_freed_with_the_last_version() {
        let root = std::env::temp_dir().join(format!("cyw-shared-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let paths = Paths::for_test(&root);
        paths.ensure().unwrap();
        let big = vec![7u8; (min_size().min(4096) as usize).max(1)];
        // min_size() is 32 MiB in tests unless overridden; use files at least that big only when cheap
        let size = min_size() as usize;
        let model: Vec<u8> = (0..size).map(|i| (i % 251) as u8).collect();
        let mk = |tag: &str| {
            let d = root.join("apps").join("Demo").join(tag);
            fs::create_dir_all(d.join("models")).unwrap();
            fs::write(d.join("models").join("voice.bin"), &model).unwrap();
            fs::write(d.join("app.exe"), tag.as_bytes()).unwrap();
            fs::write(d.join("small.bin"), &big).unwrap();
            d
        };
        let (d1, d2) = (mk("v1.0.0"), mk("v1.1.0"));
        let a = link_version(&paths, "Demo@v1.0.0", &d1).unwrap();
        let b = link_version(&paths, "Demo@v1.1.0", &d2).unwrap();
        assert_eq!(a.len(), 1, "only the large file is shared");
        assert_eq!(a, b, "same content, same blob");
        #[cfg(unix)]
        assert_eq!(ino(&d1.join("models/voice.bin")), ino(&d2.join("models/voice.bin")));
        let st = stats(&paths);
        assert_eq!((st.blobs, st.saved), (1, size as u64));
        assert_eq!(fs::read(d2.join("models").join("voice.bin")).unwrap(), model, "content unchanged");
        // first version removed: the blob stays for the second
        fs::remove_dir_all(&d1).unwrap();
        release(&paths, "Demo@v1.0.0").unwrap();
        assert_eq!(stats(&paths).blobs, 1);
        assert_eq!(fs::read(d2.join("models").join("voice.bin")).unwrap(), model);
        // last reference gone: blob deleted
        fs::remove_dir_all(&d2).unwrap();
        release(&paths, "Demo@v1.1.0").unwrap();
        assert_eq!(stats(&paths).blobs, 0);
        assert_eq!(fs::read_dir(root.join("shared").join("blobs")).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&root);
    }
}
