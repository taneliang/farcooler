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
//!   carries `working`, and it is kept with no words, to draw no line. One the
//!   runner names (`aside`) carries `quiet`, what it is called: the thread
//!   folds it, and those beside it, to one line that opens to `text` (ov-2229).
//!
//! Thinking, the composer's hint and the task list are not drawn in the pane
//! (ov-1751: calm and dense), so they are left out. A row's `v` is a hash of
//! what it says, so the push transport hands the store only rows that changed.
//! The runner's `rev` would not do: it starts again in each new projection
//! (a restarted daemon, a rebuilt projector), so a row's `rev` can go down.

use serde::Serialize;
use serde_json::{Value, json};
use typeshare::typeshare;

use crate::conversation_words::{self, Words};
use crate::plan_view::words::{Style, capitalize};

/// One row of an agent's thread (the runner's `agent.rows`), by row id,
/// as the core projects it for the pane.
#[typeshare]
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub id: String,
    /// The thread it belongs to: its terminal.
    pub thread: String,
    /// Its place, never renumbered: the history cursor.
    #[typeshare(serialized_as = "I54")]
    pub ord: u64,
    /// How it is drawn; the words are the core's. `turn` is the person's
    /// message, `prose` the agent's (Markdown), `tool` one line for a call,
    /// `files` what the agent sent, with `text` its caption, `notice` anything
    /// nobody typed.
    #[typeshare(typescript(type = "'turn' | 'prose' | 'tool' | 'files' | 'ask' | 'notice'"))]
    pub kind: &'static str,
    pub text: String,
    /// What a tool's line opens to (ov-1895); none when there is nothing to show.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<RowDetail>,
    /// The files the row draws: a send's, a message's own images, or the
    /// images a reply's Markdown names (each with the `src` it names).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "readonly RowFile[]"))]
    pub files: Option<Vec<RowFile>>,
    /// The newest turn, while the agent is on it: Send becomes Stop.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub working: Option<bool>,
    /// A `notice` that is a turn nobody typed: it starts and ends the agent's
    /// work like any turn, and with no words it draws no line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn: Option<bool>,
    /// What a turn nobody typed is called on the one quiet line it folds to
    /// with its neighbors; its words are what the line opens to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quiet: Option<Quiet>,
    /// A tool line's state.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "'run' | 'done' | 'fail'"))]
    pub state: Option<&'static str>,
    /// A tool line's icon, the word before its path ("Read"), and the whole
    /// line while it runs ("Editing chat.css"). A ticket's Activity opens the
    /// line to `detail.result`, and shows it unasked when the call failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "'file-text' | 'pencil' | 'search' | 'sparkle' | 'square-terminal'"))]
    pub icon: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verb: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doing: Option<String>,
    /// A note under the row, in the core's words ("Waiting to send").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<&'static str>,
    /// When it happened (ms), where the row says: what places a landing
    /// among the rows.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<I54>")]
    pub at: Option<i64>,
}

/// "Check-in", and "check-ins" after a count.
#[typeshare]
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Quiet {
    #[typeshare(typescript(type = "string"))]
    pub one: &'static str,
    #[typeshare(typescript(type = "string"))]
    pub many: &'static str,
}

/// What the runner's `Aside` is called, or None for a turn drawn as it is.
fn quiet(aside: Option<&str>) -> Option<Quiet> {
    let (one, many) = match aside? {
        "CheckIn" => ("Check-in", "check-ins"),
        "Task" => ("Background task", "background tasks"),
        "Report" => ("Agent report", "agent reports"),
        "Message" => ("Agent message", "agent messages"),
        "Reminder" => ("Reminder", "reminders"),
        // A newer runner's: nobody typed it, whatever it is.
        _ => ("Update", "updates"),
    };
    Some(Quiet { one, many })
}

/// What a call was called with, the lines an edit changed, and what it
/// answered, as the runner cut them.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct RowDetail {
    #[typeshare(typescript(type = "string"))]
    pub name: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "readonly (readonly string[])[]"))]
    pub diff: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
}

/// One file of a thread's row: what the runner is asked for (a send's file, or
/// a message's image, by its row and place, never a path), and how the runner
/// says to draw it.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct RowFile {
    #[typeshare(typescript(type = "'file' | 'image'"))]
    pub from: &'static str,
    pub row: String,
    #[typeshare(serialized_as = "I54")]
    pub index: u64,
    #[typeshare(typescript(type = "string"))]
    pub name: Value,
    #[typeshare(typescript(type = "string"))]
    pub mime: Value,
    /// Its size in words, "48 KB"; empty when the runner doesn't say.
    #[typeshare(typescript(type = "string"))]
    pub size: Value,
    /// A picture to draw, and whether to draw it before it is asked for.
    pub image: bool,
    pub auto: bool,
    /// Small enough to fetch at all.
    pub fetchable: bool,
    /// The destination a reply's Markdown names it by.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
}

/// What the composer says for each word a message or a file is refused with:
/// the conversation's own sentences, and the two only this composer needs.
pub(crate) fn refusals(said: &Words) -> Value {
    let mut out = json!({
        "unreadable": "That file couldn’t be read, so it wasn’t attached.",
        "camera": "Far Cooler can’t use the camera. You can allow it in Settings.",
    });
    for (word, text) in &said.refused {
        out[*word] = json!(capitalize(text));
    }
    out
}

/// The pane's words. `{n}`, `{who}`, `{name}`, `{size}` and `{key}` mark where values go.
pub fn words() -> Value {
    let said = conversation_words::words("the orchestrator");
    let phrase = |name: &str| Style::Material.from_title(said.phrases.get(name).map_or("", String::as_str));
    json!({
        "attach": "Attach files",
        "attachFrom": { "photos": "Photos", "camera": "Camera", "files": "Files" },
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
        "quiet": { "one": "{what}, {time}", "many": "{n} {what}, {time}", "mixed": "updates" },
        "reply": "Reply…",
        "openOnNeeds": "Open on Needs you", "openOnTicket": "On the ticket",
        "openLanding": "Open on Landings",
        "notSent": "Not sent. The words are still in the box.",
        "retry": "Retry",
        // Someone's unsent words are in the agent's box (ov-2235): what to do with them, and the one question before.
        "over": {
            "first": "Send it first", "aside": "Put it aside",
            "askFirst": "Send this as your message, then the one you wrote?",
            "askAside": "Put this aside and send the one you wrote? A copy stays in this conversation.",
            "askHidden": "Put what’s in the box aside and send your message? It comes back to the box afterwards.",
            "yesFirst": "Send both", "yesAside": "Send mine", "cancel": "Cancel",
            "held": "In the box, not sent",
        },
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
            let extra = Row { working: working.then_some(true), turn: (kind == "notice").then_some(true), files: pictures(&body["images"], id),
                quiet: quiet(body["aside"].as_str()).filter(|_| kind == "notice"), ..Row::default() };
            (kind, text("prompt"), extra)
        }
        "Prose" => ("prose", text("text"), Row { files: sent(&body["images"], id), ..Row::default() }),
        "Tool" if !body["sent"].is_null() => {
            let caption = body["sent"]["caption"].as_str().unwrap_or_default().to_string();
            ("files", caption, Row { files: sent(&body["sent"]["files"], id), ..Row::default() })
        }
        "Tool" => {
            let summary = text("summary");
            let name = text("name");
            let (icon, verb) = tool_look(&name);
            let state = state(body["status"].as_str());
            let mut extra = Row { state: Some(state), detail: detail(body), icon: Some(icon), ..Row::default() };
            if let Some((past, now)) = verb.filter(|_| !summary.is_empty()) {
                extra.verb = Some(past);
                if state == "run" { extra.doing = Some(format!("{now} {summary}")) }
            }
            ("tool", if summary.is_empty() { name } else { summary }, extra)
        }
        "Subagent" => {
            let line = [text("type_words"), text("description")].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
            let status = match body["status"].as_str() { Some("Running") => "Running", Some("Completed") => "Done", _ => "Failed" };
            ("tool", line, Row { state: Some(state(Some(status))), icon: Some("sparkle"), ..Row::default() })
        }
        "Ask" => {
            let asked = text("text");
            let said = if body["answered"].as_bool().unwrap_or(false) { "Answered" } else { "Asked" };
            ("notice", format!("{said}: {asked}"), Row::default())
        }
        "Queued" => match body["state"].as_str() {
            Some("Withdrawn" | "Sent") => return None,
            // The only turn with a note: that is how the app knows one that waits (glacier-core's sync/arrivals.ts).
            _ => ("turn", text("text"), Row { note: Some("Waiting to send"), ..Row::default() }),
        },
        "Notice" => ("notice", text("text"), Row::default()),
        "Handoff" => ("notice", text("reason"), Row::default()),
        "Gap" => ("notice", "Part of this conversation couldn't be read.".to_string(), Row::default()),
        _ => return None,
    };
    if words.trim().is_empty() && kind != "turn" && extra.turn != Some(true) && extra.files.is_none() {
        return None;
    }
    Some(crate::glacier_shell::entity_of(&Row {
        id: id.to_string(),
        thread: thread.to_string(),
        ord,
        kind,
        text: words,
        // When it happened, where the row says: what places a landing among the rows.
        at: ["started_ms", "at_ms", "asked_ms"].iter().find_map(|key| body[*key].as_i64()),
        ..extra
    }))
}

/// What a call's line opens to, or None when there is nothing behind it: its
/// name, its input, an edit's lines and its answer, as the runner cut them.
fn detail(tool: &Value) -> Option<RowDetail> {
    let said = |key: &str| tool[key].as_str().filter(|text| !text.is_empty()).map(str::to_string);
    let hunks: Vec<Value> = tool["diff"].as_array().into_iter().flatten().map(|hunk| hunk["lines"].clone()).collect();
    let detail = RowDetail { name: tool["name"].clone(), input: said("input"), diff: (!hunks.is_empty()).then_some(hunks), result: said("result") };
    (detail.input.is_some() || detail.diff.is_some() || detail.result.is_some()).then_some(detail)
}

/// The files of a send, or the sent images a reply's Markdown names, or None
/// for none. A reply's carry `src` and the row that sent them; a send's are on
/// `row` itself, by their place.
fn sent(files: &Value, row: &str) -> Option<Vec<RowFile>> {
    let files: Vec<RowFile> = files
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(at, file)| {
            let flag = |key: &str| file[key].as_bool().unwrap_or(false);
            RowFile {
                from: "file", row: file["row"].as_str().unwrap_or(row).to_string(), index: file["index"].as_u64().unwrap_or(at as u64),
                name: file["name"].clone(), mime: file["mime"].clone(), size: file["size_words"].clone(),
                image: flag("image"), auto: flag("auto"), fetchable: flag("fetchable"),
                src: file["src"].as_str().map(str::to_string),
            }
        })
        .collect();
    (!files.is_empty()).then_some(files)
}

/// The images a person's message carried, or None for none.
fn pictures(images: &Value, row: &str) -> Option<Vec<RowFile>> {
    let images = images.as_array().filter(|images| !images.is_empty())?;
    let said = conversation_words::words("").phrases;
    let name = said.get("image_attached").map_or("", String::as_str);
    Some(images
        .iter()
        .enumerate()
        .map(|(at, image)| RowFile {
            from: "image", row: row.to_string(), index: at as u64, name: json!(name.replace("{n}", &(at + 1).to_string())), mime: image["mime"].clone(),
            size: json!(""), image: true, auto: true, fetchable: true, src: None,
        })
        .collect())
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

    /// The runner says what a turn nobody typed is, and the line it folds to is named from that (ov-2229).
    #[test]
    fn a_turn_nobody_typed_is_named_and_a_persons_never_is() {
        let turn = |origin: &str, aside: Value| json!({ "Turn": { "prompt": "Words.", "origin": origin, "outcome": "Finished", "aside": aside } });
        let out = page(&json!({ "epoch": 1, "rev": 1, "rows": [
            row(0, "a", turn("Scheduled", json!("CheckIn"))), row(1, "b", turn("Notification", json!("Task"))),
            row(2, "c", turn("System", json!("SomethingNew"))), row(3, "d", turn("Typed", Value::Null)), row(4, "e", turn("Queued", json!("CheckIn"))),
        ] }), "s");
        let put = out["changes"]["row"]["put"].as_array().unwrap();
        assert_eq!(put[0]["quiet"], json!({ "one": "Check-in", "many": "check-ins" }));
        assert_eq!((&put[0]["kind"], &put[0]["text"]), (&json!("notice"), &json!("Words.")));
        assert_eq!((&put[1]["quiet"]["one"], &put[2]["quiet"]["one"]), (&json!("Background task"), &json!("Update")));
        assert!(put[3..].iter().all(|r| r["kind"] == "turn" && r.get("quiet").is_none()));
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

    /// The composer's refusals are the conversation's, plus its own three.
    #[test]
    fn every_word_a_file_is_refused_with_has_a_sentence() {
        let words = words();
        for word in ["image_too_large", "images_too_large", "images", "file_too_large", "files_too_large", "files", "file", "image", "unreadable", "camera", "runner_too_old"] {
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
