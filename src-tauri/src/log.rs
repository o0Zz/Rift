//! `rift.log`, in the app data folder: rare events only (page loads, shell exits, tab count drops, the
//! freeze), to tell later what happened to lost tabs.

use std::io::Write;
use std::path::{Path, PathBuf};

/// The log past this size starts over (the previous one kept as `rift.log.old`).
const LOG_MAX: u64 = 512 * 1024;

#[derive(Clone)]
pub struct Log(PathBuf);

impl Log {
    /// The log next to the state file `path`.
    pub fn beside(path: &Path) -> Self {
        Log(path.with_file_name("rift.log"))
    }

    /// Adds one line, with the time.
    pub fn note(&self, line: &str) {
        let log = &self.0;
        if std::fs::metadata(log).is_ok_and(|m| m.len() > LOG_MAX) {
            let _ = std::fs::rename(log, log.with_extension("log.old"));
        }
        let stamp = crate::state::stamp(std::time::SystemTime::now());
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(log)
        {
            let _ = writeln!(f, "{stamp} {line}");
        }
    }
}
