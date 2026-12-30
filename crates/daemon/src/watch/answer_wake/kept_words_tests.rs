//! ov-2235: a person's message the runner pasted or held and then gave up on
//! is out of the box's way, and its words are kept whole.

use super::super::super::super::leftover::Out;
use super::super::super::super::over::Over;
use super::super::super::tell_tests::refused_with;
use super::*;

/// Tick until `agent`'s box is empty and nothing is kept for it.
async fn ticked_out(b: &Board, agent: &Terminal) {
    for _ in 0..150 {
        b.watcher.pump_leftovers().await;
        let screen = b.svc.screen(agent.id).await.unwrap().0;
        if b.svc.store.box_pastes().unwrap().is_empty() && farcooler_core::composer::read("claude", &screen) == farcooler_core::composer::Composer::Empty {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("still in the box: {}", b.svc.screen(agent.id).await.unwrap().0);
}

fn aside(b: &Board) -> Vec<String> {
    b.svc.store.words_put_aside(0).unwrap().into_iter().map(|a| a.text).collect()
}

/// The conversation says `words` whole, once: now, and in one opened after a
/// restart.
fn said_whole(b: &Board, agent: &Terminal, words: &str) {
    let whole = || not_sent(agent.id).iter().filter(|said| said.contains(words)).count();
    assert_eq!(whole(), 1, "{:?}", not_sent(agent.id));
    crate::session_projectors::global().forget_terminal(agent.id);
    b.watcher.forget_boxes_for_tests();
    b.watcher.load_boxes();
    rows_open(b, agent.id);
    assert_eq!(whole(), 1, "after a restart: {:?}", not_sent(agent.id));
}

/// Answered Queued, so the app has cleared its composer, and then given up
/// for a Stop, or a dialog answered No or Esc: a tick takes the message out,
/// and the owner can still read all of it.
#[tokio::test]
async fn a_long_message_given_up_and_taken_out_is_kept_whole() {
    for end in ["stop", "32", "1b"] {
        let b = board().await;
        let agent = b.agent("Agent 2", "claude").await;
        let si = b.stand_in_with(&agent, "claude", "claude", "STAND_IN_DRAFT=1").await;
        b.doing(agent.id, AgentActivity::Idle).await;
        b.svc.hooks().asks().heard(SESSION, false);
        let clock = turns(&b, &si);
        rows_open(&b, agent.id);
        let shower = si.clone();
        *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("working")));
        assert_eq!(compose_promptly(&b, &agent, OWNER).await.expect("queued"), Turn::During);
        wait_tick(&b, &clock, agent.id, POLL).await;
        if end == "stop" {
            b.watcher.press(agent.id, Key::Interrupt).await.expect("stopped");
        } else {
            si.show("menu").await;
            wait_tick(&b, &clock, agent.id, POLL).await;
            typed_marked(&b, &agent, end).await;
            super::super::logs(&si, "MODE idle\n").await;
        }
        run_until(&clock, SLOW, || "over".into(), || b.svc.store.compose_waits().unwrap().is_empty()).await;
        assert!(not_sent(agent.id).iter().any(|n| n.contains("the runner is taking it back out of Claude’s box")), "{end}: {:?}", not_sent(agent.id));
        ticked_out(&b, &agent).await;
        assert!(si.log().contains("CLEARROW") && si.submitted().is_empty(), "{end}: {}", si.log());
        assert_eq!(aside(&b), [OWNER], "{end}");
        said_whole(&b, &agent, OWNER);
    }
}

/// A person's draft sent at their word, but only held, behind a message held
/// before it: given up later, all of it is still there to read.
#[tokio::test]
async fn a_draft_sent_but_only_held_is_kept_when_the_hold_is_given_up() {
    let b = board().await;
    let agent = b.agent("Agent 2", "claude").await;
    let si = b.stand_in_with(&agent, "claude", "claude", "STAND_IN_DRAFT=1").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    let clock = turns(&b, &si);
    rows_open(&b, agent.id);
    let draft = OWNER[..120].trim();
    si.show(&format!("draft:{draft}")).await;
    b.screen_with(agent.id, "I think these").await;
    let first = b.svc.store.hold_compose(agent.id, "first", &[], &[]).unwrap();
    let sent = b.watcher.compose_marked_into(agent.id, draft, &[], &[], Some(&[]), Some(&Over::Words(draft.into()))).await;
    assert!(matches!(sent, Ok(Turn::During)), "{sent:?}");
    assert!(aside(&b).is_empty(), "nothing is given up yet");
    // As a restart leaves a hold it was typing.
    b.svc.store.drop_compose_hold(first.id).unwrap();
    let hold = b.svc.store.first_compose_hold(agent.id).unwrap().expect("held");
    b.svc.store.claim_compose_hold(hold.id, true).unwrap();
    run_until(&clock, RETRY, || "given up".into(), || !b.svc.store.holds_compose(agent.id).unwrap()).await;
    assert!(si.submitted().is_empty(), "{}", si.log());
    assert_eq!(aside(&b), [draft]);
    until(|| "said".into(), || !not_sent(agent.id).is_empty()).await;
    said_whole(&b, &agent, draft);
}

const LINES: &str = "one\ntwo\nthree\nfour\nfive";

/// A message claude draws as a placeholder, a key typed in the terminal
/// before the box showed it: refused, and still known for the runner's.
async fn left_collapsed(b: &Board) -> (Terminal, StandIn) {
    let agent = b.agent("Agent 2", "claude").await;
    let si = b.stand_in_with(&agent, "claude", "claude", "STAND_IN_DRAFT=1").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    super::super::super::compose_tests::hooked(b);
    si.show("slow").await;
    let typing = async {
        super::super::logs(&si, "PASTE one").await;
        crate::runtime::mark_input(b.svc.root_dir(), agent.id);
    };
    let (sent, ()) = tokio::join!(b.watcher.compose_into(agent.id, LINES, &[]), typing);
    assert_eq!(refused_with(sent), "paste_left");
    b.screen_with(agent.id, "[Pasted text #1 +4 lines]").await;
    si.show("idle").await;
    (agent, si)
}

/// It's taken out, and never keeps the next message out.
#[tokio::test]
async fn a_collapsed_paste_a_key_interrupted_is_still_the_runners() {
    let b = board().await;
    let (agent, si) = left_collapsed(&b).await;
    ticked_out(&b, &agent).await;
    assert_eq!(aside(&b), [LINES]);
    let _hook = hook_on_submit(&b, &si);
    b.watcher.compose_into(agent.id, "what is next?", &[]).await.expect("sent");
    assert_eq!(si.submitted(), ["what is next?"]);
}

/// A person's own paste beside it, of as many lines, stays theirs.
#[tokio::test]
async fn a_persons_paste_beside_it_is_theirs() {
    let b = board().await;
    let (agent, si) = left_collapsed(&b).await;
    crate::runtime::Runtime { marks: None, ..b.svc.runtime() }.paste_text(agent.id, "claude", LINES).await.unwrap();
    b.screen_with(agent.id, "[Pasted text #2 +4 lines]").await;
    b.watcher.pump_leftovers().await;
    let _typing = b.watcher.typing(agent.id).await;
    assert_eq!(b.watcher.take_out(&agent).await, Out::Beside("[Pasted text #2 +4 lines]".into()));
    assert!(!si.log().contains("CLEARROW"), "{}", si.log());
}
