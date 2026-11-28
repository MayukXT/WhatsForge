//! Append-only log for the resident loader.
//!
//! What must never appear here: message bodies, contact names, phone numbers,
//! JIDs, or the debugging port. The port is a live handle on the user's
//! WhatsApp session; a log file that hands it to anything reading logs is a
//! security bug, not a convenience.

use std::fs::{create_dir_all, File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use crate::win::timestamp;

static SINK: Mutex<Option<PathBuf>> = Mutex::new(None);

/// One megabyte is a lot of lines at this volume; when it is reached the file
/// starts over rather than growing forever on a machine nobody is watching.
const MAX_BYTES: u64 = 1024 * 1024;

pub fn to_file(path: PathBuf) {
    if let Some(parent) = path.parent() {
        let _ = create_dir_all(parent);
    }
    if std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) > MAX_BYTES {
        let _ = File::create(&path);
    }
    *SINK.lock().unwrap() = Some(path);
}

fn emit(level: &str, scope: &str, message: &str) {
    let line = format!("{} {level:<5} {scope}: {message}\n", timestamp());

    // In a debug build there is a console attached and this is the fast path to
    // seeing what the loader is doing.
    #[cfg(debug_assertions)]
    eprint!("{line}");

    let sink = SINK.lock().unwrap();
    if let Some(path) = sink.as_ref() {
        if std::fs::metadata(path).map(|m| m.len()).unwrap_or(0) > MAX_BYTES {
            let _ = File::create(path);
        }
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = file.write_all(line.as_bytes());
        }
    }
}

pub fn info(scope: &str, message: impl AsRef<str>) {
    emit("info", scope, message.as_ref());
}

pub fn warn(scope: &str, message: impl AsRef<str>) {
    emit("warn", scope, message.as_ref());
}

pub fn error(scope: &str, message: impl AsRef<str>) {
    emit("error", scope, message.as_ref());
}
