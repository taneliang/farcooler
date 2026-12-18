//! ov-1977: a move to Needs Decision stands on a wait line, or is refused.
use super::*;
use crate::models::Actor;
use serde_json::json;

fn refused(r: Result<()>) -> bool { matches!(r, Err(DomainError::Conflict { what: "no_wait_line" })) }

#[test]
fn a_move_to_needs_decision_without_a_wait_line_is_refused() {
    let store = &crate::Store::open_in_memory().unwrap();
    let repo = store.register_repository_for_test("overnight");
    let board = store.ensure_main_workspace(repo).unwrap();
    let card = store.create_task(board.id, "Pick a library", Actor::User).unwrap();
    let to = TaskStatus::NeedsDecision;

    // Nothing on the card says why: refused. Any other move goes on.
    assert!(refused(refuse_without(store, card.id, to)));
    assert!(refuse_without(store, card.id, TaskStatus::InReview).is_ok());
    // A comment, or a question missing any of its three parts, is not a wait line.
    store.add_note(card.id, NoteKind::Comment, Actor::Manager, "Stuck", json!({})).unwrap();
    assert!(refused(refuse_without(store, card.id, to)));
    store.add_note(card.id, NoteKind::Question, Actor::Manager, "Which library?", json!({ "options": ["serde"] })).unwrap();
    assert!(refused(refuse_without(store, card.id, to)), "no decider");
    store.add_note(card.id, NoteKind::Question, Actor::Manager, "Which library?", json!({ "decider": "owner" })).unwrap();
    assert!(refused(refuse_without(store, card.id, to)), "no choices");
    store.add_note(card.id, NoteKind::Question, Actor::Manager, "…", json!({ "decider": " ", "options": [" "] })).unwrap();
    assert!(refused(refuse_without(store, card.id, to)), "blank decider and choices");

    // Reason, decider and choices: the move goes on, and the row reads the line.
    let asked = store.add_note(card.id, NoteKind::Question, Actor::Manager, "Which library parses the config?\nBoth are maintained.",
        json!({ "decider": "owner", "options": ["serde", "toml_edit"] })).unwrap();
    assert!(refuse_without(store, card.id, to).is_ok());
    let line = of_note(&asked).unwrap();
    assert_eq!(line.row_text(), "Which library parses the config? · owner decides: serde or toml_edit\n\nBoth are maintained.");

    // Once a person answers it, it no longer holds a card there: a new stop needs a new line.
    store.add_note(card.id, NoteKind::Answer, Actor::User, "serde", json!({})).unwrap();
    assert!(refused(refuse_without(store, card.id, to)));
}
