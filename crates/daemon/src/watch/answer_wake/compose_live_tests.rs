//! A composer's message typed into the real `claude` (ov-1739), read where
//! it matters: in the request claude sends its model. The `terminal.compose`
//! a web client sends goes through `Rpc`, the gate, tmux and claude's own
//! box. The model is a stand-in on this machine (`ANTHROPIC_BASE_URL`), and
//! claude gets a scratch config and a made-up key, so nothing is paid for.
//!
//! Below tmux 3.7 the daemon follows the pane through `farcoolerd`, so build
//! it first, or the test fails with "never followed the pane".
//!
//! ```text
//! cargo build -p farcooler-daemon --bin farcoolerd
//! FARCOOLER_LIVE_AGENTS=1 cargo test -p farcooler-daemon --lib compose_live -- --ignored --nocapture
//! ```

use std::sync::Mutex;

use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::route_tests::pid_in;
use super::*;

#[path = "../../../../../test/live_agents.rs"]
mod live;

const KEY: &str = "sk-ant-farcooler-stand-in-0123456789abcdefghij";

/// The Messages API, as far as one short turn needs it: every request body
/// kept, each answered "ok".
async fn model() -> (u16, Arc<Mutex<Vec<serde_json::Value>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let asked: Arc<Mutex<Vec<serde_json::Value>>> = Arc::default();
    let kept = asked.clone();
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            tokio::spawn(serve(socket, kept.clone()));
        }
    });
    (port, asked)
}

async fn serve(mut socket: tokio::net::TcpStream, asked: Arc<Mutex<Vec<serde_json::Value>>>) {
    let mut buffer = Vec::new();
    loop {
        let head = loop {
            if let Some(at) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                break at + 4;
            }
            if socket.read_buf(&mut buffer).await.unwrap_or(0) == 0 {
                return;
            }
        };
        let headers = String::from_utf8_lossy(&buffer[..head]).to_lowercase();
        let length: usize = headers.lines().find_map(|l| l.strip_prefix("content-length:")).and_then(|v| v.trim().parse().ok()).unwrap_or(0);
        while buffer.len() < head + length {
            if socket.read_buf(&mut buffer).await.unwrap_or(0) == 0 {
                return;
            }
        }
        let body: serde_json::Value = serde_json::from_slice(&buffer[head..head + length]).unwrap_or_default();
        buffer.drain(..head + length);
        let messages = headers.starts_with("post /v1/messages") && !headers.starts_with("post /v1/messages/count_tokens");
        let (kind, answer) = if messages && body["stream"] == true {
            ("text/event-stream", events())
        } else {
            let content = serde_json::json!([{"type": "text", "text": "ok"}]);
            let mut said = message(content);
            said["input_tokens"] = 1.into();
            ("application/json", said.to_string())
        };
        if messages {
            asked.lock().unwrap().push(body);
        }
        let reply = format!("HTTP/1.1 200 OK\r\ncontent-type: {kind}\r\ncontent-length: {}\r\n\r\n{answer}", answer.len());
        if socket.write_all(reply.as_bytes()).await.is_err() {
            return;
        }
    }
}

fn message(content: serde_json::Value) -> serde_json::Value {
    serde_json::json!({"id": "msg_1", "type": "message", "role": "assistant", "model": "claude-haiku-4-5",
        "content": content, "stop_reason": "end_turn", "stop_sequence": null,
        "usage": {"input_tokens": 1, "output_tokens": 1}})
}

fn events() -> String {
    use serde_json::json;
    let mut start = message(json!([]));
    start["stop_reason"] = serde_json::Value::Null;
    [
        ("message_start", json!({"type": "message_start", "message": start})),
        ("content_block_start", json!({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}})),
        ("content_block_delta", json!({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "ok"}})),
        ("content_block_stop", json!({"type": "content_block_stop", "index": 0})),
        ("message_delta", json!({"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": null}, "usage": {"output_tokens": 1}})),
        ("message_stop", json!({"type": "message_stop"})),
    ]
    .iter()
    .map(|(name, data)| format!("event: {name}\ndata: {data}\n\n"))
    .collect()
}

/// The text of the last user message that holds `marker` in a turn's own
/// request (one with tools: claude also asks for a session title).
fn received(asked: &Mutex<Vec<serde_json::Value>>, marker: &str) -> Option<String> {
    let asked = asked.lock().unwrap();
    asked.iter().rev().filter(|body| body["tools"].as_array().is_some_and(|t| !t.is_empty())).flat_map(|body| body["messages"].as_array().into_iter().flatten().rev()).filter(|m| m["role"] == "user").find_map(|m| {
        let content = &m["content"];
        let texts: Vec<&str> = match content.as_str() {
            Some(text) => vec![text],
            None => content.as_array().into_iter().flatten().filter_map(|b| b["text"].as_str()).collect(),
        };
        texts.into_iter().find(|t| t.contains(marker)).map(str::to_string)
    })
}

/// The `terminal.compose` the web client sends (`Session::compose_marked`).
fn compose(pane: &Terminal, text: &str, pasted: &[&str]) -> pb::Request {
    let blocks = vec![pb::AgentPromptBlock { content: Some(pb::agent_prompt_block::Content::Text(text.into())) }];
    pb::Request {
        method: "terminal.compose".into(),
        target_resource_id: Some(crate::wire::id_bytes(pane.id)),
        payload: Some(pb::request::Payload::AgentPrompt(pb::AgentPrompt {
            terminal_id: crate::wire::id_bytes(pane.id),
            blocks,
            hold_behind_dialog: false,
            pastes: Some(pb::ComposerPastes { text: pasted.iter().map(|p| p.to_string()).collect() }), over_draft: None,
        })),
        ..Default::default()
    }
}

/// The real claude in `pane`, idle at an empty box, its hooks heard as the
/// daemon would hear them.
async fn start(b: &Board, pane: &Terminal, port: u16) {
    let (session, heard) = launch(b, pane, port).await;
    let asks = b.svc.hooks().asks().clone();
    asks.heard(&session, false);
    asks.turn_bounded(&session);
    tokio::spawn(async move {
        let mut seen = 0;
        loop {
            let said = std::fs::read_to_string(&heard).unwrap_or_default();
            let lines: Vec<&str> = said.lines().filter(|l| !l.is_empty()).collect();
            for (n, line) in lines.iter().enumerate().skip(seen) {
                let Ok(payload) = serde_json::from_str::<serde_json::Value>(line) else { break };
                asks.prompted(&session, payload["prompt"].as_str().unwrap_or_default(), Some(&format!("turn-{n}")));
                seen = n + 1;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });
    idle(b, pane).await;
}

/// The real claude in `pane`, up: its session, and the file its
/// `UserPromptSubmit` hook writes, which the daemon hears nothing of.
async fn launch(b: &Board, pane: &Terminal, port: u16) -> (String, PathBuf) {
    let claude = live::installed("claude");
    let config = b.dir.path().join("claude-config");
    let home = b.dir.path().join("claude-home");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    let cwd = std::fs::canonicalize(&b.lane.worktree_path).unwrap().display().to_string();
    let state = serde_json::json!({
        "hasCompletedOnboarding": true, "theme": "dark",
        "customApiKeyResponses": {"approved": [&KEY[KEY.len() - 20..]], "rejected": []},
        "projects": {cwd: {"hasTrustDialogAccepted": true, "hasCompletedProjectOnboarding": true}},
    });
    std::fs::write(config.join(".claude.json"), state.to_string()).unwrap();
    // claude's own `UserPromptSubmit` payload, one line each.
    let heard = b.dir.path().join("prompts.jsonl");
    let hook = format!("{{ cat; echo; }} >> '{}'", heard.display());
    let settings = serde_json::json!({"hooks": {"UserPromptSubmit": [{"hooks": [{"type": "command", "command": hook}]}]}});
    std::fs::write(config.join("settings.json"), settings.to_string()).unwrap();
    // A clean environment: nothing of a claude or an API key around the test.
    // The sleep lets the daemon follow the pane before claude sets bracketing.
    let command = format!(
        "sleep 3; exec env -i HOME='{}' PATH='{}' TERM=\"$TERM\" LANG=C.UTF-8 CLAUDE_CONFIG_DIR='{}' \
         ANTHROPIC_BASE_URL=http://127.0.0.1:{port} ANTHROPIC_API_KEY={KEY} CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
         DISABLE_AUTOUPDATER=1 '{}' --model claude-haiku-4-5",
        home.display(),
        std::env::var("PATH").unwrap(),
        config.display(),
        claude.display(),
    );
    b.run_in(pane, &command).await;

    let pid = pid_in(b, pane, "claude").await;
    let registry = config.join("sessions").join(format!("{pid}.json"));
    let mut session = None;
    for _ in 0..600 {
        session = std::fs::read_to_string(&registry)
            .ok()
            .and_then(|r| serde_json::from_str::<serde_json::Value>(&r).ok())
            .and_then(|r| Some(r["sessionId"].as_str()?.to_string()));
        if session.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let screen = b.svc.screen(pane.id).await.unwrap().0;
    let session = session.unwrap_or_else(|| panic!("claude registered no session: {screen}"));
    (session, heard)
}

/// Wait for claude to be between turns at an empty box, as the watcher reads.
async fn idle(b: &Board, pane: &Terminal) {
    for _ in 0..300 {
        b.watcher.sample().await;
        let screen = b.svc.screen(pane.id).await.unwrap().0;
        let empty = farcooler_core::composer::read("claude", &screen) == farcooler_core::composer::Composer::Empty;
        if empty && b.watcher.activity(pane.id).await.0 == AgentActivity::Idle {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("claude never read idle: {}", b.svc.screen(pane.id).await.unwrap().0);
}

/// Send as the web client does, a person's call with no local process, and
/// give what the model received that holds `marker`.
async fn sent(b: &Board, pane: &Terminal, asked: &Mutex<Vec<serde_json::Value>>, marker: &str, text: &str, pasted: &[&str]) -> String {
    use farcooler_transport::Handler as _;
    let peer = farcooler_transport::Peer { client_id: None, scope: pb::Scope::HostAdmin };
    let web = crate::rpc::RpcFactory::new(b.svc.clone(), b.watcher.clone(), Arc::new(tokio::sync::Notify::new()), peer);
    let outcome = web.handle(compose(pane, text, pasted)).await.outcome;
    let screen = b.svc.screen(pane.id).await.unwrap().0;
    assert!(matches!(outcome, Some(pb::response::Outcome::Result(_))), "{marker}: {outcome:?}\n{screen}");
    for _ in 0..300 {
        if let Some(got) = received(asked, marker) {
            idle(b, pane).await;
            return got;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("{marker} never reached the model: {}", b.svc.screen(pane.id).await.unwrap().0);
}

/// 1,500 characters and more in several paragraphs, typed: the model gets
/// exactly them, unmarked. A paste among typed words: marked as one, the
/// words around it not.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "starts the real claude against a stand-in model; run with FARCOOLER_LIVE_AGENTS=1 and --ignored"]
async fn compose_live_typed_arrives_as_typed_and_a_paste_as_a_paste() {
    if !live::enabled("compose_live_typed_arrives_as_typed_and_a_paste_as_a_paste") {
        return;
    }
    // The daemon's own lines, so a refusal says which read-back refused it.
    let _ = tracing_subscriber::fmt().with_test_writer().with_ansi(false).try_init();
    let b = board().await;
    let (port, asked) = model().await;
    let pane = b.agent("Agent 2", "claude").await;
    start(&b, &pane, port).await;

    let paragraph = "The composer should send what I typed as typed input, and nothing else. ";
    let typed = (1..=5).map(|i| format!("TYPED paragraph {i}. {}", paragraph.repeat(5).trim_end())).collect::<Vec<_>>().join("\n\n");
    assert!(typed.len() >= 1500, "{}", typed.len());
    let got = sent(&b, &pane, &asked, "TYPED paragraph", &typed, &[]).await;
    println!("typed, {} characters, as the model got it:\n{got}\n", typed.len());
    assert_eq!(got, typed);

    let log = (1..=40).map(|i| format!("PASTEDLOG line {i}: error, the build failed")).collect::<Vec<_>>().join("\n");
    let mixed = format!("MIXED look at this:\n{log}\nand tell me why.");
    let got = sent(&b, &pane, &asked, "MIXED look", &mixed, &[&log]).await;
    println!("a paste among typed words, as the model got it:\n{got}\n");
    let (before, rest) = got.split_once("<pasted_content id=").expect("the paste arrives as a paste");
    let (inside, after) = rest.split_once("</pasted_content id=").expect("closed");
    assert_eq!(got.matches("<pasted_content id=").count(), 1, "{got}");
    assert!(inside.contains(&log), "{inside}");
    assert!(before.contains("MIXED look at this:") && !before.contains("PASTEDLOG"), "{before}");
    assert!(after.contains("and tell me why.") && !after.contains("PASTEDLOG"), "{after}");
}

/// ov-1718: the real claude as a workspace's orchestrator, at its first empty
/// box and never heard from by a hook, takes a tell.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "starts the real claude against a stand-in model; run with FARCOOLER_LIVE_AGENTS=1 and --ignored"]
async fn compose_live_a_tell_reaches_a_fresh_orchestrator() {
    if !live::enabled("compose_live_a_tell_reaches_a_fresh_orchestrator") {
        return;
    }
    let b = board().await;
    let (port, asked) = model().await;
    let pane = b.orchestrator().await;
    launch(&b, &pane, port).await;
    idle(&b, &pane).await;
    let told = b.watcher.tell_into(pane.id, "FRESH what is next?", super::route::Author::Person).await;
    assert_eq!(told.expect("told"), Turn::Between, "{}", b.svc.screen(pane.id).await.unwrap().0);
    for _ in 0..300 {
        if received(&asked, "FRESH").is_some() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("it never reached the model: {}", b.svc.screen(pane.id).await.unwrap().0);
}

#[path = "leftover_live_tests.rs"]
mod leftover_live_tests;
