//! ov-940, ov-949: the engine's binding (`engine_manual_delivery`) is how an
//! answer, an ended hold and a runner notice reach the orchestrator. Each is told
//! exactly once; every row queued before the engine took over stays inert history.
use crate::Store;
use crate::models::{Actor, NoteKind};

struct World { _tmp: tempfile::TempDir, store: Store, task: uuid::Uuid, held: uuid::Uuid }

/// A board with an answer wake, a hold wake, a message and a pending notice from before the engine, none of them bound.
fn world() -> World {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("db.sqlite");
    let store = Store::open(&path).unwrap();
    let repo = store.register_repository_for_test("Delivery");
    let ws = store.ensure_main_workspace(repo).unwrap();
    let task = store.create_task(ws.id, "asks", Actor::User).unwrap().id;
    let held = store.create_task(ws.id, "held", Actor::User).unwrap().id;
    for table in ["answer_wakes", "hold_wakes", "message_wakes"] {
        let note = store.add_note(task, NoteKind::Comment, Actor::User, "before the engine", serde_json::json!({})).unwrap().id;
        crate::testing::behind_fences(&store, &[table], |c| c.execute(&format!("INSERT INTO {table}(note_id,task_id,enqueued_at) VALUES(?1,?2,1)"),
            [note.as_bytes().as_slice(), task.as_bytes().as_slice()]).unwrap());
    }
    notice(&store, "old-notice", 1);
    store.conn().execute("INSERT INTO engine_notice_eligibility SELECT 1, MAX(sequence) FROM workflow_notice_outbox", []).unwrap();
    World { _tmp: tmp, store, task, held }
}
fn notice(store: &Store, id: &str, revision: i64) {
    let c = store.conn();
    c.execute_batch("PRAGMA foreign_keys=OFF").unwrap();
    c.execute("INSERT INTO workflow_notice_outbox(id,workspace,revision,payload,payload_hash) VALUES(?1,'w',?2,'{}',?1)", rusqlite::params![id, revision]).unwrap();
    c.execute_batch("PRAGMA foreign_keys=ON").unwrap();
}
fn hold_due(store: &Store, task: uuid::Uuid) {
    store.conn().execute("UPDATE tasks SET wait_kind='until', wait_until=?2 WHERE id=?1",
        rusqlite::params![task.as_bytes().as_slice(), crate::tasks::now_millis() - 1]).unwrap();
}

#[test]
fn an_answer_is_told_exactly_once_and_old_answers_stay_history() {
    let w = world();
    let store = &w.store;
    assert!(store.pending_answer_wakes().unwrap().is_empty(), "the old answer is inert history");
    assert!(store.conn().execute("INSERT INTO answer_wakes(note_id,task_id,enqueued_at) VALUES(x'0102',?1,1)", [w.task.as_bytes().as_slice()]).is_err(), "an unbound row is still fenced");
    let (note, queued) = store.add_note_waking(w.task, NoteKind::Answer, Actor::User, "yes, ship it", serde_json::json!({}), None, false).unwrap();
    assert!(queued, "the answer is queued through the engine");
    let pending = store.pending_answer_wakes().unwrap();
    assert_eq!(pending.len(), 1, "only the new one");
    assert_eq!(pending[0].note, note.id);
    assert!(store.claim_wake(&pending[0]).unwrap());
    assert!(!store.claim_wake(&pending[0]).unwrap(), "typed at most once");
    assert!(store.finish_wake(&pending[0], crate::Delivery::Told, None).unwrap().is_some());
    assert!(store.finish_wake(&pending[0], crate::Delivery::Told, None).unwrap().is_none(), "finished once");
    assert!(store.pending_answer_wakes().unwrap().is_empty());
    assert!(!store.any_pending_answer_wake().unwrap(), "and the cheap probe agrees; the old row is not pending");
    let rows: i64 = store.conn().query_row("SELECT count(*) FROM answer_wakes", [], |r| r.get(0)).unwrap();
    assert_eq!(rows, 2, "history kept");
}

#[test]
fn a_hold_that_ends_wakes_the_orchestrator_once() {
    let w = world();
    let store = &w.store;
    hold_due(store, w.held);
    assert!(store.pending_hold_wakes().unwrap().is_empty(), "the hold wake from before the engine is inert history");
    let released = store.release_due_holds(crate::tasks::now_millis()).unwrap();
    assert_eq!(released.len(), 1);
    let pending = store.pending_hold_wakes().unwrap();
    assert_eq!(pending.len(), 1, "the orchestrator is told");
    assert_eq!(pending[0].note, released[0].1.id);
    assert!(store.release_due_holds(crate::tasks::now_millis()).unwrap().is_empty(), "a hold lets go once");
    assert_eq!(store.pending_hold_wakes().unwrap().len(), 1, "so there is still one wake");
    assert!(store.claim_wake(&pending[0]).unwrap() && !store.claim_wake(&pending[0]).unwrap());
    assert!(store.finish_wake(&pending[0], crate::Delivery::Told, Some("Told the orchestrator.")).unwrap().is_some());
    assert!(store.pending_hold_wakes().unwrap().is_empty());
}

#[test]
fn a_runner_notice_is_told_once_and_folds_into_the_one_waiting() {
    let w = world();
    let store = &w.store;
    assert!(store.pending_message_wakes().unwrap().is_empty(), "the old message is inert history");
    let first = store.send_runner_notice(w.task, "Agent 2 ended.", serde_json::json!({})).unwrap();
    assert_eq!(store.pending_message_wakes().unwrap().len(), 1);
    let second = store.send_runner_notice(w.task, "Agent 3 never started.", serde_json::json!({})).unwrap();
    let pending = store.pending_message_wakes().unwrap();
    assert_eq!(pending.len(), 1, "never dropped behind another of its own: folded into one");
    assert_eq!(pending[0].note, second.id);
    assert!(pending[0].body.contains("Agent 2 ended."), "and it says both: {}", pending[0].body);
    assert_ne!(first.id, second.id);
    assert!(store.claim_wake(&pending[0]).unwrap() && !store.claim_wake(&pending[0]).unwrap());
    assert!(store.send_runner_notice(w.task, "Agent 4 ended.", serde_json::json!({})).is_ok(), "one being typed is left to finish");
    assert_eq!(store.pending_message_wakes().unwrap().len(), 2);
    assert!(store.send_manual_message(w.task, Actor::Runner, "x", None, serde_json::json!({})).is_err(), "a manual message is still never the runner's");
}

#[test]
fn manual_delivery_is_fresh_bound_and_never_revives_old_queue_rows() {
    let World { store, task, .. } = &world();
    let task = *task;
    assert!(store.pending_message_wakes().unwrap().is_empty(), "the old queued row is inert history");
    assert_eq!(store.conn().query_row("SELECT count(*) FROM message_wakes", [], |r| r.get::<_, i64>(0)).unwrap(), 1, "and is retained");
    assert!(store.conn().execute("UPDATE message_wakes SET claimed_at=1", []).is_err(), "old row cannot be claimed");
    assert!(store.conn().execute("INSERT INTO message_wakes(note_id,task_id,enqueued_at) VALUES(x'0102',?1,1)", [task.as_bytes().as_slice()]).is_err(), "a row with no binding stays fenced");
    assert!(store.send_manual_message(task, Actor::Runner, "x", None, serde_json::json!({})).is_err(), "never the runner");
    let note = store.send_manual_message(task, Actor::User, "fresh manual", None, serde_json::json!({})).unwrap();
    let pending = store.pending_message_wakes().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].note, note.id);
    assert!(store.conn().execute("UPDATE message_wakes SET claimed_at=5 WHERE note_id=?1", [note.id.as_bytes().as_slice()]).is_ok(), "the bound row is claimable");
    assert!(store.pending_answer_wakes().unwrap().is_empty() && store.pending_hold_wakes().unwrap().is_empty());
}
#[test]
fn manual_binding_is_immutable() {
    let World { store, task, .. } = &world();
    let task = *task;
    store.send_manual_message(task, Actor::User, "bound", None, serde_json::json!({})).unwrap();
    let c = store.conn();
    assert!(c.execute("UPDATE engine_manual_delivery SET task_id=x'02'", []).is_err(), "bindings are immutable");
    assert!(c.execute("DELETE FROM engine_manual_delivery", []).is_err(), "and permanent");
}
#[test]
fn notice_eligibility_floor_keeps_retained_pending_history_out_of_the_consumer() {
    let World { store, .. } = &world();
    assert!(store.workflow_pending_notices(0).unwrap().is_empty(), "retained pending notice is not rediscovered");
    assert_eq!(store.conn().query_row("SELECT state FROM workflow_notice_outbox WHERE id='old-notice'", [], |r| r.get::<_, String>(0)).unwrap(), "pending", "and stays intact");
    assert!(!crate::engine_manual::notice_eligible(&store.conn(), "old-notice").unwrap());
    notice(store, "new-notice", 2);
    assert!(crate::engine_manual::notice_eligible(&store.conn(), "new-notice").unwrap());
}
