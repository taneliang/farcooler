use farcooler_protocol::v1 as pb;
use farcooler_store::models::{Actor, TaskStatus};
use farcooler_store::testing::seed_board;
use prost::Message;
use uuid::Uuid;

use crate::people::Person;
use crate::service::Service;
use crate::wire::id_bytes;

fn ask(workspace: Uuid) -> pb::TaskListRequest {
    pb::TaskListRequest { workspace_id: Some(id_bytes(workspace)), summary: true, ..Default::default() }
}

fn list(svc: &Service, req: pb::TaskListRequest) -> farcooler_core::Result<pb::TaskList> {
    match req.summary || req.since.is_some() {
        true => super::list(svc, &req, &Person::Owner),
        false => crate::task_ops::list(svc, &req, &Person::Owner),
    }
}

#[tokio::test]
async fn a_row_is_under_200_bytes_whatever_it_holds() {
    let row = farcooler_store::board_summary::SummaryRow {
        id: Uuid::now_v7(),
        key: "longpref-1234567".into(),
        title: "é".repeat(500),
        status: TaskStatus::Cancelled,
        status_since: i64::MAX >> 16,
        rank: u64::MAX >> 15,
        agent: "claude".into(),
        resource_version: u64::from(u32::MAX),
        answered: true,
    };
    let list = pb::TaskList { summaries: vec![super::pb_summary(&row)], ..Default::default() };
    assert!(list.encoded_len() < 200, "{}", list.encoded_len());
    assert!(list.summaries[0].title.ends_with('…'));
}

/// The ov board's shape: 1,761 tickets, long titles, mostly finished.
#[tokio::test]
async fn a_large_boards_first_read_is_small_and_done_is_paged() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let title = "Runner: task.list sends only what changed since a board revision, ".repeat(3);
    let mut done: Vec<_> = seed_board(&svc.store, workspace, Actor::User, |board| {
        (0..1761).filter_map(|n| {
            let task = board.card(&title);
            (n % 3 == 0).then(|| {
                board.status(&task, TaskStatus::Done);
                id_bytes(task.id)
            })
        }).collect()
    });
    // Every ticket at once, were a client to ask: still inside the budget.
    let all = list(&svc, ask(workspace)).unwrap();
    assert_eq!((all.summaries.len(), &all.next_page_after, all.items.len()), (1761, &None, 0));
    assert!(all.encoded_len() < 400_000, "{}", all.encoded_len());

    let first = list(&svc, pb::TaskListRequest { omit_finished: true, ..ask(workspace) }).unwrap();
    assert_eq!(first.summaries.len(), 1761 - done.len());
    assert!(first.board_revision.is_some() && first.reads.is_some());

    let page = |after: bytes::Bytes| pb::TaskListRequest {
        status: pb::TaskStatus::Done as i32,
        page_size: Some(250),
        page_after: Some(after),
        ..ask(workspace)
    };
    let mut after = bytes::Bytes::new();
    let mut read = Vec::new();
    loop {
        let reply = list(&svc, page(after)).unwrap();
        assert!(reply.summaries.len() <= 250);
        read.extend(reply.summaries.into_iter().map(|s| s.id));
        match reply.next_page_after {
            Some(next) => after = next,
            None => break,
        }
    }
    // Newest finished first; ties in the same millisecond by id.
    assert_eq!(read.len(), done.len());
    read.sort();
    done.sort();
    assert_eq!(read, done);
}

#[tokio::test]
async fn since_answers_with_the_changes_or_says_to_read_again() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let other = svc.store.create_workspace(repo, "Other", "ot").unwrap().id;
    let [a, b] = ["a", "b"].map(|t| svc.store.create_task(workspace, t, Actor::User).unwrap());
    let revision = list(&svc, ask(workspace)).unwrap().board_revision.unwrap();
    let since = |since| pb::TaskListRequest { since: Some(since), summary: false, ..ask(workspace) };

    let quiet = list(&svc, since(revision)).unwrap();
    assert_eq!(quiet, pb::TaskList { board_revision: Some(revision), ..Default::default() });

    svc.store.set_task_status(a.id, TaskStatus::Done, Actor::User).unwrap();
    svc.store.move_tasks(&[b.id], other, Actor::User).unwrap();
    let delta = list(&svc, since(revision)).unwrap();
    assert!(!delta.read_again && delta.items.is_empty());
    assert_eq!(delta.summaries.iter().map(|s| (s.id.clone(), s.status)).collect::<Vec<_>>(),
        [(id_bytes(a.id), pb::TaskStatus::Done as i32)]);
    assert_eq!((delta.moved_away, delta.removed), (vec![id_bytes(b.id)], vec![]));
    assert!(delta.board_revision.unwrap() > revision);

    let old = list(&svc, since(1)).unwrap();
    assert!(old.read_again && old.summaries.is_empty() && old.board_revision.is_some());

    for bad in [
        pb::TaskListRequest { status: pb::TaskStatus::Done as i32, ..since(revision) },
        pb::TaskListRequest { workspace_id: None, repository_id: id_bytes(repo), ..ask(workspace) },
        pb::TaskListRequest { stale_after_millis: Some(1), ..ask(workspace) },
    ] {
        assert!(list(&svc, bad.clone()).is_err(), "{bad:?}");
    }
}

#[tokio::test]
async fn an_older_clients_read_is_as_it_was() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    svc.store.create_task(workspace, "a", Actor::User).unwrap();
    let reply = list(&svc, pb::TaskListRequest { workspace_id: Some(id_bytes(workspace)), ..Default::default() }).unwrap();
    assert_eq!(reply.items.len(), 1);
    assert_eq!((reply.summaries.len(), reply.board_revision, reply.read_again), (0, None, false));
}

#[tokio::test]
async fn task_changed_carries_both_boards_revisions_after_a_move() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let other = svc.store.create_workspace(repo, "Other", "ot").unwrap().id;
    let task = svc.store.create_task(workspace, "a", Actor::User).unwrap();
    let held = [workspace, other].map(|w| svc.store.board_revision(w).unwrap());
    let watcher = crate::watch::Watcher::new(svc.clone());
    let mut events = watcher.subscribe();
    crate::workspace_ops::move_tasks(&svc, &watcher, &pb::TaskMove {
        task_ids: vec![id_bytes(task.id)],
        workspace_id: id_bytes(other),
        actor: String::new(),
    })
    .unwrap();
    let changed = loop {
        if let Some(pb::event::Payload::TaskChanged(changed)) = events.try_recv().expect("a task_changed").payload {
            break changed;
        }
    };
    assert!(changed.from_board_revision.unwrap() > held[0]);
    assert!(changed.board_revision.unwrap() > held[1]);
    assert_eq!(changed.from_board_revision, svc.store.board_revision(workspace).ok());
    assert_eq!(changed.board_revision, svc.store.board_revision(other).ok());
}
