//! Agent hooks → app. The agent runs `rift hook <harness>` with the hook JSON on stdin; that process
//! forwards it, tagged with the tab id, to the Rift instance named in RIFT_PIPE: a named pipe on Windows,
//! a Unix socket elsewhere. One message per connection, handled in arrival order.

use std::io::{Read, Write};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::AsyncReadExt;

use crate::pty::TabId;
use crate::transport;

#[derive(Debug, Serialize, Deserialize)]
pub struct HookMessage {
    pub tab: TabId,
    pub harness: String,
    pub payload: Value,
}

/// Entry point of `rift hook <harness>`. Never fails loudly: a broken hook must not disturb the agent.
pub fn run_client(harness: &str) {
    if let Some(payload) = read_stdin() {
        forward(harness, payload);
    }
}

/// Entry point of `rift status <harness>`, the agent's status line: prints the usage line (inside Rift or
/// not) and forwards the payload to the tab.
pub fn run_status(harness: &str) {
    let Some(payload) = read_stdin() else {
        return;
    };
    if let Some(usage) = crate::agents::parse_usage(harness, &payload) {
        println!("{}", usage.line());
    }
    forward(harness, payload);
}

fn read_stdin() -> Option<Value> {
    let mut stdin = String::new();
    let _ = std::io::stdin()
        .take(MAX_MESSAGE)
        .read_to_string(&mut stdin);
    serde_json::from_str(&stdin).ok()
}

fn forward(harness: &str, payload: Value) {
    let Ok((tab, pipe)) = transport::endpoint() else {
        return; // agent not running inside Rift
    };
    let _ = send(
        &pipe,
        &HookMessage {
            tab,
            harness: harness.into(),
            payload,
        },
    );
}

fn send(pipe: &str, msg: &HookMessage) -> std::io::Result<()> {
    let line = serde_json::to_vec(msg)?;
    transport::connect_retry(pipe, 20)?.write_all(&line)
}

/// Accepts hook connections forever, one message per connection, handled in arrival order
/// (a `Stop` must never be applied before the `PostToolUse` that preceded it).
/// The most a client may send: more is cut (and then fails to parse), so none can fill the memory.
pub const MAX_MESSAGE: u64 = 4 << 20;

pub async fn serve(name: String, on_message: impl Fn(HookMessage)) -> std::io::Result<()> {
    let mut listener = transport::Listener::bind(&name)?;
    loop {
        let mut conn = transport::accept(&mut listener, "hook").await;
        let mut buf = Vec::new();
        // A hook writes one line and closes at once: a client that hangs is dropped.
        let read = tokio::time::timeout(
            Duration::from_secs(2),
            (&mut conn).take(MAX_MESSAGE).read_to_end(&mut buf),
        )
        .await;
        if matches!(read, Ok(Ok(_)))
            && let Ok(msg) = serde_json::from_slice(&buf)
        {
            on_message(msg);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::sync::mpsc;

    #[tokio::test(flavor = "multi_thread")]
    async fn messages_reach_the_server() {
        let name = format!("rift-test-{}", std::process::id());
        let (tx, mut rx) = mpsc::unbounded_channel();
        tokio::spawn(serve(name.clone(), move |m| {
            let _ = tx.send(m);
        }));
        tokio::time::sleep(Duration::from_millis(100)).await;

        for tab in [7, 8] {
            let name = name.clone();
            tokio::task::spawn_blocking(move || {
                let msg = HookMessage {
                    tab,
                    harness: "claude".into(),
                    payload: json!({ "session_id": "s" }),
                };
                send(&name, &msg).unwrap();
            })
            .await
            .unwrap();
        }
        let mut tabs = Vec::new();
        for _ in 0..2 {
            let m = tokio::time::timeout(Duration::from_secs(5), rx.recv())
                .await
                .unwrap()
                .unwrap();
            assert_eq!(m.harness, "claude");
            assert_eq!(m.payload["session_id"], "s");
            tabs.push(m.tab);
        }
        assert_eq!(tabs, [7, 8], "messages must arrive in send order");
    }

    /// A client that connects and never closes is dropped after a moment: the hooks behind it still arrive.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_stuck_client_does_not_block_the_others() {
        let name = format!("rift-test-stuck-{}", std::process::id());
        let (tx, mut rx) = mpsc::unbounded_channel();
        tokio::spawn(serve(name.clone(), move |m| {
            let _ = tx.send(m);
        }));
        tokio::time::sleep(Duration::from_millis(100)).await;
        let stuck = transport::connect(&name).unwrap(); // open, never written to nor closed
        let n = name.clone();
        tokio::task::spawn_blocking(move || {
            let msg = HookMessage {
                tab: 9,
                harness: "claude".into(),
                payload: json!({}),
            };
            send(&n, &msg).unwrap();
        })
        .await
        .unwrap();
        let m = tokio::time::timeout(Duration::from_secs(5), rx.recv())
            .await
            .expect("the message behind a stuck client never arrived")
            .unwrap();
        assert_eq!(m.tab, 9);
        drop(stuck);
    }

    #[test]
    fn send_fails_fast_without_server() {
        let msg = HookMessage {
            tab: 1,
            harness: "claude".into(),
            payload: json!({}),
        };
        assert!(send("rift-test-nobody-listens", &msg).is_err());
    }
}
