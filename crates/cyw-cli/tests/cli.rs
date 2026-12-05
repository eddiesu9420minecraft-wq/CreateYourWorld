//! Integration tests: the real `cyw` binary, an isolated data folder (`PIKARA_CYW_DATA_DIR`) and a throwaway
//! PATH registry key (`PIKARA_CYW_ENV_KEY`), so the user's real installation is never touched.
//! Network tests (GitHub downloads) run when `CYW_NET_TESTS=1` (set in CI).

use std::path::PathBuf;
use std::process::{Command, Output};

#[path = "../../cyw-core/tests/fixtures/v013_types.rs"]
mod v013;

const CYW: &str = env!("CARGO_BIN_EXE_cyw");

struct Env {
    dir: PathBuf,
}

impl Env {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("cyw-it-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self { dir }
    }
    fn run(&self, args: &[&str]) -> Output {
        let o = Command::new(CYW)
            .args(args)
            .env("PIKARA_CYW_DATA_DIR", &self.dir)
            .env("PIKARA_CYW_ENV_KEY", format!(r"Software\PikaraCYWTest\It-{}", std::process::id()))
            .env("NO_COLOR", "1")
            .env("CYW_LANG", "en")
            .current_dir(&self.dir)
            .output()
            .unwrap();
        v013::check_files(&self.dir);
        o
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn s(b: &[u8]) -> String {
    String::from_utf8_lossy(b).to_string()
}

fn json(o: &Output) -> serde_json::Value {
    serde_json::from_slice(&o.stdout).unwrap_or_else(|e| panic!("not JSON ({e}):\n{}", s(&o.stdout)))
}

#[test]
fn version_and_help() {
    let e = Env::new("ver");
    let o = e.run(&["-V"]);
    assert!(o.status.success());
    assert_eq!(s(&o.stdout).trim(), format!("cyw {}", env!("CARGO_PKG_VERSION")));
    let h = e.run(&["-h"]);
    assert!(h.status.success());
    for cmd in ["download", "run", "update", "doctor", "plugin", "completions"] {
        assert!(s(&h.stdout).contains(cmd), "help mentions {cmd}");
    }
    // the helper's version probe used by self-update
    assert_eq!(s(&e.run(&["--pikara-version"]).stdout).trim(), env!("CARGO_PKG_VERSION"));
}

#[test]
fn generic_aliases_are_rejected_with_exit_3() {
    let e = Env::new("alias");
    for alias in ["studio", "pikarastudio", "pss"] {
        let o = e.run(&["--json", "download", alias]);
        assert_eq!(o.status.code(), Some(3), "{alias}: {}", s(&o.stdout));
        let j = json(&o);
        assert_eq!(j["ok"], false);
        assert!(j["error"].as_str().unwrap().contains(alias));
    }
}

#[test]
fn run_of_an_uninstalled_package_suggests_download_without_prompting() {
    let e = Env::new("run");
    for form in [&["--json", "run", "PikaraScienceStudio"][..], &["--json", "/run", "pikarasciencestudio"], &["--json", "-r", "PIKARASCIENCESTUDIO"]] {
        let o = e.run(form);
        assert_eq!(o.status.code(), Some(3), "{form:?}");
        let j = json(&o);
        assert_eq!(j["installed"], false);
        assert_eq!(j["hint"], "cyw download PikaraScienceStudio");
    }
}

#[test]
fn list_installed_is_empty_and_json() {
    let e = Env::new("list");
    let o = e.run(&["--json", "list", "installed"]);
    assert!(o.status.success());
    assert_eq!(json(&o)["installed"], serde_json::json!([]));
    let o = e.run(&["--json", "-m", "list", "installed"]);
    assert!(o.status.success());
}

#[test]
fn remove_needs_yes_without_a_terminal() {
    let e = Env::new("remove");
    let o = e.run(&["remove", "runX"]);
    assert_eq!(o.status.code(), Some(3), "not installed → 3: {}", s(&o.stderr));
}

#[test]
fn completions_for_three_shells() {
    let e = Env::new("comp");
    for sh in ["powershell", "bash", "zsh"] {
        let o = e.run(&["completions", sh]);
        assert!(o.status.success(), "{sh}");
        let out = s(&o.stdout);
        assert!(out.len() > 1000 && out.contains("cyw") && out.contains("download"), "{sh}");
    }
}

#[test]
fn usage_errors_exit_2() {
    let e = Env::new("usage");
    assert_eq!(e.run(&["no-such-command"]).status.code(), Some(2));
    assert_eq!(e.run(&["run"]).status.code(), Some(2));
}

#[test]
fn languages() {
    let e = Env::new("lang");
    let en = e.run(&["--lang", "en", "list", "installed"]);
    assert!(s(&en.stderr).contains("not installed"));
    let cn = e.run(&["--lang", "zh-CN", "list", "installed"]);
    assert!(s(&cn.stderr).contains("尚未安装"));
    let tw = e.run(&["--lang", "zh-TW", "list", "installed"]);
    assert!(s(&tw.stderr).contains("尚未安裝"));
}

#[test]
fn no_progress_animation_without_a_terminal() {
    // output of a non-TTY run must be plain lines: no carriage returns or ANSI escapes (SSH / CI logs)
    let e = Env::new("tty");
    let o = e.run(&["list", "installed"]);
    let all = s(&o.stderr) + &s(&o.stdout);
    assert!(!all.contains('\r') && !all.contains('\x1b'), "{all:?}");
}

fn net() -> bool {
    std::env::var("CYW_NET_TESTS").is_ok_and(|v| v == "1")
}

#[test]
fn network_install_run_exit_code_plugins_remove() {
    if !net() {
        eprintln!("skipped: set CYW_NET_TESTS=1");
        return;
    }
    let e = Env::new("net");
    // install (download + SHA-256 + GitHub digest + signature)
    let o = e.run(&["--json", "download", "runx"]);
    assert!(o.status.success(), "{}\n{}", s(&o.stdout), s(&o.stderr));
    let j = json(&o);
    assert_eq!(j["verification"]["signature"]["status"], "passed");
    // CLI tool: inherited stdio and exit code passthrough
    let v = e.run(&["run", "runX", "--", "--version"]);
    assert!(v.status.success());
    assert!(s(&v.stdout).contains("runxc "));
    let bad = e.run(&["/run", "runX", "--", "--no-such-flag"]);
    assert_eq!(bad.status.code(), Some(2), "runxc's own exit code");
    // arguments are never a shell string
    let inj = e.run(&["run", "runX", "--", "x.rux & echo INJECTED"]);
    assert!(!s(&inj.stdout).contains("INJECTED"));
    // plugins: dependency resolution, shared DB, dependents protected
    let p = e.run(&["--json", "-m", "runX", "download", "runX-Tutorial", "--", "install"]);
    assert!(p.status.success(), "{}", s(&p.stderr));
    let ids: Vec<String> = json(&p)["steps"].as_array().unwrap().iter().map(|x| x["id"].as_str().unwrap().to_string()).collect();
    assert_eq!(ids, vec!["runX-Examples", "runX-Tutorial"]);
    let down = e.run(&["-m", "runX", "download", "runX-Examples", "--version", "1.0.0", "--install"]);
    assert_eq!(down.status.code(), Some(1), "must not break runX-Tutorial");
    // remove keeps user data and needs --yes without a terminal
    assert_eq!(e.run(&["remove", "runX"]).status.code(), Some(2));
    assert!(e.run(&["--yes", "remove", "runX"]).status.success());
    assert_eq!(json(&e.run(&["--json", "list", "installed"]))["installed"], serde_json::json!([]));
}

#[test]
fn mode_switch_persists_and_keeps_other_settings() {
    let e = Env::new("mode");
    // a pre-existing setting and an installed CE + official record must survive switching
    std::fs::write(e.dir.join("settings.json"), r#"{"maxConcurrentDownloads":3,"keepPreviousVersions":2}"#).unwrap();
    let st = json(&e.run(&["--json", "mode", "status"]));
    assert_eq!(st["mode"], "official", "first launch defaults to official: {st}");
    let o = e.run(&["--json", "mode", "ce"]);
    assert!(o.status.success(), "{}", s(&o.stderr));
    assert_eq!(json(&o)["mode"], "ce");
    // a new process (as the GUI would) reads the same choice
    assert_eq!(json(&e.run(&["--json", "mode", "status"]))["mode"], "ce");
    let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(e.dir.join("settings.json")).unwrap()).unwrap();
    assert_eq!(saved["mode"], "ce");
    assert_eq!(saved["maxConcurrentDownloads"], 3);
    assert_eq!(saved["keepPreviousVersions"], 2);
    // CE mode without a verified CE index: listing says so instead of showing official software as community software
    let l = json(&e.run(&["--json", "list", "software"]));
    assert!(l["software"].as_array().unwrap().iter().all(|r| r["source"] == "ce"), "{l}");
    assert_eq!(json(&e.run(&["--json", "mode", "official"]))["mode"], "official");
    let l = json(&e.run(&["--json", "list", "software"]));
    assert!(l["software"].as_array().unwrap().iter().all(|r| r["source"] == "official"));
    // invalid mode is a usage error
    assert_eq!(e.run(&["mode", "community"]).status.code(), Some(2));
}

#[test]
fn legal_documents_can_be_read_but_never_accepted_from_the_cli() {
    let e = Env::new("legal");
    let l = json(&e.run(&["--json", "--yes", "legal"]));
    assert!(l["docs"].is_array());
    for d in l["docs"].as_array().unwrap() {
        assert_eq!(d["status"], "draft", "documents are drafts until the Owner approves them");
        let shown = e.run(&["--yes", "legal", d["doc"].as_str().unwrap()]);
        assert!(shown.status.success());
    }
    assert!(!e.dir.join("legal").join("consents.json").exists(), "no consent is ever recorded by the CLI, even with --yes");
}

#[test]
fn feedback_validates_the_product_and_never_uploads_without_an_interactive_confirmation() {
    let e = Env::new("feedback");
    for bad in ["EvilApp", "ce:alice/Hello", "https://evil.example", "runX;calc"] {
        assert_eq!(e.run(&["feedback", bad]).status.code(), Some(3), "{bad}");
    }
    // piped / non-interactive: refused even with --yes; nothing sent; the official link is offered
    let o = e.run(&["--json", "--yes", "feedback", "runx", "--terminal"]);
    assert_eq!(o.status.code(), Some(2), "{}", s(&o.stderr));
    let v = json(&o);
    assert_eq!(v["sent"], false);
    assert_eq!(v["product"], "runX");
    assert_eq!(v["link"], "https://github.com/eddiesu9420minecraft-wq/runX/issues");
    // an official product without a public repo yet resolves, but has no link
    let v = json(&e.run(&["--json", "feedback", "VeyraEngine", "--terminal"]));
    assert_eq!(v["product"], "VeyraEngine");
    assert!(v["link"].is_null());
}

#[test]
fn cyw_itself_is_only_updated_through_cyw_self() {
    let e = Env::new("selfsep");
    for args in [&["--json", "versions", "CreateYourWorld"][..], &["--json", "install", "CreateYourWorld@v0.2.0-alpha"], &["--json", "download", "create-your-world"],
        &["--json", "run", "cyw"], &["--json", "uninstall", "CreateYourWorld"], &["--json", "use", "CreateYourWorld@v0.1.3-alpha"]] {
        let o = e.run(args);
        assert!(!o.status.success(), "{args:?}");
        assert!(json(&o)["error"].as_str().unwrap().contains("cyw self"), "{args:?}: {}", s(&o.stdout));
    }
    // product listings never include CYW, and the product job store never holds its update
    let l = json(&e.run(&["--json", "list", "software"]));
    assert!(l["software"].as_array().unwrap().iter().all(|r| !r["package"].as_str().unwrap().to_ascii_lowercase().contains("createyourworld")));
    assert!(!e.dir.join("downloads.json").exists() || !std::fs::read_to_string(e.dir.join("downloads.json")).unwrap().contains("self-update"));
}

/// Recursive listing (path, size, modified time) of a folder.
fn snapshot(dir: &std::path::Path) -> Vec<(PathBuf, u64, Option<std::time::SystemTime>)> {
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

/// The debug `cyw` refuses every run that would use the real CYW data, and a run with an isolated folder creates
/// nothing in it. The "real" folder here is a FAKE one in a temp folder (`PIKARA_CYW_TEST_REAL_DIR`, debug builds
/// only); the user's real folder is never used.
#[test]
fn debug_cyw_refuses_the_real_data_folder_and_never_writes_to_it() {
    let root = std::env::temp_dir().join(format!("cyw-it-realguard-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let fake = root.join("LocalAppData").join("com.pikara.cyw");
    std::fs::create_dir_all(fake.join("apps").join("runx").join("v0.1.0-alpha")).unwrap();
    std::fs::write(fake.join("installed.json"), br#"{"apps":{}}"#).unwrap();
    std::fs::write(fake.join("settings.json"), br#"{"channels":{"runx":"alpha"}}"#).unwrap();
    let mut before = snapshot(&root.join("LocalAppData"));
    loop {
        // settle: NTFS may update a folder's time shortly after the files in it were written
        std::thread::sleep(std::time::Duration::from_millis(300));
        let now = snapshot(&root.join("LocalAppData"));
        if now == before {
            break;
        }
        before = now;
    }
    let run = |data: Option<&std::path::Path>, args: &[&str]| {
        let mut c = Command::new(CYW);
        c.args(args)
            .env("PIKARA_CYW_TEST_REAL_DIR", &fake)
            .env("PIKARA_CYW_ENV_KEY", format!(r"Software\PikaraCYWTest\Guard-{}", std::process::id()))
            .env("NO_COLOR", "1")
            .env("CYW_LANG", "en")
            .env_remove("PIKARA_CYW_DATA_DIR")
            .current_dir(&root);
        if let Some(d) = data {
            c.env("PIKARA_CYW_DATA_DIR", d);
        }
        c.output().unwrap()
    };
    let text = |o: &Output| format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));

    // no isolated folder: a debug build refuses before touching anything
    let o = run(None, &["--json", "list", "installed"]);
    assert!(!o.status.success() && text(&o).contains("PIKARA_CYW_DATA_DIR"), "{}", text(&o));
    // the real folder itself, inside it, other spellings of it, a junction to it
    let mut bad = vec![fake.clone(), fake.join("apps"), fake.join("x").join(".."), root.join("LocalAppData")];
    if cfg!(windows) {
        bad.push(PathBuf::from(fake.to_string_lossy().to_uppercase()));
        let link = root.join("link");
        let made = Command::new("cmd").args(["/C", "mklink", "/J"]).arg(&link).arg(&fake).output().map(|o| o.status.success()).unwrap_or(false);
        assert!(made, "junction");
        bad.push(link.clone());
        bad.push(link.join("sub"));
    }
    for b in &bad {
        let o = run(Some(b), &["--json", "list", "installed"]);
        assert!(!o.status.success() && text(&o).contains("Refusing to start"), "{}: {}", b.display(), text(&o));
    }
    // an isolated folder works, and writes only there
    let iso = root.join("isolated");
    for args in [&["--json", "list", "installed"][..], &["--json", "mode", "ce"], &["--json", "mode", "official"]] {
        let o = run(Some(&iso), args);
        assert!(o.status.success(), "{args:?}: {}", text(&o));
    }
    v013::check_files(&iso);
    if cfg!(windows) {
        let _ = std::fs::remove_dir(root.join("link")); // the junction only, never its target
    }
    assert_eq!(snapshot(&root.join("LocalAppData")), before, "nothing created or changed in the (fake) real folder");
    let _ = std::fs::remove_dir_all(&root);
}
