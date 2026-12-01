//! Native Windows Named Pipe client (`\\.\pipe\discord-ipc-0..9`) for Discord Rich Presence.
//!
//! Connects directly from the WhatsForge tray loader so the page never attempts
//! external IPC or exposes private chat identifiers beyond what the user opted into.

use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::sync::Mutex;

use anyhow::{bail, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE,
    OPEN_EXISTING,
};

const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
const OP_CLOSE: u32 = 2;

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PresenceCommand {
    pub action: String,
    pub client_id: String,
    pub details: Option<String>,
    pub state: Option<String>,
    pub start_timestamp: Option<u64>,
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

    pub fn apply(&self, cmd: &PresenceCommand) {
        if let Err(err) = self.try_apply(cmd) {
            crate::log::info("discord", format!("presence skipped: {err:#}"));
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

    fn try_apply(&self, cmd: &PresenceCommand) -> Result<()> {
        if cmd.client_id.trim().is_empty() {
            return Ok(());
        }
        if cmd.action == "clear" {
            self.clear();
            return Ok(());
        }

        let mut guard = self.pipe.lock().unwrap();
        let needs_reconnect = guard
            .as_ref()
            .is_none_or(|p| p.client_id != cmd.client_id);
        if needs_reconnect {
            *guard = None;
            let connected = connect_ipc(&cmd.client_id)?;
            *guard = Some(connected);
        }

        let Some(active) = guard.as_mut() else {
            return Ok(());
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
            return Err(err);
        }
        // Drain best-effort response so the named pipe buffer never stalls.
        let _ = read_frame_nonblocking(active.handle);
        Ok(())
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

fn read_frame_nonblocking(handle: HANDLE) -> Result<Value> {
    let mut header = [0u8; 8];
    let mut read = 0u32;
    unsafe { ReadFile(handle, Some(&mut header), Some(&mut read), None) }
        .context("failed to read Discord IPC header")?;
    if read < 8 {
        bail!("short Discord IPC header");
    }
    let len = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
    if len == 0 || len > 1_048_576 {
        return Ok(Value::Null);
    }
    let mut buf = vec![0u8; len];
    let mut body_read = 0u32;
    unsafe { ReadFile(handle, Some(&mut buf), Some(&mut body_read), None) }
        .context("failed to read Discord IPC payload")?;
    serde_json::from_slice(&buf[..body_read as usize]).context("invalid Discord IPC JSON")
}

fn connect_ipc(client_id: &str) -> Result<ActivePipe> {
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
        if write_frame(pipe.handle, OP_HANDSHAKE, &handshake).is_ok()
            && read_frame_nonblocking(pipe.handle).is_ok()
        {
            return Ok(pipe);
        }
        if pipe.handle != INVALID_HANDLE_VALUE {
            unsafe {
                let _ = CloseHandle(pipe.handle);
            }
            pipe.handle = INVALID_HANDLE_VALUE;
        }
    }
    bail!("Discord is not running or IPC pipe unavailable")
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
}
