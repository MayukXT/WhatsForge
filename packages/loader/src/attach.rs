//! The resident half: keep the core installed in whatever WhatsApp window is
//! running, and get out of the way when it is not.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde::Serialize;
use serde_json::json;

use crate::cdp::{self, Session};
use crate::{log, paths, whatsapp, win};

const OPEN_CONFIG_BINDING: &str = "__whatsforge_open_config";
const OPEN_THEMES_BINDING: &str = "__whatsforge_open_themes";
const REFRESH_THEMES_BINDING: &str = "__whatsforge_refresh_themes";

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

/// Runs until the process exits. Every failure path is a retry, because the
/// interesting states — WhatsApp closed, WhatsApp updating, user signing in —
/// all look like connection failures and none of them deserve an error dialog.
pub async fn run(install_dir: PathBuf, report: Report) {
    let mut last: Option<Status> = None;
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

    loop {
        if !whatsapp::running() {
            announce(Status::Waiting, &mut last);
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        }

        let Some(port) = whatsapp::debug_port() else {
            announce(Status::NeedsRestart, &mut last);
            tokio::time::sleep(Duration::from_secs(3)).await;
            continue;
        };

        announce(Status::Attaching, &mut last);
        match attach(port, &install_dir).await {
            Ok((build, closed)) => {
                announce(Status::Attached { build }, &mut last);
                // Held open until WhatsApp goes away or reloads out from under us.
                let _ = closed.await;
                log::info("attach", "debugger session ended");
                last = None;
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
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
}

async fn attach(port: u16, install_dir: &Path) -> Result<(String, tokio::task::JoinHandle<()>)> {
    let targets = cdp::targets(port).await?;
    let page = targets
        .iter()
        .find(|t| t.kind == "page" && t.url.contains("web.whatsapp.com") && !t.ws_url.is_empty())
        .context("WhatsApp's page is not ready yet")?;

    let (session, closed) = Session::open(&page.ws_url).await?;
    session.call("Page.enable", json!({})).await?;
    session.call("Runtime.enable", json!({})).await?;
    install_native_bridge(&session).await;

    let build = ensure_core(&session, install_dir).await?;
    let theme_session = session.clone();
    tokio::spawn(async move {
        // A reload leaves the old execution context around briefly. Publishing
        // after the new document starts avoids racing that transition.
        tokio::time::sleep(Duration::from_millis(250)).await;
        publish_themes(&theme_session, &paths::themes_dir()).await;
    });
    Ok((build, closed))
}

/// Lets the injected panel ask the resident loader to hand a JSON snapshot to
/// Windows' default editor. The browser never receives a filesystem path and
/// the loader always writes to its own fixed, per-user data location.
async fn install_native_bridge(session: &std::sync::Arc<Session>) {
    let path = paths::config_preview_path();
    let theme_session = session.clone();
    session.on_event(move |method, event| {
        if method != "Runtime.bindingCalled" {
            return;
        }

        let Some(params) = event.get("params") else {
            return;
        };
        let Some(name) = params.get("name").and_then(serde_json::Value::as_str) else {
            return;
        };

        if name == OPEN_THEMES_BINDING || name == REFRESH_THEMES_BINDING {
            let open_themes = name == OPEN_THEMES_BINDING;
            let session = theme_session.clone();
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

/// Installs the core as a document_start script, reloading once so it actually
/// runs before WhatsApp's bundle. Returns the build id now in the page.
async fn ensure_core(session: &Session, install_dir: &Path) -> Result<String> {
    let js_path = paths::core_js_in(install_dir);
    let source = std::fs::read_to_string(&js_path)
        .with_context(|| format!("no core bundle at {}", js_path.display()))?;
    let build = std::fs::read_to_string(paths::core_id_in(install_dir))
        .context("no core build id next to the bundle")?
        .trim()
        .to_string();
    if build.is_empty() {
        bail!("the core build id file is empty");
    }

    // The core stamps its build id on a registered symbol. Comparing against it
    // is what stops us re-registering the script on every reconnect — the
    // predecessor did exactly that and ended up with duplicated listeners.
    let marker = session
        .evaluate("String(window[Symbol.for('whatsforge.core')] ?? '')")
        .await
        .unwrap_or_default();
    if marker.as_str() == Some(build.as_str()) {
        log::info("attach", format!("core {build} already live in this page"));
        return Ok(build);
    }

    let registration = session
        .call(
            "Page.addScriptToEvaluateOnNewDocument",
            json!({ "source": source }),
        )
        .await?;
    let mut registration_id = registration
        .get("identifier")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);

    // Not optional: the whole point is owning __d before WhatsApp's bootstrap,
    // and evaluating now would be far too late for that. WebView2 can replace
    // the page target during a cold launch, which drops a just-registered
    // document-start script. Verify the marker after each reload and re-register
    // on the same live session when that happens.
    for attempt in 0..3 {
        session.call("Page.reload", json!({})).await?;
        tokio::time::sleep(Duration::from_millis(750)).await;
        let marker = session
            .evaluate("String(window[Symbol.for('whatsforge.core')] ?? '')")
            .await
            .unwrap_or_default();
        if marker.as_str() == Some(build.as_str()) {
            log::info(
                "attach",
                format!(
                    "registered core {build} ({} kb) and reloaded",
                    source.len() / 1024
                ),
            );
            return Ok(build);
        }

        if attempt == 2 {
            bail!("core {build} did not start after three page reloads");
        }

        if let Some(identifier) = registration_id.take() {
            let _ = session
                .call(
                    "Page.removeScriptToEvaluateOnNewDocument",
                    json!({ "identifier": identifier }),
                )
                .await;
        }
        let replacement = session
            .call(
                "Page.addScriptToEvaluateOnNewDocument",
                json!({ "source": source }),
            )
            .await?;
        registration_id = replacement
            .get("identifier")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned);
        log::warn(
            "attach",
            format!(
                "core {build} was not visible after reload; retrying document-start registration"
            ),
        );
    }

    unreachable!("core registration loop always returns or bails")
}

/// One-shot check used by `--doctor`: is the core actually in the page?
pub async fn probe(install_dir: &Path) -> Result<String> {
    let port = whatsapp::debug_port().context("WhatsApp has no debugging port")?;
    let targets = cdp::targets(port).await?;
    let page = targets
        .iter()
        .find(|t| t.kind == "page" && t.url.contains("web.whatsapp.com"))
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
