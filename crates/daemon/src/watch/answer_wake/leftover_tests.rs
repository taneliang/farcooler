//! ov-2235 on the stand-in; on the real claude, `leftover_live_tests`.

use super::super::leftover::SAID_AFTER_MS;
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
