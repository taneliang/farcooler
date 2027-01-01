//! What Glacier's ticket page (ov-1757, ov-1751 §3) shows and says, from the
//! core (R-112): the head's state line, the tabs it offers, the Brief, and
//! each note as a line of the Activity.
//!
//! `page` answers in the browser's `Changes` shape: one `page` entity, named
//! by the ticket's id, and the newest `note` entities, with `more` saying
//! where older ones start. `notes` is a page of those. Each entity's `v` is a
//! hash of what it says, so the store hears only what changed.
//!
//! What the agent is doing now is not here: the Agents list carries it
//! (`glacier_shell::agents`, `doing`), so a working agent costs the open
//! ticket no read of its own.

use serde::Serialize;
use serde_json::{Value, json};
use typeshare::typeshare;

use crate::glacier_shell::entity_of;
use crate::work_view::{self, Preset, WORKFLOW_STARTS};

/// A ticket's page (ov-1757), by the ticket's id: the head, the tabs and the
/// Brief, in the core's words (`glacier_ticket::page`).
#[typeshare]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub id: String,
    #[typeshare(typescript(type = "string"))]
    pub key: Value,
    #[typeshare(typescript(type = "string"))]
    pub title: Value,
    #[typeshare(typescript(type = "'todo' | 'run' | 'ask' | 'done' | 'fail'"))]
    pub glyph: &'static str,
    pub state: &'static str,
    /// An agent may be building it: the state line is the agent's own while one runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live: Option<bool>,
    /// This browser may act here: message the agent, add a note.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control: Option<bool>,
    /// Since when, and the sentence its age goes in (`now` under a minute).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<PageSince>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    /// What the Changes tab can read, and its buttons' words (`web_review::links`).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "{ files?: string | null; changes?: string | null; loading: string }"))]
    pub review: Option<Value>,
    /// Opening it marks it read on every device, up to here.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<I54>")]
    pub seen: Option<i64>,
    pub tabs: Vec<PageTab>,
    pub brief: Vec<BriefSection>,
    /// Starting an agent on it (ov-2033), for the Terminal tab while it has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<PageStart>,
}

/// Starting an agent on a ticket: the button, the agent picker's label and its agents.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct PageStart {
    pub label: &'static str,
    pub agent: &'static str,
    pub agents: Vec<PageAgent>,
    /// Why it is off here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused: Option<&'static str>,
}

/// One agent a ticket can be started with.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct PageAgent {
    pub id: &'static str,
    pub label: String,
    /// The runner doesn't have it installed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<bool>,
}

/// Since when a ticket is in its state, and the sentence its age goes in.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct PageSince {
    #[typeshare(serialized_as = "I54")]
    pub at: i64,
    pub ago: &'static str,
    pub now: &'static str,
}

/// One of a ticket page's tabs.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct PageTab {
    pub id: &'static str,
    pub label: &'static str,
}

/// A section of the Brief: lines, or criteria with whether each is met. A
/// `quiet` one says only that there is nothing.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct BriefSection {
    pub id: &'static str,
    pub title: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lines: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub criteria: Option<Vec<Criterion>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quiet: Option<bool>,
}

/// One acceptance item of the Brief.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct Criterion {
    pub text: String,
    pub met: bool,
}

/// One note on a ticket, as a line of its Activity.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct Note {
    pub id: String,
    pub ticket: String,
    #[typeshare(serialized_as = "I54")]
    pub at: i64,
    pub text: String,
    /// What it is and who wrote it; none on a `quiet` line, whose text says it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quiet: Option<bool>,
    /// A move the runner made: several in a row are drawn as one line (ov-2270).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moved: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub done: Option<bool>,
}

/// How many files a ticket's worktree changes, by the ticket's id.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct Changed {
    pub id: String,
    #[typeshare(serialized_as = "I54")]
    pub files: usize,
}

/// The page's words. `{key}` and `{n}` mark where values go.
pub fn words() -> Value {
    // Why a file wasn't attached, or a message with files didn't go (ov-2112).
    let mut refused = crate::glacier_thread::refusals(&crate::conversation_words::words("the agent"));
    refused["no_agent"] = json!("Only an agent can take files, and none is running on this ticket. Remove the files to add this as a note.");
    json!({
        "refused": refused,
        "tabs": "Ticket",
        "activity": "What happened on this ticket",
        "stop": "Stop", "stopTip": "Stop the agent",
        "more": "More",
        "loading": "Loading the ticket",
        "goneTitle": "Ticket can’t be shown",
        "gone": "This ticket can’t be read right now. It shows here as soon as it can.",
        "emptyTitle": "No activity yet",
        "empty": "Nothing has happened on this ticket yet.",
        "message": "Message {key}’s agent", "note": "Add a note to {key}",
        "send": "Send",
        "notSent": "Not sent. The words are still in the box.",
        "retry": "Retry",
        "notAdded": "The note wasn’t added. The words are still in the box.",
        "output": "Output",
        "terminal": {
            "noneTitle": "No terminal",
            "none": "No agent is working on this ticket, so it has no terminal.",
            // Before the Agents list its agent would be in has been read.
            "unreadTitle": "Agents not read yet",
            "unread": "The agents haven’t been read yet. If one is on this ticket, its terminal shows here.",
            // A start or restart made with no connection, which the runner can't refuse in words.
            "unsent": work_view::failure("not_connected", "", ""),
            "bar": "tmux · {key} · {columns} × {rows}", "typing": "Typing goes to the agent",
        },
        "terminalPage": { "activity": "Activity", "terminal": "Terminal", "loading": "Loading the conversation", "emptyTitle": "No messages yet", "empty": "Send one below.", "message": "Message this agent", "tabs": "Views", "log": "What this agent did", "typingShell": "Typing goes to the shell", "bar": "tmux · {columns} × {rows}" },
        "copied": "Link copied",
        "menu": {
            "worktree": "Open worktree", "files": "Browse files",
            "rename": "Rename terminal…", "close": "Close terminal…", "copy": "Copy link",
        },
        "dialog": { "cancel": "Cancel", "dismiss": "Close" },
        "rename": { "title": "Rename Terminal", "field": "Name", "save": "Rename" },
        "close": {
            "title": "Close Terminal", "save": "Close Terminal",
            "body": "The agent stops and its terminal goes away. The ticket, its notes and its worktree stay.",
        },
        "done": "Done", "open": "Not done",
        // Moves in a row, as one line: the newest one's words and how many there are.
        "moves": "{said} · {n} moves",
    })
}

/// How the state line reads, from the board's status: the glyph, its words,
/// and the sentence its age goes in (with the one for under a minute).
/// `live` is a ticket an agent may be building now: the line is then the
/// agent's own while it runs.
struct State { glyph: &'static str, words: &'static str, ago: &'static str, now: &'static str, live: bool }

fn state(status: &str) -> State {
    let of = |glyph, words, ago, now, live| State { glyph, words, ago, now, live };
    match status {
        "needs_decision" => of("ask", "Needs you", "asked {age} ago", "asked just now", false),
        "in_progress" => of("run", "In progress", "started {age} ago", "started just now", true),
        "in_review" => of("run", "In review", "in review for {age}", "in review just now", false),
        "done" => of("done", "Landed", "landed {age} ago", "landed just now", false),
        "cancelled" => of("fail", "Canceled", "canceled {age} ago", "canceled just now", false),
        "backlog" => of("todo", "Backlog", "added {age} ago", "added just now", true),
        "todo" => of("todo", "Up next", "added {age} ago", "added just now", true),
        _ => of("todo", "State unknown", "", "", false),
    }
}

fn lines(value: &Value) -> Vec<&str> {
    value.as_array().into_iter().flatten().filter_map(Value::as_str).filter(|s| !s.trim().is_empty()).collect()
}

/// What the ticket waits on before it starts, a line each.
fn waits(task: &Value) -> Vec<String> {
    let mut out: Vec<String> = lines(&task["waiting_on"]).into_iter().map(|key| format!("{key}, until it lands")).collect();
    let wait = &task["wait"];
    out.extend(match wait["kind"].as_str() {
        Some("in_line") => {
            let line = if wait["line"] == "build" { "build" } else { "agent" };
            let ahead = lines(&wait["ahead"]);
            Some(if ahead.is_empty() { format!("A free {line} slot. It is next in line.") }
                else { format!("A free {line} slot, after {}", ahead.join(", ")) })
        }
        Some("until") => Some("The time it is held until".into()),
        Some("after") => Some(match wait["event"].as_str() {
            Some("release") => "The next release",
            Some("recurrence") => "It happening again",
            Some("clear_board") => "The rest of the board",
            _ => "Something the runner didn’t name",
        }.into()),
        Some("parked") => Some("Nothing yet: it is parked".into()),
        _ => None,
    });
    out
}

/// The Brief's sections, in ov-1751's order; an empty one is left out.
fn brief(task: &Value) -> Vec<BriefSection> {
    let section = |id, title| BriefSection { id, title, lines: None, criteria: None, quiet: None };
    let mut out = Vec::new();
    if let Some(intent) = task["intent"].as_str().filter(|s| !s.trim().is_empty()) {
        out.push(BriefSection { lines: Some(vec![intent.to_string()]), ..section("intent", "Intent") });
    }
    let criteria: Vec<Criterion> = task["acceptance"].as_array().into_iter().flatten()
        .filter_map(|a| Some(Criterion { text: a["text"].as_str()?.to_string(), met: a["met"] == true })).collect();
    if !criteria.is_empty() { out.push(BriefSection { criteria: Some(criteria), ..section("acceptance", "Done when") }) }
    for (id, title, said) in [("constraints", "Constraints", lines(&task["constraints"])), ("labels", "Labels", lines(&task["labels"]))] {
        if said.is_empty() { continue }
        // Labels are one line; each constraint is its own.
        let said = if id == "labels" { vec![said.join(", ")] } else { said.into_iter().map(str::to_string).collect() };
        out.push(BriefSection { lines: Some(said), ..section(id, title) });
    }
    if matches!(task["status"].as_str(), Some("backlog" | "todo" | "in_progress")) {
        let waits = waits(task);
        let quiet = waits.is_empty();
        let lines = if quiet { vec!["Nothing.".to_string()] } else { waits };
        out.push(BriefSection { lines: Some(lines), quiet: Some(quiet), ..section("waiting", "Waiting on") });
    }
    out
}

/// A status as the board names its column; `None` for one this build doesn't know.
fn column(status: &str) -> Option<&'static str> {
    Some(match status {
        "backlog" => "Backlog",
        "todo" => "Up next",
        "needs_decision" => "Needs you",
        "in_progress" => "In progress",
        "in_review" => "In review",
        "done" => "Done",
        "cancelled" => "Canceled",
        _ => return None,
    })
}

/// The person a note's actor is: "you", or a member's handle.
fn person(actor: &str) -> Option<&str> {
    if actor == "user" { return Some("you") }
    actor.strip_prefix("member:").filter(|handle| !handle.is_empty())
}

/// Who wrote it, in the app's words rather than the store's; `None` where there's nobody to name.
pub(crate) fn who(actor: &str) -> Option<&str> {
    person(actor).or_else(|| match actor {
        "manager" | "orchestrator" => Some("orchestrator"),
        _ => actor.starts_with("agent:").then_some("agent"),
    })
}

/// One note as a line of the Activity. A note about the ticket itself (a move,
/// a start) is `quiet`: one faint line, naming who only when it was a person.
fn note(note: &Value, ticket: &str) -> Option<Value> {
    let id = note["id"].as_str().filter(|id| !id.is_empty())?;
    let body = note["body"].as_str().unwrap_or_default().trim();
    let kind = note["kind"].as_str().unwrap_or_default();
    let actor = note["actor"].as_str().unwrap_or_default();
    // What a quiet line says, before who.
    let said = match kind {
        // From the note's structure: its body is in the store's own words.
        "status_change" => Some(column(note["extra"]["to"].as_str().unwrap_or_default())
            .map_or_else(|| "Moved".to_string(), |to| format!("Moved to {to}"))),
        // Its body is the title, which the page's head already says.
        "created" => Some("Created".to_string()),
        "wait" => Some(if body.is_empty() { "Start changed".to_string() } else { body.to_string() }),
        "worker" => Some(if body.is_empty() { "Agent changed".to_string() } else { body.to_string() }),
        _ => None,
    };
    let quiet = said.is_some();
    let (text, by) = match said {
        Some(said) => (match person(actor) {
            Some(name) if matches!(kind, "status_change" | "created") => format!("{said} by {name}"),
            // A sentence's full stop would sit against the separator; an ellipsis stays.
            Some(name) => format!("{} · {name}", said.strip_suffix('.').filter(|cut| !cut.ends_with('.')).unwrap_or(&said)),
            None => said,
        }, None),
        None => {
            if body.is_empty() { return None }
            let label = match kind {
                "decision" => "Decision",
                "finding" => "Note · finding",
                "question" => "Question",
                "answer" => "Answer",
                "progress" => "Note · progress",
                _ => "Note",
            };
            (body.to_string(), Some(who(actor).map_or_else(|| label.to_string(), |name| format!("{label} · {name}"))))
        }
    };
    Some(entity_of(&Note {
        id: id.to_string(),
        ticket: ticket.to_string(),
        at: note["at"].as_i64().unwrap_or(0),
        text,
        by,
        quiet: quiet.then_some(true),
        moved: (kind == "status_change" && actor == "runner").then_some(true),
        done: (!quiet && kind == "progress").then_some(true),
    }))
}

fn put_notes(notes: &Value, ticket: &str) -> Vec<Value> {
    notes.as_array().into_iter().flatten().filter_map(|n| note(n, ticket)).collect()
}

/// Whether an agent can be started on a ticket in `status`: one that isn't over.
pub fn startable(status: &str) -> bool {
    matches!(status, "backlog" | "todo" | "needs_decision" | "in_progress" | "in_review")
}

/// Start agent, with the agents the runner has (`found`, none from one that doesn't say).
fn start(found: &Value, by_workflow: bool) -> PageStart {
    let found: Option<Vec<String>> = serde_json::from_value(found.clone()).ok().flatten();
    let agents: Vec<PageAgent> = [Preset::Claude, Preset::Codex, Preset::Cursor].into_iter().map(|p| PageAgent {
        id: p.command(), label: p.offered(found.as_deref()), unavailable: p.missing(found.as_deref()).then_some(true),
    }).collect();
    let refused = if by_workflow { Some(WORKFLOW_STARTS) }
        else { agents.iter().all(|a| a.unavailable.is_some()).then_some("The runner has no agent installed.") };
    PageStart { label: "Start agent", agent: "Agent", agents, refused }
}

/// `{task, notes, older, worktree: {id, branch}?, scope, front, files,
/// changes, reads, start: {agents, workflow}?}` as `{changes: {page, note}, more}`. `front`: the ticket is
/// on the runner in front, the only one whose terminals and source this page
/// opens. `files` and `changes`: what the runner can read of a worktree.
/// `start`: agents can be opened on tickets here, with what `start` needs.
pub fn page(request: &Value) -> Value {
    let task = &request["task"];
    let Some(id) = task["id"].as_str() else { return json!({ "changes": {}, "more": null }) };
    let status = task["status"].as_str().unwrap_or("unknown");
    let State { glyph, words, ago, now, live } = state(status);
    let control = crate::web_board::can_write(request["scope"].as_str().unwrap_or_default());
    let front = request["front"] != false;
    let worktree = &request["worktree"];
    // A worktree's source is read at Control, as `web_review` has it.
    let source = control && front && worktree["id"].is_string();
    let changes = source && request["changes"] == true;
    let tab = |id, label| PageTab { id, label };
    let mut tabs = vec![tab("activity", "Activity")];
    // Below Control a terminal can't be attached.
    if control && front { tabs.push(tab("terminal", "Terminal")) }
    tabs.push(tab("brief", "Brief"));
    if changes { tabs.push(tab("changes", "Changes")) }
    // Its age: how long it has been in its status, or since it was added where it has not started.
    let queued = matches!(status, "backlog" | "todo");
    let since = task[if queued { "created_at" } else { "status_since" }].as_i64().unwrap_or(0);
    let page = Page {
        id: id.to_string(),
        key: task["key"].clone(),
        title: task["title"].clone(),
        glyph,
        state: words,
        live: live.then_some(true),
        control: control.then_some(true),
        since: (since > 0 && !ago.is_empty()).then_some(PageSince { at: since, ago, now }),
        workspace: task["workspace"].as_str().map(str::to_string),
        branch: worktree["branch"].as_str().filter(|b| !b.is_empty()).map(str::to_string),
        worktree: worktree["id"].as_str().filter(|_| source).map(str::to_string),
        // The review's own words, and which of its two views the runner can read.
        review: source.then(|| crate::web_review::links(request["scope"].as_str().unwrap_or_default(), true, request["files"] == true, changes)),
        // Opening it marks it read on every device (ov-113): how far, by the runner's clock.
        seen: (control && front && request["reads"] == true)
            .then(|| ["created_at", "updated_at", "status_since"].iter().filter_map(|k| task[*k].as_i64()).max().unwrap_or(0)),
        tabs,
        brief: brief(task),
        start: (control && front && startable(status) && request["start"].is_object())
            .then(|| start(&request["start"]["agents"], request["start"]["workflow"] == true)),
    };
    json!({
        "changes": { "page": { "put": [entity_of(&page)] }, "note": { "put": put_notes(&request["notes"], id) } },
        "more": request["older"],
    })
}

/// A page of older notes: `{notes, next}` as `{changes: {note}, more}`.
pub fn notes(page: &Value, ticket: &str) -> Value {
    json!({ "changes": { "note": { "put": put_notes(&page["notes"], ticket) } }, "more": page["next"] })
}

/// How many files a ticket's worktree changes, for its Changes tab.
pub fn changed(ticket: &str, files: usize) -> Value {
    json!({ "changes": { "changed": { "put": [entity_of(&Changed { id: ticket.to_string(), files })] } } })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> Value {
        json!({
            "task": {
                "id": "t", "key": "ov-1743", "title": "The pane", "status": "in_progress", "status_since": 90, "created_at": 10, "updated_at": 120,
                "workspace": "w", "intent": "Say what the agents do.", "acceptance": [{ "text": "A card", "met": true }, { "text": "A line", "met": false }],
                "constraints": ["Tokens only", "No toasts"], "labels": ["web", "calm"], "waiting_on": [], "wait": null,
            },
            "notes": [
                { "id": "n1", "kind": "progress", "actor": "agent:0190", "at": 100, "body": "Step 2 done" },
                { "id": "n2", "kind": "status_change", "actor": "manager", "at": 90, "body": "moved from todo to in_progress",
                  "extra": { "from": "todo", "to": "in_progress" } },
                { "id": "n3", "kind": "comment", "actor": "user", "at": 80, "body": "  " },
            ],
            "older": "n2", "worktree": { "id": "wt", "branch": "ov-1743-pane" }, "scope": "control", "files": true, "changes": true, "reads": true,
        })
    }

    fn of(request: &Value) -> Value { page(request)["changes"]["page"]["put"][0].clone() }
    fn tabs(page: &Value) -> Vec<&str> { page["tabs"].as_array().unwrap().iter().map(|t| t["id"].as_str().unwrap()).collect() }

    #[test]
    fn a_ticket_in_progress_has_four_tabs_its_branch_and_its_brief() {
        let out = page(&request());
        let page = of(&request());
        assert_eq!(tabs(&page), ["activity", "terminal", "brief", "changes"]);
        assert_eq!((&page["glyph"], &page["state"], &page["live"]), (&json!("run"), &json!("In progress"), &json!(true)));
        assert_eq!(page["since"], json!({ "at": 90, "ago": "started {age} ago", "now": "started just now" }));
        assert_eq!((&page["branch"], &page["worktree"], &page["seen"]), (&json!("ov-1743-pane"), &json!("wt"), &json!(120)));
        let titles: Vec<_> = page["brief"].as_array().unwrap().iter().map(|s| s["title"].as_str().unwrap()).collect();
        assert_eq!(titles, ["Intent", "Done when", "Constraints", "Labels", "Waiting on"]);
        assert_eq!(page["brief"][1]["criteria"][0], json!({ "text": "A card", "met": true }));
        assert_eq!(page["brief"][3]["lines"], json!(["web, calm"]));
        assert_eq!(page["brief"][4]["lines"], json!(["Nothing."]));
        assert_eq!((&page["review"]["files"], &page["review"]["changes"]), (&json!("Files"), &json!("Changes")));
        assert_eq!(out["more"], "n2");
    }

    #[test]
    fn a_file_is_refused_in_words_about_the_ticket_s_agent() {
        let refused = words()["refused"].clone();
        for word in ["file_too_large", "files_too_large", "files", "image_too_large", "images", "unreadable", "runner_too_old", "no_agent"] {
            assert!(refused[word].as_str().is_some_and(|s| s.ends_with('.') && !s.contains("orchestrator")), "{word}");
        }
    }

    #[test]
    fn notes_are_lines_and_the_runners_own_are_quiet() {
        let out = page(&request());
        let notes = out["changes"]["note"]["put"].as_array().unwrap();
        assert_eq!(notes.len(), 2, "an empty note is not drawn");
        assert_eq!((&notes[0]["text"], &notes[0]["by"], &notes[0]["done"]), (&json!("Step 2 done"), &json!("Note · progress · agent"), &json!(true)));
        assert_eq!((&notes[1]["quiet"], &notes[1]["text"]), (&json!(true), &json!("Moved to In progress")));
        assert_eq!(notes[0]["ticket"], "t");
        let older = super::notes(&json!({ "notes": [{ "id": "a", "kind": "comment", "actor": "user", "at": 1, "body": "Hi" }], "next": null }), "t");
        assert_eq!(older["changes"]["note"]["put"][0]["by"], "Note · you");
        assert!(older["more"].is_null());
    }

    #[test]
    fn a_move_names_its_column_and_only_a_person() {
        for (actor, said, folds) in [
            ("runner", "Moved to In review", true),
            ("manager", "Moved to In review", false),
            ("user", "Moved to In review by you", false),
            ("member:bo", "Moved to In review by bo", false),
        ] {
            let line = note(&json!({ "id": "n", "kind": "status_change", "actor": actor, "at": 1,
                "body": "moved from in_progress to in_review", "extra": { "from": "in_progress", "to": "in_review" } }), "t").unwrap();
            assert_eq!((&line["text"], line["moved"] == true), (&json!(said), folds), "{actor}");
        }
    }

    #[test]
    fn a_name_follows_a_sentence_without_its_full_stop() {
        for (body, said) in [("In line to start.", "In line to start · bo"), ("Waiting...", "Waiting... · bo"), ("Why?", "Why? · bo")] {
            let line = note(&json!({ "id": "n", "kind": "wait", "actor": "member:bo", "at": 1, "body": body }), "t").unwrap();
            assert_eq!(line["text"], said);
        }
    }

    /// Every kind of note the runner sends, by every kind of actor, moved to every status (ov-2270).
    #[test]
    fn no_activity_line_shows_a_name_from_the_store() {
        use farcooler_protocol::v1::{TaskNoteKind, TaskStatus};
        let kinds: Vec<i32> = (0..).take_while(|raw| TaskNoteKind::try_from(*raw).is_ok()).collect();
        let statuses: Vec<&str> = (0..).take_while(|raw| TaskStatus::try_from(*raw).is_ok())
            .map(crate::tasks_json::status_word).chain(["a_newer_status"]).collect();
        assert!(kinds.len() > 10 && statuses.len() > 7);
        for kind in kinds.into_iter().map(crate::tasks_json::note_kind_word).chain(["a_newer_kind"]) {
            for to in &statuses {
                for actor in ["user", "member:bo", "manager", "runner", "unknown", "agent:0190-a", "a_newer_actor"] {
                    // A move's body is the store's own words; the others are sentences.
                    let body = if kind == "status_change" { format!("moved from needs_decision to {to}") } else { "Words.".into() };
                    let line = note(&json!({ "id": "n", "kind": kind, "actor": actor, "at": 1, "body": body,
                        "extra": { "from": "needs_decision", "to": to } }), "t").unwrap();
                    let shown = format!("{} {}", line["text"].as_str().unwrap(), line["by"].as_str().unwrap_or_default());
                    assert!(!shown.contains(['_', ':']), "{kind} by {actor} to {to}: {shown}");
                }
            }
        }
    }

    /// Below Control, and for a runner behind the one in front, nothing that opens a terminal or source is offered.
    #[test]
    fn a_reader_and_another_runner_get_the_activity_and_the_brief() {
        for (key, value) in [("scope", json!("read")), ("front", json!(false))] {
            let mut asked = request();
            asked[key] = value;
            let page = of(&asked);
            assert_eq!(tabs(&page), ["activity", "brief"]);
            for gone in ["worktree", "review", "seen"] { assert!(page.get(gone).is_none(), "{gone}") }
            assert_eq!(page["branch"], "ov-1743-pane");
        }
    }

    #[test]
    fn a_queued_ticket_says_what_it_waits_on_and_a_landed_one_does_not() {
        let mut asked = request();
        asked["task"]["status"] = json!("todo");
        asked["task"]["waiting_on"] = json!(["ov-1741"]);
        asked["task"]["wait"] = json!({ "kind": "in_line", "line": "build", "position": 2, "ahead": ["ov-9"] });
        let page = of(&asked);
        assert_eq!(page["since"]["at"], 10);
        assert_eq!(page["brief"][4]["lines"], json!(["ov-1741, until it lands", "A free build slot, after ov-9"]));
        asked["task"]["status"] = json!("done");
        let page = of(&asked);
        assert_eq!(page["state"], "Landed");
        assert!(page["brief"].as_array().unwrap().iter().all(|s| s["id"] != "waiting"));
    }

    /// ov-2033: an open ticket offers Start agent, to whoever may start one, and says why where it can't be.
    #[test]
    fn an_open_ticket_offers_to_start_an_agent() {
        let mut asked = request();
        assert!(of(&asked).get("start").is_none(), "a runner that can't open one on a ticket");
        asked["start"] = json!({ "agents": ["codex"], "workflow": false });
        let start = of(&asked)["start"].clone();
        assert_eq!((&start["label"], &start["agent"]), (&json!("Start agent"), &json!("Agent")));
        assert_eq!(start["agents"], json!([
            { "id": "claude", "label": "Claude Code · Not Installed", "unavailable": true }, { "id": "codex", "label": "Codex" },
            { "id": "cursor", "label": "Cursor · Not Installed", "unavailable": true },
        ]));
        assert!(start.get("refused").is_none());
        for (key, value) in [("scope", json!("read")), ("front", json!(false))] {
            let mut other = asked.clone();
            other[key] = value;
            assert!(of(&other).get("start").is_none(), "{key}");
        }
        asked["start"] = json!({ "agents": null, "workflow": true });
        assert_eq!(of(&asked)["start"]["refused"], WORKFLOW_STARTS);
        assert!(of(&asked)["start"]["agents"][0].get("unavailable").is_none(), "a runner that doesn't say has them all");
        asked["start"] = json!({ "agents": [], "workflow": false });
        assert_eq!(of(&asked)["start"]["refused"], "The runner has no agent installed.");
        for over in ["done", "cancelled"] {
            asked["task"]["status"] = json!(over);
            assert!(of(&asked).get("start").is_none(), "{over}");
        }
    }

    /// ov-2114: the page never says there is no agent before it knows, and says why a start couldn't be sent.
    #[test]
    fn the_terminal_tab_has_words_for_agents_not_read_and_a_start_not_sent() {
        let said = words()["terminal"].clone();
        assert_ne!(said["unread"], said["none"]);
        assert!(said["unread"].as_str().unwrap().contains("haven’t been read"));
        assert!(said["unsent"].as_str().unwrap().contains("no connection to the runner"), "{said}");
    }

    #[test]
    fn an_unchanged_ticket_keeps_its_version() {
        let mut asked = request();
        let v = of(&asked)["v"].clone();
        assert_eq!(of(&asked)["v"], v);
        asked["task"]["title"] = json!("Another");
        assert_ne!(of(&asked)["v"], v);
        assert_eq!(page(&json!({})), json!({ "changes": {}, "more": null }));
    }
}
