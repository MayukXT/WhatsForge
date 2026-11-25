// WhatsForge — one self-contained executable for setup, resident injection,
// service diagnostics, and updates:
//
//   whatsforge.exe                      installer / repair / uninstall GUI
//   whatsforge.exe --loader [--boot]    resident tray process keeping core injected
//   whatsforge.exe --managed-startup=.. toggle managed WhatsApp sign-in startup order
//   whatsforge.exe --apply-hook / --remove-hook
//                                       elevated helper writing/removing WebView2 flags
//   whatsforge.exe --apply-ota ...      background update swap after installer exit
//   whatsforge.exe --doctor             print install, startup, and injection diagnostics
//
// Shipping one executable means the installed binary is byte for byte the
// downloaded setup program, avoiding extra embedded binaries or version skew.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod attach;
mod cdp;
mod discord_rpc;
mod install;
mod log;
mod ota;
mod paths;
mod plugins;
mod policy;
mod reg;
mod rewind_vault;
mod sha256;
mod startup;
mod state;
mod tray;
mod ui;
mod whatsapp;
mod win;

use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "\
WhatsForge — plugins for WhatsApp Desktop

  whatsforge                      open the installer
  whatsforge --loader [--boot]    run the loader in the tray (--boot starts WhatsApp after attach arms)
  whatsforge --managed-startup=on|off
                                  toggle managed WhatsApp sign-in startup order
  whatsforge --uninstall          open the installer on the uninstall page
  whatsforge --doctor             print what is installed and what is running
  whatsforge --version

  --apply-hook / --remove-hook
      Internal. Writes or removes the WebView2 debugging switches for WhatsApp.
      Needs administrator rights; the installer asks for them when it needs to.
";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let flag = args.first().map(String::as_str).unwrap_or("");

    match flag {
        "" => ui::run(ui::Start::Auto),
        "--uninstall" => ui::run(ui::Start::Uninstall),
        "--loader" => {
            let boot_mode = args.iter().skip(1).any(|arg| arg == "--boot");
            console_free(tray::run(boot_mode))
        }
        "--boot-kickoff" => {
            let dir = paths::installed_dir()
                .or_else(|| std::env::current_exe().ok().and_then(|e| e.parent().map(|p| p.to_path_buf())))
                .unwrap_or_else(paths::default_install_dir);
            let _ = install::start_loader_boot(&dir);
            ExitCode::SUCCESS
        }
        "--managed-startup=on" | "--managed-startup=off" => {
            win::attach_console();
            log::to_file(paths::log_path());
            let enabled = flag.ends_with("=on");
            let dir = paths::installed_dir().unwrap_or_else(paths::default_install_dir);
            match startup::set_managed_startup(&dir, enabled) {
                Ok(()) => {
                    println!(
                        "Managed WhatsApp startup {}.",
                        if enabled { "enabled" } else { "disabled" }
                    );
                    ExitCode::SUCCESS
                }
                Err(err) => {
                    eprintln!("could not update managed startup: {err:#}");
                    ExitCode::FAILURE
                }
            }
        }
        "--apply-hook" => hook(true),
        "--remove-hook" => hook(false),
        "--apply-ota" => {
            log::to_file(paths::log_path());
            let dir = args.get(1).map(PathBuf::from).unwrap_or_else(paths::default_install_dir);
            let staged = args.get(2).map(PathBuf::from).unwrap_or_default();
            let old_pid: u32 = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(0);
            console_free(ota::apply_ota(&dir, &staged, old_pid))
        }
        "--doctor" => {
            win::attach_console();
            doctor();
            ExitCode::SUCCESS
        }
        "--version" | "-v" => {
            win::attach_console();
            println!("whatsforge {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        "--help" | "-h" => {
            win::attach_console();
            print!("{USAGE}");
            ExitCode::SUCCESS
        }
        other => {
            win::attach_console();
            eprintln!("unknown option {other}\n\n{USAGE}");
            ExitCode::from(2)
        }
    }
}

/// The loader has no window and no console; a failure has to go somewhere, and a
/// message box is the only place a person will see it.
fn console_free(result: anyhow::Result<()>) -> ExitCode {
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            log::error("loader", format!("{err:#}"));
            win::error_box("WhatsForge", &format!("{err:#}"));
            ExitCode::FAILURE
        }
    }
}

/// Elevated, silent, and reports only through its exit code — the installer
/// turns that into a sentence.
fn hook(apply: bool) -> ExitCode {
    win::attach_console();
    let what = if apply { "Allowing WhatsApp to accept plugins" } else { "Removing the change" };
    if let Err(err) = win::bail_unless_elevated(what) {
        eprintln!("{err}");
        return ExitCode::from(3);
    }

    let result = if apply { policy::apply() } else { policy::remove() };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("{err:#}");
            ExitCode::FAILURE
        }
    }
}

fn doctor() {
    let wa = whatsapp::state();
    let installed = paths::installed_dir();
    let dir = installed.clone().unwrap_or_else(paths::default_install_dir);

    println!("WhatsForge {}", env!("CARGO_PKG_VERSION"));
    println!("  core in this binary  {}", install::core_build_id());
    println!(
        "  installed            {}",
        match &installed {
            Some(dir) => format!("yes — {}", dir.display()),
            None => "no".into(),
        }
    );
    if let Some(record) = installed.as_deref().and_then(paths::read_record) {
        println!("  installed version    {} ({})", record.version, record.installed_at);
        println!("  installed core       {}", record.core_build_id);
    }
    println!("  starts at sign-in    {}", yes_no(install::autostart_enabled()));
    println!(
        "  manages WhatsApp boot {}",
        yes_no(startup::managed_startup_enabled())
    );
    let fast_label = match (startup::boot_task_installed(), startup::run_once_armed()) {
        (true, true) => "task + RunOnce",
        (true, false) => "task",
        (false, true) => "RunOnce",
        (false, false) => "Run only",
    };
    println!("  fast logon trigger   {}", fast_label);
    println!("  loader running       {}", yes_no(win::is_claimed(paths::LOADER_MUTEX)));
    println!("  log                  {}", paths::log_path().display());

    println!();
    println!("WhatsApp");
    println!("  installed            {}", yes_no(wa.installed));
    println!("  version              {}", wa.version.unwrap_or_else(|| "unknown".into()));
    println!("  running              {}", yes_no(wa.running));
    println!(
        "  own Windows startup  {}",
        match (
            startup::whatsapp_autostart_state(),
            startup::managed_startup_enabled()
        ) {
            (startup::WhatsAppStartupState::Disabled, true) => "disabled (managed by WhatsForge)",
            (startup::WhatsAppStartupState::Disabled, false) => "disabled",
            (startup::WhatsAppStartupState::Enabled, _) => "enabled",
            (startup::WhatsAppStartupState::Unknown, _) => "unknown",
        }
    );
    println!(
        "  background sync/push {}",
        match (
            startup::whatsapp_background_state(),
            startup::managed_startup_enabled()
        ) {
            (startup::WhatsAppBackgroundState::Disabled, true) => "disabled (managed by WhatsForge)",
            (startup::WhatsAppBackgroundState::Disabled, false) => "disabled",
            (startup::WhatsAppBackgroundState::Enabled, _) => "enabled",
        }
    );
    println!(
        "  debugging switches   {}",
        match policy::status() {
            policy::Status::Present => "in place",
            policy::Status::Partial => "partly in place — run a repair",
            policy::Status::Missing => "not set",
        }
    );
    println!(
        "  accepting plugins    {}",
        if wa.debug_ready {
            "yes"
        } else if wa.running {
            "no — restart WhatsApp"
        } else {
            "unknown — WhatsApp is closed"
        }
    );

    if wa.debug_ready {
        let core = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())
            .and_then(|rt| rt.block_on(attach::probe(&dir)).map_err(|e| format!("{e:#}")));
        println!(
            "  core in the page     {}",
            core.unwrap_or_else(|err| format!("could not check ({err})"))
        );
    }

    if !paths::running_from_install() && installed.is_some() {
        println!();
        println!("Note: this is not the installed copy, so `core in this binary` may differ.");
    }
}

fn yes_no(value: bool) -> &'static str {
    if value {
        "yes"
    } else {
        "no"
    }
}
