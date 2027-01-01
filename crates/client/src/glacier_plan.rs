//! Glacier's Plan (ov-1758, ov-1751 §3): what runs now, what is next and why
//! each ticket waits, the initiatives, and what was decided for you. The
//! rows' words and glyphs and the page's own words, from the core (R-112), so
//! the web client compares no status, phase or step word of its own.
//!
//! The facts are `plan.sections`' (`session::plan_sections`), which the
//! browser holds and replaces a section at a time. `plan` answers in the
//! browser's `Changes` shape, each entity with a `v` that is a hash of what it
//! says: `planSection` is a section's head, `planRow` a line under it. A
//! ticket is one row by its id whichever section it is in, so one that starts
//! moves from Next to Running now and is never drawn twice.

use serde::Serialize;
use serde_json::{Value, json};
use typeshare::typeshare;

use crate::glacier_landings::{named, step_title};
use crate::glacier_shell::entity_of;

/// A section of the Plan (ov-1758): its head, as the core orders and words it.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanSection {
    pub id: String,
    pub workspace: String,
    #[typeshare(serialized_as = "I54")]
    pub order: usize,
    /// Empty when the Plan has only something to say: `empty` is the page's then.
    pub title: &'static str,
    /// What the head adds: the agent places in use, or a count.
    pub note: String,
    /// Said under the head while it has no rows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub empty: Option<&'static str>,
    /// What this browser may do from it: change the order by hand, keep every ruling.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reorder: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_all: Option<bool>,
    /// There are more rows than it shows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub more: Option<bool>,
}

/// A line of the Plan: a ticket by its id, whichever section it is in, an
/// initiative, or a ruling.
#[typeshare]
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanRow {
    #[typeshare(typescript(type = "string"))]
    pub id: Value,
    pub workspace: String,
    pub section: String,
    #[typeshare(serialized_as = "I54")]
    pub rank: usize,
    #[typeshare(typescript(type = "string"))]
    pub title: Value,
    /// What it is doing, why it waits, or what comes next.
    pub sub: String,
    /// An initiative whose words name closed tickets: which words, and which tickets. A line of its own, so that
    /// it takes no room from `sub` (ov-2028).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stale: Option<String>,
    /// A ticket's status, with how far its run is (0 to 1); an icon on the rest.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "'todo' | 'run' | 'ask' | 'done' | 'fail'"))]
    pub glyph: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "'route' | 'check'"))]
    pub icon: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "string"))]
    pub key: Option<Value>,
    /// The ticket it opens.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "string"))]
    pub task: Option<Value>,
    /// Its age is from here, or its right column says this.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "number"))]
    pub since: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<String>,
    /// When its step began, where the sub says how long that is.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<I54>")]
    pub step_since: Option<i64>,
    /// The title's tooltip.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "string"))]
    pub detail: Option<Value>,
    /// An initiative's Next line, where this browser may change it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edit: Option<String>,
    /// What opening a ruling adds, and whether this browser may keep it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub more: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep: Option<bool>,
    /// Where one step up or down the order is, when this browser may move it there: for a ticket, the ticket to go
    /// before (`up`) or after (`down`); for an initiative, the place to take.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub up: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub down: Option<String>,
}

/// The most tickets a runner answers as next (`rpc_plan/sections.rs`): past it there is no more to show.
const NEXT_MAX: usize = 1000;

/// The page's words, besides the rows' and the heads' own.
pub fn words() -> Value {
    json!({
        "label": "Plan",
        "loading": "Loading the plan",
        "oldTitle": "Update needed",
        "reorder": "Reorder",
        "reorderHint": "Change the order of what’s next and of the initiatives",
        "done": "Done",
        "moveUp": "Move {what} up",
        "moveDown": "Move {what} down",
        "moveKeys": "Alt+Up and Alt+Down move the chosen line",
        "moveWhat": "The order",
        "inStep": "{age} in this step",
        "keep": "Keep",
        "keepHint": "Keep this decision",
        "keepAll": "Keep all",
        "more": "Show more",
        "next": "Next",
        "nextHint": "What happens next",
        "save": "Save",
        "cancel": "Cancel",
        "edit": "Edit what’s next",
        "keptWhat": "The decision",
        "keptAllWhat": "The decisions",
        "nextWhat": "The Next line",
    })
}

/// The engine's word for a stage kind: `"Build"`, or the key of `{"Review": …}`.
fn kind(stage: &str) -> String {
    match serde_json::from_str::<Value>(stage) {
        Ok(Value::String(kind)) => kind,
        Ok(Value::Object(of)) => of.keys().next().cloned().unwrap_or_default(),
        _ => String::new(),
    }
}

/// A step's title inside a sentence: "rebase", but "CI".
fn inside(title: &str) -> String {
    let mut chars = title.chars();
    match (chars.next(), chars.next()) {
        (Some(first), Some(second)) if second.is_lowercase() || second == ' ' => {
            first.to_lowercase().chain(title.chars().skip(1)).collect()
        }
        _ => title.into(),
    }
}

fn sentence(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |c| c.to_uppercase().chain(chars).collect())
}

fn text<'a>(of: &'a Value, field: &str) -> &'a str { of[field].as_str().unwrap_or_default().trim() }

/// Who is at it: the agent's role, else what its step is for.
fn role(ticket: &Value) -> Option<&'static str> {
    if ticket["landing"] == true { return Some("Lander"); }
    match (text(ticket, "role"), kind(text(&ticket["run"], "stage")).as_str()) {
        ("builder", _) | ("unspecified" | "", "Build") => Some("Builder"),
        ("reviewer", _) | ("unspecified" | "", "Review") => Some("Reviewer"),
        ("lander", _) => Some("Lander"),
        _ => None,
    }
}

/// The glyph and the line under a ticket that runs.
fn running(ticket: &Value) -> (&'static str, String) {
    let run = &ticket["run"];
    let who = role(ticket);
    let said = |words: String| match who {
        Some(who) => format!("{who} · {words}"),
        None => sentence(&words),
    };
    match text(run, "phase") {
        "WaitingQuestion" => return ("ask", said("waits on your answer".into())),
        "Starting" => return ("run", said("starting".into())),
        "Cancelling" => return ("run", said("stopping".into())),
        "Stalled" => return ("fail", said(reason(run).unwrap_or_else(|| "hasn’t been heard from".into()))),
        _ => {}
    }
    let doing = text(ticket, "doing");
    if run.is_null() {
        return ("run", said(if doing.is_empty() { "at work".into() } else { doing.into() }));
    }
    let step = inside(&step_title(&kind(text(run, "stage")), text(ticket, "stepId")));
    if ticket["landing"] == true {
        let checking = text(ticket, "checking");
        return ("run", said(format!("in the gate, {}", if checking.is_empty() { step } else { inside(checking) })));
    }
    let now = if doing.is_empty() { step } else { doing.into() };
    ("run", said(format!("step {} of {}, {now}", ticket["step"], ticket["steps"])))
}

fn reason(run: &Value) -> Option<String> {
    Some(text(run, "reason")).filter(|r| !r.is_empty()).map(str::to_string)
}

/// Where the runner ranks a ticket that is next (`rpc_plan/sections.rs`): one that asks, then one that is under way,
/// then one in To Do.
fn line_rank(ticket: &Value) -> u8 {
    if ticket["asks"] == true { 0 } else if !ticket["run"].is_null() || text(ticket, "status") != "todo" { 1 } else { 2 }
}

/// The glyph of a ticket that is next, and why it waits.
fn waiting(ticket: &Value) -> (&'static str, String) {
    let run = &ticket["run"];
    let phase = text(run, "phase");
    let question = text(ticket, "question");
    if ticket["asks"] == true {
        return ("ask", match text(run, "gate") {
            _ if !question.is_empty() => format!("Waits on you: {question}"),
            "review" => "Waits on your review".into(),
            "approval" => "Waits on your approval".into(),
            _ => "Waits on your answer".into(),
        });
    }
    match phase {
        "Failed" => return ("fail", reason(run).map_or_else(|| "Failed, with no reason given".into(), |r| format!("Failed: {r}"))),
        "Uncertain" => return ("fail", reason(run).unwrap_or_else(|| "How its last step ended isn’t known".into())),
        "Held" => return ("todo", "On hold until someone resumes it".into()),
        "WaitingReview" => return ("todo", "Waits on the orchestrator’s review".into()),
        "WaitingApproval" => return ("todo", "Waits on the orchestrator’s approval".into()),
        _ => {}
    }
    if ticket["landing"] == true {
        return ("todo", reason(run).unwrap_or_else(|| "Waits to land".into()));
    }
    let after: Vec<&str> = ticket["after"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if !after.is_empty() {
        let lands = if after.len() == 1 { "lands" } else { "land" };
        return ("todo", format!("Starts when {} {lands}", named(&after)));
    }
    if ticket["forSlot"] == true {
        // A run past its first step goes on; one at it starts.
        let goes = if ticket["step"].as_u64().unwrap_or(0) > 1 { "Goes on" } else { "Starts" };
        return ("todo", format!("{goes} when a slot frees"));
    }
    let why = match (reason(run), text(ticket, "status")) {
        (Some(reason), _) => reason,
        (_, _) if !run.is_null() => "Waits for the engine".into(),
        (_, "in_progress") => "In progress, with no agent on it".into(),
        (_, "in_review") => "Waits for review".into(),
        _ => "Ready to start".into(),
    };
    ("todo", why)
}

struct Out { rows: Vec<Value>, sections: Vec<Value>, workspace: String }

/// What a section's head adds besides its words.
#[derive(Default)]
struct Head { reorder: Option<bool>, keep_all: Option<bool>, more: Option<bool> }

impl Out {
    fn row(&mut self, section: &str, rank: usize, row: PlanRow) {
        let row = PlanRow { section: format!("{}:{section}", self.workspace), rank, workspace: self.workspace.clone(), ..row };
        self.rows.push(entity_of(&row));
    }

    /// `empty` is said under the head while it has no rows.
    fn section(&mut self, id: &str, order: usize, title: &'static str, note: String, empty: Option<&'static str>, head: Head) {
        self.sections.push(entity_of(&PlanSection {
            id: format!("{}:{id}", self.workspace), workspace: self.workspace.clone(), order, title, note, empty,
            reorder: head.reorder, keep_all: head.keep_all, more: head.more,
        }));
    }
}

/// A ticket's row: by its id, which is also what it opens.
fn ticket_row(t: &Value, glyph: &'static str, sub: String) -> PlanRow {
    PlanRow { id: t["task"].clone(), task: Some(t["task"].clone()), key: Some(t["key"].clone()), title: t["title"].clone(), glyph: Some(glyph), sub, ..PlanRow::default() }
}

/// `request`: `{workspace, running, next, initiatives, rulings, edit, keep, reorder, themes}` as `plan.sections` answered
/// them, or `{workspace, old: true}` from a runner without it.
pub fn plan(request: &Value) -> Value {
    let mut out = Out { rows: Vec::new(), sections: Vec::new(), workspace: text(request, "workspace").into() };
    if request["old"] == true {
        out.section("old", 0, "", String::new(), Some("This runner is too old to show the plan here. Update Far Cooler on it."), Head::default());
        return json!({ "changes": { "planSection": { "put": out.sections }, "planRow": { "put": [] } } });
    }
    let none = Vec::new();
    let list = |section: &'static str, of: &str| request[section][of].as_array().unwrap_or(&none).clone();

    let tickets = list("running", "tickets");
    for (rank, t) in tickets.iter().enumerate() {
        let (glyph, sub) = running(t);
        let mut row = ticket_row(t, glyph, sub);
        if glyph == "run" && let (Some(step), Some(steps @ 1..)) = (t["step"].as_u64(), t["steps"].as_u64()) {
            row.progress = Some((step as f64 / steps as f64 * 100.0).round() / 100.0);
        }
        // A time the runner doesn't know is 0, which is no age to draw.
        let at = |key: &str| t[key].as_i64().filter(|ms| *ms >= 1);
        row.since = at("since").map(|ms| json!(ms));
        row.step_since = at("stepSince");
        out.row("running", rank, row);
    }
    let slots = match (request["running"]["used"].as_u64(), request["running"]["slots"].as_u64()) {
        (Some(used), Some(1)) => format!("{used} of 1 agent slot"),
        (Some(used), Some(slots)) => format!("{used} of {slots} agent slots"),
        _ => String::new(),
    };
    out.section("running", 0, "Running now", slots, tickets.is_empty().then_some("Nothing is running."),
        Head { reorder: Some(request["reorder"] == true || request["themes"] == true), ..Head::default() });

    let tickets = list("next", "tickets");
    // The order by hand is the board's, which the runner keeps inside each rank of the line: one step stays in it.
    let movable = request["reorder"] == true;
    let near = |at: Option<usize>, rank: u8| {
        at.and_then(|at| tickets.get(at)).filter(|t| movable && line_rank(t) == rank).map(|t| text(t, "task").to_string())
    };
    for (rank, t) in tickets.iter().enumerate() {
        let (glyph, sub) = waiting(t);
        let group = line_rank(t);
        let (up, down) = (near(rank.checked_sub(1), group), near(Some(rank + 1), group));
        out.row("next", rank, PlanRow { up, down, ..ticket_row(t, glyph, sub) });
    }
    let total = request["next"]["total"].as_u64().unwrap_or(0);
    out.section("next", 1, "Next, in order", count(total), tickets.is_empty().then_some("Nothing is queued. Move a ticket to To Do to put it in line."),
        Head { more: Some((tickets.len() as u64) < total && tickets.len() < NEXT_MAX), ..Head::default() });

    // Every ticket done: it has nothing to say about order, unless its words are stale.
    let themes: Vec<(Value, Option<String>)> = list("initiatives", "initiatives").into_iter().filter_map(|theme| {
        let (done, total) = (theme["done"].as_u64().unwrap_or(0), theme["total"].as_u64().unwrap_or(0));
        let stale = stale(&theme);
        (total == 0 || done < total || stale.is_some()).then_some((theme, stale))
    }).collect();
    // The place of the initiative shown beside one, to take: paused ones are listed after the rest, whatever their
    // places, so one step stays on its side of that line.
    let movable = request["themes"] == true;
    let place = |at: Option<usize>, paused: &Value| {
        at.and_then(|at| themes.get(at)).filter(|(other, _)| movable && other["paused"] == *paused)
            .and_then(|(other, _)| other["place"].as_u64()).filter(|place| *place > 0).map(|place| place.to_string())
    };
    for (rank, (theme, stale)) in themes.iter().enumerate() {
        let (done, total) = (theme["done"].as_u64().unwrap_or(0), theme["total"].as_u64().unwrap_or(0));
        let (ask, next) = (text(theme, "ask"), text(theme, "next"));
        let sub = if !ask.is_empty() { format!("Waiting on you: {ask}") }
            else if !next.is_empty() { format!("Next: {next}") }
            else if theme["paused"] == true { "Paused".into() }
            else { "No next step yet".into() };
        out.row("initiatives", rank, PlanRow {
            id: theme["id"].clone(), title: theme["name"].clone(), icon: Some("route"), sub, stale: stale.clone(), meta: Some(format!("{done} of {total}")),
            detail: (!text(theme, "outcome").is_empty()).then(|| theme["outcome"].clone()),
            edit: (request["edit"] == true).then(|| next.to_string()),
            up: place(rank.checked_sub(1), &theme["paused"]), down: place(Some(rank + 1), &theme["paused"]),
            ..PlanRow::default()
        });
    }
    let initiatives = themes.len();
    if initiatives > 0 { out.section("initiatives", 2, "Initiatives", count(initiatives as u64), None, Head::default()); }

    let rulings = list("rulings", "rulings");
    for (rank, r) in rulings.iter().enumerate() {
        let key = r["keys"][0].as_str().map_or_else(|| format!("R-{}", r["number"]), str::to_string);
        let reversal = text(r, "reversal");
        out.row("rulings", rank, PlanRow {
            id: r["id"].clone(), key: Some(json!(key)), title: r["decision"].clone(), icon: Some("check"), sub: text(r, "why").to_string(),
            since: Some(r["at"].clone()), keep: Some(request["keep"] == true),
            more: (!reversal.is_empty()).then(|| format!("To reverse it: {reversal}")),
            ..PlanRow::default()
        });
    }
    if !rulings.is_empty() {
        let total = request["rulings"]["total"].as_u64().unwrap_or(0);
        out.section("rulings", 3, "Decided for you", count(total), None, Head { keep_all: Some(request["keep"] == true && total > 1), ..Head::default() });
    }
    json!({ "changes": { "planSection": { "put": out.sections }, "planRow": { "put": out.rows } } })
}

/// What a row says of a theme whose words name closed tickets: which words, so it is known what to rewrite
/// (ov-2028). `None` of one that names none.
fn stale(theme: &Value) -> Option<String> {
    let of = |field: &str| -> Vec<&str> { theme[field].as_array().into_iter().flatten().filter_map(Value::as_str).collect() };
    let (next, story) = (of("closedNext"), of("closedStory"));
    let words = match (next.is_empty(), story.is_empty()) {
        (true, true) => return None,
        (false, true) => "the Next line names",
        (true, false) => "the story names",
        (false, false) => "the Next line and story name",
    };
    let mut keys = next;
    for key in story {
        if !keys.contains(&key) { keys.push(key); }
    }
    let which = match keys.as_slice() {
        [one] => (*one).into(),
        [first @ .., last] if keys.len() <= 3 => format!("{} and {last}", first.join(", ")),
        _ => format!("{}, {} and {} more", keys[0], keys[1], keys.len() - 2),
    };
    Some(format!("Stale: {words} closed {which}"))
}

fn count(n: u64) -> String { if n == 0 { String::new() } else { n.to_string() } }

/// `plan`, as the browser calls it: JSON text in and out.
pub fn plan_json(request: &str) -> String {
    serde_json::from_str(request).map(|r| plan(&r)).unwrap_or_else(|_| json!({ "changes": {} })).to_string()
}

#[cfg(test)]
mod tests;
