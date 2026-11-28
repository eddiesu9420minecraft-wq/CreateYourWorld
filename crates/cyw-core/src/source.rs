//! Where a package comes from — **official** (the bundled Pikara catalog, Pikara keys) or **ce** (the CYW-CE
//! community index, signed by the CE root key, artifacts signed by reviewed author keys).
//!
//! The source is fixed when a catalog entry, download job or installed record is created and is never derived
//! from the UI mode. Trust decisions (which key verifies what, which index an update comes from) look only at
//! the source. Switching the mode changes what the UI and CLI show by default, nothing else.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// Pikara official software (bundled catalog). Existing records without a source are official.
    #[default]
    Official,
    /// CYW-CE community software.
    Ce,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Official => "official",
            Source::Ce => "ce",
        }
    }
}

/// Which catalog / feedback board / developer features the UI and CLI show by default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// First launch default.
    #[default]
    Official,
    Ce,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Official => "official",
            Mode::Ce => "ce",
        }
    }
}

pub const CE_PREFIX: &str = "ce:";

/// A parsed CE package id `ce:<namespace>/<Name>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CeId {
    pub namespace: String,
    pub name: String,
}

impl CeId {
    pub fn id(&self) -> String {
        format!("{CE_PREFIX}{}/{}", self.namespace, self.name)
    }
}

fn valid_namespace(s: &str) -> bool {
    (3..=32).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') && !s.starts_with('-') && !s.ends_with('-')
}

fn valid_name(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

/// Parse a CE id. Strict: lowercase `ce:` prefix, namespace `[a-z0-9-]{3,32}`, name `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`.
pub fn parse_ce(id: &str) -> Option<CeId> {
    let rest = id.strip_prefix(CE_PREFIX)?;
    let (ns, name) = rest.split_once('/')?;
    (valid_namespace(ns) && valid_name(name)).then(|| CeId { namespace: ns.to_string(), name: name.to_string() })
}

/// Does this id claim to be a CE id (even a malformed one)? Such ids are never official.
pub fn looks_ce(id: &str) -> bool {
    id.trim().to_ascii_lowercase().starts_with(CE_PREFIX)
}

/// Names no CE namespace or package may use (official products and the platform's own names).
pub const RESERVED: &[&str] = &["pikara", "cyw", "cyws", "cywce", "createyourworld", "official", "runx", "pikarasciencestudio", "admin", "system"];

/// Lowercase, alphanumerics only — `Pikara-Science_Studio` and `pikarasciencestudio` compare equal.
pub fn normalize(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect()
}

/// A CE namespace/name that would impersonate an official product or the platform.
pub fn is_reserved(s: &str, official_names: &[String]) -> bool {
    let n = normalize(s);
    if n.is_empty() {
        return true;
    }
    RESERVED.iter().any(|r| n == *r || (matches!(*r, "createyourworld" | "runx" | "pikara") && n.starts_with(r)))
        || official_names.iter().any(|o| normalize(o) == n)
}

/// File-system / lock key of a package. Official ids keep their historical folder names; CE ids live under
/// `@ce@<namespace>@<Name>`, which an official id (letters and digits only) can never produce.
pub fn fs_key(id: &str) -> String {
    match parse_ce(id) {
        Some(c) => format!("@ce@{}@{}", c.namespace, c.name),
        None => crate::util::sanitize_component(id),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ce_ids() {
        let c = parse_ce("ce:alice/Hello.App").unwrap();
        assert_eq!((c.namespace.as_str(), c.name.as_str()), ("alice", "Hello.App"));
        assert_eq!(c.id(), "ce:alice/Hello.App");
        for bad in ["CE:alice/x", "ce:Al/x", "ce:al/x", "ce:alice/", "ce:alice/../x", "ce:alice/x/y", "ce:-ali/x", "ce:alice/.x", "alice/x", "ce:alice\\x", "ce:a lice/x"] {
            assert!(parse_ce(bad).is_none(), "{bad}");
        }
        assert!(looks_ce("CE:whatever"));
        assert!(!looks_ce("PikaraScienceStudio"));
    }

    #[test]
    fn reserved_names_cover_official_products() {
        let official = vec!["PikaraScienceStudio".to_string(), "runX".to_string(), "RunXStudio".to_string()];
        for s in ["runX", "RUNX", "run-x", "Run_X_Studio", "Pikara-Science-Studio", "pikara-tools", "CreateYourWorld2", "cyw", "CYWS", "official", ""] {
            assert!(is_reserved(s, &official), "{s}");
        }
        for s in ["hello", "alice-tools", "notepad", "runner"] {
            assert!(!is_reserved(s, &official), "{s}");
        }
    }

    #[test]
    fn fs_keys_never_collide() {
        assert_eq!(fs_key("PikaraScienceStudio"), "PikaraScienceStudio");
        assert_eq!(fs_key("ce:alice/Hello"), "@ce@alice@Hello");
        // an official id can't produce the CE form, and a CE package named like an official one stays separate
        assert_ne!(fs_key("ce:alice/runX"), fs_key("runX"));
        assert!(!fs_key("@ce@alice@Hello").starts_with('@'));
    }
}
