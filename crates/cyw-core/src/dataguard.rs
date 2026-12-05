//! Which data directory a version runs with, and keeping incompatible versions away from each other's data.
//!
//! **Profiles.** Every launch picks a data *profile* for the product:
//! * `stable` — the software's normal data location (CYW does not redirect it: existing projects stay where they
//!   are). Stable versions use it.
//! * `beta`, `alpha`, `nightly` — by default each prerelease channel gets its own directory
//!   `<cyw data>/profiles/<product>/<channel>`, so a beta never opens (or migrates) the stable database. The user
//!   can turn this off per product (`shareWithStable`).
//! * `<profile>@<class>` — an *isolated* profile for one data class (see below), created on request
//!   (`--data isolated`) or automatically on a mismatch when the product's policy is `isolate`.
//!
//! A profile other than `stable` needs the product to read its data location from an environment variable
//! (`data.env` in the catalog, e.g. `PIKARA_STUDIO_DATA`). Products without one cannot be separated: every version
//! shares the software's own location, and CYW says so.
//!
//! **Data guard.** Each version has a data class (`versions::derive_compat`: `schema:N` declared by the release,
//! else SemVer — every 0.x minor, every major ≥ 1). For every profile CYW records the newest class that has
//! opened it (`<cyw data>/data-guard.json`, and a `.cyw-profile.json` marker inside the directories CYW owns).
//! Starting a version whose class is *older* than what the profile already holds — a rollback across a data
//! migration — is refused, or redirected to an isolated profile; a newer class upgrades the profile (the
//! software migrates its own data) and older versions are then kept away from it.
//!
//! Limits: this only covers launches through CYW (`cyw run`, the GUI's Open). A shortcut that starts the
//! executable directly bypasses it.

use crate::catalog::Product;
use crate::github::Channel;
use crate::hub::Core;
use crate::install::InstalledVersion;
use crate::util::{load_json, now_secs, sanitize_component, save_json};
use crate::versions::compare_compat;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::PathBuf;

/// What to do when a version's data class is older than the data in its profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum OnMismatch {
    /// Do not start it (default): the user decides (`--data isolated`, or another version).
    #[default]
    Refuse,
    /// Start it with an isolated profile for its own data class.
    Isolate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DataPolicy {
    /// Beta / alpha / nightly versions use the stable data (off by default: prerelease data is isolated).
    pub share_with_stable: bool,
    pub on_mismatch: OnMismatch,
}

/// One launch's explicit request (`cyw run … --data <choice>`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum DataChoice {
    /// The channel's profile, following the product policy.
    #[default]
    Default,
    /// A profile of this version's own data class (never shared with other classes).
    Isolated,
    /// The stable profile, even for a prerelease (still guarded).
    Shared,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataPlan {
    pub profile: String,
    /// `None` = the software's own default location.
    pub dir: Option<PathBuf>,
    /// Environment variable to set (`dir` is its value).
    pub env: Option<String>,
    pub compat: String,
    /// The product can be given a separate data directory.
    pub separable: bool,
    /// Shown to the user before / after launching (upgrade notice, automatic isolation, no separation).
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProfileRecord {
    /// Newest data class that opened this profile.
    pub highest: String,
    pub last_version: String,
    pub last_used: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GuardDb {
    #[serde(default)]
    pub products: BTreeMap<String, BTreeMap<String, ProfileRecord>>,
}

/// Marker written into every data directory CYW owns.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Marker {
    product: String,
    profile: String,
    highest: String,
    /// Marker format.
    schema: u32,
}

const MARKER: &str = ".cyw-profile.json";

fn guard_file(core: &Core) -> PathBuf {
    core.paths.data.join("data-guard.json")
}

pub fn profiles_root(core: &Core, product_id: &str) -> PathBuf {
    core.paths.data.join("profiles").join(crate::source::fs_key(product_id))
}

pub fn policy(core: &Core, product_id: &str) -> DataPolicy {
    if let Some(p) = core.settings.read().unwrap().data_policies.get(product_id).copied() {
        return p;
    }
    // not chosen by the user: the catalog's default for this product
    let share = core.product(product_id).ok().and_then(|p| p.data).is_some_and(|d| d.share_with_stable_by_default);
    DataPolicy { share_with_stable: share, ..DataPolicy::default() }
}

fn base_profile(channel: Channel, separable: bool, policy: DataPolicy, choice: DataChoice) -> &'static str {
    if !separable || channel == Channel::Stable || policy.share_with_stable || choice == DataChoice::Shared {
        "stable"
    } else {
        channel.as_str()
    }
}

fn isolated_name(base: &str, compat: &str) -> String {
    format!("{base}@{}", compat.replace(':', "-"))
}

/// The newest data class recorded for a profile (state file, and the marker of a CYW-owned directory).
fn highest(core: &Core, product_id: &str, profile: &str, dir: Option<&PathBuf>) -> Option<String> {
    let db: GuardDb = load_json(&guard_file(core));
    let a = db.products.get(product_id).and_then(|m| m.get(profile)).map(|r| r.highest.clone());
    let b = dir.and_then(|d| std::fs::read(d.join(MARKER)).ok()).and_then(|b| serde_json::from_slice::<Marker>(&b).ok()).map(|m| m.highest);
    match (a, b) {
        (Some(x), Some(y)) => Some(if compare_compat(&y, &x) == Some(Ordering::Greater) { y } else { x }),
        (x, y) => x.or(y),
    }
}

fn dir_for(core: &Core, p: &Product, profile: &str) -> Option<PathBuf> {
    (profile != "stable").then(|| profiles_root(core, &p.id).join(sanitize_component(profile)))
}

/// Decide the data profile of a launch, applying the guard. Fails when the version must not open the data.
pub fn plan(core: &Core, p: &Product, v: &InstalledVersion, choice: DataChoice) -> anyhow::Result<DataPlan> {
    let env = p.data.as_ref().map(|d| d.env.clone()).filter(|e| !e.trim().is_empty());
    let separable = env.is_some();
    let pol = policy(core, &p.id);
    let compat = v.compat();
    let mut notes = vec![];
    if !separable && v.channel() != Channel::Stable {
        notes.push(format!("{} 不支援分開存放資料：{} 版會使用與正式版相同的資料", p.name, v.channel().as_str()));
    }
    if !separable && choice == DataChoice::Isolated {
        anyhow::bail!("{} 不支援分開存放資料，無法使用獨立的資料設定檔", p.name);
    }
    let base = base_profile(v.channel(), separable, pol, choice);
    let mut profile = if choice == DataChoice::Isolated { isolated_name(base, &compat) } else { base.to_string() };
    let mut dir = dir_for(core, p, &profile);
    if let Some(h) = highest(core, &p.id, &profile, dir.as_ref()) {
        match compare_compat(&compat, &h) {
            Some(Ordering::Equal) => {}
            Some(Ordering::Greater) => notes.push(format!("{} 會把「{profile}」資料從 {h} 升級為 {compat}；之後較舊的版本將不能再開啟這份資料", v.tag)),
            _ => {
                let why = format!("{} 的資料格式（{compat}）比「{profile}」資料設定檔裡的資料（{h}）舊，同時使用可能損壞資料", v.tag);
                if separable && (pol.on_mismatch == OnMismatch::Isolate) {
                    profile = isolated_name(base, &compat);
                    dir = dir_for(core, p, &profile);
                    notes.push(format!("{why}：已改用獨立的資料設定檔「{profile}」"));
                    // an isolated profile can itself only hold one class
                    if let Some(h2) = highest(core, &p.id, &profile, dir.as_ref()) {
                        if compare_compat(&compat, &h2) == Some(Ordering::Less) {
                            anyhow::bail!("{why}，獨立設定檔「{profile}」也已有較新的資料（{h2}）");
                        }
                    }
                } else if separable {
                    anyhow::bail!("{why}。拒絕啟動。可改用 `cyw run {}@{} --data isolated` 以獨立的資料啟動，或在 CYW 的版本管理中把此產品設為「不相容時自動隔離」", p.id, v.tag);
                } else {
                    anyhow::bail!("{why}。{} 不支援分開存放資料，因此拒絕啟動", p.name);
                }
            }
        }
    }
    Ok(DataPlan { env: if dir.is_some() { env } else { None }, profile, dir, compat, separable, notes })
}

/// Create the profile directory (with its marker) before launching.
pub fn prepare(p: &Product, plan: &DataPlan) -> anyhow::Result<()> {
    if let Some(d) = &plan.dir {
        std::fs::create_dir_all(d)?;
        let prev: Option<Marker> = std::fs::read(d.join(MARKER)).ok().and_then(|b| serde_json::from_slice(&b).ok());
        let highest = match prev {
            Some(m) if compare_compat(&m.highest, &plan.compat) == Some(Ordering::Greater) => m.highest,
            _ => plan.compat.clone(),
        };
        save_json(&d.join(MARKER), &Marker { product: p.id.clone(), profile: plan.profile.clone(), highest, schema: 1 })?;
    }
    Ok(())
}

/// Record that `v` opened the profile (after a successful start).
pub fn record(core: &Core, p: &Product, v: &InstalledVersion, plan: &DataPlan) -> anyhow::Result<()> {
    let _g = crate::lock::state(&core.paths)?;
    let mut db: GuardDb = load_json(&guard_file(core));
    let rec = db.products.entry(p.id.clone()).or_default().entry(plan.profile.clone()).or_default();
    if rec.highest.is_empty() || compare_compat(&plan.compat, &rec.highest) == Some(Ordering::Greater) {
        rec.highest = plan.compat.clone();
    }
    rec.last_version = v.tag.clone();
    rec.last_used = now_secs();
    Ok(save_json(&guard_file(core), &db)?)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileView {
    pub profile: String,
    pub dir: Option<PathBuf>,
    pub highest: String,
    pub last_version: String,
    pub last_used: u64,
}

/// Profiles a product has used (for the versions page and `cyw versions`).
pub fn profiles(core: &Core, product_id: &str) -> Vec<ProfileView> {
    let db: GuardDb = load_json(&guard_file(core));
    db.products
        .get(product_id)
        .map(|m| {
            m.iter()
                .map(|(k, r)| ProfileView {
                    dir: (k != "stable").then(|| profiles_root(core, product_id).join(sanitize_component(k))),
                    profile: k.clone(),
                    highest: r.highest.clone(),
                    last_version: r.last_version.clone(),
                    last_used: r.last_used,
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::Paths;

    fn core(root: &std::path::Path) -> Core {
        let paths = Paths::for_test(root);
        paths.ensure().unwrap();
        Core::new(paths).unwrap()
    }

    fn product(separable: bool) -> Product {
        let mut p: Product = serde_json::from_value(serde_json::json!({"id": "Demo", "name": "Demo", "tagline": "", "description": ""})).unwrap();
        if separable {
            p.data = Some(crate::catalog::DataSpec { env: "DEMO_DATA".into(), share_with_stable_by_default: false });
        }
        p
    }

    fn ver(tag: &str) -> InstalledVersion {
        InstalledVersion { tag: tag.into(), channel: Some(crate::github::classify_tag(tag, false)), ..Default::default() }
    }

    fn launch(c: &Core, p: &Product, tag: &str, choice: DataChoice) -> anyhow::Result<DataPlan> {
        let v = ver(tag);
        let plan = plan(c, p, &v, choice)?;
        prepare(p, &plan)?;
        record(c, p, &v, &plan)?;
        Ok(plan)
    }

    #[test]
    fn prerelease_channels_get_their_own_data_and_stable_keeps_the_default_location() {
        let root = std::env::temp_dir().join(format!("cyw-dg1-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let c = core(&root);
        let p = product(true);
        let s = launch(&c, &p, "v0.3.4", DataChoice::Default).unwrap();
        assert_eq!((s.profile.as_str(), s.dir.is_none(), s.env.is_none()), ("stable", true, true));
        let b = launch(&c, &p, "v0.4.0-beta", DataChoice::Default).unwrap();
        assert_eq!(b.profile, "beta");
        assert_eq!(b.env.as_deref(), Some("DEMO_DATA"));
        assert!(b.dir.as_ref().unwrap().join(MARKER).is_file(), "schema marker in the data dir");
        let n = launch(&c, &p, "v0.5.0-nightly.1", DataChoice::Default).unwrap();
        assert_eq!(n.profile, "nightly");
        assert_ne!(n.dir, b.dir);
        // the user may share prerelease data with stable
        c.settings.write().unwrap().data_policies.insert("Demo".into(), DataPolicy { share_with_stable: true, ..Default::default() });
        assert!(plan(&c, &p, &ver("v0.3.9-beta"), DataChoice::Default).unwrap().profile == "stable");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn older_data_class_is_refused_or_isolated_never_shared() {
        let root = std::env::temp_dir().join(format!("cyw-dg2-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let c = core(&root);
        let p = product(true);
        launch(&c, &p, "v0.3.3", DataChoice::Default).unwrap();
        launch(&c, &p, "v0.3.4", DataChoice::Default).unwrap(); // same class 0.3: shared
        let up = launch(&c, &p, "v0.4.0", DataChoice::Default).unwrap();
        assert!(up.notes.iter().any(|n| n.contains("升級")), "{:?}", up.notes);
        // rolling back to 0.3 after 0.4 migrated the data: refused by default
        let e = plan(&c, &p, &ver("v0.3.4"), DataChoice::Default).unwrap_err().to_string();
        assert!(e.contains("拒絕啟動") && e.contains("--data isolated"), "{e}");
        // explicit isolation: a separate profile for class 0.3
        let iso = launch(&c, &p, "v0.3.4", DataChoice::Isolated).unwrap();
        assert_eq!(iso.profile, "stable@semver-0.3");
        assert!(iso.dir.is_some());
        // policy "isolate": automatic
        c.settings.write().unwrap().data_policies.insert("Demo".into(), DataPolicy { on_mismatch: OnMismatch::Isolate, ..Default::default() });
        let auto = plan(&c, &p, &ver("v0.3.3"), DataChoice::Default).unwrap();
        assert_eq!(auto.profile, "stable@semver-0.3");
        assert!(auto.notes.iter().any(|n| n.contains("獨立")));
        // the guard survives a lost state file through the marker in CYW-owned dirs
        std::fs::remove_file(guard_file(&c)).unwrap();
        launch(&c, &p, "v0.5.0-beta", DataChoice::Default).unwrap();
        std::fs::remove_file(guard_file(&c)).unwrap();
        assert!(plan(&c, &p, &ver("v0.4.1-beta"), DataChoice::Default).unwrap().profile.starts_with("beta@"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn products_without_a_data_env_share_and_are_guarded() {
        let root = std::env::temp_dir().join(format!("cyw-dg3-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let c = core(&root);
        let p = product(false);
        let b = launch(&c, &p, "v2.0.0-beta", DataChoice::Default).unwrap();
        assert_eq!(b.profile, "stable");
        assert!(b.notes.iter().any(|n| n.contains("不支援")));
        assert!(plan(&c, &p, &ver("v1.9.0"), DataChoice::Default).is_err(), "older major after 2.x opened the shared data");
        assert!(plan(&c, &p, &ver("v2.0.1"), DataChoice::Isolated).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
