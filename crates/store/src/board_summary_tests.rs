use super::*;
use crate::models::Actor;

fn board() -> (Store, Uuid, Uuid) {
    let store = Store::open_in_memory().unwrap();
    let repo = store.register_repository_for_test("board");
    let main = store.ensure_main_workspace(repo).unwrap().id;
    (store, repo, main)
}

fn changed(store: &Store, workspace: Uuid, since: u64) -> BoardDelta {
    store.board_changes(workspace, since).unwrap().delta.expect("the revision is still answerable")
}

fn ids(rows: &[SummaryRow]) -> Vec<Uuid> {
    rows.iter().map(|row| row.id).collect()
}

#[test]
fn only_what_changed_after_a_revision_is_sent() {
    let (store, _, main) = board();
    let [a, b] = ["a", "b"].map(|title| store.create_task(main, title, Actor::User).unwrap());
    let (first, rows) = store.board_summary(main).unwrap();
    assert_eq!(ids(&rows), [a.id, b.id]);
    assert!(first < (1 << 53), "a browser holds it exactly");
    assert_eq!(changed(&store, main, first), BoardDelta::default());

    store.set_task_status(b.id, TaskStatus::InProgress, Actor::User).unwrap();
    let second = store.board_revision(main).unwrap();
    assert!(second > first);
    let delta = changed(&store, main, first);
    assert_eq!(ids(&delta.changed), [b.id]);
    assert_eq!(delta.changed[0].status, TaskStatus::InProgress);

    let c = store.create_task(main, "c", Actor::User).unwrap();
    assert_eq!(ids(&changed(&store, main, first).changed), [b.id, c.id]);
    assert_eq!(ids(&changed(&store, main, second).changed), [c.id]);
}

#[test]
fn a_write_that_leaves_every_row_alike_leaves_the_revision() {
    let (store, _, main) = board();
    let a = store.create_task(main, "a", Actor::User).unwrap();
    let first = store.board_revision(main).unwrap();
    store.add_note(a.id, crate::models::NoteKind::Comment, Actor::User, "a note", serde_json::json!({})).unwrap();
    assert_eq!(store.board_revision(main).unwrap(), first);
}

#[test]
fn an_answered_question_moves_the_revision_and_only_a_persons_answer_counts() {
    use crate::models::NoteKind::{Answer, Question};
    let (store, _, main) = board();
    let a = store.create_task(main, "a", Actor::User).unwrap();
    let says = |kind, actor, body: &str| store.add_note(a.id, kind, actor, body, serde_json::json!({})).unwrap();
    let answered = || store.board_summary(main).unwrap().1[0].answered;
    says(Question, Actor::Manager, "Which one?");
    says(Answer, Actor::User, "The first.");
    assert!(!answered(), "only a ticket in Needs Decision waits on an answer");

    says(Question, Actor::Manager, "And now?");
    store.set_task_status(a.id, TaskStatus::NeedsDecision, Actor::Manager).unwrap();
    says(Answer, Actor::Manager, "An agent's answer is not the person's.");
    assert!(!answered());
    let before = store.board_revision(main).unwrap();
    says(Answer, Actor::User, "The second.");
    let delta = changed(&store, main, before);
    assert_eq!((ids(&delta.changed), delta.changed[0].answered), (vec![a.id], true));

    // A run that stops again asks again, a provider's limit included: it is the person's once more.
    says(Question, Actor::Runner, "The run failed at build.");
    assert!(!answered());
}

#[test]
fn a_reorder_sends_the_cards_whose_place_moved() {
    let (store, _, main) = board();
    let [a, b, c] = ["a", "b", "c"].map(|title| store.create_task(main, title, Actor::User).unwrap());
    let first = store.board_revision(main).unwrap();
    assert!(store.reorder_task(c.id, a.id, false).unwrap());
    let (_, rows) = store.board_summary(main).unwrap();
    assert_eq!(ids(&rows), [c.id, a.id, b.id]);
    assert!(ids(&changed(&store, main, first).changed).contains(&c.id));
}

#[test]
fn a_card_moved_or_deleted_is_named_as_gone() {
    let (store, repo, main) = board();
    let other = store.create_workspace(repo, "Other", "ot").unwrap().id;
    let [moves, goes, stays] = ["m", "g", "s"].map(|title| store.create_task(main, title, Actor::User).unwrap());
    let first = store.board_revision(main).unwrap();
    let there = store.board_revision(other).unwrap();

    store.move_tasks(&[moves.id], other, Actor::User).unwrap();
    store.conn().execute("DELETE FROM tasks WHERE id = ?1", [uuid_blob(goes.id)]).unwrap();
    let delta = changed(&store, main, first);
    assert_eq!(delta.moved_away, [moves.id]);
    assert_eq!(delta.removed, [goes.id]);
    assert!(delta.changed.is_empty(), "{:?}", delta.changed);
    assert_eq!(ids(&changed(&store, other, there).changed), [moves.id]);
    assert_eq!(ids(&store.board_summary(main).unwrap().1), [stays.id]);

    // Back again: it is a changed row, and no longer a departed one.
    store.move_tasks(&[moves.id], main, Actor::User).unwrap();
    let delta = changed(&store, main, first);
    assert!(delta.moved_away.is_empty());
    assert_eq!(ids(&delta.changed), [moves.id]);
}

#[test]
fn a_revision_this_run_never_issued_is_too_old() {
    let (store, _, main) = board();
    store.create_task(main, "a", Actor::User).unwrap();
    let first = store.board_revision(main).unwrap();
    for since in [0, 1, first - 1, first + 1] {
        assert_eq!(store.board_changes(main, since).unwrap(), BoardChanges { revision: first, delta: None }, "{since}");
    }
}

#[test]
fn a_row_names_the_harness_working_it() {
    let mut agents = HashMap::new();
    let (store, _, main) = board();
    let task = store.create_task(main, "a", Actor::User).unwrap().id;
    let id = uuid_blob(task);
    let conn = store.conn();
    for preset in ["claude:opus", "shell"] {
        harnesses(&conn, "SELECT ?1, ?2", params![id, preset], &mut agents).unwrap();
    }
    assert_eq!(agents.get(&task).map(String::as_str), Some("claude"));
    // The queries themselves run against the real schema.
    assert_eq!(read_rows(&conn, main).unwrap()[0].agent, "");
}
