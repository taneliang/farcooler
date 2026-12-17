//! `plan.sections` (ov-1758) as a client meets it: over a real socket, through the real dispatch table and scope
//! check. The four lists come once, and after that only the one that moved.

use crate::in_process;

use farcooler_protocol::capability::PLAN_SECTIONS;
use farcooler_protocol::v1::{self as pb, Scope, request as payload, result};
use farcooler_store::models::{Actor, NoteKind, TaskStatus};
use farcooler_store::plan::NewTheme;
use farcooler_store::rulings::NewRuling;
use farcooler_store::testing::seed_landing_groups;
use farcooler_transport::request;
use in_process::*;
use uuid::Uuid;

async fn sections(link: &mut Link, workspace: Uuid, held: pb::PlanSectionsRequest) -> pb::PlanSections {
    let mut r = request("plan.sections");
    r.required_capabilities = vec![PLAN_SECTIONS.into()];
    r.payload = Some(payload::Payload::PlanSections(pb::PlanSectionsRequest {
        workspace_id: bytes::Bytes::copy_from_slice(workspace.as_bytes()), ..held
    }));
    match link.call(r).await.expect("plan.sections").value.expect("a value") {
        result::Value::PlanSections(s) => s,
        other => panic!("wrong result: {other:?}"),
    }
}

/// What a client holding `s` says it holds.
fn holding(s: &pb::PlanSections) -> pb::PlanSectionsRequest {
    pb::PlanSectionsRequest {
        running: s.running.as_ref().unwrap().digest,
        next: s.next.as_ref().unwrap().digest,
        initiatives: s.initiatives.as_ref().unwrap().digest,
        rulings: s.rulings.as_ref().unwrap().digest,
        ..Default::default()
    }
}

#[tokio::test]
async fn a_section_comes_again_only_when_it_moved() {
    let h = start_legacy(Scope::Read).await;
    let repo = a_repository(&h);
    let store = &h.service.store;
    let cards: Vec<_> = (0..4).map(|i| store.create_task(repo.workspace, &format!("card {i}"), Actor::Manager).unwrap()).collect();
    for card in &cards[..3] {
        store.set_task_status(card.id, TaskStatus::Todo, Actor::User).unwrap();
    }
    store.add_note(cards[2].id, NoteKind::Question, Actor::Manager, "Run it 50 times?\nIt takes an hour.", serde_json::json!({})).unwrap();
    store.set_task_status(cards[2].id, TaskStatus::NeedsDecision, Actor::User).unwrap();
    store.create_theme(repo.workspace, &NewTheme { name: "Calm UI".into(), outcome: String::new() }, &[cards[0].id], Actor::Manager).unwrap();
    let ruling = NewRuling { decision: "Lucide".into(), why: "ISC.".into(), reversal: "A day.".into(), theme_id: None };
    store.add_ruling(repo.workspace, &ruling, &[], Actor::Manager).unwrap();
    let mut link = connect(&h).await;

    let first = sections(&mut link, repo.workspace, Default::default()).await;
    let next = first.next.as_ref().unwrap();
    let said: Vec<_> = next.tickets.iter().map(|t| (t.key.as_str(), t.asks, t.question.as_str())).collect();
    assert_eq!(said, [
        (cards[2].key.as_str(), true, "Run it 50 times?"), (cards[0].key.as_str(), false, ""), (cards[1].key.as_str(), false, ""),
    ], "what waits on a person first, then To Do in order, and no backlog");
    assert_eq!(next.total, 3);
    assert!(first.running.as_ref().unwrap().tickets.is_empty());
    assert_eq!(first.initiatives.as_ref().unwrap().initiatives[0].name, "Calm UI");
    assert_eq!(first.rulings.as_ref().unwrap().rulings[0].decision, "Lucide");

    let held = holding(&first);
    let same = sections(&mut link, repo.workspace, held.clone()).await;
    assert_eq!(same, pb::PlanSections::default(), "nothing moved, nothing sent");

    store.reorder_task(cards[1].id, cards[0].id, false).unwrap();
    let moved = sections(&mut link, repo.workspace, held.clone()).await;
    assert_eq!(moved.next.as_ref().unwrap().tickets[1].key, cards[1].key);
    assert!(moved.running.is_none() && moved.initiatives.is_none() && moved.rulings.is_none(), "only the line moved");

    let page = sections(&mut link, repo.workspace, pb::PlanSectionsRequest { next_limit: 1, ..Default::default() }).await;
    assert_eq!((page.next.as_ref().unwrap().tickets.len(), page.next.as_ref().unwrap().total), (1, 3));
}

/// With no engine running, a landing the store left mid-gate isn't running: its ticket waits, and says it is landing.
#[tokio::test]
async fn nothing_runs_while_no_engine_does() {
    let h = start_legacy(Scope::Read).await;
    let repo = a_repository(&h);
    let cards = seed_landing_groups(&h.service.store, repo.workspace, 1);
    let mut link = connect(&h).await;
    let said = sections(&mut link, repo.workspace, Default::default()).await;
    let running = said.running.unwrap();
    assert!(running.tickets.is_empty());
    assert_eq!(said.next.unwrap().tickets[0].key, cards[0].key);
}
