//! **Test feed** — a local folder that stands in for GitHub, for end-to-end tests of unreleased builds
//! (e.g. "CYW installs and updates Studio to its RC") without publishing anything.
//!
//! Compiled only into debug builds or builds with the `test-feed` cargo feature. Release builds contain none of
//! this (the `rc` workflow fails if a release binary mentions `PIKARA_CYW_TEST_FEED`).
//!
//! `PIKARA_CYW_TEST_FEED=<dir>`:
//!
//! | Path | Used for |
//! | --- | --- |
//! | `catalog.json` | Products (same format as `catalog/products.json`). An entry with the id of a bundled product **replaces** it (e.g. `PikaraScienceStudio` with a throwaway `minisignPublicKey`); others are added. Official products only — `ce:` ids or `"source": "ce"` are refused, as for the bundled catalog. |
//! | `releases/<owner>__<repo>.json` | That repo's releases, GitHub API format (`tag_name`, `prerelease`, `body`, `assets[]` with `name`, `size`, `browser_download_url`, `digest`). Replaces the GitHub API for that repo; other repos still use GitHub. Drafts are listed (a feed release is treated as published). An asset URL may be a path relative to `<dir>` (`assets/x.zip`) or a `file:` URL inside `<dir>`. |
//! | `assets/…` | The files: packages, `.sig` signatures, `SHA256SUMS`. |
//! | `update.json`, `update.json.sig`, `pubkey.txt` | CYW's own self-update (`test-feed` feature only; see `selfupdate`). |
//!
//! Verification is unchanged: SHA-256 against the release's `digest` and `SHA256SUMS`, and the minisign signature
//! with the catalog entry's key. The feed only replaces *where* releases and files come from (and, through its
//! catalog, which throwaway key is trusted for a test product). Official/CE separation is unchanged: CE packages
//! still come only from the verified CE index, never from a feed.
//!
//! Older debug-only variables still work: `PIKARA_CYW_TEST_CATALOG=<file>` (adds products) and
//! `PIKARA_CYW_TEST_RELEASES=<dir>` (`<owner>__<repo>.json`, drafts skipped).

use crate::catalog::Product;
use crate::github::GhRelease;
use std::path::{Path, PathBuf};

pub fn feed_dir() -> Option<PathBuf> {
    std::env::var_os("PIKARA_CYW_TEST_FEED").filter(|d| !d.is_empty()).map(PathBuf::from)
}

fn legacy_releases_dir() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        std::env::var_os("PIKARA_CYW_TEST_RELEASES").filter(|d| !d.is_empty()).map(PathBuf::from)
    } else {
        None
    }
}

/// Is any test feed active? (Shown as a warning: this CYW is not using the real catalog / GitHub.)
pub fn active() -> bool {
    feed_dir().is_some() || legacy_releases_dir().is_some()
}

/// Products of the feed: `(replace-or-add list)`.
pub fn catalog() -> Vec<Product> {
    let mut out = vec![];
    if cfg!(debug_assertions) {
        if let Some(p) = std::env::var_os("PIKARA_CYW_TEST_CATALOG").filter(|p| !p.is_empty()) {
            out.extend(serde_json::from_slice::<Vec<Product>>(&std::fs::read(&p).expect("PIKARA_CYW_TEST_CATALOG unreadable")).expect("PIKARA_CYW_TEST_CATALOG invalid"));
        }
    }
    if let Some(d) = feed_dir() {
        let f = d.join("catalog.json");
        if f.is_file() {
            out.extend(serde_json::from_slice::<Vec<Product>>(&std::fs::read(&f).expect("test feed catalog.json unreadable")).expect("test feed catalog.json invalid"));
        }
    }
    out
}

/// Merge feed products into the bundled catalog: same id (case-insensitive) replaces, new ids are added.
pub fn merge(mut bundled: Vec<Product>, feed: Vec<Product>) -> Vec<Product> {
    for p in feed {
        match bundled.iter_mut().find(|b| b.id.eq_ignore_ascii_case(&p.id)) {
            Some(b) => *b = p,
            None => bundled.push(p),
        }
    }
    bundled
}

/// Releases of `repo` from the feed, if the feed has them.
pub fn releases(repo: &str) -> Option<Vec<GhRelease>> {
    let name = format!("{}.json", repo.replace('/', "__"));
    if let Some(d) = feed_dir() {
        let f = d.join("releases").join(&name);
        if f.is_file() {
            let mut rs: Vec<GhRelease> = serde_json::from_slice(&std::fs::read(&f).ok()?).ok()?;
            for r in &mut rs {
                r.draft = false; // a release placed in a local feed is what the test wants to install
                for a in &mut r.assets {
                    a.browser_download_url = resolve(&d, &a.browser_download_url);
                }
            }
            return Some(rs);
        }
    }
    let d = legacy_releases_dir()?;
    let f = d.join(&name);
    let rs: Vec<GhRelease> = serde_json::from_slice(&std::fs::read(&f).ok()?).ok()?;
    Some(rs.into_iter().filter(|r| !r.draft).collect())
}

/// A relative asset path becomes a `file:` URL inside the feed; anything else is left alone.
fn resolve(dir: &Path, u: &str) -> String {
    if u.contains("://") || u.starts_with("file:") {
        return u.to_string();
    }
    url::Url::from_file_path(dir.join(u)).map(|x| x.to_string()).unwrap_or_else(|_| u.to_string())
}

/// A `file:` URL that points inside the feed (or the legacy test release folder). Anything else: `None`.
pub fn file_url(u: &str) -> Option<PathBuf> {
    let p = url::Url::parse(u).ok().filter(|x| x.scheme() == "file")?.to_file_path().ok()?;
    let p = std::fs::canonicalize(&p).ok()?;
    [feed_dir(), legacy_releases_dir()].into_iter().flatten().filter_map(|d| std::fs::canonicalize(d).ok()).any(|d| p.starts_with(&d)).then_some(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn feed_products_replace_bundled_ones_by_id_and_file_urls_stay_inside() {
        let bundled = crate::catalog::load();
        let mut studio = bundled.iter().find(|p| p.id == "PikaraScienceStudio").unwrap().clone();
        studio.id = "pikarasciencestudio".into();
        studio.minisign_public_key = Some("RWTEST".into());
        let n = bundled.len();
        let merged = merge(bundled, vec![studio]);
        assert_eq!(merged.len(), n, "replaced, not added");
        assert_eq!(merged.iter().find(|p| p.id.eq_ignore_ascii_case("PikaraScienceStudio")).unwrap().minisign_public_key.as_deref(), Some("RWTEST"));
        // without a feed, no file: URL is accepted
        if feed_dir().is_none() && legacy_releases_dir().is_none() {
            assert!(file_url("file:///C:/Windows/notepad.exe").is_none());
        }
        assert_eq!(resolve(Path::new("/x"), "https://github.com/a"), "https://github.com/a");
    }
}
