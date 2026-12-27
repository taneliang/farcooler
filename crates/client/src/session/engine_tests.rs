//! A press on a board that moved while the runner's disk is slow (ov-2162): the runner answers with an earlier read
//! until a new one comes, and only the new one can be sent from.
use std::sync::{Arc, Mutex};

use farcooler_protocol::v1::{self as pb, Scope, request, result};
use farcooler_workflow::{Command, Definition, Grant, Input, Phase, State};
use serde_json::json;

use crate::session::teammate::tests::{Scripted, a_scripted_runner, every_capability, ok};
use super::*;
use crate::engine_page::Kind;
use crate::plan_json::STILL_READING;

const WORKSPACE: Uuid = Uuid::from_u128(42);

/// A failed ticket at `revision`.
fn board(revision: u64) -> serde_json::Value {
    let input = Input { schema: 1, id: "enqueue".into(), workspace: WORKSPACE.to_string(), expected_revision: 0, epoch: 1,
        source: "test".into(), source_sequence: 1, now_ms: 1, grant: Grant::Controller,
        landing_holds: Default::default(), busy_resources: Default::default(),
        command: Command::Enqueue { item: "ov-1".into(), definition: Definition::coding(), policy_pin: "policy".into(),
            resource: "ov-1".into(), dependencies: Default::default(), initial_candidate: None } };
    let mut state = farcooler_workflow::step(&State::empty(WORKSPACE.to_string(), 1), &input).unwrap().state;
    state.revision = revision;
    state.items.get_mut("ov-1").unwrap().phase = Phase::Failed;
    json!({ "state": state, "context": { "binding": "b", "capabilities": { "workspace": WORKSPACE, "epoch": 1,
        "inspect": true, "controller": true, "decision_principal": "owner" } } })
}

/// A runner whose board is at revision 9, and which knows it at revision 5 for its first `earlier` reads.
async fn a_runner_behind(earlier: usize) -> Scripted {
    let reads = Arc::new(Mutex::new(0));
    a_scripted_runner(Scope::Control, every_capability(), Box::new(move |r| {
        let Some(request::Payload::WorkflowCommand(sent)) = &r.payload else { panic!("unexpected {}", r.method) };
        let sent: serde_json::Value = serde_json::from_str(&sent.json).unwrap();
        let reply = if r.method == "workflow.get" {
            let mut reads = reads.lock().unwrap();
            *reads += 1;
            if *reads <= earlier {
                let mut known = board(5);
                known["age_ms"] = (*reads * 500).into();
                known
            } else { board(9) }
        } else if sent["mutation"]["revision"] == 9 {
            json!({ "receipt": { "result": { "Ok": null } } })
        } else {
            json!({ "receipt": { "result": { "Err": "Stale" } } })
        };
        ok(result::Value::WorkflowReply(pb::WorkflowReply { schema: 1, json: reply.to_string() }))
    })).await
}

/// What came of cancelling the ticket's run, and how many commands it took.
async fn cancel(earlier: usize) -> (Outcome, usize) {
    let runner = a_runner_behind(earlier).await;
    let raw = board(5);
    let (state, auth) = page::decode(WORKSPACE, &raw).unwrap();
    let offer = page::offers(&state, "ov-1", &state.items["ov-1"], &auth).into_iter().find(|o| o.kind == Kind::Cancel).unwrap();
    let selection = Selection { item: "ov-1".into(), kind: Kind::Cancel, guard: offer.guard, reason: None };
    let outcome = runner.session().await.engine_act(WORKSPACE, selection).await.unwrap();
    (outcome, runner.methods().iter().filter(|m| *m == "workflow.cancel").count())
}

#[tokio::test]
async fn a_stale_press_waits_for_a_new_read_and_not_the_one_it_was_refused_on() {
    let (outcome, sent) = cancel(0).await;
    assert!(outcome.ok && sent == 1, "{outcome:?} after {sent}");
    // More earlier reads than a press has tries.
    let (outcome, sent) = cancel(6).await;
    assert!(outcome.ok, "{outcome:?}");
    assert_eq!(sent, 2, "once from the earlier read, once from the new one");
}

#[tokio::test]
async fn a_press_the_runner_has_no_new_read_for_says_so() {
    let (outcome, sent) = cancel(usize::MAX).await;
    assert_eq!((outcome.ok, outcome.message.as_str(), sent), (false, STILL_READING, 1));
}
