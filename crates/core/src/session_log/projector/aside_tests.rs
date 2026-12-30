//! What nobody typed folds to a quiet line, and the owner's thread says nothing "couldn't be read" (ov-2229).
//! `quiet-thread` is the lines around that report in the owner's own transcript, a background task's end and two
//! check-ins, in order, with every word, id and path replaced; `quiet-others` is one line of each other kind there.

use serde_json::json;

use super::fixtures::*;
use super::rows::*;
use super::words::backfill;

const THREAD: &str = include_str!("fixtures/quiet-thread.jsonl");
const OTHERS: &str = include_str!("fixtures/quiet-others.jsonl");
const CHECK: &str = "Look over the board, and say what changed.";

fn asides(p: &super::Projection) -> Vec<(TurnOrigin, Option<Aside>)> {
    turns(p).iter().map(|(_, t)| (t.origin, t.aside)).collect()
}

#[test]
fn the_reported_thread_has_no_gap_and_its_check_ins_are_named() {
    assert!(THREAD.contains(r#""type":"session-owner""#), "the entry that couldn't be read");
    let p = fold(THREAD);
    assert_eq!(p.stats().gaps, 0);
    assert!(!p.rows().iter().any(|r| matches!(r.kind, RowKind::Gap(_))), "{:?}", p.rows());
    let check = (TurnOrigin::Scheduled, Some(Aside::CheckIn));
    assert_eq!(asides(&p), [(TurnOrigin::Notification, Some(Aside::Task)), check, check]);
    // It opens to the whole prompt.
    assert_eq!(turns(&p)[1].1.prompt, CHECK);
}

#[test]
fn a_persons_turn_is_never_an_aside() {
    let p = fold(OTHERS);
    assert_eq!(p.stats().gaps, 0);
    assert_eq!(
        asides(&p),
        [(TurnOrigin::Typed, None), (TurnOrigin::Queued, None), (TurnOrigin::System, Some(Aside::Report)), (TurnOrigin::System, Some(Aside::Reminder))]
    );
    // Whatever they pasted, and even in a check-in's own words.
    for text in ["<system-reminder>x</system-reminder>", "<agent-message from=\"a\">x</agent-message>", CHECK] {
        let mut p = fold(THREAD);
        let line = json!({ "type": "user", "promptId": "typed", "uuid": "u-typed", "promptSource": "typed", "turnOrigin": "human", "message": { "content": text } });
        p.fold_line(line.to_string().as_bytes());
        let t = turn(&p, "turn:typed");
        assert_eq!((t.origin, t.aside, t.prompt.as_str()), (TurnOrigin::Typed, None, text));
    }
}

/// Claude queues a check-in, and its hook reports it, with nothing to say no person typed it. Once the schedule has
/// fired the same words are its own, so they never show as the person's message on the way.
#[test]
fn a_check_in_on_its_way_is_not_shown_as_typed() {
    let mut p = fold(THREAD);
    let queued = json!({ "type": "queue-operation", "operation": "enqueue", "timestamp": "2026-12-29T22:45:00.000Z", "content": CHECK });
    p.fold_line(queued.to_string().as_bytes());
    assert!(!p.rows().iter().any(|r| matches!(&r.kind, RowKind::Queued(_)) && !r.retracted));
    p.hook("UserPromptSubmit", &json!({ "prompt_id": "next", "prompt": CHECK }), 1);
    assert_eq!(turn(&p, "turn:next").aside, Some(Aside::CheckIn));
    // Typed after all: the transcript has the last word.
    let line = json!({ "type": "user", "promptId": "next", "uuid": "u-next", "promptSource": "typed", "turnOrigin": "human", "message": { "content": CHECK } });
    p.fold_line(line.to_string().as_bytes());
    assert_eq!((turn(&p, "turn:next").origin, turn(&p, "turn:next").aside), (TurnOrigin::Typed, None));
    // Another message still waits in the queue as the person's.
    let queued = json!({ "type": "queue-operation", "operation": "enqueue", "content": "And the other one?" });
    p.fold_line(queued.to_string().as_bytes());
    assert!(p.rows().iter().any(|r| matches!(&r.kind, RowKind::Queued(q) if q.text == "And the other one?")));
}

/// A message a running turn takes becomes no turn of its own, so its `Queued` row is all that shows it: one a person
/// typed in a check-in's exact words is there, and only the transcript's word that nobody typed it takes it away. The
/// lines have the real transcript's fields and order.
#[test]
fn a_persons_message_in_a_check_ins_words_taken_mid_turn_still_shows() {
    let sent = |reason: &str, attachment: Option<serde_json::Value>| {
        let mut p = fold(THREAD);
        let mut lines = vec![
            json!({ "type": "queue-operation", "operation": "enqueue", "timestamp": "2026-12-29T22:45:00.000Z", "content": CHECK }),
            json!({ "type": "queue-operation", "operation": "remove", "timestamp": "2026-12-29T22:45:05.000Z", "content": CHECK, "reason": reason, "commandUuid": "quiet-c", "deliveryId": "quiet-d" }),
        ];
        if let Some(mut attachment) = attachment {
            attachment["type"] = "queued_command".into();
            attachment["commandMode"] = "prompt".into();
            attachment["source_uuid"] = "quiet-c".into();
            lines.push(json!({ "type": "attachment", "uuid": "u-taken", "timestamp": "2026-12-29T22:45:05.010Z", "attachment": attachment }));
        }
        for line in lines {
            p.fold_line(line.to_string().as_bytes());
        }
        let shown = p.rows().iter().filter(|r| !r.retracted);
        shown.filter_map(|r| match &r.kind { RowKind::Queued(q) => Some((q.text.clone(), q.state)), _ => None }).collect::<Vec<_>>()
    };
    let theirs = [(CHECK.to_string(), QueuedState::Sent)];
    // Its prompt is a list of blocks when they sent a picture, and often when they didn't.
    let blocks = json!([{ "type": "text", "text": CHECK }]);
    for prompt in [json!(CHECK), blocks] {
        assert_eq!(sent("absorbed_mid_turn", Some(json!({ "prompt": prompt, "origin": { "kind": "human" }, "humanTurn": true }))), theirs);
    }
    // With no word of who sent it, it may be theirs.
    assert_eq!(sent("absorbed_mid_turn", Some(json!({ "prompt": CHECK }))), theirs);
    assert_eq!(sent("delivered_to_agent", None), theirs);
    // The schedule's own, by any of the ways the transcript says so.
    for says in [json!({ "isMeta": true }), json!({ "humanTurn": false }), json!({ "origin": { "kind": "scheduled" } })] {
        let mut attachment = says.clone();
        attachment["prompt"] = CHECK.into();
        assert_eq!(sent("absorbed_mid_turn", Some(attachment)), [], "{says}");
    }
    // Taken back to the input box: never sent.
    assert_eq!(sent("", None), []);
}

/// An older daemon's rows don't say; the client works out the same answer.
#[test]
fn an_older_daemons_rows_are_named_the_same() {
    for text in [THREAD, OTHERS] {
        for (row, turn) in turns(&fold(text)) {
            let now = serde_json::to_value(row).unwrap();
            let mut old = now.clone();
            old["kind"]["Turn"].as_object_mut().unwrap().remove("aside");
            backfill(&mut old);
            assert_eq!(old, now, "{:?}", turn.origin);
        }
    }
}
