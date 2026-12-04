//! The resident half: keep the core installed in whatever WhatsApp window is
//! running, and get out of the way when it is not.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{mpsc::SyncSender, Arc};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde::Serialize;
use serde_json::json;

use crate::cdp::{self, Session};
use crate::{discord_rpc, log, ota, paths, plugins, rewind_vault, startup, state, whatsapp, win};

const OPEN_CONFIG_BINDING: &str = "__whatsforge_open_config";
const OPEN_THEMES_BINDING: &str = "__whatsforge_open_themes";
const REFRESH_THEMES_BINDING: &str = "__whatsforge_refresh_themes";
const OPEN_PLUGINS_BINDING: &str = "__whatsforge_open_plugins";
const REFRESH_PLUGINS_BINDING: &str = "__whatsforge_refresh_plugins";
const SET_MANAGED_STARTUP_BINDING: &str = "__whatsforge_set_managed_startup";
const SAVE_STATE_BINDING: &str = "__whatsforge_save_state";
const SAVE_SOUND_BINDING: &str = "__whatsforge_save_sound";
const DELETE_SOUND_BINDING: &str = "__whatsforge_delete_sound";
const REQUEST_SOUNDS_BINDING: &str = "__whatsforge_request_sounds";
const REWIND_RPC_BINDING: &str = "__whatsforge_rewind_rpc";
const CHECK_UPDATE_BINDING: &str = "__whatsforge_check_update";
const APPLY_UPDATE_BINDING: &str = "__whatsforge_apply_update";
const DISCORD_PRESENCE_BINDING: &str = "__whatsforge_discord_presence";

#[derive(Debug, Default)]
struct RegisteredScripts {
    state_id: Option<String>,
    plugin_script_ids: Vec<String>,
    core_id: Option<String>,
    core_source: String,
}

const MAX_THEME_BYTES: u64 = 300_000;
const MAX_THEME_FILES: usize = 32;
const MAX_THEME_TOTAL_BYTES: u64 = 2_000_000;

#[derive(Debug, Clone, Serialize)]
struct ThemeFile {
    id: String,
    name: String,
    css: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Status {
    /// WhatsApp is not running. Nothing to do, and nothing wrong.
    Waiting,
    /// WhatsApp is running but was started before the hook existed, so it has no
    /// debugging port. Only a restart fixes this.
    NeedsRestart,
    Attaching,
    Attached {
        build: String,
    },
    Problem {
        message: String,
    },
}

impl Status {
    pub fn summary(&self) -> String {
        match self {
            Status::Waiting => "waiting for WhatsApp".into(),
            Status::NeedsRestart => "restart WhatsApp to finish".into(),
            Status::Attaching => "attaching".into(),
            Status::Attached { build } => format!("attached ({build})"),
            Status::Problem { message } => message.clone(),
        }
    }
}

pub type Report = Arc<dyn Fn(Status) + Send + Sync>;

#[derive(Default)]
struct ReloadBudget {
    attempted: HashSet<(String, String)>,
}

impl ReloadBudget {
    fn claim(&mut self, target: &str, build: &str) -> bool {
        self.attempted.len() < 64 && self.attempted.insert((target.into(), build.into()))
    }
}

/// Runs until the process exits. Every failure path is a retry, because the
/// interesting states — WhatsApp closed, WhatsApp updating, user signing in —
/// all look like connection failures and none of them deserve an error dialog.
pub async fn run(
    install_dir: PathBuf,
    report: Report,
    ready: Option<SyncSender<()>>,
    boot_burst: bool,
) {
    let mut last: Option<Status> = None;
    let mut reloads = ReloadBudget::default();
    let announce = |status: Status, last: &mut Option<Status>| {
        if last.as_ref() != Some(&status) {
            log::info("attach", status.summary());
            report(status.clone());
            *last = Some(status);
        }
    };
    // For the retry path, where the full error chain is logged separately and the
    // status line would only repeat it.
    let quietly = |status: Status, last: &mut Option<Status>| {
        if last.as_ref() != Some(&status) {
            report(status.clone());
            *last = Some(status);
        }
    };

    if let Some(tx) = ready {
        let _ = tx.send(());
    }

    let mut fast_until = boot_burst.then(|| tokio::time::Instant::now() + Duration::from_secs(30));
    let mut was_running = false;
    let mut running_since: Option<tokio::time::Instant> = None;
    let rewind = Arc::new(rewind_vault::RewindVault::new(paths::rewind_dir()));
    let discord = Arc::new(discord_rpc::DiscordPresenceClient::new());

    loop {
        if !whatsapp::running() {
            was_running = false;
            running_since = None;
            reloads.attempted.clear();
            announce(Status::Waiting, &mut last);
            let delay = if fast_until.is_some_and(|d| tokio::time::Instant::now() < d) {
                Duration::from_millis(150)
            } else {
                Duration::from_millis(1500)
            };
            tokio::time::sleep(delay).await;
            continue;
        }

        if !was_running {
            was_running = true;
            let now = tokio::time::Instant::now();
            running_since = Some(now);
            fast_until = Some(now + Duration::from_secs(30));
        }

        let Some(port) = whatsapp::debug_port() else {
            let starting_up = running_since.is_some_and(|t| t.elapsed() < Duration::from_secs(8));
            if starting_up {
                announce(Status::Attaching, &mut last);
                tokio::time::sleep(Duration::from_millis(150)).await;
            } else {
                announce(Status::NeedsRestart, &mut last);
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
            continue;
        };

        announce(Status::Attaching, &mut last);
        match attach(port, &install_dir, &mut reloads, rewind.clone(), discord.clone()).await {
            Ok((build, session, closed, ota_handle)) => {
                announce(Status::Attached { build }, &mut last);
                // Held open until WhatsApp goes away or reloads out from under us.
                let _ = closed.await;
                ota_handle.abort();
                discord.clear();
                drop(session);
                log::info("attach", "debugger session ended");
                last = None;
                was_running = false;
                running_since = None;
            }
            Err(err) => {
                // Expected while WhatsApp is still bringing its page up.
                log::warn("attach", format!("{err:#}"));
                quietly(
                    Status::Problem {
                        message: format!("{err}"),
                    },
                    &mut last,
                );
                let delay = if fast_until.is_some_and(|d| tokio::time::Instant::now() < d) {
                    Duration::from_millis(150)
                } else {
                    Duration::from_secs(2)
                };
                tokio::time::sleep(delay).await;
            }
        }
    }
}

async fn attach(
    port: u16,
    install_dir: &Path,
    reloads: &mut ReloadBudget,
    rewind: Arc<rewind_vault::RewindVault>,
    discord: Arc<discord_rpc::DiscordPresenceClient>,
) -> Result<(
    String,
    Arc<Session>,
    tokio::task::JoinHandle<()>,
    tokio::task::JoinHandle<()>,
)> {
    let targets = cdp::targets(port).await?;
    let (page, pre_navigation) = if let Some(page) = targets
        .iter()
        .find(|t| t.kind == "page" && t.url.starts_with("https://web.whatsapp.com/") && !t.ws_url.is_empty())
    {
        (page, false)
    } else if let Some(page) = targets
        .iter()
        .find(|t| t.kind == "page" && (t.url == "about:blank" || t.url.is_empty()) && !t.ws_url.is_empty())
    {
        (page, true)
    } else {
        bail!("WhatsApp's page is not ready yet");
    };

    let (source, build) = read_core(install_dir)?;
    let scripts = Arc::new(tokio::sync::Mutex::new(RegisteredScripts {
        state_id: None,
        plugin_script_ids: Vec::new(),
        core_id: None,
        core_source: source,
    }));
    let latest_release: Arc<tokio::sync::Mutex<Option<ota::ReleaseManifest>>> =
        Arc::new(tokio::sync::Mutex::new(None));
    let state_io = Arc::new(tokio::sync::Mutex::new(()));
    let ota_in_flight = Arc::new(tokio::sync::Mutex::new(()));

    let (session, closed) = Session::open(&page.ws_url).await?;
    session.call("Page.enable", json!({})).await?;
    session.call("Runtime.enable", json!({})).await?;
    install_native_bridge(
        &session,
        install_dir,
        scripts.clone(),
        rewind.clone(),
        discord.clone(),
        latest_release.clone(),
        state_io.clone(),
        ota_in_flight.clone(),
    )
    .await;

    if pre_navigation {
        {
            let _io = state_io.lock().await;
            register_document_scripts(&session, &scripts, true).await?;
        }
        wait_for_navigation(&session, port, &page.ws_url).await?;
        let marker_expr = "String(window[Symbol.for('whatsforge.core')] ?? '')";
        let settled = wait_for_page_for(
            &session,
            marker_expr,
            &build,
            Duration::from_secs(3),
        )
        .await;
        if settled {
            log::info(
                "attach",
                format!("core {build} started on first WhatsApp navigation"),
            );
        } else {
            install_core(&session, &scripts, &build, &page.ws_url, reloads).await?;
        }
    } else {
        install_core(&session, &scripts, &build, &page.ws_url, reloads).await?;
    }

    let weak_bridge = Arc::downgrade(&session);
    let bg_release = latest_release.clone();
    let startup_io = state_io.clone();
    let ota_handle = tokio::spawn(async move {
        // A reload leaves the old execution context around briefly. Publishing
        // after the new document starts avoids racing that transition.
        tokio::time::sleep(Duration::from_millis(250)).await;
        if let Some(bridge_session) = weak_bridge.upgrade() {
            publish_host_state(&bridge_session, &paths::state_dir()).await;
            publish_themes(&bridge_session, &paths::themes_dir()).await;
            {
                let _io = startup_io.lock().await;
                publish_plugins(&bridge_session, &paths::plugins_dir(), &paths::state_dir()).await;
            }
            publish_startup(&bridge_session, None).await;
            if let Some(ota_err) = ota::take_pending_error() {
                push_page_alert(
                    &bridge_session,
                    "ota-rollback",
                    "Update could not be installed",
                    &ota_err,
                )
                .await;
            }
        } else {
            return;
        }

        // Background OTA update check (15s after connect, then every 4 hours).
        tokio::time::sleep(Duration::from_secs(15)).await;
        loop {
            let Some(bridge_session) = weak_bridge.upgrade() else {
                break;
            };
            run_ota_check(&bridge_session, &bg_release).await;
            drop(bridge_session);
            tokio::time::sleep(Duration::from_secs(4 * 3600)).await;
        }
    });
    Ok((build, session, closed, ota_handle))
}

/// Lets the injected panel ask the resident loader to hand a JSON snapshot to
/// Windows' default editor. The browser never receives a filesystem path and
/// the loader always writes to its own fixed, per-user data location.
async fn install_native_bridge(
    session: &std::sync::Arc<Session>,
    install_dir: &Path,
    scripts: Arc<tokio::sync::Mutex<RegisteredScripts>>,
    rewind: Arc<rewind_vault::RewindVault>,
    discord: Arc<discord_rpc::DiscordPresenceClient>,
    latest_release: Arc<tokio::sync::Mutex<Option<ota::ReleaseManifest>>>,
    state_io: Arc<tokio::sync::Mutex<()>>,
    ota_in_flight: Arc<tokio::sync::Mutex<()>>,
) {
    let path = paths::config_preview_path();
    let bridge_dir = install_dir.to_path_buf();
    let theme_session = Arc::downgrade(session);
    session.on_event(move |method, event| {
        if method == "Page.loadEventFired" {
            if let Some(session) = theme_session.upgrade() {
                tokio::spawn(async move {
                    let is_whatsapp = session
                        .evaluate("String(location.hostname ?? '')")
                        .await
                        .ok()
                        .and_then(|v| v.as_str().map(|s| s == "web.whatsapp.com"))
                        .unwrap_or(false);
                    if !is_whatsapp {
                        return;
                    }
                    publish_host_state(&session, &paths::state_dir()).await;
                    publish_themes(&session, &paths::themes_dir()).await;
                    publish_plugins(&session, &paths::plugins_dir(), &paths::state_dir()).await;
                    publish_startup(&session, None).await;
                });
            }
            return;
        }
        if method != "Runtime.bindingCalled" {
            return;
        }

        let Some(params) = event.get("params") else {
            return;
        };
        let Some(name) = params.get("name").and_then(serde_json::Value::as_str) else {
            return;
        };

        if name == SAVE_STATE_BINDING {
            let Some(payload) = params
                .get("payload")
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
            else {
                log::warn("bridge", "save-state binding received no payload");
                return;
            };
            let Some(session) = theme_session.upgrade() else { return };
            let scripts = scripts.clone();
            let state_io = state_io.clone();
            tokio::spawn(async move {
                let _io = state_io.lock().await;
                match state::save_profile(&paths::state_dir(), &payload) {
                    Ok(_) => {
                        if let Err(err) = register_document_scripts(&session, &scripts, true).await {
                            log::warn(
                                "bridge",
                                format!("could not refresh document scripts after state save: {err:#}"),
                            );
                        }
                    }
                    Err(err) => {
                        log::warn("bridge", format!("could not save host state: {err:#}"));
                        push_page_alert(
                            &session,
                            "host-save-error",
                            "Couldn't save your settings backup",
                            "Your changes are active now, but the backup file couldn't be updated.",
                        )
                        .await;
                    }
                }
            });
            return;
        }

        if name == SAVE_SOUND_BINDING {
            let Some(payload) = params
                .get("payload")
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
            else {
                log::warn("bridge", "save-sound binding received no payload");
                return;
            };
            let Some(session) = theme_session.upgrade() else { return };
            let scripts = scripts.clone();
            let state_io = state_io.clone();
            tokio::spawn(async move {
                let _io = state_io.lock().await;
                match state::save_sound(&paths::sounds_state_dir(), &payload) {
                    Ok(()) => {
                        if let Err(err) = register_document_scripts(&session, &scripts, true).await {
                            log::warn(
                                "bridge",
                                format!("could not refresh document scripts after sound save: {err:#}"),
                            );
                        }
                    }
                    Err(err) => {
                        log::warn("bridge", format!("could not save host sound: {err:#}"));
                        push_page_alert(
                            &session,
                            "sound-save-error",
                            "Couldn't save custom sound",
                            &format!("{err}"),
                        )
                        .await;
                    }
                }
            });
            return;
        }

        if name == DELETE_SOUND_BINDING {
            let Some(id) = params
                .get("payload")
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
            else {
                log::warn("bridge", "delete-sound binding received no payload");
                return;
            };
            let Some(session) = theme_session.upgrade() else { return };
            let scripts = scripts.clone();
            let state_io = state_io.clone();
            tokio::spawn(async move {
                let _io = state_io.lock().await;
                match state::delete_sound(&paths::sounds_state_dir(), &id) {
                    Ok(()) => {
                        if let Err(err) = register_document_scripts(&session, &scripts, true).await {
                            log::warn(
                                "bridge",
                                format!("could not refresh document scripts after sound delete: {err:#}"),
                            );
                        }
                    }
                    Err(err) => {
                        log::warn("bridge", format!("could not delete host sound: {err:#}"));
                    }
                }
            });
            return;
        }

        if name == SET_MANAGED_STARTUP_BINDING {
            let enabled = params
                .get("payload")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|raw| matches!(raw.trim(), "true" | "1"));
            let dir = bridge_dir.clone();
            let Some(session) = theme_session.upgrade() else { return };
            tokio::spawn(async move {
                let err_msg = match startup::set_managed_startup(&dir, enabled) {
                    Ok(()) => None,
                    Err(err) => {
                        log::warn(
                            "bridge",
                            format!("could not update managed startup: {err:#}"),
                        );
                        Some(format!("{err}"))
                    }
                };
                publish_startup(&session, err_msg).await;
            });
            return;
        }

        if name == OPEN_THEMES_BINDING || name == REFRESH_THEMES_BINDING {
            let open_themes = name == OPEN_THEMES_BINDING;
            let Some(session) = theme_session.upgrade() else { return };
            tokio::spawn(async move {
                if open_themes {
                    let dir = paths::themes_dir();
                    if let Err(err) = std::fs::create_dir_all(&dir) {
                        log::error(
                            "bridge",
                            format!("could not create themes directory: {err}"),
                        );
                        return;
                    }
                    if let Err(err) = win::shell_open(&dir.display().to_string()) {
                        log::error(
                            "bridge",
                            format!("could not open themes directory: {err:#}"),
                        );
                        return;
                    }
                    log::info("bridge", "opened the WhatsForge themes directory");
                }
                publish_themes(&session, &paths::themes_dir()).await;
            });
            return;
        }

        if name == OPEN_PLUGINS_BINDING || name == REFRESH_PLUGINS_BINDING {
            let open_plugins = name == OPEN_PLUGINS_BINDING;
            // Older panels send an empty string and still receive the catalogue update.
            let req_id = params.get("payload").and_then(|p| p.as_str())
                .and_then(|p| serde_json::from_str::<serde_json::Value>(p).ok())
                .and_then(|p| p.get("reqId")?.as_u64());
            let Some(session) = theme_session.upgrade() else { return };
            let scripts = scripts.clone();
            let state_io = state_io.clone();
            tokio::spawn(async move {
                let _io = state_io.lock().await;
                let dir = paths::plugins_dir();
                let state_dir = paths::state_dir();
                if let Err(err) = plugins::ensure_seeded(&dir, &state_dir, plugins::PRELOADED_PLUGINS) {
                    log::warn("plugins", format!("could not seed plugins directory: {err:#}"));
                }
                if open_plugins {
                    let opened = win::shell_open(&dir.display().to_string());
                    if let Some(id) = req_id {
                        resolve_rpc(&session, id, &json!({ "ok": opened.is_ok() })).await;
                    }
                    if let Err(err) = opened {
                        log::error(
                            "bridge",
                            format!("could not open plugins directory: {err:#}"),
                        );
                        return;
                    }
                    log::info("bridge", "opened the WhatsForge plugins directory");
                }
                let registered = register_document_scripts(&session, &scripts, true).await;
                let ready = registered.is_ok();
                if let Err(err) = registered {
                    log::warn(
                        "bridge",
                        format!("could not refresh document scripts after plugins change: {err:#}"),
                    );
                }
                let published = publish_plugins(&session, &dir, &state_dir).await;
                if !open_plugins {
                    if let Some(id) = req_id {
                        resolve_rpc(&session, id, &json!({ "ok": ready && published })).await;
                    }
                }
            });
            return;
        }

        if name == REQUEST_SOUNDS_BINDING {
            let Some(session) = theme_session.upgrade() else { return };
            tokio::spawn(async move {
                let script = state::build_sounds_script(&paths::state_dir());
                let _ = session.evaluate(&script).await;
            });
            return;
        }

        if name == REWIND_RPC_BINDING {
            let Some(payload) = params
                .get("payload")
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
            else {
                return;
            };
            let Some(session) = theme_session.upgrade() else { return };
            let rewind = rewind.clone();
            tokio::spawn(async move {
                let req_id = serde_json::from_str::<serde_json::Value>(&payload)
                    .ok()
                    .and_then(|v| v.get("reqId").and_then(serde_json::Value::as_u64));
                let result = tokio::task::spawn_blocking(move || rewind_vault::handle_rpc(&rewind, &payload))
                    .await
                    .unwrap_or_else(|e| json!({ "ok": false, "error": format!("{e}") }));
                if let Some(id) = req_id {
                    resolve_rpc(&session, id, &result).await;
                }
            });
            return;
        }

        if name == CHECK_UPDATE_BINDING {
            let Some(session) = theme_session.upgrade() else { return };
            let latest_release = latest_release.clone();
            tokio::spawn(async move {
                run_ota_check(&session, &latest_release).await;
            });
            return;
        }

        if name == APPLY_UPDATE_BINDING {
            let Some(session) = theme_session.upgrade() else { return };
            let latest_release = latest_release.clone();
            let dir = bridge_dir.clone();
            let ota_in_flight = ota_in_flight.clone();
            tokio::spawn(async move {
                let Ok(_guard) = ota_in_flight.try_lock() else {
                    return;
                };
                apply_ota_from_page(&session, &latest_release, &dir).await;
            });
            return;
        }

        if name == DISCORD_PRESENCE_BINDING {
            let Some(payload) = params
                .get("payload")
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
            else {
                return;
            };
            let Some(session) = theme_session.upgrade() else { return };
            let discord = discord.clone();
            tokio::spawn(async move {
                let Ok(cmd) = serde_json::from_str::<discord_rpc::PresenceCommand>(&payload) else {
                    return;
                };
                let req_id = cmd.req_id;
                let outcome =
                    tokio::task::spawn_blocking(move || discord.apply_with_status(&cmd)).await;
                if let Some(id) = req_id {
                    let val = match outcome {
                        Ok(res) => serde_json::to_value(res).unwrap_or_else(|_| {
                            json!({ "ok": false, "status": "error", "error": "Failed to serialize status" })
                        }),
                        Err(err) => {
                            json!({ "ok": false, "status": "error", "error": format!("{err}") })
                        }
                    };
                    resolve_rpc(&session, id, &val).await;
                }
            });
            return;
        }

        if name != OPEN_CONFIG_BINDING {
            return;
        }
        let Some(payload) = params.get("payload").and_then(serde_json::Value::as_str) else {
            log::warn("bridge", "open-config binding received no payload");
            return;
        };
        if payload.len() > 2_000_000 {
            log::warn("bridge", "refused an oversized configuration snapshot");
            return;
        }

        let Ok(config) = serde_json::from_str::<serde_json::Value>(payload) else {
            log::warn("bridge", "refused invalid configuration JSON");
            return;
        };
        let Ok(pretty) = serde_json::to_string_pretty(&config) else {
            log::warn("bridge", "could not format configuration JSON");
            return;
        };

        if let Some(parent) = path.parent() {
            if let Err(err) = std::fs::create_dir_all(parent) {
                log::error(
                    "bridge",
                    format!("could not create backup directory: {err}"),
                );
                return;
            }
        }
        if let Err(err) = std::fs::write(&path, format!("{pretty}\n")) {
            log::error(
                "bridge",
                format!("could not write configuration preview: {err}"),
            );
            return;
        }
        if let Err(err) = win::shell_open(&path.display().to_string()) {
            log::error(
                "bridge",
                format!("could not open configuration preview: {err:#}"),
            );
            return;
        }
        log::info(
            "bridge",
            "opened the current configuration in the default editor",
        );
    });

    for name in [
        OPEN_CONFIG_BINDING,
        OPEN_THEMES_BINDING,
        REFRESH_THEMES_BINDING,
        OPEN_PLUGINS_BINDING,
        REFRESH_PLUGINS_BINDING,
        SET_MANAGED_STARTUP_BINDING,
        SAVE_STATE_BINDING,
        SAVE_SOUND_BINDING,
        DELETE_SOUND_BINDING,
        REQUEST_SOUNDS_BINDING,
        REWIND_RPC_BINDING,
        CHECK_UPDATE_BINDING,
        APPLY_UPDATE_BINDING,
        DISCORD_PRESENCE_BINDING,
    ] {
        if let Err(err) = session
            .call("Runtime.addBinding", json!({ "name": name }))
            .await
        {
            log::warn(
                "bridge",
                format!("native binding {name} unavailable: {err:#}"),
            );
        }
    }
}

fn discover_themes(dir: &Path) -> Vec<ThemeFile> {
    if let Err(err) = std::fs::create_dir_all(dir) {
        log::error(
            "themes",
            format!("could not create themes directory: {err}"),
        );
        return Vec::new();
    }

    let Ok(entries) = std::fs::read_dir(dir) else {
        log::warn("themes", "could not read the themes directory");
        return Vec::new();
    };

    let mut total_bytes = 0u64;
    let mut themes = Vec::new();
    for entry in entries.flatten() {
        if themes.len() >= MAX_THEME_FILES {
            log::warn(
                "themes",
                format!("ignored themes after the {MAX_THEME_FILES}-file limit"),
            );
            break;
        }
        let path = entry.path();
        if !path.is_file()
            || path
                .extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.to_ascii_lowercase())
                != Some("css".into())
        {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            log::warn("themes", format!("could not inspect {}", path.display()));
            continue;
        };
        if metadata.len() > MAX_THEME_BYTES
            || total_bytes.saturating_add(metadata.len()) > MAX_THEME_TOTAL_BYTES
        {
            log::warn(
                "themes",
                format!("ignored oversized theme {}", path.display()),
            );
            continue;
        }
        let Ok(css) = std::fs::read_to_string(&path) else {
            log::warn(
                "themes",
                format!("ignored unreadable theme {}", path.display()),
            );
            continue;
        };
        total_bytes = total_bytes.saturating_add(metadata.len());
        let id = entry.file_name().to_string_lossy().into_owned();
        let name = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .filter(|stem| !stem.is_empty())
            .unwrap_or("Untitled theme")
            .to_string();
        themes.push(ThemeFile { id, name, css });
    }
    themes.sort_by_cached_key(|theme| theme.name.to_ascii_lowercase());
    themes
}

async fn publish_themes(session: &Session, dir: &Path) {
    let themes = discover_themes(dir);
    let Ok(payload) = serde_json::to_string(&themes) else {
        log::error("themes", "could not serialize discovered themes");
        return;
    };
    let expression = format!(
        "(() => {{ const themes = {payload}; globalThis[Symbol.for('whatsforge.themes')] = themes; const notify = globalThis[Symbol.for('whatsforge.themes.updated')]; if (typeof notify === 'function') notify(themes); return themes.length; }})()"
    );
    match session.evaluate(&expression).await {
        Ok(_) => log::info("themes", format!("published {} CSS theme(s)", themes.len())),
        Err(err) => log::warn(
            "themes",
            format!("could not publish themes to WhatsApp: {err:#}"),
        ),
    }
}

async fn publish_plugins(session: &Session, dir: &Path, state_dir: &Path) -> bool {
    let mut complete = true;
    if let Err(err) = plugins::ensure_seeded(dir, state_dir, plugins::PRELOADED_PLUGINS) {
        log::warn("plugins", format!("could not ensure preloaded plugins: {err:#}"));
        complete = false;
    }
    if let Err(err) = std::fs::read_dir(dir) {
        log::warn("plugins", format!("could not read plugins directory: {err}"));
        return false;
    }
    let scripts = plugins::build_plugin_scripts(dir, false);
    let last_idx = scripts.len().saturating_sub(1);
    for (idx, expression) in scripts.iter().enumerate() {
        match session.evaluate(expression).await {
            Ok(value) if idx == last_idx => {
                if let Some(count) = value.as_u64() {
                    log::info("plugins", format!("published {count} disk plugin(s)"));
                } else {
                    complete = false;
                }
            }
            Ok(_) => {}
            Err(err) => {
                complete = false;
                log::warn("plugins", format!("could not evaluate plugin script #{idx}: {err:#}"));
            }
        }
    }
    complete
}

async fn resolve_rpc(session: &Session, req_id: u64, value: &serde_json::Value) {
    let Ok(payload) = serde_json::to_string(value) else {
        return;
    };
    let expr = format!(
        "(() => {{ const fn = globalThis[Symbol.for('whatsforge.rpc.resolve')]; if (typeof fn === 'function') fn({req_id}, {payload}); }})()"
    );
    let _ = session.evaluate(&expr).await;
}

async fn push_page_alert(session: &Session, id: &str, title: &str, message: &str) {
    let payload = json!({
        "id": id,
        "severity": "warning",
        "title": title,
        "message": message
    });
    let Ok(raw) = serde_json::to_string(&payload) else {
        return;
    };
    let expr = format!(
        "(() => {{ const fn = globalThis[Symbol.for('whatsforge.alert')]; if (typeof fn === 'function') fn({raw}); }})()"
    );
    let _ = session.evaluate(&expr).await;
}

async fn publish_update_snapshot(session: &Session, value: &serde_json::Value) {
    let Ok(raw) = serde_json::to_string(value) else {
        return;
    };
    let expr = format!(
        "(() => {{ const info = {raw}; globalThis[Symbol.for('whatsforge.update')] = info; const notify = globalThis[Symbol.for('whatsforge.update.updated')]; if (typeof notify === 'function') notify(info); }})()"
    );
    let _ = session.evaluate(&expr).await;
}

async fn run_ota_check(
    session: &Session,
    cache: &tokio::sync::Mutex<Option<ota::ReleaseManifest>>,
) {
    let Ok((snapshot, manifest)) = tokio::task::spawn_blocking(ota::check_for_update).await else {
        return;
    };
    *cache.lock().await = manifest;
    if let Ok(val) = serde_json::to_value(&snapshot) {
        publish_update_snapshot(session, &val).await;
    }
}

async fn apply_ota_from_page(
    session: &Session,
    cache: &tokio::sync::Mutex<Option<ota::ReleaseManifest>>,
    install_dir: &Path,
) {
    let manifest = cache.lock().await.clone();
    let Some(manifest) = manifest else {
        let _ = publish_update_snapshot(
            session,
            &json!({ "status": "error", "error": "Please check for updates first." }),
        )
        .await;
        return;
    };
    let version = manifest.version.clone();
    publish_update_snapshot(
        session,
        &json!({ "latestVersion": version, "status": "downloading", "progress": 5 }),
    )
    .await;

    let dir = install_dir.to_path_buf();
    let res = tokio::task::spawn_blocking(move || {
        let mut noop = |_pct: u8| {};
        ota::stage_and_launch_update(&manifest, &dir, &mut noop)
    })
    .await;
    match res {
        Ok(Ok(())) => {
            publish_update_snapshot(
                session,
                &json!({ "latestVersion": version, "status": "installing", "progress": 100 }),
            )
            .await;
        }
        Ok(Err(err)) => {
            publish_update_snapshot(
                session,
                &json!({ "status": "error", "error": format!("{err}") }),
            )
            .await;
        }
        Err(err) => {
            publish_update_snapshot(
                session,
                &json!({ "status": "error", "error": format!("{err}") }),
            )
            .await;
        }
    }
}

async fn publish_host_state(session: &Session, state_dir: &Path) {
    let profile = state::load_profile(state_dir);
    let sounds = state::load_sounds(&state_dir.join("sounds"));
    let sounds_meta: Vec<serde_json::Value> = sounds
        .into_iter()
        .filter_map(|mut v| {
            v.as_object_mut()?.remove("base64");
            Some(v)
        })
        .collect();
    let profile_payload = profile
        .and_then(|value| serde_json::to_string(&value).ok())
        .unwrap_or_else(|| "null".to_string());
    let meta_payload = serde_json::to_string(&sounds_meta).unwrap_or_else(|_| "[]".to_string());
    let expression = format!(
        "(() => {{ const state = {profile_payload}; const soundsMeta = {meta_payload}; globalThis[Symbol.for('whatsforge.host_state')] = state; globalThis[Symbol.for('whatsforge.host_sounds_meta')] = soundsMeta; globalThis[Symbol.for('whatsforge.host_vault_ready')] = true; const notify = globalThis[Symbol.for('whatsforge.host_state.updated')]; if (typeof notify === 'function') notify(state); return Boolean(state); }})()"
    );
    if let Err(err) = session.evaluate(&expression).await {
        log::warn(
            "state",
            format!("could not publish host state to WhatsApp: {err:#}"),
        );
    }
}

async fn publish_startup(session: &Session, error: Option<String>) {
    let state = startup::snapshot(error);
    let Ok(payload) = serde_json::to_string(&state) else {
        log::error("startup", "could not serialize startup snapshot");
        return;
    };
    let expression = format!(
        "(() => {{ const state = {payload}; globalThis[Symbol.for('whatsforge.startup')] = state; const notify = globalThis[Symbol.for('whatsforge.startup.updated')]; if (typeof notify === 'function') notify(state); return state.managed; }})()"
    );
    if let Err(err) = session.evaluate(&expression).await {
        log::warn(
            "startup",
            format!("could not publish startup state to WhatsApp: {err:#}"),
        );
    }
}

fn read_core(install_dir: &Path) -> Result<(String, String)> {
    let source = std::fs::read_to_string(paths::core_js_in(install_dir))
        .context("could not read the installed core bundle")?;
    let build = std::fs::read_to_string(paths::core_id_in(install_dir))
        .context("no core build id next to the bundle")?
        .trim()
        .to_string();
    if build.is_empty() {
        bail!("the core build id file is empty");
    }
    Ok((source, build))
}

async fn committed_whatsapp_page(session: &Session) -> bool {
    let Ok(host) = session.evaluate("String(location.hostname ?? '')").await else {
        return false;
    };
    if host.as_str() != Some("web.whatsapp.com") {
        return false;
    }
    let Ok(hist) = session.call("Page.getNavigationHistory", json!({})).await else {
        return false;
    };
    let idx = hist
        .get("currentIndex")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0) as usize;
    hist.get("entries")
        .and_then(serde_json::Value::as_array)
        .and_then(|entries| entries.get(idx))
        .and_then(|entry| entry.get("url"))
        .and_then(serde_json::Value::as_str)
        .is_some_and(|url| url.starts_with("https://web.whatsapp.com/"))
}

async fn wait_for_navigation(session: &Session, port: u16, target_ws_url: &str) -> Result<()> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(12);
    let mut tick = 0u32;
    while tokio::time::Instant::now() < deadline {
        let probe_end = std::cmp::min(
            deadline,
            tokio::time::Instant::now() + Duration::from_secs(2),
        );
        if tokio::time::timeout_at(probe_end, committed_whatsapp_page(session))
            .await
            .is_ok_and(|ok| ok)
        {
            if let Ok(Ok(state)) = tokio::time::timeout_at(
                probe_end,
                session.evaluate("String(document.readyState ?? '')"),
            )
            .await
            {
                if matches!(state.as_str(), Some("interactive" | "complete")) {
                    return Ok(());
                }
            }
        }
        tick += 1;
        if tick % 3 == 0 {
            if let Ok(targets) = cdp::targets(port).await {
                if targets.iter().any(|t| {
                    t.kind == "page"
                        && t.url.starts_with("https://web.whatsapp.com/")
                        && !t.ws_url.is_empty()
                        && t.ws_url != target_ws_url
                }) {
                    bail!("WhatsApp navigated on another target; switching attach");
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    bail!("WhatsApp did not finish navigating yet");
}

async fn register_document_scripts(
    session: &Session,
    scripts: &tokio::sync::Mutex<RegisteredScripts>,
    guarded_to_whatsapp: bool,
) -> Result<()> {
    register_document_scripts_in(
        session,
        scripts,
        &paths::state_dir(),
        &paths::plugins_dir(),
        plugins::PRELOADED_PLUGINS,
        guarded_to_whatsapp,
    )
    .await
}

async fn register_document_scripts_in(
    session: &Session,
    scripts: &tokio::sync::Mutex<RegisteredScripts>,
    state_dir: &Path,
    plugins_dir: &Path,
    preloaded: &[plugins::PreloadedPlugin],
    guarded_to_whatsapp: bool,
) -> Result<()> {
    let mut guard = scripts.lock().await;
    if let Some(id) = guard.core_id.take() {
        let _ = session
            .call(
                "Page.removeScriptToEvaluateOnNewDocument",
                json!({ "identifier": id }),
            )
            .await;
    }
    for id in guard.plugin_script_ids.drain(..) {
        let _ = session
            .call(
                "Page.removeScriptToEvaluateOnNewDocument",
                json!({ "identifier": id }),
            )
            .await;
    }
    if let Some(id) = guard.state_id.take() {
        let _ = session
            .call(
                "Page.removeScriptToEvaluateOnNewDocument",
                json!({ "identifier": id }),
            )
            .await;
    }

    // Register pre-hydration state, CSP-safe plugin factories, and `whatsforge.js`
    // in deterministic queue order before awaiting replies so pre-navigation setup
    // finishes in one socket roundtrip ahead of WhatsApp's initial load.
    let state_source = state::build_prehydration_script(state_dir);
    if let Err(err) = plugins::ensure_seeded(plugins_dir, state_dir, preloaded) {
        log::warn("plugins", format!("could not ensure preloaded plugins: {err:#}"));
    }
    let plugin_sources = plugins::build_plugin_scripts(plugins_dir, guarded_to_whatsapp);
    let core_source = if guarded_to_whatsapp {
        format!(
            "if (location.hostname === 'web.whatsapp.com') {{\n{}\n}}",
            guard.core_source
        )
    } else {
        guard.core_source.clone()
    };

    let state_fut = session.call(
        "Page.addScriptToEvaluateOnNewDocument",
        json!({ "source": state_source }),
    );
    let plugin_futs = futures_util::future::try_join_all(plugin_sources.into_iter().map(|source| {
        session.call(
            "Page.addScriptToEvaluateOnNewDocument",
            json!({ "source": source }),
        )
    }));
    let core_fut = session.call(
        "Page.addScriptToEvaluateOnNewDocument",
        json!({ "source": core_source }),
    );
    let (state_res, plugin_results, core_res) = futures_util::future::try_join3(state_fut, plugin_futs, core_fut).await?;

    guard.state_id = state_res
        .get("identifier")
        .and_then(serde_json::Value::as_str)
        .map(ToString::to_string);
    for plugin_res in plugin_results {
        if let Some(id) = plugin_res
            .get("identifier")
            .and_then(serde_json::Value::as_str)
            .map(ToString::to_string)
        {
            guard.plugin_script_ids.push(id);
        }
    }
    guard.core_id = core_res
        .get("identifier")
        .and_then(serde_json::Value::as_str)
        .map(ToString::to_string);

    Ok(())
}

async fn wait_for_page(session: &Session, expression: &str, expected: &str) -> bool {
    wait_for_page_for(session, expression, expected, Duration::from_secs(20)).await
}

async fn wait_for_page_for(
    session: &Session,
    expression: &str,
    expected: &str,
    max_wait: Duration,
) -> bool {
    let deadline = tokio::time::Instant::now() + max_wait;
    loop {
        let poll_end = std::cmp::min(
            deadline,
            tokio::time::Instant::now() + Duration::from_secs(2),
        );
        if let Ok(Ok(value)) = tokio::time::timeout_at(poll_end, session.evaluate(expression)).await {
            if value.as_str() == Some(expected) {
                return true;
            }
        }
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

async fn install_core(
    session: &Session,
    scripts: &tokio::sync::Mutex<RegisteredScripts>,
    build: &str,
    target: &str,
    reloads: &mut ReloadBudget,
) -> Result<()> {
    install_core_in(
        session,
        scripts,
        &paths::state_dir(),
        &paths::plugins_dir(),
        plugins::PRELOADED_PLUGINS,
        build,
        target,
        reloads,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn install_core_in(
    session: &Session,
    scripts: &tokio::sync::Mutex<RegisteredScripts>,
    state_dir: &Path,
    plugins_dir: &Path,
    preloaded: &[plugins::PreloadedPlugin],
    build: &str,
    target: &str,
    reloads: &mut ReloadBudget,
) -> Result<()> {
    // Registration belongs to this debugger session. Even an already-live core
    // needs a new registration after reconnect, for the next natural navigation.
    register_document_scripts_in(
        session,
        scripts,
        state_dir,
        plugins_dir,
        preloaded,
        false,
    )
    .await?;
    let marker_expression = "String(window[Symbol.for('whatsforge.core')] ?? '')";
    let marker = session.evaluate(marker_expression).await.unwrap_or_default();
    if marker.as_str() == Some(build) {
        return Ok(());
    }

    // A cold WebView can expose its page before WhatsApp's initial navigation commits.
    // Never reload `about:blank` or an uncommitted page: doing so aborts WhatsApp's startup
    // navigation and strands the window on a blank screen.
    if !committed_whatsapp_page(session).await {
        bail!("WhatsApp is still on about:blank; skipping reload");
    }
    if !wait_for_page(session, "document.readyState", "complete").await {
        bail!("WhatsApp is still loading; waiting before attaching plugins");
    }
    let marker = session.evaluate(marker_expression).await.unwrap_or_default();
    if marker.as_str() == Some(build) {
        return Ok(());
    }
    if !committed_whatsapp_page(session).await {
        bail!("WhatsApp navigation is not committed; skipping reload");
    }
    if reloads.claim(target, build) {
        session.call("Page.reload", json!({})).await?;
    }
    if wait_for_page(session, marker_expression, build).await {
        log::info("attach", format!("core {build} started"));
        return Ok(());
    }
    // The budget survives reconnects: retrying the connection must never become
    // an unbounded reload loop that keeps WhatsApp from finishing startup.
    bail!("plugins did not start; automatic reload stopped — close and reopen WhatsApp to retry")
}

/// One-shot check used by `--doctor`: is the core actually in the page?
pub async fn probe(install_dir: &Path) -> Result<String> {
    let port = whatsapp::debug_port().context("WhatsApp has no debugging port")?;
    let targets = cdp::targets(port).await?;
    let page = targets
        .iter()
        .find(|t| t.kind == "page" && t.url.starts_with("https://web.whatsapp.com/"))
        .context("no WhatsApp page target")?;
    let (session, _closed) = Session::open(&page.ws_url).await?;
    let marker = session
        .evaluate("String(window[Symbol.for('whatsforge.core')] ?? '')")
        .await?;
    let live = marker.as_str().unwrap_or_default().to_string();

    let expected = std::fs::read_to_string(paths::core_id_in(install_dir))
        .unwrap_or_default()
        .trim()
        .to_string();

    Ok(match (live.is_empty(), live == expected) {
        (true, _) => "not in the page".into(),
        (false, true) => format!("{live} (matches installed bundle)"),
        (false, false) => format!("{live} (installed bundle is {expected})"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::{SinkExt, StreamExt};
    use std::sync::Mutex;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio_tungstenite::tungstenite::Message;

    fn test_temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "whatsforge-attach-test-{name}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn fake_page_with_url(
        marker: &str,
        page_url: &str,
    ) -> (Arc<Session>, Arc<Mutex<Vec<(String, serde_json::Value)>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let calls = Arc::new(Mutex::new(Vec::new()));
        let recorded = calls.clone();
        let marker = marker.to_string();
        let page_url = page_url.to_string();
        let host = if page_url.starts_with("https://web.whatsapp.com/") {
            "web.whatsapp.com".to_string()
        } else {
            String::new()
        };
        let mut next_script = 0u64;
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
            while let Some(Ok(Message::Text(text))) = socket.next().await {
                let call: serde_json::Value = serde_json::from_str(&text).unwrap();
                let method = call["method"].as_str().unwrap().to_string();
                let params = call["params"].clone();
                recorded.lock().unwrap().push((method.clone(), params));
                let result = if method == "Runtime.evaluate" {
                    let expr = call["params"]["expression"].as_str().unwrap_or("");
                    let value = if expr == "document.readyState" {
                        "complete"
                    } else if expr == "String(location.hostname ?? '')" {
                        &host
                    } else {
                        &marker
                    };
                    json!({"result": {"value": value}})
                } else if method == "Page.getNavigationHistory" {
                    json!({"currentIndex": 0, "entries": [{"id": 1, "url": page_url}]})
                } else if method == "Page.addScriptToEvaluateOnNewDocument" {
                    next_script += 1;
                    json!({"identifier": format!("script-{next_script}")})
                } else {
                    json!({})
                };
                if socket.send(Message::Text(json!({"id":call["id"], "result":result}).to_string())).await.is_err() { break; }
            }
        });
        let (session, _) = Session::open(&format!("ws://{address}")).await.unwrap();
        (session, calls)
    }

    async fn fake_page(marker: &str) -> (Arc<Session>, Arc<Mutex<Vec<(String, serde_json::Value)>>>) {
        fake_page_with_url(marker, "https://web.whatsapp.com/").await
    }

    #[tokio::test]
    async fn reconnect_registers_for_future_documents_without_reloading_live_core() {
        let dir = test_temp_dir("reconnect");
        let plugins_dir = dir.join("plugins");
        let (session, calls) = fake_page("test-build").await;
        let scripts = tokio::sync::Mutex::new(RegisteredScripts {
            core_source: "synthetic source".into(),
            ..Default::default()
        });
        install_core_in(
            &session,
            &scripts,
            &dir,
            &plugins_dir,
            &[],
            "test-build",
            "target",
            &mut ReloadBudget::default(),
        )
        .await
        .unwrap();
        let calls = calls.lock().unwrap();
        assert!(calls.iter().any(|(call, _)| call == "Page.addScriptToEvaluateOnNewDocument"));
        assert!(!calls.iter().any(|(call, _)| call == "Page.reload"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(start_paused = true)]
    async fn failed_startup_cannot_reload_repeatedly_on_reconnect() {
        let dir = test_temp_dir("failed-startup");
        let plugins_dir = dir.join("plugins");
        let (session, calls) = fake_page("").await;
        let scripts = tokio::sync::Mutex::new(RegisteredScripts {
            core_source: "synthetic source".into(),
            ..Default::default()
        });
        let mut budget = ReloadBudget::default();
        for _ in 0..2 {
            assert!(
                install_core_in(
                    &session,
                    &scripts,
                    &dir,
                    &plugins_dir,
                    &[],
                    "test-build",
                    "target",
                    &mut budget,
                )
                .await
                .is_err()
            );
        }
        assert_eq!(
            calls.lock().unwrap().iter().filter(|(call, _)| call == "Page.reload").count(),
            1
        );
        assert!(budget.claim("new-target", "test-build"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn registers_prehydration_before_core_and_removes_stale_ids() {
        let dir = test_temp_dir("order");
        let plugins_dir = dir.join("plugins");
        let (session, calls) = fake_page("test-build").await;
        let scripts = tokio::sync::Mutex::new(RegisteredScripts {
            core_source: "/* core-marker */".into(),
            ..Default::default()
        });
        register_document_scripts_in(&session, &scripts, &dir, &plugins_dir, &[], true)
            .await
            .unwrap();
        register_document_scripts_in(&session, &scripts, &dir, &plugins_dir, &[], true)
            .await
            .unwrap();

        let calls = calls.lock().unwrap();
        let adds: Vec<&str> = calls
            .iter()
            .filter(|(m, _)| m == "Page.addScriptToEvaluateOnNewDocument")
            .map(|(_, p)| p["source"].as_str().unwrap())
            .collect();
        assert_eq!(adds.len(), 8);
        assert!(adds[0].contains("whatsforge.host_state"));
        assert!(adds[1].contains("whatsforge.disk_plugins_managed"));
        assert!(adds[2].contains("whatsforge.disk_plugins.sync"));
        assert!(adds[3].contains("/* core-marker */"));
        assert!(adds[4].contains("whatsforge.host_state"));
        assert!(adds[5].contains("whatsforge.disk_plugins_managed"));
        assert!(adds[6].contains("whatsforge.disk_plugins.sync"));
        assert!(adds[7].contains("/* core-marker */"));

        let removed: Vec<&str> = calls
            .iter()
            .filter(|(m, _)| m == "Page.removeScriptToEvaluateOnNewDocument")
            .map(|(_, p)| p["identifier"].as_str().unwrap())
            .collect();
        assert_eq!(removed, vec!["script-4", "script-2", "script-3", "script-1"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn never_reloads_about_blank_when_page_has_not_committed() {
        let dir = test_temp_dir("no-blank-reload");
        let plugins_dir = dir.join("plugins");
        let (session, calls) = fake_page_with_url("", "about:blank").await;
        let scripts = tokio::sync::Mutex::new(RegisteredScripts {
            core_source: "synthetic source".into(),
            ..Default::default()
        });
        let mut budget = ReloadBudget::default();
        assert!(
            install_core_in(
                &session,
                &scripts,
                &dir,
                &plugins_dir,
                &[],
                "test-build",
                "target",
                &mut budget,
            )
            .await
            .is_err()
        );
        assert!(!calls.lock().unwrap().iter().any(|(call, _)| call == "Page.reload"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
