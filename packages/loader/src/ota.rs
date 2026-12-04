//! Out-of-page OTA updater via WinHTTP and self-replacing `--apply-ota` handoff.
//!
//! Update checks and installer downloads run exclusively in the tray loader so
//! WhatsApp's `connect-src` CSP never blocks requests or reports violations.

use std::fs::{self, File};
use std::io::Write;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use windows::core::PCWSTR;
use windows::Win32::Networking::WinHttp::{
    WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryDataAvailable,
    WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest,
    WinHttpSetOption, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_FLAG_SECURE,
    WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
    WINHTTP_QUERY_CUSTOM, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
};

use crate::{install, log, paths, reg, sha256, state, whatsapp, win};

const OTA_ERROR_MAX_BYTES: u64 = 64 * 1024;

pub fn cleanup_stale_ota() {
    let ota_dir = paths::ota_dir();
    if ota_dir.is_dir() {
        let _ = fs::remove_dir_all(&ota_dir);
    }
}

pub fn take_pending_error() -> Option<String> {
    let path = paths::ota_error_path();
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > OTA_ERROR_MAX_BYTES {
        let _ = fs::remove_file(&path);
        return None;
    }
    let raw = fs::read_to_string(&path).ok();
    let _ = fs::remove_file(&path);
    let raw = raw?;
    serde_json::from_str::<serde_json::Value>(&raw)
        .ok()
        .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
}

fn write_ota_error(msg: &str) {
    let path = paths::ota_error_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(bytes) = serde_json::to_vec(&serde_json::json!({
        "error": msg,
        "at": win::timestamp(),
    })) {
        let _ = state::write_atomic_bytes(&path, &bytes);
    }
}

fn copy_dir_files(src: &Path, dst: &Path) -> Result<()> {
    if !src.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_file() {
            fs::copy(&path, dst.join(entry.file_name()))?;
        }
    }
    Ok(())
}

fn rollback_ota(install_dir: &Path, rollback_dir: &Path) {
    let target_exe = paths::exe_in(install_dir);
    let bak_exe = rollback_dir.join("whatsforge.exe");
    if bak_exe.is_file() {
        let _ = fs::copy(&bak_exe, &target_exe);
    }
    let bak_core = rollback_dir.join("core");
    if bak_core.is_dir() {
        let dst_core = install_dir.join("core");
        let _ = copy_dir_files(&bak_core, &dst_core);
    }
    let bak_record = rollback_dir.join("install.json");
    if bak_record.is_file() {
        let _ = fs::copy(&bak_record, paths::record_in(install_dir));
    }
}

fn write_updated_install_record(install_dir: &Path) {
    let prev = paths::read_record(install_dir);
    let autostart = prev
        .as_ref()
        .map_or_else(install::autostart_enabled, |r| r.autostart);
    let manage_wa = prev
        .as_ref()
        .map(|r| r.manage_whatsapp_startup)
        .unwrap_or(false);
    let installed_at = prev
        .map(|r| r.installed_at)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(win::timestamp);
    let updated = paths::Record {
        version: env!("CARGO_PKG_VERSION").into(),
        installed_at,
        dir: install_dir.display().to_string(),
        core_build_id: install::core_build_id().to_string(),
        autostart,
        manage_whatsapp_startup: manage_wa,
    };
    if let Ok(bytes) = serde_json::to_vec_pretty(&updated) {
        let _ = state::write_atomic_bytes(&paths::record_in(install_dir), &bytes);
    }
}

pub const VERSION_URL: &str = "https://raw.githubusercontent.com/MayukXT/WhatsForge/main/version.json";
const ALLOWED_HOSTS: &[&str] = &[
    "raw.githubusercontent.com",
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseManifest {
    pub version: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
    #[serde(default)]
    pub release_name: String,
    #[serde(default)]
    pub release_notes: String,
    #[serde(default)]
    pub release_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSnapshot {
    pub latest_version: String,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub checked_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn is_newer_version(remote: &str, current: &str) -> bool {
    let parse = |raw: &str| -> (u64, u64, u64) {
        let core = raw.trim().trim_start_matches(['v', 'V']);
        let main = core.split(['-', '+']).next().unwrap_or("");
        let mut parts = main.split('.').map(|s| s.parse::<u64>().unwrap_or(0));
        (
            parts.next().unwrap_or(0),
            parts.next().unwrap_or(0),
            parts.next().unwrap_or(0),
        )
    };
    parse(remote) > parse(current)
}

pub fn parse_trusted_https_url(url: &str) -> Result<(String, u16, String)> {
    let rest = url
        .strip_prefix("https://")
        .context("only HTTPS update URLs are allowed")?;
    let (authority, path_part) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    let (host, port) = match authority.split_once(':') {
        Some((h, p)) => (h.to_ascii_lowercase(), p.parse::<u16>().context("invalid URL port")?),
        None => (authority.to_ascii_lowercase(), 443),
    };
    if !ALLOWED_HOSTS.contains(&host.as_str()) {
        bail!("untrusted update host: {host}");
    }
    Ok((host, port, path_part.to_string()))
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn fetch_url_bytes(url: &str, max_bytes: usize, on_progress: &mut dyn FnMut(u64)) -> Result<Vec<u8>> {
    let mut current_url = url.to_string();
    for _ in 0..5 {
        let (host, port, path) = parse_trusted_https_url(&current_url)?;
        let ua_w = wide(concat!("WhatsForge-Updater/", env!("CARGO_PKG_VERSION")));
        let host_w = wide(&host);
        let verb_w = wide("GET");
        let path_w = wide(&path);

        unsafe {
            let session = WinHttpOpen(
                PCWSTR(ua_w.as_ptr()),
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                PCWSTR::null(),
                PCWSTR::null(),
                0,
            );
            if session.is_null() {
                bail!("WinHttpOpen failed");
            }
            let conn = WinHttpConnect(session, PCWSTR(host_w.as_ptr()), port, 0);
            if conn.is_null() {
                let _ = WinHttpCloseHandle(session);
                bail!("could not connect to {host}");
            }
            let req = WinHttpOpenRequest(
                conn,
                PCWSTR(verb_w.as_ptr()),
                PCWSTR(path_w.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                std::ptr::null(),
                WINHTTP_FLAG_SECURE,
            );
            if req.is_null() {
                let _ = WinHttpCloseHandle(conn);
                let _ = WinHttpCloseHandle(session);
                bail!("WinHttpOpenRequest failed");
            }

            let policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
            let _ = WinHttpSetOption(
                Some(req),
                WINHTTP_OPTION_REDIRECT_POLICY,
                Some(&policy.to_ne_bytes()),
            );

            let sent = WinHttpSendRequest(req, None, None, 0, 0, 0)
                .and_then(|()| WinHttpReceiveResponse(req, std::ptr::null_mut()));
            if let Err(err) = sent {
                let _ = WinHttpCloseHandle(req);
                let _ = WinHttpCloseHandle(conn);
                let _ = WinHttpCloseHandle(session);
                return Err(err.into());
            }

            let mut status: u32 = 0;
            let mut status_len = std::mem::size_of::<u32>() as u32;
            WinHttpQueryHeaders(
                req,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                PCWSTR::null(),
                Some((&mut status as *mut u32).cast()),
                &mut status_len,
                std::ptr::null_mut(),
            )?;

            if matches!(status, 301 | 302 | 303 | 307 | 308) {
                let loc_name = wide("Location");
                let mut loc_buf = [0u16; 2048];
                let mut loc_bytes = (loc_buf.len() * 2) as u32;
                let ok = WinHttpQueryHeaders(
                    req,
                    WINHTTP_QUERY_CUSTOM,
                    PCWSTR(loc_name.as_ptr()),
                    Some(loc_buf.as_mut_ptr().cast()),
                    &mut loc_bytes,
                    std::ptr::null_mut(),
                );
                let _ = WinHttpCloseHandle(req);
                let _ = WinHttpCloseHandle(conn);
                let _ = WinHttpCloseHandle(session);
                ok.context("redirect missing Location header")?;
                let units = (loc_bytes as usize) / 2;
                current_url = String::from_utf16_lossy(&loc_buf[..units]);
                continue;
            }

            if status != 200 {
                let _ = WinHttpCloseHandle(req);
                let _ = WinHttpCloseHandle(conn);
                let _ = WinHttpCloseHandle(session);
                bail!("update server returned HTTP {status}");
            }

            let mut out = Vec::new();
            loop {
                let mut avail: u32 = 0;
                if let Err(err) = WinHttpQueryDataAvailable(req, &mut avail) {
                    let _ = WinHttpCloseHandle(req);
                    let _ = WinHttpCloseHandle(conn);
                    let _ = WinHttpCloseHandle(session);
                    return Err(err.into());
                }
                if avail == 0 {
                    break;
                }
                if out.len() + (avail as usize) > max_bytes {
                    let _ = WinHttpCloseHandle(req);
                    let _ = WinHttpCloseHandle(conn);
                    let _ = WinHttpCloseHandle(session);
                    bail!("download exceeded safe size limit");
                }
                let start = out.len();
                out.resize(start + avail as usize, 0);
                let mut read: u32 = 0;
                if let Err(err) = WinHttpReadData(
                    req,
                    out[start..].as_mut_ptr().cast(),
                    avail,
                    &mut read,
                ) {
                    let _ = WinHttpCloseHandle(req);
                    let _ = WinHttpCloseHandle(conn);
                    let _ = WinHttpCloseHandle(session);
                    return Err(err.into());
                }
                out.truncate(start + read as usize);
                on_progress(out.len() as u64);
            }

            let _ = WinHttpCloseHandle(req);
            let _ = WinHttpCloseHandle(conn);
            let _ = WinHttpCloseHandle(session);
            return Ok(out);
        }
    }
    bail!("too many redirects while downloading update")
}

pub fn check_for_update() -> (UpdateSnapshot, Option<ReleaseManifest>) {
    let checked_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let mut noop = |_| {};
    match fetch_url_bytes(VERSION_URL, 256 * 1024, &mut noop)
        .and_then(|bytes| serde_json::from_slice::<ReleaseManifest>(&bytes).context("invalid version manifest"))
    {
        Ok(manifest) => {
            let snap = UpdateSnapshot {
                latest_version: manifest.version.clone(),
                release_name: manifest.release_name.clone(),
                release_notes: manifest.release_notes.clone(),
                release_url: if manifest.release_url.is_empty() {
                    format!("https://github.com/MayukXT/WhatsForge/releases/tag/v{}", manifest.version)
                } else {
                    manifest.release_url.clone()
                },
                checked_at,
                error: None,
            };
            (snap, Some(manifest))
        }
        Err(err) => (
            UpdateSnapshot {
                latest_version: env!("CARGO_PKG_VERSION").into(),
                release_name: String::new(),
                release_notes: String::new(),
                release_url: "https://github.com/MayukXT/WhatsForge/releases".into(),
                checked_at,
                error: Some(format!("{err}")),
            },
            None,
        ),
    }
}

pub fn verify_downloaded_installer(path: &Path, expected_size: u64, expected_sha256: &str) -> Result<()> {
    let meta = fs::metadata(path).context("staged installer missing")?;
    if expected_size > 0 && meta.len() != expected_size {
        bail!("installer size mismatch");
    }
    let mut header = [0u8; 2];
    {
        use std::io::Read;
        let mut f = File::open(path)?;
        f.read_exact(&mut header)?;
    }
    if &header != b"MZ" {
        bail!("downloaded file is not a valid Windows executable");
    }
    let actual_sha = sha256::sha256_file_hex(path)?;
    if !actual_sha.eq_ignore_ascii_case(expected_sha256.trim()) {
        bail!("installer integrity checksum did not match");
    }
    Ok(())
}

pub fn stage_and_launch_update(manifest: &ReleaseManifest, install_dir: &Path, on_pct: &mut dyn FnMut(u8)) -> Result<()> {
    let ota_dir = paths::ota_dir();
    fs::create_dir_all(&ota_dir)?;
    let part = ota_dir.join("WhatsForge-Setup.exe.part");
    let staged = ota_dir.join("WhatsForge-Setup.exe");
    let _ = fs::remove_file(&part);
    let _ = fs::remove_file(&staged);

    let total = manifest.size.max(1);
    let bytes = fetch_url_bytes(&manifest.url, 64 * 1024 * 1024, &mut |done| {
        let pct = ((done * 100) / total).min(95) as u8;
        on_pct(pct);
    })?;

    {
        let mut file = File::create(&part)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    verify_downloaded_installer(&part, manifest.size, &manifest.sha256)?;
    state::replace_file(&part, &staged)?;
    on_pct(100);

    let pid = std::process::id().to_string();
    Command::new(&staged)
        .args([
            "--apply-ota",
            &install_dir.display().to_string(),
            &staged.display().to_string(),
            &pid,
        ])
        .creation_flags(CREATE_NO_WINDOW | 0x0000_0008)
        .spawn()
        .context("could not launch update handoff")?;
    Ok(())
}

pub fn apply_ota(install_dir: &Path, staged_exe: &Path, old_pid: u32) -> Result<()> {
    log::info("ota", format!("applying update to {}", install_dir.display()));
    win::signal(paths::LOADER_QUIT_EVENT);
    for _ in 0..80 {
        if !win::is_claimed(paths::LOADER_MUTEX) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(125));
    }
    if win::is_claimed(paths::LOADER_MUTEX) && old_pid > 0 {
        log::warn("ota", format!("old loader pid {old_pid} held mutex; terminating"));
        win::terminate_pid(old_pid);
        for _ in 0..20 {
            if !win::is_claimed(paths::LOADER_MUTEX) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    } else if old_pid > 0 {
        std::thread::sleep(std::time::Duration::from_millis(250));
    }

    let rollback_dir = install_dir.join(".ota-rollback");
    let _ = fs::remove_dir_all(&rollback_dir);
    fs::create_dir_all(&rollback_dir)?;
    let target_exe = paths::exe_in(install_dir);
    if target_exe.is_file() {
        let _ = fs::copy(&target_exe, rollback_dir.join("whatsforge.exe"));
    }
    let _ = copy_dir_files(&install_dir.join("core"), &rollback_dir.join("core"));
    let rec_path = paths::record_in(install_dir);
    if rec_path.is_file() {
        let _ = fs::copy(&rec_path, rollback_dir.join("install.json"));
    }

    let mut last_err = None;
    for _ in 0..10 {
        match install::place_files(install_dir) {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(err) => {
                last_err = Some(err);
                std::thread::sleep(std::time::Duration::from_millis(300));
            }
        }
    }

    if let Some(err) = last_err {
        rollback_ota(install_dir, &rollback_dir);
        let _ = install::start_loader(install_dir);
        write_ota_error(&format!("{err:#}"));
        let _ = fs::remove_dir_all(&rollback_dir);
        return Err(err);
    }

    write_updated_install_record(install_dir);
    if let Ok(key) = reg::Key::create(paths::UNINSTALL_KEY) {
        let _ = key.set_string("DisplayVersion", env!("CARGO_PKG_VERSION"));
    }
    if let Ok(ours) = reg::Key::create(paths::OUR_KEY) {
        let _ = ours.set_string("Version", env!("CARGO_PKG_VERSION"));
        let _ = ours.set_string("CoreBuildId", install::core_build_id());
    }

    if let Err(err) = install::start_loader(install_dir) {
        rollback_ota(install_dir, &rollback_dir);
        let _ = install::start_loader(install_dir);
        write_ota_error(&format!("{err:#}"));
        let _ = fs::remove_dir_all(&rollback_dir);
        return Err(err);
    }

    let mut new_claimed = false;
    for _ in 0..40 {
        if win::is_claimed(paths::LOADER_MUTEX) {
            new_claimed = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(125));
    }
    if !new_claimed {
        rollback_ota(install_dir, &rollback_dir);
        let _ = install::start_loader(install_dir);
        write_ota_error("Updated WhatsForge loader did not start cleanly; rolled back to previous version.");
        let _ = fs::remove_dir_all(&rollback_dir);
        bail!("updated loader failed to claim mutex; rolled back");
    }

    let _ = whatsapp::restart();
    let _ = fs::remove_dir_all(&rollback_dir);
    let _ = fs::remove_file(staged_exe);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_and_rejects_untrusted_urls() {
        assert!(is_newer_version("0.1.7", "0.1.6"));
        assert!(!is_newer_version("0.1.6", "0.1.6"));
        assert!(!is_newer_version("0.1.5", "0.1.6"));
        assert!(parse_trusted_https_url("https://github.com/MayukXT/WhatsForge/releases").is_ok());
        assert!(parse_trusted_https_url("http://github.com/MayukXT/WhatsForge").is_err());
        assert!(parse_trusted_https_url("https://evil.example.com/setup.exe").is_err());
    }

    #[test]
    fn verifies_mz_header_size_and_sha256() {
        let dir = std::env::temp_dir().join(format!("whatsforge-ota-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let p = dir.join("setup.exe");
        let data = b"MZ-synthetic-pe-header";
        fs::write(&p, data).unwrap();
        let hash = sha256::sha256_hex(data);
        assert!(verify_downloaded_installer(&p, data.len() as u64, &hash).is_ok());
        assert!(verify_downloaded_installer(&p, data.len() as u64, &"0".repeat(64)).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rollback_ota_restores_exe_core_and_install_record() {
        let root = std::env::temp_dir().join(format!("whatsforge-ota-rb-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let rollback = root.join(".ota-rollback");
        fs::create_dir_all(root.join("core")).unwrap();
        fs::create_dir_all(rollback.join("core")).unwrap();

        fs::write(rollback.join("whatsforge.exe"), b"old-exe").unwrap();
        fs::write(rollback.join("core").join("whatsforge.js"), b"old-core").unwrap();
        fs::write(rollback.join("install.json"), br#"{"version":"0.1.8"}"#).unwrap();

        fs::write(paths::exe_in(&root), b"new-broken-exe").unwrap();
        fs::write(paths::core_js_in(&root), b"new-broken-core").unwrap();
        fs::write(paths::record_in(&root), br#"{"version":"0.1.9"}"#).unwrap();

        rollback_ota(&root, &rollback);

        assert_eq!(fs::read(paths::exe_in(&root)).unwrap(), b"old-exe");
        assert_eq!(fs::read(paths::core_js_in(&root)).unwrap(), b"old-core");
        assert_eq!(fs::read(paths::record_in(&root)).unwrap(), br#"{"version":"0.1.8"}"#);

        let _ = fs::remove_dir_all(&root);
    }
}
