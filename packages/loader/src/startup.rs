//! Controlled Windows startup order: disables WhatsApp Desktop's own MSIX
//! StartupTask AND background push activation (per-user HKCU, no elevation),
//! and triggers WhatsForge at T+1s logon via Task Scheduler (`WhatsForge Boot`)
//! + `RunOnce` so WhatsForge starts first and launches WhatsApp afterward.

use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;

use anyhow::{bail, Context, Result};
use serde::Serialize;

use crate::{install, log, paths, reg, whatsapp};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MISSING_SENTINEL: u32 = u32::MAX;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WhatsAppStartupState {
    Enabled,
    Disabled,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WhatsAppBackgroundState {
    Enabled,
    Disabled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupSnapshot {
    pub managed: bool,
    pub autostart: bool,
    pub whatsapp_autostart: WhatsAppStartupState,
    pub whatsapp_background: WhatsAppBackgroundState,
    pub fast_boot_active: bool,
    pub error: Option<String>,
}

/// Extracts `TaskId` values from MSIX `<StartupTask ... TaskId="..." />` nodes.
pub fn parse_startup_task_ids(manifest_xml: &str) -> Vec<String> {
    let mut ids = Vec::new();
    let mut rest = manifest_xml;
    while let Some(tag_start) = rest.find('<') {
        rest = &rest[tag_start + 1..];
        let Some(tag_end) = rest.find('>') else { break };
        let tag = &rest[..tag_end];
        rest = &rest[tag_end + 1..];

        let tag_name = tag.split_whitespace().next().unwrap_or("");
        if !tag_name.ends_with("StartupTask") {
            continue;
        }
        if let Some(id) = extract_xml_attr(tag, "TaskId") {
            if !id.is_empty() && !ids.iter().any(|existing| existing == &id) {
                ids.push(id);
            }
        }
    }
    ids
}

fn extract_xml_attr(tag: &str, name: &str) -> Option<String> {
    for quote in ['"', '\''] {
        let needle = format!("{name}={quote}");
        if let Some(pos) = tag.find(&needle) {
            let after = &tag[pos + needle.len()..];
            if let Some(end) = after.find(quote) {
                return Some(after[..end].trim().to_string());
            }
        }
    }
    None
}

pub fn classify_task_state(state: Option<u32>) -> WhatsAppStartupState {
    match state {
        Some(2) | Some(4) => WhatsAppStartupState::Enabled,
        Some(0) | Some(1) | Some(3) => WhatsAppStartupState::Disabled,
        _ => WhatsAppStartupState::Unknown,
    }
}

pub fn classify_background_state(
    disabled: Option<u32>,
    disabled_by_user: Option<u32>,
) -> WhatsAppBackgroundState {
    if disabled == Some(1) || disabled_by_user == Some(1) {
        WhatsAppBackgroundState::Disabled
    } else {
        WhatsAppBackgroundState::Enabled
    }
}

pub fn discover_whatsapp_task_ids() -> Vec<String> {
    let mut ids = Vec::new();
    if let Some(root) = reg::Key::open(paths::WA_SYSTEM_APP_DATA_KEY) {
        for subkey in root.subkeys() {
            let task_key = format!(r"{}\{}", paths::WA_SYSTEM_APP_DATA_KEY, subkey);
            if reg::read_u32(&task_key, "State").is_some()
                && !ids.iter().any(|existing| existing == &subkey)
            {
                ids.push(subkey);
            }
        }
    }

    if let Some(install_dir) = whatsapp::package_install_dir() {
        let manifest_path = install_dir.join("AppxManifest.xml");
        if let Ok(xml) = std::fs::read_to_string(manifest_path) {
            for id in parse_startup_task_ids(&xml) {
                if !ids.iter().any(|existing| existing == &id) {
                    ids.push(id);
                }
            }
        }
    }

    if ids.is_empty() {
        ids.push(paths::WA_DEFAULT_STARTUP_TASK_ID.to_string());
    }
    ids
}

pub fn whatsapp_autostart_state() -> WhatsAppStartupState {
    let mut saw_disabled = false;
    for id in discover_whatsapp_task_ids() {
        let task_key = format!(r"{}\{}", paths::WA_SYSTEM_APP_DATA_KEY, id);
        match classify_task_state(reg::read_u32(&task_key, "State")) {
            WhatsAppStartupState::Enabled => return WhatsAppStartupState::Enabled,
            WhatsAppStartupState::Disabled => saw_disabled = true,
            WhatsAppStartupState::Unknown => {}
        }
    }
    if saw_disabled {
        WhatsAppStartupState::Disabled
    } else {
        WhatsAppStartupState::Unknown
    }
}

pub fn whatsapp_background_state() -> WhatsAppBackgroundState {
    classify_background_state(
        reg::read_u32(paths::WA_BG_ACCESS_KEY, "Disabled"),
        reg::read_u32(paths::WA_BG_ACCESS_KEY, "DisabledByUser"),
    )
}

/// Disables WhatsApp's own MSIX startup task(s) per user and records the prior
/// value once so uninstalling or toggling off can restore it.
pub fn disable_whatsapp_autostart() -> Result<()> {
    let ids = discover_whatsapp_task_ids();
    let ours = reg::Key::create(paths::OUR_KEY)?;
    if ours.u32(paths::PREV_WA_STARTUP_STATE_VALUE).is_none() {
        let prev = ids
            .iter()
            .find_map(|id| {
                let path = format!(r"{}\{}", paths::WA_SYSTEM_APP_DATA_KEY, id);
                reg::read_u32(&path, "State")
            })
            .unwrap_or(2);
        ours.set_u32(paths::PREV_WA_STARTUP_STATE_VALUE, prev)?;
    }

    for id in &ids {
        let task_key = format!(r"{}\{}", paths::WA_SYSTEM_APP_DATA_KEY, id);
        let key = reg::Key::create(&task_key)
            .with_context(|| format!("could not open WhatsApp startup task {id}"))?;
        // 1 = DisabledByUser in Windows AppModel SystemAppData.
        key.set_u32("State", 1)?;
    }
    Ok(())
}

pub fn restore_whatsapp_autostart() -> Result<()> {
    let Some(prev) = reg::read_u32(paths::OUR_KEY, paths::PREV_WA_STARTUP_STATE_VALUE) else {
        return Ok(());
    };
    let restored = if prev <= 4 { prev } else { 2 };
    for id in discover_whatsapp_task_ids() {
        let task_key = format!(r"{}\{}", paths::WA_SYSTEM_APP_DATA_KEY, id);
        if let Ok(key) = reg::Key::create(&task_key) {
            key.set_u32("State", restored)?;
        }
    }
    if let Ok(ours) = reg::Key::create(paths::OUR_KEY) {
        let _ = ours.delete_value(paths::PREV_WA_STARTUP_STATE_VALUE);
    }
    Ok(())
}

/// Disables WhatsApp's background task/push activation (`Disabled = 1`,
/// `DisabledByUser = 1`, `IgnoreBatterySaver = 0`) so WNS raw notifications
/// cannot launch a headless `WhatsApp.Root.exe /nowindow /pushnotification`
/// instance at boot before WhatsForge initializes.
pub fn disable_whatsapp_background() -> Result<()> {
    let ours = reg::Key::create(paths::OUR_KEY)?;
    if ours.u32(paths::PREV_WA_BG_DISABLED_VALUE).is_none() {
        let bg_existing = reg::Key::open(paths::WA_BG_ACCESS_KEY);
        let prev_disabled = bg_existing
            .as_ref()
            .and_then(|k| k.u32("Disabled"))
            .unwrap_or(MISSING_SENTINEL);
        let prev_by_user = bg_existing
            .as_ref()
            .and_then(|k| k.u32("DisabledByUser"))
            .unwrap_or(MISSING_SENTINEL);
        let prev_battery = bg_existing
            .as_ref()
            .and_then(|k| k.u32("IgnoreBatterySaver"))
            .unwrap_or(MISSING_SENTINEL);
        ours.set_u32(paths::PREV_WA_BG_DISABLED_VALUE, prev_disabled)?;
        ours.set_u32(paths::PREV_WA_BG_DISABLED_BY_USER_VALUE, prev_by_user)?;
        ours.set_u32(paths::PREV_WA_BG_IGNORE_BATTERY_VALUE, prev_battery)?;
    }

    let bg = reg::Key::create(paths::WA_BG_ACCESS_KEY)
        .context("could not open WhatsApp background permission key")?;
    bg.set_u32("Disabled", 1)?;
    bg.set_u32("DisabledByUser", 1)?;
    bg.set_u32("IgnoreBatterySaver", 0)?;
    Ok(())
}

pub fn restore_whatsapp_background() -> Result<()> {
    let Some(prev_disabled) = reg::read_u32(paths::OUR_KEY, paths::PREV_WA_BG_DISABLED_VALUE) else {
        return Ok(());
    };
    let prev_by_user =
        reg::read_u32(paths::OUR_KEY, paths::PREV_WA_BG_DISABLED_BY_USER_VALUE).unwrap_or(MISSING_SENTINEL);
    let prev_battery =
        reg::read_u32(paths::OUR_KEY, paths::PREV_WA_BG_IGNORE_BATTERY_VALUE).unwrap_or(MISSING_SENTINEL);

    if let Ok(bg) = reg::Key::create(paths::WA_BG_ACCESS_KEY) {
        for (value, target) in [
            (prev_disabled, "Disabled"),
            (prev_by_user, "DisabledByUser"),
            (prev_battery, "IgnoreBatterySaver"),
        ] {
            if value == MISSING_SENTINEL {
                let _ = bg.delete_value(target);
            } else {
                let _ = bg.set_u32(target, value);
            }
        }
    }

    if let Ok(ours) = reg::Key::create(paths::OUR_KEY) {
        let _ = ours.delete_value(paths::PREV_WA_BG_DISABLED_VALUE);
        let _ = ours.delete_value(paths::PREV_WA_BG_DISABLED_BY_USER_VALUE);
        let _ = ours.delete_value(paths::PREV_WA_BG_IGNORE_BATTERY_VALUE);
    }
    Ok(())
}

/// Arms `HKCU\...\RunOnce\WhatsForge` with `--boot-kickoff` so Explorer runs it
/// at the start of the Run phase instead of waiting behind serial `Run` items.
pub fn set_fast_run_once(dir: &Path, enabled: bool) -> Result<()> {
    let key = reg::Key::create(paths::RUN_ONCE_KEY).context("could not open RunOnce")?;
    if !enabled {
        return key.delete_value(paths::RUN_VALUE);
    }
    let command = format!("\"{}\" --boot-kickoff", paths::exe_in(dir).display());
    key.set_string(paths::RUN_VALUE, &command)
}

pub fn run_once_armed() -> bool {
    reg::read_string(paths::RUN_ONCE_KEY, paths::RUN_VALUE).is_some()
}

pub fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn encode_utf16le_bom(text: &str) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(2 + text.len() * 2);
    bytes.extend_from_slice(&[0xFF, 0xFE]);
    for unit in text.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    bytes
}

pub fn build_boot_task_xml(exe_path: &str, user_id: &str) -> String {
    let user_xml = escape_xml(user_id);
    let exe_xml = escape_xml(exe_path);
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Starts WhatsForge at user logon before WhatsApp so Rewind captures every message.</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>{user_xml}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>{user_xml}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <UseUnifiedSchedulingEngine>true</UseUnifiedSchedulingEngine>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{exe_xml}</Command>
      <Arguments>--loader --boot</Arguments>
    </Exec>
  </Actions>
</Task>
"#
    )
}

fn current_user_id() -> Option<String> {
    let username = std::env::var("USERNAME").ok()?;
    let trimmed = username.trim();
    if trimmed.is_empty() {
        return None;
    }
    let domain = std::env::var("USERDOMAIN")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_default();
    let domain_trimmed = domain.trim();
    if domain_trimmed.is_empty() {
        Some(trimmed.to_string())
    } else {
        Some(format!("{domain_trimmed}\\{trimmed}"))
    }
}

pub fn register_boot_task(dir: &Path) -> Result<()> {
    let user_id = current_user_id().context("could not determine current Windows user")?;
    let exe_path = paths::exe_in(dir);
    let xml = build_boot_task_xml(&exe_path.display().to_string(), &user_id);

    let data = paths::data_dir();
    std::fs::create_dir_all(&data)?;
    let xml_path = data.join("boot-task.xml");
    std::fs::write(&xml_path, encode_utf16le_bom(&xml))?;

    let out = Command::new("schtasks.exe")
        .args([
            "/Create",
            "/F",
            "/TN",
            paths::BOOT_TASK_NAME,
            "/XML",
            &xml_path.display().to_string(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let _ = std::fs::remove_file(&xml_path);

    let out = out.context("could not run schtasks.exe")?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        bail!(
            "schtasks /Create failed ({}): {} {}",
            out.status,
            stdout,
            stderr
        );
    }
    Ok(())
}

pub fn remove_boot_task() -> Result<()> {
    if !boot_task_installed() {
        return Ok(());
    }
    let out = Command::new("schtasks.exe")
        .args(["/Delete", "/F", "/TN", paths::BOOT_TASK_NAME])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .context("could not run schtasks.exe")?;
    if out.status.success() || !boot_task_installed() {
        return Ok(());
    }
    bail!(
        "schtasks /Delete failed ({}): {}",
        out.status,
        String::from_utf8_lossy(&out.stderr).trim()
    );
}

pub fn boot_task_installed() -> bool {
    Command::new("schtasks.exe")
        .args(["/Query", "/TN", paths::BOOT_TASK_NAME])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .is_ok_and(|out| out.status.success())
}

/// Clears a Task Manager / Settings "disabled" override on WhatsForge's Run entry
/// if Windows wrote an odd leading byte under `StartupApproved\Run`.
pub fn ensure_whatsforge_startup_approved() {
    let Ok(key) = reg::Key::create(paths::STARTUP_APPROVED_RUN_KEY) else {
        return;
    };
    if let Some(bytes) = key.binary(paths::RUN_VALUE) {
        if bytes.first().copied().unwrap_or(2) % 2 == 1 {
            let enabled = [2u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
            if let Err(err) = key.set_binary(paths::RUN_VALUE, &enabled) {
                log::warn(
                    "startup",
                    format!("could not re-enable WhatsForge in StartupApproved: {err:#}"),
                );
            }
        }
    }
}

pub fn managed_startup_enabled() -> bool {
    reg::read_u32(paths::OUR_KEY, paths::MANAGE_WA_STARTUP_VALUE) == Some(1)
}

pub fn set_managed_startup(dir: &Path, enabled: bool) -> Result<()> {
    let ours = reg::Key::create(paths::OUR_KEY)?;
    ours.set_u32(paths::MANAGE_WA_STARTUP_VALUE, u32::from(enabled))?;

    if enabled {
        disable_whatsapp_autostart()?;
        disable_whatsapp_background()?;
        install::set_autostart_with_boot(dir, true, true)?;
        ensure_whatsforge_startup_approved();
        set_fast_run_once(dir, true)?;
        if let Err(err) = register_boot_task(dir) {
            log::warn(
                "startup",
                format!("fast logon task unavailable (RunOnce fallback active): {err:#}"),
            );
        }
        log::info(
            "startup",
            "managed WhatsApp startup enabled (StartupTask + background push disabled; fast logon armed)",
        );
    } else {
        if let Err(err) = restore_whatsapp_autostart() {
            log::warn(
                "startup",
                format!("could not restore WhatsApp startup state: {err:#}"),
            );
        }
        if let Err(err) = restore_whatsapp_background() {
            log::warn(
                "startup",
                format!("could not restore WhatsApp background state: {err:#}"),
            );
        }
        let _ = set_fast_run_once(dir, false);
        if let Err(err) = remove_boot_task() {
            log::warn(
                "startup",
                format!("could not remove fast logon task: {err:#}"),
            );
        }
        if install::autostart_enabled() {
            install::set_autostart_with_boot(dir, true, false)?;
        }
        log::info("startup", "managed WhatsApp startup disabled");
    }

    if let Some(mut record) = paths::read_record(dir) {
        record.manage_whatsapp_startup = enabled;
        if enabled {
            record.autostart = true;
        }
        if let Ok(json) = serde_json::to_string_pretty(&record) {
            let _ = std::fs::write(paths::record_in(dir), json);
        }
    }

    Ok(())
}

/// Re-asserts managed startup on loader start so an app update, reboot consuming
/// `RunOnce`, or manual change cannot leave WhatsApp launching first on next boot.
pub fn enforce_if_enabled(dir: &Path) {
    if !managed_startup_enabled() {
        return;
    }
    if whatsapp_autostart_state() != WhatsAppStartupState::Disabled {
        log::info(
            "startup",
            "WhatsApp own startup was re-enabled externally; disabling again",
        );
        if let Err(err) = disable_whatsapp_autostart() {
            log::warn(
                "startup",
                format!("could not disable WhatsApp startup: {err:#}"),
            );
        }
    }
    if whatsapp_background_state() != WhatsAppBackgroundState::Disabled {
        log::info(
            "startup",
            "WhatsApp background push activation was active; disabling under managed startup",
        );
        if let Err(err) = disable_whatsapp_background() {
            log::warn(
                "startup",
                format!("could not disable WhatsApp background permission: {err:#}"),
            );
        }
    }
    let expected = format!("\"{}\" --loader --boot", paths::exe_in(dir).display());
    if reg::read_string(paths::RUN_KEY, paths::RUN_VALUE).as_deref() != Some(expected.as_str()) {
        if let Err(err) = install::set_autostart_with_boot(dir, true, true) {
            log::warn(
                "startup",
                format!("could not refresh WhatsForge boot entry: {err:#}"),
            );
        }
    }
    ensure_whatsforge_startup_approved();
    let expected_once = format!("\"{}\" --boot-kickoff", paths::exe_in(dir).display());
    if reg::read_string(paths::RUN_ONCE_KEY, paths::RUN_VALUE).as_deref() != Some(expected_once.as_str()) {
        if let Err(err) = set_fast_run_once(dir, true) {
            log::warn(
                "startup",
                format!("could not re-arm RunOnce fast kickoff: {err:#}"),
            );
        }
    }
    if !boot_task_installed() {
        if let Err(err) = register_boot_task(dir) {
            log::warn(
                "startup",
                format!("could not re-register fast logon task: {err:#}"),
            );
        }
    }
}

pub fn cleanup_on_uninstall() {
    let _ = restore_whatsapp_autostart();
    let _ = restore_whatsapp_background();
    let _ = set_fast_run_once(Path::new(""), false);
    let _ = remove_boot_task();
}

pub fn snapshot(error: Option<String>) -> StartupSnapshot {
    StartupSnapshot {
        managed: managed_startup_enabled(),
        autostart: install::autostart_enabled(),
        whatsapp_autostart: whatsapp_autostart_state(),
        whatsapp_background: whatsapp_background_state(),
        fast_boot_active: run_once_armed() || boot_task_installed(),
        error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_startup_task_ids_from_appx_manifest() {
        let xml = r#"
            <Applications>
              <Application Id="App">
                <Extensions>
                  <uap5:Extension Category="windows.startupTask">
                    <uap5:StartupTask TaskId="2defd21c-0b9e-4e4e-873a-2a68c47d7da5" Enabled="true" DisplayName="WhatsApp" />
                  </uap5:Extension>
                  <desktop:Extension Category="windows.startupTask">
                    <desktop:StartupTask TaskId='second-task-id' />
                  </desktop:Extension>
                  <uap5:Extension Category="windows.startupTask">
                    <uap5:StartupTask TaskId="2defd21c-0b9e-4e4e-873a-2a68c47d7da5" />
                  </uap5:Extension>
                </Extensions>
              </Application>
            </Applications>
        "#;
        assert_eq!(
            parse_startup_task_ids(xml),
            vec![
                "2defd21c-0b9e-4e4e-873a-2a68c47d7da5".to_string(),
                "second-task-id".to_string()
            ]
        );
        assert!(parse_startup_task_ids("<Package></Package>").is_empty());
    }

    #[test]
    fn classifies_appmodel_startup_state_values() {
        assert_eq!(classify_task_state(Some(2)), WhatsAppStartupState::Enabled);
        assert_eq!(classify_task_state(Some(4)), WhatsAppStartupState::Enabled);
        assert_eq!(classify_task_state(Some(0)), WhatsAppStartupState::Disabled);
        assert_eq!(classify_task_state(Some(1)), WhatsAppStartupState::Disabled);
        assert_eq!(classify_task_state(Some(3)), WhatsAppStartupState::Disabled);
        assert_eq!(classify_task_state(Some(99)), WhatsAppStartupState::Unknown);
        assert_eq!(classify_task_state(None), WhatsAppStartupState::Unknown);
    }

    #[test]
    fn classifies_background_permission_values() {
        assert_eq!(
            classify_background_state(Some(1), Some(1)),
            WhatsAppBackgroundState::Disabled
        );
        assert_eq!(
            classify_background_state(Some(1), None),
            WhatsAppBackgroundState::Disabled
        );
        assert_eq!(
            classify_background_state(None, Some(1)),
            WhatsAppBackgroundState::Disabled
        );
        assert_eq!(
            classify_background_state(Some(0), Some(0)),
            WhatsAppBackgroundState::Enabled
        );
        assert_eq!(
            classify_background_state(None, None),
            WhatsAppBackgroundState::Enabled
        );
    }

    #[test]
    fn escapes_and_builds_least_privilege_boot_task_xml() {
        assert_eq!(escape_xml(r#"A&B <"C">'D'"#), r#"A&amp;B &lt;&quot;C&quot;&gt;&apos;D&apos;"#);
        let xml = build_boot_task_xml(r"C:\Apps & Tools\WhatsForge\whatsforge.exe", r"PC\User & <1>");
        assert!(xml.contains(r#"<?xml version="1.0" encoding="UTF-16"?>"#));
        assert!(xml.contains("<LogonType>InteractiveToken</LogonType>"));
        assert!(xml.contains("<RunLevel>LeastPrivilege</RunLevel>"));
        assert!(xml.contains("<Command>C:\\Apps &amp; Tools\\WhatsForge\\whatsforge.exe</Command>"));
        assert!(xml.contains("<Arguments>--loader --boot</Arguments>"));
        assert!(xml.contains("<UserId>PC\\User &amp; &lt;1&gt;</UserId>"));
        assert!(xml.contains("<UseUnifiedSchedulingEngine>true</UseUnifiedSchedulingEngine>"));
        assert!(!xml.contains("<RunOnlyIfAuthority>"));
        assert!(!xml.contains("<UseUserProfile>"));
        let bytes = encode_utf16le_bom(&xml);
        assert!(bytes.starts_with(&[0xFF, 0xFE]));
        assert_eq!(bytes.len(), 2 + xml.encode_utf16().count() * 2);
    }
}
