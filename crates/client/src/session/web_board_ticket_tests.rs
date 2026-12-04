//! The browser's read of every board's tickets (ov-1613), against a scripted
//! runner.

use farcooler_protocol::v1::{self as pb, Scope, request, result};
use uuid::Uuid;

use crate::session::teammate::tests::{a_scripted_runner, every_capability, ok, refused};

fn workspace(id: u128, prefix: &str) -> pb::Workspace {
    pb::Workspace {
        id: Uuid::from_u128(id).as_bytes().to_vec().into(),
        repository_id: Uuid::from_u128(id + 100).as_bytes().to_vec().into(),
        task_prefix: prefix.into(),
        ..Default::default()
    }
}

fn ticket(key: &str, title: &str) -> pb::TaskList {
    pb::TaskList {
        items: vec![pb::Task {
            id: Uuid::from_u128(7).as_bytes().to_vec().into(),
            key: key.into(),
            title: title.into(),
            status: pb::TaskStatus::InReview as i32,
            ..Default::default()
        }],
        ..Default::default()
    }
}

/// A runner with two workspaces whose boards answer, unless named in `broken`.
async fn two_boards(broken: &'static [u128]) -> crate::session::teammate::tests::Scripted {
    a_scripted_runner(
        Scope::Read,
        every_capability(),
        Box::new(move |r| match (r.method.as_str(), &r.payload) {
            ("workspace.list", _) => ok(result::Value::WorkspaceList(pb::WorkspaceList {
                items: vec![workspace(1, "ov"), workspace(2, "bil")],
            })),
            ("task.list", Some(request::Payload::TaskList(asked))) => {
                let id = Uuid::from_slice(asked.workspace_id.as_deref().unwrap()).unwrap().as_u128();
                if broken.contains(&id) {
                    refused(pb::ErrorCode::NotFound, "workspace")
                } else if id == 1 {
                    ok(result::Value::TaskList(ticket("ov-1", "One")))
                } else {
                    ok(result::Value::TaskList(ticket("bil-1", "Refunds")))
                }
            }
            other => panic!("unexpected {}", other.0),
        }),
    )
    .await
}

/// Every workspace's board is read, at read scope, and one that can't be read
/// leaves the others' tickets standing.
#[tokio::test]
async fn every_boards_tickets_are_read_and_one_broken_board_costs_only_its_own() {
    let lines = ["ov-1 bil-1".to_owned()];
    for (broken, keys) in [(&[][..], vec!["ov-1", "bil-1"]), (&[1][..], vec!["bil-1"])] {
        let runner = two_boards(broken).await;
        let hits = runner.session().await.web_ticket_index().await.unwrap().find(&lines, None);
        let found: Vec<_> = hits.as_array().unwrap().iter().map(|h| h["key"].as_str().unwrap()).collect();
        assert_eq!(found, keys);
        assert_eq!(hits[0]["status"], "In Review");
        assert_eq!(runner.methods().iter().filter(|m| *m == "task.list").count(), 2);
    }
    let runner = two_boards(&[1, 2]).await;
    assert!(runner.session().await.web_ticket_index().await.is_err(), "no board read is no answer");
}
