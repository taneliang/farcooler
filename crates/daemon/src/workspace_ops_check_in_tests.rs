//! Turning a check-in on again, on a runner that can't send it (ov-1707,
//! ov-1733). Here rather than beside the scheduler: it goes through the
//! owner's operation, which delivery may not use.

use std::time::Duration;

use farcooler_protocol::v1::{CheckInStatus, Scope};
use farcooler_transport::Peer;
use uuid::Uuid;

use super::{CheckInEnable, check_in_status, enable_check_in};
use crate::test_support::fixture;
use crate::watch::Watcher;

const HOUR: i64 = 3_600_000;

/// What a stuck runner showed: an earlier runner's instance never closed, the
/// schedule suspended, and its occurrence still waiting for Codex. The waiting
/// one is settled, and the owner turning it on again arms the next, with no
/// restart.
#[tokio::test]
async fn a_stuck_check_in_settles_and_turning_it_on_again_arms_the_next_one() {
    let (_dir, svc, repo) = fixture().await;
    let watcher = Watcher::new(svc.clone());
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let task = svc.store.create_task(workspace, "report", farcooler_store::Actor::Manager).unwrap().id;
    let now = crate::review::now_millis();
    svc.store.enable_check_in(farcooler_store::EnableCheckIn {
        workspace, task, device: None, handle: None, expected_generation: None,
        expected_occurrence: None, acknowledge_uncertain: false, now: now - HOUR,
    }).unwrap();
    assert!(svc.store.tick_check_in(workspace, now).unwrap());
    let waiting = svc.store.pending_check_ins().unwrap().remove(0).id;
    // Turning wake-on-answer off and on again suspends the schedule.
    let version = svc.store.get_workspace(workspace).unwrap().resource_version;
    let off = svc.store.set_workspace_wake_on_answer(workspace, version, false).unwrap();
    svc.store.set_workspace_wake_on_answer(workspace, off.resource_version, true).unwrap();
    assert!(svc.store.arm_check_in_instance(Uuid::now_v7()).unwrap(), "the earlier runner's");

    let (stop, rx) = tokio::sync::watch::channel(false);
    let scheduler = tokio::spawn(watcher.clone().run_check_in_scheduler(Uuid::now_v7(), rx));
    let until = async |done: fn(&CheckInStatus) -> bool| {
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                let shown = check_in_status(&svc, &watcher, workspace).unwrap();
                if done(&shown) { return shown }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }).await.expect("the check-in reaches its state")
    };
    let shown = until(|s| s.scheduler_blocker == "unclean_instance" && s.occurrence_state == "cancelled").await;
    assert_eq!((shown.state.as_str(), shown.reason.as_str()), ("unavailable", "eligibility_changed"));
    assert_eq!(shown.occurrence_id.as_ref(), waiting.as_bytes().as_slice());
    assert_eq!(shown.occurrence_reason, farcooler_store::CHECK_IN_SKIPPED_SUSPENDED);

    let owner = Peer { client_id: None, scope: Scope::HostAdmin };
    let selected = CheckInEnable {
        task, expected_generation: Some(Uuid::from_slice(&shown.generation).unwrap()),
        expected_occurrence: None, acknowledge_uncertain: false,
    };
    enable_check_in(&svc, &watcher, &owner, None, workspace, selected).await.unwrap();
    let shown = until(|s| s.scheduler_blocker.is_empty()).await;
    assert_eq!((shown.state.as_str(), shown.reason.as_str()), ("enabled", ""));
    assert!(shown.next_due_ms >= now + HOUR);
    assert!(svc.store.tick_check_in(workspace, shown.next_due_ms).unwrap(), "the next one arms");
    assert_ne!(svc.store.pending_check_ins().unwrap()[0].id, waiting);
    stop.send(true).unwrap();
    scheduler.await.unwrap();
}
