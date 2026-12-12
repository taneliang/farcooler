//! What Glacier's orchestrator pane (ov-1743) shows of a thread, from the core.
//!
//! The runner's projector rows (`agent.rows`, `agent.rows_follow`, in the
//! shape `rows_json` gives the browser) become the pane's `row` entities, in
//! the browser's `Changes` shape, so the web client draws what it is sent and
//! words nothing itself (R-112):
//!
//! - `turn`: the person's message, as typed. `working` is set on the newest
//!   turn while the orchestrator is on it, which is what turns Send into Stop.
//! - `prose`: what the orchestrator said.
//! - `tool`: one line for a call or a subagent, `state` run, done or fail:
//!   the newest one in a working turn is the pane's faint last line.
//! - `at`: when it happened, where the row says, so the pane can place a
//!   landing among the rows.
//! - `notice`: anything nobody typed (a compaction, a held message, an ask
//!   the orchestrator made, now one line: its card is Needs you's).
//!
//! Thinking, the composer's hint and the task list are not drawn in the pane
//! (ov-1751: calm and dense), so they are left out. A row's `v` is a hash of
//! what it says, so the push transport hands the store only rows that changed.
//! The runner's `rev` would not do: it starts again in each new projection
//! (a restarted daemon, a rebuilt projector), so a row's `rev` can go down.

use serde_json::{Value, json};

/// The pane's words. `{n}`, `{who}` and `{key}` mark where values go.
pub fn words() -> Value {
    json!({
        "thread": "Conversation with the orchestrator",
        "composer": "Message the orchestrator",
        "send": "Send", "stop": "Stop",
        "older": "Earlier messages",
        "reply": "Reply…",
        "openOnNeeds": "Open on Needs you",
        "openLanding": "Open on Landings",
        "notSent": "Not sent. The words are still in the box.",
        "noOrchestrator": "The orchestrator starts with this workspace's first ticket.",
        // Why an answer wasn't taken, on the question's card: by the runner's `what`, then its code, then the
        // connection's word, else `other`. As AgentKit's PhoneAnswer.refusal says them.
        "notTaken": {
            "not_held": farcooler_core::error::sentence("not_held"),
            "not_delivered": "Couldn’t reach the agent. Try again.",
            "too_soon": "An answer was just sent. Check the terminal before answering again.",
            "unconfirmed": "Sent, but the agent hasn’t moved on yet. Check the terminal before answering again.",
            "not_on_yes": "The prompt’s cursor didn’t reach your answer, so nothing was confirmed. Answer it in the terminal.",
            "scope-denied": "This browser can only look at this runner. Answering needs control, which is granted from a device that already has it.",
            "capability-unsupported": "Far Cooler on this runner is too old for this. Update it there, then try again.",
            "not-found": "It isn’t on the runner anymore. Something else removed it while this was open.",
            "closed": "The runner didn’t answer. Your answer may not have arrived. Check the terminal, then try again.",
            "no_answer": "The runner didn’t answer. Your answer may not have arrived. Check the terminal, then try again.",
            "other": "Your answer wasn’t taken. Try again.",
        },
        "firstRun": {
            "intro": "I'm the orchestrator for this workspace. I plan tickets, start an agent on each, and land their work on main when the gate passes.",
            "prompt": "Ask me anything, or start with one of these.",
            "asks": [
                "Plan this week from the open tickets",
                "Write a ticket from an idea",
                "What landed on main this week?",
            ],
        },
    })
}

/// Where a follow carries on from: `epoch:rev`.
fn after(page: &Value) -> String {
    format!("{}:{}", page["epoch"].as_u64().unwrap_or(0), page["rev"].as_u64().unwrap_or(0))
}

/// The newest page of a thread (`agent.rows` with no `before`), or a page
/// above it: `{changes, more, after}`. `more` is where the next older page
/// starts (the oldest row's `ord`), null at the beginning.
pub fn page(page: &Value, thread: &str) -> Value {
    let empty = Vec::new();
    let rows = page["rows"].as_array().unwrap_or(&empty);
    let put: Vec<Value> = rows.iter().filter_map(|row| entity(row, thread)).collect();
    let oldest = rows.iter().filter_map(|row| row["ord"].as_u64()).min();
    let more = match (page["moreBefore"].as_bool().unwrap_or(false), oldest) {
        (true, Some(ord)) => json!(ord.to_string()),
        _ => Value::Null,
    };
    json!({ "changes": { "row": { "put": put } }, "more": more, "after": after(page) })
}

/// `agent.rows_follow`'s answer, for a follower at `epoch`: `{changes,
/// after}`, or null when the runner can't say what changed (another
/// projection, or too far behind) and the thread is to be read again.
pub fn follow(answer: &Value, thread: &str, epoch: u64) -> Value {
    if answer["reset"].as_bool().unwrap_or(false) || answer["epoch"].as_u64() != Some(epoch) {
        return Value::Null;
    }
    let mut put = Vec::new();
    let mut drop = Vec::new();
    for change in answer["changes"].as_array().map(Vec::as_slice).unwrap_or_default() {
        let id = change["id"].as_str().unwrap_or_default();
        if change["kind"].as_str() == Some("remove") {
            drop.push(json!(id));
            continue;
        }
        match entity(&change["row"], thread) {
            Some(row) => put.push(row),
            // A row the pane doesn't draw (thinking, a hint) that it may
            // have drawn before as another kind: it goes.
            None if !id.is_empty() => drop.push(json!(id)),
            None => {}
        }
    }
    json!({ "changes": { "row": { "put": put, "drop": drop } }, "after": after(answer) })
}

/// One projector row as the pane's entity, or None for one it doesn't draw.
fn entity(row: &Value, thread: &str) -> Option<Value> {
    let id = row["id"].as_str()?;
    let ord = row["ord"].as_u64()?;
    let (name, body) = row["kind"].as_object()?.iter().next()?;
    let text = |key: &str| body[key].as_str().unwrap_or_default().to_string();
    let (kind, words, extra) = match name.as_str() {
        "Turn" => {
            let typed = matches!(body["origin"].as_str(), Some("Typed" | "Queued"));
            let nobody = body["notice"].as_bool().unwrap_or(false) || !body["harness"].is_null();
            let working = body["outcome"].is_null() && body["activity"].as_str() == Some("Busy");
            let kind = if typed && !nobody { "turn" } else { "notice" };
            (kind, text("prompt"), json!({ "working": working }))
        }
        "Prose" => ("prose", text("text"), json!({})),
        "Tool" => {
            if !body["sent"].is_null() {
                ("notice", format!("Sent {}", text("summary")).trim().to_string(), json!({}))
            } else {
                let summary = text("summary");
                let line = if summary.is_empty() { text("name") } else { summary };
                ("tool", line, json!({ "state": state(body["status"].as_str()) }))
            }
        }
        "Subagent" => {
            let line = [text("type_words"), text("description")].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
            let status = match body["status"].as_str() { Some("Running") => "Running", Some("Completed") => "Done", _ => "Failed" };
            ("tool", line, json!({ "state": state(Some(status)) }))
        }
        "Ask" => {
            let asked = text("text");
            let said = if body["answered"].as_bool().unwrap_or(false) { "Answered" } else { "Asked" };
            ("notice", format!("{said}: {asked}"), json!({}))
        }
        "Queued" => match body["state"].as_str() {
            Some("Withdrawn" | "Sent") => return None,
            _ => ("turn", text("text"), json!({ "note": "Waiting to send" })),
        },
        "Notice" => ("notice", text("text"), json!({})),
        "Handoff" => ("notice", text("reason"), json!({})),
        "Gap" => ("notice", "Part of this conversation couldn't be read.".to_string(), json!({})),
        _ => return None,
    };
    if words.trim().is_empty() && kind != "turn" {
        return None;
    }
    let mut out = json!({ "id": id, "thread": thread, "ord": ord, "kind": kind, "text": words });
    // When it happened, where the row says: what places a landing among the rows.
    if let Some(at) = ["started_ms", "at_ms", "asked_ms"].iter().find_map(|key| body[*key].as_i64()) {
        out["at"] = json!(at);
    }
    for (key, value) in extra.as_object().into_iter().flatten() {
        if value != &json!(false) { out[key] = value.clone() }
    }
    Some(crate::glacier_shell::entity(out))
}

fn state(status: Option<&str>) -> &'static str {
    match status {
        Some("Running") => "run",
        Some("Done") => "done",
        _ => "fail",
    }
}

/// The three, as the browser calls them: JSON text in and out.
pub fn page_json(page_text: &str, thread: &str) -> String {
    serde_json::from_str(page_text).map(|p| page(&p, thread)).unwrap_or_else(|_| json!({ "changes": {}, "more": null })).to_string()
}

pub fn follow_json(answer: &str, thread: &str, epoch: f64) -> String {
    serde_json::from_str(answer).map(|a| follow(&a, thread, epoch as u64)).unwrap_or(Value::Null).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(ord: u64, id: &str, kind: Value) -> Value {
        json!({ "ord": ord, "rev": ord + 10, "id": id, "turn": null, "provisional": false, "kind": kind })
    }

    #[test]
    fn a_page_keeps_what_the_pane_draws_and_says_where_history_starts() {
        let out = page(&json!({ "epoch": 3, "rev": 40, "moreBefore": true, "rows": [
            row(5, "turn:a", json!({ "Turn": { "prompt": "Morning.\n\n  What happened?", "origin": "Typed", "outcome": null, "activity": "Busy" } })),
            row(6, "think:a", json!({ "Thinking": { "started_ms": 1, "ended_ms": 2 } })),
            row(7, "prose:a", json!({ "Prose": { "text": "Four landed.", "conclusion": false, "at_ms": 1234 } })),
            row(8, "tool:a", json!({ "Tool": { "name": "Bash", "summary": "Read the gate log", "status": "Running" } })),
            row(9, "hint:composer", json!({ "Hint": { "text": "Try" } })),
        ] }), "seat");
        let put = out["changes"]["row"]["put"].as_array().unwrap();
        let kinds: Vec<_> = put.iter().map(|r| r["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["turn", "prose", "tool"]);
        // The person's words as typed: line breaks and spaces kept.
        assert_eq!(put[0]["text"], "Morning.\n\n  What happened?");
        assert_eq!(put[0]["working"], true);
        assert_eq!(put[2]["state"], "run");
        assert_eq!(put[1]["at"], 1234);
        assert_eq!(put[0]["thread"], "seat");
        assert_eq!(out["more"], "5");
        assert_eq!(out["after"], "3:40");
    }

    /// A new projection counts `rev` from the start, so a row's `v` follows
    /// what it says and never its `rev`.
    #[test]
    fn a_rows_version_follows_what_it_says_not_its_rev() {
        let v = |rev: u64, outcome: Value| {
            let turn = json!({ "ord": 1, "rev": rev, "id": "turn:a", "kind": { "Turn": { "prompt": "Go", "origin": "Typed", "outcome": outcome, "activity": "Busy" } } });
            page(&json!({ "epoch": 1, "rev": rev, "rows": [turn] }), "s")["changes"]["row"]["put"][0]["v"].clone()
        };
        assert_eq!(v(500, Value::Null), v(300, Value::Null));
        assert_ne!(v(500, Value::Null), v(300, json!("Finished")));
    }

    #[test]
    fn the_first_page_has_no_more() {
        let out = page(&json!({ "epoch": 1, "rev": 2, "moreBefore": false, "rows": [] }), "seat");
        assert!(out["more"].is_null());
    }

    #[test]
    fn a_finished_turn_is_not_working_and_a_harness_turn_is_a_notice() {
        let out = page(&json!({ "epoch": 1, "rev": 2, "rows": [
            row(0, "t0", json!({ "Turn": { "prompt": "Go", "origin": "Typed", "outcome": "Finished", "activity": "Busy" } })),
            row(1, "t1", json!({ "Turn": { "prompt": "Task done", "origin": "Notification", "outcome": null, "harness": { "x": 1 } } })),
        ] }), "s");
        let put = out["changes"]["row"]["put"].as_array().unwrap();
        assert!(put[0].get("working").is_none());
        assert_eq!(put[1]["kind"], "notice");
    }

    #[test]
    fn a_follow_applies_by_id_and_asks_for_a_read_on_a_new_projection() {
        let answer = json!({ "epoch": 3, "rev": 44, "reset": false, "changes": [
            { "kind": "update", "id": "tool:a", "rev": 41, "row": row(8, "tool:a", json!({ "Tool": { "name": "Bash", "summary": "x", "status": "Done" } })) },
            { "kind": "remove", "id": "prose:z", "rev": 42 },
            { "kind": "insert", "id": "think:b", "rev": 43, "row": row(9, "think:b", json!({ "Thinking": {} })) },
        ] });
        let out = follow(&answer, "seat", 3);
        assert_eq!(out["changes"]["row"]["put"][0]["state"], "done");
        assert_eq!(out["changes"]["row"]["drop"], json!(["prose:z", "think:b"]));
        assert_eq!(out["after"], "3:44");
        assert!(follow(&answer, "seat", 2).is_null());
        assert!(follow(&json!({ "epoch": 3, "reset": true }), "seat", 3).is_null());
    }

    #[test]
    fn an_ask_in_the_transcript_is_one_line() {
        let out = page(&json!({ "epoch": 1, "rev": 1, "rows": [
            row(0, "ask:1", json!({ "Ask": { "kind": "Question", "text": "Run it?", "answered": false } })),
        ] }), "s");
        assert_eq!(out["changes"]["row"]["put"][0]["text"], "Asked: Run it?");
    }

    #[test]
    fn bad_input_is_nothing() {
        assert_eq!(page_json("nope", "s"), r#"{"changes":{},"more":null}"#);
        assert_eq!(follow_json("nope", "s", 1.0), "null");
    }
}
