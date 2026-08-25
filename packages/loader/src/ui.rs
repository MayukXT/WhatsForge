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
use crate::{log, paths, policy, whatsapp, win};

const INDEX: &str = include_str!("ui/index.html");
const LOGO: &str = include_str!(concat!(env!("OUT_DIR"), "/logo.b64"));
const WINDOW_RGBA: &[u8] = include_bytes!(env!("WF_WINDOW_RGBA"));
const WINDOW_ICON_SIZE: u32 = 64;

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
    Removed,
    Restarted(Result<(), String>),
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
}

impl App {
    fn new(start: &Start) -> App {
        let wa = whatsapp::state();
        let installed = paths::installed_dir();
        let page = if !wa.installed {
            Page::Blocked
        } else if installed.is_some() {
            match start {
                Start::Uninstall => Page::Remove,
                Start::Auto => Page::Installed,
            }
        } else {
            Page::Ready
        };

        App {
            dir: installed.clone().unwrap_or_else(paths::default_install_dir),
            autostart: installed.is_none() || install::autostart_enabled(),
            page,
            steps: Vec::new(),
            error: None,
            retry: "install",
            done_title: String::new(),
            done_lede: String::new(),
            show_hint: true,
            installed,
            wa,
        }
    }

    fn refresh(&mut self) {
        self.wa = whatsapp::state();
        self.installed = paths::installed_dir();
    }

    fn facts(&self) -> Vec<Value> {
        let mut facts = vec![json!({
            "mark": if self.wa.installed { "ok" } else { "bad" },
            "name": "WhatsApp Desktop",
            "value": self.wa.version.clone().unwrap_or_else(|| {
                if self.wa.installed { "installed".into() } else { "not found".into() }
            })
        })];

        facts.push(match policy::status() {
            policy::Status::Present => json!({
                "mark": "ok", "name": "Permission to load plugins", "value": "already granted"
            }),
            policy::Status::Partial => json!({
                "mark": "pending", "name": "Permission to load plugins", "value": "needs repairing"
            }),
            policy::Status::Missing => json!({
                "mark": "pending", "name": "Permission to load plugins", "value": "Windows will ask"
            }),
        });

        facts.push(json!({
            "mark": if self.installed.is_some() { "ok" } else { "pending" },
            "name": "WhatsForge",
            "value": match &self.installed {
                Some(_) => format!("version {}", env!("CARGO_PKG_VERSION")),
                None => "not installed yet".to_string(),
            }
        }));
        facts
    }

    fn installed_facts(&self) -> Vec<Value> {
        let record = self.installed.as_deref().and_then(paths::read_record);
        let running = win::is_claimed(paths::LOADER_MUTEX);

        vec![
            json!({
                "mark": "ok",
                "name": "Version",
                "value": record.as_ref().map(|r| r.version.clone())
                    .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string())
            }),
            json!({
                "mark": if running { "ok" } else { "pending" },
                "name": "Running",
                "value": if running { "yes, in the tray" } else { "no" }
            }),
            json!({
                "mark": if self.wa.debug_ready { "ok" } else { "pending" },
                "name": "WhatsApp",
                "value": if !self.wa.running {
                    "closed"
                } else if self.wa.debug_ready {
                    "accepting plugins"
                } else {
                    "restart needed"
                }
            }),
            json!({
                "mark": "ok",
                "name": "Plugin runtime",
                "value": record.as_ref().map(|r| r.core_build_id.clone())
                    .unwrap_or_else(|| install::core_build_id().to_string())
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
                    "note": match policy::status() {
                        policy::Status::Present =>
                            "WhatsApp is already set up to accept plugins, so Windows will not ask this time.",
                        _ => "Windows asks for permission once, to let WhatsForge connect to WhatsApp.",
                    },
                    "go": button("Install", "install")
                }),
            ),
            Page::Installed => (
                "installed",
                json!({
                    "lede": self.dir.display().to_string(),
                    "facts": self.installed_facts(),
                    "autostart": install::autostart_enabled(),
                    "left": danger("Uninstall", "uninstall"),
                    "alt": button("Repair", "repair"),
                    "go": button("Close", "close")
                }),
            ),
            Page::Remove => (
                "remove",
                json!({
                    "alt": button("Keep it", "back"),
                    "go": button("Remove WhatsForge", "confirm-remove")
                }),
            ),
            Page::Work => {
                let mut model = json!({
                    "title": if self.retry == "install" { "Installing" } else { "Removing" },
                    "lede": if self.error.is_some() {
                        "Nothing was left half-done — you can try again."
                    } else {
                        "This takes a few seconds."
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
                    "alt": button("I'll do it myself", "skip-restart"),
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
        .with_inner_size(LogicalSize::new(560.0, 648.0))
        .with_resizable(false)
        .with_maximizable(false)
        .with_decorations(false)
        .with_window_icon(icon)
        .with_visible(false)
        .build(&event_loop)?;

    // Centre by hand: tao has no "centre on the active monitor" builder option,
    // and a window that opens in the top-left corner looks broken.
    if let Some(monitor) = window.current_monitor() {
        let screen = monitor.size();
        let origin = monitor.position();
        let size = window.outer_size();
        window.set_outer_position(tao::dpi::PhysicalPosition::new(
            origin.x + (screen.width as i32 - size.width as i32) / 2,
            origin.y + (screen.height as i32 - size.height as i32) / 2,
        ));
    }
    win::round_corners(window_handle(&window));
    window.set_visible(true);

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

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;

        let push = |app: &App| {
            let model = app.model().to_string();
            if let Err(err) = webview.evaluate_script(&format!("window.wfRender({model})")) {
                log::warn("ui", format!("could not update the window: {err}"));
            }
        };

        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(Wake::Action(action, value)) => {
                match action.as_str() {
                    "ready" => {
                        let _ = webview.evaluate_script(&format!("window.wfLogo('{LOGO}')"));
                        push(&app);
                    }
                    "close" => *control_flow = ControlFlow::Exit,
                    "drag" => {
                        let _ = window.drag_window();
                    }
                    "autostart" => {
                        app.autostart = value.as_bool().unwrap_or(true);
                        // Once installed the checkbox is a live setting, not a plan.
                        if let Some(dir) = app.installed.clone() {
                            if let Err(err) = install::set_autostart(&dir, app.autostart) {
                                log::warn("ui", format!("could not change the startup entry: {err:#}"));
                            }
                        }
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
                        spawn_install(proxy.clone(), app.dir.clone(), app.autostart);
                    }
                    "uninstall" => {
                        app.page = Page::Remove;
                        push(&app);
                    }
                    "back" => {
                        app.refresh();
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
                        app.done_lede =
                            "It appears the next time you start WhatsApp. Nothing else to do.".into();
                        app.show_hint = true;
                        app.page = Page::Done;
                        push(&app);
                    }
                    "launch" => {
                        if let Err(err) = whatsapp::launch() {
                            log::warn("ui", format!("could not start WhatsApp: {err:#}"));
                        }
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
                if let Some(mut dir) = picked {
                    // Picking "Programs" should not scatter our files across it.
                    if dir.file_name().is_some_and(|n| n != "WhatsForge") {
                        dir = dir.join("WhatsForge");
                    }
                    app.dir = dir;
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
                        app.done_lede =
                            "Open WhatsApp when you are ready — WhatsForge attaches on its own.".into();
                        app.page = Page::Done;
                    }
                    Restart::NotNeeded => {
                        app.done_title = "WhatsForge is ready".into();
                        app.done_lede =
                            "WhatsApp is reloading itself now. It runs in the tray and starts with Windows."
                                .into();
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
                            "{message}. WhatsForge is installed either way — closing WhatsApp yourself and \
                             opening it again finishes the job."
                        ));
                    }
                }
                push(&app);
            }
            Event::UserEvent(Wake::Removed) => {
                app.refresh();
                app.done_title = "WhatsForge has been removed".into();
                app.done_lede =
                    "WhatsApp is back to how it was. Restart it once to drop the last of it.".into();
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

fn spawn_install(proxy: EventLoopProxy<Wake>, dir: PathBuf, autostart: bool) {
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
                Elevation::Cancelled => fail!(
                    "hook",
                    "Windows did not allow the change. WhatsForge needs your permission once so \
                     WhatsApp will accept plugins — nothing else uses it."
                        .to_string()
                ),
                Elevation::Failed(why) => fail!("hook", why),
            }
        }

        step("startup", "busy", "");
        let options = Options { dir: dir.clone(), autostart, shortcut: true };
        if let Err(err) = install::finish(&options) {
            fail!("startup", format!("{err:#}"));
        }
        step("startup", "ok", if autostart { "on" } else { "off" });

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
                let _ = proxy.send_event(Wake::Failed(why));
                return;
            }
        }

        step("files", "busy", "");
        if let Err(err) = install::uninstall(&dir, false) {
            step("files", "bad", "");
            let _ = proxy.send_event(Wake::Failed(format!("{err:#}")));
            return;
        }
        step("files", "ok", "");
        let _ = proxy.send_event(Wake::Removed);
    });
}
