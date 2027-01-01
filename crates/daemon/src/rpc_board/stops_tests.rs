//! ov-2244: `task ask`, sent as the CLI sends it, passes a stop on to the owner. Here, not beside Needs you's own
//! tests, because it goes through the composition layer's board requests.

use std::sync::Arc;
use std::time::SystemTime;

use farcooler_protocol::v1::{self as pb, NeedsYouKind};
use farcooler_store::models::{Actor, NoteKind};
use serde_json::json;
use uuid::Uuid;

use crate::needs_you::run_tests::runner;
use crate::needs_you::stops::OWNERS_AFTER_MS;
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

/// Look for the orchestrator's news now, and a minute on, when what may have passed by itself is news too.
fn look_for_news(svc: &Service, watcher: &Watcher, workspace: Uuid) {
    let state = svc.store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    for later in [0, 60_000] { watcher.tell_standing(workspace, &state, None, crate::watch::now_millis() + later).unwrap(); }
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

/// A landing group has no card: its stop is held as a card's is and told on a member's card. A question the
/// orchestrator asks about it is an item of its own, at once.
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
    look_for_news(&svc, &watcher, workspace);

    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    assert_eq!(watcher.needs_you_count().await, Some(0));
    let told: Vec<String> = svc.store.notes_for(members[0].id, None).unwrap().into_iter()
        .filter(|n| n.extra["message"]["to"] == "the orchestrator").map(|n| n.body).collect();
    assert_eq!(told.len(), 1);
    assert!(told[0].contains(&members[0].key) && told[0].contains(LOST), "{told:?}");

    let items = listed(&svc, &watcher, later(OWNERS_AFTER_MS + 60_000)).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].question, format!("Waiting 2 hours. {LOST}"));

    // A runner that restarts doesn't tell the orchestrator again.
    let restarted = Watcher::new(svc.clone());
    look_for_news(&svc, &restarted, workspace);
    assert_eq!(svc.store.notes_for(members[0].id, None).unwrap().iter().filter(|n| n.extra["message"]["to"] == "the orchestrator").count(), 1);
    let card = svc.store.create_task(workspace, "A landing stopped", Actor::Manager).unwrap();
    ask(&svc, &watcher, card.id, "The landing group-000 may or may not have pushed. Push again?").await;
    let items = listed(&svc, &watcher, SystemTime::now()).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind(), NeedsYouKind::Decision);
    assert!(items[0].question.starts_with("The landing group-000"), "{}", items[0].question);
    // The landing itself still comes after its two hours.
    assert_eq!(listed(&svc, &watcher, later(OWNERS_AFTER_MS + 60_000)).await.len(), 2);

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
    look_for_news(&svc, &watcher, workspace);

    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    assert_eq!(watcher.needs_you_count().await, Some(0));
    let told: Vec<String> = svc.store.notes_for(members[0].id, None).unwrap().into_iter()
        .filter(|n| n.extra["message"]["to"] == "the orchestrator").map(|n| n.body).collect();
    assert_eq!(told.len(), 1);
    assert!(told[0].contains("`workflow retry group-000`"), "{told:?}");

    let items = listed(&svc, &watcher, later(OWNERS_AFTER_MS + 60_000)).await;
    assert_eq!(items.len(), 1);
    let lead = format!("Waiting 2 hours. {}", farcooler_workflow::SELF_TEST_WAIT);
    assert!(items[0].question.starts_with(&lead), "{}", items[0].question);
}
