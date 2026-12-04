use serde_json::{Value, json};

use super::{Index, Match, matches};

fn found<'a>(text: &'a str, known: &[&str]) -> Vec<Match<'a>> {
    matches(text, |key| known.contains(&key))
}

/// The cases every client reads (ov-196), here for the browser's terminal.
#[test]
fn the_shared_key_link_fixture_reads_the_same() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../../test/fixtures/task-key-links.json")).unwrap();
    let known: Vec<&str> = fixture["known"].as_array().unwrap().iter().map(|k| k.as_str().unwrap()).collect();
    let cases = fixture["cases"].as_array().unwrap();
    assert!(cases.len() > 20);
    for case in cases {
        let text = case["text"].as_str().unwrap();
        let said: Vec<_> = found(text, &known).into_iter().map(|m| json!({"start": m.start, "key": m.key})).collect();
        assert_eq!(Value::from(said), case["links"], "{text:?}");
    }
}

/// A workspace's prefix is whatever the runner holds: one letter, eight
/// characters, digits in it, or a derived one that starts with a digit.
#[test]
fn a_key_under_any_prefix_the_boards_hold_is_found() {
    let known = ["t-1", "bil2-30", "abcdefgh-4", "3a-9"];
    let said: Vec<_> = found("t-1 bil2-30 abcdefgh-4 (3a-9)", &known).into_iter().map(|m| m.key).collect();
    assert_eq!(said, known);
}

fn board(tasks: Value) -> Value {
    json!({ "tasks": tasks })
}

fn task(id: &str, key: &str, title: &str, status: &str) -> Value {
    json!({"id": id, "key": key, "title": title, "status": status})
}

#[test]
fn a_hit_carries_the_card_and_its_place_in_utf16() {
    let index = Index::from_boards([("w1".to_owned(), board(json!([task("a", "ov-7", "Fix the login", "in_review")])))]);
    let lines = vec!["nothing here".to_owned(), "😀 see ov-7.".to_owned()];
    assert_eq!(
        index.find(&lines, None),
        json!([{"line": 1, "start": 7, "length": 4, "key": "ov-7", "title": "Fix the login",
            "status": "In Review", "workspace": "w1", "task": "a"}])
    );
}

/// Two repositories' boards can hold one key: the terminal's own workspace
/// wins, else the first board read.
#[test]
fn the_workspace_on_screen_wins_a_key_two_boards_hold() {
    let index = Index::from_boards([
        ("w1".to_owned(), board(json!([task("a", "ov-1", "One", "todo")]))),
        ("w2".to_owned(), board(json!([task("b", "ov-1", "Two", "done")]))),
    ]);
    let lines = vec!["ov-1".to_owned()];
    assert_eq!(index.find(&lines, Some("w2"))[0]["title"], "Two");
    assert_eq!(index.find(&lines, Some("w9"))[0]["title"], "One");
    assert_eq!(index.find(&lines, None)[0]["title"], "One");
}

#[test]
fn the_index_crosses_to_the_page_and_back() {
    let index = Index::from_boards([("w1".to_owned(), board(json!([task("a", "ov-1", "One", "someday")])))]);
    let lines = ["ov-1".to_owned()];
    let back: Index = serde_json::from_str(&serde_json::to_string(&index).unwrap()).unwrap();
    assert_eq!(back.find(&lines, None), index.find(&lines, None));
    // A status this build doesn't know is left unsaid, never guessed.
    assert_eq!(back.find(&lines, None)[0]["status"], Value::Null);
}
