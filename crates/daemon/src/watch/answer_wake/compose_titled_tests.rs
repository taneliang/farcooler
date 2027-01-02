//! A long draft a person left in a named session's box (ov-2380): it has
//! scrolled, and claude writes the count of rows out of sight and the title
//! into one rule. Read as no box, a message from the app was refused as
//! `unfamiliar`, with nothing to do but try again. Now it's a draft like any
//! other (ov-2235): refused as `draft`, and put aside or left as the person
//! chooses. The stand-in draws that rule with `STAND_IN_TITLE`.

use super::compose_tests::hook_on_submit;
use super::over::Over;
use super::tell_tests::refused_with;
use super::*;

#[tokio::test]
async fn a_scrolled_titled_draft_can_be_put_aside_from_the_app() {
    let b = board().await;
    let agent = b.agent("Agent 2", "claude").await;
    // Seven rows of Bring Here's box in a pane 24 tall, and more words than
    // fit in them.
    b.svc.resize_terminal(agent.id, 80, 24).await.expect("resized");
    let si = b.stand_in_with(&agent, "claude", "claude", "STAND_IN_DRAFT=1 STAND_IN_TITLE='Paper lanterns'").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    super::compose_tests::hooked(&b);
    let theirs = (0..120).map(|i| format!("made-up word {i:03}")).collect::<Vec<_>>().join(" ");
    si.show(&format!("draft:{theirs}")).await;
    b.screen_with(agent.id, "↑ ").await;
    b.screen_with(agent.id, "Paper lanterns ─").await;

    let refused = b.watcher.compose_into(agent.id, "from the phone", &[]).await;
    assert_eq!(refused_with(refused), "draft");
    // Asked what it says: too much of it is out of sight to show.
    assert_eq!(refused_with(b.watcher.their_draft(agent.id).await.map(|_| Turn::Between)), "too_tall");
    assert!(si.submitted().is_empty(), "nothing was sent: {}", si.log());

    // The person's choice: put it aside, and send.
    let _hook = hook_on_submit(&b, &si);
    let sent = b.watcher.compose_marked_into(agent.id, "from the phone", &[], &[], Some(&[]), Some(&Over::Stash)).await;
    assert_eq!(sent.expect("sent"), Turn::Between);
    si.submits(1).await;
    assert_eq!(si.submitted(), ["from the phone"], "{}", si.log());
    // claude brought the draft back, whole and unsent.
    b.screen_with(agent.id, "made-up word 119").await;
}
