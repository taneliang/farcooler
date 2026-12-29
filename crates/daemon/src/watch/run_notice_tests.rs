//! ov-2204: a card a run moves into review is news to nobody.

use farcooler_store::models::{Actor, TaskStatus};
use farcooler_workflow::{Definition, StageKind};

use crate::needs_you::run_tests::{at, pass, run, runner};
use crate::watch::Watcher;
use crate::watch::task_notice::TaskEvent;

#[tokio::test]
async fn a_run_in_review_sends_no_notification() {
    let (_dir, svc, workspace) = runner().await;
    let watcher = Watcher::new(svc.clone());
    let mut taps = watcher.tap_notices();
    let reviewed = run(&svc, workspace, "reviewed", Definition::coding());
    while !matches!(at(&svc, workspace, &reviewed), StageKind::Review(_)) {
        pass(&svc, workspace, &reviewed);
    }
    assert_eq!(svc.store.get_task(reviewed.id).unwrap().status, TaskStatus::InReview);
    let by_hand = svc.store.create_task(workspace, "by hand", Actor::User).unwrap();
    svc.store.set_task_status(by_hand.id, TaskStatus::InReview, Actor::Manager).unwrap();
    // The run's card first, so its window closes first: the first task notice out is the other card's.
    for task in [&reviewed, &by_hand] {
        let task = svc.store.get_task(task.id).unwrap();
        watcher.task_event(&task, TaskEvent::Moved { to: TaskStatus::InReview }, Actor::Manager);
    }
    let sent = loop {
        let tapped = tokio::time::timeout(std::time::Duration::from_secs(90), taps.recv()).await.unwrap().unwrap();
        if tapped.kind == Some("task") {
            break tapped;
        }
    };
    assert_eq!(sent.task, Some(by_hand.key));
    assert_eq!(sent.needs_you, Some(1));
    while let Ok(tapped) = taps.try_recv() {
        assert_ne!(tapped.task.as_deref(), Some(reviewed.key.as_str()));
    }
}
