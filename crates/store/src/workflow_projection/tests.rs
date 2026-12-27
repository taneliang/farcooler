//! Private fixtures only: a scratch store with throwaway tasks.
use crate::{Store, models::{Actor, TaskStatus}, ticket_lines::{LineUpdate, NewTicketLine}};
use crate::waits::Wait;
use farcooler_workflow::*;
use std::collections::BTreeSet;

struct Board { store: Store, ws: uuid::Uuid, task: crate::models::Task, other: crate::models::Task }

fn board() -> Board {
    let store = Store::open_in_memory().unwrap();
    let repo = store.register_repository_for_test("Projection");
    let ws = store.ensure_main_workspace(repo).unwrap().id;
    let task = store.create_task(ws, "owned", Actor::User).unwrap();
    let other = store.create_task(ws, "hand moved", Actor::User).unwrap();
    Board { store, ws, task, other }
}
fn input(b: &Board, id: &str, revision: u64, grant: Grant, command: Command) -> Input {
    Input { schema: 1, id: id.into(), workspace: b.ws.to_string(), expected_revision: revision, epoch: 1,
        source: "controller".into(), source_sequence: revision + 1, now_ms: 1000 + revision as i64, grant,
        landing_holds: Default::default(), busy_resources: BTreeSet::new(), command }
}
fn enqueue(b: &Board, definition: Definition) -> u64 {
    let tracker = definition.source.starts_with("tracker") || definition.is_ticket();
    let candidate = tracker.then(|| definition.pin());
    let c = Command::Enqueue { item: b.task.key.clone(), policy_pin: "policy-1".into(), resource: "own".into(),
        dependencies: BTreeSet::new(), initial_candidate: candidate, definition };
    let receipt = b.store.workflow_apply(&input(b, "enqueue", 0, Grant::Controller, c)).unwrap();
    receipt.result.unwrap()
}
/// Settle the stage in flight as passed, the way the runtime would.
fn pass(b: &Board, n: usize) -> u64 {
    let state = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
    let item = &state.items[&b.task.key];
    let effect = item.pending.clone().expect("a stage is in flight");
    let claim = b.store.workflow_claim_effect(&state.workspace, &effect, "fixture-runtime", state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
    assert!(b.store.workflow_admit_effect(&claim, 1001).unwrap());
    let e = Evidence { candidate: "candidate".into(), manifest: "manifest".into(), receipt: "receipt".into(), policy_pin: "policy-1".into() };
    let c = Command::Observe { item: b.task.key.clone(), effect: effect.clone(), run: item.run.clone(), fence: item.fence, outcome: Outcome::Passed(e) };
    let grant = Grant::Operation { effect, run: item.run.clone(), fence: item.fence };
    b.store.workflow_apply(&input(b, &format!("pass-{n}"), state.revision, grant, c)).unwrap().result.unwrap()
}
fn seen(b: &Board) -> (String, Option<String>) {
    let status = b.store.get_task(b.task.id).unwrap().status.as_str().to_string();
    let stage = b.store.conn().query_row("SELECT stage FROM ticket_lines WHERE task_id=?1", [b.task.id.as_bytes().as_slice()], |r| r.get(0)).ok();
    (status, stage)
}

#[test]
fn an_owned_card_follows_its_run_with_no_hand_move() {
    let b = board();
    assert_eq!(seen(&b), ("backlog".into(), None));
    enqueue(&b, Definition::coding());
    assert_eq!(seen(&b), ("in_progress".into(), Some("building".into())), "provision runs: someone is building it");
    pass(&b, 1); pass(&b, 2); pass(&b, 3); // provision, build, check
    assert_eq!(seen(&b), ("in_review".into(), Some("reviewing".into())), "the review stage is running");
    pass(&b, 4);
    assert_eq!(seen(&b), ("in_review".into(), Some("landing".into())), "land");
    pass(&b, 5); pass(&b, 6);
    assert_eq!(seen(&b), ("done".into(), Some("landed".into())), "every stage passed");
    // The card says how it got there, and who moved it.
    let notes = b.store.notes_for(b.task.id, Some(crate::models::NoteKind::StatusChange)).unwrap();
    assert!(notes.iter().all(|n| n.actor == Actor::Runner), "the runner moved it, not a person");
    assert_eq!(notes.len(), 3, "backlog to in_progress to in_review to done");
}

#[test]
fn a_run_waiting_on_a_person_asks_for_one_and_cancelling_it_drops_the_card() {
    let b = board();
    enqueue(&b, Definition::tracker("owner"));
    assert_eq!(seen(&b), ("needs_decision".into(), Some("needs_you".into())));
    let r = b.store.workflow_apply(&input(&b, "cancel", 1, Grant::Controller, Command::Cancel { item: b.task.key.clone() , reason: None })).unwrap();
    assert!(r.result.is_ok());
    assert_eq!(seen(&b), ("cancelled".into(), Some("dropped".into())));
}

#[test]
fn a_hand_move_on_an_owned_card_is_refused_in_plain_words_and_changes_nothing() {
    let b = board();
    enqueue(&b, Definition::coding());
    let before = seen(&b);
    let user = Actor::User;
    let line = NewTicketLine { reason: "x".into(), branch: "b".into(), worktree_id: None, worktree_path: "/p".into(), stack_parent: None };
    let results = [
        b.store.set_task_status(b.task.id, TaskStatus::Done, user).err(),
        b.store.set_wait(b.task.id, Some(Wait::Parked), user).err(),
        b.store.put_on_line(b.task.id, &line, user).err(),
        b.store.update_line(b.task.id, &LineUpdate { branch: Some("c".into()), ..Default::default() }, user).err(),
    ];
    for r in results {
        let e = r.expect("refused");
        assert!(matches!(e, farcooler_core::DomainError::Conflict { what: "engine_owned" }), "{e:?}");
        assert!(e.to_string().contains("workflow") && !e.to_string().to_lowercase().contains("cancel"), "plain words that promise nothing: {e}");
    }
    assert_eq!(seen(&b), before, "the card did not move");
    // Outside a run the hand still moves it.
    assert!(b.store.set_task_status(b.other.id, TaskStatus::InProgress, user).is_ok());
}

#[test]
fn an_engine_move_is_told_once_after_the_commit_and_a_replay_tells_nothing() {
    use std::sync::{Arc, Mutex};
    let b = board();
    let told: Arc<Mutex<Vec<crate::BoardMove>>> = Default::default();
    let sink = told.clone();
    b.store.set_workflow_board_listener(Some(Arc::new(move |m| sink.lock().unwrap().extend_from_slice(m))));
    let c = Command::Enqueue { item: b.task.key.clone(), policy_pin: "policy-1".into(), resource: "own".into(),
        dependencies: BTreeSet::new(), initial_candidate: None, definition: Definition::coding() };
    let i = input(&b, "enqueue", 0, Grant::Controller, c);
    b.store.workflow_apply(&i).unwrap();
    {
        let told = told.lock().unwrap();
        assert_eq!(told.len(), 1, "one card moved: {told:?}");
        assert_eq!((told[0].task, told[0].from, told[0].to), (b.task.id, Some(TaskStatus::Backlog), TaskStatus::InProgress));
    }
    b.store.workflow_apply(&i).unwrap();
    assert_eq!(told.lock().unwrap().len(), 1, "a replay moves nothing, so tells nothing");
    // A refused command projects nothing.
    let again = input(&b, "dup", 1, Grant::Controller, Command::Cancel { item: "no-such".into() , reason: None });
    let _ = b.store.workflow_apply(&again);
    assert_eq!(told.lock().unwrap().len(), 1);
}

#[test]
fn an_ended_run_refuses_a_hand_move_without_promising_the_card_comes_free() {
    let b = board();
    enqueue(&b, Definition::tracker("owner"));
    b.store.workflow_apply(&input(&b, "cancel", 1, Grant::Controller, Command::Cancel { item: b.task.key.clone() , reason: None })).unwrap();
    let e = b.store.set_task_status(b.task.id, TaskStatus::InProgress, Actor::User).unwrap_err();
    assert!(matches!(e, farcooler_core::DomainError::Conflict { what: "engine_owned_ended" }), "{e:?}");
    assert!(!e.to_string().to_lowercase().contains("cancel"), "cancelling is what ended it: {e}");
    let live = b.store.set_task_status(b.other.id, TaskStatus::InProgress, Actor::User);
    assert!(live.is_ok());
}

#[test]
fn a_failed_run_is_on_the_needs_you_list_until_the_controller_cancels_it() {
    let b = board();
    enqueue(&b, Definition::coding());
    let mut revision = 1;
    // The provision stage runs out of attempts.
    for n in 0..5 {
        let state = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
        if state.items[&b.task.key].phase == Phase::Failed { break; }
        let item = &state.items[&b.task.key];
        let effect = item.pending.clone().expect("a stage is in flight");
        let claim = b.store.workflow_claim_effect(&state.workspace, &effect, "fixture-runtime", state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
        assert!(b.store.workflow_admit_effect(&claim, 1001).unwrap());
        let c = Command::Observe { item: b.task.key.clone(), effect: effect.clone(), run: item.run.clone(), fence: item.fence, outcome: Outcome::SafeFailure };
        let grant = Grant::Operation { effect, run: item.run.clone(), fence: item.fence };
        revision = b.store.workflow_apply(&input(&b, &format!("fail-{n}"), state.revision, grant, c)).unwrap().result.unwrap();
    }
    assert_eq!(seen(&b), ("needs_decision".into(), Some("needs_you".into())), "the failure waits on a person");
    let e = b.store.set_task_status(b.task.id, TaskStatus::Done, Actor::User).unwrap_err();
    assert!(matches!(e, farcooler_core::DomainError::Conflict { what: "engine_owned" }), "{e:?}");
    // The orchestrator's way out is the same Cancel it uses on any run.
    b.store.workflow_apply(&input(&b, "cancel", revision, Grant::Controller, Command::Cancel { item: b.task.key.clone() , reason: None })).unwrap();
    assert_eq!(seen(&b), ("cancelled".into(), Some("dropped".into())));
    let e = b.store.set_task_status(b.task.id, TaskStatus::Done, Actor::User).unwrap_err();
    assert!(matches!(e, farcooler_core::DomainError::Conflict { what: "engine_owned_ended" }), "{e:?}");
}

/// ov-1231: a failed run whose work is already on the target closes as landed: it leaves Needs You, and the
/// plan's line keeps the commit.
#[test]
fn a_failed_run_closed_as_landed_leaves_needs_you_and_the_line_keeps_the_commit() {
    let b = board();
    enqueue(&b, Definition::coding());
    for n in 0..5 {
        let state = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
        if state.items[&b.task.key].phase == Phase::Failed { break; }
        let item = &state.items[&b.task.key];
        let effect = item.pending.clone().expect("a stage is in flight");
        let claim = b.store.workflow_claim_effect(&state.workspace, &effect, "fixture-runtime", state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
        assert!(b.store.workflow_admit_effect(&claim, 1001).unwrap());
        let c = Command::Observe { item: b.task.key.clone(), effect: effect.clone(), run: item.run.clone(), fence: item.fence, outcome: Outcome::SafeFailure };
        let grant = Grant::Operation { effect, run: item.run.clone(), fence: item.fence };
        b.store.workflow_apply(&input(&b, &format!("fail-{n}"), state.revision, grant, c)).unwrap().result.unwrap();
    }
    assert_eq!(seen(&b), ("needs_decision".into(), Some("needs_you".into())));
    let sha = "0123456789abcdef0123456789abcdef01234567";
    let sha_of = |b: &Board| -> Option<String> { b.store.conn().query_row("SELECT landed_sha FROM ticket_lines WHERE task_id=?1",
        [b.task.id.as_bytes().as_slice()], |r| r.get(0)).unwrap() };
    assert_eq!(sha_of(&b), None);
    // A commit that is not a full hash is refused, and the card stays where it was.
    assert_eq!(command(&b, "short", Command::Land { item: b.task.key.clone(), commit: "abc".into() }), Err(Refusal::Invalid));
    assert_eq!(seen(&b), ("needs_decision".into(), Some("needs_you".into())));
    command(&b, "land", Command::Land { item: b.task.key.clone(), commit: sha.into() }).unwrap();
    assert_eq!(seen(&b), ("done".into(), Some("landed".into())), "the ticket leaves Needs You as Landed");
    assert_eq!(sha_of(&b).as_deref(), Some(sha), "the landed commit is on the plan");
}

fn command(b: &Board, n: &str, command: Command) -> Result<u64, Refusal> {
    let state = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
    b.store.workflow_apply(&input(b, n, state.revision, Grant::Controller, command)).unwrap().result
}

#[test]
fn a_tracked_ticket_sits_in_the_column_the_orchestrator_put_it_in() {
    let b = board();
    enqueue(&b, Definition::ticket());
    assert_eq!(seen(&b), ("backlog".into(), None), "nothing is asked of anyone, and no line is made for it");
    for (to, status) in [("todo", "todo"), ("doing", "in_progress"), ("review", "in_review"), ("decision", "needs_decision"), ("backlog", "backlog")] {
        command(&b, &format!("move-{to}"), Command::Move { item: b.task.key.clone(), to: to.into() }).unwrap();
        assert_eq!(seen(&b), (status.into(), None), "{to}: only the column moves");
    }
    command(&b, "close", Command::Move { item: b.task.key.clone(), to: "done".into() }).unwrap();
    assert_eq!(seen(&b).0, "done");
    assert!(b.store.set_task_status(b.task.id, TaskStatus::Todo, Actor::User).is_err(), "the column is final");
}

#[test]
fn a_started_ticket_follows_its_run_from_the_column_it_was_in() {
    let b = board();
    enqueue(&b, Definition::ticket());
    command(&b, "doing", Command::Move { item: b.task.key.clone(), to: "doing".into() }).unwrap();
    let coding = Definition::coding();
    command(&b, "start", Command::Start { never_land: false, start_load: None, item: b.task.key.clone(), policy_pin: "policy-1".into(), resource: "repo".into(),
        dependencies: BTreeSet::new(), initial_candidate: None, definition: coding, models: Default::default(), tree: None, with: vec![] }).unwrap();
    assert_eq!(seen(&b), ("in_progress".into(), Some("building".into())));
    pass(&b, 1); pass(&b, 2); pass(&b, 3);
    assert_eq!(seen(&b), ("in_review".into(), Some("reviewing".into())));
}

#[test]
fn accepted_load_gated_start_appears_once_in_the_ticket_timeline() {
    let b = board();
    enqueue(&b, Definition::ticket());
    let start = input(&b, "scheduled-start", 1, Grant::Controller, Command::Start { never_land: false,
        start_load: Some(StartLoad { sample_milli: Some(4100), below_milli: Some(6000) }),
        item: b.task.key.clone(), policy_pin: "policy-1".into(), resource: "repo".into(),
        dependencies: BTreeSet::new(), initial_candidate: None, definition: Definition::coding(),
        models: Default::default(), tree: None, with: vec![],
    });
    assert!(b.store.workflow_apply(&start).unwrap().result.is_ok());
    assert!(b.store.workflow_apply(&start).unwrap().result.is_ok(), "replay is idempotent");
    let events = b.store.line_events(crate::ticket_lines::LineSubject::Ticket(b.task.id), 0).unwrap();
    let loads: Vec<_> = events.iter().filter(|e| e.kind == "start_load").collect();
    assert_eq!(loads.len(), 1);
    assert_eq!(loads[0].body, "Started at load 4.1, under 6");
    assert_eq!(loads[0].extra, serde_json::json!({"sample_milli": 4100, "below_milli": 6000}));
    command(&b, "cancel-load", Command::Cancel { item: b.task.key.clone(), reason: None }).unwrap();
    command(&b, "archive-load", Command::Advance).unwrap();
    assert!(b.store.line_events(crate::ticket_lines::LineSubject::Ticket(b.task.id), 0).unwrap()
        .iter().any(|e| e.body == "Started at load 4.1, under 6"));
}

/// A tracked ticket keeps its wait: a hold is the card's own note, so tracking every card must not make a
/// waiting card unmanageable (ov-962). The column stays the engine's, so a held Todo card stays in Todo.
#[test]
fn a_tracked_ticket_can_be_held_and_released_but_a_run_still_refuses() {
    let b = board();
    enqueue(&b, Definition::ticket());
    b.store.set_task_status(b.task.id, TaskStatus::Backlog, Actor::User).expect_err("its column is the engine's");
    let held = b.store.set_wait(b.task.id, Some(Wait::Parked), Actor::User).expect("a ticket may be parked");
    assert_eq!(held.status, TaskStatus::Backlog);
    assert!(b.store.set_wait(b.task.id, None, Actor::User).is_ok(), "and released");
    // A timed hold is waited for and lets go, which a sweep that skipped every owned card never did.
    let now = crate::tasks::now_millis();
    b.store.set_wait(b.task.id, Some(Wait::Until(now + 60_000)), Actor::User).unwrap();
    assert_eq!(b.store.next_hold_due().unwrap(), Some(now + 60_000));
    assert_eq!(b.store.release_due_holds(now + 120_000).unwrap().len(), 1, "the ticket's hold let go");
    assert_eq!(b.store.next_hold_due().unwrap(), None);
    // Once a run owns it, the wait is refused as ever.
    let b = board();
    enqueue(&b, Definition::coding());
    let e = b.store.set_wait(b.task.id, Some(Wait::Parked), Actor::User).expect_err("a run owns it");
    assert!(matches!(e, farcooler_core::DomainError::Conflict { what: "engine_owned" }), "{e:?}");
}

/// A rep's desk card is a person's thread, not work: tracking skips it.
#[test]
fn a_reps_desk_card_is_never_tracked() {
    let b = board();
    let handle = "alice";
    b.store.conn().execute_batch("PRAGMA foreign_keys=OFF").unwrap();
    b.store.conn().execute("INSERT INTO rep_desks(workspace_id, handle, task_id) VALUES(?1,?2,?3)",
        rusqlite::params![b.ws.as_bytes().as_slice(), handle, b.task.id.as_bytes().as_slice()]).unwrap();
    assert!(b.store.untracked_tickets(None).unwrap().is_empty(), "a board with nothing published tracks nothing");
    let definition = Definition::tracker("owner");
    b.store.workflow_wire_write(&b.ws.to_string(), "publish", "publish", crate::workflow_publication::Write::Publish {
        expected_pin: None, definition: &definition, adapter: None, notifications: None, revision: 0 }).unwrap();
    let tracked: Vec<String> = b.store.untracked_tickets(None).unwrap().into_iter().map(|(_, k, _)| k).collect();
    assert_eq!(tracked, vec![b.other.key.clone()], "only the real card is tracked");
}

/// Tracking a card must not rewrite the line it is already on: its stage, rank and hold are the board's own
/// history (ov-962). Only the run that Start makes projects the line.
#[test]
fn tracking_a_card_leaves_its_line_rank_and_hold_alone() {
    let b = board();
    let line = NewTicketLine { reason: "x".into(), branch: "b".into(), worktree_id: None, worktree_path: "/p".into(), stack_parent: None };
    b.store.put_on_line(b.task.id, &line, Actor::User).unwrap();
    b.store.conn().execute("UPDATE ticket_lines SET stage='landing', plan_rank=3, held_off=1 WHERE task_id=?1", [b.task.id.as_bytes().as_slice()]).unwrap();
    let read = |b: &Board| -> (String, Option<i64>, i64) { b.store.conn().query_row(
        "SELECT stage, plan_rank, held_off FROM ticket_lines WHERE task_id=?1", [b.task.id.as_bytes().as_slice()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap() };
    let before = read(&b);
    enqueue(&b, Definition::ticket());
    assert_eq!(read(&b), before, "tracking rewrote the line");
}

/// A card the engine would refuse stays out of the tracking list, so asking each start doesn't write one
/// permanent refusal receipt per card (ov-962).
#[test]
fn a_card_with_a_live_worker_is_not_offered_for_tracking() {
    let store = Store::open_in_memory().unwrap();
    let repo = store.register_repository_for_test("Projection");
    let ws = store.ensure_main_workspace(repo).unwrap().id;
    let working = store.create_task(ws, "has a pane", Actor::User).unwrap();
    let free = store.create_task(ws, "free", Actor::User).unwrap();
    let definition = Definition::tracker("owner");
    store.workflow_wire_write(&ws.to_string(), "publish", "publish", crate::workflow_publication::Write::Publish {
        expected_pin: None, definition: &definition, adapter: None, notifications: None, revision: 0 }).unwrap();
    let tree = store.create_worktree(repo, "topic", "/isolated", false).unwrap().id;
    store.create_terminal_for_task(tree, "w", "claude", farcooler_protocol::v1::TerminalIntent::Running, 80, 24, Some(working.id)).unwrap();
    let keys = |s: &Store| -> Vec<String> { s.untracked_tickets(None).unwrap().into_iter().map(|(_, k, _)| k).collect() };
    assert_eq!(keys(&store), vec![free.key.clone()], "a live pane keeps its card out");
}

fn worker(agent: &str) -> crate::workers::WorkerRecord {
    crate::workers::WorkerRecord { harness: "claude".into(), agent_id: agent.into(), session_id: Some("s1".into()), session_cwd: Some("/r".into()),
        orchestrator_terminal: None, label: Some("a subagent".into()), model: None, linked_by: crate::workers::LinkedBy::Orchestrator }
}

/// Closing a card closes its open subagents inside the move, which the ticket_work fences would abort (ov-962).
#[test]
fn a_tracked_ticket_with_an_open_subagent_can_still_close() {
    let b = board();
    enqueue(&b, Definition::ticket());
    b.store.record_worker(b.task.id, &worker("a1"), Actor::Manager).unwrap();
    command(&b, "close", Command::Move { item: b.task.key.clone(), to: "done".into() }).expect("the close goes through");
    assert_eq!(seen(&b).0, "done");
    let open: i64 = b.store.conn().query_row("SELECT count(*) FROM ticket_work WHERE task_id=?1 AND ended_at IS NULL", [b.task.id.as_bytes().as_slice()], |r| r.get(0)).unwrap();
    assert_eq!(open, 0, "its subagent closed with it");
}

/// Ending an agent ends its ticket_work rows too, and a tracked ticket's fences must let that through.
#[test]
fn ending_an_agent_on_a_tracked_ticket_closes_its_work() {
    let b = board();
    enqueue(&b, Definition::ticket());
    b.store.record_worker(b.task.id, &worker("a1"), Actor::Manager).unwrap();
    let agent: Vec<u8> = b.store.conn().query_row("SELECT agent_id FROM ticket_work WHERE task_id=?1", [b.task.id.as_bytes().as_slice()], |r| r.get(0)).unwrap();
    b.store.end_agent(uuid::Uuid::from_slice(&agent).unwrap(), crate::ticket_work::Verdict::Finished).expect("the agent ends");
    let open: i64 = b.store.conn().query_row("SELECT count(*) FROM ticket_work WHERE task_id=?1 AND ended_at IS NULL", [b.task.id.as_bytes().as_slice()], |r| r.get(0)).unwrap();
    assert_eq!(open, 0);
}

/// Ruling R-108 (ov-1001): a card a person's wire command moves says, in its history, who moved it: Alice by
/// name, the orchestrator as `manager`; a move nobody sent stays the runner's.
#[test]
fn a_card_a_persons_command_moves_names_them() {
    use crate::workflow::WorkflowActor;
    use crate::workflow_publication::Write;
    let status_changes = |b: &Board| b.store.notes_for(b.task.id, Some(crate::models::NoteKind::StatusChange)).unwrap();
    for (actor, said) in [
        (WorkflowActor { person: "member:alice".into(), device: Some("phone-a".into()), pane: None, orchestrator: false },
            Actor::Member { handle: crate::models::Handle::new("alice").unwrap() }),
        (WorkflowActor { person: "owner".into(), device: None, pane: Some(uuid::Uuid::now_v7()), orchestrator: true }, Actor::Manager),
        (WorkflowActor { person: "owner".into(), device: Some("phone-o".into()), pane: None, orchestrator: false }, Actor::User),
    ] {
        let b = board();
        enqueue(&b, Definition::tracker("owner"));
        assert!(status_changes(&b).iter().all(|n| n.actor == Actor::Runner), "the run's own moves are the runner's");
        let cancel = input(&b, "wire:x:cancel", 1, Grant::Controller, Command::Cancel { item: b.task.key.clone() , reason: None });
        let receipt = b.store.workflow_wire_write_by(&b.ws.to_string(), "wire:x:cancel", "cancel", Some(&actor), Write::Apply(&cancel)).unwrap();
        assert!(receipt.result.is_ok());
        assert_eq!(receipt.actor.as_ref(), Some(&actor));
        assert_eq!(seen(&b), ("cancelled".into(), Some("dropped".into())));
        let last = status_changes(&b).pop().unwrap();
        assert_eq!(last.actor, said, "{actor:?}");
    }
}

#[test]
fn externally_closed_runs_leave_needs_you_and_the_plan_now_rows() {
    for resolution in [CloseResolution::Landed { sha:"a".repeat(40) }, CloseResolution::Continued { item:"other".into() }] {
        let b = board();
        enqueue(&b, Definition::tracker("owner"));
        assert_eq!(seen(&b).0, "needs_decision");
        let request = input(&b, "external-close", 1, Grant::Controller,
            Command::Close { item:b.task.key.clone(), resolution:resolution.clone() });
        let receipt = b.store.workflow_apply(&request).unwrap();
        assert!(receipt.result.is_ok(), "{receipt:?}");
        let expected = if matches!(resolution, CloseResolution::Landed { .. }) { ("done", "landed") } else { ("cancelled", "dropped") };
        assert_eq!(seen(&b), (expected.0.into(), Some(expected.1.into())));
        assert_eq!(b.store.workflow_apply(&request).unwrap(), receipt);
        assert!(b.store.refuse_run_write(b.task.id).is_err(), "ownership remains final");
        command(&b, "advance-close", Command::Advance).unwrap();
        assert!(!b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap().items.contains_key(&b.task.key));
    }
}

#[test]
fn ov1179_a_publication_notice_is_informational_not_engine_work() {
    let store=Store::open_in_memory().unwrap();
    let repo=store.register_repository_for_test("Publication");
    let ws=store.ensure_main_workspace(repo).unwrap().id;
    let definition=Definition::tracker("owner");
    let actor=crate::workflow::WorkflowActor {person:"owner".into(),device:None,pane:None,orchestrator:true};
    let receipt=store.workflow_wire_write_by(&ws.to_string(),"p","p",Some(&actor),crate::workflow_publication::Write::Publish {
        expected_pin:None,definition:&definition,adapter:None,notifications:None,revision:0 }).unwrap();
    assert!(receipt.result.is_ok());
    let notice=uuid::Uuid::parse_str(receipt.change.unwrap()["notice_task"].as_str().unwrap()).unwrap();
    assert_eq!(store.get_task(notice).unwrap().status,TaskStatus::Done);
    assert!(store.untracked_tickets(None).unwrap().is_empty(),"an informational publication notice must not advance the engine revision");
}

/// ov-1977: a run the engine stops for a person brings its card to Needs you with a wait line: the failure as the
/// reason, the owner as the decider, and the choices. A failed run said nothing before (ov-1922, ov-1944).
#[test]
fn a_run_stopped_for_a_person_says_why_who_decides_and_the_choices() {
    let open_line = |b: &Board| {
        let notes = b.store.notes_for(b.task.id, Some(crate::models::NoteKind::Question)).unwrap();
        (notes.len(), notes.last().and_then(crate::wait_line::of_note))
    };
    let b = board();
    enqueue(&b, Definition::tracker("owner"));
    assert_eq!(seen(&b), ("needs_decision".into(), Some("needs_you".into())));
    let (asked, line) = open_line(&b);
    let line = line.expect("an approval wait carries a wait line");
    assert_eq!((asked, line.decider.as_str(), line.options.clone()), (1, "owner", vec!["Approve".to_string(), "Decline".into()]));
    assert!(line.reason.contains("approval"), "{}", line.reason);

    let b = board();
    enqueue(&b, Definition::coding());
    for n in 0..5 {
        let state = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
        if state.items[&b.task.key].phase == Phase::Failed { break; }
        let item = &state.items[&b.task.key];
        let effect = item.pending.clone().expect("a stage is in flight");
        let claim = b.store.workflow_claim_effect(&state.workspace, &effect, "fixture-runtime", state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
        assert!(b.store.workflow_admit_effect(&claim, 1001).unwrap());
        let c = Command::Observe { item: b.task.key.clone(), effect: effect.clone(), run: item.run.clone(), fence: item.fence, outcome: Outcome::SafeFailure };
        let grant = Grant::Operation { effect, run: item.run.clone(), fence: item.fence };
        b.store.workflow_apply(&input(&b, &format!("fail-{n}"), state.revision, grant, c)).unwrap().result.unwrap();
        // Until it fails, the run asks nobody anything.
        let failed = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap().items[&b.task.key].phase == Phase::Failed;
        if !failed { assert_eq!(open_line(&b).0, 0); }
    }
    assert_eq!(seen(&b), ("needs_decision".into(), Some("needs_you".into())));
    let (asked, line) = open_line(&b);
    let line = line.expect("a failed run carries a wait line");
    assert_eq!(asked, 1);
    assert_eq!(line.decider, "owner");
    assert_eq!(line.options, ["Retry", "Decline"], "nothing is built yet, so there is nothing to send back");
    assert!(line.reason.starts_with("The run failed at stage-0 and did not land: The operation failed"), "{}", line.reason);
    // A command that leaves the stop as it was asks nothing again.
    let state = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
    let conn = b.store.conn();
    let tx = conn.unchecked_transaction().unwrap();
    super::project(&tx, &b.ws.to_string(), &state, None).unwrap();
    tx.commit().unwrap();
    drop(conn);
    assert_eq!(open_line(&b).0, 1, "one stop, one question");
}

/// A run at one stop, then `next` takes it straight to another: the card never leaves Needs Decision,
/// so only the new question says it is the person's again, and open boards must hear of it (ov-2039).
fn told_when_it_stops_again(b: &Board, next: impl FnOnce(&Item) -> (Grant, Command), phase: Phase) {
    use std::sync::{Arc, Mutex};
    let state = || b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
    let answered = || b.store.board_summary(b.ws).unwrap().1.iter().find(|r| r.id == b.task.id).unwrap().answered;
    assert_eq!(seen(b), ("needs_decision".into(), Some("needs_you".into())));
    // Words are not what a stop waits for (ov-2171): only the run moving ends it.
    b.store.add_note(b.task.id, crate::models::NoteKind::Answer, Actor::User, "Go on.", serde_json::json!({})).unwrap();
    assert!(!answered());
    let told: Arc<Mutex<Vec<crate::BoardMove>>> = Default::default();
    let sink = told.clone();
    b.store.set_workflow_board_listener(Some(Arc::new(move |m| sink.lock().unwrap().extend_from_slice(m))));
    let before = state();
    let (grant, command) = next(&before.items[&b.task.key]);
    let again = input(b, "stops-again", before.revision, grant, command);
    b.store.workflow_apply(&again).unwrap().result.unwrap();
    assert_eq!(state().items[&b.task.key].phase, phase);
    assert_eq!(seen(b), ("needs_decision".into(), Some("needs_you".into())), "nothing moved");
    assert!(!answered(), "it asks again");
    let here = Some(TaskStatus::NeedsDecision);
    let one = [crate::BoardMove { task: b.task.id, from: here, to: TaskStatus::NeedsDecision, asked: true }];
    assert_eq!(*told.lock().unwrap(), one);
    b.store.workflow_apply(&again).unwrap();
    assert_eq!(*told.lock().unwrap(), one, "a replay asks nothing, so tells nothing");
}

#[test]
fn an_uncertain_run_resolved_as_failed_tells_boards_it_asks_again() {
    let b = board();
    enqueue(&b, Definition::coding());
    let state = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
    let item = &state.items[&b.task.key];
    let effect = item.pending.clone().unwrap();
    let claim = b.store.workflow_claim_effect(&state.workspace, &effect, "fixture-runtime", state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
    assert!(b.store.workflow_admit_effect(&claim, 1001).unwrap());
    let grant = Grant::Operation { effect: effect.clone(), run: item.run.clone(), fence: item.fence };
    let c = Command::Observe { item: b.task.key.clone(), effect, run: item.run.clone(), fence: item.fence, outcome: Outcome::Uncertain };
    b.store.workflow_apply(&input(&b, "lost", state.revision, grant, c)).unwrap().result.unwrap();
    told_when_it_stops_again(&b, |item| (Grant::Controller, Command::Resolve { item: b.task.key.clone(),
        effect: item.pending.clone().unwrap(), run: item.run.clone(), fence: item.fence,
        outcome: Outcome::LaunchRefused("The disk is full.".into()) }), Phase::Failed);
}

#[test]
fn an_accepted_review_that_leads_to_an_approval_tells_boards_it_asks_again() {
    let b = board();
    let mut definition = Definition::coding();
    definition.stages[3].kind = StageKind::Review(Reviewer::Person("owner".into()));
    definition.stages[4].progression = Progression::AwaitApproval { principal: "owner".into() };
    enqueue(&b, definition);
    pass(&b, 1); pass(&b, 2); pass(&b, 3); // provision, build, check
    told_when_it_stops_again(&b, |item| (Grant::Decision { principal: "owner".into() }, Command::Review { item: b.task.key.clone(),
        run: item.run.clone(), evidence: item.last_evidence.clone().unwrap(), passed: true, reason: None }), Phase::WaitingApproval);
}

/// ov-1686: a build waiting out a provider's outage is still being built. It asks nobody, and doesn't go back to To Do.
#[test]
fn a_run_waiting_on_its_provider_keeps_its_column() {
    let b = board();
    enqueue(&b, Definition::coding());
    pass(&b, 1);
    let state = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
    let item = &state.items[&b.task.key];
    let effect = item.pending.clone().unwrap();
    let claim = b.store.workflow_claim_effect(&state.workspace, &effect, "fixture-runtime", state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
    assert!(b.store.workflow_admit_effect(&claim, 1001).unwrap());
    let c = Command::Observe { item: b.task.key.clone(), effect: effect.clone(), run: item.run.clone(), fence: item.fence,
        outcome: Outcome::ProviderOutage(format!("{TURN_FAILED}{PROVIDER_DOWN}.")) };
    let grant = Grant::Operation { effect, run: item.run.clone(), fence: item.fence };
    b.store.workflow_apply(&input(&b, "outage", state.revision, grant, c)).unwrap().result.unwrap();
    let waiting = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
    assert!(waiting.items[&b.task.key].outage_wait().is_some());
    assert_eq!(seen(&b), ("in_progress".into(), Some("building".into())));
}

/// Apply `command` as the controller, at the board's revision now.
fn control(b: &Board, id: &str, command: Command) {
    let revision = b.store.workflow_state(&b.ws.to_string()).unwrap().map_or(0, |s| s.revision);
    b.store.workflow_apply(&input(b, id, revision, Grant::Controller, command)).unwrap().result.unwrap();
}
/// The question `task` waits on in Needs you: `None` when it isn't listed.
fn waits_on(b: &Board, task: uuid::Uuid) -> Option<Option<crate::models::TaskNote>> {
    let card = b.store.get_task(task).unwrap();
    if card.status != TaskStatus::NeedsDecision { return None; }
    let waits = crate::wait_line::waiting_question(card.status_since, &b.store.questions_and_answers(task).unwrap()).map(|q| q.cloned());
    let row = b.store.board_summary(b.ws).unwrap().1.into_iter().find(|r| r.id == task).unwrap();
    assert_eq!(row.answered, waits.is_none(), "the board and Needs you agree");
    waits
}
fn add(b: &Board, task: uuid::Uuid, kind: crate::models::NoteKind, actor: Actor, body: &str, extra: serde_json::Value) {
    b.store.add_note(task, kind, actor, body, extra).unwrap();
}

/// ov-2171: a gate held and resumed is the same stop, however long ago it was asked. Somebody else's question,
/// asked and answered since, leaves it waiting.
#[test]
fn a_gate_resumed_long_after_it_was_asked_still_waits_once_another_question_is_answered() {
    use crate::models::NoteKind::{Answer, Question};
    let b = board();
    let mut definition = Definition::coding();
    definition.stages[3].kind = StageKind::Review(Reviewer::Person("owner".into()));
    enqueue(&b, definition);
    pass(&b, 1); pass(&b, 2); pass(&b, 3); // provision, build, check
    let stop = waits_on(&b, b.task.id).flatten().expect("the gate asks");
    assert!(crate::wait_line::stop_of(&stop).is_some());

    control(&b, "hold", Command::Hold { item: b.task.key.clone() });
    assert_eq!(seen(&b).0, "todo");
    assert!(waits_on(&b, b.task.id).is_none());
    control(&b, "resume", Command::ResumeTicket { item: b.task.key.clone() });
    // It was held for a minute: the card came back that long after the stop was asked.
    b.store.conn().execute_batch("DROP TRIGGER engine_task_execution_fence").unwrap();
    b.store.conn().execute("UPDATE tasks SET status_since = status_since + 60000 WHERE id=?1", [b.task.id.as_bytes().as_slice()]).unwrap();
    assert_eq!(waits_on(&b, b.task.id).flatten().map(|q| q.id), Some(stop.id), "the same stop");

    add(&b, b.task.id, Question, Actor::Manager, "OK to rename the helper?", serde_json::json!({ "options": ["Yes", "No"] }));
    assert_eq!(waits_on(&b, b.task.id).flatten().map(|q| q.actor), Some(Actor::Manager));
    add(&b, b.task.id, Answer, Actor::User, "Yes", serde_json::json!({}));
    assert_eq!(b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap().items[&b.task.key].phase, Phase::WaitingReview);
    assert_eq!(waits_on(&b, b.task.id).flatten().map(|q| q.id), Some(stop.id), "the gate still waits, so the card stays");
}

/// ov-2171: a run's stop counts only while the run has the card. A follower handed back at rest in the decision
/// column waits on its own question or on nothing, never on the ended run's.
#[test]
fn a_follower_handed_back_in_the_decision_column_no_longer_waits_on_the_ended_run() {
    use crate::models::NoteKind::{Answer, Question};
    use std::sync::{Arc, Mutex};
    for (answered_before, command) in [(true, "cancel"), (false, "cancel"), (true, "decline")] {
        let b = board();
        let (lead, follower) = (&b.task, &b.other);
        let definition = Definition::ticket();
        let policy_pin = b.store.workflow_ticket_bundle(&definition).unwrap();
        for ticket in [lead, follower] {
            control(&b, &format!("track-{}", ticket.key), Command::Enqueue { item: ticket.key.clone(), policy_pin: policy_pin.clone(),
                resource: format!("own-{}", ticket.key), dependencies: BTreeSet::new(), initial_candidate: Some(definition.pin()), definition: definition.clone() });
        }
        add(&b, follower.id, Question, Actor::Manager, "Which library?", serde_json::json!({ "decider": "owner", "options": ["serde", "toml"] }));
        control(&b, "decision", Command::Move { item: follower.key.clone(), to: "decision".into() });
        if answered_before { add(&b, follower.id, Answer, Actor::User, "serde", serde_json::json!({})); }
        assert_eq!(waits_on(&b, follower.id).is_none(), answered_before);

        control(&b, "start", Command::Start { never_land: false, start_load: None, item: lead.key.clone(), definition: Definition::coding(), policy_pin: "policy-1".into(),
            resource: "own-run".into(), dependencies: BTreeSet::new(), initial_candidate: None, models: Default::default(), tree: None,
            with: vec![follower.key.clone()] });
        while b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap().items[&lead.key].phase != Phase::Failed {
            let state = b.store.workflow_state(&b.ws.to_string()).unwrap().unwrap();
            let item = &state.items[&lead.key];
            let effect = item.pending.clone().expect("a stage is in flight");
            let claim = b.store.workflow_claim_effect(&state.workspace, &effect, "fixture-runtime", state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
            assert!(b.store.workflow_admit_effect(&claim, 1001).unwrap());
            let grant = Grant::Operation { effect: effect.clone(), run: item.run.clone(), fence: item.fence };
            b.store.workflow_apply(&input(&b, &format!("fail-{}", state.revision), state.revision, grant, Command::Observe { item: lead.key.clone(),
                effect, run: item.run.clone(), fence: item.fence, outcome: Outcome::SafeFailure })).unwrap().result.unwrap();
        }
        let stop = waits_on(&b, follower.id).flatten().expect("the run's stop is on its follower's card too");
        let key = crate::wait_line::stop_of(&stop).expect("the engine asked it").to_string();
        // What `task.note` keeps of words said to the stop, and of the option that ended it.
        for body in ["Not worth it.", "Decline"] { add(&b, follower.id, Answer, Actor::User, body, serde_json::json!({ "stop": key })); }
        assert_eq!(waits_on(&b, follower.id).flatten().map(|q| q.id), Some(stop.id), "words don't end the run");

        let told: Arc<Mutex<Vec<crate::BoardMove>>> = Default::default();
        let sink = told.clone();
        b.store.set_workflow_board_listener(Some(Arc::new(move |m| sink.lock().unwrap().extend_from_slice(m))));
        control(&b, "end", if command == "cancel" { Command::Cancel { item: lead.key.clone(), reason: None } }
            else { Command::Cancel { item: lead.key.clone(), reason: Some("Not worth it.".into()) } });
        assert_eq!(b.store.get_task(follower.id).unwrap().status, TaskStatus::NeedsDecision, "handed back where it was");
        let here = TaskStatus::NeedsDecision;
        assert!(told.lock().unwrap().contains(&crate::BoardMove { task: follower.id, from: Some(here), to: here, asked: true }),
            "open boards and Needs you hear it: {told:?}");
        let left = waits_on(&b, follower.id);
        let shown = |b: &Board| b.store.open_tickets(b.ws).unwrap().into_iter().find(|t| t.id == follower.id).unwrap().question;
        assert_eq!(shown(&b), "Which library?", "the plan reads its own question, not the run's");
        if answered_before { assert_eq!(left, None, "its question was answered, and no run waits"); continue; }
        assert_eq!(left.flatten().map(|q| q.body), Some("Which library?".to_string()), "words for the run didn't answer its own question");
        add(&b, follower.id, Answer, Actor::User, "serde", serde_json::json!({}));
        assert_eq!(waits_on(&b, follower.id), None, "a person's answer settles it");
    }
}
