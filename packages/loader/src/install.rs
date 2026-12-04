//! Install, repair and uninstall. Everything here is per-user and reversible;
//! the one elevated step lives in `policy` and is invoked separately.

use std::fs::{copy, create_dir_all, remove_dir_all, write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{bail, Context, Result};

use crate::{log, paths, policy, reg, startup, win};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The core bundle, verified against its build id at compile time by build.rs.
const CORE_JS: &str = include_str!(env!("WF_CORE_PATH"));
const CORE_BUILD_ID: &str = env!("WF_CORE_BUILD_ID");
const ICON: &[u8] = include_bytes!(env!("WF_ICON"));

pub fn core_build_id() -> &'static str {
    CORE_BUILD_ID
}

/// Lays down the program files. Deliberately separate from the registry work so
/// a failure here leaves nothing registered.
pub fn place_files(dir: &Path) -> Result<()> {
    create_dir_all(dir.join("core")).with_context(|| format!("could not create {}", dir.display()))?;

    let exe = std::env::current_exe().context("could not find our own executable")?;
    let target = paths::exe_in(dir);
    if exe != target {
        // Windows refuses to overwrite a running exe. On a repair from the
        // installed copy this is a no-op anyway; otherwise the old one is moved
        // aside and cleaned up on the next install.
        if target.exists() {
            let stale = target.with_extension("old");
            let _ = std::fs::remove_file(&stale);
            std::fs::rename(&target, &stale)
                .or_else(|_| std::fs::remove_file(&target))
                .with_context(|| {
                    format!(
                        "could not replace {} — close WhatsForge from the tray and try again",
                        target.display()
                    )
                })?;
        }
        copy(&exe, &target).with_context(|| format!("could not copy to {}", target.display()))?;
    }
    // Best-effort tidying: the displaced binary once its process has gone, and
    // the `<exe>.WebView2` folder older builds left beside the exe before the
    // installer window was given an explicit data directory.
    let _ = std::fs::remove_file(target.with_extension("old"));
    let _ = remove_dir_all(dir.join("whatsforge.exe.WebView2"));

    write(paths::core_js_in(dir), CORE_JS).context("could not write the core bundle")?;
    write(paths::core_id_in(dir), CORE_BUILD_ID).context("could not write the core build id")?;
    write(paths::icon_in(dir), ICON).context("could not write the icon")?;
    if let Err(err) = crate::plugins::ensure_default_seeded() {
        log::warn("install", format!("could not seed plugins folder: {err:#}"));
    }
    Ok(())
}

pub fn set_autostart_with_boot(dir: &Path, enabled: bool, boot_whatsapp: bool) -> Result<()> {
    let key = reg::Key::create(paths::RUN_KEY).context("could not open the startup list")?;
    if !enabled {
        return key.delete_value(paths::RUN_VALUE);
    }
    // Quoted because the path contains spaces on plenty of machines.
    let command = if boot_whatsapp {
        format!("\"{}\" --loader --boot", paths::exe_in(dir).display())
    } else {
        format!("\"{}\" --loader", paths::exe_in(dir).display())
    };
    key.set_string(paths::RUN_VALUE, &command)
}

pub fn set_autostart(dir: &Path, enabled: bool) -> Result<()> {
    set_autostart_with_boot(dir, enabled, false)
}

pub fn autostart_enabled() -> bool {
    reg::read_string(paths::RUN_KEY, paths::RUN_VALUE).is_some()
}

/// The Apps & features entry, so WhatsForge is uninstallable the normal way
/// rather than only from its own window.
fn register(dir: &Path) -> Result<()> {
    let exe = paths::exe_in(dir);
    let key = reg::Key::create(paths::UNINSTALL_KEY)
        .context("could not write the uninstall entry")?;
    key.set_string("DisplayName", "WhatsForge")?;
    key.set_string("DisplayVersion", env!("CARGO_PKG_VERSION"))?;
    key.set_string("Publisher", "WhatsForge")?;
    key.set_string("DisplayIcon", &paths::icon_in(dir).display().to_string())?;
    key.set_string("InstallLocation", &dir.display().to_string())?;
    key.set_string("UninstallString", &format!("\"{}\" --uninstall", exe.display()))?;
    key.set_u32("NoModify", 1)?;
    key.set_u32("NoRepair", 1)?;
    key.set_u32("EstimatedSize", estimated_kb(dir))?;

    let ours = reg::Key::create(paths::OUR_KEY)?;
    ours.set_string("InstallDir", &dir.display().to_string())?;
    ours.set_string("Version", env!("CARGO_PKG_VERSION"))?;
    ours.set_string("CoreBuildId", CORE_BUILD_ID)?;
    Ok(())
}

fn estimated_kb(dir: &Path) -> u32 {
    fn walk(path: &Path) -> u64 {
        let Ok(entries) = std::fs::read_dir(path) else { return 0 };
        entries
            .flatten()
            .map(|entry| match entry.metadata() {
                Ok(meta) if meta.is_dir() => walk(&entry.path()),
                Ok(meta) => meta.len(),
                Err(_) => 0,
            })
            .sum()
    }
    (walk(dir) / 1024).max(1) as u32
}

pub struct Options {
    pub dir: PathBuf,
    pub autostart: bool,
    pub manage_whatsapp_startup: bool,
    pub shortcut: bool,
}

/// Everything after the files are in place, and everything that does not need
/// elevation. The policy write is the caller's job: it has to be able to report
/// a declined UAC prompt in its own words.
pub fn finish(options: &Options) -> Result<()> {
    if options.manage_whatsapp_startup {
        startup::set_managed_startup(&options.dir, true)?;
    } else {
        if let Err(err) = startup::set_managed_startup(&options.dir, false) {
            log::warn(
                "install",
                format!("could not clear managed WhatsApp startup: {err:#}"),
            );
        }
        set_autostart(&options.dir, options.autostart)?;
    }

    if options.shortcut {
        let lnk = paths::start_menu_shortcut();
        if let Some(parent) = lnk.parent() {
            let _ = create_dir_all(parent);
        }
        // A missing Start Menu shortcut is cosmetic; it must not fail an install.
        if let Err(err) = win::create_shortcut(
            &lnk,
            &paths::exe_in(&options.dir),
            "",
            "WhatsForge — plugins for WhatsApp Desktop",
            &paths::icon_in(&options.dir),
        ) {
            log::warn("install", format!("could not create the Start Menu shortcut: {err:#}"));
        }
    }

    register(&options.dir)?;

    let record = paths::Record {
        version: env!("CARGO_PKG_VERSION").to_string(),
        installed_at: win::timestamp(),
        dir: options.dir.display().to_string(),
        core_build_id: CORE_BUILD_ID.to_string(),
        autostart: options.autostart || options.manage_whatsapp_startup,
        manage_whatsapp_startup: options.manage_whatsapp_startup,
    };
    write(
        paths::record_in(&options.dir),
        serde_json::to_string_pretty(&record)?,
    )
    .context("could not write install.json")?;

    log::info("install", format!("installed to {}", options.dir.display()));
    Ok(())
}

/// Starts the resident loader detached, so it outlives the installer window.
pub fn start_loader(dir: &Path) -> Result<()> {
    Command::new(paths::exe_in(dir))
        .arg("--loader")
        .creation_flags(CREATE_NO_WINDOW | 0x0000_0008 /* DETACHED_PROCESS */)
        .spawn()
        .context("could not start the WhatsForge loader")?;
    Ok(())
}

/// Starts the resident loader in boot-coordination mode, detached.
pub fn start_loader_boot(dir: &Path) -> Result<()> {
    Command::new(paths::exe_in(dir))
        .args(["--loader", "--boot"])
        .creation_flags(CREATE_NO_WINDOW | 0x0000_0008 /* DETACHED_PROCESS */)
        .spawn()
        .context("could not start the WhatsForge boot loader")?;
    Ok(())
}

/// Asks a running loader to exit and waits for it to let go of its mutex, so the
/// folder it is running from can be deleted.
pub fn stop_loader() {
    if !win::is_claimed(paths::LOADER_MUTEX) {
        return;
    }
    win::signal(paths::LOADER_QUIT_EVENT);
    for _ in 0..40 {
        if !win::is_claimed(paths::LOADER_MUTEX) {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    log::warn("install", "the loader did not stop when asked");
}

/// Removes everything, in the order that leaves the least behind if a step
/// fails: stop the loader, drop the hook, then the registry, then the files.
#[allow(dead_code)]
pub fn uninstall(dir: &Path, remove_hook: bool) -> Result<()> {
    let deferred = uninstall_deferred(dir, remove_hook)?;
    schedule_deferred_cleanup(deferred);
    Ok(())
}

pub struct DeferredCleanup {
    pub install_dir: Option<std::path::PathBuf>,
    pub webview_dir: std::path::PathBuf,
}

/// Removes registry/startup/artifacts and returns the deferred cleanup handles
/// so GUI uninstall can wait until WebView2 actually closes on exit.
pub fn uninstall_deferred(dir: &Path, remove_hook: bool) -> Result<DeferredCleanup> {
    stop_loader();

    if remove_hook {
        policy::remove().context("could not remove the WebView2 debugging switches")?;
    }

    startup::cleanup_on_uninstall();
    let _ = set_autostart(dir, false);
    let _ = std::fs::remove_file(paths::start_menu_shortcut());
    let _ = reg::delete_tree(paths::UNINSTALL_KEY);
    let _ = reg::delete_tree(paths::OUR_KEY);

    // The running binary is inside the folder being deleted, so the folder can
    // only go after we exit. Same for WebView2's scratch folder, which this very
    // window has open. Settings under data_dir() stay: a reinstall should not
    // lose someone's plugin configuration.
    let exe = std::env::current_exe().unwrap_or_default();
    let has_marker = has_whatsforge_marker(dir);
    let can_remove_dir = dir.parent().is_some() && has_marker;
    if !has_marker {
        log::warn(
            "install",
            format!(
                "refusing to remove {}: missing WhatsForge install marker",
                dir.display()
            ),
        );
        Ok(DeferredCleanup {
            install_dir: None,
            webview_dir: paths::webview_dir(),
        })
    } else if exe.starts_with(dir) {
        remove_known_artifacts_except_exe(dir);
        Ok(DeferredCleanup {
            install_dir: can_remove_dir.then(|| dir.to_path_buf()),
            webview_dir: paths::webview_dir(),
        })
    } else {
        remove_known_artifacts(dir, can_remove_dir)
            .with_context(|| format!("could not remove {}", dir.display()))?;
        Ok(DeferredCleanup {
            install_dir: None,
            webview_dir: paths::webview_dir(),
        })
    }
}

pub fn schedule_deferred_cleanup(deferred: DeferredCleanup) {
    schedule_cleanup(
        deferred.install_dir.as_deref(),
        &deferred.webview_dir,
        std::process::id(),
    );
    log::info("install", "uninstalled");
}

const KNOWN_INSTALL_FILES: &[&str] = &[
    "whatsforge.exe",
    "whatsforge.old",
    "whatsforge.ico",
    "install.json",
];
const KNOWN_INSTALL_DIRS: &[&str] = &["core", ".ota-rollback"];

fn has_whatsforge_marker(dir: &std::path::Path) -> bool {
    paths::exe_in(dir).exists() || paths::record_in(dir).exists()
}

fn remove_known_artifacts_except_exe(dir: &std::path::Path) {
    for name in KNOWN_INSTALL_FILES {
        if *name == "whatsforge.exe" {
            continue;
        }
        let path = dir.join(name);
        if path.exists() {
            let _ = std::fs::remove_file(path);
        }
    }
    for sub in KNOWN_INSTALL_DIRS {
        let path = dir.join(sub);
        if path.exists() {
            let _ = std::fs::remove_dir_all(path);
        }
    }
}

fn remove_known_artifacts(dir: &std::path::Path, remove_parent_if_empty: bool) -> Result<()> {
    if !dir.exists() {
        return Ok(());
    }
    for name in KNOWN_INSTALL_FILES {
        let path = dir.join(name);
        if path.exists() {
            std::fs::remove_file(&path)?;
        }
    }
    for sub in KNOWN_INSTALL_DIRS {
        let path = dir.join(sub);
        if path.exists() {
            std::fs::remove_dir_all(&path)?;
        }
    }
    if remove_parent_if_empty && dir.parent().is_some() {
        // Non-recursive removal: never delete unrelated user files inside `dir`.
        let _ = std::fs::remove_dir(dir);
    }
    Ok(())
}

/// Waits in the background for this process to exit, then removes only WhatsForge's
/// known leftover files (plus `%LOCALAPPDATA%\WhatsForge\webview`).
fn schedule_cleanup(install_dir: Option<&std::path::Path>, webview_dir: &std::path::Path, pid: u32) {
    let ps_script = concat!(
        "Wait-Process -Id ([int]$env:WF_CLEAN_PID) -Timeout 15 -ErrorAction SilentlyContinue; ",
        "Start-Sleep -Milliseconds 250; ",
        "$wv = $env:WF_CLEAN_WEBVIEW; ",
        "if ($wv -and (Test-Path -LiteralPath $wv)) { Remove-Item -LiteralPath $wv -Recurse -Force -ErrorAction SilentlyContinue }; ",
        "$inst = $env:WF_CLEAN_INSTALL_DIR; ",
        "if ($inst -and (Test-Path -LiteralPath $inst)) { ",
        "  foreach ($f in ($env:WF_CLEAN_FILES -split ';')) { ",
        "    if (-not $f) { continue }; ",
        "    $p = Join-Path $inst $f; ",
        "    if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue } ",
        "  }; ",
        "  foreach ($d in ($env:WF_CLEAN_DIRS -split ';')) { ",
        "    if (-not $d) { continue }; ",
        "    $p = Join-Path $inst $d; ",
        "    if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue } ",
        "  }; ",
        "  $parent = Split-Path -Path $inst -Parent; ",
        "  if ($parent -and (Test-Path -LiteralPath $inst) -and -not (Get-ChildItem -LiteralPath $inst -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) { ",
        "    Remove-Item -LiteralPath $inst -Force -ErrorAction SilentlyContinue ",
        "  } ",
        "}"
    );
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps_script])
        .env("WF_CLEAN_PID", pid.to_string())
        .env("WF_CLEAN_WEBVIEW", webview_dir.as_os_str())
        .env(
            "WF_CLEAN_INSTALL_DIR",
            install_dir.map(|p| p.as_os_str()).unwrap_or_default(),
        )
        .env("WF_CLEAN_FILES", KNOWN_INSTALL_FILES.join(";"))
        .env("WF_CLEAN_DIRS", KNOWN_INSTALL_DIRS.join(";"))
        .creation_flags(CREATE_NO_WINDOW | 0x0000_0008);
    let _ = cmd.spawn();
}

#[cfg(test)]
mod uninstall_tests {
    use super::*;

    #[test]
    fn marker_and_artifact_cleanup_preserve_unrelated_files() {
        let base = std::env::temp_dir().join(format!(
            "wf-uninstall-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("core")).unwrap();
        std::fs::create_dir_all(base.join(".ota-rollback")).unwrap();
        std::fs::write(base.join("whatsforge.exe"), b"exe").unwrap();
        std::fs::write(base.join("install.json"), b"{}").unwrap();
        std::fs::write(base.join("core").join("whatsforge.js"), b"js").unwrap();
        std::fs::write(base.join("user-notes.txt"), b"keep").unwrap();

        assert!(has_whatsforge_marker(&base));
        remove_known_artifacts(&base, true).unwrap();

        assert!(!base.join("whatsforge.exe").exists());
        assert!(!base.join("install.json").exists());
        assert!(!base.join("core").exists());
        assert!(!base.join(".ota-rollback").exists());
        assert!(base.join("user-notes.txt").exists(), "unrelated files must survive");

        let no_marker = base.join("unmarked");
        std::fs::create_dir_all(&no_marker).unwrap();
        assert!(!has_whatsforge_marker(&no_marker));
        assert!(std::path::Path::new("C:\\").parent().is_none());

        let _ = std::fs::remove_dir_all(&base);
    }
}

pub fn verify(dir: &Path) -> Result<()> {
    if !paths::exe_in(dir).exists() {
        bail!("no whatsforge.exe in {}", dir.display());
    }
    if !paths::core_js_in(dir).exists() {
        bail!("the core bundle is missing from {}", dir.display());
    }
    Ok(())
}
