//! ov-2204: a ticket a run has is on Needs you only when the run stops for a person. Real engine commands move the
//! cards, so these read the columns the engine itself writes.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::SystemTime;

use farcooler_protocol::v1::{NeedsYouItem, NeedsYouKind};
use farcooler_store::models::{Actor, Task, TaskStatus};
use farcooler_workflow::{Command, Definition, Evidence, Grant, Input, Outcome, StageKind};
use uuid::Uuid;

use crate::service::Service;
use crate::watch::Watcher;

pub(crate) async fn runner() -> (crate::test_support::ScratchDir, Arc<Service>, Uuid) {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    (dir, svc, workspace)
}

pub(crate) fn apply(svc: &Service, workspace: Uuid, id: &str, grant: Grant, command: Command) {
    let state = svc.store.workflow_state(&workspace.to_string()).unwrap();
    let revision = state.as_ref().map_or(0, |s| s.revision);
    let input = Input { schema: 1, id: id.into(), workspace: workspace.to_string(), expected_revision: revision,
        epoch: state.map_or(1, |s| s.epoch), source: "controller".into(), source_sequence: revision + 1,
        now_ms: 1000 + revision as i64, grant, landing_holds: Default::default(), busy_resources: BTreeSet::new(), command };
    svc.store.workflow_apply(&input).unwrap().result.unwrap();
}

/// A card with a run of `definition`.
pub(crate) fn run(svc: &Service, workspace: Uuid, title: &str, definition: Definition) -> Task {
    let task = svc.store.create_task(workspace, title, Actor::User).unwrap();
    let candidate = (definition.source.starts_with("tracker") || definition.is_ticket()).then(|| definition.pin());
    let command = Command::Enqueue { item: task.key.clone(), policy_pin: "policy-1".into(), resource: title.into(),
        dependencies: BTreeSet::new(), initial_candidate: candidate, definition };
    apply(svc, workspace, &format!("enqueue-{}", task.key), Grant::Controller, command);
    task
}

/// Pass the stage in flight, as the runtime would.
pub(crate) fn pass(svc: &Service, workspace: Uuid, task: &Task) {
    let state = svc.store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    let item = &state.items[&task.key];
    let effect = item.pending.clone().expect("a stage is in flight");
    let claim = svc.store.workflow_claim_effect(&state.workspace, &effect, "fixture", state.revision, state.epoch, 1000, 2000)
        .unwrap().unwrap();
    assert!(svc.store.workflow_admit_effect(&claim, 1001).unwrap());
    let evidence = Evidence { candidate: "candidate".into(), manifest: "manifest".into(), receipt: "receipt".into(),
        policy_pin: "policy-1".into() };
    let command = Command::Observe { item: task.key.clone(), effect: effect.clone(), run: item.run.clone(), fence: item.fence,
        outcome: Outcome::Passed(evidence) };
    let grant = Grant::Operation { effect, run: item.run.clone(), fence: item.fence };
    apply(svc, workspace, &format!("pass-{}-{}", task.key, state.revision), grant, command);
}

/// The stage kind `task`'s run is at.
pub(crate) fn at(svc: &Service, workspace: Uuid, task: &Task) -> StageKind {
    let state = svc.store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    let item = &state.items[&task.key];
    item.definition.stages[item.stage].kind.clone()
}

/// The list and the count every notice carries, which must be its length.
async fn listed(svc: &Arc<Service>, watcher: &Arc<Watcher>) -> Vec<NeedsYouItem> {
    let items = super::assemble(&super::gather(svc, watcher).await.unwrap(), SystemTime::now());
    assert_eq!(watcher.needs_you_count().await, Some(items.len() as u32));
    items
}

#[tokio::test]
async fn a_run_in_a_check_an_agents_review_or_a_landing_is_not_listed() {
    let (_dir, svc, workspace) = runner().await;
    let watcher = Watcher::new(svc.clone());
    let task = run(&svc, workspace, "built", Definition::coding());
    let mut seen = Vec::new();
    while svc.store.get_task(task.id).unwrap().status != TaskStatus::Done {
        let kind = at(&svc, workspace, &task);
        assert_eq!(listed(&svc, &watcher).await, [], "{kind:?}");
        seen.push(kind);
        pass(&svc, workspace, &task);
    }
    assert!(seen.iter().any(|k| matches!(k, StageKind::Check)), "{seen:?}");
    assert!(seen.iter().any(|k| matches!(k, StageKind::Review(_))), "{seen:?}");
    assert!(seen.iter().any(|k| matches!(k, StageKind::Land)), "{seen:?}");
}

#[tokio::test]
async fn a_run_waiting_for_a_person_is_listed_with_its_answers() {
    let (_dir, svc, workspace) = runner().await;
    let watcher = Watcher::new(svc.clone());
    let task = run(&svc, workspace, "gated", Definition::tracker("owner"));
    let items = listed(&svc, &watcher).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind(), NeedsYouKind::Decision);
    assert_eq!(items[0].task.as_ref().unwrap().key, task.key);
    let answers: Vec<&str> = items[0].actions.iter().map(|a| a.title.as_str()).collect();
    assert_eq!(answers, ["Approve", "Decline"]);
}

#[tokio::test]
async fn a_card_in_review_with_no_run_is_listed() {
    let (_dir, svc, workspace) = runner().await;
    let watcher = Watcher::new(svc.clone());
    let by_hand = svc.store.create_task(workspace, "by hand", Actor::User).unwrap();
    svc.store.set_task_status(by_hand.id, TaskStatus::InReview, Actor::Manager).unwrap();
    // A ticket the engine tracks at rest, put in review by the orchestrator.
    let tracked = run(&svc, workspace, "tracked", Definition::ticket());
    apply(&svc, workspace, "move", Grant::Controller, Command::Move { item: tracked.key.clone(), to: "review".into() });
    let mut keys: Vec<String> = listed(&svc, &watcher).await.into_iter().map(|i| {
        assert_eq!(i.kind(), NeedsYouKind::Review);
        i.task.unwrap().key
    }).collect();
    keys.sort();
    let mut expected = [by_hand.key, tracked.key];
    expected.sort();
    assert_eq!(keys, expected);
}
