//! Loader mode: a tray icon, a message loop, and the attach loop on a worker.
//!
//! The tray is not decoration. A background process that holds a debugging
//! handle on someone's WhatsApp session should be visible and quittable without
//! opening Task Manager. At early user logon (`T+1s`), the attach loop and
//! boot coordination arm immediately even if `explorer.exe`'s taskbar is still
//! initializing; tray icon creation retries asynchronously until ready.

use std::path::PathBuf;
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use muda::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tao::event::{Event, StartCause};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};

use crate::attach::{self, Status};
use crate::{install, log, ota, paths, startup, whatsapp, win};

const TRAY_RGBA: &[u8] = include_bytes!(env!("WF_TRAY_RGBA"));
const TRAY_SIZE: u32 = 32;
const MAX_TRAY_ATTEMPTS: u32 = 30;

enum Wake {
    Status(Status),
    Quit,
}

fn try_build_tray(
    status: &MenuItem,
    restart: &MenuItem,
    setup: &MenuItem,
    quit: &MenuItem,
    summary: &str,
) -> Option<TrayIcon> {
    let menu = Menu::new();
    if menu
        .append_items(&[
            status,
            &PredefinedMenuItem::separator(),
            restart,
            setup,
            &PredefinedMenuItem::separator(),
            quit,
        ])
        .is_err()
    {
        return None;
    }
    let icon = Icon::from_rgba(TRAY_RGBA.to_vec(), TRAY_SIZE, TRAY_SIZE).ok()?;
    TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_tooltip(format!("WhatsForge — {summary}"))
        .with_icon(icon)
        .build()
        .ok()
}

pub fn run(boot_mode: bool) -> Result<()> {
    let Some(_claim) = win::claim(paths::LOADER_MUTEX) else {
        // Not an error: dual fast boot (`WhatsForge Boot` task + `RunOnce` / `Run`)
        // or manual launch racing is expected; whichever claimed the mutex first owns the run.
        log::info("loader", "another loader is already running — exiting");
        return Ok(());
    };

    let dir = paths::installed_dir()
        .or_else(|| std::env::current_exe().ok().and_then(|e| e.parent().map(PathBuf::from)))
        .context("could not work out where WhatsForge is installed")?;
    install::verify(&dir)?;

    log::to_file(paths::log_path());
    ota::cleanup_stale_ota();
    log::info(
        "loader",
        format!("starting {} from {}", env!("CARGO_PKG_VERSION"), dir.display()),
    );
    startup::enforce_if_enabled(&dir);
    let managed_boot = boot_mode && startup::managed_startup_enabled();

    let event_loop = EventLoopBuilder::<Wake>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    // Uninstall asks us to leave through a named event rather than killing us,
    // so the mutex is released cleanly and the folder can be removed.
    {
        let proxy = proxy.clone();
        std::thread::spawn(move || {
            if win::wait_for_signal(paths::LOADER_QUIT_EVENT).is_ok() {
                let _ = proxy.send_event(Wake::Quit);
            }
        });
    }

    let status = MenuItem::new("Starting…", false, None);
    let restart = MenuItem::new("Restart WhatsApp", true, None);
    let setup = MenuItem::new("Open WhatsForge setup…", true, None);
    let quit = MenuItem::new("Quit WhatsForge", true, None);

    let (restart_id, setup_id, quit_id) = (restart.id().clone(), setup.id().clone(), quit.id().clone());
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
        handle_menu(&event, &restart_id, &setup_id, &quit_id, &menu_proxy);
    }));

    // Arm attach loop and boot handoff BEFORE building tray icon so taskbar
    // initialization at logon never delays capture/launch.
    let worker_dir = dir.clone();
    let report: attach::Report = {
        let proxy = proxy.clone();
        Arc::new(move |status| {
            let _ = proxy.send_event(Wake::Status(status));
        })
    };
    let (ready_tx, ready_rx) = mpsc::sync_channel::<()>(1);
    std::thread::spawn(move || {
        let runtime = match tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        {
            Ok(runtime) => runtime,
            Err(err) => {
                log::error("loader", format!("could not start the async runtime: {err}"));
                return;
            }
        };
        runtime.block_on(attach::run(
            worker_dir,
            report,
            Some(ready_tx),
            managed_boot,
        ));
    });

    if managed_boot {
        log::info(
            "loader",
            "boot mode active — arming attach loop before starting WhatsApp",
        );
        std::thread::spawn(move || {
            let _ = ready_rx.recv_timeout(Duration::from_secs(2));
            if let Err(err) = whatsapp::launch_or_restart_for_boot() {
                log::error("loader", format!("boot launch of WhatsApp failed: {err:#}"));
            }
        });
    }

    let mut last_summary = String::from("starting");
    let mut tray = try_build_tray(&status, &restart, &setup, &quit, &last_summary);
    let mut tray_attempts = 0u32;
    if tray.is_none() {
        log::warn(
            "tray",
            "taskbar tray not ready yet; retrying tray icon creation in background",
        );
    }

    event_loop.run(move |event, _, control_flow| {
        if tray.is_some() {
            *control_flow = ControlFlow::Wait;
        } else {
            let delay = if tray_attempts < MAX_TRAY_ATTEMPTS {
                Duration::from_millis(500)
            } else {
                Duration::from_secs(5)
            };
            *control_flow = ControlFlow::WaitUntil(Instant::now() + delay);
        }
        match event {
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) if tray.is_none() => {
                tray_attempts = tray_attempts.saturating_add(1);
                tray = try_build_tray(&status, &restart, &setup, &quit, &last_summary);
                if tray.is_none() && tray_attempts == MAX_TRAY_ATTEMPTS {
                    log::warn(
                        "tray",
                        "tray icon still waiting for taskbar; continuing slow background retries",
                    );
                }
            }
            Event::UserEvent(Wake::Status(state)) => {
                last_summary = state.summary();
                status.set_text(format!("WhatsForge — {last_summary}"));
                if let Some(icon) = &tray {
                    let _ = icon.set_tooltip(Some(format!("WhatsForge — {last_summary}")));
                }
            }
            Event::UserEvent(Wake::Quit) => {
                log::info("loader", "asked to quit");
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    })
}

fn handle_menu(
    event: &MenuEvent,
    restart_id: &muda::MenuId,
    setup_id: &muda::MenuId,
    quit_id: &muda::MenuId,
    proxy: &tao::event_loop::EventLoopProxy<Wake>,
) {
    // Menu callbacks arrive on the UI thread, so anything that blocks — killing
    // and relaunching WhatsApp takes seconds — goes to its own thread.
    if event.id() == restart_id {
        std::thread::spawn(|| {
            if let Err(err) = whatsapp::restart() {
                log::error("tray", format!("restart failed: {err:#}"));
            }
        });
    } else if event.id() == setup_id {
        if let Some(dir) = paths::installed_dir() {
            let _ = std::process::Command::new(paths::exe_in(&dir)).spawn();
        }
    } else if event.id() == quit_id {
        let _ = proxy.send_event(Wake::Quit);
    }
}
