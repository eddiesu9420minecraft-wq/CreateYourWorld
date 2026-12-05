//! Products and their versions as separate things.
//!
//! * `VersionRef` — `Product` or `Product@tag` as typed on the command line (`PikaraScienceStudio@v0.3.4`).
//!   Product ids stay full names, case-insensitive, no aliases (see `ids`); the tag matches with or without a
//!   leading `v`, ignoring case. `@latest` (or no `@`) means the newest release of the product's channel.
//! * Data compatibility classes — which versions may share a data directory (see `dataguard`).
//! * Migration of installed.json written before multi-version support (same pattern as `ids` legacy migration:
//!   in place, under the state lock, nothing downloaded again, no folder moved, no user data touched).

use crate::github::{classify_tag, compare_tags, parse_version};
use crate::install::{InstalledDb, DB_SCHEMA};

/// `Product[@tag]`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersionRef {
    pub product: String,
    /// `None` = the channel's latest (or, for run/use, the default version).
    pub tag: Option<String>,
}

impl VersionRef {
    pub fn parse(s: &str) -> anyhow::Result<Self> {
        let s = s.trim();
        let (product, tag) = match s.split_once('@') {
            Some((p, t)) => (p.trim(), Some(t.trim())),
            None => (s, None),
        };
        if product.is_empty() {
            anyhow::bail!("缺少產品名稱：{s}（格式：產品名稱@版本，例如 PikaraScienceStudio@v0.3.4）");
        }
        let tag = match tag {
            None => None,
            Some("") => anyhow::bail!("缺少版本：{s}（格式：產品名稱@版本，例如 PikaraScienceStudio@v0.3.4）"),
            Some(t) if t.eq_ignore_ascii_case("latest") => None,
            Some(t) => {
                if t.contains(['/', '\\', '@']) || t.contains("..") || t.chars().any(char::is_whitespace) || t.len() > 128 {
                    anyhow::bail!("版本格式不正確：{t}");
                }
                Some(t.to_string())
            }
        };
        Ok(Self { product: product.to_string(), tag })
    }
}

/// Do two tags name the same version? `v0.3.4` == `0.3.4` == `V0.3.4`.
pub fn tags_equal(a: &str, b: &str) -> bool {
    let n = |t: &str| t.trim().trim_start_matches(['v', 'V']).to_ascii_lowercase();
    n(a) == n(b)
}

/// A release may declare its data schema in its notes, e.g. `<!-- cyw-data-schema: 4 -->` or a line
/// `cyw-data-schema: 4`. Release notes are not signed: a forged value can only make CYW *more* careful
/// (isolate / refuse), never run anything.
pub fn declared_schema(notes: &str) -> Option<u32> {
    let re = regex::Regex::new(r"(?i)cyw[-_]data[-_]schema\s*[:=]\s*(\d{1,9})").ok()?;
    re.captures(notes).and_then(|c| c[1].parse().ok())
}

/// Data compatibility class of a version: `schema:N` when the release declares one, else SemVer-derived —
/// `semver:1` for 1.x.y (major), `semver:0.3` for 0.3.x (in 0.x every minor may break data).
pub fn derive_compat(tag: &str, declared: Option<u32>) -> String {
    if let Some(n) = declared {
        return format!("schema:{n}");
    }
    match parse_version(tag) {
        Some(v) if v.major > 0 => format!("semver:{}", v.major),
        Some(v) => format!("semver:0.{}", v.minor),
        None => format!("tag:{}", tag.trim().to_ascii_lowercase()),
    }
}

/// Order of data classes: newer data formats compare greater. Declared schemas are newer than derived ones
/// (a product that starts declaring schemas does so going forward). Unknown forms are incomparable (`None`).
pub fn compare_compat(a: &str, b: &str) -> Option<std::cmp::Ordering> {
    fn key(s: &str) -> Option<(u8, u64, u64)> {
        if let Some(n) = s.strip_prefix("schema:") {
            return n.parse().ok().map(|n| (2, n, 0));
        }
        let v = s.strip_prefix("semver:")?;
        let mut it = v.split('.');
        let a: u64 = it.next()?.parse().ok()?;
        let b: u64 = match it.next() {
            Some(x) => x.parse().ok()?,
            None => 0,
        };
        Some((1, a, b))
    }
    if a == b {
        return Some(std::cmp::Ordering::Equal);
    }
    Some(key(a)?.cmp(&key(b)?))
}

/// Bring installed.json up to `DB_SCHEMA`. Returns true when something changed (the caller saves).
/// * every version gets its channel (from the tag) and data class (SemVer-derived: earlier releases declared none);
/// * the default version must exist: if it vanished from the list, the newest installed version becomes default;
/// * nothing is downloaded, moved or deleted.
pub fn migrate(db: &mut InstalledDb) -> bool {
    let mut changed = false;
    for app in db.apps.values_mut() {
        for v in &mut app.versions {
            if v.channel.is_none() {
                v.channel = Some(classify_tag(&v.tag, false));
                changed = true;
            }
            if v.data_compat.is_none() {
                v.data_compat = Some(derive_compat(&v.tag, None));
                changed = true;
            }
        }
        if app.current_version().is_none() {
            if let Some(v) = app.versions.iter().max_by(|a, b| compare_tags(&a.tag, &b.tag)) {
                app.current = v.tag.clone();
                changed = true;
            }
        }
    }
    if db.schema < DB_SCHEMA {
        db.schema = DB_SCHEMA;
        changed = true;
    }
    changed
}

/// Release notes kept with an installed version (bounded: notes are shown offline, not archived).
pub fn clip_notes(notes: &str) -> String {
    const MAX: usize = 32 * 1024;
    if notes.len() <= MAX {
        return notes.to_string();
    }
    let mut end = MAX;
    while !notes.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n…", &notes[..end])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::Channel;
    use crate::install::{InstalledApp, InstalledVersion};
    use std::cmp::Ordering;

    #[test]
    fn version_refs() {
        let r = VersionRef::parse("PikaraScienceStudio@v0.3.4").unwrap();
        assert_eq!((r.product.as_str(), r.tag.as_deref()), ("PikaraScienceStudio", Some("v0.3.4")));
        assert_eq!(VersionRef::parse("runX").unwrap().tag, None);
        assert_eq!(VersionRef::parse("runX@latest").unwrap().tag, None);
        assert_eq!(VersionRef::parse("ce:alice/Hello@1.0.0").unwrap().product, "ce:alice/Hello");
        for bad in ["@v1", "runX@", "runX@../x", "runX@a/b", "runX@a b", "runX@v1@v2"] {
            assert!(VersionRef::parse(bad).is_err(), "{bad}");
        }
        assert!(tags_equal("v0.3.4", "0.3.4") && tags_equal("V0.4.0-BETA", "v0.4.0-beta") && !tags_equal("v0.3.4", "v0.3.40"));
    }

    #[test]
    fn data_classes() {
        assert_eq!(derive_compat("v0.3.4", None), "semver:0.3");
        assert_eq!(derive_compat("v0.3.0", None), derive_compat("v0.3.9-beta", None));
        assert_eq!(derive_compat("v2.1.0", None), "semver:2");
        assert_eq!(derive_compat("v2.1.0", Some(7)), "schema:7");
        assert_eq!(declared_schema("Fixes\n<!-- cyw-data-schema: 12 -->"), Some(12));
        assert_eq!(declared_schema("CYW_DATA_SCHEMA=3"), Some(3));
        assert_eq!(declared_schema("no marker"), None);
        assert_eq!(compare_compat("semver:0.4", "semver:0.3"), Some(Ordering::Greater));
        assert_eq!(compare_compat("semver:1", "semver:0.9"), Some(Ordering::Greater));
        assert_eq!(compare_compat("schema:1", "semver:3"), Some(Ordering::Greater));
        assert_eq!(compare_compat("schema:2", "schema:10"), Some(Ordering::Less));
        assert_eq!(compare_compat("tag:x", "semver:1"), None);
        assert_eq!(compare_compat("tag:x", "tag:x"), Some(Ordering::Equal));
    }

    #[test]
    fn legacy_db_is_migrated_in_place_and_idempotently() {
        // installed.json as CYW 0.1.x wrote it: no schema, no per-version channel / data class
        let legacy = r#"{"apps":{"PikaraScienceStudio":{"productId":"PikaraScienceStudio","current":"v0.3.4","versions":[
            {"tag":"v0.3.4","dir":"C:/d/apps/PikaraScienceStudio/v0.3.4","launch":"C:/d/apps/PikaraScienceStudio/v0.3.4/PikaraScienceStudio.exe","kind":"portable","assetName":"PikaraScienceStudio.exe","size":21617152,"verification":{"sha256":"ab","githubDigest":{"status":"passed","detail":""},"checksumFile":{"status":"passed","detail":""},"signature":{"status":"not-configured","detail":""}},"installedAt":1},
            {"tag":"v0.2.1-alpha","dir":"C:/d/apps/PikaraScienceStudio/v0.2.1-alpha","launch":"C:/d/apps/PikaraScienceStudio/v0.2.1-alpha/PikaraScienceStudio.exe","kind":"portable","assetName":"PikaraScienceStudio.exe","size":1,"verification":{"sha256":"cd","githubDigest":{"status":"passed","detail":""},"checksumFile":{"status":"not-available","detail":""},"signature":{"status":"not-configured","detail":""}},"installedAt":0}
            ],"onPath":false}}}"#;
        let mut db: InstalledDb = serde_json::from_str(legacy).unwrap();
        assert_eq!(db.schema, 0);
        assert!(migrate(&mut db));
        let a = &db.apps["PikaraScienceStudio"];
        assert_eq!(db.schema, DB_SCHEMA);
        assert_eq!(a.current, "v0.3.4", "default unchanged");
        assert!(!a.default_pinned);
        assert_eq!(a.versions[0].channel, Some(Channel::Stable));
        assert_eq!(a.versions[1].channel, Some(Channel::Alpha));
        assert_eq!(a.versions[1].data_compat.as_deref(), Some("semver:0.2"));
        assert_eq!(a.versions[0].dir, std::path::PathBuf::from("C:/d/apps/PikaraScienceStudio/v0.3.4"), "no folder moved");
        assert_eq!(a.versions[0].verification.sha256, "ab", "verification record kept");
        assert!(!migrate(&mut db), "idempotent");
        // the historical field names are still written, so earlier CYW builds keep reading the file
        let j = serde_json::to_value(&db).unwrap();
        assert_eq!(j["apps"]["PikaraScienceStudio"]["current"], "v0.3.4");
        assert!(j["apps"]["PikaraScienceStudio"]["versions"][0]["launch"].is_string());
    }

    #[test]
    fn missing_default_falls_back_to_newest() {
        let mut db = InstalledDb::default();
        let v = |t: &str| InstalledVersion { tag: t.into(), ..Default::default() };
        db.apps.insert("X".into(), InstalledApp { product_id: "X".into(), current: "v9".into(), versions: vec![v("v1.0.0"), v("v1.2.0")], ..Default::default() });
        migrate(&mut db);
        assert_eq!(db.apps["X"].current, "v1.2.0");
    }
}
