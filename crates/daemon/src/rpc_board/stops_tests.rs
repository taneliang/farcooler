//! ov-2244: `task ask`, sent as the CLI sends it, passes a stop on to the owner. Here, not beside Needs you's own
//! tests, because it goes through the composition layer's board requests.

use std::sync::Arc;
use std::time::SystemTime;

use farcooler_protocol::v1::{self as pb, NeedsYouKind};
use farcooler_store::models::{Actor, NoteKind};
use serde_json::json;
use uuid::Uuid;

use crate::needs_you::run_tests::runner;
use crate::needs_you::stops::{ACT_WITHIN_MS, NOBODY_ACTED};
use crate::needs_you::stops_tests::{later, listed, orchestrator, stopped};
use crate::service::Service;
use crate::watch::Watcher;

/// A board request as `task ask` sends it.
async fn call(svc: &Arc<Service>, watcher: &Arc<Watcher>, method: &str, payload: pb::request::Payload) -> pb::result::Value {
    let peer = farcooler_transport::Peer { client_id: None, scope: pb::Scope::Control };
    let req = pb::Request { method: method.into(), payload: Some(payload), ..Default::default() };
    let caller = (Some(std::process::id() as i32), &std::sync::OnceLock::new());
    crate::rpc_board::dispatch(svc, watcher, &peer, caller, req).await.unwrap_or_else(|e| panic!("{method}: {e:?}"))
}

/// `task ask`: the question, then the move to needs decision, each as the CLI sends it.
async fn ask(svc: &Arc<Service>, watcher: &Arc<Watcher>, task: Uuid, body: &str) {
    let id: bytes::Bytes = task.as_bytes().to_vec().into();
    let note = pb::TaskNoteAppend { task_id: id.clone(), kind: pb::TaskNoteKind::Question as i32, body: body.into(),
        extra_json: json!({ "decider": "owner", "options": ["Drop it", "Keep it"] }).to_string(), actor: "manager".into(),
        ..Default::default() };
    call(svc, watcher, "task.note", pb::request::Payload::TaskNoteAppend(note)).await;
    let to = pb::TaskSetStatus { task_id: id, status: pb::TaskStatus::NeedsDecision as i32, actor: "manager".into() };
    call(svc, watcher, "task.set_status", pb::request::Payload::TaskSetStatus(to)).await;
}

/// `task ask` on a run's stopped card, which the engine owns and nobody may move.
#[tokio::test]
async fn task_ask_passes_a_runs_stop_on() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let task = stopped(&svc, workspace);
    assert!(svc.store.task_is_engine_owned(task.id).unwrap());
    ask(&svc, &watcher, task.id, "Drop the drill-in, or keep it?").await;
    let items = listed(&svc, &watcher, SystemTime::now()).await;
    assert_eq!(items.len(), 1);
    assert!(items[0].question.starts_with("Drop the drill-in, or keep it?"), "{}", items[0].question);
}

/// A landing group has no card: its stop is held as a card's is, told on a member's card, and passed on by asking on
/// a card that names it.
#[tokio::test]
async fn a_stopped_landing_is_the_orchestrators_first() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_uncertain};
    const LOST: &str = "The push lost its session without a receipt.";
    let (_dir, svc, workspace) = runner().await;
    let pane = orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let members = seed_landing_groups(&svc.store, workspace, 1);
    seed_landing_uncertain(&svc.store, workspace, "group-000", LOST, crate::watch::now_millis());
    watcher.tell_landings_changed(workspace);
    watcher.tell_landings_changed(workspace);

    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    assert_eq!(watcher.needs_you_count().await, Some(0));
    let told: Vec<String> = svc.store.notes_for(members[0].id, None).unwrap().into_iter()
        .filter(|n| n.extra["message"]["to"] == "the orchestrator").map(|n| n.body).collect();
    assert_eq!(told.len(), 1);
    assert!(told[0].contains("group-000") && told[0].contains(LOST), "{told:?}");

    let items = listed(&svc, &watcher, later(ACT_WITHIN_MS + 60_000)).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].question, format!("{NOBODY_ACTED}{LOST}"));

    // Passed on: the owner has the orchestrator's words, and only those, however long it takes.
    let card = svc.store.create_task(workspace, "A landing stopped", Actor::Manager).unwrap();
    ask(&svc, &watcher, card.id, "The landing group-000 may or may not have pushed. Push again?").await;
    let items = listed(&svc, &watcher, later(ACT_WITHIN_MS + 60_000)).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind(), NeedsYouKind::Decision);
    assert!(items[0].question.starts_with("The landing group-000"), "{}", items[0].question);

    // With no orchestrator it is the owner's at once.
    svc.store.add_note(card.id, NoteKind::Answer, Actor::User, "Keep it", json!({})).unwrap();
    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    svc.stop_terminal(pane).await.expect("stopped");
    let items = listed(&svc, &watcher, SystemTime::now()).await;
    assert_eq!(items.iter().map(|i| i.question.as_str()).collect::<Vec<_>>(), [LOST]);
}

/// A landing held for its check's own self-test is a stopped landing too: the orchestrator's to retry first.
#[tokio::test]
async fn a_landing_held_for_the_checks_self_test_is_the_orchestrators_first() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_self_test_hold};
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let members = seed_landing_groups(&svc.store, workspace, 1);
    seed_landing_self_test_hold(&svc.store, workspace, "group-000", crate::watch::now_millis());
    watcher.tell_landings_changed(workspace);
    watcher.tell_landings_changed(workspace);

    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    assert_eq!(watcher.needs_you_count().await, Some(0));
    let told: Vec<String> = svc.store.notes_for(members[0].id, None).unwrap().into_iter()
        .filter(|n| n.extra["message"]["to"] == "the orchestrator").map(|n| n.body).collect();
    assert_eq!(told.len(), 1);
    assert!(told[0].contains("`workflow retry group-000`"), "{told:?}");

    let items = listed(&svc, &watcher, later(ACT_WITHIN_MS + 60_000)).await;
    assert_eq!(items.len(), 1);
    let lead = format!("{NOBODY_ACTED}{}", farcooler_workflow::SELF_TEST_WAIT);
    assert!(items[0].question.starts_with(&lead), "{}", items[0].question);

    let card = svc.store.create_task(workspace, "A landing is held", Actor::Manager).unwrap();
    ask(&svc, &watcher, card.id, "The check for group-000 fails its own test. Skip the landing?").await;
    let items = listed(&svc, &watcher, later(ACT_WITHIN_MS + 60_000)).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind(), NeedsYouKind::Decision);
    assert!(items[0].question.starts_with("The check for group-000"), "{}", items[0].question);
}

/// A finding takes an overdue stop back from the owner, so the list is said to have moved at once.
#[tokio::test]
async fn an_orchestrators_note_on_a_waiting_card_is_announced() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let task = stopped(&svc, workspace);
    // Past what stopping it announced.
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    let mut events = watcher.subscribe();
    let note = pb::TaskNoteAppend { task_id: task.id.as_bytes().to_vec().into(), kind: pb::TaskNoteKind::Finding as i32,
        body: "Looking at it".into(), actor: "manager".into(), ..Default::default() };
    call(&svc, &watcher, "task.note", pb::request::Payload::TaskNoteAppend(note)).await;
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    assert!(std::iter::from_fn(|| events.try_recv().ok())
        .any(|e| matches!(e.payload, Some(pb::event::Payload::NeedsYouChanged(_)))));
}
