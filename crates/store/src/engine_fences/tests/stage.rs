//! ov-965: the engine owns only a ticket's stage. A ticket it holds with no run (its column) keeps every other
//! record open to the orchestrator: its line, plan rank and hold, its wait, its blocks and its subagents. A card
//! with a run, and a closed ticket, keep every fence. No write may lift a fence to get through: the schema cookie
//! must not move.
use crate::Store;
use crate::models::{Actor, TaskStatus};
use crate::ticket_lines::{LineUpdate, NewTicketLine, Stage};
use crate::waits::Wait;
use crate::workers::{EndReason, LinkedBy, WorkerRecord};
use farcooler_workflow::{Command, Definition, Grant, Input};
use rusqlite::Connection;

pub(super) struct Board { pub(super) _tmp: tempfile::TempDir, pub(super) store: Store, pub(super) ws: uuid::Uuid, other: uuid::Uuid, run: uuid::Uuid, pub(super) ticket: crate::models::Task, sequence: std::cell::Cell<u64> }

impl Board {
    fn apply(&self, id: &str, command: Command) -> crate::workflow::Receipt {
        let n = self.sequence.get() + 1;
        self.sequence.set(n);
        let revision = self.store.workflow_state(&self.ws.to_string()).unwrap().map_or(0, |s| s.revision);
        self.store.workflow_apply(&Input { schema: 1, id: id.into(), workspace: self.ws.to_string(), expected_revision: revision, epoch: 1,
            source: "controller".into(), source_sequence: n, now_ms: 0, grant: Grant::Controller, landing_holds: Default::default(), busy_resources: Default::default(), command }).unwrap()
    }
    fn apply_as(&self, id: &str, grant: Grant, command: Command) -> crate::workflow::Receipt {
        let n = self.sequence.get() + 1;
        self.sequence.set(n);
        let revision = self.store.workflow_state(&self.ws.to_string()).unwrap().map_or(0, |s| s.revision);
        self.store.workflow_apply(&Input { schema: 1, id: id.into(), workspace: self.ws.to_string(), expected_revision: revision, epoch: 1,
            source: "controller".into(), source_sequence: n, now_ms: 0, grant, landing_holds: Default::default(), busy_resources: Default::default(), command }).unwrap()
    }
    fn cookie(&self) -> i64 { self.store.conn().query_row("PRAGMA schema_version", [], |r| r.get(0)).unwrap() }
    fn resting(&self) -> Vec<uuid::Uuid> {
        let conn = self.store.conn();
        let mut q = conn.prepare("SELECT task_id FROM engine_stage_tickets ORDER BY rowid").unwrap();
        q.query_map([], |r| r.get::<_, Vec<u8>>(0)).unwrap().map(|b| uuid::Uuid::from_slice(&b.unwrap()).unwrap()).collect()
    }
}

pub(super) fn board() -> Board {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("db.sqlite");
    let store = Store::open(&path).unwrap();
    let repo = store.register_repository_for_test("Stage");
    let ws = store.ensure_main_workspace(repo).unwrap().id;
    let other = store.create_task(ws, "other", Actor::User).unwrap().id;
    let run = store.create_task(ws, "run", Actor::User).unwrap();
    let ticket = store.create_task(ws, "ticket", Actor::User).unwrap();
    let b = Board { _tmp: tmp, store, ws, other, run: run.id, ticket, sequence: Default::default() };
    let tracker = Definition::tracker("owner");
    assert!(b.apply("run", Command::Enqueue { item: run.key.clone(), policy_pin: tracker.pin(), resource: "own-run".into(),
        dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker }).result.is_ok(), "the engine runs one card");
    let definition = Definition::ticket();
    let policy_pin = b.store.workflow_ticket_bundle(&definition).unwrap();
    assert!(b.apply("ticket", Command::Enqueue { item: b.ticket.key.clone(), policy_pin, resource: "own-ticket".into(),
        dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition }).result.is_ok(), "and tracks a ticket");
    assert!(b.store.task_is_tracked_ticket(b.ticket.id).unwrap());
    b
}

fn line() -> NewTicketLine { NewTicketLine { reason: "plan".into(), branch: "b".into(), worktree_id: None, worktree_path: "/p".into(), stack_parent: None } }
fn worker(id: &str) -> WorkerRecord {
    WorkerRecord { harness: "claude".into(), agent_id: id.into(), session_id: None, session_cwd: None,
        orchestrator_terminal: None, label: Some("build".into()), model: None, linked_by: LinkedBy::Orchestrator }
}

/// Lines, plan rank and a line's hold: what still stopped plan order and PR chips on a tracked card.
#[test]
fn a_ticket_at_rest_takes_its_line_rank_and_hold() {
    let b = board();
    let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
    let cookie = b.cookie();
    s.put_on_line(t, &line(), user).unwrap_or_else(|e| panic!("a ticket goes on the line: {e:?}"));
    s.set_line_order(b.ws, &[t], user).unwrap_or_else(|e| panic!("and takes a plan rank: {e:?}"));
    assert_eq!(s.ticket_line(t).unwrap().plan_rank, Some(1));
    s.update_line(t, &LineUpdate { branch: Some("c".into()), pr_number: Some(Some(7)), ..Default::default() }, user)
        .unwrap_or_else(|e| panic!("its line is set: {e:?}"));
    for stage in [Stage::Building, Stage::Reviewing] {
        s.update_line(t, &LineUpdate { stage: Some(stage), ..Default::default() }, user).unwrap_or_else(|e| panic!("PR stage {stage:?}: {e:?}"));
    }
    s.ensure_on_line(t, user).unwrap_or_else(|e| panic!("dispatch finds it on the line: {e:?}"));
    assert_eq!(b.cookie(), cookie, "no fence was lifted to get through");
    assert_eq!(s.get_task(t).unwrap().status, TaskStatus::Backlog, "a line moves no column");
}

/// Waits, holds, blocks and subagents already got through by dropping the fences for one write (ov-962). The
/// guards now say the rule, so none of these touches the schema.
#[test]
fn a_ticket_at_rest_takes_waits_blocks_and_subagents_with_no_fence_lifted() {
    let b = board();
    let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
    let cookie = b.cookie();
    s.set_wait(t, Some(Wait::Parked), user).unwrap_or_else(|e| panic!("park: {e:?}"));
    s.set_wait(t, None, user).unwrap_or_else(|e| panic!("clear: {e:?}"));
    let now = crate::tasks::now_millis();
    s.set_wait(t, Some(Wait::Until(now + 60_000)), user).unwrap_or_else(|e| panic!("hold: {e:?}"));
    assert_eq!(s.release_due_holds(now + 120_000).unwrap().len(), 1, "the hold lets go");
    s.set_block(t, b.other, Some("because")).unwrap_or_else(|e| panic!("block: {e:?}"));
    s.set_block(t, b.other, Some("still")).unwrap_or_else(|e| panic!("block again: {e:?}"));
    s.unblock(t, b.other).unwrap_or_else(|e| panic!("unblock: {e:?}"));
    s.record_worker(t, &worker("a1"), user).unwrap_or_else(|e| panic!("subagent: {e:?}"));
    s.end_worker(t, "claude", Some("a1"), EndReason::Finished, user).unwrap_or_else(|e| panic!("subagent ends: {e:?}"));
    s.record_worker(t, &worker("a1"), user).unwrap_or_else(|e| panic!("subagent resumes: {e:?}"));
    let agent: Vec<u8> = s.conn().query_row("SELECT agent_id FROM ticket_work WHERE task_id=?1 AND ended_at IS NULL",
        [t.as_bytes().as_slice()], |r| r.get(0)).unwrap();
    s.end_agent(uuid::Uuid::from_slice(&agent).unwrap(), crate::ticket_work::Verdict::Finished).unwrap_or_else(|e| panic!("its agent ends: {e:?}"));
    assert_eq!(b.cookie(), cookie, "no fence was lifted to get through");
}

/// A ticket's hold leaves its column where the engine put it, so a ticket held in Todo must still let go.
#[test]
fn a_ticket_held_in_todo_lets_go() {
    let b = board();
    let (s, t) = (&b.store, b.ticket.id);
    assert!(b.apply("todo", Command::Move { item: b.ticket.key.clone(), to: "todo".into() }).result.is_ok());
    assert_eq!(s.get_task(t).unwrap().status, TaskStatus::Todo);
    let now = crate::tasks::now_millis();
    s.set_wait(t, Some(Wait::Until(now + 60_000)), Actor::User).unwrap();
    assert_eq!(s.get_task(t).unwrap().status, TaskStatus::Todo, "the hold moves no column");
    assert_eq!(s.next_hold_due().unwrap(), Some(now + 60_000), "the sweep waits for it");
    let gone = s.release_due_holds(now + 120_000).unwrap();
    assert_eq!(gone.iter().map(|(x, _)| x.id).collect::<Vec<_>>(), vec![t], "it lets go");
}

/// The column is the engine's alone, on a ticket and on a run; a run keeps every other fence too.
#[test]
fn the_stage_and_a_run_stay_the_engines() {
    let b = board();
    let (s, user) = (&b.store, Actor::User);
    assert!(s.set_task_status(b.ticket.id, TaskStatus::InProgress, user).is_err(), "a hand never moves a ticket's column");
    let run = b.run;
    assert!(s.put_on_line(run, &line(), user).is_err(), "a run's line is its own");
    assert!(s.set_wait(run, Some(Wait::Parked), user).is_err(), "a run takes no wait");
    assert!(s.record_worker(run, &worker("a2"), user).is_err(), "nor a hand subagent");
    assert!(s.set_block(run, b.other, None).is_err(), "nor a block");
    // The guards themselves, under any code path: a raw write to a run's records aborts.
    let raw = |sql: &str| s.conn().execute(sql, [run.as_bytes().as_slice()]).is_err();
    assert!(raw("UPDATE tasks SET wait_kind='parked' WHERE id=?1"), "the wait fence holds for a run");
    assert!(raw("UPDATE tasks SET status='done' WHERE id=?1"), "the stage fence holds for a run");
    let t = b.ticket.id.as_bytes().to_vec();
    assert!(s.conn().execute("UPDATE tasks SET status='done' WHERE id=?1", [&t]).is_err(), "and for a ticket");
    assert!(s.conn().execute("UPDATE tasks SET wait_kind='parked' WHERE id=?1", [&t]).is_ok(), "a ticket's wait is open");
}

/// The marker the guards read follows the engine's own state: a ticket at rest is on it, a run and a closed
/// ticket are not. Absence fences, so a missed sync fails closed.
#[test]
fn the_marker_follows_the_run() {
    let b = board();
    assert_eq!(b.resting(), vec![b.ticket.id], "only the ticket at rest");
    assert!(b.apply("doing", Command::Move { item: b.ticket.key.clone(), to: "doing".into() }).result.is_ok());
    assert_eq!(b.resting(), vec![b.ticket.id], "a column move keeps it at rest");
    let tracker = Definition::tracker("owner");
    assert!(b.apply("start", Command::Start { never_land: false, start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
        dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker, models: Default::default(), tree: None, with: vec![] }).result.is_ok());
    assert!(b.resting().is_empty(), "Start takes it off");
    assert!(b.store.put_on_line(b.ticket.id, &line(), Actor::User).is_err(), "and its line is the run's again");
    // A ticket that closes is fenced like a run.
    let second = b.store.create_task(b.ws, "second", Actor::User).unwrap();
    let definition = Definition::ticket();
    let policy_pin = b.store.workflow_ticket_bundle(&definition).unwrap();
    assert!(b.apply("second", Command::Enqueue { item: second.key.clone(), policy_pin, resource: "own-second".into(),
        dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition }).result.is_ok());
    assert_eq!(b.resting(), vec![second.id]);
    assert!(b.apply("close", Command::Move { item: second.key.clone(), to: "done".into() }).result.is_ok());
    assert!(b.resting().is_empty(), "a closed ticket leaves it");
    assert!(b.store.set_block(second.id, b.other, None).is_err(), "a closed ticket is fenced");
}

/// The marker is the engine's own record: a write the projection makes to a run's card, closing it with an open
/// wait it can't keep, still goes through. The guards it lifts include the new wait fence.
#[test]
fn closing_a_ticket_clears_what_it_held() {
    let b = board();
    let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
    s.set_wait(t, Some(Wait::Parked), user).unwrap();
    s.record_worker(t, &worker("a1"), user).unwrap();
    assert!(b.apply("close", Command::Move { item: b.ticket.key.clone(), to: "done".into() }).result.is_ok(), "the ticket closes");
    let task = s.get_task(t).unwrap();
    assert_eq!(task.status, TaskStatus::Done);
    assert!(task.wait.is_none(), "the wait went with it");
    assert!(s.workers_for(t).unwrap().iter().all(|w| w.ended_at.is_some()), "and its subagent");
}

/// The guards themselves, under any code path: raw writes to each record a ticket at rest keeps pass, and the same
/// writes to a run's card abort.
#[test]
fn the_guards_pass_a_ticket_at_rest_and_hold_a_run() {
    let b = board();
    let s = &b.store;
    let other = b.other.as_bytes().to_vec();
    let agent = { s.record_worker(b.other, &worker("seed"), Actor::User).unwrap();
        s.conn().query_row("SELECT agent_id FROM ticket_work WHERE task_id=?1", [&other], |r| r.get::<_, Vec<u8>>(0)).unwrap() };
    for (card, open) in [(b.ticket.id, true), (b.run, false)] {
        let id = card.as_bytes().to_vec();
        // Each statement binds only the parameters it names: the card, the other card, the agent.
        let bind = |c: &Connection, sql: &str| -> rusqlite::Result<()> {
            let mut q = c.prepare(sql)?;
            let n = q.parameter_count();
            q.execute(rusqlite::params_from_iter([&id, &other, &agent].into_iter().take(n))).map(|_| ())
        };
        let run = |sql: &str| bind(&s.conn(), sql);
        let steps: [(&str, &str); 9] = [
            ("line insert", "INSERT INTO ticket_lines (task_id, stage, stage_since, created_at, resource_version) VALUES (?1,'waiting',1,1,1)"),
            ("line update", "UPDATE ticket_lines SET plan_rank = 3 WHERE task_id = ?1"),
            ("work insert", "INSERT INTO ticket_work (agent_id, task_id, role, started_at, linked_by) VALUES (?3, ?1, 'build', 1, 'orchestrator')"),
            ("work update", "UPDATE ticket_work SET ended_at = 2 WHERE task_id = ?1"),
            ("block insert", "INSERT INTO task_blocks (task_id, blocked_by, reason) VALUES (?1, ?2, 'x')"),
            ("block update", "UPDATE task_blocks SET reason = 'y' WHERE task_id = ?1"),
            ("block delete", "DELETE FROM task_blocks WHERE task_id = ?1"),
            ("work delete", "DELETE FROM ticket_work WHERE task_id = ?1"),
            ("line delete", "DELETE FROM ticket_lines WHERE task_id = ?1"),
        ];
        for (what, sql) in steps {
            // A refused insert leaves no row for the next step to fence, so seed it past the guards.
            if !open && (sql.starts_with("UPDATE") || sql.starts_with("DELETE")) {
                let seed = match what.split(' ').next().unwrap() {
                    "line" => "INSERT OR IGNORE INTO ticket_lines (task_id, stage, stage_since, created_at, resource_version) VALUES (?1,'waiting',1,1,1)",
                    "work" => "INSERT OR IGNORE INTO ticket_work (agent_id, task_id, role, started_at, linked_by) VALUES (?3, ?1, 'build', 1, 'orchestrator')",
                    _ => "INSERT OR IGNORE INTO task_blocks (task_id, blocked_by, reason) VALUES (?1, ?2, 'x')",
                };
                let c = s.conn();
                let saved: Vec<String> = { let mut q = c.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND (name LIKE 'workflow_excludes_%' OR name LIKE 'engine_fence_%')").unwrap();
                    q.query_map([], |r| r.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap() };
                let names: Vec<String> = { let mut q = c.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND (name LIKE 'workflow_excludes_%' OR name LIKE 'engine_fence_%')").unwrap();
                    q.query_map([], |r| r.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap() };
                for n in &names { c.execute_batch(&format!("DROP TRIGGER {n}")).unwrap(); }
                bind(&c, seed).unwrap();
                for q in &saved { c.execute_batch(q).unwrap(); }
            }
            let done = run(sql);
            assert_eq!(done.is_err(), !open, "{} {what}: {done:?}", if open { "ticket" } else { "run" });
        }
    }
    // The column, on both: the engine's alone after release.
    for card in [b.ticket.id, b.run] {
        let moved = s.conn().execute("UPDATE tasks SET status='todo' WHERE id=?1", [card.as_bytes().as_slice()]);
        assert!(moved.is_err(), "a raw column write");
    }
}

/// ov-965 B1: Start would keep a ticket's open subagents and blocks and then fence them, so a stopped subagent
/// could never end (the daemon read "Stopping" for good) and a block could never clear. Start is refused while
/// either is open, as Enqueue is; once they are settled it goes through, and the run's own fences are intact.
#[test]
fn start_waits_for_a_tickets_subagents_and_blocks_to_settle() {
    let b = board();
    let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
    let tracker = Definition::tracker("owner");
    let start = |b: &Board, id: &str| b.apply(id, Command::Start { never_land: false, start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
        dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker.clone(), models: Default::default(), tree: None, with: vec![] }).result.is_ok();
    s.record_worker(t, &worker("a1"), user).unwrap();
    assert!(!start(&b, "start-1"), "an open subagent holds Start back");
    assert_eq!(b.resting(), vec![t], "and the ticket stays at rest");
    s.end_worker(t, "claude", Some("a1"), EndReason::Finished, user).unwrap_or_else(|e| panic!("so it can still end: {e:?}"));
    s.set_block(t, b.other, Some("because")).unwrap();
    assert!(!start(&b, "start-2"), "an open block holds Start back");
    s.unblock(t, b.other).unwrap_or_else(|e| panic!("so it can still clear: {e:?}"));
    assert!(start(&b, "start-3"), "settled, Start goes through");
    assert!(s.record_worker(t, &worker("a2"), user).is_err(), "and the run's records are fenced");
}

/// ov-1505: a block on a ticket that is done or cancelled holds nothing. ov-1485 was refused as `Held` over its
/// block on ov-1484, which had landed, while `task show` already read it as finished.
#[test]
fn a_block_on_a_finished_ticket_holds_no_start() {
    for closed in [TaskStatus::Done, TaskStatus::Cancelled] {
        let b = board();
        let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
        let tracker = Definition::tracker("owner");
        let still_open = s.create_task(b.ws, "still open", user).unwrap();
        let start = |id: &str| b.apply(id, Command::Start { never_land: false, start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
            dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker.clone(), models: Default::default(), tree: None, with: vec![] }).result;
        s.set_block(t, b.other, Some("lands first")).unwrap();
        s.set_block(t, still_open.id, None).unwrap();
        s.set_task_status(b.other, closed, user).unwrap();
        let Err(farcooler_workflow::Refusal::Held(why)) = start("start-1") else { panic!("{closed:?}: the open block still holds") };
        let finished = s.get_task(b.other).unwrap().key;
        assert!(why.contains(&format!("waits on {}", still_open.key)), "{closed:?}: {why}");
        assert!(!why.contains(&format!("waits on {finished};")), "{closed:?}: the finished one isn't named: {why}");
        s.set_task_status(still_open.id, closed, user).unwrap();
        let result = start("start-2");
        assert!(result.is_ok(), "{closed:?}: every blocker is finished, so the ticket starts: {result:?}");
    }
}

/// ov-1220: a Start held back by a block or an open subagent says which, and the command that settles it. ov-1187
/// was refused as a bare `Resource` five times, with an owner ask on it taking the blame, while what held it was a
/// block on a ticket still in review. The ask itself holds nothing: answered and moved on, the ticket starts.
#[test]
fn a_start_held_back_says_what_holds_it() {
    let b = board();
    let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
    let key = b.ticket.key.clone();
    let other = s.get_task(b.other).unwrap().key;
    let tracker = Definition::tracker("owner");
    let start = |b: &Board, id: &str| b.apply(id, Command::Start { never_land: false, start_load: None, item: key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
        dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker.clone(), models: Default::default(), tree: None, with: vec![] }).result;
    s.set_block(t, b.other, Some("waits on the spike")).unwrap();
    let Err(farcooler_workflow::Refusal::Held(why)) = start(&b, "start-1") else { panic!("a block is named") };
    assert!(why.contains(&format!("{key} waits on {other}")), "{why}");
    assert!(why.contains(&format!("`farcooler task block {key} --on {other} --clear`")), "{why}");
    s.unblock(t, b.other).unwrap();
    s.record_worker(t, &worker("a1"), user).unwrap();
    let Err(farcooler_workflow::Refusal::Held(why)) = start(&b, "start-2") else { panic!("a subagent is named") };
    assert!(why.contains("`farcooler agent end a1 --verdict stopped`"), "{why}");
    s.end_worker(t, "claude", Some("a1"), EndReason::Finished, user).unwrap();
    // An owner ask, answered with a ruling and moved on (ov-1187's own history), holds nothing.
    s.add_note(t, crate::models::NoteKind::Question, Actor::Manager, "Which way?", serde_json::json!({"options": ["this", "that"]})).unwrap();
    s.add_note(t, crate::models::NoteKind::Decision, Actor::Manager, "Ruling: this way.", serde_json::json!({})).unwrap();
    assert!(start(&b, "start-3").is_ok(), "settled, the ticket starts");
}

/// ov-970: a Start that takes other tickets as followers waits for their subagents as it does for its own, and a
/// follower is the run's from then on: no longer at rest, so its records are fenced like the lead's.
#[test]
fn a_follower_is_fenced_with_the_run_it_follows() {
    let b = board();
    let (s, user) = (&b.store, Actor::User);
    let follower = s.create_task(b.ws, "follower", user).unwrap();
    let definition = Definition::ticket();
    let policy_pin = s.workflow_ticket_bundle(&definition).unwrap();
    assert!(b.apply("follower", Command::Enqueue { item: follower.key.clone(), policy_pin, resource: "own-follower".into(),
        dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition }).result.is_ok());
    let tracker = Definition::tracker("owner");
    let start = |b: &Board, id: &str| b.apply(id, Command::Start { never_land: false, start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
        dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker.clone(), models: Default::default(), tree: None,
        with: vec![follower.key.clone()] }).result.is_ok();
    s.record_worker(follower.id, &worker("f1"), user).unwrap();
    assert!(!start(&b, "start-1"), "a follower's open subagent holds Start back");
    s.end_worker(follower.id, "claude", Some("f1"), EndReason::Finished, user).unwrap();
    assert!(start(&b, "start-2"), "settled, Start goes through");
    assert!(!b.resting().contains(&follower.id), "a follower isn't at rest");
    assert!(s.record_worker(follower.id, &worker("f2"), user).is_err(), "and its records are the run's");
}

/// ov-970: a follower's line goes where its run's goes, to the end. A landed run leaves it landed, and a
/// cancelled run hands it back at rest, its line waiting again, rather than cancelling a ticket nobody dropped.
#[test]
fn a_followers_line_ends_where_its_run_ends() {
    for landed in [true, false] {
        let b = board();
        let s = &b.store;
        let follower = s.create_task(b.ws, "follower", Actor::User).unwrap();
        let definition = Definition::ticket();
        let policy_pin = s.workflow_ticket_bundle(&definition).unwrap();
        assert!(b.apply("follower", Command::Enqueue { item: follower.key.clone(), policy_pin, resource: "own-follower".into(),
            dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition }).result.is_ok());
        let tracker = Definition::tracker("owner");
        assert!(b.apply("start", Command::Start { never_land: false, start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
            dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker, models: Default::default(), tree: None,
            with: vec![follower.key.clone()] }).result.is_ok());
        let seen = |t: uuid::Uuid| (s.get_task(t).unwrap().status, s.ticket_line(t).unwrap().stage);
        assert_eq!(seen(follower.id), seen(b.ticket.id), "it follows the run's column and line");
        let item = s.workflow_state(&b.ws.to_string()).unwrap().unwrap().items[&b.ticket.key].clone();
        let (grant, command) = if landed {
            (Grant::Decision { principal: "owner".into() }, Command::Approve { item: b.ticket.key.clone(), run: item.run, pin: item.pin, candidate: item.candidate })
        } else { (Grant::Controller, Command::Cancel { item: b.ticket.key.clone() , reason: None }) };
        assert!(b.apply_as("end", grant, command).result.is_ok(), "the run ends");
        if landed {
            // Approved, the checklist runs and passes.
            let state = s.workflow_state(&b.ws.to_string()).unwrap().unwrap();
            let item = &state.items[&b.ticket.key];
            let effect = item.pending.clone().unwrap();
            let claim = s.workflow_claim_effect(&state.workspace, &effect, "fixture", state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
            assert!(s.workflow_admit_effect(&claim, 1001).unwrap());
            let proof = farcooler_workflow::Evidence { candidate: item.candidate.clone().unwrap(), manifest: "m".into(), receipt: "r".into(),
                policy_pin: item.policy_pin.clone() };
            assert!(b.apply_as("passed", Grant::Operation { effect: effect.clone(), run: item.run.clone(), fence: item.fence },
                Command::Observe { item: b.ticket.key.clone(), effect, run: item.run.clone(), fence: item.fence,
                    outcome: farcooler_workflow::Outcome::Passed(proof) }).result.is_ok(), "the run lands");
        }
        if landed {
            assert_eq!(seen(b.ticket.id), (TaskStatus::Done, Stage::Landed));
            assert_eq!(seen(follower.id), (TaskStatus::Done, Stage::Landed), "it landed with its run");
        } else {
            assert_eq!(seen(b.ticket.id), (TaskStatus::Cancelled, Stage::Dropped));
            assert_eq!(seen(follower.id), (TaskStatus::Backlog, Stage::Waiting), "it's back where it was, waiting");
            assert!(b.resting().contains(&follower.id), "and at rest, the orchestrator's to place again");
        }
    }
}