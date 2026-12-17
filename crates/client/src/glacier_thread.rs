//! What Glacier's orchestrator pane (ov-1743) shows of a thread, from the core.
//!
//! The runner's projector rows (`agent.rows`, `agent.rows_follow`, in the
//! shape `rows_json` gives the browser) become the pane's `row` entities, in
//! the browser's `Changes` shape, so the web client draws what it is sent and
//! words nothing itself (R-112):
//!
//! - `turn`: the person's message, as typed. `working` is set on the newest
//!   turn while the orchestrator is on it, which is what turns Send into Stop.
//! - `prose`: what the orchestrator said, in Markdown.
//! - `tool`: one line for a call or a subagent, `state` run, done or fail:
//!   the newest one in a working turn is the pane's faint last line. A call
//!   with something to show carries `detail`: what it was called with, an
//!   edit's lines, and what it answered (ov-1895). It carries its `icon`, and
//!   the `verb` before a path (`doing` is the whole line while it runs), for a
//!   ticket's Activity (ov-1757).
//! - `files`: what the orchestrator sent (`SendUserFile`), with its caption.
//! - `files` on a row: the files it draws, each named by the row and the place
//!   that `agent.file` or `agent.image` takes: a send's, a message's own
//!   images, and the images a reply's Markdown names (with `src`).
//! - `at`: when it happened, where the row says, so the pane can place a
//!   landing among the rows.
//! - `notice`: anything nobody typed (a compaction, a held message, an ask
//!   the orchestrator made, now one line: its card is Needs you's). A turn
//!   nobody typed (a background task's result, a schedule) is one too, marked
//!   `turn`: it starts and ends the orchestrator's work like any other, so it
//!   carries `working`, and it is kept with no words, to draw no line.
//!
//! Thinking, the composer's hint and the task list are not drawn in the pane
//! (ov-1751: calm and dense), so they are left out. A row's `v` is a hash of
//! what it says, so the push transport hands the store only rows that changed.
//! The runner's `rev` would not do: it starts again in each new projection
//! (a restarted daemon, a rebuilt projector), so a row's `rev` can go down.

use serde_json::{Value, json};

use crate::conversation_words::{self, Words};
use crate::plan_view::words::{Style, capitalize};

/// What the composer says for each word a message or a file is refused with:
/// the conversation's own sentences, and the two only this composer needs.
fn refusals(said: &Words) -> Value {
    let mut out = json!({
        "unreadable": "That file couldn’t be read, so it wasn’t attached.",
        "runner_too_old": "This runner needs a newer Far Cooler to take that. Update it, then try again.",
    });
    for (word, issue) in &said.send {
        if let (false, Some(text)) = (word.is_empty(), &issue.text) {
            out[*word] = json!(capitalize(text));
        }
    }
    out
}

/// The pane's words. `{n}`, `{who}`, `{name}`, `{size}` and `{key}` mark where values go.
pub fn words() -> Value {
    let said = conversation_words::words(Style::Material, "the orchestrator");
    let phrase = |name: &str| Style::Material.from_title(said.phrases.get(name).map_or("", String::as_str));
    json!({
        "attach": "Attach files",
        "attached": "Files to send",
        "remove": "Remove {name}",
        "drop": "Drop files to attach",
        "refused": refusals(&said),
        "files": {
            "download": phrase("file_download"), "tooLarge": phrase("file_too_large"), "failed": said.phrases.get("file_failed"),
            "retry": phrase("file_retry"), "load": phrase("image_load"), "loading": phrase("image_loading"),
            "open": phrase("image_open"), "actual": phrase("image_actual"), "fit": phrase("image_fit"), "close": phrase("image_close"),
        },
        "thread": "Conversation with the orchestrator",
        "composer": "Message the orchestrator",
        "send": "Send", "stop": "Stop",
        "older": "Earlier messages",
        "reply": "Reply…",
        "openOnNeeds": "Open on Needs you", "openOnTicket": "On the ticket",
        "openLanding": "Open on Landings",
        "notSent": "Not sent. The words are still in the box.",
        "retry": "Retry",
        "noOrchestrator": "The orchestrator starts with this workspace's first ticket.",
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
            (kind, text("prompt"), json!({ "working": working, "turn": kind == "notice", "files": pictures(&body["images"], id) }))
        }
        "Prose" => ("prose", text("text"), json!({ "files": sent(&body["images"], id) })),
        "Tool" if !body["sent"].is_null() => {
            let caption = body["sent"]["caption"].as_str().unwrap_or_default().to_string();
            ("files", caption, json!({ "files": sent(&body["sent"]["files"], id) }))
        }
        "Tool" => {
            let summary = text("summary");
            let name = text("name");
            let (icon, verb) = tool_look(&name);
            let mut extra = json!({ "state": state(body["status"].as_str()), "detail": detail(body), "icon": icon });
            if let Some((past, now)) = verb.filter(|_| !summary.is_empty()) {
                extra["verb"] = json!(past);
                if extra["state"] == "run" { extra["doing"] = json!(format!("{now} {summary}")) }
            }
            ("tool", if summary.is_empty() { name } else { summary }, extra)
        }
        "Subagent" => {
            let line = [text("type_words"), text("description")].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
            let status = match body["status"].as_str() { Some("Running") => "Running", Some("Completed") => "Done", _ => "Failed" };
            ("tool", line, json!({ "state": state(Some(status)), "icon": "sparkle" }))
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
    if words.trim().is_empty() && kind != "turn" && extra["turn"] != true && extra["files"].is_null() {
        return None;
    }
    let mut out = json!({ "id": id, "thread": thread, "ord": ord, "kind": kind, "text": words });
    // When it happened, where the row says: what places a landing among the rows.
    if let Some(at) = ["started_ms", "at_ms", "asked_ms"].iter().find_map(|key| body[*key].as_i64()) {
        out["at"] = json!(at);
    }
    for (key, value) in extra.as_object().into_iter().flatten() {
        if value != &json!(false) && !value.is_null() { out[key] = value.clone() }
    }
    Some(crate::glacier_shell::entity(out))
}

/// What a call's line opens to, or null when there is nothing behind it: its
/// name, its input, an edit's lines and its answer, as the runner cut them.
fn detail(tool: &Value) -> Value {
    let mut out = json!({});
    for key in ["input", "result"] {
        if let Some(text) = tool[key].as_str().filter(|text| !text.is_empty()) {
            out[key] = json!(text);
        }
    }
    let hunks: Vec<&Value> = tool["diff"].as_array().into_iter().flatten().map(|hunk| &hunk["lines"]).collect();
    if !hunks.is_empty() {
        out["diff"] = json!(hunks);
    }
    if out.as_object().is_some_and(|o| o.is_empty()) {
        return Value::Null;
    }
    out["name"] = tool["name"].clone();
    out
}

/// The files of a send, or the sent images a reply's Markdown names, or null
/// for none. A reply's carry `src` and the row that sent them; a send's are on
/// `row` itself, by their place.
fn sent(files: &Value, row: &str) -> Value {
    let files: Vec<Value> = files
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(at, file)| {
            let flag = |key: &str| file[key].as_bool().unwrap_or(false);
            let mut out = json!({
                "from": "file", "row": file["row"].as_str().unwrap_or(row), "index": file["index"].as_u64().unwrap_or(at as u64),
                "name": file["name"], "mime": file["mime"], "size": file["size_words"],
                "image": flag("image"), "auto": flag("auto"), "fetchable": flag("fetchable"),
            });
            if let Some(src) = file["src"].as_str() {
                out["src"] = json!(src);
            }
            out
        })
        .collect();
    if files.is_empty() { Value::Null } else { json!(files) }
}

/// The images a person's message carried, or null for none.
fn pictures(images: &Value, row: &str) -> Value {
    if images.as_array().is_none_or(Vec::is_empty) {
        return Value::Null;
    }
    let said = conversation_words::words(Style::Material, "").phrases;
    let name = said.get("image_attached").map_or("", String::as_str);
    let files: Vec<Value> = images
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(at, image)| {
            json!({
                "from": "image", "row": row, "index": at, "name": name.replace("{n}", &(at + 1).to_string()), "mime": image["mime"],
                "size": "", "image": true, "auto": true, "fetchable": true,
            })
        })
        .collect();
    json!(files)
}

/// A call's icon (the client's sprite names it), and the word before what it was called with where that is a path or
/// a pattern, once done and while it runs. A command's own summary already reads as a sentence.
fn tool_look(name: &str) -> (&'static str, Option<(&'static str, &'static str)>) {
    match name {
        "Read" | "NotebookRead" => ("file-text", Some(("Read", "Reading"))),
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" | "apply_patch" => ("pencil", Some(("Edited", "Editing"))),
        "Grep" | "Glob" | "WebSearch" | "ToolSearch" => ("search", Some(("Searched", "Searching"))),
        _ => ("square-terminal", None),
    }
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

    /// A ticket's Activity (ov-1757) draws a call with its icon and verb, and opens it to what it answered.
    #[test]
    fn a_call_carries_its_icon_its_verb_and_its_output() {
        let tool = |name: &str, summary: &str, status: &str, result: Value| json!({ "Tool": { "name": name, "summary": summary, "status": status, "result": result } });
        let out = page(&json!({ "epoch": 1, "rev": 1, "rows": [
            row(0, "a", tool("Read", "chat-draw.ts", "Done", json!("1  import"))),
            row(1, "b", tool("Bash", "Run the chat tests", "Failed", json!("1 failed"))),
            row(2, "c", tool("Edit", "chat.css", "Running", Value::Null)),
        ] }), "s");
        let put = &out["changes"]["row"]["put"];
        assert_eq!((&put[0]["icon"], &put[0]["verb"], &put[0]["text"]), (&json!("file-text"), &json!("Read"), &json!("chat-draw.ts")));
        assert_eq!((&put[1]["icon"], &put[1]["state"], &put[1]["detail"]["result"]), (&json!("square-terminal"), &json!("fail"), &json!("1 failed")));
        assert!(put[1].get("verb").is_none() && put[2].get("detail").is_none());
        assert_eq!((&put[2]["verb"], &put[2]["doing"]), (&json!("Edited"), &json!("Editing chat.css")));
        assert!(put[0].get("doing").is_none());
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

    /// The pane's Send becomes Stop by the newest turn, whoever started it.
    #[test]
    fn a_turn_nobody_typed_is_marked_and_kept_without_words() {
        let out = page(&json!({ "epoch": 1, "rev": 2, "rows": [
            row(0, "t0", json!({ "Turn": { "prompt": "Task done", "origin": "Notification", "outcome": null, "activity": "Busy" } })),
            row(1, "t1", json!({ "Turn": { "prompt": "", "origin": "Other", "outcome": "Finished", "activity": "Busy" } })),
            row(2, "n2", json!({ "Notice": { "text": "Compacted" } })),
            row(3, "n3", json!({ "Notice": { "text": "" } })),
        ] }), "s");
        let put = out["changes"]["row"]["put"].as_array().unwrap();
        assert_eq!(put.len(), 3);
        assert_eq!((&put[0]["kind"], &put[0]["turn"], &put[0]["working"]), (&json!("notice"), &json!(true), &json!(true)));
        assert_eq!((&put[1]["turn"], &put[1]["text"]), (&json!(true), &json!("")));
        assert!(put[1].get("working").is_none());
        assert!(put[2].get("turn").is_none());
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

    /// A call opens to what it was called with and what it answered (ov-1895).
    #[test]
    fn a_call_carries_its_detail_and_one_with_nothing_behind_it_does_not() {
        let out = page(&json!({ "epoch": 1, "rev": 1, "rows": [
            row(0, "t:1", json!({ "Tool": { "name": "Bash", "summary": "List", "status": "Done", "input": "command: ls", "result": "a\nb", "diff": [] } })),
            row(1, "t:2", json!({ "Tool": { "name": "Edit", "summary": "x.rs", "status": "Done", "diff": [{ "lines": ["-a", "+b"] }] } })),
            row(2, "t:3", json!({ "Tool": { "name": "Read", "summary": "y", "status": "Running", "diff": [] } })),
        ] }), "s");
        let put = out["changes"]["row"]["put"].as_array().unwrap();
        assert_eq!(put[0]["detail"], json!({ "name": "Bash", "input": "command: ls", "result": "a\nb" }));
        assert_eq!(put[1]["detail"], json!({ "name": "Edit", "diff": [["-a", "+b"]] }));
        assert!(put[2].get("detail").is_none());
    }

    /// Files name the row and place the runner is asked for, whoever drew them.
    #[test]
    fn files_are_named_by_the_row_that_holds_them() {
        let file = |name: &str| json!({ "name": name, "mime": "image/png", "size": 9, "size_words": "9 bytes", "image": true, "auto": true, "fetchable": true });
        let mut named = file("a.png");
        named["src"] = json!("/w/a.png");
        named["row"] = json!("tool:send");
        named["index"] = json!(1);
        let out = page(&json!({ "epoch": 1, "rev": 1, "rows": [
            row(0, "turn:a", json!({ "Turn": { "prompt": "", "origin": "Typed", "outcome": "Finished", "images": [{ "mime": "image/png" }, { "mime": "image/jpeg" }] } })),
            row(1, "tool:send", json!({ "Tool": { "name": "SendUserFile", "summary": "x", "status": "Done", "sent": { "files": [file("b.png"), file("a.png")] } } })),
            row(2, "prose:a", json!({ "Prose": { "text": "![a](/w/a.png)", "images": [named] } })),
            row(3, "prose:b", json!({ "Prose": { "text": "None." } })),
        ] }), "s");
        let put = out["changes"]["row"]["put"].as_array().unwrap();
        assert_eq!((&put[0]["files"][1]["from"], &put[0]["files"][1]["index"], &put[0]["files"][1]["name"]), (&json!("image"), &json!(1), &json!("Attached image 2")));
        // A send with no caption is still a row: its files are what it says.
        assert_eq!((&put[1]["kind"], &put[1]["text"]), (&json!("files"), &json!("")));
        assert_eq!((&put[1]["files"][1]["row"], &put[1]["files"][1]["index"]), (&json!("tool:send"), &json!(1)));
        assert_eq!((&put[2]["files"][0]["row"], &put[2]["files"][0]["index"], &put[2]["files"][0]["src"]), (&json!("tool:send"), &json!(1), &json!("/w/a.png")));
        assert!(put[3].get("files").is_none());
    }

    /// The composer's refusals are the conversation's, plus its own two.
    #[test]
    fn every_word_a_file_is_refused_with_has_a_sentence() {
        let words = words();
        for word in ["image_too_large", "images_too_large", "images", "file_too_large", "files_too_large", "files", "file", "image", "unreadable", "runner_too_old"] {
            assert!(words["refused"][word].as_str().is_some_and(|s| s.ends_with('.')), "{word}");
        }
        for (name, text) in words["files"].as_object().unwrap() {
            assert!(text.as_str().is_some_and(|t| !t.is_empty()), "{name}");
        }
        assert_eq!(words["files"]["retry"], "Try again");
    }

    #[test]
    fn bad_input_is_nothing() {
        assert_eq!(page_json("nope", "s"), r#"{"changes":{},"more":null}"#);
        assert_eq!(follow_json("nope", "s", 1.0), "null");
    }
}
