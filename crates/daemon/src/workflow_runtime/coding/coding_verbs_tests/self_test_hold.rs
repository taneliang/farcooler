//! A landing check that fails only its own self-tests holds the group and says so (ov-2220). No ticket goes back
//! to build.
use super::*;

#[tokio::test]
async fn a_landing_check_failing_only_its_own_self_tests_holds_the_group_and_returns_no_ticket() {
    let (_dir, mut runtime) = lander("gate-self-tests").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    let (_fixture, svc, _repo) = crate::test_support::fixture().await;
    let watcher = crate::watch::Watcher::new(svc);
    crate::engine_stuck::listen(&watcher);
    let mut events = watcher.subscribe();
    command(&runtime, Command::Queue { item: "one".into() });
    let state = until(&mut runtime, |s| s.items.values().any(|i| i.self_test_wait().is_some())).await;
    let id = group_id(&state);
    let group = &state.items[&id];
    assert!(group.self_test_wait().unwrap().contains("failed again on a rerun, log /l"), "{:?}", group.failure);
    assert_eq!(state.items["one"].phase, Phase::Joined);
    assert_eq!(outbox(&runtime, StageKind::Push), 0);
    // An open Needs You re-reads only when told, both when the hold appears and when a Retry clears it.
    assert!(needs_you_moved(&mut events).await, "the hold was not announced");
    command(&runtime, Command::Retry { item: id });
    assert!(needs_you_moved(&mut events).await, "the cleared hold was not announced");
}

/// True when a `NeedsYouChanged` arrives. It reads until the list has been quiet, so the next call hears only
/// what was sent after this one.
async fn needs_you_moved(events: &mut tokio::sync::broadcast::Receiver<farcooler_protocol::v1::Event>) -> bool {
    use farcooler_protocol::v1::event::Payload;
    let mut moved = false;
    while let Ok(Ok(event)) = tokio::time::timeout(std::time::Duration::from_secs(2), events.recv()).await {
        moved |= matches!(event.payload, Some(Payload::NeedsYouChanged(_)));
    }
    moved
}
