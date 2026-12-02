//! What a ticket's run says on the wire: phase, stage and who it waits on.

use super::{annotate, run_of};
use farcooler_protocol::v1 as pb;
use farcooler_workflow::{Progression, State};
use farcooler_workflow::{step, Command, Definition, Grant, Input, Phase, Reviewer, StageKind};

/// A state holding one coding run for `item`; with `approval`, its first stage waits on `owner`.
fn state_with(item: &str, approval: bool) -> State {
    let mut definition = Definition::coding();
    if approval {
        definition.stages[0].progression = Progression::AwaitApproval { principal: "owner".into() };
    }
    step(
        &State::empty("workspace".into(), 1),
        &Input {
            schema: 1,
            id: "event-0".into(),
            workspace: "workspace".into(),
            expected_revision: 0,
            epoch: 1,
            source: "fixture".into(),
            source_sequence: 1,
            now_ms: 1,
            grant: Grant::Controller,
            command: Command::Enqueue {
                item: item.into(),
                definition,
                policy_pin: "policy".into(),
                resource: "resource".into(),
                dependencies: Default::default(),
                initial_candidate: None,
            },
            landing_holds: Default::default(), busy_resources: Default::default(),
        },
    )
    .unwrap()
    .state
}

#[test]
fn a_running_run_says_its_phase_and_stage_and_no_gate() {
    let run = run_of(&state_with("ov-310", false), "OV-310").expect("keys match without case");
    assert_eq!(run.phase, "Running");
    assert_eq!(run.stage_kind, "\"Provision\"");
    assert_eq!((run.gate.as_str(), run.gate_principal.as_str()), ("", ""));
}

#[test]
fn a_run_waiting_for_approval_names_who_decides() {
    let run = run_of(&state_with("ov-310", true), "ov-310").unwrap();
    assert_eq!(run.phase, "WaitingApproval");
    assert_eq!((run.gate.as_str(), run.gate_principal.as_str()), ("approval", "owner"));
}

#[test]
fn a_ticket_with_no_run_has_none() {
    assert!(run_of(&state_with("ov-310", false), "ov-999").is_none());
}

/// `state_with`'s one item, changed by `edit`.
fn edited(edit: impl FnOnce(&mut farcooler_workflow::Item)) -> State {
    let mut state = state_with("ov-310", false);
    edit(state.items.get_mut("ov-310").unwrap());
    state
}

#[test]
fn a_run_waiting_for_review_names_the_reviewer() {
    let state = edited(|item| {
        item.definition.stages[0].kind = StageKind::Review(Reviewer::Person("owner".into()));
        item.phase = Phase::WaitingReview;
    });
    let run = run_of(&state, "ov-310").unwrap();
    assert_eq!(run.phase, "WaitingReview");
    assert_eq!((run.gate.as_str(), run.gate_principal.as_str()), ("review", "owner"));
    assert_eq!(run.stage_kind, r#"{"Review":{"Person":"owner"}}"#);
}

#[test]
fn a_review_nobody_decides_has_no_gate() {
    let state = edited(|item| {
        item.definition.stages[0].kind = StageKind::Review(Reviewer::Agent);
        item.phase = Phase::WaitingReview;
    });
    assert_eq!(run_of(&state, "ov-310").unwrap().gate, "");
}

#[test]
fn a_failed_and_an_uncertain_run_say_so_with_no_gate() {
    for (phase, word) in [(Phase::Failed, "Failed"), (Phase::Uncertain, "Uncertain")] {
        let run = run_of(&edited(|item| item.phase = phase), "ov-310").unwrap();
        assert_eq!(run.phase, word);
        assert_eq!((run.gate.as_str(), run.gate_principal.as_str()), ("", ""));
        assert_eq!(run.stage_kind, "\"Provision\"", "still the stage it stopped on");
        assert_eq!(run.reason.is_some(), word == "Failed");
    }
}

#[test]
fn a_failed_ticket_line_carries_the_cause_and_the_send_back_refusal() {
    let cause = "agent-review: The review rejected the candidate after reaching its send-back limit of 3. (receipt review.json)";
    let refusal = "agent-review: reached the back-edge limit of 2 (receipt wire:owner:deny)";
    let state = edited(|item| {
        item.phase = Phase::Failed;
        item.reason = Some(cause.into());
    });
    let task_id = bytes::Bytes::from_static(&[1; 16]);
    let mut plan = pb::Plan {
        cards: vec![pb::PlanCard { task_id: task_id.clone(), key: "OV-310".into(), ..Default::default() }],
        lines: vec![pb::TicketLine { task_id, ..Default::default() }],
        ..Default::default()
    };
    annotate(&state, &mut plan, &[("ov-310".into(), refusal.into())].into());
    let run = plan.lines[0].run.as_ref().unwrap();
    assert_eq!(run.reason.as_deref(), Some(cause));
    assert_eq!(run.send_back_refused.as_deref(), Some(refusal));
}

#[test]
fn a_landed_run_is_past_its_last_stage() {
    let run = run_of(
        &edited(|item| {
            item.phase = Phase::Done;
            item.stage = item.definition.stages.len();
        }),
        "ov-310",
    )
    .unwrap();
    assert_eq!(run.phase, "Done");
    assert_eq!(run.stage_kind, "", "no step after the last");
}

#[test]
fn a_tracker_only_ticket_is_a_card_not_a_run() {
    assert!(run_of(&edited(|item| item.definition = Definition::ticket()), "ov-310").is_none());
}

#[test]
fn the_ticket_displays_why_the_hold_is_waiting() {
    let reason = "Waiting for processes left by the agent to exit: sleep (PID 123).";
    let state = edited(|item| {
        item.phase = Phase::Running;
        item.execution = Some(farcooler_workflow::ExecutionView {
            phase: Phase::Running, position: None, holders: Vec::new(), text: reason.into(),
            heavy_lock_wait: None, landing_check: None, landing_wait: None,
        });
    });
    let run = run_of(&state, "ov-310").unwrap();
    assert_eq!(run.phase, "Running");
    assert_eq!(run.reason.as_deref(), Some(reason));
}

#[test]
fn the_ticket_displays_its_landing_groups_timeout() {
    let mut state = state_with("ov-310", false);
    let group_key = "group-1";
    let ticket = state.items.get_mut("ov-310").unwrap();
    ticket.grouped_in = Some(group_key.into());
    let mut group = ticket.clone();
    let reason = "Landing check timed out. wire · Baseline did not grow";
    group.failure = Some(reason.into());
    state.items.insert(group_key.into(), group);
    let run = run_of(&state, "ov-310").unwrap();
    assert_eq!(run.reason.as_deref(), Some(reason));
}

#[test]
fn the_ticket_displays_its_landing_timeout_after_routing_back_to_build() {
    let reason = "Landing check timed out. wire · Baseline did not grow";
    let state = edited(|item| {
        item.phase = Phase::Running;
        item.failure = Some(reason.into());
    });
    let run = run_of(&state, "ov-310").unwrap();
    assert_eq!(run.reason.as_deref(), Some(reason));
}

#[test]
fn a_ticket_waiting_to_land_again_after_a_fold_conflict_says_so_on_the_plan() {
    let mut state = state_with("ov-1497", false);
    let item = state.items.get_mut("ov-1497").unwrap();
    item.phase = Phase::WaitingJoin;
    item.fold_returned = Some(farcooler_workflow::FoldReturned { first: true, ..Default::default() });
    let reason = run_of(&state, "ov-1497").unwrap().reason.unwrap();
    assert!(reason.starts_with("Waiting to land again after a conflict with main"), "{reason}");
}
