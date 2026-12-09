//! ov-1764: `plan.get since=<revision>` through the real dispatch table.

#[path = "support/in_process.rs"]
mod in_process;

use farcooler_protocol::v1::{self as pb, Scope, request as payload, result};
use farcooler_store::models::Actor;
use farcooler_transport::request;
use in_process::*;
use uuid::Uuid;

fn id(uuid: Uuid) -> bytes::Bytes {
    bytes::Bytes::copy_from_slice(uuid.as_bytes())
}

async fn get(link: &mut Link, workspace: Uuid, since: Option<u64>) -> pb::Plan {
    let mut r = request("plan.get");
    r.required_capabilities = vec![farcooler_protocol::capability::BOARD_PLAN.into()];
    r.payload = Some(payload::Payload::PlanGet(pb::PlanGetRequest { workspace_id: id(workspace), since_revision: since, ..Default::default() }));
    match link.call(r).await.expect("plan.get").value.expect("a value") {
        result::Value::Plan(p) => p,
        other => panic!("wrong result: {other:?}"),
    }
}

#[tokio::test]
async fn since_answers_same_parts_or_reread() {
    let h = start(Scope::HostAdmin).await;
    let repo = a_repository(&h);
    let mut link = connect(&h).await;
    let task = h.service.store.create_task(repo.workspace, "Mac: a card", Actor::User).unwrap();

    let whole = get(&mut link, repo.workspace, None).await;
    let held = whole.revision.expect("a plan carries its revision");
    assert!(whole.since.is_none());

    // Idle: a tiny answer, nothing carried.
    let idle = get(&mut link, repo.workspace, Some(held)).await;
    assert_eq!(idle.since, Some(pb::PlanSince::default()));
    assert!(idle.themes.is_empty() && idle.lines.is_empty() && idle.agents.is_empty());
    assert!(prost::Message::encoded_len(&idle) < 64, "{} bytes", prost::Message::encoded_len(&idle));

    // A line write: the line (and themes) moved, slots did not.
    let mut r = request("line.set");
    r.required_capabilities = vec![farcooler_protocol::capability::BOARD_LINE.into()];
    r.payload = Some(payload::Payload::LineSet(pb::TicketLineSet {
        task_id: id(task.id),
        stage: Some(pb::TicketStage::Building as i32),
        actor: "manager".into(),
        ..Default::default()
    }));
    link.call(r).await.expect("line.set");
    let moved = get(&mut link, repo.workspace, Some(held)).await;
    let since = moved.since.expect("since");
    assert!(!since.reread && since.line && since.themes && !since.slots, "{since:?}");
    assert_eq!(moved.lines.len(), 1);
    assert!(moved.agents.is_empty());
    assert!(moved.revision > Some(held));

    // A revision the runner never issued: read again.
    let strange = get(&mut link, repo.workspace, Some(3)).await;
    assert!(strange.since.expect("since").reread);
    assert!(strange.lines.is_empty());
}
