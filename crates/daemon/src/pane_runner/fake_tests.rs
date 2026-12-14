//! The fake's hook channel (ov-1858): what the contract suite can't cover, since tmux has no such thing.
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
use uuid::Uuid;

use super::{Event, FakeRunner, Os};
use crate::pane_runner::{Open, PaneRunner};

fn open<'a>(dir: &'a Path, command: &'a str) -> Open<'a> {
    Open { worktree: Uuid::now_v7(), terminal: Uuid::now_v7(), title: "hooks", dir, command, held: true }
}

/// An agent that sends a hook at its start, says the answer, and sends a second once it has one.
fn agent() -> super::Program {
    Box::new(|event, os: &mut Os<'_>| match event {
        Event::Start => {
            os.hook(r#"{"event":"SessionStart"}"#);
            os.say("sent\n");
        }
        Event::Answer(reply) => {
            let reply = String::from_utf8_lossy(&reply).trim().to_owned();
            os.say(&format!("answered {reply}\n"));
            if reply == "first" { os.hook(r#"{"event":"Stop"}"#.as_bytes().to_vec()); } else { os.exit(0); }
        }
        _ => {}
    })
}

#[tokio::test]
async fn a_program_sends_hooks_without_waiting_and_hears_each_answer() {
    let dir = farcooler_core::scratch::dir("fake-hooks");
    let socket = dir.join("n.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let runner = Arc::new(FakeRunner::new());
    runner.program("agent", agent);
    let delivery = runner.deliver_hooks(socket.clone());
    let pane = runner.open(open(&dir, "agent")).await.unwrap();
    // The program went on past its hook before anyone read it.
    assert!(runner.screen(&pane).await.unwrap().contains("sent"));

    let mut heard = Vec::new();
    for reply in ["first", "second"] {
        let (stream, _) = listener.accept().await.unwrap();
        let mut stream = tokio::io::BufReader::new(stream);
        let mut line = String::new();
        stream.read_line(&mut line).await.unwrap();
        heard.push(line.trim().to_owned());
        stream.get_mut().write_all(format!("{reply}\n").as_bytes()).await.unwrap();
    }
    assert_eq!(heard, [r#"{"event":"SessionStart"}"#, r#"{"event":"Stop"}"#]);

    for _ in 0..500 {
        if runner.screen(&pane).await.unwrap().contains("answered second") { break; }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let screen = runner.screen(&pane).await.unwrap();
    assert!(screen.contains("answered first") && screen.contains("answered second"), "{screen}");
    delivery.abort();
}

#[tokio::test(start_paused = true)]
async fn a_hook_nobody_listens_for_is_answered_with_nothing() {
    let dir = farcooler_core::scratch::dir("fake-hooks-unheard");
    let runner = Arc::new(FakeRunner::new());
    runner.program("agent", agent);
    let delivery = runner.deliver_hooks(dir.join("nobody.sock"));
    let pane = runner.open(open(&dir, "agent")).await.unwrap();
    for _ in 0..500 {
        if runner.screen(&pane).await.unwrap().contains("answered") { break; }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let screen = runner.screen(&pane).await.unwrap();
    assert!(screen.lines().any(|line| line.trim_end() == "answered"), "{screen:?}");
    delivery.abort();
}

#[tokio::test(start_paused = true)]
async fn hooks_wait_on_the_channel_until_they_are_taken() {
    let dir = farcooler_core::scratch::dir("fake-hooks-taken");
    let runner = FakeRunner::new();
    runner.program("agent", agent);
    let pane = runner.open(open(&dir, "agent")).await.unwrap();
    let mut hooks = runner.hooks();
    let hook = hooks.try_recv().expect("the start's hook is on the channel");
    assert_eq!(hook.line, br#"{"event":"SessionStart"}"#);
    runner.answer(hook.pid, b"first\n".to_vec());
    assert!(runner.screen(&pane).await.unwrap().contains("answered first"));
    assert_eq!(hooks.try_recv().unwrap().line, br#"{"event":"Stop"}"#);
}
