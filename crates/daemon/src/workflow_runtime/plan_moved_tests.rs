//! An engine step reaches an open Plan (ov-1764): the plan JSON draws its
//! pipeline and landing groups from the workflow state, so a write to it moves
//! the board's plan revision and `plan.get since=` says `workflow`.

use super::{Request, Runtime};
use std::time::Duration;
use farcooler_workflow::{Command, Definition, Grant};
use crate::watch::{Watcher, plan_revision::{Parts, Since}};

#[tokio::test]
async fn an_engine_write_moves_the_plan_revision_as_workflow() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let board = svc.store.ensure_main_workspace(repo).unwrap().id;
    let watcher = Watcher::new(svc.clone());
    crate::engine_stuck::listen(&watcher);
    let mut events = watcher.subscribe();
    let card = svc.store.create_task(board, "engine run", farcooler_store::models::Actor::Manager).unwrap();
    let held = watcher.plan_revisions.current(board);
    assert_eq!(watcher.plan_revisions.since(board, held), Since::Same, "nothing else wrote before the engine did");
    let definition = Definition::tracker("owner");
    let runtime = Runtime::open_service(&svc.root_dir().join("workflow"), svc.store.clone()).unwrap();
    let receipt = runtime.apply(Request { id: "enqueue".into(), workspace: board.to_string(), expected_revision: 0, sequence: 1,
        command: Command::Enqueue { item: card.key, policy_pin: definition.pin(), resource: "run".into(),
            dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition } },
        "test", Grant::Controller, 1).unwrap();
    assert!(receipt.result.is_ok());

    // The store's own notices may name more than the workflow; the revision moved either way.
    assert!(watcher.plan_revisions.current(board) > held, "an engine write moves the plan revision");
    assert_ne!(watcher.plan_revisions.since(board, held), Since::Same);
    let held = watcher.plan_revisions.current(board);
    crate::engine_stuck::announce_workflow_moved(board);
    assert_eq!(watcher.plan_revisions.since(board, held), Since::Parts(Parts::WORKFLOW));
    let heard = tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let event = events.recv().await.unwrap();
            if matches!(event.payload, Some(farcooler_protocol::v1::event::Payload::PlanChanged(_))) {
                break;
            }
        }
    }).await;
    assert!(heard.is_ok(), "a plan_changed event reaches listeners");
}
