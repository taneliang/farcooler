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

/// ov-2171: an engine's stop offers its options with a code, read back only as the option and what it is for.
#[test]
fn a_stops_button_names_the_commit_and_the_stop_and_nothing_else_reads_as_one() {
    let store = &crate::Store::open_in_memory().unwrap();
    let repo = store.register_repository_for_test("overnight");
    let board = store.ensure_main_workspace(repo).unwrap();
    let card = store.create_task(board.id, "Land it", Actor::User).unwrap();
    let commit = "0123456789abcdef0123456789abcdef01234567";
    let extra = json!({ "decider": "owner", "options": [ACCEPT, SEND_BACK], "stop": "run:3", "commit": commit });
    let asked = store.add_note(card.id, NoteKind::Question, Actor::Runner, "The run waits.", extra.clone()).unwrap();
    let stop = |key: &str, commit: Option<&str>| Stop { line: of_note(&asked).unwrap(), key: key.into(), place: key.into(), commit: commit.map(Into::into) };
    let said = offered(&asked);
    assert_eq!(said.iter().map(|(_, title)| title.as_str()).collect::<Vec<_>>(), [ACCEPT, SEND_BACK]);
    let accept = Answer::read(&said[0].0).unwrap();
    assert_eq!((accept.option, accept.bound_to(&stop("run:3", Some(commit)))), (ACCEPT, Bound::Here));
    assert_eq!(accept.bound_to(&stop("run:4", Some(commit))), Bound::MovedOn);
    assert_eq!(accept.bound_to(&stop("run:4", Some(&"f".repeat(40)))), Bound::NewerCommit);
    assert_eq!(accept.bound_to(&stop("run:4", None)), Bound::MovedOn);
    assert_eq!(Answer::read(" send  BACK ").map(|a| (a.option, a.bound_to(&stop("run:3", None)))), Some((SEND_BACK, Bound::NoCode)));
    for reply in ["Accepted", "Accept it", "Accept 0123", "Accept 0123456789ab", "Accepté", "", "é", "Retry with zzzzzzzz"] {
        assert_eq!(Answer::read(reply), None, "{reply}");
    }
    // Nobody but the engine asks as a stop, whatever a question's extra says.
    let forged = store.add_note(card.id, NoteKind::Question, Actor::Manager, "The run waits.", extra).unwrap();
    assert_eq!((stop_of(&forged), offered(&forged)[0].0.as_str()), (None, ACCEPT));
}
