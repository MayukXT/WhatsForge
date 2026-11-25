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
pub fn uninstall(dir: &Path, remove_hook: bool) -> Result<()> {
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
    let mut deferred = vec![paths::webview_dir()];
    if exe.starts_with(dir) {
        deferred.push(dir.to_path_buf());
    } else if dir.exists() {
        remove_dir_all(dir)
            .with_context(|| format!("could not remove {}", dir.display()))?;
    }
    schedule_cleanup(&deferred);

    log::info("install", "uninstalled");
    Ok(())
}

/// A detached cmd that waits for us to exit, then removes folders we are holding
/// open. Ugly, and the only way to delete the directory a running exe lives in.
fn schedule_cleanup(dirs: &[PathBuf]) {
    let removals = dirs
        .iter()
        .map(|dir| format!(" & rmdir /s /q \"{}\"", dir.display()))
        .collect::<String>();
    let _ = Command::new("cmd.exe")
        .args(["/C", &format!("ping -n 3 127.0.0.1 >nul{removals}")])
        .creation_flags(CREATE_NO_WINDOW | 0x0000_0008)
        .spawn();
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
