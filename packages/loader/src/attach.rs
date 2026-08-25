//! The resident half: keep the core installed in whatever WhatsApp window is
//! running, and get out of the way when it is not.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde::Serialize;
use serde_json::json;

use crate::cdp::{self, Session};
use crate::{log, paths, whatsapp};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Status {
    /// WhatsApp is not running. Nothing to do, and nothing wrong.
    Waiting,
    /// WhatsApp is running but was started before the hook existed, so it has no
    /// debugging port. Only a restart fixes this.
    NeedsRestart,
    Attaching,
    Attached { build: String },
    Problem { message: String },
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
                quietly(Status::Problem { message: format!("{err}") }, &mut last);
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
}

async fn attach(
    port: u16,
    install_dir: &Path,
) -> Result<(String, tokio::task::JoinHandle<()>)> {
    let targets = cdp::targets(port).await?;
    let page = targets
        .iter()
        .find(|t| t.kind == "page" && t.url.contains("web.whatsapp.com") && !t.ws_url.is_empty())
        .context("WhatsApp's page is not ready yet")?;

    let (session, closed) = Session::open(&page.ws_url).await?;
    session.call("Page.enable", json!({})).await?;

    let build = ensure_core(&session, install_dir).await?;
    Ok((build, closed))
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

    session
        .call(
            "Page.addScriptToEvaluateOnNewDocument",
            json!({ "source": source }),
        )
        .await?;
    // Not optional: the whole point is owning __d before WhatsApp's bootstrap,
    // and evaluating now would be far too late for that.
    session.call("Page.reload", json!({})).await?;
    log::info(
        "attach",
        format!("registered core {build} ({} kb) and reloaded", source.len() / 1024),
    );

    Ok(build)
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
