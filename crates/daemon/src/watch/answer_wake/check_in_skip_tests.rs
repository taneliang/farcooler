//! A check-in nothing can receive is skipped, and the next one arms (ov-1707).

use std::sync::Arc;
use std::sync::atomic::Ordering;

use farcooler_protocol::v1::{self as pb, Scope};
use farcooler_store::models::TerminalRole;
use uuid::Uuid;

use farcooler_transport::Peer;
use crate::service::Service;
use crate::watch::Watcher;
use crate::workspace_ops::{CheckInEnable, check_in_status, enable_check_in};

const HOUR: i64 = 3_600_000;

struct Board {
    _dir: crate::test_support::ScratchDir,
    svc: Arc<Service>,
    watcher: Arc<Watcher>,
    repo: Uuid,
    workspace: Uuid,
    task: Uuid,
    now: i64,
}

async fn board() -> Board {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let watcher = Watcher::new(svc.clone());
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let task = svc.store.create_task(workspace, "report", farcooler_store::Actor::Manager).unwrap().id;
    Board { _dir: dir, svc, watcher, repo, workspace, task, now: crate::review::now_millis() }
}

impl Board {
    /// On since an hour ago, with the first occurrence waiting.
    fn due(&self) -> Uuid {
        self.svc.store.enable_check_in(farcooler_store::EnableCheckIn {
            workspace: self.workspace, task: self.task, device: None, expected_generation: None,
            expected_occurrence: None, acknowledge_uncertain: false, now: self.now - HOUR,
        }).unwrap();
        assert!(self.svc.store.tick_check_in(self.workspace, self.now).unwrap());
        let status = self.svc.store.check_in_status(self.workspace).unwrap().unwrap();
        let waiting = status.occurrence.unwrap();
        assert_eq!((waiting.state.as_str(), waiting.reason.as_deref()), ("pending", Some("waiting_for_idle_codex")));
        waiting.id
    }

    fn skipped_and_rearmed(&self, occurrence: Uuid, reason: &str) {
        let status = self.svc.store.check_in_status(self.workspace).unwrap().unwrap();
        let settled = status.occurrence.unwrap();
        assert_eq!((settled.id, settled.state.as_str(), settled.reason.as_deref()), (occurrence, "cancelled", Some(reason)));
        assert_eq!((status.state.as_str(), status.next_due), ("enabled", self.now + HOUR));
        assert!(!self.svc.store.tick_check_in(self.workspace, self.now).unwrap(), "not again before it is due");
        assert!(self.svc.store.tick_check_in(self.workspace, self.now + HOUR).unwrap(), "the next one arms");
        assert_ne!(self.svc.store.pending_check_ins().unwrap()[0].id, occurrence);
    }
}

#[tokio::test]
async fn a_check_in_with_no_orchestrator_is_skipped_and_the_next_one_arms() {
    let b = board().await;
    let occurrence = b.due();
    b.watcher.skip_unservable_check_ins(b.now).unwrap();
    b.skipped_and_rearmed(occurrence, farcooler_store::CHECK_IN_SKIPPED_AGENT_GONE);
}

#[tokio::test]
async fn a_check_in_for_a_workspace_that_moved_off_codex_is_skipped_and_the_next_one_arms() {
    let b = board().await;
    // A starting orchestrator's row holds the seat, so no pane is needed.
    let worktree = b.svc.store.list_worktrees_for_repository(b.repo).unwrap().remove(0);
    let agent = b.svc.store.create_terminal(worktree.id, "orchestrator", "claude", pb::TerminalIntent::Running, 80, 24).unwrap();
    b.svc.store.set_terminal_role(agent.id, TerminalRole::Orchestrator).unwrap();
    assert_eq!(b.svc.live_orchestrator(b.workspace).unwrap().map(|t| t.id), Some(agent.id));
    let occurrence = b.due();
    b.watcher.skip_unservable_check_ins(b.now).unwrap();
    b.skipped_and_rearmed(occurrence, farcooler_store::CHECK_IN_SKIPPED_NOT_CODEX);
}

#[tokio::test]
async fn a_suspended_schedules_waiting_check_in_is_settled_and_stays_suspended() {
    let b = board().await;
    let occurrence = b.due();
    b.svc.store.set_task_status(b.task, farcooler_store::models::TaskStatus::Done, farcooler_store::Actor::Manager).unwrap();
    b.watcher.skip_unservable_check_ins(b.now).unwrap();
    let status = b.svc.store.check_in_status(b.workspace).unwrap().unwrap();
    assert_eq!((status.state.as_str(), status.reason.as_deref()), ("suspended", Some("eligibility_changed")));
    let settled = status.occurrence.unwrap();
    assert_eq!((settled.id, settled.state.as_str()), (occurrence, "cancelled"));
    assert_eq!(settled.reason.as_deref(), Some(farcooler_store::CHECK_IN_SKIPPED_SUSPENDED));
}

/// An earlier runner's open instance blocks this one until the owner turns the
/// check-in on again. No restart.
#[tokio::test]
async fn turning_it_on_again_arms_a_runner_blocked_by_an_unclosed_instance() {
    let b = board().await;
    b.due();
    assert!(b.svc.store.arm_check_in_instance(Uuid::now_v7()).unwrap(), "the earlier runner's");
    let (stop, rx) = tokio::sync::watch::channel(false);
    let scheduler = tokio::spawn(b.watcher.clone().run_check_in_scheduler(Uuid::now_v7(), rx));
    let until = |state: u8| {
        let watcher = b.watcher.clone();
        async move {
            tokio::time::timeout(std::time::Duration::from_secs(20), async {
                while watcher.check_in_arm.load(Ordering::SeqCst) != state {
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                }
            }).await.expect("the arm reaches its state");
        }
    };
    until(super::ARM_BLOCKED).await;
    let shown = check_in_status(&b.svc, &b.watcher, b.workspace).unwrap();
    assert_eq!((shown.state.as_str(), shown.scheduler_blocker.as_str()), ("unavailable", "unclean_instance"));

    let owner = Peer { client_id: None, scope: Scope::HostAdmin };
    let selected = CheckInEnable {
        task: b.task, expected_generation: Some(Uuid::from_slice(&shown.generation).unwrap()),
        expected_occurrence: None, acknowledge_uncertain: false,
    };
    enable_check_in(&b.svc, &b.watcher, &owner, None, b.workspace, selected).await.unwrap();
    until(super::ARMED).await;
    let shown = check_in_status(&b.svc, &b.watcher, b.workspace).unwrap();
    assert_eq!((shown.state.as_str(), shown.scheduler_blocker.as_str()), ("enabled", ""));
    stop.send(true).unwrap();
    scheduler.await.unwrap();
}
