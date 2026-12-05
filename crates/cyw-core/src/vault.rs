//! `vault://` protection: CYW's updater, uninstaller and cleanup never delete persistent data.
//!
//! The Pikara storage spec (`docs/dev-spec/STORAGE_URIS.md`, crate `pikara-vfs`) gives every product four roots:
//! `res://` (program files, replaced on update), `vault://` (persistent data, never deleted or overwritten on
//! update), `cache://` (safe to clear) and `temp://`. CYW deletes only `res://`-type folders (install folders,
//! staging, its own caches and downloads), and every such deletion goes through one [`DeleteGuard`] that knows
//! every vault root:
//!
//! * each catalog product's vault: `vault.dir` from the catalog (default: the product id) resolved like the
//!   product itself does (`%APPDATA%\<dir>`, `~/Library/Application Support/<dir>`, `~/.local/share/<dir>`),
//!   plus the location the user moved it to (the product's `storage.json` pointer), plus any `vault.env`
//!   override that is set in CYW's own environment;
//! * CYW's per-channel data profiles (`<cyw data>/profiles`), which hold products' user data;
//! * CYW's own reserved vault folder (`<cyw data>/vault`).
//!
//! A deletion that is, is inside, or contains any of them is refused with an error (nothing is deleted), so even
//! a vault the user moved into an install folder survives an update or uninstall. Uninstalling keeps vault data
//! by default; CYW has no option that deletes it. Users remove vault folders themselves if they want to.

use crate::catalog::Product;
use crate::paths::Paths;
use pikara_vfs::guard::DeleteGuard;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

pub use pikara_vfs::guard::REFUSED;

/// How a product's vault is found (see `pikara_vfs::ProductSpec`).
pub fn product_spec(p: &Product) -> pikara_vfs::ProductSpec {
    let v = p.vault.clone().unwrap_or_default();
    pikara_vfs::ProductSpec { dir_name: v.dir.unwrap_or_else(|| crate::source::fs_key(&p.id)), vault_env: v.env, vault_base_env: None }
}

/// Every vault root CYW must never delete.
pub fn vault_roots(paths: &Paths, catalog: &[Product]) -> Vec<PathBuf> {
    let mut out = vec![paths.data.join("profiles"), paths.data.join("vault")];
    for p in catalog {
        let spec = product_spec(p);
        out.push(spec.vault_base());
        out.push(spec.vault_root());
        if let Some(extra) = p.vault.as_ref().map(|v| &v.paths) {
            out.extend(extra.iter().map(|s| expand_home(s)));
        }
    }
    out.sort();
    out.dedup();
    out
}

fn expand_home(s: &str) -> PathBuf {
    match s.strip_prefix("~/") {
        Some(rest) => dirs::home_dir().unwrap_or_default().join(rest),
        None => PathBuf::from(s),
    }
}

pub fn guard_for(paths: &Paths, catalog: &[Product]) -> DeleteGuard {
    let mut g = DeleteGuard::new();
    for r in vault_roots(paths, catalog) {
        g.protect(r);
    }
    g
}

static GLOBAL: RwLock<Option<DeleteGuard>> = RwLock::new(None);
static EXTRA: RwLock<Vec<PathBuf>> = RwLock::new(Vec::new());

/// Installs the guard used by [`remove_dir_all`] / [`remove_file`] (done by `Core::new`).
pub fn install(g: DeleteGuard) {
    *GLOBAL.write().unwrap() = Some(g);
}

/// Adds a vault root for the rest of the process (on top of the installed guard; never removed).
pub fn protect(root: impl Into<PathBuf>) {
    EXTRA.write().unwrap().push(root.into());
}

/// The installed guard (or one built from the bundled catalog and the current data folder), plus [`protect`]ed roots.
pub fn guard() -> DeleteGuard {
    let mut g = match GLOBAL.read().unwrap().clone() {
        Some(g) => g,
        None => match Paths::resolve() {
            Ok(p) => guard_for(&p, &crate::catalog::load()),
            Err(_) => DeleteGuard::new(),
        },
    };
    for r in EXTRA.read().unwrap().iter() {
        g.protect(r.clone());
    }
    g
}

/// Deletes a folder unless it overlaps a vault root (then nothing is deleted and an error says why).
pub fn remove_dir_all(p: &Path) -> anyhow::Result<()> {
    guard().remove_dir_all(p).map_err(|e| anyhow::anyhow!("{e}"))
}

/// Deletes a file unless it is inside a vault root.
pub fn remove_file(p: &Path) -> anyhow::Result<()> {
    guard().remove_file(p).map_err(|e| anyhow::anyhow!("{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roots_cover_profiles_and_each_product() {
        let dir = std::env::temp_dir().join(format!("cyw-vault-roots-{}", std::process::id()));
        let paths = Paths { data: dir.clone(), cache: dir.join("cache"), downloads: dir.join("downloads"), apps: dir.join("apps"), runtimes: dir.join("runtimes") };
        let cat = crate::catalog::load();
        let roots = vault_roots(&paths, &cat);
        assert!(roots.contains(&dir.join("profiles")));
        for p in &cat {
            assert!(roots.contains(&product_spec(p).vault_base()), "{}", p.id);
        }
        let g = guard_for(&paths, &cat);
        // CYW's own deletable folders are not vaults.
        for d in [&paths.apps, &paths.cache, &paths.downloads, &paths.runtimes] {
            assert!(g.check(d).is_ok(), "{}", d.display());
        }
        // A product's vault and CYW's whole data folder (it holds profiles) are protected.
        assert!(g.check(&dir).is_err());
        assert!(g.check(&dir.join("profiles").join("X").join("beta")).is_err());
    }

    #[test]
    fn cache_cleanup_cannot_reach_vault_data() {
        // Worst case: something declared a vault inside CYW's cache folder. Clearing the cache refuses.
        let root = std::env::temp_dir().join(format!("cyw-vault-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let vault = root.join("github").join("kept");
        std::fs::create_dir_all(&vault).unwrap();
        std::fs::write(vault.join("results.json"), b"{}").unwrap();
        protect(&vault);
        let gh = crate::github::GithubClient::new(reqwest::Client::new(), root.clone());
        assert!(gh.clear_cache().is_err());
        assert_eq!(std::fs::read(vault.join("results.json")).unwrap(), b"{}");
        // An ordinary cache (no vault inside) is cleared.
        let other = std::env::temp_dir().join(format!("cyw-vault-cache2-{}", std::process::id()));
        std::fs::create_dir_all(other.join("github")).unwrap();
        std::fs::write(other.join("github").join("x.json"), b"{}").unwrap();
        crate::github::GithubClient::new(reqwest::Client::new(), other.clone()).clear_cache().unwrap();
        assert!(!other.join("github").exists());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&other);
    }
}
