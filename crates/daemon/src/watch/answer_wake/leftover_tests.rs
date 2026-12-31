//! ov-2235 on the stand-in; on the real claude, `leftover_live_tests`.

use super::super::leftover::{Out, SAID_AFTER_MS};
use super::super::over::Over;
use super::compose_tests::idle_claude;
use super::tell_tests::refused_with;
use super::*;

/// A queued notice pasted and still waiting for its Enter is no leftover:
/// neither a tick nor a person's message takes it out.
#[tokio::test]
async fn a_paste_waiting_for_its_enter_is_left_alone() {
    let b = board().await;
    let (orchestrator, si) = notice_pasted_into_a_hookless_orchestrator(&b, "STAND_IN_DRAFT=1").await;
    assert_eq!(b.svc.store.box_pastes().unwrap().len(), 1, "not kept");
    b.watcher.pump_leftovers().await;
    let _typing = b.watcher.typing(orchestrator.id).await;
    assert_eq!(b.watcher.take_out(&orchestrator).await, super::super::leftover::Out::Later);
    assert!(!si.log().contains("CLEARROW"), "{}", si.log());
    assert_eq!(b.svc.store.box_pastes().unwrap().len(), 1, "forgotten while it waits");
}

/// A sent message keeps nothing to take out later.
#[tokio::test]
async fn a_message_that_went_in_is_forgotten() {
    let b = board().await;
    let (agent, si) = idle_claude(&b).await;
    let _hook = super::compose_tests::hook_on_submit(&b, &si);
    b.watcher.compose_into(agent.id, "hello", &[]).await.expect("sent");
    assert!(b.svc.store.box_pastes().unwrap().is_empty());
}

/// A message refused or held behind a dialog doesn't make an older leftover
/// a person's draft: it's still known, and taken out once the dialog goes.
#[tokio::test]
async fn a_refused_message_forgets_no_older_leftover() {
    let b = board().await;
    let agent = b.agent("Agent 2", "claude").await;
    let si = b.stand_in_with(&agent, "claude", "claude", "STAND_IN_DRAFT=1").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    let Ok(proven) = b.watcher.proven_tui(&agent).await else { panic!("the box is empty") };
    let left = "The owner approved ov-2009";
    b.watcher.keep_paste(&agent, &proven, crate::watch::now_millis(), 0, &[left.to_string()], None).expect("kept");
    si.show(&format!("draft:{left}")).await;
    b.screen_with(agent.id, left).await;
    si.show("menu").await;
    b.screen_with(agent.id, "Do you want to create").await;
    let _ = b.watcher.compose_into(agent.id, "what is next?", &[]).await;
    assert_eq!(b.svc.store.box_pastes().unwrap().len(), 1, "forgotten");
    if let Some(hold) = b.svc.store.first_compose_hold(agent.id).unwrap() {
        b.svc.store.drop_compose_hold(hold.id).unwrap();
    }
    si.show("idle").await;
    b.screen_with(agent.id, left).await;
    let _typing = b.watcher.typing(agent.id).await;
    assert_eq!(b.watcher.take_out(&agent).await, super::super::leftover::Out::Empty, "{}", si.log());
    assert!(si.log().contains("CLEARROW") && si.submitted().is_empty(), "{}", si.log());
    assert!(b.svc.store.words_put_aside(0).unwrap().is_empty(), "an approval of the runner's isn't a person's words");
}

const LEFT: &str = "The owner approved ov-2009.";

/// A claude whose box holds `LEFT`, the runner's own, and `theirs` typed
/// after it.
async fn left_beside(b: &Board, extra: &str, theirs: &str) -> (Terminal, StandIn) {
    let agent = b.agent("Agent 2", "claude").await;
    let si = b.stand_in_with(&agent, "claude", "claude", &format!("STAND_IN_DRAFT=1 {extra}")).await;
    b.doing(agent.id, AgentActivity::Idle).await;
    super::compose_tests::hooked(b);
    let Ok(proven) = b.watcher.proven_tui(&agent).await else { panic!("the box is empty") };
    b.watcher.keep_paste(&agent, &proven, crate::watch::now_millis(), 0, &[LEFT.to_string()], None).expect("kept");
    si.show(&format!("draft:{LEFT}{theirs}")).await;
    b.screen_with(agent.id, LEFT).await;
    (agent, si)
}

async fn over(b: &Board, pane: &Terminal, text: &str, over: Over) -> Result<Turn> {
    b.watcher.compose_marked_into(pane.id, text, &[], &[], Some(&[]), Some(&over)).await
}

/// A leftover put aside with a person's words, as only a stash can take a
/// box with the cursor moved back: once claude has brought both back it's
/// still the runner's, and never in the words offered as theirs. Neither the
/// message sent between, nor a tick long after, forgets it.
#[tokio::test]
async fn a_leftover_in_a_stash_comes_back_as_the_runners() {
    let b = board().await;
    let (agent, si) = left_beside(&b, "STAND_IN_CURSOR_BACK=4", " WORDS of mine").await;
    assert_eq!(refused_with(b.watcher.their_draft(agent.id).await.map(|_| Turn::Between)), "cursor");
    let _hook = super::compose_tests::hook_on_submit(&b, &si);
    over(&b, &agent, "what is next?", Over::Stash).await.expect("sent");
    b.screen_with(agent.id, LEFT).await;
    assert_eq!(si.submitted(), ["what is next?"]);
    assert_eq!(b.svc.store.box_pastes().unwrap().len(), 1, "forgotten by the send");
    {
        let _typing = b.watcher.typing(agent.id).await;
        assert_eq!(b.watcher.take_out(&agent).await, Out::Beside("WORDS of mine".into()));
    }

    // At the terminal, by the person's own ctrl+s: a tick finds the box empty.
    let runtime = Runtime { marks: None, ..b.svc.runtime() };
    runtime.send_bytes_hex(agent.id, "13").await.unwrap();
    b.screen_with(agent.id, "draft stashed").await;
    b.watcher.pump_leftovers_at(crate::watch::now_millis() + 61_000).await;
    assert_eq!(b.svc.store.box_pastes().unwrap().len(), 1, "forgotten in the stash");
    runtime.send_bytes_hex(agent.id, "13").await.unwrap();
    b.screen_with(agent.id, LEFT).await;
    {
        let _typing = b.watcher.typing(agent.id).await;
        assert_eq!(b.watcher.take_out(&agent).await, Out::Beside("WORDS of mine".into()));
    }

    // Out of the stash and dealt with, it's forgotten as any other.
    si.show("working-cleared").await;
    si.show("idle").await;
    for _ in 0..100 {
        b.watcher.pump_leftovers_at(crate::watch::now_millis() + 61_000).await;
        if b.svc.store.box_pastes().unwrap().is_empty() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("kept once the box emptied");
}

/// A leftover whose clear failed is still the runner's: refused with its own
/// word, never offered or sent as a person's, and out once a clear works.
#[tokio::test]
async fn a_leftover_that_cant_be_cleared_is_never_a_persons() {
    let b = board().await;
    let (agent, si) = left_beside(&b, "", "").await;
    let deaf = PathBuf::from(format!("{}.deaf", si.control.display()));
    std::fs::write(&deaf, "").unwrap();
    assert_eq!(refused_with(b.watcher.compose_into(agent.id, "what is next?", &[]).await), "leftover");
    assert_eq!(refused_with(b.watcher.their_draft(agent.id).await.map(|_| Turn::Between)), "leftover");
    assert_eq!(refused_with(over(&b, &agent, LEFT, Over::Words(LEFT.into())).await), "leftover");
    b.watcher.pump_leftovers_at(crate::watch::now_millis() + 61_000).await;
    assert_eq!(b.svc.store.box_pastes().unwrap().len(), 1, "forgotten");
    // Known through a restart, with only its start left there too.
    si.show("draft:The owner approved").await;
    b.watcher.forget_boxes_for_tests();
    assert_eq!(refused_with(b.watcher.their_draft(agent.id).await.map(|_| Turn::Between)), "leftover");

    std::fs::remove_file(&deaf).unwrap();
    b.watcher.age_boxes_for_tests(60_000);
    let _hook = super::compose_tests::hook_on_submit(&b, &si);
    b.watcher.compose_into(agent.id, "what is next?", &[]).await.expect("sent");
    assert_eq!(si.submitted(), ["what is next?"]);
    assert!(b.svc.store.box_pastes().unwrap().is_empty());
}

/// claude quit with its box holding a draft: the pane is a shell with no box
/// to be blocked. One read that shows no agent isn't that.
#[tokio::test]
async fn an_agent_that_left_blocks_nothing() {
    let b = board().await;
    let (agent, si) = idle_claude(&b).await;
    si.show("draft:half a thought").await;
    b.screen_with(agent.id, "half a thought").await;
    assert_eq!(refused_with(b.watcher.compose_into(agent.id, "what is next?", &[]).await), "draft");
    b.watcher.age_boxes_for_tests(SAID_AFTER_MS + 1);
    let (screen, now) = (b.svc.screen(agent.id).await.unwrap().0, crate::watch::now_millis());
    b.watcher.saw_box(agent.id, None, "", now);
    b.watcher.saw_box(agent.id, Some("claude"), &screen, now + 20_000);
    b.watcher.saw_box(agent.id, None, "$ ", now + 40_000);
    assert!(b.watcher.box_held(agent.id).is_some(), "one read with no agent ended it");
    b.watcher.saw_box(agent.id, None, "$ ", now + 70_000);
    assert_eq!(b.watcher.box_held(agent.id), None);
    assert!(b.svc.store.box_blocks().unwrap().is_empty(), "back after a restart");
}

/// A box that kept a message out for ten minutes says so on its terminal,
/// a runner restart between, until it empties; one that kept nothing out
/// never does.
#[tokio::test]
async fn a_box_that_keeps_messages_out_for_ten_minutes_is_said() {
    let b = board().await;
    let (agent, si) = idle_claude(&b).await;
    si.show("draft:half a thought").await;
    b.screen_with(agent.id, "half a thought").await;
    let read = async || {
        let screen = b.svc.screen(agent.id).await.unwrap().0;
        b.watcher.saw_box(agent.id, Some("claude"), &screen, crate::watch::now_millis());
    };
    read().await;
    b.watcher.age_boxes_for_tests(SAID_AFTER_MS + 1);
    assert_eq!(b.watcher.box_held(agent.id), None, "it kept nothing out");

    assert_eq!(refused_with(b.watcher.compose_into(agent.id, "what is next?", &[]).await), "draft");
    let held = b.watcher.box_held(agent.id).expect("said");
    assert!(held.refused_ms - held.since_ms >= SAID_AFTER_MS);
    b.watcher.forget_boxes_for_tests();
    b.watcher.load_boxes();
    assert_eq!(b.watcher.box_held(agent.id), Some(held), "forgotten by a restart");

    si.show("working-cleared").await;
    for _ in 0..100 {
        read().await;
        if b.watcher.box_held(agent.id).is_none() {
            assert!(b.svc.store.box_blocks().unwrap().is_empty());
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("still said once the box emptied");
}

/// One that can't be cleared stops the messages held for its pane too: the
/// next is refused with its word, never queued behind it for hours.
#[tokio::test]
async fn a_leftover_that_stops_the_line_refuses_the_next_message() {
    let b = board().await;
    let (agent, si) = left_beside(&b, "", "").await;
    std::fs::write(format!("{}.deaf", si.control.display()), "").unwrap();
    b.svc.store.hold_compose(agent.id, "first", &[], &[]).unwrap();
    assert_eq!(refused_with(b.watcher.compose_into(agent.id, "second", &[]).await), "leftover");
    let hold = b.svc.store.first_compose_hold(agent.id).unwrap().expect("still held");
    b.svc.store.drop_compose_hold(hold.id).unwrap();
    assert!(!b.svc.store.holds_compose(agent.id).unwrap(), "queued behind it");
    assert!(si.submitted().is_empty(), "{}", si.log());
}
