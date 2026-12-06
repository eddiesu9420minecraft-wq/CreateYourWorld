//! Installing, launching and removing app versions.
//!
//! A **product** (`InstalledApp`) has any number of installed **versions** (`InstalledVersion`), side by side,
//! from any release channel. One of them is the product's *default* version (the JSON field keeps its historical
//! name `current`, so earlier CYW builds still read the file); `cyw run P` and the GUI's "Open" start it, while
//! `cyw run P@tag` starts any other installed version.
//!
//! Layout: `<apps>/<product-id>/<tag>/…`. Each version lives in its own directory, so an
//! update never touches (or overwrites) another version. Work happens in a staging directory
//! that is only renamed into place once everything succeeded; any failure deletes the
//! staging directory and leaves the previous install exactly as it was.

use crate::archive;
use crate::github::Channel;
use crate::platform::SelectedAsset;
use crate::util::{now_secs, sanitize_component};
use crate::verify::VerifyReport;
use anyhow::{anyhow, bail, Context};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum InstallKind {
    /// A single executable that runs in place (Windows `.exe`).
    #[default]
    Portable,
    /// NSIS installer, run silently into the CYW-managed directory.
    Nsis,
    /// macOS disk image containing an `.app` bundle.
    Dmg,
    /// macOS `.app.tar.gz` (Tauri updater bundle).
    AppTar,
    /// Linux AppImage.
    AppImage,
    /// Generic `.zip` / `.tar.gz`.
    Archive,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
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
    /// Release channel of this version. Older records have none; `versions::migrate` fills it from the tag.
    #[serde(default)]
    pub channel: Option<Channel>,
    #[serde(default)]
    pub published_at: Option<String>,
    /// Changelog (release notes) captured at install, so it can be shown offline. Capped in size.
    #[serde(default)]
    pub notes: Option<String>,
    /// Installed on purpose (`cyw install P@tag`, "install this version"): never removed by automatic
    /// retention after an update. Versions installed by an update are subject to `keepPreviousVersions`.
    #[serde(default)]
    pub keep: bool,
    /// Data compatibility class (`schema:N` declared by the release, else derived from SemVer). Versions of
    /// different classes must not open the same data directory (see `dataguard`).
    #[serde(default)]
    pub data_compat: Option<String>,
    /// Shared-store blobs (SHA-256) this version's directory links to (see `shared`).
    #[serde(default)]
    pub shared: Vec<String>,
    /// The version passed its acceptance check (started through CYW and still running a few seconds later; see
    /// `launch::accept`). Products with `acceptBeforePrune` remove expired versions only after that.
    #[serde(default)]
    pub accepted: bool,
    /// Companion files installed with this version (see `companion`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub companions: Vec<crate::companion::InstalledCompanion>,
}

impl InstalledVersion {
    pub fn channel(&self) -> Channel {
        self.channel.unwrap_or_else(|| crate::github::classify_tag(&self.tag, false))
    }

    pub fn compat(&self) -> String {
        self.data_compat.clone().unwrap_or_else(|| crate::versions::derive_compat(&self.tag, None))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InstalledApp {
    pub product_id: String,
    /// The default launch version (tag). Historical field name, kept for compatibility.
    pub current: String,
    /// The user chose the default explicitly (`cyw use`, "set as default", rollback): updates install alongside
    /// and do not move the default.
    #[serde(default)]
    pub default_pinned: bool,
    /// Newest first.
    pub versions: Vec<InstalledVersion>,
    /// Command-line tool: the user asked CYW to keep its binary on PATH (see `cli_path`).
    #[serde(default)]
    pub on_path: bool,
    /// Where this app came from; fixed at install. Updates and verification use only this source.
    #[serde(default)]
    pub source: crate::source::Source,
}

impl InstalledApp {
    pub fn current_version(&self) -> Option<&InstalledVersion> {
        self.versions.iter().find(|v| v.tag == self.current)
    }

    /// An installed version by tag (`v0.3.4`, `0.3.4`, case-insensitive).
    pub fn version(&self, tag: &str) -> Option<&InstalledVersion> {
        self.versions.iter().find(|v| crate::versions::tags_equal(&v.tag, tag))
    }
}

/// Current layout of installed.json: 2 = multi-version (per-version channel, keep, data class).
pub const DB_SCHEMA: u32 = 2;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InstalledDb {
    /// 0/absent = written by CYW before multi-version support; migrated in place by `versions::migrate`.
    #[serde(default)]
    pub schema: u32,
    #[serde(default)]
    pub apps: BTreeMap<String, InstalledApp>,
    /// Entries this version could not parse, kept verbatim and written back unchanged (see `statefile`).
    #[serde(skip)]
    pub opaque: BTreeMap<String, serde_json::Value>,
    /// Unknown top-level fields, kept as they are.
    #[serde(skip)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

pub fn product_dir(apps_root: &Path, product_id: &str) -> PathBuf {
    apps_root.join(crate::source::fs_key(product_id))
}

/// Install `file` (already downloaded and verified) as version `tag` of `product_id`.
pub fn install(apps_root: &Path, product_id: &str, tag: &str, asset: &SelectedAsset, file: &Path) -> anyhow::Result<(PathBuf, PathBuf)> {
    let pdir = product_dir(apps_root, product_id);
    fs::create_dir_all(&pdir)?;
    let final_dir = pdir.join(sanitize_component(tag));

    if asset.kind == InstallKind::Nsis {
        return install_nsis(&final_dir, asset, file);
    }

    let staging = pdir.join(format!(".staging-{}-{}", sanitize_component(tag), now_secs()));
    if staging.exists() {
        fs::remove_dir_all(&staging)?;
    }
    fs::create_dir_all(&staging)?;
    let result = (|| -> anyhow::Result<PathBuf> {
        let rel_launch = populate(&staging, asset, file)?;
        commit_dir(&staging, &final_dir)?;
        Ok(final_dir.join(rel_launch))
    })();
    match result {
        Ok(launch) => Ok((final_dir, launch)),
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            Err(e)
        }
    }
}

/// Fill `staging` and return the launch target relative to it.
fn populate(staging: &Path, asset: &SelectedAsset, file: &Path) -> anyhow::Result<PathBuf> {
    let file_name = sanitize_component(&asset.name);
    match asset.kind {
        InstallKind::Portable | InstallKind::AppImage => {
            let dst = staging.join(&file_name);
            fs::copy(file, &dst).context("複製程式檔失敗")?;
            make_executable(&dst)?;
            Ok(PathBuf::from(file_name))
        }
        InstallKind::AppTar => {
            archive::extract_tar_gz(file, staging)?;
            find_app_bundle(staging).map(|p| rel(staging, &p)).ok_or_else(|| anyhow!("封存檔中找不到 .app"))
        }
        InstallKind::Archive => {
            archive::extract_any(file, &asset.name, staging)?;
            let target = match &asset.launch {
                Some(name) => {
                    // a folder named like the program (`runxc/` holding `runxc`) is not the program
                    let direct = staging.join(name);
                    if is_launchable(&direct) { Some(direct) } else { find_named(staging, name, 5) }
                }
                None => find_executable(staging, 4),
            };
            let target = target.ok_or_else(|| anyhow!("封存檔中找不到可執行的程式"))?;
            make_executable(&target)?;
            Ok(rel(staging, &target))
        }
        InstallKind::Dmg => install_dmg(staging, file),
        InstallKind::Nsis => unreachable!(),
    }
}

fn rel(root: &Path, p: &Path) -> PathBuf {
    p.strip_prefix(root).map(Path::to_path_buf).unwrap_or_else(|_| p.to_path_buf())
}

/// Atomically move `staging` into `final_dir`, keeping the old content until the swap succeeded.
fn commit_dir(staging: &Path, final_dir: &Path) -> anyhow::Result<()> {
    if final_dir.exists() {
        let backup = final_dir.with_file_name(format!(
            ".replaced-{}-{}",
            final_dir.file_name().unwrap_or_default().to_string_lossy(),
            now_secs()
        ));
        fs::rename(final_dir, &backup).context("無法取代既有版本（程式可能仍在執行）")?;
        if let Err(e) = fs::rename(staging, final_dir) {
            let _ = fs::rename(&backup, final_dir);
            return Err(e).context("無法完成安裝");
        }
        let _ = fs::remove_dir_all(&backup);
    } else {
        fs::rename(staging, final_dir).context("無法完成安裝")?;
    }
    Ok(())
}

#[cfg(windows)]
fn install_nsis(final_dir: &Path, asset: &SelectedAsset, file: &Path) -> anyhow::Result<(PathBuf, PathBuf)> {
    use std::os::windows::process::CommandExt;
    if final_dir.exists() {
        bail!("此版本已安裝；請先解除安裝再重新安裝");
    }
    fs::create_dir_all(final_dir)?;
    // NSIS requires `/D=` to be last and unquoted, even when the path has spaces. It must be a plain Windows path
    // (backslashes): Tauri's installer does not accept `D:/x/y` and silently falls back to the product's previous
    // install location — another copy of the software, outside CYW (found with RunLlama).
    let status = Command::new(file)
        .arg("/S")
        .raw_arg(format!("/D={}", nsis_path(final_dir)))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .context("無法執行安裝程式")?;
    let found = asset
        .launch
        .as_ref()
        .and_then(|n| find_named(final_dir, n, 3))
        .or_else(|| find_executable(final_dir, 2));
    match (status.success(), found) {
        (true, Some(launch)) => Ok((final_dir.to_path_buf(), launch)),
        (ok, _) => {
            let _ = uninstall_dir(final_dir, InstallKind::Nsis);
            if ok {
                bail!("安裝程式完成，但 {} 中找不到主程式（安裝程式可能沒有使用 CYW 指定的資料夾）", final_dir.display())
            } else {
                bail!("安裝程式失敗（結束代碼 {:?}）", status.code())
            }
        }
    }
}

#[cfg(not(windows))]
fn install_nsis(_: &Path, _: &SelectedAsset, _: &Path) -> anyhow::Result<(PathBuf, PathBuf)> {
    bail!("NSIS 安裝程式只能在 Windows 上執行")
}

#[cfg(target_os = "macos")]
fn install_dmg(staging: &Path, file: &Path) -> anyhow::Result<PathBuf> {
    let mount = std::env::temp_dir().join(format!("cyw-dmg-{}", now_secs()));
    fs::create_dir_all(&mount)?;
    let out = crate::util::hidden_command("hdiutil")
        .args(["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint"])
        .arg(&mount)
        .arg(file)
        .output()
        .context("無法執行 hdiutil")?;
    if !out.status.success() {
        bail!("無法掛載 DMG：{}", String::from_utf8_lossy(&out.stderr).trim());
    }
    let result = (|| -> anyhow::Result<PathBuf> {
        let app = fs::read_dir(&mount)?
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .find(|p| p.extension().is_some_and(|x| x == "app"))
            .ok_or_else(|| anyhow!("DMG 中找不到 .app"))?;
        let name = app.file_name().unwrap().to_owned();
        let st = crate::util::hidden_command("ditto").arg(&app).arg(staging.join(&name)).status()?;
        if !st.success() {
            bail!("複製 .app 失敗");
        }
        Ok(PathBuf::from(name))
    })();
    let _ = crate::util::hidden_command("hdiutil").args(["detach", "-quiet"]).arg(&mount).status();
    let _ = fs::remove_dir(&mount);
    result
}

#[cfg(not(target_os = "macos"))]
fn install_dmg(_: &Path, _: &Path) -> anyhow::Result<PathBuf> {
    bail!("DMG 只能在 macOS 上安裝")
}

fn make_executable(_p: &Path) -> anyhow::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if _p.is_file() {
            fs::set_permissions(_p, fs::Permissions::from_mode(0o755))?;
        }
    }
    Ok(())
}

fn find_app_bundle(root: &Path) -> Option<PathBuf> {
    walk(root, 2).into_iter().find(|p| p.is_dir() && p.extension().is_some_and(|x| x == "app"))
}

fn find_named(root: &Path, name: &str, depth: usize) -> Option<PathBuf> {
    let base = Path::new(name).file_name()?.to_owned();
    walk(root, depth).into_iter().find(|p| p.file_name() == Some(base.as_os_str()) && is_launchable(p))
}

/// A file, or a macOS `.app` bundle; never a plain directory.
fn is_launchable(p: &Path) -> bool {
    p.is_file() || (p.is_dir() && p.extension().is_some_and(|x| x == "app"))
}

fn find_executable(root: &Path, depth: usize) -> Option<PathBuf> {
    let items = walk(root, depth);
    if cfg!(windows) {
        items.into_iter().find(|p| {
            let n = p.file_name().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
            n.ends_with(".exe") && !n.starts_with("uninst") && !n.contains("setup")
        })
    } else if cfg!(target_os = "macos") {
        items.into_iter().find(|p| p.is_dir() && p.extension().is_some_and(|x| x == "app"))
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            return items.into_iter().find(|p| {
                p.is_file() && fs::metadata(p).map(|m| m.permissions().mode() & 0o111 != 0).unwrap_or(false)
            });
        }
        #[allow(unreachable_code)]
        None
    }
}

/// Breadth-first listing up to `depth` levels (does not descend into `.app` bundles).
fn walk(root: &Path, depth: usize) -> Vec<PathBuf> {
    let mut out = vec![];
    let mut level = vec![root.to_path_buf()];
    for _ in 0..depth {
        let mut next = vec![];
        for dir in level {
            let Ok(rd) = fs::read_dir(&dir) else { continue };
            let mut entries: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).collect();
            entries.sort();
            for p in entries {
                if p.is_dir() && !p.extension().is_some_and(|x| x == "app") {
                    next.push(p.clone());
                }
                out.push(p);
            }
        }
        level = next;
    }
    out
}

/// Remove one installed version directory (running its uninstaller first for NSIS installs).
pub fn uninstall_dir(dir: &Path, kind: InstallKind) -> anyhow::Result<()> {
    #[cfg(windows)]
    if kind == InstallKind::Nsis {
        use std::os::windows::process::CommandExt;
        let un = dir.join("uninstall.exe");
        // Several versions of one NSIS product live side by side, but Windows keeps one "Apps & features" entry
        // (and one set of shortcuts) per product, pointing at the version installed last. An older version's
        // uninstaller deletes that entry unconditionally, so the uninstaller only runs for the version the entry
        // points at; any other version is just its folder (the entry and shortcuts belong to the newer one).
        if un.exists() && nsis_registered(dir) {
            // `_?=` makes the NSIS uninstaller run in place and wait until it finishes.
            let _ = Command::new(&un)
                .arg("/S")
                .raw_arg(format!("_?={}", nsis_path(dir)))
                .stdin(Stdio::null())
                .status();
        }
    }
    let _ = kind;
    if dir.exists() {
        fs::remove_dir_all(dir).with_context(|| format!("無法刪除 {}（程式可能仍在執行）", dir.display()))?;
    }
    Ok(())
}

/// Does an "Apps & features" entry (current user or machine) belong to the NSIS install in `dir`?
#[cfg(windows)]
pub fn nsis_registered(dir: &Path) -> bool {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::RegKey;
    const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
    let want = normalize_dir(&dir.to_string_lossy());
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let Ok(root) = RegKey::predef(hive).open_subkey_with_flags(UNINSTALL, KEY_READ) else { continue };
        for name in root.enum_keys().flatten() {
            let Ok(k) = root.open_subkey_with_flags(&name, KEY_READ) else { continue };
            let loc: String = k.get_value("InstallLocation").unwrap_or_default();
            let un: String = k.get_value("UninstallString").unwrap_or_default();
            if entry_points_at(&loc, &un, &want) {
                return true;
            }
        }
    }
    false
}

/// A folder as NSIS command-line arguments (`/D=`, `_?=`) need it: backslashes only, no `\\?\` prefix, no
/// trailing separator.
#[cfg_attr(not(windows), allow(dead_code))]
fn nsis_path(dir: &Path) -> String {
    let s = dir.to_string_lossy().replace('/', r"\");
    let s = s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s);
    let t = s.trim_end_matches('\\');
    if t.ends_with(':') { format!(r"{t}\") } else { t.to_string() }
}

/// Lower-case, `\` separators, no surrounding quotes, no trailing separator.
#[cfg_attr(not(windows), allow(dead_code))]
fn normalize_dir(s: &str) -> String {
    s.trim().trim_matches('"').replace('/', r"\").trim_end_matches('\\').to_lowercase()
}

/// An uninstall entry points at `want` (normalized) when its install location is that folder, or its uninstall
/// command runs `<want>\uninstall.exe`.
#[cfg_attr(not(windows), allow(dead_code))]
fn entry_points_at(location: &str, uninstall: &str, want: &str) -> bool {
    if want.is_empty() {
        return false;
    }
    if !location.trim().is_empty() && normalize_dir(location) == want {
        return true;
    }
    let cmd = uninstall.trim();
    let exe = match cmd.strip_prefix('"') {
        Some(rest) => rest.split('"').next().unwrap_or(""),
        None => cmd.split(" /").next().unwrap_or(cmd),
    };
    normalize_dir(exe).rsplit_once('\\').is_some_and(|(parent, _)| parent == want)
}

pub fn launch(path: &Path) -> anyhow::Result<()> {
    if !path.exists() {
        bail!("找不到程式檔：{}", path.display());
    }
    #[cfg(target_os = "macos")]
    if path.extension().is_some_and(|x| x == "app") {
        Command::new("open").arg(path).spawn().context("無法啟動應用程式")?;
        return Ok(());
    }
    let mut cmd = Command::new(path);
    if let Some(dir) = path.parent() {
        cmd.current_dir(dir);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn().context("無法啟動應用程式")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nsis_paths_use_backslashes() {
        assert_eq!(nsis_path(Path::new("D:/t/cyw data/apps/RunLlama/v0.2.0-alpha")), r"D:\t\cyw data\apps\RunLlama\v0.2.0-alpha");
        assert_eq!(nsis_path(Path::new(r"C:\Users\a\AppData\Local\com.pikara.cyw\apps\RunLlama\v0.2.0-alpha\")), r"C:\Users\a\AppData\Local\com.pikara.cyw\apps\RunLlama\v0.2.0-alpha");
        assert_eq!(nsis_path(Path::new(r"\\?\D:\x\y")), r"D:\x\y");
        assert_eq!(nsis_path(Path::new("D:/")), r"D:\");
    }

    #[test]
    fn uninstall_entry_matching() {
        let want = normalize_dir(r"C:\Users\a\AppData\Local\CYW\apps\RunLlama\v0.2.0-alpha\");
        assert!(entry_points_at("", r#""C:\Users\a\AppData\Local\CYW\apps\RunLlama\v0.2.0-alpha\uninstall.exe""#, &want));
        assert!(entry_points_at(r"c:/users/a/appdata/local/cyw/apps/runllama/v0.2.0-alpha", "", &want));
        assert!(entry_points_at("", r"C:\Users\a\AppData\Local\CYW\apps\RunLlama\v0.2.0-alpha\uninstall.exe /S", &want));
        // the entry of a newer version, or of a copy installed outside CYW, is not this version's
        assert!(!entry_points_at("", r#""C:\Users\a\AppData\Local\CYW\apps\RunLlama\v0.3.0-alpha\uninstall.exe""#, &want));
        assert!(!entry_points_at(r"C:\Users\a\AppData\Local\RunLlama", r#""C:\Users\a\AppData\Local\RunLlama\uninstall.exe""#, &want));
        // a sibling folder whose name starts the same is another folder
        assert!(!entry_points_at("", r#""C:\Users\a\AppData\Local\CYW\apps\RunLlama\v0.2.0-alpha2\uninstall.exe""#, &want));
        assert!(!entry_points_at("", "", ""));
    }

    #[test]
    fn portable_install_and_failed_update_keeps_old() {
        let root = std::env::temp_dir().join(format!("cyw-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let src = root.join("App.exe");
        fs::write(&src, b"v1").unwrap();
        let asset = SelectedAsset { name: "App.exe".into(), size: 2, url: String::new(), digest: None, kind: InstallKind::Portable, launch: None };
        let (dir, launch) = install(&root.join("apps"), "demo", "v1.0.0", &asset, &src).unwrap();
        assert_eq!(fs::read(&launch).unwrap(), b"v1");

        // A broken archive must fail and leave v1 untouched with no staging leftovers.
        let bad = root.join("bad.zip");
        fs::write(&bad, b"not a zip").unwrap();
        let bad_asset = SelectedAsset { name: "bad.zip".into(), kind: InstallKind::Archive, ..asset.clone() };
        assert!(install(&root.join("apps"), "demo", "v2.0.0", &bad_asset, &bad).is_err());
        assert!(launch.exists());
        let leftovers: Vec<_> = fs::read_dir(dir.parent().unwrap()).unwrap().filter_map(|e| e.ok()).collect();
        assert_eq!(leftovers.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn launch_name_never_resolves_to_a_folder_of_the_same_name() {
        let root = std::env::temp_dir().join(format!("cyw-test-dirname-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("tool")).unwrap();
        fs::write(root.join("tool").join("tool"), b"bin").unwrap();
        assert!(!is_launchable(&root.join("tool")));
        assert_eq!(find_named(&root, "tool", 5), Some(root.join("tool").join("tool")));
        let _ = fs::remove_dir_all(&root);
    }
}
