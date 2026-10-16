//! Just enough Chrome DevTools Protocol to install a document_start script.
//!
//! No HTTP client dependency: the only endpoint is `/json/list` on 127.0.0.1,
//! and pulling in reqwest would mean a TLS stack for a plaintext loopback
//! request — which on Windows has historically meant vendored OpenSSL and a
//! native Perl in the build.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;

#[derive(Debug, Clone, Deserialize)]
pub struct Target {
    #[serde(rename = "type", default)]
    pub kind: String,
    #[serde(default)]
    pub url: String,
    #[serde(rename = "webSocketDebuggerUrl", default)]
    pub ws_url: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancelled_calls_release_pending_requests() {
        let (outgoing, mut queue) = mpsc::unbounded_channel();
        let session = Arc::new(Session {
            outgoing,
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            event_handlers: Mutex::new(Vec::new()),
        });
        let calling = session.clone();
        let task = tokio::spawn(async move { calling.call("Runtime.evaluate", json!({})).await });
        queue.recv().await.unwrap();
        assert_eq!(session.pending.lock().unwrap().len(), 1);
        task.abort();
        let _ = task.await;
        assert!(session.pending.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn dropping_a_session_closes_its_socket() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(socket).await.unwrap();
            assert!(matches!(socket.next().await, Some(Ok(Message::Close(_)))));
        });
        let (session, reader) = Session::open(&format!("ws://{address}")).await.unwrap();
        let weak = Arc::downgrade(&session);
        drop(session);
        assert!(weak.upgrade().is_none());
        tokio::time::timeout(Duration::from_secs(2), server).await.unwrap().unwrap();
        tokio::time::timeout(Duration::from_secs(2), reader).await.unwrap().unwrap();
    }
}

async fn get(port: u16, path: &str) -> Result<String> {
    let mut stream = tokio::time::timeout(
        Duration::from_secs(3),
        TcpStream::connect(("127.0.0.1", port)),
    )
    .await
    .map_err(|_| anyhow!("the debugging port did not answer"))?
    // No port number in the message: this string reaches the log file, and the
    // log must stay safe to paste into a bug report.
    .context("could not reach the debugging port")?;

    // The DevTools HTTP endpoint rejects Host headers that look like names, as
    // DNS-rebinding protection. The literal address is required.
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await?;

    // Read to Content-Length rather than to EOF: DevTools ignores our
    // `Connection: close` and holds the socket open, so read_to_end would just
    // sit there until the timeout and report a healthy port as a broken one.
    let mut raw = Vec::with_capacity(8192);
    let mut chunk = [0u8; 4096];
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let read = tokio::time::timeout_at(deadline, stream.read(&mut chunk))
            .await
            .map_err(|_| anyhow!("the debugging port stopped responding"))??;
        if read == 0 {
            break; // server closed
        }
        raw.extend_from_slice(&chunk[..read]);
        if complete(&raw) {
            break;
        }
    }

    let text = String::from_utf8_lossy(&raw).into_owned();
    let (head, body) = text
        .split_once("\r\n\r\n")
        .ok_or_else(|| anyhow!("malformed response from the debugging port"))?;

    if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        return Ok(unchunk(body));
    }
    Ok(body.to_string())
}

/// Whether `raw` holds a whole HTTP response: headers, then either the promised
/// Content-Length or a chunked terminator.
fn complete(raw: &[u8]) -> bool {
    let Some(split) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return false;
    };
    let head = String::from_utf8_lossy(&raw[..split]).to_ascii_lowercase();
    let body_len = raw.len() - (split + 4);

    if let Some(line) = head.lines().find(|l| l.starts_with("content-length:")) {
        if let Ok(expected) = line["content-length:".len()..].trim().parse::<usize>() {
            return body_len >= expected;
        }
    }
    if head.contains("transfer-encoding: chunked") {
        return raw.ends_with(b"0\r\n\r\n");
    }
    false
}

fn unchunk(body: &str) -> String {
    let mut out = String::new();
    let mut rest = body;
    loop {
        let Some((size, tail)) = rest.split_once("\r\n") else { break };
        let Ok(size) = usize::from_str_radix(size.trim(), 16) else { break };
        if size == 0 || tail.len() < size {
            out.push_str(&tail[..size.min(tail.len())]);
            break;
        }
        out.push_str(&tail[..size]);
        rest = tail[size..].trim_start_matches("\r\n");
    }
    out
}

pub async fn targets(port: u16) -> Result<Vec<Target>> {
    let body = get(port, "/json/list").await?;
    serde_json::from_str(&body).context("the debugging port returned something unexpected")
}

pub type EventHandler = Arc<dyn Fn(&str, &Value) + Send + Sync + 'static>;

/// One debugger connection. Calls are awaited by id; selected events can be
/// observed by the loader without turning the CDP socket into a second UI.
pub struct Session {
    outgoing: mpsc::UnboundedSender<String>,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    event_handlers: Mutex<Vec<EventHandler>>,
}

struct PendingCall<'a> {
    session: &'a Session,
    id: u64,
}

impl Drop for PendingCall<'_> {
    fn drop(&mut self) {
        self.session.pending.lock().unwrap().remove(&self.id);
    }
}

impl Session {
    /// Returns the session and a handle that completes when the socket closes —
    /// which is the signal to reconnect.
    pub async fn open(ws_url: &str) -> Result<(std::sync::Arc<Session>, JoinHandle<()>)> {
        let (stream, _) = tokio::time::timeout(
            Duration::from_secs(10),
            tokio_tungstenite::connect_async(ws_url),
        )
        .await
        .map_err(|_| anyhow!("the debugger socket did not open in time"))?
        .context("could not open the debugger socket")?;

        let (mut sink, mut source) = stream.split();
        let (outgoing, mut queue) = mpsc::unbounded_channel::<String>();

        let session = std::sync::Arc::new(Session {
            outgoing,
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            event_handlers: Mutex::new(Vec::new()),
        });

        let writer = tokio::spawn(async move {
            while let Some(text) = queue.recv().await {
                if sink.send(Message::Text(text)).await.is_err() {
                    break;
                }
            }
            let _ = sink.close().await;
        });

        let reading = Arc::downgrade(&session);
        let reader = tokio::spawn(async move {
            while let Some(message) = source.next().await {
                match message {
                    Ok(Message::Text(text)) => {
                        let Some(session) = reading.upgrade() else { break };
                        session.route(&text);
                    }
                    Ok(Message::Close(_)) | Err(_) => break,
                    _ => {}
                }
            }
            // Fail everything still waiting so callers stop hanging.
            if let Some(session) = reading.upgrade() {
                session.pending.lock().unwrap().clear();
                session.event_handlers.lock().unwrap().clear();
            }
            writer.abort();
        });

        Ok((session, reader))
    }

    fn route(&self, text: &str) {
        let Ok(value) = serde_json::from_str::<Value>(text) else { return };
        if let Some(method) = value.get("method").and_then(Value::as_str) {
            let handlers = self.event_handlers.lock().unwrap().clone();
            for handler in handlers {
                handler(method, &value);
            }
            return;
        }
        let Some(id) = value.get("id").and_then(Value::as_u64) else { return };
        if let Some(waiting) = self.pending.lock().unwrap().remove(&id) {
            let _ = waiting.send(value);
        }
    }

    pub fn on_event(&self, handler: impl Fn(&str, &Value) + Send + Sync + 'static) {
        self.event_handlers.lock().unwrap().push(Arc::new(handler));
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        // Covers timeout, a cancelled future, and a failed socket send as well
        // as an ordinary response. None should retain a pending request.
        let _pending = PendingCall { session: self, id };

        let payload = json!({ "id": id, "method": method, "params": params }).to_string();
        self.outgoing
            .send(payload)
            .map_err(|_| anyhow!("the debugger socket is gone"))?;

        let reply = tokio::time::timeout(Duration::from_secs(30), rx)
            .await
            .map_err(|_| anyhow!("{method} did not answer"))?
            .map_err(|_| anyhow!("the debugger socket closed during {method}"))?;

        if let Some(error) = reply.get("error") {
            let message = error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown error");
            bail!("{method} failed: {message}");
        }
        Ok(reply.get("result").cloned().unwrap_or(Value::Null))
    }

    /// Evaluates an expression and returns its value.
    pub async fn evaluate(&self, expression: &str) -> Result<Value> {
        let result = self
            .call(
                "Runtime.evaluate",
                json!({
                    "expression": expression,
                    "returnByValue": true,
                    "awaitPromise": true,
                    // WhatsApp's CSP has no unsafe-eval. The debugger may opt out;
                    // page script cannot, which is why core never builds code from
                    // text at runtime.
                    "allowUnsafeEvalBlockedByCSP": true
                }),
            )
            .await?;

        if let Some(details) = result.get("exceptionDetails") {
            let text = details
                .get("exception")
                .and_then(|e| e.get("description"))
                .and_then(Value::as_str)
                .or_else(|| details.get("text").and_then(Value::as_str))
                .unwrap_or("evaluation failed");
            bail!("{text}");
        }
        Ok(result
            .get("result")
            .and_then(|r| r.get("value"))
            .cloned()
            .unwrap_or(Value::Null))
    }
}
