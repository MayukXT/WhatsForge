// WhatsForge — one binary, four jobs:
//
//   whatsforge.exe                 the installer window (what people double-click)
//   whatsforge.exe --loader        the resident tray process that keeps the core injected
//   whatsforge.exe --apply-hook    the elevated one-liner that writes the WebView2 policy
//   whatsforge.exe --remove-hook   and the one that takes it back out
//   whatsforge.exe --doctor        what is installed, what is running, what is wrong
//
// Shipping one executable instead of two means the installed copy is byte for
// byte the file that was downloaded, and there is no second binary to embed,
// version-skew or forget to update.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod attach;
mod cdp;
mod install;
mod log;
mod paths;
mod policy;
mod reg;
mod tray;
mod ui;
mod whatsapp;
mod win;

use std::process::ExitCode;

const USAGE: &str = "\
WhatsForge — plugins for WhatsApp Desktop

  whatsforge                 open the installer
  whatsforge --loader        run the loader in the tray (started for you at sign-in)
  whatsforge --uninstall     open the installer on the uninstall page
  whatsforge --doctor        print what is installed and what is running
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
        "--loader" => console_free(tray::run()),
        "--apply-hook" => hook(true),
        "--remove-hook" => hook(false),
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
    println!("  loader running       {}", yes_no(win::is_claimed(paths::LOADER_MUTEX)));
    println!("  log                  {}", paths::log_path().display());

    println!();
    println!("WhatsApp");
    println!("  installed            {}", yes_no(wa.installed));
    println!("  version              {}", wa.version.unwrap_or_else(|| "unknown".into()));
    println!("  running              {}", yes_no(wa.running));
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
