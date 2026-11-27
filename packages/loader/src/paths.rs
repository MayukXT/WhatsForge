//! Every path and registry location WhatsForge touches, in one place.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::reg;

/// The MSIX package family. Stable across WhatsApp updates.
pub const PACKAGE_FAMILY: &str = "5319275A.WhatsAppDesktop_cv1g1gvanyjgm";
/// What `IApplicationActivationManager` wants in order to start the app.
pub const AUMID: &str = "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App";
/// The process that owns the WebView2 host. Never kill the webview children by
/// image name — other apps have their own.
pub const WA_PROCESS: &str = "WhatsApp.Root.exe";

pub const OUR_KEY: &str = r"Software\WhatsForge";
pub const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub const RUN_ONCE_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\RunOnce";
pub const STARTUP_APPROVED_RUN_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
pub const UNINSTALL_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Uninstall\WhatsForge";
pub const RUN_VALUE: &str = "WhatsForge";
pub const BOOT_TASK_NAME: &str = "WhatsForge Boot";
pub const MANAGE_WA_STARTUP_VALUE: &str = "ManageWhatsAppStartup";
pub const PREV_WA_STARTUP_STATE_VALUE: &str = "PrevWhatsAppStartupState";
pub const PREV_WA_BG_DISABLED_VALUE: &str = "PrevWaBgDisabled";
pub const PREV_WA_BG_DISABLED_BY_USER_VALUE: &str = "PrevWaBgDisabledByUser";
pub const PREV_WA_BG_IGNORE_BATTERY_VALUE: &str = "PrevWaBgIgnoreBatterySaver";

/// Per-user MSIX StartupTask & background permission stores for WhatsApp Desktop. No admin rights required.
pub const WA_SYSTEM_APP_DATA_KEY: &str =
    r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\SystemAppData\5319275A.WhatsAppDesktop_cv1g1gvanyjgm";
pub const WA_DEFAULT_STARTUP_TASK_ID: &str = "2defd21c-0b9e-4e4e-873a-2a68c47d7da5";
pub const WA_BG_ACCESS_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\BackgroundAccessApplications\5319275A.WhatsAppDesktop_cv1g1gvanyjgm";

/// One loader at a time, and a way to ask it to stop.
pub const LOADER_MUTEX: &str = r"Local\WhatsForge.Loader";
pub const LOADER_QUIT_EVENT: &str = r"Local\WhatsForge.Loader.Quit";

fn env_dir(name: &str) -> PathBuf {
    PathBuf::from(std::env::var_os(name).unwrap_or_default())
}

pub fn local_app_data() -> PathBuf {
    env_dir("LOCALAPPDATA")
}

/// Where per-user apps go on Windows — same place VS Code and Discord land.
pub fn default_install_dir() -> PathBuf {
    local_app_data().join("Programs").join("WhatsForge")
}

/// Logs and anything else generated at runtime. Never mixed with the program.
pub fn data_dir() -> PathBuf {
    local_app_data().join("WhatsForge")
}

pub fn log_path() -> PathBuf {
    data_dir().join("logs").join("loader.log")
}

/// The latest configuration snapshot opened by the panel's native editor
/// action. It is user data, kept outside the installed program directory so an
/// update never overwrites it.
pub fn config_preview_path() -> PathBuf {
    data_dir().join("backups").join("whatsforge-config.json")
}

/// User-installed CSS themes. Files are discovered only from this direct folder;
/// the loader never scans arbitrary locations or reads paths supplied by the page.
pub fn themes_dir() -> PathBuf {
    data_dir().join("themes")
}

/// User-manageable plugins folder. Preloaded plugins are seeded here on first run
/// and updated cleanly; custom plugin folders can be added or removed directly.
pub fn plugins_dir() -> PathBuf {
    data_dir().join("plugins")
}

/// Durable user state vault (settings, plugin choices, preferences, Focus Lock,
/// and custom sound assets), stored outside WhatsApp's WebView2 profile so
/// account logouts and updates never wipe it.
pub fn state_dir() -> PathBuf {
    data_dir().join("state")
}

#[allow(dead_code)]
pub fn seeded_plugins_path() -> PathBuf {
    state_dir().join("seeded-plugins.json")
}

#[allow(dead_code)]
pub fn profile_state_path() -> PathBuf {
    state_dir().join("profile.json")
}

#[allow(dead_code)]
pub fn profile_backup_path() -> PathBuf {
    state_dir().join("profile.bak.json")
}

pub fn sounds_state_dir() -> PathBuf {
    state_dir().join("sounds")
}

pub fn rewind_dir() -> PathBuf {
    data_dir().join("rewind")
}

pub fn ota_dir() -> PathBuf {
    data_dir().join("ota")
}

pub fn ota_error_path() -> PathBuf {
    state_dir().join("ota-error.json")
}

/// WebView2's own scratch space for the installer window. Left to itself it
/// creates `<exe>.WebView2` beside the executable, which means a stray folder in
/// whatever directory the setup was downloaded to, and a window that refuses to
/// open if that directory is read-only.
pub fn webview_dir() -> PathBuf {
    data_dir().join("webview")
}

pub fn start_menu_shortcut() -> PathBuf {
    env_dir("APPDATA")
        .join(r"Microsoft\Windows\Start Menu\Programs")
        .join("WhatsForge.lnk")
}

pub fn wa_profile_dir() -> PathBuf {
    local_app_data()
        .join("Packages")
        .join(PACKAGE_FAMILY)
        .join("LocalCache")
        .join("EBWebView")
}

/// WebView2 writes the port it was actually given here. Never assume 9222 —
/// Windows Widgets squats on it.
pub fn devtools_port_file() -> PathBuf {
    wa_profile_dir().join("DevToolsActivePort")
}

pub fn exe_in(dir: &Path) -> PathBuf {
    dir.join("whatsforge.exe")
}

pub fn core_js_in(dir: &Path) -> PathBuf {
    dir.join("core").join("whatsforge.js")
}

pub fn core_id_in(dir: &Path) -> PathBuf {
    dir.join("core").join("build-id.txt")
}

pub fn icon_in(dir: &Path) -> PathBuf {
    dir.join("whatsforge.ico")
}

pub fn record_in(dir: &Path) -> PathBuf {
    dir.join("install.json")
}

/// What one install left behind, as written at install time.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Record {
    pub version: String,
    pub installed_at: String,
    pub dir: String,
    pub core_build_id: String,
    pub autostart: bool,
    #[serde(default)]
    pub manage_whatsapp_startup: bool,
}

/// Where an existing install lives, according to the registry. A freshly
/// downloaded setup binary has no other way to know.
pub fn installed_dir() -> Option<PathBuf> {
    let dir = reg::read_string(OUR_KEY, "InstallDir")?;
    let dir = PathBuf::from(dir);
    exe_in(&dir).exists().then_some(dir)
}

pub fn read_record(dir: &Path) -> Option<Record> {
    let text = std::fs::read_to_string(record_in(dir)).ok()?;
    serde_json::from_str(&text).ok()
}

/// True when this executable is the installed copy rather than a download.
pub fn running_from_install() -> bool {
    match (std::env::current_exe(), installed_dir()) {
        (Ok(exe), Some(dir)) => exe.starts_with(dir),
        _ => false,
    }
}
