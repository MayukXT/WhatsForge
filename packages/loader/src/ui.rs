//! The installer window.
//!
//! Shape of this file: the whole interface is one view model computed in Rust
//! and handed to `window.wfRender`. The page renders it and sends back named
//! actions — it holds no state of its own. That keeps "what happens when the
//! hook is half-installed and WhatsApp is closed" in one place instead of spread
//! across markup.
//!
//! Everything slow — copying, elevation, restarting WhatsApp — happens on a
//! worker thread and reports back through the event loop. Doing any of it inside
//! the IPC callback would freeze the window mid-install.

use std::path::PathBuf;
use std::process::ExitCode;

use serde_json::{json, Value};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::{Icon, WindowBuilder};
use wry::WebViewBuilder;

use crate::install::{self, Options};
use crate::win::Elevation;
use crate::{log, paths, policy, startup, whatsapp, win};

const INDEX: &str = include_str!("ui/index.html");
const LOGO: &str = include_str!(concat!(env!("OUT_DIR"), "/logo.b64"));
const WINDOW_RGBA: &[u8] = include_bytes!(env!("WF_WINDOW_RGBA"));
const WINDOW_ICON_SIZE: u32 = 64;
/// Fixed. Only the height follows the page.
const WIDTH: f64 = 480.0;

pub enum Start {
    Auto,
    Uninstall,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Page {
    Blocked,
    Ready,
    Installed,
    Remove,
    Work,
    Restart,
    Done,
}

#[derive(Clone)]
struct Step {
    id: &'static str,
    name: &'static str,
    mark: &'static str,
    detail: String,
}

const INSTALL_STEPS: [(&str, &str); 4] = [
    ("files", "Copying WhatsForge into place"),
    ("hook", "Allowing WhatsApp to accept plugins"),
    ("startup", "Startup entry and Start Menu shortcut"),
    ("start", "Starting WhatsForge"),
];

const REMOVE_STEPS: [(&str, &str); 3] = [
    ("stop", "Stopping WhatsForge"),
    ("hook", "Undoing the WhatsApp setting"),
    ("files", "Removing files"),
];

enum Wake {
    /// A named action from the page, with its optional value.
    Action(String, Value),
    Step(&'static str, &'static str, String),
    Failed(String),
    Installed { restart: Restart },
    Removed(install::DeferredCleanup),
    Restarted(Result<(), String>),
    /// Start/quit/restart driven from the manage page, which stays on the page.
    WaDone(Result<(), String>),
    PickFolder,
}

#[derive(Clone, Copy)]
enum Restart {
    /// WhatsApp is running without the hook — only a restart finishes the job.
    Needed,
    /// WhatsApp is closed; nothing to restart, just open it when ready.
    Closed,
    /// Already accepting plugins; the loader reloads the page itself.
    NotNeeded,
}

struct App {
    dir: PathBuf,
    autostart: bool,
    managed_startup: bool,
    page: Page,
    steps: Vec<Step>,
    error: Option<String>,
    /// What the primary action retries after a failure.
    retry: &'static str,
    done_title: String,
    done_lede: String,
    show_hint: bool,
    installed: Option<PathBuf>,
    wa: whatsapp::State,
    /// Set while a start/quit/restart from the manage page is in flight, so the
    /// row can say so instead of looking like nothing happened.
    wa_busy: Option<&'static str>,
    pending_cleanup: Option<install::DeferredCleanup>,
}

impl App {
    fn new(start: &Start) -> App {
        let wa = whatsapp::state();
        let installed = paths::installed_dir();
        let page = if matches!(start, Start::Uninstall) && installed.is_some() {
            Page::Remove
        } else if !wa.installed {
            Page::Blocked
        } else if installed.is_some() {
            Page::Installed
        } else {
            Page::Ready
        };

        App {
            dir: installed.clone().unwrap_or_else(paths::default_install_dir),
            autostart: installed.is_none() || install::autostart_enabled(),
            managed_startup: if installed.is_some() {
                startup::managed_startup_enabled()
            } else {
                true
            },
            page,
            steps: Vec::new(),
            error: None,
            retry: "install",
            done_title: String::new(),
            done_lede: String::new(),
            show_hint: true,
            installed,
            wa,
            wa_busy: None,
            pending_cleanup: None,
        }
    }

    fn refresh(&mut self) {
        self.wa = whatsapp::state();
        self.installed = paths::installed_dir();
    }

    /// The ready page shows only what the user could not have known: which
    /// WhatsApp was found, and whether Windows will interrupt them.
    fn facts(&self) -> Vec<Value> {
        vec![
            json!({
                "mark": if self.wa.installed { "ok" } else { "bad" },
                "name": "WhatsApp Desktop",
                "value": self.wa.version.clone().unwrap_or_else(|| "not found".into())
            }),
            match policy::status() {
                policy::Status::Present => json!({
                    "mark": "ok", "name": "Plugin permission", "value": "granted"
                }),
                policy::Status::Partial => json!({
                    "mark": "pending", "name": "Plugin permission", "value": "needs repair"
                }),
                policy::Status::Missing => json!({
                    "mark": "pending", "name": "Plugin permission", "value": "Windows asks"
                }),
            },
        ]
    }

    fn installed_facts(&self) -> Vec<Value> {
        let record = self.installed.as_deref().and_then(paths::read_record);
        let running = win::is_claimed(paths::LOADER_MUTEX);

        // WhatsApp is the one row a person may need to act on, so it carries the
        // action instead of making them go and find the app themselves.
        let (wa_mark, wa_value, wa_acts) = match self.wa_busy {
            Some(word) => ("busy", word.to_string(), vec![]),
            None if !self.wa.running => (
                "pending",
                "closed".to_string(),
                vec![button("Start", "wa-start")],
            ),
            None if self.wa.debug_ready => (
                "ok",
                "accepting plugins".to_string(),
                vec![button("Quit", "wa-quit"), button("Restart", "wa-restart")],
            ),
            None => (
                "pending",
                "restart needed".to_string(),
                vec![button("Restart", "wa-restart")],
            ),
        };

        vec![
            json!({
                "mark": if running { "ok" } else { "pending" },
                "name": "WhatsForge",
                "value": if running { "running" } else { "not running" }
            }),
            json!({
                "mark": wa_mark,
                "name": "WhatsApp",
                "value": wa_value,
                "acts": wa_acts
            }),
            json!({
                "mark": "ok",
                "name": "Version",
                "value": format!(
                    "{} · {}",
                    record.as_ref().map(|r| r.version.clone())
                        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string()),
                    record.as_ref().map(|r| r.core_build_id.clone())
                        .unwrap_or_else(|| install::core_build_id().to_string())
                )
            }),
        ]
    }

    fn model(&self) -> Value {
        let (page, mut model) = match self.page {
            Page::Blocked => ("blocked", json!({ "go": button("Close", "close") })),
            Page::Ready => (
                "ready",
                json!({
                    "facts": self.facts(),
                    "dir": self.dir.display().to_string(),
                    "autostart": self.autostart,
                    "managedStartup": self.managed_startup,
                    "error": self.error,
                    "go": button("Install", "install")
                }),
            ),
            Page::Installed => {
                let record = self.installed.as_deref().and_then(paths::read_record);
                let is_upgrade = record.as_ref().is_some_and(|r| {
                    crate::ota::is_newer_version(env!("CARGO_PKG_VERSION"), &r.version)
                });
                let alt_label = if is_upgrade { "Update" } else { "Repair" };
                (
                    "installed",
                    json!({
                        "dir": self.dir.display().to_string(),
                        "facts": self.installed_facts(),
                        "autostart": install::autostart_enabled(),
                        "managedStartup": startup::managed_startup_enabled(),
                        "error": self.error,
                        "left": danger("Uninstall", "uninstall"),
                        "alt": button(alt_label, "repair"),
                        "go": button("Close", "close")
                    }),
                )
            }
            Page::Remove => (
                "remove",
                json!({
                    "alt": button("Keep it", "back"),
                    "go": danger("Remove", "confirm-remove")
                }),
            ),
            Page::Work => {
                let removing = self.retry == "confirm-remove";
                let mut model = json!({
                    "title": match (&self.error, removing) {
                        (Some(_), false) => "Install failed",
                        (Some(_), true) => "Could not finish",
                        (None, false) => "Installing",
                        (None, true) => "Removing",
                    },
                    "steps": self.steps.iter().map(|step| json!({
                        "mark": step.mark, "name": step.name, "detail": step.detail
                    })).collect::<Vec<_>>(),
                    "error": self.error
                });
                if self.error.is_some() {
                    model["left"] = button("Close", "close");
                    model["alt"] = button("Open the log", "open-log");
                    model["go"] = button("Try again", self.retry);
                }
                ("work", model)
            }
            Page::Restart => (
                "restart",
                json!({
                    "alt": button("Later", "skip-restart"),
                    "go": button("Restart WhatsApp", "restart")
                }),
            ),
            Page::Done => {
                let mut model = json!({
                    "title": self.done_title,
                    "lede": self.done_lede,
                    "showHint": self.show_hint,
                    "go": button("Close", "close")
                });
                if !self.wa.running {
                    model["alt"] = button("Open WhatsApp", "launch");
                }
                ("done", model)
            }
        };
        model["page"] = json!(page);
        model
    }
}

fn button(label: &str, action: &'static str) -> Value {
    json!({ "label": label, "action": action })
}

fn danger(label: &str, action: &'static str) -> Value {
    json!({ "label": label, "action": action, "danger": true })
}

pub fn run(start: Start) -> ExitCode {
    log::to_file(paths::log_path());
    match show(start) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            log::error("ui", format!("{err:#}"));
            win::error_box(
                "WhatsForge Setup",
                &format!("WhatsForge could not open its window.\n\n{err:#}"),
            );
            ExitCode::FAILURE
        }
    }
}

fn show(start: Start) -> anyhow::Result<()> {
    let event_loop = EventLoopBuilder::<Wake>::with_user_event().build();

    let icon = Icon::from_rgba(WINDOW_RGBA.to_vec(), WINDOW_ICON_SIZE, WINDOW_ICON_SIZE).ok();
    let window = WindowBuilder::new()
        .with_title("WhatsForge Setup")
        .with_inner_size(LogicalSize::new(WIDTH, 420.0))
        .with_resizable(false)
        .with_maximizable(false)
        .with_decorations(false)
        .with_window_icon(icon)
        .with_visible(false)
        .build(&event_loop)?;

    win::round_corners(window_handle(&window));

    let proxy = event_loop.create_proxy();
    let ipc_proxy = proxy.clone();
    let _ = std::fs::create_dir_all(paths::webview_dir());
    let mut context = wry::WebContext::new(Some(paths::webview_dir()));
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_html(INDEX)
        .with_background_color((247, 247, 245, 255))
        .with_ipc_handler(move |request| {
            let body = request.body();
            let Ok(message) = serde_json::from_str::<Value>(body) else {
                log::warn("ui", "ignored a malformed message from the page");
                return;
            };
            let action = message
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let value = message.get("value").cloned().unwrap_or(Value::Null);
            let _ = ipc_proxy.send_event(Wake::Action(action, value));
        })
        .build(&window)?;

    let mut app = App::new(&start);
    // The page reports the height it needs; until it has, the window stays
    // hidden so nobody watches it resize itself into shape. If the page never
    // reports — a broken WebView2 — the deadline shows it anyway.
    let mut height = 0.0f64;
    let give_up = std::time::Instant::now() + std::time::Duration::from_millis(1500);

    event_loop.run(move |event, _, control_flow| {
        *control_flow = if height > 0.0 {
            ControlFlow::Wait
        } else {
            ControlFlow::WaitUntil(give_up)
        };

        let push = |app: &App| {
            let model = app.model().to_string();
            if let Err(err) = webview.evaluate_script(&format!("window.wfRender({model})")) {
                log::warn("ui", format!("could not update the window: {err}"));
            }
        };

        match event {
            Event::NewEvents(tao::event::StartCause::ResumeTimeReached { .. }) => {
                if height == 0.0 {
                    log::warn("ui", "the page never reported its size — showing the window anyway");
                    height = 420.0;
                    centre(&window);
                    window.set_visible(true);
                }
            }
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                if let Some(cleanup) = app.pending_cleanup.take() {
                    install::schedule_deferred_cleanup(cleanup);
                }
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(Wake::Action(action, value)) => {
                match action.as_str() {
                    "height" => {
                        let wanted = value.as_f64().unwrap_or_default().clamp(280.0, 760.0);
                        if (wanted - height).abs() < 1.0 {
                            return;
                        }
                        let first = height == 0.0;
                        // Grow from the middle: a window that only extends
                        // downwards reads as drifting off centre.
                        let shift = ((wanted - height) * window.scale_factor() / 2.0) as i32;
                        let before = window.outer_position().ok();
                        height = wanted;
                        window.set_inner_size(LogicalSize::new(WIDTH, wanted));
                        if first {
                            centre(&window);
                            window.set_visible(true);
                        } else if let Some(at) = before {
                            window.set_outer_position(tao::dpi::PhysicalPosition::new(
                                at.x,
                                at.y - shift,
                            ));
                        }
                    }
                    "ready" => {
                        let _ = webview.evaluate_script(&format!("window.wfLogo('{LOGO}')"));
                        push(&app);
                    }
                    "close" => {
                        if let Some(cleanup) = app.pending_cleanup.take() {
                            install::schedule_deferred_cleanup(cleanup);
                        }
                        *control_flow = ControlFlow::Exit;
                    }
                    "drag" => {
                        let _ = window.drag_window();
                    }
                    "autostart" => {
                        app.autostart = value.as_bool().unwrap_or(true);
                        if !app.autostart {
                            app.managed_startup = false;
                        }
                        // Once installed the checkbox is a live setting, not a plan.
                        if let Some(dir) = &app.installed {
                            app.error = None;
                            let outcome = if !app.autostart {
                                startup::set_managed_startup(dir, false)
                                    .and_then(|()| install::set_autostart(dir, false))
                            } else {
                                install::set_autostart_with_boot(dir, true, app.managed_startup)
                            };
                            if let Err(err) = outcome {
                                log::warn("ui", format!("could not change the startup entry: {err:#}"));
                                app.autostart = install::autostart_enabled();
                                app.managed_startup = startup::managed_startup_enabled();
                                app.error = Some("Windows could not save the WhatsForge sign-in setting.".into());
                            }
                            push(&app);
                        } else {
                            push(&app);
                        }
                    }
                    "managed-startup" => {
                        app.managed_startup = value.as_bool().unwrap_or(false);
                        if app.managed_startup {
                            app.autostart = true;
                        }
                        if let Some(dir) = &app.installed {
                            app.error = None;
                            if let Err(err) = startup::set_managed_startup(dir, app.managed_startup) {
                                log::warn("ui", format!("could not change managed WhatsApp startup: {err:#}"));
                                app.managed_startup = startup::managed_startup_enabled();
                                app.autostart = install::autostart_enabled();
                                app.error = Some("Windows could not save the managed WhatsApp startup setting.".into());
                            }
                        }
                        push(&app);
                    }
                    "startup-settings" => {
                        app.error = win::shell_open("ms-settings:startupapps").err().map(|err| {
                            log::warn("ui", format!("could not open Windows startup settings: {err:#}"));
                            "Open Windows Settings → Apps → Startup to manage WhatsApp.".into()
                        });
                        push(&app);
                    }
                    "change-folder" => {
                        // Not opened here: a modal dialog inside the IPC callback
                        // can wedge WebView2. One hop through the event loop.
                        let _ = proxy.send_event(Wake::PickFolder);
                    }
                    "install" | "repair" => {
                        app.refresh();
                        app.error = None;
                        app.retry = "install";
                        app.page = Page::Work;
                        app.steps = INSTALL_STEPS
                            .iter()
                            .map(|(id, name)| Step { id, name, mark: "pending", detail: String::new() })
                            .collect();
                        push(&app);
                        spawn_install(proxy.clone(), app.dir.clone(), app.autostart, app.managed_startup);
                    }
                    "uninstall" => {
                        app.page = Page::Remove;
                        push(&app);
                    }
                    "back" => {
                        app.refresh();
                        app.error = None;
                        app.page = if app.installed.is_some() { Page::Installed } else { Page::Ready };
                        push(&app);
                    }
                    "confirm-remove" => {
                        app.error = None;
                        app.retry = "confirm-remove";
                        app.page = Page::Work;
                        app.steps = REMOVE_STEPS
                            .iter()
                            .map(|(id, name)| Step { id, name, mark: "pending", detail: String::new() })
                            .collect();
                        push(&app);
                        spawn_remove(proxy.clone(), app.dir.clone());
                    }
                    "restart" => {
                        app.steps = vec![Step {
                            id: "restart",
                            name: "Restarting WhatsApp",
                            mark: "busy",
                            detail: String::new(),
                        }];
                        app.retry = "install";
                        app.page = Page::Work;
                        push(&app);
                        let proxy = proxy.clone();
                        std::thread::spawn(move || {
                            let outcome = whatsapp::restart().map_err(|e| format!("{e:#}"));
                            let _ = proxy.send_event(Wake::Restarted(outcome));
                        });
                    }
                    "skip-restart" => {
                        app.refresh();
                        app.done_title = "WhatsForge is installed".into();
                        app.done_lede = "It appears the next time you start WhatsApp.".into();
                        app.show_hint = true;
                        app.page = Page::Done;
                        push(&app);
                    }
                    "launch" => {
                        if let Err(err) = whatsapp::launch() {
                            log::warn("ui", format!("could not start WhatsApp: {err:#}"));
                        }
                    }
                    // The manage page drives WhatsApp in place: no page change, no
                    // going and finding the app in the tray.
                    "wa-start" | "wa-quit" | "wa-restart" => {
                        // `action` is what the outer match is borrowing, so the
                        // thread gets a 'static tag rather than the String.
                        let what = match action.as_str() {
                            "wa-start" => "starting",
                            "wa-quit" => "closing",
                            _ => "restarting",
                        };
                        app.wa_busy = Some(what);
                        push(&app);
                        let proxy = proxy.clone();
                        std::thread::spawn(move || {
                            let outcome = match what {
                                "starting" => whatsapp::start(),
                                "closing" => whatsapp::stop(),
                                _ => whatsapp::restart(),
                            };
                            let _ = proxy
                                .send_event(Wake::WaDone(outcome.map_err(|e| format!("{e:#}"))));
                        });
                    }
                    "open-log" => {
                        let _ = win::shell_open(&paths::log_path().display().to_string());
                    }
                    other => log::warn("ui", format!("unknown action from the page: {other}")),
                }
            }
            Event::UserEvent(Wake::PickFolder) => {
                let picked = win::pick_folder(
                    window_handle(&window),
                    "Where should WhatsForge go?",
                    &app.dir,
                );
                if let Some(dir) = picked {
                    app.dir = normalize_picked_dir(dir);
                    push(&app);
                }
            }
            Event::UserEvent(Wake::Step(id, mark, detail)) => {
                if let Some(step) = app.steps.iter_mut().find(|s| s.id == id) {
                    step.mark = mark;
                    step.detail = detail;
                }
                push(&app);
            }
            Event::UserEvent(Wake::Failed(message)) => {
                for step in app.steps.iter_mut().filter(|s| s.mark == "busy") {
                    step.mark = "bad";
                }
                app.error = Some(message);
                push(&app);
            }
            Event::UserEvent(Wake::Installed { restart }) => {
                app.refresh();
                match restart {
                    Restart::Needed => app.page = Page::Restart,
                    Restart::Closed => {
                        app.done_title = "WhatsForge is installed".into();
                        app.done_lede = "Open WhatsApp when you are ready.".into();
                        app.page = Page::Done;
                    }
                    Restart::NotNeeded => {
                        app.done_title = "WhatsForge is ready".into();
                        app.done_lede = "WhatsApp is reloading itself now.".into();
                        app.page = Page::Done;
                    }
                }
                push(&app);
            }
            Event::UserEvent(Wake::Restarted(outcome)) => {
                app.refresh();
                match outcome {
                    Ok(()) => {
                        app.done_title = "WhatsForge is ready".into();
                        app.done_lede = "WhatsApp is back up with plugins enabled.".into();
                        app.page = Page::Done;
                    }
                    Err(message) => {
                        app.page = Page::Work;
                        for step in app.steps.iter_mut().filter(|s| s.mark == "busy") {
                            step.mark = "bad";
                        }
                        app.error = Some(format!(
                            "{message}. WhatsForge is installed either way — closing WhatsApp \
                             yourself and opening it again finishes the job."
                        ));
                    }
                }
                push(&app);
            }
            Event::UserEvent(Wake::WaDone(outcome)) => {
                app.wa_busy = None;
                app.refresh();
                app.error = match outcome {
                    Ok(()) => None,
                    Err(message) => {
                        log::warn("ui", format!("whatsapp control failed: {message}"));
                        Some(message)
                    }
                };
                push(&app);
            }
            Event::UserEvent(Wake::Removed(cleanup)) => {
                app.pending_cleanup = Some(cleanup);
                app.refresh();
                app.done_title = "WhatsForge has been removed".into();
                app.done_lede = "Restart WhatsApp once to drop the last of it.".into();
                app.show_hint = false;
                app.page = Page::Done;
                push(&app);
            }
            _ => {}
        }
    })
}

/// tao gives out a raw window handle; both DWM and the folder dialog want an HWND.
fn window_handle(window: &tao::window::Window) -> windows::Win32::Foundation::HWND {
    use tao::platform::windows::WindowExtWindows;
    windows::Win32::Foundation::HWND(window.hwnd() as _)
}

/// tao has no "centre on the active monitor" builder option, and a window that
/// opens in the top-left corner looks broken.
fn centre(window: &tao::window::Window) {
    let Some(monitor) = window.current_monitor() else { return };
    let screen = monitor.size();
    let origin = monitor.position();
    let size = window.outer_size();
    window.set_outer_position(tao::dpi::PhysicalPosition::new(
        origin.x + (screen.width as i32 - size.width as i32) / 2,
        origin.y + (screen.height as i32 - size.height as i32) / 2,
    ));
}

fn spawn_install(
    proxy: EventLoopProxy<Wake>,
    dir: PathBuf,
    autostart: bool,
    manage_whatsapp_startup: bool,
) {
    std::thread::spawn(move || {
        win::com_init();
        let step = |id: &'static str, mark: &'static str, detail: &str| {
            let _ = proxy.send_event(Wake::Step(id, mark, detail.to_string()));
        };
        macro_rules! fail {
            ($id:expr, $message:expr) => {{
                step($id, "bad", "");
                let _ = proxy.send_event(Wake::Failed($message));
                return;
            }};
        }

        step("files", "busy", "");
        // A repair or an upgrade replaces the very exe a running loader is
        // executing, and leaves a loader attached with the previous core bundle.
        // Stopping it first is what makes "Repair" actually repair.
        install::stop_loader();
        if let Err(err) = install::place_files(&dir) {
            fail!("files", format!("{err:#}"));
        }
        step("files", "ok", &dir.display().to_string());

        step("hook", "busy", "");
        if policy::status() == policy::Status::Present {
            step("hook", "ok", "already allowed");
        } else {
            let exe = paths::exe_in(&dir);
            match win::run_elevated(&exe, "--apply-hook") {
                Elevation::Done => step("hook", "ok", "granted"),
                Elevation::Cancelled => {
                    if paths::installed_dir().as_deref() == Some(dir.as_path()) && paths::exe_in(&dir).is_file() {
                        let _ = install::start_loader(&dir);
                    }
                    fail!(
                        "hook",
                        "Windows did not allow the change. WhatsForge needs your permission once so \
                         WhatsApp will accept plugins — nothing else uses it."
                            .to_string()
                    );
                }
                Elevation::Failed(why) => {
                    if paths::installed_dir().as_deref() == Some(dir.as_path()) && paths::exe_in(&dir).is_file() {
                        let _ = install::start_loader(&dir);
                    }
                    fail!("hook", why);
                }
            }
        }

        step("startup", "busy", "");
        let options = Options {
            dir: dir.clone(),
            autostart,
            manage_whatsapp_startup,
            shortcut: true,
        };
        if let Err(err) = install::finish(&options) {
            fail!("startup", format!("{err:#}"));
        }
        step(
            "startup",
            "ok",
            if manage_whatsapp_startup {
                "manages WhatsApp"
            } else if autostart {
                "on"
            } else {
                "off"
            },
        );

        step("start", "busy", "");
        match install::start_loader(&dir) {
            Ok(()) => step("start", "ok", "running in the tray"),
            Err(err) => fail!("start", format!("{err:#}")),
        }

        let wa = whatsapp::state();
        let restart = match (wa.running, wa.debug_ready) {
            (false, _) => Restart::Closed,
            (true, false) => Restart::Needed,
            (true, true) => Restart::NotNeeded,
        };
        let _ = proxy.send_event(Wake::Installed { restart });
    });
}

fn spawn_remove(proxy: EventLoopProxy<Wake>, dir: PathBuf) {
    std::thread::spawn(move || {
        win::com_init();
        let step = |id: &'static str, mark: &'static str, detail: &str| {
            let _ = proxy.send_event(Wake::Step(id, mark, detail.to_string()));
        };

        step("stop", "busy", "");
        install::stop_loader();
        step("stop", "ok", "");

        step("hook", "busy", "");
        let exe = std::env::current_exe().unwrap_or_else(|_| paths::exe_in(&dir));
        match win::run_elevated(&exe, "--remove-hook") {
            Elevation::Done => step("hook", "ok", ""),
            Elevation::Cancelled => {
                // Refusing here is reasonable: the switch is harmless on its own.
                step("hook", "pending", "left in place");
            }
            Elevation::Failed(why) => {
                step("hook", "bad", "");
                if paths::exe_in(&dir).is_file() {
                    let _ = install::start_loader(&dir);
                }
                let _ = proxy.send_event(Wake::Failed(why));
                return;
            }
        }

        step("files", "busy", "");
        match install::uninstall_deferred(&dir, false) {
            Ok(deferred) => {
                step("files", "ok", "");
                let _ = proxy.send_event(Wake::Removed(deferred));
            }
            Err(err) => {
                step("files", "bad", "");
                if paths::exe_in(&dir).is_file() {
                    let _ = install::start_loader(&dir);
                }
                let _ = proxy.send_event(Wake::Failed(format!("{err:#}")));
            }
        }
    });
}

fn normalize_picked_dir(mut dir: std::path::PathBuf) -> std::path::PathBuf {
    if dir.file_name() != Some(std::ffi::OsStr::new("WhatsForge")) {
        dir = dir.join("WhatsForge");
    }
    dir
}

#[cfg(test)]
mod tests {
    use super::normalize_picked_dir;
    use std::path::PathBuf;

    #[test]
    fn normalize_picked_dir_handles_drive_roots_and_named_dirs() {
        assert_eq!(
            normalize_picked_dir(PathBuf::from(r"D:\")),
            PathBuf::from(r"D:\WhatsForge")
        );
        assert_eq!(
            normalize_picked_dir(PathBuf::from(r"D:\Programs")),
            PathBuf::from(r"D:\Programs\WhatsForge")
        );
        assert_eq!(
            normalize_picked_dir(PathBuf::from(r"D:\Programs\WhatsForge")),
            PathBuf::from(r"D:\Programs\WhatsForge")
        );
    }
}
