//! A send after the runner restarted under a running claude, on a tmux
//! that can't report bracketed paste (ov-1908): the daemon follows the pane
//! from then on, and claude wrote `ESC[?2004h` only as it started, so the
//! stream never says. On the board and tmux server of `tests`, forced to
//! the below-3.7 path so they run the same on any tmux.

use super::compose_tests::{hook_on_submit, idle_claude};
use super::*;

/// claude 2.1.352's screen with a `Bash` call running, captured with
/// `capture-pane -e`: its spinner, its empty box, `esc to interrupt`.
const MID_TURN: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../core/captures/claude-2.1.352-working-bash-tool-120x40-e.txt");

/// Following pipes the pane through the daemon binary, which `--lib`
/// doesn't build. A full run does, and CI's must not skip.
fn no_fanout() -> bool {
    if crate::runtime::fanout_binary().is_some() {
        return false;
    }
    assert!(std::env::var_os("CI").is_none(), "no farcoolerd beside the test binary");
    eprintln!("SKIP: no farcoolerd (`--lib` builds none)");
    true
}

/// `agent`'s stand-in showing `mode`, followed only from after it started,
/// as a restarted daemon finds a running claude.
async fn restarted_daemon(b: &Board, agent: &Terminal, si: &StandIn, mode: &str, env: &str) {
    si.show(mode).await;
    let dir = b.dir.path().join(format!("si-{}", agent.id.simple()));
    let q = |p: &std::path::Path| format!("'{}'", p.display());
    let command = format!(
        "env {env} CLAUDE_CONFIG_DIR={} {} {} claude {} {}",
        q(&dir.join("config")),
        q(&dir.join("claude")),
        q(&dir.join("stand_in.pl")),
        q(&si.control),
        q(&si.log)
    );
    let starts = si.log().matches("START ").count();
    b.run_unfollowed(agent, &command).await;
    for _ in 0..750 {
        if si.log().matches("START ").count() > starts {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    b.screen_with(agent.id, if mode == "trust" { "esc to interrupt" } else { "stand-in" }).await;
    // Drops the record about the program before, as the gate's read does.
    b.svc.streamed_bracketed_paste(agent.id).await;
    assert!(b.sample_until_followed(agent.id).await, "followed again");
    assert_eq!(b.svc.streamed_bracketed_paste(agent.id).await, None, "the stream has said nothing");
}

/// The real mid-turn screen through the gate that refused the owner's
/// message as `unproven`: claude's box reads empty, the turn reads as
/// running, and the box proves bracketed paste.
#[tokio::test]
async fn a_real_mid_turn_screen_is_takeable_after_a_restart() {
    if no_fanout() {
        return;
    }
    let b = board().await;
    b.svc.assume_tmux_cannot_report_paste_mode();
    let agent = b.agent("Agent 2", "claude").await;
    let env = format!("STAND_IN_TRUST='{MID_TURN}'");
    let si = b.stand_in_with(&agent, "claude", "claude", &env).await;
    restarted_daemon(&b, &agent, &si, "trust", &env).await;
    b.doing(agent.id, AgentActivity::Working).await;
    let proven = b.watcher.proven_tui(&agent).await.unwrap_or_else(|held| panic!("held: {}", held.now()));
    assert_eq!((proven.preset, proven.turn), ("claude", Turn::During));
}

/// The owner's case end to end: sent mid-turn after a restart, answered
/// Queued, typed into the box once the turn ends.
#[tokio::test]
async fn a_message_sent_mid_turn_after_a_restart_is_queued_then_typed() {
    if no_fanout() {
        return;
    }
    let b = board().await;
    b.svc.assume_tmux_cannot_report_paste_mode();
    let (agent, si) = idle_claude(&b).await;
    restarted_daemon(&b, &agent, &si, "working", "").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let _hook = hook_on_submit(&b, &si);
    let turn = b.watcher.compose_into(agent.id, "one\ntwo", &[]).await.expect("accepted");
    assert_eq!(turn, Turn::During);
    si.show("idle").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    si.submits(1).await;
    assert_eq!(si.submitted(), ["one\\ntwo"], "{}", si.log());
}

/// A screen that doesn't read mid-turn holds the message, which is typed at
/// the next box that does.
#[tokio::test]
async fn an_unreadable_box_mid_turn_holds_the_message() {
    let b = board().await;
    let (agent, si) = idle_claude(&b).await;
    si.show("picker").await;
    b.screen_with(agent.id, "Select model").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let _hook = hook_on_submit(&b, &si);
    let turn = super::FAKE_FRONT.scope("claude", b.watcher.compose_into(agent.id, "hello", &[])).await;
    assert_eq!(turn.expect("held"), Turn::During);
    assert!(b.svc.store.holds_compose(agent.id).unwrap());
    si.show("idle").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    si.submits(1).await;
    assert_eq!(si.submitted(), ["hello"], "{}", si.log());
}
