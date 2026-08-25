//! Loader mode: a tray icon, a message loop, and the attach loop on a worker.
//!
//! The tray is not decoration. A background process that holds a debugging
//! handle on someone's WhatsApp session should be visible and quittable without
//! opening Task Manager.

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, Result};
use muda::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tao::event::Event;
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tray_icon::{Icon, TrayIconBuilder};

use crate::attach::{self, Status};
use crate::{install, log, paths, whatsapp, win};

const TRAY_RGBA: &[u8] = include_bytes!(env!("WF_TRAY_RGBA"));
const TRAY_SIZE: u32 = 32;

enum Wake {
    Status(Status),
    Quit,
}

pub fn run() -> Result<()> {
    let Some(_claim) = win::claim(paths::LOADER_MUTEX) else {
        // Not an error: autostart and a manual launch racing is normal, and the
        // one that got there first is doing the job.
        log::info("loader", "another loader is already running — exiting");
        return Ok(());
    };

    let dir = paths::installed_dir()
        .or_else(|| std::env::current_exe().ok().and_then(|e| e.parent().map(PathBuf::from)))
        .context("could not work out where WhatsForge is installed")?;
    install::verify(&dir)?;

    log::to_file(paths::log_path());
    log::info(
        "loader",
        format!("starting {} from {}", env!("CARGO_PKG_VERSION"), dir.display()),
    );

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
    let menu = Menu::new();
    menu.append_items(&[
        &status,
        &PredefinedMenuItem::separator(),
        &restart,
        &setup,
        &PredefinedMenuItem::separator(),
        &quit,
    ])?;

    let icon = Icon::from_rgba(TRAY_RGBA.to_vec(), TRAY_SIZE, TRAY_SIZE)
        .context("the tray icon data is the wrong shape")?;
    let tray = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_tooltip("WhatsForge — starting")
        .with_icon(icon)
        .build()
        .context("could not create the tray icon")?;

    let (restart_id, setup_id, quit_id) = (restart.id().clone(), setup.id().clone(), quit.id().clone());
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
        handle_menu(&event, &restart_id, &setup_id, &quit_id, &menu_proxy);
    }));

    let worker_dir = dir.clone();
    let report: attach::Report = {
        let proxy = proxy.clone();
        Arc::new(move |status| {
            let _ = proxy.send_event(Wake::Status(status));
        })
    };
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
        runtime.block_on(attach::run(worker_dir, report));
    });

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(Wake::Status(state)) => {
                let text = state.summary();
                status.set_text(format!("WhatsForge — {text}"));
                let _ = tray.set_tooltip(Some(format!("WhatsForge — {text}")));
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
