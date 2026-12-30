//! What claude said is shown once, in its own words (ov-2241).
//!
//! `own-words.jsonl` is the stretch the owner reported, claude 2.1.346: record
//! order, types, times and marks as written, with every word, id, path and
//! picture replaced. No hook was kept for it, so `own-words-hooks.jsonl` is its
//! hooks as the same claude fired them in a recorded session of our own: a
//! text's `MessageDisplay` after the `PreToolUse` that follows it, and none for
//! a progress update.

use serde_json::{json, Value};

use super::fixtures::*;
use super::rows::*;
use super::Projection;
use crate::session_log::claude::{parse_iso8601_millis, parse_line};
use crate::session_log::TurnEvent;

const THREAD: &str = include_str!("fixtures/own-words.jsonl");
const HOOKS: &str = include_str!("fixtures/own-words-hooks.jsonl");

enum Event {
    Line(String),
    Hook(String, Value, i64),
}

/// The stretch as the daemon hears it, each hook and record at its own time.
fn heard(keep: impl Fn(&Value) -> bool) -> Vec<Event> {
    let mut events = Vec::new();
    let mut last = 0;
    for line in THREAD.lines() {
        let record: Value = serde_json::from_str(line).unwrap();
        last = record["timestamp"].as_str().and_then(parse_iso8601_millis).unwrap_or(last).max(last);
        if keep(&record) {
            events.push((last, Event::Line(line.to_string())));
        }
    }
    for line in HOOKS.lines() {
        let hook: Value = serde_json::from_str(line).unwrap();
        let at = hook["t"].as_i64().unwrap();
        events.push((at, Event::Hook(hook["event"].as_str().unwrap().to_string(), hook["p"].clone(), at)));
    }
    events.sort_by_key(|(at, _)| *at);
    events.into_iter().map(|(_, e)| e).collect()
}

fn play(p: &mut Projection, event: &Event) {
    match event {
        Event::Line(line) => p.fold_line(line.as_bytes()),
        Event::Hook(name, payload, at) => {
            p.hook(name, payload, *at);
        }
    }
}

/// What the thread shows of the words and the calls, in order.
fn thread(p: &Projection) -> Vec<String> {
    p.rows()
        .iter()
        .filter(|r| !r.retracted)
        .filter_map(|r| match &r.kind {
            RowKind::Prose(t) => Some(t.text.clone()),
            RowKind::Tool(t) => Some(t.summary.clone()),
            _ => None,
        })
        .collect()
}

const SHOWN: [&str; 19] = [
    "All done with the shelf.",
    "Step 1",
    "Step 2",
    "First words: looking at the pond.",
    "The pond is clear, and nine frogs were counted.",
    "Step 3",
    "Note one: the gate was open since noon.",
    "Step 4",
    "Note two: the fence is short by a plank.",
    "Step 5",
    "Note three: the well is deep enough.",
    "Step 6",
    "I'm sorting the seeds next.",
    "Every seed is sorted, and two jars are left.",
    "Step 7",
    "Note four: the bell rope is frayed.",
    "Step 8",
    "Step 9",
    "Next is the kettle, then the lamp.",
];

#[test]
fn the_reported_stretch_shows_each_text_once_and_every_update() {
    let mut p = Projection::new();
    for event in heard(|_| true) {
        play(&mut p, &event);
        let mut said: Vec<String> = thread(&p);
        let all = said.len();
        said.sort();
        said.dedup();
        assert_eq!(said.len(), all, "no moment shows a text twice: {:?}", thread(&p));
    }
    assert_eq!(thread(&p), SHOWN);
    assert!(p.rows().iter().all(|r| !r.provisional), "every row is confirmed: {:?}", p.rows());
}

#[test]
fn a_prompt_of_a_picture_alone_is_its_own_turn() {
    let mut p = Projection::new();
    heard(|_| true).iter().for_each(|e| play(&mut p, e));
    let turns = turns(&p);
    assert_eq!(turns.iter().map(|(r, _)| r.id.as_str()).collect::<Vec<_>>(), ["turn:p1", "turn:p2", "turn:p3"]);
    assert_eq!((turns[1].1.prompt.as_str(), turns[1].1.images.len()), ("", 1), "its picture is what it shows");
    assert!(turns.iter().all(|(_, t)| t.outcome == Some(TurnOutcome::Finished)));
    // The same read back from the file alone, as after a restart.
    let p = fold(THREAD);
    assert_eq!(thread(&p), SHOWN);
    assert_eq!(turn_ids(&p), ["turn:p1", "turn:p2", "turn:p3"]);
}

fn turn_ids(p: &Projection) -> Vec<&str> {
    turns(p).iter().map(|(r, _)| r.id.as_str()).collect()
}

/// A prompt whose record the fold can't read (its line is over the cap) is
/// known by its hook alone. Its replies are still that turn's, once each.
#[test]
fn a_prompt_only_its_hook_heard_repeats_nothing() {
    for untimed in [false, true] {
        let mut p = Projection::new();
        for event in heard(|r| r["promptSource"].is_null() || r["promptId"] != "p2") {
            // An SDK session, or one cut off, writes no `turn_duration`.
            if untimed && matches!(&event, Event::Line(l) if l.contains("turn_duration")) {
                continue;
            }
            play(&mut p, &event);
        }
        assert_eq!(thread(&p), SHOWN, "untimed: {untimed}");
        if !untimed {
            assert_eq!(turn_ids(&p), ["turn:p1", "turn:p2", "turn:p3"]);
        }
    }
}

fn thinking(display: Option<&str>, text: &str) -> Value {
    let mut record = json!({"type":"assistant","uuid":"a1","timestamp":"2026-10-06T10:00:01Z","message":{"content":[{"type":"thinking","thinking":text,"signature":"c2ln"}],"stop_reason":"tool_use"}});
    if let Some(display) = display {
        record["thinkingDisplay"] = json!(display);
    }
    record
}

#[test]
fn private_thinking_is_never_shown() {
    for display in [None, Some("summarized"), Some("titles"), Some("omitted"), Some("a new one")] {
        let line = thinking(display, "Hidden words.").to_string();
        let p = fold(&line);
        assert!(prose(&p).is_empty(), "{display:?}");
        assert!(!serde_json::to_string(p.rows()).unwrap().contains("Hidden"), "{display:?}");
        assert!(p.rows().iter().any(|r| matches!(r.kind, RowKind::Thinking(_))), "said plainly as thinking: {display:?}");
        assert_eq!(parse_line(&line), Vec::new(), "nor in the feed: {display:?}");
    }
    let empty = thinking(Some("updates"), " ").to_string();
    assert!(prose(&fold(&empty)).is_empty());
    assert_eq!(parse_line(&empty), Vec::new());
}

#[test]
fn an_update_is_something_said_in_the_feed_too_and_never_the_answer() {
    let mut record = thinking(Some("updates"), "The gate is open.");
    record["message"]["stop_reason"] = json!("end_turn");
    let said = |text: &str, conclusion| TurnEvent::Said { text: text.into(), conclusion };
    assert_eq!(parse_line(&record.to_string()), [said("The gate is open.", false)]);
    let shown = fold(&record.to_string());
    assert!(!prose(&shown)[0].1.conclusion);
    record["message"]["content"].as_array_mut().unwrap().insert(0, json!({"type":"text","text":"It is done."}));
    assert_eq!(parse_line(&record.to_string()), [said("It is done.", true), said("The gate is open.", false)]);
}

fn flush(index: u64, delta: &str, last: bool) -> Value {
    json!({"prompt_id":"p1","turn_id":"t1","message_id":"m1","index":index,"delta":delta,"final":last})
}

fn prompt() -> String {
    json!({"type":"user","promptId":"p1","promptSource":"typed","timestamp":"2026-10-06T10:00:00Z","message":{"role":"user","content":"go"}}).to_string()
}

/// Each hook is its own process: a message's last flush came before its first
/// in both recorded sessions.
#[test]
fn flushes_out_of_order_are_put_back_in_order() {
    let said = json!({"type":"assistant","uuid":"a1","timestamp":"2026-10-06T10:00:02Z","message":{"content":[{"type":"text","text":"One.\nTwo.\nThree."}],"stop_reason":"end_turn"}}).to_string();
    for written_first in [false, true] {
        let mut p = fold(&prompt());
        if written_first {
            p.fold_line(said.as_bytes());
        }
        p.hook("MessageDisplay", &flush(2, "Three.", true), 1);
        assert_eq!(prose(&p).len(), usize::from(written_first), "words that begin mid-message wait");
        p.hook("MessageDisplay", &flush(0, "One.\n", false), 2);
        p.hook("MessageDisplay", &flush(1, "Two.\n", false), 3);
        assert_eq!(prose(&p).len(), 1);
        assert_eq!(prose(&p)[0].1.text, "One.\nTwo.\nThree.");
        if !written_first {
            p.fold_line(said.as_bytes());
        }
        assert_eq!(prose(&p).len(), 1);
        assert!(!prose(&p)[0].0.provisional);
    }
}

/// A reply cut off is the hook's alone to tell; an update written in the same
/// turn is no copy of it.
#[test]
fn a_cut_off_reply_is_not_taken_for_an_update() {
    let mut p = fold(&prompt());
    p.fold_line(thinking(Some("updates"), "The gate is open.").to_string().as_bytes());
    p.hook("MessageDisplay", &flush(0, "Half a reply\n", false), 1);
    p.fold_line(json!({"type":"user","timestamp":"2026-10-06T10:00:02Z","message":{"content":[{"type":"text","text":"[Request interrupted by user]"}]}}).to_string().as_bytes());
    assert_eq!(thread(&p), ["The gate is open.", "Half a reply\n"]);
}
