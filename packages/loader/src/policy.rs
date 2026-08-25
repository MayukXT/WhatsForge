//! The one machine-wide-looking change WhatsForge makes, and the only reason it
//! ever asks for administrator rights.
//!
//! WebView2 reads per-application extra command line switches from this policy
//! key. Adding `--remote-debugging-port=0` for WhatsApp only is what lets the
//! loader attach; nothing of WhatsApp's own is modified, and the value can be
//! read back and removed.
//!
//! Two things measured the hard way and encoded here:
//!
//! - `HKCU\Software\Policies` grants normal users read access only, so writing
//!   needs elevation even though it is under HKCU. Reading does not.
//! - WebView2 filters what it passes through. These two switches survive;
//!   `--load-extension` is dropped silently, which is why the extension route is
//!   closed.

use anyhow::{Context, Result};
use serde::Serialize;

use crate::reg;

pub const KEY: &str =
    r"Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments";

/// All three, because which one WebView2 matches depends on how the app was
/// started and on the WebView2 version. Never key on `*`: that would hand our
/// switches to every WebView2 app on the machine.
pub const TARGETS: [&str; 3] =
    ["5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App", "WhatsApp.Root.exe", "WhatsApp.exe"];

pub const SWITCHES: [&str; 2] = ["--remote-debugging-port=0", "--remote-allow-origins=*"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// Nothing of ours is there.
    Missing,
    /// Some of the three values carry the switches. WhatsApp may or may not pick
    /// them up depending on how it starts, so this counts as needing a repair.
    Partial,
    Present,
}

fn has_switches(value: &str) -> bool {
    SWITCHES.iter().all(|switch| value.contains(switch))
}

pub fn status() -> Status {
    let Some(key) = reg::Key::open(KEY) else {
        return Status::Missing;
    };
    let hits = TARGETS
        .iter()
        .filter(|target| key.string(target).is_some_and(|v| has_switches(&v)))
        .count();

    match hits {
        0 => Status::Missing,
        n if n == TARGETS.len() => Status::Present,
        _ => Status::Partial,
    }
}

/// Adds our switches, preserving anything already in the value.
///
/// Another tool may legitimately own this value — the predecessor project wrote
/// it too. Clobbering it would break whatever that tool does, so ours are
/// appended and, on removal, only ours are taken back out.
pub fn apply() -> Result<()> {
    let key = reg::Key::create(KEY).context(
        "could not write the WebView2 policy key — this step needs administrator rights",
    )?;

    for target in TARGETS {
        let existing = key.string(target).unwrap_or_default();
        if has_switches(&existing) {
            continue;
        }
        let mut parts: Vec<&str> = existing.split_whitespace().collect();
        for switch in SWITCHES {
            if !parts.contains(&switch) {
                parts.push(switch);
            }
        }
        key.set_string(target, &parts.join(" "))
            .with_context(|| format!("could not set the policy value for {target}"))?;
    }
    Ok(())
}

pub fn remove() -> Result<()> {
    let Some(key) = reg::Key::open(KEY) else {
        return Ok(());
    };
    // Reopen for write; Key::open is read-only on purpose so that `status()` and
    // `doctor` can never need elevation.
    drop(key);
    let key = reg::Key::create(KEY)
        .context("could not open the WebView2 policy key for writing")?;

    for target in TARGETS {
        let Some(existing) = key.string(target) else {
            continue;
        };
        let kept: Vec<&str> = existing
            .split_whitespace()
            .filter(|part| !SWITCHES.contains(part))
            .collect();

        if kept.is_empty() {
            key.delete_value(target)?;
        } else {
            key.set_string(target, &kept.join(" "))?;
        }
    }
    Ok(())
}
