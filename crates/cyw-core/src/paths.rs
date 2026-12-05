use serde::Serialize;
use std::path::{Component, Path, PathBuf};

/// App identifier (tauri.conf.json `identifier`): the data folder name on every platform.
pub const IDENTIFIER: &str = "com.pikara.cyw";

/// All on-disk locations, resolved from the OS conventions (same as Tauri's path API).
/// Nothing here is hard-coded to a particular platform.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Paths {
    pub data: PathBuf,
    pub cache: PathBuf,
    pub downloads: PathBuf,
    pub apps: PathBuf,
    pub runtimes: PathBuf,
}

impl Paths {
    /// The same folders the GUI has always used (Tauri's app-local-data / app-cache dirs for
    /// `com.pikara.cyw`), resolved without Tauri so the CLI shares them.
    ///
    /// Debug builds, `test-feed` builds and any run with a test variable set (see [`test_mode`]) must use an
    /// isolated folder (`PIKARA_CYW_DATA_DIR`) and refuse to start on the user's real data folder.
    pub fn resolve() -> anyhow::Result<Self> {
        let real = real_dirs()?;
        let isolated = std::env::var_os("PIKARA_CYW_DATA_DIR").filter(|d| !d.is_empty()).map(PathBuf::from);
        // Debug builds only: integration tests name a FAKE "real" folder (in a temp folder) so they can check that a
        // run refuses it and never writes into it, without going near the user's real one. The real folder is
        // still refused as well.
        #[cfg(debug_assertions)]
        if let (Some(fake), Some(iso), Some(why)) = (std::env::var_os("PIKARA_CYW_TEST_REAL_DIR").filter(|d| !d.is_empty()), &isolated, test_mode()) {
            let fake = PathBuf::from(fake);
            guard(iso, &RealDirs { cache: fake.join("cache"), data: fake }, why)?;
        }
        Self::resolve_with(isolated, real, test_mode())
    }

    /// [`resolve`] with its inputs explicit (unit-tested without touching the real folders).
    pub fn resolve_with(isolated: Option<PathBuf>, real: RealDirs, test_mode: Option<&'static str>) -> anyhow::Result<Self> {
        // Tests (and only tests) can point CYW at an isolated, empty data folder so they never
        // read or modify the user's real installed apps, settings or downloads.
        if let Some(data) = isolated {
            if let Some(why) = test_mode {
                guard(&data, &real, why)?;
            }
            return Ok(Self { downloads: data.join("downloads"), apps: data.join("apps"), runtimes: data.join("runtimes"), cache: data.join("cache"), data });
        }
        if let Some(why) = test_mode {
            anyhow::bail!(
                "拒絕啟動：{why}必須使用獨立的測試資料夾（設定 PIKARA_CYW_DATA_DIR 為暫存資料夾），不可使用正式 CYW 資料 {}。\n\
                 Refusing to start: {why_en} must use an isolated data folder (set PIKARA_CYW_DATA_DIR to a temporary folder), never the real CYW data {}.",
                real.data.display(),
                real.data.display(),
                why_en = test_mode_en(why),
            );
        }
        let RealDirs { data, cache } = real;
        Ok(Self {
            downloads: data.join("downloads"),
            apps: data.join("apps"),
            runtimes: data.join("runtimes"),
            cache,
            data,
        })
    }

    /// A self-contained layout under `root` (unit tests).
    #[cfg(test)]
    pub fn for_test(root: &std::path::Path) -> Self {
        let data = root.to_path_buf();
        Self { downloads: data.join("downloads"), apps: data.join("apps"), runtimes: data.join("runtimes"), cache: data.join("cache"), data }
    }

    pub fn ensure(&self) -> std::io::Result<()> {
        for p in [&self.data, &self.cache, &self.downloads, &self.apps, &self.runtimes] {
            std::fs::create_dir_all(p)?;
        }
        Ok(())
    }

    pub fn settings_file(&self) -> PathBuf { self.data.join("settings.json") }
    pub fn installed_file(&self) -> PathBuf { self.data.join("installed.json") }
    pub fn jobs_file(&self) -> PathBuf { self.data.join("downloads.json") }
}

/// The user's real CYW folders (what a normal release build uses).
#[derive(Debug, Clone)]
pub struct RealDirs {
    pub data: PathBuf,
    pub cache: PathBuf,
}

pub fn real_dirs() -> anyhow::Result<RealDirs> {
    let data = dirs::data_local_dir().ok_or_else(|| anyhow::anyhow!("no local data directory"))?.join(IDENTIFIER);
    let mut cache = dirs::cache_dir().ok_or_else(|| anyhow::anyhow!("no cache directory"))?.join(IDENTIFIER);
    if cache == data {
        cache = data.join("cache");
    }
    Ok(RealDirs { data, cache })
}

/// Why this process counts as a test / development run, if it does: a debug build, a `test-feed` build, or a test
/// variable in the environment. Such a run must never use the real data folder.
pub fn test_mode() -> Option<&'static str> {
    if cfg!(test) {
        return Some("單元測試");
    }
    if cfg!(debug_assertions) {
        return Some("開發版（debug build）");
    }
    if cfg!(feature = "test-feed") {
        return Some("測試版（test-feed build）");
    }
    // Release build from here on. The test-feed variables (`…_FEED`, `…_RELEASES`, `…_CATALOG`) do nothing in a
    // release build (the `testfeed` module is compiled out) and their names must not appear in its binary (the `rc`
    // and `release` workflows fail on them), so only the generic marker is checked: a test script that runs a
    // release binary sets `PIKARA_CYW_TEST=1` to get the same refusal of the real folder.
    if std::env::var_os("PIKARA_CYW_TEST").is_some_and(|x| !x.is_empty()) {
        return Some("測試模式（測試環境變數）");
    }
    None
}

fn test_mode_en(why: &str) -> &'static str {
    match why {
        "單元測試" => "a unit test",
        "開發版（debug build）" => "a debug build",
        "測試版（test-feed build）" => "a test-feed build",
        _ => "a test run (test environment variable set)",
    }
}

/// Refuse an isolated data folder that is (or is inside, or contains) the real data or cache folder. Both sides are
/// made absolute, junctions / symlinks / 8.3 names are resolved through the deepest existing ancestor, and the
/// comparison ignores case on Windows.
pub fn guard(isolated: &Path, real: &RealDirs, why: &str) -> anyhow::Result<()> {
    let iso = normalize(isolated);
    for r in [&real.data, &real.cache] {
        let r = normalize(r);
        if overlaps(&iso, &r) {
            anyhow::bail!(
                "拒絕啟動：{why}的資料夾 {} 指向正式 CYW 資料 {}。請把 PIKARA_CYW_DATA_DIR 設為獨立的暫存資料夾。\n\
                 Refusing to start: the data folder of {} ({}) resolves to the real CYW data ({}). Point PIKARA_CYW_DATA_DIR at a separate temporary folder.",
                isolated.display(),
                r.display(),
                test_mode_en(why),
                isolated.display(),
                r.display(),
            );
        }
    }
    Ok(())
}

fn overlaps(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

/// Absolute, link-resolved, lexically clean form of `p` (case-folded on Windows). Works for paths that do not exist
/// yet: the deepest existing ancestor is canonicalized and the rest appended.
pub fn normalize(p: &Path) -> PathBuf {
    let abs = if p.is_absolute() { p.to_path_buf() } else { std::env::current_dir().map(|c| c.join(p)).unwrap_or_else(|_| p.to_path_buf()) };
    // lexical clean-up first (`a/../b`, `./`), so the existing-ancestor walk sees real components
    let mut clean = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                clean.pop();
            }
            other => clean.push(other.as_os_str()),
        }
    }
    let mut rest: Vec<std::ffi::OsString> = vec![];
    let mut base = clean.clone();
    let resolved = loop {
        if let Ok(c) = std::fs::canonicalize(&base) {
            break c;
        }
        match (base.file_name().map(|n| n.to_os_string()), base.parent().map(Path::to_path_buf)) {
            (Some(n), Some(parent)) => {
                rest.push(n);
                base = parent;
            }
            _ => break clean.clone(),
        }
    };
    let mut out = strip_verbatim(&resolved);
    for n in rest.into_iter().rev() {
        out.push(n);
    }
    if cfg!(windows) {
        PathBuf::from(out.to_string_lossy().to_lowercase())
    } else {
        out
    }
}

/// `\\?\C:\x` -> `C:\x`, `\\?\UNC\srv\share` -> `\\srv\share` (canonicalize returns verbatim paths on Windows).
fn strip_verbatim(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(r) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{r}"));
    }
    if let Some(r) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(r);
    }
    p.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cyw-guard-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// A stand-in for the real folders, inside a temp folder (the tests never touch the user's real data).
    fn fake_real(root: &Path) -> RealDirs {
        let data = root.join("AppData").join("Local").join(IDENTIFIER);
        std::fs::create_dir_all(&data).unwrap();
        RealDirs { cache: data.join("cache"), data }
    }

    #[test]
    fn test_mode_refuses_the_real_folder() {
        let root = tmp("real");
        let real = fake_real(&root);
        let why = Some("單元測試");
        // no isolated folder at all: refused (the real one would be used)
        let e = Paths::resolve_with(None, real.clone(), why).unwrap_err().to_string();
        assert!(e.contains("拒絕啟動") && e.contains("PIKARA_CYW_DATA_DIR"), "{e}");
        // the real folder itself, a sub-folder of it, a parent of it, other spellings of it
        let mut bad = vec![
            real.data.clone(),
            real.data.join("apps"),
            real.data.join("not-yet-created").join("x"),
            root.join("AppData").join("Local"),
            real.data.join("..").join(IDENTIFIER),
            real.data.join(".").join("cache"),
        ];
        if cfg!(windows) {
            bad.push(PathBuf::from(real.data.to_string_lossy().to_uppercase()));
            bad.push(PathBuf::from(format!("{}\\", real.data.display())));
            bad.push(PathBuf::from(real.data.to_string_lossy().replace('\\', "/")));
            bad.push(PathBuf::from(format!(r"\\?\{}", real.data.display())));
        }
        for b in &bad {
            let r = Paths::resolve_with(Some(b.clone()), real.clone(), why);
            assert!(r.is_err(), "must refuse {}", b.display());
        }
        // a separate folder is fine, and nothing was created by the checks
        let ok = Paths::resolve_with(Some(root.join("isolated")), real.clone(), why).unwrap();
        assert_eq!(ok.data, root.join("isolated"));
        assert!(!real.data.join("apps").exists() && !real.data.join("not-yet-created").exists());
        // a normal release run (no test mode) uses the real folder
        assert_eq!(Paths::resolve_with(None, real.clone(), None).unwrap().data, real.data);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_mode_refuses_a_link_to_the_real_folder() {
        let root = tmp("link");
        let real = fake_real(&root);
        let link = root.join("innocent-looking");
        #[cfg(windows)]
        let made = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(&link).arg(&real.data).output().map(|o| o.status.success()).unwrap_or(false);
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&real.data, &link).is_ok();
        assert!(made, "could not create the junction / symlink");
        for p in [link.clone(), link.join("apps"), link.join("new").join("deeper")] {
            assert!(Paths::resolve_with(Some(p.clone()), real.clone(), Some("單元測試")).is_err(), "must refuse {}", p.display());
        }
        #[cfg(windows)]
        let _ = std::fs::remove_dir(&link); // removes the junction only, never its target
        #[cfg(unix)]
        let _ = std::fs::remove_file(&link);
        assert!(real.data.is_dir(), "target untouched");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn unit_tests_always_count_as_test_mode() {
        assert!(test_mode().is_some());
    }
}
