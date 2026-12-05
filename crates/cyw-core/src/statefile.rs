//! installed.json and settings.json on disk.
//!
//! Rules (after a debug build migrated a user's real files into a form CYW 0.1.3 could no longer read):
//! * **Readable by CYW 0.1.x.** The on-disk form keeps the identifiers CYW 0.1.x uses (`legacyIds[0]`, e.g.
//!   `pikara-science-studio`, `runx`); this version maps them to the current identifiers in memory only
//!   (`ids::migrate_*`). Values CYW 0.1.x cannot parse (the `nightly` channel) are written to separate keys it
//!   ignores. Added fields are fine: CYW 0.1.x ignores unknown fields.
//! * **Nothing is dropped.** An app entry this version cannot parse is kept verbatim and written back unchanged;
//!   unknown top-level fields are kept too.
//! * **Migration is backed up and transactional.** When loading changes a file's bytes, the original files are
//!   first copied to `backups/`, the new contents are written to flushed temp files and renamed over the
//!   originals; on any failure every file is restored, byte-identical.

use crate::catalog::Product;
use crate::install::{InstalledApp, InstalledDb};
use crate::settings::Settings;
use serde_json::{Map, Value};
use std::io::Write as _;
use std::path::{Path, PathBuf};

/// Folder (inside the data folder) for the automatic pre-migration backups.
pub const BACKUP_DIR: &str = "backups";

/// The identifier CYW 0.1.x used for an official product (first legacy id), else the id itself.
fn disk_id(catalog: &[Product], id: &str, source: crate::source::Source) -> String {
    if source != crate::source::Source::Official {
        return id.to_string();
    }
    crate::ids::find(catalog, id).and_then(|p| p.legacy_ids.first()).cloned().unwrap_or_else(|| id.to_string())
}

// ---------------------------------------------------------------- installed.json

/// Parse installed.json leniently: each app entry is parsed on its own; entries that fail are kept verbatim in
/// `opaque`. Only a file that is not a JSON object (or whose `apps` is not an object) is an error.
pub fn parse_installed(bytes: &[u8]) -> Result<InstalledDb, String> {
    let v: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let Value::Object(mut top) = v else { return Err("installed.json is not a JSON object".into()) };
    let apps = top.remove("apps").unwrap_or(Value::Object(Map::new()));
    let Value::Object(apps) = apps else { return Err("installed.json: `apps` is not an object".into()) };
    let schema = match top.remove("schema") {
        None | Some(Value::Null) => 0,
        Some(s) => s.as_u64().ok_or("installed.json: `schema` is not a number")? as u32,
    };
    let mut db = InstalledDb { schema, ..Default::default() };
    db.extra = top.into_iter().collect();
    for (k, a) in apps {
        match serde_json::from_value::<InstalledApp>(a.clone()) {
            Ok(app) => {
                db.apps.insert(k, app);
            }
            Err(e) => {
                eprintln!("[cyw] installed.json: entry `{k}` is kept unchanged (not understood by this version: {e})");
                db.opaque.insert(k, a);
            }
        }
    }
    Ok(db)
}

/// The on-disk form of `db` (see the module rules).
pub fn installed_to_disk(db: &InstalledDb, catalog: &[Product]) -> Value {
    let mut apps = Map::new();
    for (k, v) in &db.opaque {
        apps.insert(k.clone(), v.clone());
    }
    for (k, app) in &db.apps {
        let mut val = serde_json::to_value(app).expect("InstalledApp serializes");
        let mut key = disk_id(catalog, k, app.source);
        if key != *k {
            val["productId"] = Value::String(key.clone());
        }
        if apps.contains_key(&key) {
            // an entry kept verbatim already uses that key: never overwrite it, keep this one under its own id
            key = k.clone();
            val["productId"] = Value::String(app.product_id.clone());
        }
        apps.insert(key, val);
    }
    let mut top: Map<String, Value> = db.extra.clone().into_iter().collect();
    top.insert("schema".into(), Value::from(db.schema));
    top.insert("apps".into(), Value::Object(apps));
    Value::Object(top)
}

// ---------------------------------------------------------------- settings.json

const NIGHTLY_CHANNELS: &str = "nightlyChannels";
const DEFAULT_NIGHTLY: &str = "defaultChannelNightly";

pub fn parse_settings(bytes: &[u8]) -> Result<Settings, String> {
    let mut v: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let Some(top) = v.as_object_mut() else { return Err("settings.json is not a JSON object".into()) };
    let nightly = top.remove(NIGHTLY_CHANNELS);
    if let Some(Value::Array(ids)) = nightly {
        let ch = top.entry("channels").or_insert_with(|| Value::Object(Map::new()));
        if let Some(ch) = ch.as_object_mut() {
            for id in ids.into_iter().filter_map(|x| x.as_str().map(String::from)) {
                ch.insert(id, Value::String("nightly".into()));
            }
        }
    }
    if top.remove(DEFAULT_NIGHTLY) == Some(Value::Bool(true)) {
        top.insert("defaultChannel".into(), Value::String("nightly".into()));
    }
    serde_json::from_value(v).map_err(|e| e.to_string())
}

/// The on-disk form of `s`: channel choices under CYW 0.1.x identifiers, `nightly` (unknown to CYW 0.1.x, which
/// would reject the whole file) moved to keys it ignores.
pub fn settings_to_disk(s: &Settings, catalog: &[Product]) -> Value {
    let mut v = serde_json::to_value(s).expect("Settings serializes");
    let top = v.as_object_mut().expect("Settings is an object");
    let mut nightly = vec![];
    if let Some(Value::Object(ch)) = top.remove("channels") {
        let mut out = Map::new();
        for (k, c) in ch {
            let key = disk_id(catalog, &k, crate::source::Source::Official);
            let key = if out.contains_key(&key) { k } else { key };
            if c == "nightly" {
                nightly.push(Value::String(key));
            } else {
                out.insert(key, c);
            }
        }
        top.insert("channels".into(), Value::Object(out));
    }
    if !nightly.is_empty() {
        top.insert(NIGHTLY_CHANNELS.into(), Value::Array(nightly));
    }
    if top.get("defaultChannel") == Some(&Value::String("nightly".into())) {
        top.insert("defaultChannel".into(), Value::String("alpha".into()));
        top.insert(DEFAULT_NIGHTLY.into(), Value::Bool(true));
    }
    v
}

// ---------------------------------------------------------------- load / save

pub fn to_bytes(v: &Value) -> Vec<u8> {
    serde_json::to_vec_pretty(v).expect("JSON value serializes")
}

/// A file that exists but cannot be parsed is moved aside (never silently overwritten), as `util::load_json`.
fn read_or_move_aside<T: Default>(path: &Path, parse: impl Fn(&[u8]) -> Result<T, String>) -> (T, Option<Vec<u8>>) {
    match std::fs::read(path) {
        Ok(bytes) => match parse(&bytes) {
            Ok(v) => (v, Some(bytes)),
            Err(e) => {
                eprintln!("[cyw] {} is corrupt ({e}); moving aside", path.display());
                let _ = std::fs::rename(path, path.with_extension(format!("corrupt-{}", crate::util::now_secs())));
                (T::default(), None)
            }
        },
        Err(_) => (T::default(), None),
    }
}

/// Load installed.json; also returns the bytes read (None if the file is absent or was moved aside).
pub fn load_installed(path: &Path) -> (InstalledDb, Option<Vec<u8>>) {
    read_or_move_aside(path, parse_installed)
}

pub fn load_settings(path: &Path) -> (Settings, Option<Vec<u8>>) {
    read_or_move_aside(path, parse_settings)
}

pub fn save_installed(path: &Path, db: &InstalledDb, catalog: &[Product]) -> std::io::Result<()> {
    write_atomic(path, &to_bytes(&installed_to_disk(db, catalog)))
}

pub fn save_settings(path: &Path, s: &Settings, catalog: &[Product]) -> std::io::Result<()> {
    write_atomic(path, &to_bytes(&settings_to_disk(s, catalog)))
}

/// Temp file next to `path`, flushed to disk, then renamed over it. The temp file is removed on failure.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = tmp_name(path, "tmp");
    let r = write_synced(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, path));
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
}

fn write_synced(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut f = std::fs::File::create(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

fn tmp_name(path: &Path, what: &str) -> PathBuf {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    path.with_file_name(format!("{name}.{what}-{}", std::process::id()))
}

// ---------------------------------------------------------------- transactional migration

/// One file of a migration: its path, the bytes read before migrating (None = it did not exist) and the new bytes.
pub struct Change {
    pub path: PathBuf,
    pub before: Option<Vec<u8>>,
    pub after: Vec<u8>,
}

/// Step of [`commit`] (for fault-injection tests).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Backup(usize),
    Temp(usize),
    Rename(usize),
}

/// Replace several files as one unit, after backing up their current contents to `<backup_dir>/<name>.<stamp>.bak`.
/// Returns the backup files written. On failure every file is left exactly as it was (byte-identical).
/// Refuses when a file changed on disk since it was read (another process wrote it meanwhile).
pub fn commit(changes: &[Change], backup_dir: &Path) -> anyhow::Result<Vec<PathBuf>> {
    commit_with(changes, backup_dir, &|_| Ok(()))
}

pub(crate) fn commit_with(changes: &[Change], backup_dir: &Path, fault: &dyn Fn(Step) -> std::io::Result<()>) -> anyhow::Result<Vec<PathBuf>> {
    let stamp = format!("{}-{}", crate::util::now_secs(), std::process::id());
    let mut backups = vec![];
    let mut temps: Vec<PathBuf> = vec![];
    let mut renamed: Vec<usize> = vec![];
    let result = (|| -> anyhow::Result<()> {
        for (i, c) in changes.iter().enumerate() {
            if std::fs::read(&c.path).ok() != c.before {
                anyhow::bail!("{} 在讀取後被其他程式修改，未進行轉換", c.path.display());
            }
            if let Some(b) = &c.before {
                fault(Step::Backup(i))?;
                std::fs::create_dir_all(backup_dir)?;
                let name = c.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                let dest = backup_dir.join(format!("{name}.{stamp}.bak"));
                write_atomic(&dest, b)?;
                if std::fs::read(&dest)? != *b {
                    anyhow::bail!("備份 {} 驗證失敗", dest.display());
                }
                backups.push(dest);
            }
        }
        for (i, c) in changes.iter().enumerate() {
            let t = tmp_name(&c.path, "migrate");
            temps.push(t.clone());
            fault(Step::Temp(i))?;
            write_synced(&t, &c.after)?;
        }
        for (i, c) in changes.iter().enumerate() {
            fault(Step::Rename(i))?;
            std::fs::rename(&temps[i], &c.path)?;
            renamed.push(i);
        }
        Ok(())
    })();
    if let Err(e) = result {
        for t in &temps {
            let _ = std::fs::remove_file(t);
        }
        let mut restore_errors = vec![];
        for &i in renamed.iter().rev() {
            let c = &changes[i];
            let r = match &c.before {
                Some(b) => write_atomic(&c.path, b),
                None => std::fs::remove_file(&c.path),
            };
            if let Err(re) = r {
                restore_errors.push(format!("{}: {re}", c.path.display()));
            }
        }
        if restore_errors.is_empty() {
            anyhow::bail!("資料格式轉換失敗，原始檔案未變更：{e}");
        }
        anyhow::bail!("資料格式轉換失敗：{e}；還原失敗：{}。備份在 {}", restore_errors.join("; "), backup_dir.display());
    }
    Ok(backups)
}

#[cfg(test)]
mod tests;
