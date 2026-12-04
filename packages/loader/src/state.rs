//! Durable, atomic disk vault for WhatsForge user state and uploaded sound assets.
//!
//! Stored under `%LOCALAPPDATA%\WhatsForge\state\` (completely outside WhatsApp's
//! `EBWebView` profile) so account logouts and app updates never erase user
//! settings, Focus Lock sessions, or uploaded chimes.

use std::io::Write;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{bail, Context, Result};
use serde_json::Value;
use windows::core::PCWSTR;
use windows::Win32::Storage::FileSystem::{
    MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
};

pub const MAX_PROFILE_BYTES: usize = 2_000_000;
pub const MAX_SOUND_JSON_BYTES: usize = 15_000_000;
pub const MAX_SOUND_FILES: usize = 50;

const PROFILE_FILE: &str = "profile.json";
const PROFILE_BACKUP_FILE: &str = "profile.bak.json";
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn is_valid_profile(value: &Value) -> bool {
    value.is_object() && value.get("settings").is_some_and(Value::is_object)
}

fn read_valid_profile(path: &Path) -> Option<(Vec<u8>, Value)> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_PROFILE_BYTES as u64 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    is_valid_profile(&value).then_some((bytes, value))
}

/// Loads the durable profile snapshot, falling back to `profile.bak.json` if
/// the primary file is missing or corrupted. Never modifies or deletes backups.
pub fn load_profile(state_dir: &Path) -> Option<Value> {
    if let Some((_, value)) = read_valid_profile(&state_dir.join(PROFILE_FILE)) {
        return Some(value);
    }
    read_valid_profile(&state_dir.join(PROFILE_BACKUP_FILE)).map(|(_, value)| value)
}

pub fn unique_temp_path(target: &Path) -> PathBuf {
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("whatsforge");
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    parent.join(format!("{name}.{pid}.{seq}.tmp"))
}

fn write_and_sync(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = std::fs::File::create(path)
        .with_context(|| format!("could not create temporary file {}", path.display()))?;
    if let Err(err) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(err).with_context(|| format!("could not flush {}", path.display()));
    }
    Ok(())
}

fn to_wide_path(path: &Path) -> Vec<u16> {
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

pub fn replace_file(src_tmp: &Path, dst: &Path) -> Result<()> {
    let src_w = to_wide_path(src_tmp);
    let dst_w = to_wide_path(dst);
    // Win32 atomic replace avoids the delete-before-rename window where a crash could lose `dst`.
    unsafe {
        MoveFileExW(
            PCWSTR(src_w.as_ptr()),
            PCWSTR(dst_w.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    }
    .with_context(|| format!("could not move {} into {}", src_tmp.display(), dst.display()))
}

pub fn write_atomic_bytes(dst: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = unique_temp_path(dst);
    write_and_sync(&tmp, bytes)?;
    if let Err(err) = replace_file(&tmp, dst) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// Atomically persists a validated profile JSON snapshot with a rolling
/// `profile.bak.json` backup.
pub fn save_profile(state_dir: &Path, raw: &str) -> Result<Value> {
    if raw.len() > MAX_PROFILE_BYTES {
        bail!("profile payload exceeds {MAX_PROFILE_BYTES} bytes");
    }
    let value: Value =
        serde_json::from_str(raw).context("profile payload is not valid JSON")?;
    if !is_valid_profile(&value) {
        bail!("profile payload must be a JSON object containing a settings object");
    }

    let bytes = serde_json::to_vec(&value).context("could not serialize profile JSON")?;
    if bytes.len() > MAX_PROFILE_BYTES {
        bail!("serialized profile exceeds {MAX_PROFILE_BYTES} bytes");
    }

    std::fs::create_dir_all(state_dir)
        .with_context(|| format!("could not create state directory {}", state_dir.display()))?;

    let dst = state_dir.join(PROFILE_FILE);
    let bak = state_dir.join(PROFILE_BACKUP_FILE);

    // Preserve any existing valid primary snapshot in profile.bak.json before overwriting.
    if let Some((existing_bytes, _)) = read_valid_profile(&dst) {
        write_atomic_bytes(&bak, &existing_bytes)?;
    }

    write_atomic_bytes(&dst, &bytes)?;
    Ok(value)
}

/// Strict allowlist for sound asset identifiers: `[A-Za-z0-9:_-]{1,64}`.
pub fn is_valid_sound_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'_' | b'-'))
}

fn sound_file_stem(id: &str) -> Result<String> {
    if !is_valid_sound_id(id) {
        bail!("invalid sound asset id");
    }
    Ok(id.replace(':', "_"))
}

fn sound_file_path(sounds_dir: &Path, id: &str) -> Result<(PathBuf, PathBuf)> {
    let stem = sound_file_stem(id)?;
    Ok((
        sounds_dir.join(format!("{stem}.json")),
        sounds_dir.join(format!("{stem}.json.tmp")),
    ))
}

fn is_valid_sound_record(value: &Value) -> Option<&str> {
    let obj = value.as_object()?;
    let id = obj.get("id")?.as_str()?;
    if !is_valid_sound_id(id) {
        return None;
    }
    let _name = obj.get("name")?.as_str()?;
    let duration = obj.get("duration")?.as_f64()?;
    if !duration.is_finite() || duration <= 0.0 {
        return None;
    }
    let _base64 = obj.get("base64")?.as_str()?;
    Some(id)
}

/// Loads all valid uploaded sound records from the sounds vault (bounded to 12).
pub fn load_sounds(sounds_dir: &Path) -> Vec<Value> {
    let Ok(entries) = std::fs::read_dir(sounds_dir) else {
        return Vec::new();
    };

    let mut records: Vec<(String, Value)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file()
            || path
                .extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.to_ascii_lowercase())
                != Some("json".into())
        {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() > MAX_SOUND_JSON_BYTES as u64 {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        let Some(id) = is_valid_sound_record(&value) else {
            continue;
        };
        records.push((id.to_string(), value));
    }

    records.sort_by(|a, b| a.0.cmp(&b.0));
    records.truncate(MAX_SOUND_FILES);
    records.into_iter().map(|(_, value)| value).collect()
}

/// Saves or updates an uploaded sound record atomically in `sounds_dir`.
pub fn save_sound(sounds_dir: &Path, raw: &str) -> Result<()> {
    if raw.len() > MAX_SOUND_JSON_BYTES {
        bail!("sound payload exceeds {MAX_SOUND_JSON_BYTES} bytes");
    }
    let value: Value = serde_json::from_str(raw).context("sound payload is not valid JSON")?;
    let id = is_valid_sound_record(&value)
        .context("sound payload must contain valid id, name, duration, and base64 fields")?
        .to_string();

    let (dst, _tmp) = sound_file_path(sounds_dir, &id)?;
    std::fs::create_dir_all(sounds_dir)
        .with_context(|| format!("could not create sounds directory {}", sounds_dir.display()))?;

    let target_name = dst.file_name();
    let other_count = std::fs::read_dir(sounds_dir)
        .with_context(|| format!("could not read sounds directory {}", sounds_dir.display()))?
        .flatten()
        .filter(|entry| {
            let path = entry.path();
            path.is_file()
                && path
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .map(|ext| ext.to_ascii_lowercase())
                    == Some("json".into())
                && path.file_name() != target_name
        })
        .count();
    if other_count >= MAX_SOUND_FILES {
        bail!("sound vault limit ({MAX_SOUND_FILES} files) reached");
    }

    let bytes = serde_json::to_vec(&value).context("could not serialize sound JSON")?;
    if bytes.len() > MAX_SOUND_JSON_BYTES {
        bail!("serialized sound exceeds {MAX_SOUND_JSON_BYTES} bytes");
    }

    write_atomic_bytes(&dst, &bytes)?;
    Ok(())
}

/// Deletes an uploaded sound record from `sounds_dir`.
pub fn delete_sound(sounds_dir: &Path, id: &str) -> Result<()> {
    let (dst, tmp) = sound_file_path(sounds_dir, id)?;
    for path in [dst, tmp] {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => {
                return Err(err).with_context(|| format!("could not delete {}", path.display()));
            }
        }
    }
    Ok(())
}

fn escape_js_json(raw: String) -> String {
    raw.replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

/// Builds the lightweight document_start pre-hydration snippet injected before
/// `whatsforge.js` so settings, preferences, Focus Lock, and sound metadata are present
/// on `globalThis` before first paint without blocking boot on multi-megabyte audio strings.
pub fn build_prehydration_script(state_dir: &Path) -> String {
    let profile_json = load_profile(state_dir)
        .and_then(|value| serde_json::to_string(&value).ok())
        .map(escape_js_json)
        .unwrap_or_else(|| "null".to_string());
    let sounds = load_sounds(&state_dir.join("sounds"));
    let meta: Vec<Value> = sounds
        .into_iter()
        .filter_map(|mut value| {
            let obj = value.as_object_mut()?;
            obj.remove("base64");
            Some(value)
        })
        .collect();
    let sounds_json = serde_json::to_string(&meta)
        .map(escape_js_json)
        .unwrap_or_else(|_| "[]".to_string());

    format!(
        "if (location.hostname === 'web.whatsapp.com') {{\n\
         globalThis[Symbol.for(\"whatsforge.host_state\")] = {profile_json};\n\
         globalThis[Symbol.for(\"whatsforge.host_sounds_meta\")] = {sounds_json};\n\
         globalThis[Symbol.for(\"whatsforge.host_vault_ready\")] = true;\n\
         }}"
    )
}

/// Builds a lazy script delivering full audio assets on demand (when IndexedDB needs recovery).
pub fn build_sounds_script(state_dir: &Path) -> String {
    let sounds = load_sounds(&state_dir.join("sounds"));
    let sounds_json = serde_json::to_string(&sounds)
        .map(escape_js_json)
        .unwrap_or_else(|_| "[]".to_string());
    format!(
        "(() => {{ const sounds = {sounds_json}; globalThis[Symbol.for('whatsforge.host_sounds')] = sounds; const notify = globalThis[Symbol.for('whatsforge.host_sounds.updated')]; if (typeof notify === 'function') notify(sounds); return sounds.length; }})()"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "whatsforge-state-test-{name}-{}-{nanos}",
                std::process::id()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn saves_atomically_and_rolls_valid_backup() {
        let dir = TempDir::new("atomic");
        let first = r#"{"version":1,"updatedAt":100,"settings":{"general":{"enabled":true}}}"#;
        let second = r#"{"version":1,"updatedAt":200,"settings":{"general":{"enabled":false}}}"#;

        save_profile(dir.path(), first).unwrap();
        assert_eq!(load_profile(dir.path()).unwrap()["updatedAt"], 100);
        assert!(!dir.path().join(PROFILE_BACKUP_FILE).exists());

        save_profile(dir.path(), second).unwrap();
        assert_eq!(load_profile(dir.path()).unwrap()["updatedAt"], 200);
        let bak_raw = std::fs::read_to_string(dir.path().join(PROFILE_BACKUP_FILE)).unwrap();
        let bak: Value = serde_json::from_str(&bak_raw).unwrap();
        assert_eq!(bak["updatedAt"], 100);
        assert!(!dir.path().join("profile.json.tmp").exists());
    }

    #[test]
    fn falls_back_to_backup_when_primary_is_corrupted_without_deleting_backup() {
        let dir = TempDir::new("fallback");
        let first = r#"{"version":1,"updatedAt":100,"settings":{"themes":{"preset":"oled"}}}"#;
        let second = r#"{"version":1,"updatedAt":200,"settings":{"themes":{"preset":"light"}}}"#;
        save_profile(dir.path(), first).unwrap();
        save_profile(dir.path(), second).unwrap();

        // Corrupt the primary file.
        std::fs::write(dir.path().join(PROFILE_FILE), "{corrupt json").unwrap();
        let recovered = load_profile(dir.path()).expect("should recover from backup");
        assert_eq!(recovered["updatedAt"], 100);
        assert_eq!(recovered["settings"]["themes"]["preset"], "oled");

        // Backup must still exist untouched.
        assert!(dir.path().join(PROFILE_BACKUP_FILE).exists());

        // Saving a new valid state while primary is corrupt must NOT overwrite valid backup with corrupt data.
        let third = r#"{"version":1,"updatedAt":300,"settings":{"themes":{"preset":"nord"}}}"#;
        save_profile(dir.path(), third).unwrap();
        let bak: Value = serde_json::from_str(
            &std::fs::read_to_string(dir.path().join(PROFILE_BACKUP_FILE)).unwrap(),
        )
        .unwrap();
        assert_eq!(bak["updatedAt"], 100);
        assert_eq!(load_profile(dir.path()).unwrap()["updatedAt"], 300);
    }

    #[test]
    fn rejects_oversized_or_invalid_profile_payloads() {
        let dir = TempDir::new("invalid-profile");
        assert!(save_profile(dir.path(), "[]").is_err());
        assert!(save_profile(dir.path(), r#"{"version":1}"#).is_err());
        let huge = format!(
            r#"{{"version":1,"settings":{{"blob":"{}"}}}}"#,
            "a".repeat(MAX_PROFILE_BYTES)
        );
        assert!(save_profile(dir.path(), &huge).is_err());
    }

    #[test]
    fn rejects_sound_path_traversal_and_enforces_id_allowlist() {
        let dir = TempDir::new("sound-traversal");
        for bad_id in [
            "",
            "../profile",
            "..\\profile",
            "asset/bad",
            "asset.bad",
            "a b",
            &"x".repeat(65),
        ] {
            let payload = serde_json::json!({
                "id": bad_id,
                "name": "bad.wav",
                "duration": 1.2,
                "base64": "UklGRg=="
            })
            .to_string();
            assert!(save_sound(dir.path(), &payload).is_err(), "id {bad_id} should fail");
            assert!(delete_sound(dir.path(), bad_id).is_err(), "delete {bad_id} should fail");
        }
    }

    #[test]
    fn sound_vault_round_trips_updates_and_enforces_file_limit() {
        let dir = TempDir::new("sound-roundtrip");
        for i in 0..MAX_SOUND_FILES {
            let payload = serde_json::json!({
                "id": format!("asset:tone-{i}"),
                "name": format!("tone-{i}.wav"),
                "duration": 1.5,
                "base64": "UklGRg=="
            })
            .to_string();
            save_sound(dir.path(), &payload).unwrap();
        }
        assert!(dir.path().join("asset_tone-0.json").exists());
        assert_eq!(load_sounds(dir.path()).len(), MAX_SOUND_FILES);

        // Updating an existing sound succeeds even at the 12-file limit.
        let updated = serde_json::json!({
            "id": "asset:tone-0",
            "name": "renamed.wav",
            "duration": 2.0,
            "base64": "UklGRg=="
        })
        .to_string();
        save_sound(dir.path(), &updated).unwrap();

        // A 13th distinct sound is rejected.
        let overflow = serde_json::json!({
            "id": "asset:tone-overflow",
            "name": "overflow.wav",
            "duration": 1.0,
            "base64": "UklGRg=="
        })
        .to_string();
        assert!(save_sound(dir.path(), &overflow).is_err());

        delete_sound(dir.path(), "asset:tone-0").unwrap();
        assert!(!dir.path().join("asset_tone-0.json").exists());
        assert_eq!(load_sounds(dir.path()).len(), MAX_SOUND_FILES - 1);
    }

    #[test]
    fn builds_guarded_prehydration_script_with_state_and_sounds() {
        let dir = TempDir::new("prehydrate");
        let empty = build_prehydration_script(dir.path());
        assert!(empty.starts_with("if (location.hostname === 'web.whatsapp.com')"));
        assert!(empty.contains(r#"globalThis[Symbol.for("whatsforge.host_state")] = null;"#));
        assert!(empty.contains(r#"globalThis[Symbol.for("whatsforge.host_sounds_meta")] = [];"#));
        assert!(empty.contains(r#"globalThis[Symbol.for("whatsforge.host_vault_ready")] = true;"#));

        save_profile(
            dir.path(),
            r#"{"version":1,"updatedAt":555,"settings":{"general":{"enabled":true}}}"#,
        )
        .unwrap();
        save_sound(
            &dir.path().join("sounds"),
            r#"{"id":"asset:abc","name":"ping.wav","duration":1.1,"base64":"UklGRg=="}"#,
        )
        .unwrap();

        let populated = build_prehydration_script(dir.path());
        assert!(populated.contains(r#""updatedAt":555"#));
        assert!(populated.contains(r#""id":"asset:abc""#));
        assert!(!populated.contains("UklGRg=="));

        let full_sounds = build_sounds_script(dir.path());
        assert!(full_sounds.contains("UklGRg=="));
    }
}
