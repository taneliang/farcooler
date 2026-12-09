//! `landing_changed` (ov-1765): told once per change, for landings still moving.

use farcooler_protocol::v1::{Event, LandingChanged, LandingStepProgress, event::Payload};
use farcooler_store::testing::seed_landing_groups;
use farcooler_workflow::{Archived, ArchivedGroup, Phase};
use tokio::sync::broadcast::Receiver;

use crate::watch::Watcher;

fn told(events: &mut Receiver<Event>) -> Vec<LandingChanged> {
    std::iter::from_fn(|| events.try_recv().ok())
        .filter_map(|e| match e.payload { Some(Payload::LandingChanged(l)) => Some(l), _ => None })
        .collect()
}

#[tokio::test]
async fn an_announce_tells_each_unfinished_landing_once_and_a_stage_move_tells_that_one() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let board = svc.store.ensure_main_workspace(repo).unwrap();
    let tasks = seed_landing_groups(&svc.store, board.id, 3);
    let ws = board.id.to_string();
    // group-002 landed: gone from live items, kept in the archive.
    let mut state = svc.store.workflow_state(&ws).unwrap().unwrap();
    let item = state.items.remove("group-002").unwrap();
    state.archive.insert("group-002".into(), Archived {
        start_load: None, last_run: None, history: Vec::new(), closed: None, phase: Phase::Done, candidate: item.candidate.clone(),
        group: Some(ArchivedGroup { name: "landing".into(), tickets: vec![tasks[2].key.clone()], pushed: item.candidate, since_ms: 102, landing_ci: None }),
    });
    svc.store.workflow_state_for_tests(&state).unwrap();

    let watcher = Watcher::new(svc.clone());
    let mut events = watcher.subscribe();
    watcher.announce_plan_changed(board.id, farcooler_store::models::Actor::Runner);
    let first = told(&mut events);
    assert_eq!(first.len(), 2, "one per unfinished landing, none for the landed one");
    assert!(first.iter().all(|l| &l.workspace_id[..] == board.id.as_bytes()));
    let task_ids = |l: &LandingChanged| l.landing.as_ref().unwrap().landing.as_ref().unwrap().task_ids.clone();
    assert!(first.iter().all(|l| task_ids(l) != [bytes::Bytes::copy_from_slice(tasks[2].id.as_bytes())]), "the landed one is not told");

    watcher.announce_plan_changed(board.id, farcooler_store::models::Actor::Runner);
    assert!(told(&mut events).is_empty(), "nothing changed, nothing told");

    // group-000 passes the gate and starts pushing.
    let mut state = svc.store.workflow_state(&ws).unwrap().unwrap();
    state.items.get_mut("group-000").unwrap().stage = 3;
    svc.store.workflow_state_for_tests(&state).unwrap();
    watcher.announce_plan_changed(board.id, farcooler_store::models::Actor::Runner);
    let moved = told(&mut events);
    assert_eq!(moved.len(), 1, "exactly the landing that moved");
    let entry = moved[0].landing.as_ref().unwrap();
    assert_eq!(task_ids(&moved[0]), [bytes::Bytes::copy_from_slice(tasks[0].id.as_bytes())]);
    let progress = |id: &str| entry.steps.iter().find(|s| s.id == id).unwrap().progress;
    assert_eq!(progress("gate"), LandingStepProgress::Done as i32);
    assert_eq!(progress("push"), LandingStepProgress::Active as i32);
    let before = first.iter().find(|l| task_ids(l) == task_ids(&moved[0])).unwrap().landing.as_ref().unwrap().version;
    assert!(entry.version > before, "{} should outrank {before}", entry.version);
}
