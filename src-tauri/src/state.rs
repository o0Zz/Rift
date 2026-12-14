//! Rift's own state files (session, settings, prompts, histories): written whole through a temp file, with
//! rolling backups, and the JSON files the frontend owns the shape of.

use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde_json::Value;

/// Writes `bytes` to `path` through `<path>.tmp` + rename: a crash mid-write never leaves a cut file.
/// Creates the parent folder if needed.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(tmp, path)
}

/// Rolling copies kept per state file (`backups/<stem>-<UTC time>.json`): a bad save can be undone by hand.
pub const BACKUPS_KEPT: usize = 20;

/// The folder holding the backups of the state file `path`.
pub fn backups_dir(path: &Path) -> PathBuf {
    path.with_file_name("backups")
}

/// Copies the state file `path` (if it exists) to its backups folder, keeping the newest `BACKUPS_KEPT`.
pub fn backup(path: &Path) -> std::io::Result<()> {
    let Ok(bytes) = std::fs::read(path) else {
        return Ok(()); // nothing saved yet
    };
    let dir = backups_dir(path);
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let name = format!("{stem}-{}.json", stamp(std::time::SystemTime::now()));
    write_atomic(&dir.join(name), &bytes)?;
    // Names sort by time: drop the oldest beyond the limit.
    let prefix = format!("{stem}-");
    let mut copies: Vec<PathBuf> = std::fs::read_dir(&dir)?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name().is_some_and(|n| {
                let n = n.to_string_lossy();
                n.starts_with(&prefix) && n.ends_with(".json")
            })
        })
        .collect();
    copies.sort();
    let extra = copies.len().saturating_sub(BACKUPS_KEPT);
    for old in &copies[..extra] {
        let _ = std::fs::remove_file(old);
    }
    Ok(())
}

/// `2026-11-13_07-25-47-123Z` (UTC): sortable, valid in a file name on every OS.
pub fn stamp(t: std::time::SystemTime) -> String {
    let ms = t
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let (days, rest) = ((ms / 86_400_000) as i64, ms % 86_400_000);
    // Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let (h, m, s, milli) = (
        rest / 3_600_000,
        rest / 60_000 % 60,
        rest / 1000 % 60,
        rest % 1000,
    );
    format!("{year:04}-{month:02}-{day:02}_{h:02}-{m:02}-{s:02}-{milli:03}Z")
}

/// The JSON file at `path`, or the default value if it is missing or unreadable.
pub fn read_json_or_default<T: DeserializeOwned + Default>(path: &Path) -> T {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// A number no other process can guess: in the names of the pipe and of the shell init folder, which another
/// user could otherwise create first under a shared temp folder.
pub fn nonce() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    std::collections::hash_map::RandomState::new()
        .build_hasher()
        .finish()
}

/// The per-user runtime folder when there is one (only this user can use it), else the temp folder.
pub fn runtime_dir() -> PathBuf {
    std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

/// A JSON file the frontend owns the shape of (settings.json, prompts.json), kept apart from session.json so
/// it can be edited by hand.
pub struct JsonFile(pub PathBuf);

impl JsonFile {
    /// The saved value, or `null` (frontend defaults) if missing or unreadable.
    pub fn load(&self) -> Value {
        read_json_or_default(&self.0)
    }

    /// Saves a changed value; the file it replaces goes to the rolling backups first.
    pub fn save(&self, value: &Value) -> std::io::Result<()> {
        let json = serde_json::to_vec_pretty(value)?;
        if std::fs::read(&self.0).is_ok_and(|old| old == json) {
            return Ok(());
        }
        let _ = backup(&self.0); // a backup that fails must not stop the save
        write_atomic(&self.0, &json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stamps_are_utc_and_sortable() {
        let at = |ms: u64| stamp(std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms));
        assert_eq!(at(0), "1970-01-01_00-00-00-000Z");
        // 2026-11-13T07:25:47.123Z
        assert_eq!(at(1_794_554_747_123), "2026-11-13_07-25-47-123Z");
        assert_eq!(at(951_782_400_000), "2000-02-29_00-00-00-000Z");
    }

    #[test]
    fn backups_roll_and_keep_the_newest() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("session.json");
        backup(&path).unwrap(); // nothing saved yet: no copy
        assert!(!backups_dir(&path).exists());
        // Another state file's copies share the folder and are never pruned with these.
        std::fs::create_dir_all(backups_dir(&path)).unwrap();
        std::fs::write(
            backups_dir(&path).join("settings-1970-01-01_00-00-00-000Z.json"),
            "{}",
        )
        .unwrap();
        for i in 0..BACKUPS_KEPT + 5 {
            std::fs::write(&path, format!("{{\"n\":{i}}}")).unwrap();
            backup(&path).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(2)); // distinct names
        }
        let mut names: Vec<String> = std::fs::read_dir(backups_dir(&path))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names.len(), BACKUPS_KEPT + 1);
        assert!(names.contains(&"settings-1970-01-01_00-00-00-000Z.json".into()));
        let oldest = names.iter().find(|n| n.starts_with("session-")).unwrap();
        let first = std::fs::read_to_string(backups_dir(&path).join(oldest)).unwrap();
        assert_eq!(first, "{\"n\":5}", "the 5 oldest copies are gone");
    }

    #[test]
    fn saves_and_loads_settings() {
        let dir = tempfile::tempdir().unwrap();
        let file = JsonFile(dir.path().join("sub").join("settings.json"));
        assert_eq!(file.load(), Value::Null);
        let s = json!({ "theme": "light", "keys": { "newTab": ["Ctrl+Shift+T"] } });
        file.save(&s).unwrap();
        assert_eq!(file.load(), s);
    }

    #[test]
    fn each_change_backs_up_the_previous_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = JsonFile(dir.path().join("prompts.json"));
        let backups = || {
            let mut v: Vec<String> = std::fs::read_dir(backups_dir(&file.0))
                .map(|d| {
                    d.map(|e| std::fs::read_to_string(e.unwrap().path()).unwrap())
                        .collect()
                })
                .unwrap_or_default();
            v.sort();
            v
        };
        file.save(&json!({ "a": 1 })).unwrap();
        assert!(backups().is_empty(), "nothing to back up the first time");
        file.save(&json!({ "a": 1 })).unwrap();
        assert!(backups().is_empty(), "same content: no write, no copy");
        file.save(&json!({ "a": 2 })).unwrap();
        assert_eq!(
            backups(),
            [serde_json::to_string_pretty(&json!({ "a": 1 })).unwrap()]
        );
        assert_eq!(file.load(), json!({ "a": 2 }));
    }

    #[test]
    fn unreadable_file_means_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let file = JsonFile(dir.path().join("settings.json"));
        std::fs::write(&file.0, "{ broken").unwrap();
        assert_eq!(file.load(), Value::Null);
    }
}
