//! Native Windows Named Pipe client (`\\.\pipe\discord-ipc-0..9`) for Discord Rich Presence.
//!
//! Connects directly from the WhatsForge tray loader so the page never attempts
//! external IPC or exposes private chat identifiers beyond what the user opted into.

use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE,
    OPEN_EXISTING,
};
use windows::Win32::System::Pipes::PeekNamedPipe;

mod discord_app {
    include!(concat!(env!("OUT_DIR"), "/discord_app.rs"));
}

const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
const OP_CLOSE: u32 = 2;

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PresenceCommand {
    #[serde(default)]
    pub req_id: Option<u64>,
    pub action: String,
    #[serde(default)]
    pub client_id: String,
    pub details: Option<String>,
    pub state: Option<String>,
    pub start_timestamp: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PresenceOutcome {
    pub ok: bool,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl PresenceOutcome {
    pub fn ready() -> Self {
        Self {
            ok: true,
            status: "ready",
            error: None,
        }
    }

    pub fn cleared() -> Self {
        Self {
            ok: true,
            status: "cleared",
            error: None,
        }
    }

    pub fn fail(status: &'static str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            status,
            error: Some(msg.into()),
        }
    }
}

pub fn resolve_client_id(requested: &str) -> Option<String> {
    let trimmed = requested.trim();
    if !trimmed.is_empty() {
        return Some(trimmed.to_string());
    }
    discord_app::default_client_id()
}

struct ActivePipe {
    handle: HANDLE,
    client_id: String,
}

// `HANDLE` wraps `*mut c_void`; access is strictly serialized under `Mutex<Option<ActivePipe>>`.
unsafe impl Send for ActivePipe {}

impl Drop for ActivePipe {
    fn drop(&mut self) {
        if self.handle != INVALID_HANDLE_VALUE {
            unsafe {
                let _ = CloseHandle(self.handle);
            }
            self.handle = INVALID_HANDLE_VALUE;
        }
    }
}

pub struct DiscordPresenceClient {
    pipe: Mutex<Option<ActivePipe>>,
}

impl DiscordPresenceClient {
    pub fn new() -> Self {
        Self {
            pipe: Mutex::new(None),
        }
    }

    #[allow(dead_code)]
    pub fn apply(&self, cmd: &PresenceCommand) {
        let outcome = self.apply_with_status(cmd);
        if !outcome.ok {
            if let Some(err) = outcome.error {
                crate::log::info("discord", format!("presence skipped: {err}"));
            }
        }
    }

    pub fn apply_with_status(&self, cmd: &PresenceCommand) -> PresenceOutcome {
        match self.try_apply(cmd) {
            Ok(outcome) => outcome,
            Err(IpcError::Coded { status, message }) => {
                crate::log::info("discord", format!("presence skipped ({status}): {message}"));
                PresenceOutcome::fail(status, message)
            }
            Err(IpcError::Other(err)) => {
                let msg = format!("{err:#}");
                crate::log::info("discord", format!("presence skipped: {msg}"));
                PresenceOutcome::fail("error", msg)
            }
        }
    }

    pub fn clear(&self) {
        let mut guard = self.pipe.lock().unwrap();
        if let Some(mut active) = guard.take() {
            let pid = std::process::id();
            let nonce = format!("wf-clear-{pid}");
            let payload = json!({
                "cmd": "SET_ACTIVITY",
                "args": { "pid": pid, "activity": Value::Null },
                "nonce": nonce
            });
            let _ = write_frame(active.handle, OP_FRAME, &payload.to_string());
            let _ = write_frame(active.handle, OP_CLOSE, "{}");
            if active.handle != INVALID_HANDLE_VALUE {
                unsafe {
                    let _ = CloseHandle(active.handle);
                }
                active.handle = INVALID_HANDLE_VALUE;
            }
        }
    }

    fn try_apply(&self, cmd: &PresenceCommand) -> std::result::Result<PresenceOutcome, IpcError> {
        if cmd.action == "clear" {
            self.clear();
            return Ok(PresenceOutcome::cleared());
        }
        let Some(effective_id) = resolve_client_id(&cmd.client_id) else {
            return Err(IpcError::Coded {
                status: "missing-client-id",
                message: "No Discord Application ID is configured. Enter a Custom Discord App ID in Discord Presence settings.".into(),
            });
        };

        let mut guard = self.pipe.lock().unwrap();
        let needs_reconnect = guard
            .as_ref()
            .is_none_or(|p| p.client_id != effective_id || !pipe_is_alive(p.handle));
        if needs_reconnect {
            *guard = None;
            let connected = connect_ipc(&effective_id)?;
            *guard = Some(connected);
        }

        let Some(active) = guard.as_mut() else {
            return Ok(PresenceOutcome::ready());
        };

        let pid = std::process::id();
        let mut activity = serde_json::Map::new();
        if let Some(details) = &cmd.details {
            if !details.is_empty() {
                activity.insert("details".into(), Value::String(details.clone()));
            }
        }
        if let Some(state) = &cmd.state {
            if !state.is_empty() {
                activity.insert("state".into(), Value::String(state.clone()));
            }
        }
        if let Some(start) = cmd.start_timestamp {
            activity.insert("timestamps".into(), json!({ "start": start }));
        }
        activity.insert(
            "assets".into(),
            json!({
                "large_image": "whatsapp",
                "large_text": "WhatsApp Desktop"
            }),
        );

        let payload = json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": pid,
                "activity": Value::Object(activity)
            },
            "nonce": format!("wf-{pid}-set")
        });

        if let Err(err) = write_frame(active.handle, OP_FRAME, &payload.to_string()) {
            *guard = None;
            return Err(IpcError::Other(err));
        }

        // Non-blocking peek/drain up to 120ms so synchronous Discord IPC rejection
        // (or broken pipe / OP_CLOSE) is detected immediately instead of silently ignored.
        match drain_available_frames(active.handle, Duration::from_millis(120)) {
            Ok(()) => Ok(PresenceOutcome::ready()),
            Err(err) => {
                *guard = None;
                Err(err)
            }
        }
    }
}

enum IpcError {
    Coded { status: &'static str, message: String },
    Other(anyhow::Error),
}

impl From<anyhow::Error> for IpcError {
    fn from(err: anyhow::Error) -> Self {
        Self::Other(err)
    }
}

pub fn encode_frame(opcode: u32, json_body: &str) -> Vec<u8> {
    let body = json_body.as_bytes();
    let mut out = Vec::with_capacity(8 + body.len());
    out.extend_from_slice(&opcode.to_le_bytes());
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(body);
    out
}

pub fn parse_ipc_frame_response(
    opcode: u32,
    payload: &Value,
) -> std::result::Result<(), (&'static str, String)> {
    let top_code = payload.get("code").and_then(Value::as_i64);
    let data_code = payload
        .get("data")
        .and_then(|d| d.get("code"))
        .and_then(Value::as_i64);
    let err_code = top_code.or(data_code);
    let err_msg = payload
        .get("message")
        .and_then(Value::as_str)
        .or_else(|| {
            payload
                .get("data")
                .and_then(|d| d.get("message"))
                .and_then(Value::as_str)
        })
        .unwrap_or("Discord rejected the Rich Presence request")
        .to_string();

    if opcode == OP_CLOSE {
        let status = if err_code == Some(4000) {
            "invalid-client-id"
        } else {
            "not-running"
        };
        return Err((status, err_msg));
    }

    let is_error_evt = payload.get("evt").and_then(Value::as_str) == Some("ERROR")
        || payload.get("cmd").and_then(Value::as_str) == Some("ERROR");
    if is_error_evt || err_code.is_some() {
        let status = if err_code == Some(4000) {
            "invalid-client-id"
        } else {
            "error"
        };
        return Err((status, err_msg));
    }

    Ok(())
}

fn write_frame(handle: HANDLE, opcode: u32, json_body: &str) -> Result<()> {
    let frame = encode_frame(opcode, json_body);
    let mut written = 0u32;
    unsafe { WriteFile(handle, Some(&frame), Some(&mut written), None) }
        .context("failed to write Discord IPC frame")?;
    if written as usize != frame.len() {
        bail!("incomplete Discord IPC frame write");
    }
    Ok(())
}

fn pipe_is_alive(handle: HANDLE) -> bool {
    let mut avail = 0u32;
    unsafe { PeekNamedPipe(handle, None, 0, None, Some(&mut avail), None) }.is_ok()
}

fn read_frame_with_timeout(
    handle: HANDLE,
    timeout: Duration,
) -> std::result::Result<Option<(u32, Value)>, IpcError> {
    let deadline = Instant::now() + timeout;
    loop {
        let mut avail = 0u32;
        if let Err(err) = unsafe { PeekNamedPipe(handle, None, 0, None, Some(&mut avail), None) } {
            return Err(IpcError::Coded {
                status: "not-running",
                message: format!("Discord IPC pipe disconnected ({err})"),
            });
        }
        if avail >= 8 {
            break;
        }
        if Instant::now() >= deadline {
            return Ok(None);
        }
        std::thread::sleep(Duration::from_millis(15));
    }

    let mut header = [0u8; 8];
    let mut read = 0u32;
    unsafe { ReadFile(handle, Some(&mut header), Some(&mut read), None) }
        .context("failed to read Discord IPC header")?;
    if read < 8 {
        return Err(anyhow::anyhow!("short Discord IPC header").into());
    }
    let opcode = u32::from_le_bytes(header[0..4].try_into().unwrap());
    let len = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
    if len == 0 || len > 1_048_576 {
        return Ok(Some((opcode, Value::Null)));
    }
    let mut buf = vec![0u8; len];
    let mut body_read = 0usize;
    while body_read < len {
        let mut chunk_read = 0u32;
        unsafe { ReadFile(handle, Some(&mut buf[body_read..]), Some(&mut chunk_read), None) }
            .context("failed to read Discord IPC payload")?;
        if chunk_read == 0 {
            return Err(anyhow::anyhow!("unexpected EOF reading Discord IPC payload").into());
        }
        body_read += chunk_read as usize;
    }
    let payload: Value = serde_json::from_slice(&buf).context("invalid Discord IPC JSON")?;
    Ok(Some((opcode, payload)))
}

fn drain_available_frames(handle: HANDLE, timeout: Duration) -> std::result::Result<(), IpcError> {
    let mut first = true;
    loop {
        let wait = if first {
            first = false;
            timeout
        } else {
            Duration::ZERO
        };
        let Some((opcode, payload)) = read_frame_with_timeout(handle, wait)? else {
            return Ok(());
        };
        if let Err((status, message)) = parse_ipc_frame_response(opcode, &payload) {
            return Err(IpcError::Coded { status, message });
        }
        let mut avail = 0u32;
        if unsafe { PeekNamedPipe(handle, None, 0, None, Some(&mut avail), None) }.is_err()
            || avail < 8
        {
            return Ok(());
        }
    }
}

fn connect_ipc(client_id: &str) -> std::result::Result<ActivePipe, IpcError> {
    for idx in 0..10 {
        let pipe_path = format!(r"\\.\pipe\discord-ipc-{idx}");
        let wide: Vec<u16> = Path::new(&pipe_path)
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let handle = unsafe {
            CreateFileW(
                PCWSTR(wide.as_ptr()),
                0xC000_0000, // GENERIC_READ | GENERIC_WRITE
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
        };
        let Ok(handle) = handle else { continue };
        if handle == INVALID_HANDLE_VALUE {
            continue;
        }
        let mut pipe = ActivePipe {
            handle,
            client_id: client_id.to_string(),
        };
        let handshake = json!({ "v": 1, "client_id": client_id }).to_string();
        if write_frame(pipe.handle, OP_HANDSHAKE, &handshake).is_ok() {
            match read_frame_with_timeout(pipe.handle, Duration::from_millis(1500)) {
                Ok(Some((opcode, payload))) => {
                    if let Err((status, message)) = parse_ipc_frame_response(opcode, &payload) {
                        drop(pipe);
                        if status == "invalid-client-id" {
                            return Err(IpcError::Coded { status, message });
                        }
                        continue;
                    }
                    return Ok(pipe);
                }
                Ok(None) => {}
                Err(IpcError::Coded { status, message }) if status == "invalid-client-id" => {
                    drop(pipe);
                    return Err(IpcError::Coded { status, message });
                }
                Err(_) => {}
            }
        }
        if pipe.handle != INVALID_HANDLE_VALUE {
            unsafe {
                let _ = CloseHandle(pipe.handle);
            }
            pipe.handle = INVALID_HANDLE_VALUE;
        }
    }
    Err(IpcError::Coded {
        status: "not-running",
        message: "Discord desktop app is not running or IPC pipe unavailable.".into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_discord_ipc_frame_with_little_endian_header() {
        let frame = encode_frame(OP_HANDSHAKE, r#"{"v":1}"#);
        assert_eq!(&frame[0..4], &0u32.to_le_bytes());
        assert_eq!(&frame[4..8], &7u32.to_le_bytes());
        assert_eq!(&frame[8..], br#"{"v":1}"#);
    }

    #[test]
    fn detects_op_close_and_error_frames() {
        let close_bad_id = parse_ipc_frame_response(
            OP_CLOSE,
            &json!({ "code": 4000, "message": "Invalid Client ID" }),
        );
        assert_eq!(
            close_bad_id,
            Err(("invalid-client-id", "Invalid Client ID".to_string()))
        );

        let err_frame = parse_ipc_frame_response(
            OP_FRAME,
            &json!({ "cmd": "SET_ACTIVITY", "evt": "ERROR", "data": { "code": 5000, "message": "Bad payload" } }),
        );
        assert_eq!(err_frame, Err(("error", "Bad payload".to_string())));

        let ready = parse_ipc_frame_response(
            OP_FRAME,
            &json!({ "cmd": "DISPATCH", "evt": "READY", "data": {} }),
        );
        assert!(ready.is_ok());
    }

    #[test]
    fn resolves_custom_or_build_time_discord_client_id() {
        assert_eq!(resolve_client_id("  123456789012345678  ").as_deref(), Some("123456789012345678"));
        // Reads from kb/ops/discord-app-id during local workspace builds without hardcoding the ID in source.
        if option_env!("WF_DISCORD_APP_ID").is_none() {
            let resolved = resolve_client_id("");
            let kb_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../kb/ops/discord-app-id");
            if let Ok(raw) = std::fs::read_to_string(kb_path) {
                let expected = raw.trim();
                assert!((17..=22).contains(&expected.len()));
                assert_eq!(resolved.as_deref(), Some(expected));
            }
        }
    }

    #[test]
    #[ignore = "requires running local Discord Desktop client"]
    fn live_discord_ipc_handshake_and_set_activity() {
        let client = DiscordPresenceClient::new();
        let set_outcome = client.apply_with_status(&PresenceCommand {
            req_id: Some(1),
            action: "set".to_string(),
            client_id: String::new(),
            details: Some("On WhatsApp Desktop".to_string()),
            state: Some("Connected via WhatsForge".to_string()),
            start_timestamp: Some(1),
        });
        assert!(set_outcome.ok, "expected live Discord READY/SET_ACTIVITY success, got: {set_outcome:?}");
        assert_eq!(set_outcome.status, "ready");

        let clear_outcome = client.apply_with_status(&PresenceCommand {
            req_id: Some(2),
            action: "clear".to_string(),
            client_id: String::new(),
            details: None,
            state: None,
            start_timestamp: None,
        });
        assert!(clear_outcome.ok, "expected live clear success, got: {clear_outcome:?}");
        assert_eq!(clear_outcome.status, "cleared");
    }
}
