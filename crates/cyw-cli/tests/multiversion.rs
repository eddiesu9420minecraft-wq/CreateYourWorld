//! Multi-version end to end: the real `cyw` binary installs, switches, rolls back, launches and uninstalls
//! versions of a throwaway product whose signed releases sit in a local folder.
//!
//! * Isolation: `PIKARA_CYW_DATA_DIR` (empty temp folder) and `PIKARA_CYW_ENV_KEY` (throwaway PATH key) — the
//!   user's real CYW data, PATH and apps are never touched. Nothing is published or downloaded from the network.
//! * The local release folder is a **debug-build-only** override (`PIKARA_CYW_TEST_CATALOG`,
//!   `PIKARA_CYW_TEST_RELEASES`); release builds compile it out.
//! * The "app" is a tiny native program compiled here with `rustc`, so a real process is started on every OS.
//! * Every archive is signed with a throwaway minisign key; SHA-256 (GitHub digest + SHA256SUMS) and the signature
//!   are checked for each version separately, and a tampered version is refused.

use base64::Engine;
use blake2::Blake2b512;
use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::OnceLock;

const CYW: &str = env!("CARGO_BIN_EXE_cyw");
const PRODUCT: &str = "CywTestApp";
const SHARE_MIN: usize = 256 * 1024;
const EXE: &str = if cfg!(windows) { "cywfix.exe" } else { "cywfix" };

const FIXTURE_SRC: &str = r#"
use std::io::Write;
fn main() {
    let exe = std::env::current_exe().unwrap();
    let ver = std::fs::read_to_string(exe.with_file_name("version.txt")).unwrap_or_default();
    let g = |k: &str| std::env::var(k).unwrap_or_default();
    let args: Vec<String> = std::env::args().skip(1).collect();
    println!("CYWFIX	version={}	profile={}	channel={}	data={}	models={}	args={}", ver.trim(), g("PIKARA_CYW_DATA_PROFILE"), g("PIKARA_CYW_CHANNEL"), g("CYW_FIXTURE_DATA"), g("PIKARA_SHARED_MODELS_DIR"), args.join("|"));
    let d = g("CYW_FIXTURE_DATA");
    if !d.is_empty() {
        std::fs::create_dir_all(&d).unwrap();
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(std::path::Path::new(&d).join("opened-by.txt")).unwrap();
        writeln!(f, "{}", ver.trim()).unwrap();
    }
    if let Some(c) = args.iter().find_map(|a| a.strip_prefix("exit=")) {
        std::process::exit(c.parse().unwrap());
    }
}
"#;

/// The fixture program, compiled once per test binary.
fn fixture_exe() -> &'static PathBuf {
    static EXE_PATH: OnceLock<PathBuf> = OnceLock::new();
    EXE_PATH.get_or_init(|| {
        let dir = std::env::temp_dir().join(format!("cyw-mv-fixture-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("cywfix.rs");
        std::fs::write(&src, FIXTURE_SRC).unwrap();
        let out = dir.join(EXE);
        let rustc = std::env::var("RUSTC").unwrap_or_else(|_| "rustc".into());
        let st = Command::new(rustc).args(["--edition", "2021", "-O"]).arg(&src).arg("-o").arg(&out).status().expect("rustc");
        assert!(st.success(), "compiling the fixture app failed");
        out
    })
}

struct Key {
    sk: SigningKey,
    id: [u8; 8],
}

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(b)
}

impl Key {
    fn new(seed: u8) -> Self {
        Self { sk: SigningKey::from_bytes(&[seed; 32]), id: [seed, 9, 8, 7, 6, 5, 4, 3] }
    }
    fn public(&self) -> String {
        let mut b = b"Ed".to_vec();
        b.extend_from_slice(&self.id);
        b.extend_from_slice(self.sk.verifying_key().as_bytes());
        b64(&b)
    }
    /// minisign prehashed (`ED`) signature, as `minisign -S` writes it.
    fn sign(&self, data: &[u8]) -> String {
        let sig = self.sk.sign(&Blake2b512::digest(data)).to_bytes();
        let mut bin = b"ED".to_vec();
        bin.extend_from_slice(&self.id);
        bin.extend_from_slice(&sig);
        let tc = "timestamp:0\tfile:test";
        let mut g = sig.to_vec();
        g.extend_from_slice(tc.as_bytes());
        let gsig = self.sk.sign(&g).to_bytes();
        format!("untrusted comment: test key\n{}\ntrusted comment: {tc}\n{}\n", b64(&bin), b64(&gsig))
    }
}

fn sha256(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}

fn file_url(p: &Path) -> String {
    url::Url::from_file_path(p).unwrap().to_string()
}

/// Build `<root>/catalog.json` and `<root>/releases/` for `releases` = (tag, prerelease, notes, tamper).
fn make_releases(root: &Path, releases: &[(&str, bool, &str, bool)]) -> (PathBuf, PathBuf) {
    let key = Key::new(0x5A);
    let rel_dir = root.join("releases");
    std::fs::create_dir_all(&rel_dir).unwrap();
    let exe_bytes = std::fs::read(fixture_exe()).unwrap();
    // the same large "model" in every version: the shared store keeps it once
    let model: Vec<u8> = (0..SHARE_MIN + 1000).map(|i| (i * 7 % 251) as u8).collect();
    let mut list = vec![];
    for (tag, pre, notes, tamper) in releases {
        let name = format!("cywfix-{tag}-test.zip");
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut z = zip::ZipWriter::new(&mut buf);
            let exe_opts: zip::write::SimpleFileOptions = zip::write::SimpleFileOptions::default().unix_permissions(0o755);
            let opts: zip::write::SimpleFileOptions = zip::write::SimpleFileOptions::default();
            z.start_file(format!("cywfix/{EXE}"), exe_opts).unwrap();
            z.write_all(&exe_bytes).unwrap();
            z.start_file("cywfix/version.txt", opts).unwrap();
            z.write_all(tag.trim_start_matches('v').as_bytes()).unwrap();
            z.start_file("cywfix/models/voice.bin", opts).unwrap();
            z.write_all(&model).unwrap();
            z.finish().unwrap();
        }
        let bytes = buf.into_inner();
        let sig = key.sign(&bytes);
        let mut served = bytes.clone();
        if *tamper {
            // flip one byte after signing: SHA-256 and signature must both catch it
            let n = served.len() / 2;
            served[n] ^= 0xff;
        }
        let d = rel_dir.join(tag);
        std::fs::create_dir_all(&d).unwrap();
        let asset = d.join(&name);
        std::fs::write(&asset, &served).unwrap();
        std::fs::write(d.join(format!("{name}.sig")), &sig).unwrap();
        std::fs::write(d.join("SHA256SUMS"), format!("{}  {name}\n", sha256(&bytes))).unwrap();
        list.push(serde_json::json!({
            "tag_name": tag, "name": format!("CywTestApp {tag}"), "prerelease": pre, "draft": false,
            "published_at": "2026-11-29T00:00:00Z", "html_url": format!("https://github.com/pikara-test/CywTestApp/releases/tag/{tag}"),
            "body": notes,
            "assets": [
                {"name": name, "size": served.len(), "browser_download_url": file_url(&asset), "digest": format!("sha256:{}", sha256(&bytes))},
                {"name": format!("{name}.sig"), "size": sig.len(), "browser_download_url": file_url(&d.join(format!("{name}.sig")))},
                {"name": "SHA256SUMS", "size": 1, "browser_download_url": file_url(&d.join("SHA256SUMS"))}
            ]
        }));
    }
    std::fs::write(rel_dir.join("pikara-test__CywTestApp.json"), serde_json::to_vec_pretty(&list).unwrap()).unwrap();
    let os = std::env::consts::OS;
    let rule = serde_json::json!([{ "pattern": "^cywfix-.*-test\\.zip$", "kind": "archive", "launch": EXE }]);
    let catalog = serde_json::json!([{
        "id": PRODUCT, "name": "CYW Test App", "tagline": "multi-version fixture", "description": "throwaway test product",
        "repo": "pikara-test/CywTestApp",
        "assets": { format!("{os}-x86_64"): rule, format!("{os}-aarch64"): rule },
        "ignoreAssets": ["\\.sig$", "SHA256SUMS"],
        "minisignPublicKey": key.public(),
        "data": { "env": "CYW_FIXTURE_DATA" }
    }]);
    let cat = root.join("catalog.json");
    std::fs::write(&cat, serde_json::to_vec_pretty(&catalog).unwrap()).unwrap();
    (cat, rel_dir)
}

struct Env {
    root: PathBuf,
    data: PathBuf,
    catalog: PathBuf,
    releases: PathBuf,
    /// Where the fixture app keeps its data when CYW does not redirect it (the "software's own location").
    app_data: PathBuf,
}

impl Env {
    fn new(name: &str, releases: &[(&str, bool, &str, bool)]) -> Self {
        let root = std::env::temp_dir().join(format!("cyw-mv-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let (catalog, releases) = make_releases(&root, releases);
        let data = root.join("cyw-data");
        let app_data = root.join("app-own-data");
        Self { root, data, catalog, releases, app_data }
    }
    fn run(&self, args: &[&str]) -> Output {
        Command::new(CYW)
            .args(args)
            .env("PIKARA_CYW_DATA_DIR", &self.data)
            .env("PIKARA_CYW_ENV_KEY", format!(r"Software\PikaraCYWTest\Mv-{}", std::process::id()))
            .env("PIKARA_CYW_TEST_CATALOG", &self.catalog)
            .env("PIKARA_CYW_TEST_RELEASES", &self.releases)
            .env("PIKARA_CYW_SHARE_MIN", SHARE_MIN.to_string())
            .env("CYW_FIXTURE_DATA", &self.app_data)
            .env("NO_COLOR", "1")
            .env("CYW_LANG", "en")
            .env_remove("GITHUB_TOKEN")
            .current_dir(&self.root)
            .output()
            .unwrap()
    }
    fn ok(&self, args: &[&str]) -> serde_json::Value {
        let mut a = vec!["--json"];
        a.extend_from_slice(args);
        let o = self.run(&a);
        assert!(o.status.success(), "cyw {args:?} failed ({:?}):\n{}\n{}", o.status.code(), s(&o.stdout), s(&o.stderr));
        json(&o)
    }
    /// `cyw run …` of the fixture: its one output line.
    fn launch(&self, args: &[&str]) -> (i32, String) {
        let o = self.run(args);
        let out = s(&o.stdout);
        let line = out.lines().find(|l| l.starts_with("CYWFIX\t")).unwrap_or_default().to_string();
        (o.status.code().unwrap_or(-1), if line.is_empty() { format!("{out}{}", s(&o.stderr)) } else { line })
    }
    fn installed(&self) -> serde_json::Value {
        let l = self.ok(&["list", "installed"]);
        l["installed"].as_array().unwrap().iter().find(|r| r["package"] == PRODUCT).cloned().unwrap_or(serde_json::Value::Null)
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn s(b: &[u8]) -> String {
    String::from_utf8_lossy(b).to_string()
}

fn json(o: &Output) -> serde_json::Value {
    serde_json::from_slice(&o.stdout).unwrap_or_else(|e| panic!("not JSON ({e}):\n{}", s(&o.stdout)))
}

fn field<'a>(line: &'a str, k: &str) -> &'a str {
    line.split('\t').find_map(|w| w.strip_prefix(&format!("{k}="))).unwrap_or("")
}

const RELEASES: &[(&str, bool, &str, bool)] = &[
    ("v1.0.0", false, "First stable.", false),
    ("v1.1.0", false, "Second stable.", false),
    ("v1.2.0", false, "Tampered build.", true),
    ("v2.0.0", false, "New data format.\n<!-- cyw-data-schema: 2 -->", false),
    ("v2.1.0-beta.1", true, "Beta.", false),
    ("v2.2.0-nightly.20261129", true, "Nightly.", false),
];

#[test]
fn install_switch_rollback_launch_and_uninstall_versions() {
    let e = Env::new("flow", RELEASES);

    // --- every version, every channel, before anything is installed
    let v = e.ok(&["versions", PRODUCT]);
    let tags: Vec<&str> = v["versions"].as_array().unwrap().iter().map(|x| x["tag"].as_str().unwrap()).collect();
    assert_eq!(tags, vec!["v2.2.0-nightly.20261129", "v2.1.0-beta.1", "v2.0.0", "v1.2.0", "v1.1.0", "v1.0.0"]);
    let chan = |t: &str| v["versions"].as_array().unwrap().iter().find(|x| x["tag"] == t).unwrap()["channel"].clone();
    assert_eq!(chan("v2.2.0-nightly.20261129"), "nightly");
    assert_eq!(chan("v2.1.0-beta.1"), "beta");
    assert_eq!(chan("v1.0.0"), "stable");
    assert!(v["versions"].as_array().unwrap().iter().all(|x| x["verify"] == "not-installed" && x["size"].as_u64().unwrap() > 0));

    // --- two versions side by side; the second does not replace the first nor become default
    let a = e.ok(&["install", &format!("{PRODUCT}@v1.0.0")]);
    assert_eq!(a["verification"]["signature"]["status"], "passed", "{a}");
    assert_eq!(a["verification"]["githubDigest"]["status"], "passed");
    assert_eq!(a["verification"]["checksumFile"]["status"], "passed");
    assert_eq!(a["default"], "v1.0.0", "first version becomes the default");
    let b = e.ok(&["install", &format!("{}@1.1.0", PRODUCT.to_ascii_lowercase())]); // case-insensitive id, tag without v
    assert_eq!(b["default"], "v1.0.0", "installed alongside, default unchanged");
    assert_eq!(b["installedVersions"], serde_json::json!(["v1.0.0", "v1.1.0"]));
    assert_eq!(b["verification"]["signature"]["status"], "passed", "each version is verified on its own");
    // installing an installed version again is refused (no silent overwrite)
    assert_eq!(e.run(&["install", &format!("{PRODUCT}@v1.1.0")]).status.code(), Some(1));

    // --- launch: default, and a specific version, as real processes
    let (c, l) = e.launch(&["run", PRODUCT, "--", "hello world"]);
    assert_eq!(c, 0, "{l}");
    assert_eq!(field(&l, "version"), "1.0.0");
    assert_eq!(field(&l, "profile"), "stable");
    assert!(l.contains("args=hello world"), "arguments passed as one argv entry, no shell: {l}");
    let (_, l) = e.launch(&["run", &format!("{PRODUCT}@v1.1.0"), "--", "x"]);
    assert_eq!(field(&l, "version"), "1.1.0");
    assert!(!field(&l, "models").is_empty(), "shared model dir is passed: {l}");
    let (c, _) = e.launch(&["/run", &format!("{PRODUCT}@v1.1.0"), "--", "exit=7"]);
    assert_eq!(c, 7, "exit code of the chosen version passes through");
    // a version that is not installed: hint, exit 3, nothing started
    let o = e.run(&["--json", "run", &format!("{PRODUCT}@v2.0.0"), "--", "x"]);
    assert_eq!(o.status.code(), Some(3), "{}", s(&o.stdout));
    assert_eq!(json(&o)["hint"], format!("cyw install {PRODUCT}@v2.0.0"));

    // --- use (pinned) and rollback
    let u = e.ok(&["use", &format!("{PRODUCT}@v1.1.0")]);
    assert_eq!((u["default"].as_str(), u["pinned"].as_bool()), (Some("v1.1.0"), Some(true)));
    assert_eq!(field(&e.launch(&["run", PRODUCT, "--", "x"]).1, "version"), "1.1.0");
    assert_eq!(e.installed()["defaultPinned"], true);
    let r = e.ok(&["rollback", PRODUCT]);
    assert_eq!(r["current"], "v1.0.0");
    assert_eq!(field(&e.launch(&["run", PRODUCT, "--", "x"]).1, "version"), "1.0.0");
    // the legacy update path does not move a pinned default or remove anything
    e.ok(&["update", PRODUCT]);
    let inst = e.installed();
    assert_eq!(inst["default"], "v1.0.0");

    // --- a tampered version is refused (security exit code) and leaves nothing behind
    let o = e.run(&["--json", "install", &format!("{PRODUCT}@v1.2.0")]);
    assert_eq!(o.status.code(), Some(4), "{}", s(&o.stdout));
    assert!(e.installed()["versions"].as_array().unwrap().iter().all(|t| t != "v1.2.0"));
    assert!(!e.data.join("apps").join(PRODUCT).join("v1.2.0").exists());

    // --- prerelease channels get their own data; stable data is never opened by them
    e.ok(&["install", &format!("{PRODUCT}@v2.1.0-beta.1")]);
    e.ok(&["install", &format!("{PRODUCT}@v2.2.0-nightly.20261129")]);
    let (_, lb) = e.launch(&["run", &format!("{PRODUCT}@v2.1.0-beta.1"), "--", "x"]);
    assert_eq!((field(&lb, "profile"), field(&lb, "channel")), ("beta", "beta"), "{lb}");
    let beta_dir = PathBuf::from(field(&lb, "data"));
    assert!(beta_dir.starts_with(&e.data), "beta data lives in a CYW profile dir: {lb}");
    assert!(beta_dir.join(".cyw-profile.json").is_file(), "data schema marker");
    let (_, ln) = e.launch(&["run", &format!("{PRODUCT}@v2.2.0-nightly.20261129"), "--", "x"]);
    assert_eq!(field(&ln, "profile"), "nightly");
    assert_ne!(field(&ln, "data"), field(&lb, "data"));
    let stable_seen = std::fs::read_to_string(e.app_data.join("opened-by.txt")).unwrap();
    assert!(!stable_seen.contains("2.1.0") && !stable_seen.contains("2.2.0"), "stable data untouched by prereleases: {stable_seen}");
    assert!(stable_seen.contains("1.0.0") && stable_seen.contains("1.1.0"));

    // --- data guard: once v2.0.0 (schema 2) opened the stable data, v1.x may not
    e.ok(&["install", &format!("{PRODUCT}@v2.0.0"), "--use"]);
    let (c, l2) = e.launch(&["run", PRODUCT, "--", "x"]);
    assert_eq!((c, field(&l2, "version")), (0, "2.0.0"), "{l2}");
    let o = e.run(&["run", &format!("{PRODUCT}@v1.1.0"), "--", "x"]);
    assert_eq!(o.status.code(), Some(1), "older data class refused: {}", s(&o.stderr));
    assert!(s(&o.stderr).contains("--data isolated"));
    assert!(!s(&o.stdout).contains("CYWFIX"), "nothing was started");
    let (c, li) = e.launch(&["run", &format!("{PRODUCT}@v1.1.0"), "--data", "isolated", "--", "x"]);
    assert_eq!(c, 0, "{li}");
    assert_eq!(field(&li, "profile"), "stable@semver-1");
    assert!(PathBuf::from(field(&li, "data")).starts_with(&e.data));
    // the versions view shows the refusal up front
    let v = e.ok(&["versions", PRODUCT]);
    let row = |t: &str| v["versions"].as_array().unwrap().iter().find(|x| x["tag"] == t).unwrap().clone();
    assert!(row("v1.1.0")["dataProblem"].is_string());
    assert_eq!(row("v2.0.0")["dataCompat"], "schema:2");
    assert_eq!(row("v2.0.0")["isDefault"], true);
    assert_eq!(row("v1.0.0")["verify"], "signed");
    assert!(row("v1.0.0")["notes"].as_str().unwrap().contains("First stable"), "changelog");
    // --- shared store: the identical model is stored once for all installed versions
    let sh = &v["shared"];
    // the model is one blob referenced by every installed version (the fixture program itself may also be large
    // enough to be shared, e.g. on macOS / Linux, so count by hash rather than in total)
    let model: Vec<u8> = (0..SHARE_MIN + 1000).map(|i| (i * 7 % 251) as u8).collect();
    let refs: serde_json::Value = serde_json::from_slice(&std::fs::read(e.data.join("shared").join("refs.json")).unwrap()).unwrap();
    let model_refs = refs["blobs"][sha256(&model)]["refs"].as_array().map(|a| a.len()).unwrap_or(0);
    assert_eq!(model_refs, 5, "model shared by all 5 installed versions: {refs}");
    assert!(sh["saved"].as_u64().unwrap() >= 4 * SHARE_MIN as u64, "{sh}");
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let ino = |t: &str| std::fs::metadata(e.data.join("apps").join(PRODUCT).join(t).join("cywfix/models/voice.bin")).unwrap().ino();
        assert_eq!(ino("v1.0.0"), ino("v2.0.0"), "hard-linked, not copied");
    }

    // --- uninstall one version (needs --yes without a terminal); the default moves; others stay
    assert_eq!(e.run(&["uninstall", &format!("{PRODUCT}@v2.0.0")]).status.code(), Some(2));
    let r = e.ok(&["--yes", "uninstall", &format!("{PRODUCT}@v2.0.0")]);
    assert_eq!(r["newDefault"], "v1.1.0", "{r}");
    assert!(!e.data.join("apps").join(PRODUCT).join("v2.0.0").exists());
    let tags: Vec<String> = e.installed()["versions"].as_array().unwrap().iter().map(|t| t.as_str().unwrap().to_string()).collect();
    assert_eq!(tags.len(), 4, "{tags:?}");
    assert!(e.data.join("apps").join(PRODUCT).join("v1.0.0").join("cywfix").join("models").join("voice.bin").is_file(), "shared file still there for the others");
    // `remove P@tag` is the same as `uninstall P@tag`
    e.ok(&["--yes", "remove", &format!("{PRODUCT}@v2.2.0-nightly.20261129")]);

    // --- whole product: install folders go, user data (own location + CYW profiles) stays
    e.ok(&["--yes", "uninstall", PRODUCT]);
    assert!(e.installed().is_null());
    assert!(!e.data.join("apps").join(PRODUCT).exists());
    assert!(e.app_data.join("opened-by.txt").is_file(), "app's own data kept");
    assert!(beta_dir.join("opened-by.txt").is_file(), "beta profile data kept");
    let refs: serde_json::Value = serde_json::from_slice(&std::fs::read(e.data.join("shared").join("refs.json")).unwrap()).unwrap();
    assert_eq!(refs["blobs"], serde_json::json!({}), "no shared blob left without a version");
}

#[test]
fn legacy_commands_still_work_with_versions() {
    let e = Env::new("legacy", RELEASES);
    // `download` = install the channel's latest (stable) and make it default
    let d = e.ok(&["download", PRODUCT]);
    assert_eq!(d["version"], "v2.0.0", "{d}");
    // `download --version` keeps its old meaning: install that version and make it current
    let d = e.ok(&["download", PRODUCT, "--version", "v1.1.0"]);
    assert_eq!(d["version"], "v1.1.0");
    assert_eq!(e.installed()["current"], "v1.1.0");
    // `download Name@version` is accepted too; an installed one is switched to without downloading
    let d = e.ok(&["download", &format!("{PRODUCT}@v2.0.0")]);
    assert_eq!(d["switched"], true, "{d}");
    // `-r` / `/run` / `run` and `rollback`
    assert_eq!(field(&e.launch(&["-r", PRODUCT, "--", "x"]).1, "version"), "2.0.0");
    // v1.1.0 is older data than v2.0.0 already opened: the guard applies to rollback launches too
    e.ok(&["rollback", PRODUCT]);
    assert_eq!(e.run(&["run", PRODUCT, "--", "x"]).status.code(), Some(1));
    assert_eq!(e.run(&["run", PRODUCT, "--data", "isolated", "--", "x"]).status.code(), Some(0));
    // update with a version is a usage mistake, not a silent install
    assert_eq!(e.run(&["update", &format!("{PRODUCT}@v1.0.0")]).status.code(), Some(1));
    // remove (all versions) still needs --yes and keeps user data
    assert_eq!(e.run(&["remove", PRODUCT]).status.code(), Some(2));
    e.ok(&["--yes", "remove", PRODUCT]);
    assert!(e.installed().is_null());
}

#[test]
fn installed_json_from_an_earlier_cyw_is_migrated_without_downloading() {
    let e = Env::new("migrate", RELEASES);
    // an install made by CYW 0.1.x: versions in their own folders, no per-version channel / data class
    let dir = e.data.join("apps").join(PRODUCT);
    for t in ["v1.0.0", "v2.1.0-beta.1"] {
        let d = dir.join(t).join("cywfix");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::copy(fixture_exe(), d.join(EXE)).unwrap();
        std::fs::write(d.join("version.txt"), t.trim_start_matches('v')).unwrap();
    }
    let rec = |t: &str| serde_json::json!({"tag": t, "dir": dir.join(t), "launch": dir.join(t).join("cywfix").join(EXE), "kind": "archive",
        "assetName": "x.zip", "size": 1, "installedAt": 1,
        "verification": {"sha256": "00", "githubDigest": {"status": "passed", "detail": ""}, "checksumFile": {"status": "not-available", "detail": ""}, "signature": {"status": "passed", "detail": ""}}});
    let legacy = serde_json::json!({"apps": {PRODUCT: {"productId": PRODUCT, "current": "v1.0.0", "versions": [rec("v1.0.0"), rec("v2.1.0-beta.1")], "onPath": false}}});
    std::fs::create_dir_all(&e.data).unwrap();
    std::fs::write(e.data.join("installed.json"), serde_json::to_vec(&legacy).unwrap()).unwrap();
    std::fs::write(e.data.join("settings.json"), r#"{"keepPreviousVersions":2,"channels":{"CywTestApp":"beta"}}"#).unwrap();

    let v = e.ok(&["versions", PRODUCT]);
    assert_eq!(v["default"], "v1.0.0");
    let row = |t: &str| v["versions"].as_array().unwrap().iter().find(|x| x["tag"] == t).unwrap().clone();
    assert_eq!(row("v2.1.0-beta.1")["channel"], "beta");
    assert_eq!(row("v2.1.0-beta.1")["installed"], true);
    let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(e.data.join("installed.json")).unwrap()).unwrap();
    assert_eq!(saved["schema"], 2, "migrated in place");
    assert_eq!(saved["apps"][PRODUCT]["versions"][0]["dir"], serde_json::json!(dir.join("v1.0.0")), "no folder moved");
    assert!(dir.join("v1.0.0").join("cywfix").join(EXE).is_file());
    let st: serde_json::Value = serde_json::from_slice(&std::fs::read(e.data.join("settings.json")).unwrap()).unwrap();
    assert_eq!(st["keepPreviousVersions"], 2, "settings kept");
    assert_eq!(st["channels"][PRODUCT], "beta");
    // runs without downloading anything; the beta gets its own data
    let (c, l) = e.launch(&["run", &format!("{PRODUCT}@v2.1.0-beta.1"), "--", "x"]);
    assert_eq!((c, field(&l, "profile")), (0, "beta"), "{l}");
    assert_eq!(field(&e.launch(&["run", PRODUCT, "--", "x"]).1, "version"), "1.0.0");
    assert!(!e.data.join("downloads").read_dir().map(|mut d| d.next().is_some()).unwrap_or(false), "nothing downloaded");
}

#[test]
fn version_syntax_errors() {
    let e = Env::new("syntax", RELEASES);
    for bad in ["CywTestApp@", "@v1.0.0", "CywTestApp@../x", "CywTestApp@v1@v2"] {
        assert_eq!(e.run(&["install", bad]).status.code(), Some(1), "{bad}");
    }
    // full names only: no aliases, even with a version
    assert_eq!(e.run(&["install", "studio@v0.3.4"]).status.code(), Some(3));
    // unknown version
    let o = e.run(&["--json", "install", &format!("{PRODUCT}@v9.9.9")]);
    assert_eq!(o.status.code(), Some(3), "{}", s(&o.stdout));
    // use without a version
    assert_eq!(e.run(&["use", PRODUCT]).status.code(), Some(1));
}

/// Real releases from GitHub (`CYW_NET_TESTS=1`): Pikara Science Studio publishes Windows builds only so far.
/// Versions chosen so the launched program never touches a database: `--cli build-info` (v0.3.3+) prints its
/// version and exits; v0.2.1-alpha (no build-info) is installed and removed but never started.
#[test]
#[cfg(windows)]
fn network_real_studio_versions_side_by_side() {
    if !std::env::var("CYW_NET_TESTS").is_ok_and(|v| v == "1") {
        eprintln!("skipped: set CYW_NET_TESTS=1");
        return;
    }
    let root = std::env::temp_dir().join(format!("cyw-mv-net-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let run = |args: &[&str]| {
        Command::new(CYW)
            .args(args)
            .env("PIKARA_CYW_DATA_DIR", root.join("data"))
            .env("PIKARA_CYW_ENV_KEY", format!(r"Software\PikaraCYWTest\MvNet-{}", std::process::id()))
            // Studio's own data location for the stable profile: a temp folder, never the user's studio.db
            .env("PIKARA_STUDIO_DATA", root.join("studio-data"))
            .env("NO_COLOR", "1")
            .env("CYW_LANG", "en")
            .current_dir(&root)
            .output()
            .unwrap()
    };
    let ok = |args: &[&str]| {
        let mut a = vec!["--json"];
        a.extend_from_slice(args);
        let o = run(&a);
        assert!(o.status.success(), "cyw {args:?}: {}\n{}", s(&o.stdout), s(&o.stderr));
        json(&o)
    };
    const P: &str = "PikaraScienceStudio";
    for t in ["v0.3.3", "v0.3.4", "v0.2.1-alpha"] {
        let j = ok(&["install", &format!("{P}@{t}")]);
        assert_eq!(j["verification"]["githubDigest"]["status"], "passed", "{t}: {j}");
        assert_eq!(j["default"], "v0.3.3");
    }
    let v = ok(&["versions", P]);
    let row = |t: &str| v["versions"].as_array().unwrap().iter().find(|x| x["tag"] == t).unwrap().clone();
    assert_eq!(row("v0.2.1-alpha")["channel"], "alpha");
    assert_eq!(row("v0.2.1-alpha")["dataProfile"], "alpha", "alpha gets its own Studio data dir");
    assert_eq!(row("v0.3.4")["dataProfile"], "stable");
    let build_info = |target: &str| {
        let o = run(&["run", target, "--", "--cli", "build-info"]);
        assert!(o.status.success(), "{}", s(&o.stderr));
        let j: serde_json::Value = serde_json::from_slice(&o.stdout).unwrap_or_else(|_| panic!("{}", s(&o.stdout)));
        j["version"].as_str().unwrap().to_string()
    };
    assert_eq!(build_info(&format!("{P}@v0.3.4")), "0.3.4");
    assert_eq!(build_info(P), "0.3.3");
    ok(&["use", &format!("{P}@v0.3.4")]);
    assert_eq!(build_info(P), "0.3.4");
    assert_eq!(ok(&["rollback", P])["current"], "v0.3.3");
    assert_eq!(build_info(P), "0.3.3");
    ok(&["--yes", "uninstall", &format!("{P}@v0.2.1-alpha")]);
    ok(&["--yes", "uninstall", P]);
    let _ = std::fs::remove_dir_all(&root);
}

/// Not a test: prepares an isolated CYW data folder with several installed versions for GUI checks
/// (`CYW_MV_FIXTURE_DIR=<empty dir> cargo test --test multiversion prepare_gui_fixture -- --ignored`).
/// Prints the environment the GUI must be started with. Nothing outside that folder is touched.
#[test]
#[ignore]
fn prepare_gui_fixture() {
    let Some(dir) = std::env::var_os("CYW_MV_FIXTURE_DIR") else { panic!("set CYW_MV_FIXTURE_DIR") };
    let root = PathBuf::from(dir);
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let (catalog, releases) = make_releases(&root, RELEASES);
    let e = Env { data: root.join("cyw-data"), app_data: root.join("app-own-data"), root: root.clone(), catalog, releases };
    e.ok(&["install", &format!("{PRODUCT}@v1.0.0")]);
    e.ok(&["install", &format!("{PRODUCT}@v1.1.0")]);
    e.ok(&["install", &format!("{PRODUCT}@v2.1.0-beta.1")]);
    e.ok(&["install", &format!("{PRODUCT}@v2.0.0"), "--use"]);
    e.launch(&["run", PRODUCT, "--", "x"]);
    e.launch(&["run", &format!("{PRODUCT}@v2.1.0-beta.1"), "--", "x"]);
    println!("PIKARA_CYW_DATA_DIR={}", e.data.display());
    println!("PIKARA_CYW_TEST_CATALOG={}", e.catalog.display());
    println!("PIKARA_CYW_TEST_RELEASES={}", e.releases.display());
    println!("CYW_FIXTURE_DATA={}", e.app_data.display());
    std::mem::forget(e);
}

/// `PIKARA_CYW_TEST_FEED`: a local feed replaces the bundled PikaraScienceStudio entry (throwaway key) and the
/// GitHub API for its repo — the Studio RC scenario: install a stable version, update to an alpha RC that is
/// still a draft, refuse a tampered one. Full verification (digest, SHA256SUMS, signature) runs on the feed.
#[test]
fn test_feed_installs_and_updates_a_bundled_product_to_its_rc() {
    let root = std::env::temp_dir().join(format!("cyw-mv-feed-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    // reuse the signed fixture builder, then lay it out as a feed
    let (_, rel) = make_releases(&root.join("src"), &[("v0.3.4", false, "Stable.", false), ("v0.4.0-alpha", true, "RC.", false), ("v0.4.1-alpha", true, "Tampered RC.", true)]);
    let feed = root.join("feed");
    let mut list: Vec<serde_json::Value> = serde_json::from_slice(&std::fs::read(rel.join("pikara-test__CywTestApp.json")).unwrap()).unwrap();
    for r in &mut list {
        let tag = r["tag_name"].as_str().unwrap().to_string();
        r["draft"] = serde_json::json!(tag == "v0.4.0-alpha"); // the RC is still a draft on GitHub
        for a in r["assets"].as_array_mut().unwrap() {
            let name = a["name"].as_str().unwrap().to_string();
            let dst = feed.join("assets").join(&tag);
            std::fs::create_dir_all(&dst).unwrap();
            std::fs::copy(rel.join(&tag).join(&name), dst.join(&name)).unwrap();
            a["browser_download_url"] = serde_json::json!(format!("assets/{tag}/{name}")); // relative to the feed
        }
    }
    std::fs::create_dir_all(feed.join("releases")).unwrap();
    std::fs::write(feed.join("releases").join("eddiesu9420minecraft-wq__PikaraScienceStudio.json"), serde_json::to_vec(&list).unwrap()).unwrap();
    let mut cat: Vec<serde_json::Value> = serde_json::from_slice(&std::fs::read(root.join("src").join("catalog.json")).unwrap()).unwrap();
    let mut studio = cat.remove(0);
    studio["id"] = "PikaraScienceStudio".into(); // replaces the bundled entry (same id)
    studio["name"] = "Pikara Science Studio".into();
    studio["repo"] = "eddiesu9420minecraft-wq/PikaraScienceStudio".into();
    studio["legacyIds"] = serde_json::json!(["pikara-science-studio"]);
    std::fs::write(feed.join("catalog.json"), serde_json::to_vec(&serde_json::json!([studio])).unwrap()).unwrap();

    let run = |args: &[&str]| {
        Command::new(CYW).args(args)
            .env("PIKARA_CYW_DATA_DIR", root.join("data"))
            .env("PIKARA_CYW_ENV_KEY", format!(r"Software\PikaraCYWTest\Feed-{}", std::process::id()))
            .env("PIKARA_CYW_TEST_FEED", &feed)
            .env("CYW_FIXTURE_DATA", root.join("studio-data"))
            .env_remove("PIKARA_CYW_TEST_CATALOG").env_remove("PIKARA_CYW_TEST_RELEASES")
            .env("NO_COLOR", "1").env("CYW_LANG", "en").current_dir(&root).output().unwrap()
    };
    let ok = |args: &[&str]| {
        let mut a = vec!["--json"];
        a.extend_from_slice(args);
        let o = run(&a);
        assert!(o.status.success(), "cyw {args:?}: {}\n{}", s(&o.stdout), s(&o.stderr));
        json(&o)
    };
    let v = ok(&["versions", "PikaraScienceStudio"]);
    let tags: Vec<&str> = v["versions"].as_array().unwrap().iter().map(|x| x["tag"].as_str().unwrap()).collect();
    assert_eq!(tags, vec!["v0.4.1-alpha", "v0.4.0-alpha", "v0.3.4"], "only the feed's releases, draft RC included");
    let a = ok(&["download", "PikaraScienceStudio"]);
    assert_eq!(a["version"], "v0.3.4");
    for k in ["githubDigest", "checksumFile", "signature"] {
        assert_eq!(a["verification"][k]["status"], "passed", "{k}: {a}");
    }
    // update to the RC: alpha channel, then the normal update path
    std::fs::write(root.join("data").join("settings.json"), r#"{"channels":{"PikaraScienceStudio":"alpha"}}"#).unwrap();
    let o = run(&["--json", "update", "PikaraScienceStudio"]);
    assert_eq!(o.status.code(), Some(4), "the newest alpha (v0.4.1-alpha) is tampered and refused: {}", s(&o.stdout));
    let u = ok(&["install", "PikaraScienceStudio@v0.4.0-alpha", "--use"]);
    assert_eq!((u["version"].as_str(), u["default"].as_str()), (Some("v0.4.0-alpha"), Some("v0.4.0-alpha")), "{u}");
    assert_eq!(u["verification"]["signature"]["status"], "passed");
    let (c, l) = {
        let o = run(&["run", "PikaraScienceStudio", "--", "x"]);
        (o.status.code(), s(&o.stdout))
    };
    assert_eq!(c, Some(0), "{l}");
    assert!(l.contains("version=0.4.0-alpha") && l.contains("profile=alpha"), "{l}");
    let li = ok(&["list", "installed"]);
    assert_eq!(li["installed"][0]["versions"], serde_json::json!(["v0.3.4", "v0.4.0-alpha"]), "the stable version is kept");
    let _ = std::fs::remove_dir_all(&root);
}

/// Declares `vault` for the test product in the feed catalog (the catalog is read on every `cyw` run).
fn set_vault(e: &Env, paths: &[&Path]) {
    let mut cat: serde_json::Value = serde_json::from_slice(&std::fs::read(&e.catalog).unwrap()).unwrap();
    let ps: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    // `dir` names a folder that cannot exist, so the default location never points at real user data.
    cat[0]["vault"] = serde_json::json!({ "dir": format!("CywTestApp-vault-test-{}", std::process::id()), "paths": ps });
    std::fs::write(&e.catalog, serde_json::to_vec_pretty(&cat).unwrap()).unwrap();
}

fn tree(dir: &Path) -> Vec<(String, Vec<u8>)> {
    let mut out = vec![];
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                out.push((p.strip_prefix(dir).unwrap().to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/"), std::fs::read(&p).unwrap()));
            }
        }
    }
    out.sort();
    out
}

/// vault:// (Pikara storage spec): the updater and uninstall never delete persistent data,
/// even in the worst case of a vault inside an install folder.
#[test]
fn vault_data_survives_update_prune_and_uninstall() {
    let e = Env::new("vault", &[("v1.0.0", false, "One.", false), ("v2.0.0", false, "Two.", false)]);
    // Prune everything an update replaces (no previous versions kept).
    std::fs::create_dir_all(&e.data).unwrap();
    std::fs::write(e.data.join("settings.json"), br#"{"keepPreviousVersions":0}"#).unwrap();
    // Only v1.0.0 is published at first.
    let rel = e.releases.join("pikara-test__CywTestApp.json");
    let all: serde_json::Value = serde_json::from_slice(&std::fs::read(&rel).unwrap()).unwrap();
    let only_v1: Vec<_> = all.as_array().unwrap().iter().filter(|r| r["tag_name"] == "v1.0.0").cloned().collect();
    std::fs::write(&rel, serde_json::to_vec(&only_v1).unwrap()).unwrap();
    let a = e.ok(&["install", PRODUCT]);
    assert_eq!(a["default"], "v1.0.0", "{a}");
    let v1 = e.data.join("apps").join(PRODUCT).join("v1.0.0");
    assert!(v1.is_dir(), "{}", v1.display());

    // A normal vault (models, chats, AutoTune results) and a vault inside the v1 install folder.
    let outside = e.root.join("vault-outside");
    std::fs::create_dir_all(outside.join("models/org__m")).unwrap();
    std::fs::write(outside.join("models/org__m/m.gguf"), vec![3u8; 4096]).unwrap();
    std::fs::write(outside.join("app.db"), b"chat history").unwrap();
    std::fs::create_dir_all(outside.join("benchmarks")).unwrap();
    std::fs::write(outside.join("benchmarks/autotune-1.json"), br#"{"best":0}"#).unwrap();
    let inside = v1.join("userdata");
    std::fs::create_dir_all(&inside).unwrap();
    std::fs::write(inside.join("app.db"), b"portable chat history").unwrap();
    set_vault(&e, &[&outside, &inside]);
    let before_out = tree(&outside);
    let before_in = tree(&inside);

    // Update to v2.0.0 (keepPreviousVersions 0): the vault inside v1's folder must survive.
    std::fs::write(&rel, serde_json::to_vec(&all).unwrap()).unwrap();
    let u = e.run(&["--json", "update", PRODUCT]);
    assert!(u.status.success(), "{}\n{}", s(&u.stdout), s(&u.stderr));
    let inst = e.installed();
    assert_eq!(inst["current"], "v2.0.0", "{inst}");
    // The update installs alongside; the version folder holding the vault is untouched. (Pruning after a GUI
    // update is covered by cyw-core `pruning_after_an_update_never_deletes_vault_data`.)
    assert_eq!(inst["versions"], serde_json::json!(["v2.0.0", "v1.0.0"]), "{inst}");
    assert_eq!(tree(&inside), before_in, "vault inside the old version's folder survived the update");
    assert!(v1.join(EXE).exists() || v1.join("cywfix").join(EXE).exists() || v1.is_dir(), "the folder holding a vault is kept");

    // Uninstalling that version is refused, nothing in it is deleted.
    let o = e.run(&["--json", "uninstall", &format!("{PRODUCT}@v1.0.0"), "--yes"]);
    assert!(!o.status.success(), "removing a version folder that holds vault data must fail: {}", s(&o.stdout));
    assert!(format!("{}{}", s(&o.stdout), s(&o.stderr)).contains("vault"), "the error says why: {}{}", s(&o.stdout), s(&o.stderr));
    assert_eq!(tree(&inside), before_in);

    // Whole-product uninstall: the vault inside is still refused; everything else goes.
    let o = e.run(&["--json", "uninstall", PRODUCT, "--yes"]);
    assert!(!o.status.success(), "{}", s(&o.stdout));
    assert_eq!(tree(&inside), before_in);
    assert_eq!(tree(&outside), before_out);

    // Once the vault is no longer inside the install folder, uninstall completes and keeps the vault by default.
    let moved = e.root.join("vault-moved");
    std::fs::rename(&inside, &moved).unwrap();
    set_vault(&e, &[&outside, &moved]);
    let o = e.run(&["--json", "uninstall", PRODUCT, "--yes"]);
    assert!(o.status.success(), "{}\n{}", s(&o.stdout), s(&o.stderr));
    assert!(!e.data.join("apps").join(PRODUCT).exists(), "program files removed");
    assert_eq!(tree(&outside), before_out, "models, chat history and AutoTune results kept");
    assert_eq!(tree(&moved), before_in);
}

