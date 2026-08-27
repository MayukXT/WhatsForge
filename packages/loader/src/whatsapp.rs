//! Finding, reading and restarting the official WhatsApp Desktop client.

use std::os::windows::process::CommandExt;
use std::process::Command;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};
use serde::Serialize;
use windows::core::PCWSTR;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
use windows::Win32::UI::Shell::{
    ApplicationActivationManager, IApplicationActivationManager, AO_NONE,
};

use crate::reg::wide;
use crate::{log, paths, win};

/// Spawned helpers must not flash a console window; the installer is a GUI.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize)]
pub struct State {
    pub installed: bool,
    pub version: Option<String>,
    pub running: bool,
    /// Present only when this WhatsApp was started with the debugging switches,
    /// which is what tells the installer whether a restart is still needed.
    pub debug_ready: bool,
}

pub fn state() -> State {
    let version = package_version();
    let running = running();
    State {
        installed: version.is_some() || paths::wa_profile_dir().exists(),
        version,
        running,
        // A port file left behind by a previous run says nothing about now, so
        // this is only meaningful while the process is actually up.
        debug_ready: running && debug_port().is_some(),
    }
}

/// Version out of the package full name, e.g.
/// `5319275A.WhatsAppDesktop_2.2631.102.0_x64__cv1g1gvanyjgm` -> `2.2631.102.0`.
pub fn package_version() -> Option<String> {
    let family = wide(paths::PACKAGE_FAMILY);
    unsafe {
        let mut count = 0u32;
        let mut chars = 0u32;
        // First call sizes the buffers; a zero count means the app is not there.
        let _ = windows::Win32::Storage::Packaging::Appx::GetPackagesByPackageFamily(
            PCWSTR(family.as_ptr()),
            &mut count,
            None,
            &mut chars,
            None,
        );
        if count == 0 || chars == 0 {
            return None;
        }

        let mut names = vec![windows::core::PWSTR::null(); count as usize];
        let mut buffer = vec![0u16; chars as usize];
        let code = windows::Win32::Storage::Packaging::Appx::GetPackagesByPackageFamily(
            PCWSTR(family.as_ptr()),
            &mut count,
            Some(names.as_mut_ptr()),
            &mut chars,
            Some(windows::core::PWSTR(buffer.as_mut_ptr())),
        );
        if code != windows::Win32::Foundation::ERROR_SUCCESS {
            return None;
        }

        names
            .first()
            .and_then(|name| name.to_string().ok())
            .and_then(|full| full.split('_').nth(1).map(str::to_string))
    }
}

pub fn running() -> bool {
    win::process_running(paths::WA_PROCESS)
}

/// The port WebView2 was handed, if this WhatsApp was launched with the hook.
pub fn debug_port() -> Option<u16> {
    let raw = std::fs::read_to_string(paths::devtools_port_file()).ok()?;
    let port: u16 = raw.lines().next()?.trim().parse().ok()?;
    (port > 0).then_some(port)
}

/// Closing WhatsApp means killing it: the app treats a close request as
/// minimise-to-tray, so a polite signal leaves it running.
pub fn stop() -> Result<()> {
    if !running() {
        return Ok(());
    }
    let status = Command::new("taskkill.exe")
        .args(["/F", "/IM", paths::WA_PROCESS])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| anyhow!("could not run taskkill: {e}"))?;
    if !status.status.success() && running() {
        bail!("WhatsApp did not close — close it from the tray and try again");
    }

    let deadline = Instant::now() + Duration::from_secs(8);
    while running() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(150));
    }
    if running() {
        bail!("WhatsApp is still running after being asked to close");
    }

    // taskkill is not a clean shutdown, so WebView2 never gets to delete its own
    // port file. A stale one makes us report "accepting plugins" for a closed
    // app, and makes the wait after a relaunch return before the app is up.
    let _ = std::fs::remove_file(paths::devtools_port_file());
    Ok(())
}

/// Starts the packaged app. An MSIX app cannot be launched by path, hence the
/// activation manager rather than Command::new.
pub fn launch() -> Result<()> {
    win::com_init();
    let aumid = wide(paths::AUMID);
    unsafe {
        let manager: IApplicationActivationManager =
            CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_ALL)
                .map_err(|e| anyhow!("could not reach the app activation manager: {}", e.message()))?;
        manager
            .ActivateApplication(PCWSTR(aumid.as_ptr()), PCWSTR::null(), AO_NONE)
            .map_err(|e| anyhow!("could not start WhatsApp: {}", e.message()))?;
    }
    Ok(())
}

/// Launches and waits for the debugging port, so a caller can show "accepting
/// plugins" the moment it is true rather than a stale "closed".
pub fn start() -> Result<()> {
    if running() {
        return Ok(());
    }
    launch()?;
    wait_for_debug();
    Ok(())
}

pub fn restart() -> Result<()> {
    log::info("whatsapp", "restarting the client");
    stop()?;
    // Give the package a moment to release its WebView2 profile, or the new
    // instance can come up without a debugging port.
    std::thread::sleep(Duration::from_millis(900));
    launch()?;
    wait_for_debug();
    Ok(())
}

/// Not fatal if this times out — the user can see the window for themselves.
fn wait_for_debug() {
    let deadline = Instant::now() + Duration::from_secs(20);
    while debug_port().is_none() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(250));
    }
}
