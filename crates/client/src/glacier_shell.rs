//! What Glacier's frame (ov-1742) shows and says, from the core.
//!
//! Three pure functions, one JSON in and one out, shared by every client
//! (R-112), so the web frame holds no word and compares no status of its own:
//!
//! - `words`: every label, tooltip heading and palette group the frame draws.
//! - `agents`: the sidebar's Agents list, from `terminal.list` and Needs You:
//!   the orchestrator first, then agents, then plain shells, each with the
//!   glyph the core chose, then the agents that failed or exited (ov-1896).
//!   With them the orchestrator's `seat`, while nothing runs in it.
//! - `needs`: the Needs you screen's rows (ov-1755), from each runner's
//!   `needs_you.list`: which group each is in, the row's words, the open
//!   item's text, and its answers with what pressing each one sends. A
//!   workflow draft waiting for approval is one of the list's decisions, and
//!   its answers are Approve (the primary) and Decline.
//!
//! `agents` and `needs` answer in the browser's `Changes` shape: `{kind:
//! {put: [entity]}}`. An entity's `v` is a hash of what it says, so the push
//! transport can tell which rows changed and sends the store only those.

use serde::Serialize;
use serde_json::{Value, json};
use typeshare::typeshare;

use crate::work_view::{self, Preset};

/// One row of the sidebar's Agents list (ov-1751 §2): the orchestrator,
/// each agent with its status glyph, and plain shells, as the core orders
/// and words them. The glyph is the core's: the client never maps a status
/// word to one.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    /// The terminal it is: where its thread and its Terminal tab read.
    pub terminal: String,
    /// The core's words for the row (a ticket's title, "Orchestrator", "Shell · main").
    pub label: String,
    /// What the tooltip adds: the ticket's id and the agent's role.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// The core's own flags, so the client never compares a status word:
    /// this row is the orchestrator's (the pane's place in the list), and it
    /// has something to say (a question, a failure or work in hand), which
    /// the collapsed pane's rail shows as the glyph.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orchestrator: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub urgent: Option<bool>,
    /// Something to say beside its name while it runs: "Box blocked", when unsent words in its message box have kept
    /// messages out for over ten minutes (ov-2235). `detail` then says it whole.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// A plain shell, not an agent: drawn with a terminal icon, not a glyph.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shell: Option<bool>,
    /// An engine step (ov-2237): it has no terminal in the runner's list, so
    /// nothing opens a thread or a Terminal tab on it, and a ticket's page
    /// doesn't take it for its agent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<bool>,
    /// The ticket this agent works, by id, when it has one: what its row
    /// opens, and what a ticket page highlights in the sidebar.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ticket: Option<String>,
    #[typeshare(typescript(type = "'todo' | 'run' | 'ask' | 'done' | 'fail'"))]
    pub glyph: &'static str,
    /// The glyph once its asks are answered, when `glyph` is the ask's: an
    /// answer on Needs you drops the item at once, and the row (and the
    /// collapsed pane's rail) shows this without waiting for the runner
    /// (ov-1755).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(typescript(type = "'todo' | 'run' | 'done' | 'fail'"))]
    pub calm: Option<&'static str>,
    /// Its ticket page's state line ("Building · step 3 of 8"), the line once its asks are answered, and the agent
    /// and model it runs, for the line's tooltip (ov-1757).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doing: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calm_doing: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
    /// A building agent's fill, 0 to 1.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    /// The orchestrator pane's live line for a started agent, in the core's
    /// words: who, and what it is doing now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
    /// That line once its asks are answered, when it says it asks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calm_line: Option<String>,
    /// Set while nothing runs in it (ov-1896): the core's word for its state,
    /// and its Restart where the runner could take one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped: Option<Stopped>,
    /// Its place in the list, lowest first: the orchestrator, agents, shells,
    /// stopped agents.
    #[typeshare(serialized_as = "I54")]
    pub rank: u64,
    /// The workspace whose Agents list it is in; none for a shell the runner places in none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
}

/// What a stopped row adds: its state, and Restart where the runner could take it.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct Stopped {
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restart: Option<Restart>,
}

/// A Restart button in the core's words; `refused` is why it is off.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct Restart {
    pub label: &'static str,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused: Option<&'static str>,
}

/// The orchestrator's place while nothing runs in it (ov-1896), by
/// workspace id: why, and what the core offers about it.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct Seat {
    pub id: String,
    #[typeshare(typescript(type = "'none' | 'ended' | 'unknown'"))]
    pub state: &'static str,
    pub line: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restart: Option<SeatRestart>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<SeatStart>,
}

/// The seat's Restart: the ended orchestrator's, and the terminal it restarts.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct SeatRestart {
    pub label: &'static str,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused: Option<&'static str>,
    #[typeshare(typescript(type = "string"))]
    pub terminal: Value,
}

/// Starting an orchestrator: the button, the agent picker's label and its agents.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct SeatStart {
    pub label: &'static str,
    pub agent: &'static str,
    #[typeshare(typescript(type = "readonly SeatAgent[]"))]
    pub agents: Vec<SeatAgent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused: Option<&'static str>,
}

/// One agent an orchestrator can be started with.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct SeatAgent {
    pub id: &'static str,
    pub label: &'static str,
}

/// A thing waiting on a person: one row of Needs you (ov-1755), from each
/// runner's `needs_you.list` as the core projects it. Every word is the
/// core's, and each answer carries what pressing it sends, so the client
/// compares no kind.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Need {
    pub id: String,
    /// The connection it came from: "" for the runner in front.
    pub runner: String,
    /// Its group, the group's head and the group's place (Yours, Everyone
    /// else, On other runners, Runner). A `headed` group shows its head even
    /// when the list doesn't split.
    pub group: &'static str,
    pub group_title: &'static str,
    #[typeshare(serialized_as = "I54")]
    pub group_order: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headed: Option<bool>,
    /// Its place in the whole list, lowest first.
    #[typeshare(serialized_as = "I54")]
    pub rank: usize,
    /// The row: the id column (a ticket's key, or the runner's name), its
    /// words, and what it adds at the right (a review's size).
    pub key: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<String>,
    /// The open item: what it is, named once ("Decision"), and its whole text.
    pub about: String,
    pub body: String,
    /// Its ticket: the key the row shows, and the id that opens it, on the board of `workspace`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ticket: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ticket_title: Option<String>,
    /// The terminal that asked, if one did: its agent's glyph clears with it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
    #[typeshare(serialized_as = "I54")]
    pub since: i64,
    /// The workspace it was asked in, whose orchestrator thread draws it; none for an item the runner places in none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    /// The question's words, which the pane's card and its one-line form draw.
    pub text: String,
    /// Who asks, in the core's words, on an item this browser can answer
    /// (the pane draws those as cards), and what it adds to the question.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub who: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// It adds to the count (a quiet note does not).
    pub counted: bool,
    #[typeshare(typescript(type = "'ask' | 'todo'"))]
    pub glyph: &'static str,
    pub answers: Vec<NeedAnswer>,
    /// R writes a reply, sent as the answer to the ticket's question.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<NeedReply>,
    /// The pull request or review thread on github.com, which the open item
    /// links in a new tab: the core carries only a link that passes the
    /// `githubLink` rule. A pull request to review has no other way forward.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

/// The ticket a Needs you reply is written to.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct NeedReply {
    pub task: String,
}

/// One of an item's answers: its words and what pressing it sends.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct NeedAnswer {
    pub id: String,
    pub title: String,
    /// Needs you's recommended answer: every open item has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary: Option<bool>,
    /// The runner (or a draft) names it primary: what the pane's card fills.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destructive: Option<bool>,
    #[typeshare(typescript(type = "{ how: 'ask'; terminal: string; ask: string; option: string } | { how: 'decide'; task: string; body: string } | { how: 'open'; terminal: string } | { how: 'changes'; task: string }"))]
    pub press: Press,
}

/// What an answer does on its runner: answers an agent's ask, writes the
/// answer to a ticket's question (a decision, a draft's Approve), opens the
/// agent's terminal and sends nothing, or (a review's) opens the ticket's
/// Changes view (ov-1894). Typeshare words no internally tagged enum, so
/// `NeedAnswer::press` spells it out for TypeScript.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "how", rename_all = "lowercase")]
pub enum Press {
    Ask { terminal: String, ask: String, option: String },
    Decide { task: String, body: String },
    Open { terminal: String },
    Changes { task: String },
}

/// The frame's words. `count` holds `{n}` where the number goes.
pub fn words() -> Value {
    json!({
        "sidebar": "Workspace", "page": "Page", "pane": "Orchestrator", "skip": "Skip to the page",
        "screens": { "home": "Home", "needs": "Needs you", "board": "Board", "plan": "Plan", "landings": "Landings" },
        "search": "Search", "agents": "Agents", "settings": "Settings", "keyboard": "Keyboard map",
        "orchestrator": "Orchestrator", "foldPane": "Fold the orchestrator", "openPane": "Open the orchestrator",
        "dockPane": "Dock the orchestrator", "closePane": "Close",
        "hideSidebar": "Hide the sidebar", "showSidebar": "Show the sidebar", "switchWorkspace": "Switch workspace",
        "back": "Back", "tabBar": "Sections", "more": "More",
        "palette": {
            "go": "Go to", "tickets": "Tickets", "agents": "Agents", "workspaces": "Workspaces", "window": "Window",
            "openWorkspace": "Open", "focusComposer": "Message the orchestrator", "tools": "Workspace",
        },
        "runner": "Runner",
        "lost": "{n} lost terminals",
        "help": { "title": "Keyboard map", "close": "Done", "rebind": "Change Shortcuts…" },
        "keys": {
            "palette": "Search and run a command", "composer": "The orchestrator's composer, and back",
            "pane": "Fold or dock the orchestrator", "sidebar": "Show or hide the sidebar",
            "workspace": "Switch workspace", "back": "Back", "settings": "Settings", "help": "This map",
            "region": "Next region (Shift: previous)", "go": "Go to Needs you, Board, Plan, Landings",
        },
        "count": "{n} waiting",
        "thread": crate::glacier_thread::words(),
        "needs": needs_words(),
        "homePage": home_words(),
        "chats": crate::glacier_chats::words(),
    })
}

/// The app's Home (ov-2095): who is at work, and the way to what has no tab.
fn home_words() -> Value {
    json!({
        "label": "Home", "atWork": "At work", "idle": "No agent is at work.",
        "reading": "Reading…",
    })
}

/// The Needs you screen's words (ov-1755). Apart from `words`: together they are
/// more than one `json!` expands.
fn needs_words() -> Value {
    json!({
        "title": "Needs you", "label": "Waiting on you", "emptyTitle": "All caught up", "empty": "Nothing is waiting on you.",
        "opening": "Reading what is waiting…", "reply": "Reply…", "replyLabel": "Your reply",
        "send": "Send", "cancel": "Cancel", "openTicket": "Open the ticket (Enter)", "onGitHub": "View on GitHub",
        "answering": "Sending…", "refused": "That answer didn’t reach the runner. The item is back.",
        "refusedFor": crate::answer_refusal::gate_sentences(),
        "goneTitle": "No longer waiting",
        "gone": "The item you had open is no longer waiting. Choose another to open it.",
        "keys": "J / K move · 1–9 answer · R reply · Enter opens the ticket or pull request",
        "ages": { "now": "now", "m": "{n}m", "h": "{n}h", "d": "{n}d" },
        "tab": "Far Cooler", "tabCount": "({n}) Far Cooler",
    })
}

/// FNV-1a over `text`, kept to what a JS number holds exactly.
fn version(text: &str) -> u64 {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in text.bytes() {
        hash ^= u32::from(byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    u64::from(hash)
}

/// `value` with its `v`: a hash of everything it says, so a changed entity is told from an unchanged one. Not an
/// order: a later `v` may be lower (the client takes the latest it is told).
pub(crate) fn entity(mut value: Value) -> Value {
    let v = version(&value.to_string());
    value["v"] = json!(v);
    value
}

/// `entity`, of a view model: what the store holds of it, with its `v`.
pub(crate) fn entity_of(model: &impl serde::Serialize) -> Value {
    entity(serde_json::to_value(model).expect("a view model serializes"))
}

/// The Agents list. `request`: `{workspace, terminals: [work_view::Terminal],
/// needs: needs_you.list}`. Terminals of another workspace are left out; a
/// plain shell with no workspace is every workspace's.
///
/// Only live terminals are agents (ov-1778): one that exited, failed or was
/// lost is not working on anything, so it is not listed (the old Terminals
/// page offered lost ones Recover; the frame offers them once, apart). A
/// workspace has one orchestrator: the first live one listed is it, and any
/// other terminal flagged as an orchestrator is a leftover, not an agent.
///
/// With `ticket` in place of `workspace`, only the agents on that ticket, by
/// their own link to it and whatever workspace each is in (ov-2114): a ticket
/// moved to another board leaves its agent's terminal in the one it was opened
/// in. Each row is the same as in its own workspace's list.
///
/// With `engine`, the workspace's `plan.agents` (ov-2237): an engine step runs
/// in no terminal of the runner's list, so each is a row of its own, paused or
/// not.
pub fn agents(request: &Value) -> Value {
    let workspace = request["workspace"].as_str();
    let ticket = request["ticket"].as_str();
    let empty = Vec::new();
    let terminals = request["terminals"].as_array().unwrap_or(&empty);
    let items = request["needs"]["items"].as_array().unwrap_or(&empty);
    let asking = |terminal: &str| items.iter().any(|i| i["terminal"]["id"].as_str() == Some(terminal));
    let asked_on = |terminal: &str, what: &str| {
        items.iter().find(|i| i["terminal"]["id"].as_str() == Some(terminal)).and_then(|i| i["task"][what].as_str())
    };
    let ticket_of = |terminal: &str| asked_on(terminal, "key");
    // Writes are Control's; a request that doesn't say is taken as able, and the runner still refuses.
    let control = request["control"].as_bool().unwrap_or(true);
    let here_listed = |terminal: &&Value| {
        let here = terminal["workspace"].as_str();
        here.is_none() || workspace.is_none() || here == workspace
    };
    // The seat: a live orchestrator, or with none, the last one listed that ended (or that the runner can't vouch for).
    let seats = || terminals.iter().filter(here_listed)
        .filter(|t| t["orchestrator"] == true && t["id"].as_str().is_some_and(|id| !id.is_empty()));
    let live = |t: &&Value| matches!(t["state"].as_str(), Some("running" | "starting"));
    let running = seats().any(|t| live(&t));
    let ended = if running { None } else { seats().next_back() };
    let mut rows = Vec::new();
    let mut seated = false;
    for (place, terminal) in terminals.iter().enumerate() {
        let id = terminal["id"].as_str().unwrap_or_default();
        let here = terminal["workspace"].as_str();
        if id.is_empty() || (here.is_some() && workspace.is_some() && here != workspace) { continue }
        let state = terminal["state"].as_str().unwrap_or("unknown");
        let orchestrator = terminal["orchestrator"].as_bool().unwrap_or(false);
        let agent = terminal["agent"].as_bool().unwrap_or(false);
        // Listed: what runs, the seat's ended orchestrator, and agents that failed or exited. Lost agents and
        // stopped shells are offered elsewhere (the lost line), and an old orchestrator not at all (ov-1778).
        let stopped = !matches!(state, "running" | "starting");
        if orchestrator {
            if ended.is_some_and(|t| !std::ptr::eq(t, terminal)) || (ended.is_none() && (stopped || std::mem::replace(&mut seated, true))) { continue }
        } else if stopped && !(agent && matches!(state, "exited" | "error")) {
            continue
        }
        // `calm` is the glyph once its asks are answered: Needs you drops an answered
        // item at once, and the row shows this without waiting for the runner.
        let calm = match state { "running" | "starting" => "run", "exited" => "todo", "unknown" => "todo", _ => "fail" };
        let glyph = if asking(id) && !stopped { "ask" } else { calm };
        let title = terminal["title"].as_str().unwrap_or_default();
        let (label, rank) = if orchestrator {
            ("Orchestrator", 0)
        } else {
            (title, (if stopped { 2_000 } else if agent { 1 } else { 1_000 }) + place as u64)
        };
        let mut row = Agent {
            id: id.to_string(), terminal: id.to_string(), label: label.to_string(), glyph, rank,
            calm: (glyph != calm).then_some(calm),
            orchestrator: orchestrator.then_some(true),
            urgent: (orchestrator && glyph != "run").then_some(true),
            note: None,
            shell: (!orchestrator && !agent).then_some(true),
            step: None,
            // The ticket it works, by the id that opens it (ov-1757): the terminal's own, or on a runner that doesn't
            // say, its ask's.
            ticket: terminal["task"].as_str().or_else(|| asked_on(id, "id")).filter(|_| agent && !orchestrator).map(str::to_string),
            detail: ticket_of(id).map(str::to_string),
            progress: None, doing: None, calm_doing: None, harness: None,
            // Whose list it is in, so a workspace's list leaves out another's
            // rows its topic still holds; a shell placed in none is every one's.
            workspace: here.filter(|_| workspace.or(ticket).is_some()).map(str::to_string),
            stopped: stopped.then(|| stopped_row(terminal, control)),
            line: None, calm_line: None,
        };
        if ticket.is_some() && row.ticket.as_deref() != ticket { continue }
        if !stopped && terminal["boxHeld"].is_object() {
            row.note = Some("Box blocked".into());
            row.detail = Some(BOX_HELD.into());
            row.urgent = orchestrator.then_some(true);
        }
        if agent && !orchestrator {
            // Its ticket page's state line: what it is doing, and how far through its own list.
            let steps = match (terminal["planDone"].as_u64(), terminal["planTotal"].as_u64()) {
                (Some(done), Some(total)) if total > 0 => Some((done.min(total), total)),
                _ => None,
            };
            let building = match steps {
                Some((done, total)) if done < total => format!("Building · step {} of {total}", done + 1),
                _ => "Building".to_string(),
            };
            row.progress = steps.filter(|_| !stopped).map(|(done, total)| done as f64 / total as f64);
            row.doing = Some(if stopped { state_label(state).to_string() } else if glyph == "ask" { "Needs you".to_string() } else { building.clone() });
            if glyph != calm { row.calm_doing = Some(building) }
            row.harness = terminal["harness"].as_str().map(str::to_string);
        }
        // The orchestrator pane's live line for a started agent (ov-1751): who,
        // and what it is doing now, redrawn in place as its glyph changes.
        if agent && !orchestrator && !stopped {
            let who = ticket_of(id).unwrap_or(title);
            let says = |glyph: &str| {
                let doing = match glyph { "ask" => "asks", "fail" => "stopped", "done" => "is done", "run" => "is working", _ => "is waiting" };
                format!("{who} {doing}")
            };
            row.line = Some(says(glyph));
            // And once its asks are answered, with the glyph below.
            if glyph != calm { row.calm_line = Some(says(calm)) }
        }
        rows.push(entity_of(&row));
    }
    if let Some(workspace) = workspace {
        let steps = request["engine"].as_array().unwrap_or(&empty);
        for (place, step) in steps.iter().filter(|step| engine_step(step, terminals)).enumerate() {
            rows.push(entity_of(&step_row(step, workspace, place)));
        }
    }
    let mut changes = json!({ "agent": { "put": rows } });
    if let Some(workspace) = workspace.filter(|w| !w.is_empty() && !running) {
        changes["seat"] = json!({ "put": [entity_of(&seat(workspace, ended, control))] });
    }
    json!({ "changes": changes })
}

/// Whether a `plan.agents` row is an engine step: the runner lists one under its
/// session's id as its terminal too, titled `Engine: <item>`, and in no list of
/// terminals. A builder in a pane, a subagent and the orchestrator are not.
fn engine_step(agent: &Value, terminals: &[Value]) -> bool {
    agent["title"].as_str().is_some_and(|title| title.starts_with("Engine: "))
        && agent["id"].as_str().is_some_and(|id| agent["terminal"].as_str() == Some(id) && !terminals.iter().any(|t| t["id"] == id))
}

/// An engine step's row: its ticket's key, or the first and how many more, and what it is doing. The part is named only
/// where that word doesn't say it, as when it is paused or asks.
/// Whether it waits on the person is the runner's word: its Needs you item names no terminal. So it has no `calm`
/// glyph either: nothing on Needs you answers it.
fn step_row(step: &Value, workspace: &str, place: usize) -> Agent {
    let id = step["id"].as_str().unwrap_or_default();
    let tickets = step["tickets"].as_array().map(Vec::as_slice).unwrap_or_default();
    let keys: Vec<&str> = tickets.iter().filter_map(|t| t["key"].as_str()).filter(|key| !key.is_empty()).collect();
    // Short, so the state after it is never cut: a group may have 32 tickets.
    let key = match keys.as_slice() {
        [] => step["title"].as_str().unwrap_or_default().trim_start_matches("Engine: ").to_string(),
        [one] => one.to_string(),
        [first, more @ ..] => format!("{first} and {} more", more.len()),
    };
    let (role, doing) = if step["role"] == "reviewer" { ("Reviewer", "Reviewing") } else { ("Builder", "Building") };
    let (glyph, doing) = if step["doing_now"] == farcooler_protocol::engine_step::NEEDS_YOU {
        ("ask", format!("{role} needs you"))
    } else if step["working"] == false {
        ("todo", format!("{role} paused"))
    } else {
        ("run", doing.to_string())
    };
    Agent {
        id: id.to_string(), terminal: id.to_string(), label: key.clone(), step: Some(true),
        glyph, rank: 500 + place as u64,
        ticket: tickets.first().and_then(|t| t["task"].as_str()).map(str::to_string),
        detail: Some(key), doing: Some(doing),
        harness: step["harness"].as_str().map(str::to_string), workspace: Some(workspace.to_string()),
        calm: None, calm_doing: None,
        orchestrator: None, urgent: None, note: None, shell: None, progress: None, stopped: None,
        line: None, calm_line: None,
    }
}

/// A row's `detail` while its message box keeps messages out (ov-2235).
const BOX_HELD: &str = "Unsent words in its message box are keeping messages out. Send it a message to choose what to do with them.";

/// A stopped terminal's state, as its row says it.
fn state_label(state: &str) -> &'static str {
    match state { "exited" => "Exited", "error" => "Failed", "lost" => "Lost", _ => "State unknown" }
}

/// Why this caller may not restart or start here: their grant, then the runner's own word on them.
fn refusal(terminal: Option<&Value>, control: bool) -> Option<&'static str> {
    if !control { return Some(work_view::READ_ONLY) }
    terminal?["restartRefusal"].as_str().map(|what| work_view::failure("", "not-yours", what))
}

/// What a stopped row adds: its state, and Restart where the runner could take it.
fn stopped_row(terminal: &Value, control: bool) -> Stopped {
    let state = terminal["state"].as_str().unwrap_or("unknown");
    let restart = matches!(state, "exited" | "error" | "lost").then(|| {
        let title = terminal["title"].as_str().unwrap_or_default();
        let who = if terminal["orchestrator"] == true { "the orchestrator" } else { title };
        Restart { label: "Restart", name: format!("Restart {who}"), refused: refusal(Some(terminal), control) }
    });
    Stopped { state: state_label(state), restart }
}

/// The orchestrator's place while nothing runs in it (ov-1896): why, and what can be done about it. An ended one
/// is restarted, which returns to its conversation, or left for a new one; an unvouched one gets neither.
fn seat(workspace: &str, ended: Option<&Value>, control: bool) -> Seat {
    let state = ended.map(|t| t["state"].as_str().unwrap_or("unknown"));
    let (kind, line) = match state {
        None => ("none", "This workspace has no orchestrator."),
        Some("exited") => ("ended", "The orchestrator has ended."),
        Some("error") => ("ended", "The orchestrator failed to start."),
        Some("lost") => ("ended", "The orchestrator was lost."),
        Some(_) => ("unknown", "The runner can’t say whether the orchestrator is running."),
    };
    let mut seat = Seat { id: workspace.to_string(), state: kind, line, restart: None, start: None };
    if kind == "unknown" { return seat }
    seat.restart = ended.and_then(|terminal| {
        let Restart { label, name, refused } = stopped_row(terminal, control).restart?;
        Some(SeatRestart { label, name, refused, terminal: terminal["id"].clone() })
    });
    let agents = [Preset::Claude, Preset::Codex, Preset::Cursor].iter()
        .map(|p| SeatAgent { id: p.command(), label: p.label() }).collect();
    let label = if ended.is_some() { "Start New" } else { "Start Orchestrator" };
    seat.start = Some(SeatStart { label, agent: "Agent", agents, refused: refusal(None, control) });
    seat
}

/// A group of the Needs you list: its id, its head and its place. `headed`
/// groups show their head even when the list doesn't split (ov-1751: the
/// runner's own items group under Runner).
struct Group { id: &'static str, title: &'static str, order: u32, headed: bool }

const YOURS: Group = Group { id: "yours", title: "Yours", order: 0, headed: false };
const OTHERS: Group = Group { id: "others", title: "Everyone else", order: 1, headed: false };
const ELSEWHERE: Group = Group { id: "elsewhere", title: "On other runners", order: 2, headed: false };
const RUNNER: Group = Group { id: "runner", title: "Runner", order: 3, headed: true };

fn known(kind: &str) -> bool {
    matches!(kind, "ask" | "blocked" | "decision" | "review" | "pr_review" | "pr_thread" | "claude_login" | "fyi")
}

/// What an item is, as the open item's faint line names it once.
fn kind_label(kind: &str) -> &'static str {
    match kind {
        "ask" => "Asks to run", "blocked" => "Blocked", "decision" => "Decision", "review" => "Ready for review",
        "pr_review" => "Pull request to review", "pr_thread" => "Review thread", "claude_login" => "Claude sign-in",
        "fyi" => "Note", _ => "Needs you",
    }
}

/// `1140` as `1,140`.
fn grouped(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 { out.push(',') }
        out.push(c);
    }
    out
}

/// The approve answer of a workflow draft's question, if `item` is one, from
/// what Needs You carries. Its options are exactly `approve <code>` and
/// `decline`, and the question shows the code.
fn draft_approval(item: &Value) -> Option<&str> {
    if item["kind"] != "decision" { return None }
    let ids: Vec<&str> = item["actions"].as_array()?.iter().filter_map(|a| a["id"].as_str()).collect();
    let [approve, "decline"] = ids.as_slice() else { return None };
    let shown = item["question"].as_str()?.contains(&format!("`{approve}`"));
    (approve.starts_with("approve ") && shown).then_some(*approve)
}

fn first_line(text: &str) -> &str {
    text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default()
}

/// `link` if it is github.com's: https, the bare host and that host whole, with
/// no space or backslash in it. It is text from a repository, so it is checked
/// again here.
fn github_link(link: &str) -> Option<&str> {
    if link.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\') { return None }
    let rest = link.get(..19).filter(|head| head.eq_ignore_ascii_case("https://github.com/"))
        .map(|_| &link[19..])
        .or_else(|| link.eq_ignore_ascii_case("https://github.com").then_some(""))?;
    // Nothing in the path that a URL reads as an authority.
    (!rest.starts_with('/')).then_some(link)
}

/// `#213` from `https://github.com/acme/billing/pull/213`, if it is shaped so.
fn pull_number(link: &str) -> Option<String> {
    let path = link.get(19..)?.split(['#', '?']).next()?;
    let parts: Vec<&str> = path.split('/').collect();
    match parts.as_slice() {
        [owner, name, "pull", number, ..] if !owner.is_empty() && !name.is_empty() && number.parse::<u32>().is_ok() => Some(format!("#{number}")),
        _ => None,
    }
}

/// One Needs you row, or None for an item with no id. `runner` is the id of
/// the connection it came from ("" for the runner in front).
fn need(runner: &str, runner_name: &str, item: &Value) -> Option<(u32, bool, u64, Need)> {
    let id = item["id"].as_str()?;
    let kind = item["kind"].as_str().unwrap_or("unknown");
    let question = item["question"].as_str().unwrap_or_default();
    let task = &item["task"];
    let terminal = item["terminal"]["id"].as_str();
    let ticket = task["key"].as_str().filter(|k| !k.is_empty());
    let ticket_title = task["title"].as_str().unwrap_or_default();
    let draft = draft_approval(item);
    // A pull request to review is the owner's own, wherever its runner is: Runner is the runner's own items.
    let group = if kind == "claude_login" || (kind != "pr_review" && task.is_null() && terminal.is_none()) { RUNNER }
        else if !runner.is_empty() { ELSEWHERE }
        else if item["concern"]["yours"] == false { OTHERS }
        else { YOURS };

    let summary = first_line(question);
    let title = match (kind, draft) {
        (_, Some(_)) => format!("Approve a workflow change: {}", first_line(question).trim_start_matches('#').trim()),
        ("review", _) if !ticket_title.is_empty() => format!("Ready for review: {ticket_title}"),
        ("blocked", _) => format!("Blocked: {summary}"),
        _ if summary.is_empty() => kind_label(kind).to_string(),
        _ => summary.to_string(),
    };
    let label = if draft.is_some() { "Workflow draft" } else { kind_label(kind) };
    // The open item's faint line: what it is, named once, and the ticket it is on (linked).
    let about = if ticket.is_some() { format!("{label} on") } else { label.to_string() };
    // The row's title already says the question's first line (ov-1933): the open body is what comes after it.
    let mut body = question.trim_start().strip_prefix(summary).unwrap_or(question).trim().to_string();
    if let Some(detail) = item["detail"].as_str().filter(|d| !d.trim().is_empty() && kind != "review") {
        body = if body.is_empty() { detail.to_string() } else { format!("{body}\n\n{detail}") };
    }

    let task_id = task["id"].as_str();
    let mut answers = Vec::new();
    for action in item["actions"].as_array().map(Vec::as_slice).unwrap_or_default() {
        let (Some(option), Some(label)) = (action["id"].as_str(), action["title"].as_str()) else { continue };
        let press = if option == "open" {
            terminal.map(|t| Press::Open { terminal: t.to_string() })
        } else if kind == "ask" {
            match (terminal, item["ask_id"].as_str()) {
                (Some(t), Some(ask)) => Some(Press::Ask { terminal: t.to_string(), ask: ask.to_string(), option: option.to_string() }),
                _ => None,
            }
        } else if matches!(kind, "decision" | "pr_thread") {
            task_id.map(|task| Press::Decide { task: task.to_string(), body: option.to_string() })
        } else { None };
        let Some(press) = press else { continue };
        let mut answer = NeedAnswer { id: option.to_string(), title: label.to_string(), primary: None, marked: None, destructive: None, press };
        // `marked` is a primary the runner (or the draft) names, which the pane's card fills; `primary` below
        // is Needs you's recommended answer, which every open item has.
        match draft {
            Some(approve) if option == approve => {
                answer.title = "Approve".into();
                answer.primary = Some(true);
                answer.marked = Some(true);
            }
            Some(_) => { answer.title = "Decline".into(); answer.destructive = Some(true) }
            None => {
                if action["primary"] == true { answer.primary = Some(true); answer.marked = Some(true) }
                if action["destructive"] == true { answer.destructive = Some(true) }
            }
        }
        answers.push(answer);
    }
    // A review's changes (ov-1894): the ticket's Changes view, on the runner in front, which is the only one whose
    // tickets this page draws. An item with no actions is one below Control, which may not read source.
    let readable = item["actions"].as_array().is_some_and(|a| !a.is_empty()) && item["worktree"].is_object();
    if kind == "review" && runner.is_empty() && readable && item["workspace_id"].is_string() {
        if let Some(task) = task_id {
            let press = Press::Changes { task: task.to_string() };
            answers.insert(0, NeedAnswer { id: "changes".into(), title: "Review Changes".into(), primary: None, marked: None, destructive: None, press });
        }
    }
    // One recommended answer: the runner's, or else the first that sends something and isn't destructive.
    if !answers.iter().any(|a| a.primary == Some(true)) {
        if let Some(first) = answers.iter_mut().find(|a| a.destructive != Some(true) && !matches!(a.press, Press::Open { .. })) {
            first.primary = Some(true);
        }
    }

    // Whether this browser can answer it: an ask needs its id (absent below Control), a decision its task.
    let answerable = answers.iter().any(|a| !matches!(a.press, Press::Open { .. } | Press::Changes { .. }));
    let counted = kind != "fyi";
    // The pull request or thread on GitHub, for a kind that has one, and only when the link is github.com's.
    let link = matches!(kind, "pr_review" | "pr_thread").then(|| item["link"].as_str().and_then(github_link)).flatten();
    // A pull request with no ticket shows its number (the detail says where); the runner's own items its name.
    let number = (kind == "pr_review").then(|| link.and_then(pull_number).unwrap_or_default());
    let key = ticket.or(item["terminal"]["label"].as_str().filter(|l| !l.is_empty()))
        .map(str::to_string).or(number).unwrap_or_else(|| runner_name.to_string());
    // The pane's card (ov-1751): who asks, and what it adds to the question.
    // Only a terminal makes it an agent's question (ov-1933): from the CLI it is the ticket's own.
    let who = answerable.then(|| match (ticket, terminal, item["terminal"]["label"].as_str()) {
        (Some(key), Some(_), _) => format!("{key}'s agent asks"),
        (None, Some(_), Some(label)) if !label.is_empty() => format!("{label} asks"),
        (None, Some(_), _) => "An agent asks".to_string(),
        (Some(key), None, _) => format!("{key} asks"),
        (None, None, _) => "A question".to_string(),
    });
    let tree = &item["worktree"];
    let meta = match (kind, tree["insertions"].as_u64(), tree["deletions"].as_u64()) {
        ("review", Some(ins), Some(del)) => Some(format!("+{} −{}", grouped(ins), grouped(del))),
        _ => None,
    };
    let row = Need {
        id: if runner.is_empty() { id.to_string() } else { format!("{runner}|{id}") },
        runner: runner.to_string(), group: group.id, group_title: group.title, group_order: group.order,
        headed: group.headed.then_some(true),
        rank: 0,
        key, title, meta, about, body,
        // The key is what the row shows; the id, on the board of `workspace`, is what opens it.
        ticket: ticket.map(str::to_string),
        task: task_id.map(str::to_string),
        ticket_title: (!ticket_title.is_empty()).then(|| ticket_title.to_string()),
        terminal: terminal.map(str::to_string),
        since: item["since"].as_i64().unwrap_or(0),
        // Whose orchestrator thread draws its card. Needs you lists them all.
        workspace: item["workspace_id"].as_str().map(str::to_string),
        text: (if question.is_empty() { kind } else { question }).to_string(),
        who,
        detail: item["detail"].as_str().filter(|d| answerable && !d.is_empty()).map(str::to_string),
        counted,
        glyph: if counted { "ask" } else { "todo" },
        answers,
        reply: task_id.filter(|_| draft.is_none() && matches!(kind, "decision" | "pr_thread")).map(|task| NeedReply { task: task.to_string() }),
        link: link.map(str::to_string),
    };
    let rank = item["rank"].as_u64().unwrap_or(u64::from(u32::MAX));
    Some((group.order, !known(kind), rank, row))
}

/// The Needs you rows, from `{runners: [{id, name, items}]}`: the runner in
/// front has the id "", and those behind it theirs. A bare `needs_you.list`
/// (`{items}`) is the runner in front's alone. Rows are ordered by group, then
/// as the runner ranked them; `rank` is that place.
pub fn needs(request: &Value) -> Value {
    let empty = Vec::new();
    let runners: Vec<(String, String, &Vec<Value>)> = match request["runners"].as_array() {
        Some(runners) => runners.iter().map(|r| (
            r["id"].as_str().unwrap_or_default().to_string(),
            r["name"].as_str().unwrap_or_default().to_string(),
            r["items"].as_array().unwrap_or(&empty),
        )).collect(),
        None => vec![(String::new(), String::new(), request["items"].as_array().unwrap_or(&empty))],
    };
    let mut rows = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for (runner, name, items) in &runners {
        for item in *items {
            let Some(row) = need(runner, name, item) else { continue };
            if seen.insert(row.3.id.clone()) { rows.push(row) }
        }
    }
    rows.sort_by_key(|a| (a.0, a.1, a.2));
    let rows: Vec<Value> = rows.into_iter().enumerate().map(|(place, (_, _, _, row))| entity_of(&Need { rank: place, ..row })).collect();
    json!({ "changes": { "need": { "put": rows } } })
}

/// The same three, as the browser calls them: `request` and the answer as JSON text.
pub fn agents_json(request: &str) -> String {
    serde_json::from_str(request).map(|r| agents(&r)).unwrap_or_else(|_| json!({ "changes": {} })).to_string()
}

pub fn needs_json(list: &str) -> String {
    serde_json::from_str(list).map(|l| needs(&l)).unwrap_or_else(|_| json!({ "changes": {} })).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn terminal(id: &str, title: &str, agent: bool, orchestrator: bool, state: &str) -> Value {
        json!({ "id": id, "title": title, "agent": agent, "orchestrator": orchestrator, "state": state, "workspace": "w" })
    }

    #[test]
    fn orders_orchestrator_agents_then_shells_and_picks_glyphs() {
        let out = agents(&json!({
            "workspace": "w",
            "terminals": [
                terminal("sh", "Shell · main", false, false, "running"),
                terminal("a", "Builder", true, false, "running"),
                terminal("o", "seat", true, true, "running"),
                terminal("x", "Lander", true, false, "error"),
                { "id": "far", "title": "elsewhere", "agent": true, "state": "running", "workspace": "other" },
            ],
            "needs": { "items": [{ "id": "n1", "kind": "ask", "terminal": { "id": "a" }, "task": { "id": "t1", "key": "ov-1" } }] },
        }));
        let mut rows = out["changes"]["agent"]["put"].as_array().unwrap().clone();
        rows.sort_by_key(|r| r["rank"].as_u64().unwrap());
        let ids: Vec<_> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["o", "a", "sh", "x"]);
        assert_eq!(rows[3]["stopped"]["state"], "Failed");
        assert_eq!(rows[0]["label"], "Orchestrator");
        assert_eq!(rows[1]["glyph"], "ask");
        assert_eq!((&rows[1]["ticket"], &rows[1]["detail"]), (&json!("t1"), &json!("ov-1")));
        assert_eq!((&rows[1]["doing"], &rows[1]["calmDoing"]), (&json!("Needs you"), &json!("Building")));
        assert_eq!(rows[2]["shell"], true);
        assert_eq!(rows[1]["line"], "ov-1 asks");
        assert_eq!(rows[1]["calmLine"], "ov-1 is working");
        assert!(rows[0].get("line").is_none() && rows[2].get("line").is_none());
    }

    /// ov-1757: an agent's row opens its ticket by id, whether or not it asks, and says how far it is.
    #[test]
    fn an_agents_row_names_its_ticket_and_its_step() {
        let mut at = terminal("a", "ov-7", true, false, "running");
        at["task"] = json!("t7");
        at["planDone"] = json!(2);
        at["planTotal"] = json!(8);
        at["harness"] = json!("Claude Code");
        let mut seat = terminal("o", "seat", true, true, "running");
        seat["task"] = json!("t7");
        let mut gone = terminal("x", "ov-8", true, false, "error");
        gone["task"] = json!("t8");
        let out = agents(&json!({ "workspace": "w", "terminals": [at, seat, gone] }));
        let row = |id: &str| out["changes"]["agent"]["put"].as_array().unwrap().iter().find(|r| r["id"] == id).unwrap().clone();
        assert_eq!((&row("a")["ticket"], &row("a")["doing"]), (&json!("t7"), &json!("Building · step 3 of 8")));
        assert_eq!((&row("a")["progress"], &row("a")["harness"]), (&json!(0.25), &json!("Claude Code")));
        assert!(row("o").get("ticket").is_none() && row("o").get("doing").is_none());
        assert_eq!((&row("x")["ticket"], &row("x")["doing"]), (&json!("t8"), &json!("Failed")));
    }

    /// ov-2114: a ticket's agents are found by their link to it, whatever workspace each terminal is in, and each is the
    /// very row its own workspace's list has, so the two never disagree.
    #[test]
    fn a_tickets_agents_are_found_in_any_workspace() {
        let at = |id: &str, workspace: &str, task: &str, orchestrator: bool| {
            let mut t = terminal(id, id, true, orchestrator, "running");
            t["workspace"] = json!(workspace);
            t["task"] = json!(task);
            t
        };
        let mut stopped = at("s", "main", "t7", false);
        stopped["state"] = json!("exited");
        let terminals = json!([at("o", "main", "t7", true), at("x", "side", "t8", false), at("a", "main", "t7", false), at("b", "side", "t7", false), stopped]);
        let of = |request: Value| agents(&request)["changes"].clone();
        let found = of(json!({ "ticket": "t7", "terminals": terminals }));
        let rows = found["agent"]["put"].as_array().unwrap();
        assert_eq!(rows.iter().map(|r| r["id"].as_str().unwrap()).collect::<Vec<_>>(), ["a", "b", "s"]);
        assert!(found.get("seat").is_none(), "a ticket has no orchestrator's seat");
        for row in rows {
            let list = of(json!({ "workspace": row["workspace"], "terminals": terminals }));
            assert!(list["agent"]["put"].as_array().unwrap().contains(row), "{row}");
        }
        assert_eq!(of(json!({ "ticket": "t9", "terminals": terminals }))["agent"]["put"], json!([]));
    }

    /// ov-1778: the owner's runner listed ten "Orchestrator" rows and two old
    /// tickets that had failed. One row per live agent, one orchestrator.
    #[test]
    fn lists_live_agents_once_and_one_orchestrator() {
        let mut terminals = vec![terminal("old", "seat", true, true, "lost")];
        terminals.extend((0..10).map(|i| terminal(&format!("o{i}"), "seat", true, true, "running")));
        terminals.extend((0..15).map(|i| terminal(&format!("lost{i}"), "gone", true, false, "lost")));
        terminals.push(terminal("e1", "ov-788", true, false, "error"));
        terminals.push(terminal("e2", "ov-1021", true, false, "exited"));
        terminals.push(terminal("b", "ov-1778", true, false, "running"));
        terminals.push(terminal("s", "Shell · main", false, false, "starting"));
        let out = agents(&json!({ "workspace": "w", "terminals": terminals }));
        let rows = out["changes"]["agent"]["put"].as_array().unwrap();
        let ids: Vec<_> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["o0", "e1", "e2", "b", "s"]);
        assert_eq!(rows.iter().filter(|r| r["orchestrator"] == true).count(), 1);
        assert_eq!(rows[3]["label"], "ov-1778");
        assert!(out["changes"].get("seat").is_none(), "a running orchestrator fills the seat");
    }

    /// ov-2237: the runner's `plan.agents` as it answered on Dec 30, while Home said no agent was at work. Its engine
    /// steps are in no list of terminals. They are then paused and waiting as the runner's `engine_steering` writes
    /// them (its own test holds it to these), with the Needs you item `needs_you/engine.rs` sends: no terminal.
    #[test]
    fn lists_every_engine_step_running_paused_and_waiting() {
        let mut reply: Value = serde_json::from_str(include_str!("fixtures/engine-agents.json")).unwrap();
        let orchestrator = json!({ "id": "01a1c47d-b225-7921-a31b-1a742ba2df8c", "title": "orchestrator", "state": "running",
            "orchestrator": true, "agent": true, "workspace": "w" });
        let of = |engine: &Value, needs: Value| agents(&json!({ "workspace": "w", "terminals": [orchestrator], "needs": needs, "engine": engine }))
            ["changes"]["agent"]["put"].as_array().unwrap().clone();
        let without = of(&Value::Null, Value::Null);
        assert_eq!(without.len(), 1, "the terminals alone have only the orchestrator");
        let step = |rows: &[Value], key: &str| rows.iter().find(|r| r["detail"] == key).cloned().unwrap();

        let rows = of(&reply["agents"], Value::Null);
        let keys: Vec<_> = rows[1..].iter().map(|r| r["detail"].as_str().unwrap()).collect();
        assert_eq!(keys, ["ov-2235", "ov-2143", "ov-2237"], "every step, and no terminal's agent twice");
        let running = step(&rows, "ov-2235");
        assert_eq!((&running["label"], &running["doing"], &running["glyph"]), (&json!("ov-2235"), &json!("Building"), &json!("run")));
        assert_eq!(running["step"], true);
        assert!(rows[0].get("step").is_none());
        assert_eq!((&running["ticket"], &running["workspace"]), (&json!("01a2c677-66a1-7d42-97ad-fa9ca44a5a1b"), &json!("w")));
        assert!(running.get("stopped").is_none() && running.get("shell").is_none());
        assert_eq!(step(&rows, "ov-2143")["doing"], "Reviewing");

        use farcooler_protocol::engine_step;
        let set = |reply: &mut Value, title: &str, working: bool, says: &str| {
            let step = reply["agents"].as_array_mut().unwrap().iter_mut().find(|a| a["title"] == title).unwrap();
            (step["working"], step["doing_now"]) = (json!(working), json!(says));
        };
        // ov-2235 is paused by hand, ov-2237 for a landing check, and ov-2143 asks.
        set(&mut reply, "Engine: ov-2235", false, engine_step::PAUSED);
        set(&mut reply, "Engine: ov-2237", false, engine_step::PAUSED_FOR_LANDING);
        set(&mut reply, "Engine: ov-2143", true, engine_step::NEEDS_YOU);
        let item = json!({ "items": [{ "id": "engine-stuck-w-ov-2143", "kind": "blocked", "terminal": null,
            "task": { "id": "01a2a87e-4586-7a73-8029-9e4eb5d44e1f", "key": "ov-2143" } }] });
        let rows = of(&reply["agents"], item);
        assert_eq!(rows.len(), 4);
        for key in ["ov-2235", "ov-2237"] {
            let paused = step(&rows, key);
            assert_eq!((&paused["doing"], &paused["glyph"]), (&json!("Builder paused"), &json!("todo")));
            assert!(paused.get("stopped").is_none(), "a paused step is still at work");
        }
        let waiting = step(&rows, "ov-2143");
        assert_eq!((&waiting["doing"], &waiting["glyph"]), (&json!("Reviewer needs you"), &json!("ask")));
        // With no `calm`, the row keeps its glyph: the item names no terminal for it to be asked by.
        assert!(waiting.get("calm").is_none() && waiting.get("calmDoing").is_none());

        // A step on a group names the first ticket and counts the rest.
        let mut group = reply["agents"].clone();
        let step_of = group.as_array_mut().unwrap().iter_mut().find(|a| a["title"] == "Engine: ov-2235").unwrap();
        let one = step_of["tickets"][0].clone();
        step_of["tickets"] = Value::Array(std::iter::repeat_n(one, 32).collect());
        assert_eq!(step(&of(&group, Value::Null), "ov-2235 and 31 more")["label"], "ov-2235 and 31 more");

        // A ticket's own page reads terminals, and takes no step: it has none to open.
        let ticket = agents(&json!({ "ticket": "01a2c677-66a1-7d42-97ad-fa9ca44a5a1b", "terminals": [], "engine": reply["agents"] }));
        assert_eq!(ticket["changes"]["agent"]["put"], json!([]));
    }

    /// ov-1896: agents that failed or exited are listed last, with their state and a Restart, and the seat says
    /// why nothing runs in it.
    #[test]
    fn lists_stopped_agents_and_an_empty_seat() {
        let terminals = vec![
            terminal("old", "seat", true, true, "exited"),
            terminal("gone", "seat", true, true, "exited"),
            terminal("f", "stu-9 builder", true, false, "error"),
            terminal("x", "stu-7 builder", true, false, "exited"),
            terminal("a", "stu-12 builder", true, false, "running"),
            terminal("sh", "Shell · done", false, false, "exited"),
            terminal("l", "lost builder", true, false, "lost"),
        ];
        let out = agents(&json!({ "workspace": "w", "terminals": terminals }));
        let mut rows = out["changes"]["agent"]["put"].as_array().unwrap().clone();
        rows.sort_by_key(|r| r["rank"].as_u64().unwrap());
        let ids: Vec<_> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["gone", "a", "f", "x"]);
        assert_eq!((&rows[2]["stopped"]["state"], &rows[2]["glyph"]), (&json!("Failed"), &json!("fail")));
        assert_eq!((&rows[3]["stopped"]["state"], &rows[3]["glyph"]), (&json!("Exited"), &json!("todo")));
        assert_eq!(rows[2]["stopped"]["restart"]["name"], "Restart stu-9 builder");
        assert!(rows[2].get("line").is_none(), "a stopped agent has no live line");
        let seat = &out["changes"]["seat"]["put"][0];
        assert_eq!((&seat["id"], &seat["state"], &seat["line"]), (&json!("w"), &json!("ended"), &json!("The orchestrator has ended.")));
        assert_eq!(seat["restart"]["terminal"], "gone");
        assert_eq!(seat["start"]["label"], "Start New");
        assert_eq!(seat["start"]["agents"].as_array().unwrap().len(), 3);
    }

    /// A workspace with no orchestrator is offered Start; one the runner can't vouch for is offered nothing.
    #[test]
    fn an_empty_or_unknown_seat() {
        let out = agents(&json!({ "workspace": "w", "terminals": [] }));
        let seat = &out["changes"]["seat"]["put"][0];
        assert_eq!((&seat["state"], &seat["start"]["label"]), (&json!("none"), &json!("Start Orchestrator")));
        assert!(seat.get("restart").is_none());
        let out = agents(&json!({ "workspace": "w", "terminals": [terminal("o", "seat", true, true, "unknown")] }));
        let seat = &out["changes"]["seat"]["put"][0];
        assert_eq!(seat["state"], "unknown");
        assert!(seat.get("start").is_none() && seat.get("restart").is_none());
    }

    /// Below Control, or where the runner refuses this caller, the buttons are off and say why.
    #[test]
    fn a_restart_says_why_it_is_off() {
        let mut theirs = terminal("x", "stu-7 builder", true, false, "exited");
        theirs["restartRefusal"] = json!("not_lead");
        let rows = |control: bool| agents(&json!({ "workspace": "w", "control": control, "terminals": [theirs.clone()] }));
        let why = |out: &Value| out["changes"]["agent"]["put"][0]["stopped"]["restart"]["refused"].clone();
        assert_eq!(why(&rows(true)), work_view::failure("", "not-yours", "not_lead"));
        assert_eq!(why(&rows(false)), work_view::READ_ONLY);
        assert_eq!(rows(false)["changes"]["seat"]["put"][0]["start"]["refused"], work_view::READ_ONLY);
    }

    /// Each row names the workspace whose list it is in (ov-1778), so the
    /// sidebar can leave out rows a workspace left a moment ago still holds;
    /// a shell of no workspace names none.
    #[test]
    fn a_row_names_its_workspace() {
        let rows = agents(&json!({ "workspace": "billing", "terminals": [
            { "id": "b", "title": "billing shell", "agent": false, "state": "running", "workspace": "billing" },
            { "id": "loose", "title": "loose", "agent": false, "state": "running" },
        ] }))["changes"]["agent"]["put"].clone();
        assert_eq!(rows[0]["workspace"], "billing");
        assert!(rows[1].get("workspace").is_none(), "a shell of no workspace is every workspace's");
    }

    #[test]
    fn an_answerable_ask_carries_who_and_its_buttons() {
        let out = needs(&json!({ "items": [
            { "id": "n", "kind": "ask", "question": "Run it 50 times?", "ask_id": "hook-1", "terminal": { "id": "t", "label": "claude" },
              "task": { "id": "u", "key": "ov-1747" }, "detail": "about 40 s", "workspace_id": "w",
              "actions": [{ "id": "a", "title": "Run 50 times", "primary": true }, { "id": "b", "title": "Skip" }, { "id": "open", "title": "Open" }] },
            { "id": "m", "kind": "ask", "question": "Read only", "ask_id": null, "terminal": { "id": "t" }, "actions": [{ "id": "a", "title": "Yes" }] },
            { "id": "o", "kind": "decision", "task": { "id": "u" }, "question": "Which?", "actions": [{ "id": "A", "title": "A" }] },
        ] }));
        let rows = out["changes"]["need"]["put"].as_array().unwrap();
        let row = |id: &str| rows.iter().find(|r| r["id"] == id).unwrap();
        let n = row("n");
        assert_eq!((n["who"].as_str(), n["text"].as_str(), n["detail"].as_str(), n["workspace"].as_str()),
            (Some("ov-1747's agent asks"), Some("Run it 50 times?"), Some("about 40 s"), Some("w")));
        assert_eq!((n["answers"][0]["marked"].as_bool(), n["answers"][1].get("marked")), (Some(true), None));
        assert!(row("m").get("who").is_none(), "one this browser can't press is no card");
        assert!(row("m").get("workspace").is_none(), "one placed in no workspace names none");
        // The screen recommends one answer where the runner names none; the pane's card fills only the runner's.
        assert_eq!((row("o")["answers"][0]["primary"].as_bool(), row("o")["answers"][0].get("marked")), (Some(true), None));
    }

    #[test]
    fn a_row_changes_its_version_only_when_it_changes() {
        let one = |state: &str| agents(&json!({ "workspace": "w", "terminals": [terminal("a", "A", true, false, state)] }))["changes"]["agent"]["put"][0]["v"].clone();
        assert_eq!(one("running"), one("running"));
        let asked = agents(&json!({ "workspace": "w", "terminals": [terminal("a", "A", true, false, "running")],
            "needs": { "items": [{ "id": "n", "terminal": { "id": "a" } }] } }))["changes"]["agent"]["put"][0]["v"].clone();
        assert_ne!(one("running"), asked);
    }

    fn rows(out: &Value) -> Vec<Value> { out["changes"]["need"]["put"].as_array().unwrap().clone() }

    #[test]
    fn needs_rows_carry_the_question_and_the_presses() {
        let out = needs(&json!({ "items": [{
            "id": "ask:1", "kind": "ask", "question": "Run it?", "since": 5, "rank": 3, "ask_id": "a1",
            "task": { "id": "t", "key": "ov-2", "title": "Fix it" }, "terminal": { "id": "term", "label": "claude" },
            "actions": [{ "id": "yes", "title": "Yes" }, { "id": "no", "title": "No", "destructive": true }, { "id": "open", "title": "Open" }],
        }] }));
        let row = &rows(&out)[0];
        assert_eq!((row["title"].as_str(), row["ticket"].as_str(), row["since"].as_i64()), (Some("Run it?"), Some("ov-2"), Some(5)));
        assert_eq!(row["task"], "t", "a ticket opens by its id, not its key");
        assert_eq!(row["group"], "yours");
        assert_eq!(row["about"], "Asks to run on");
        assert_eq!(row["answers"][0]["press"], json!({ "how": "ask", "terminal": "term", "ask": "a1", "option": "yes" }));
        assert_eq!(row["answers"][0]["primary"], true, "the first safe answer is the recommended one");
        assert_eq!(row["answers"][1]["destructive"], true);
        assert_eq!(row["answers"][2]["press"], json!({ "how": "open", "terminal": "term" }));
        assert!(row.get("reply").is_none(), "an ask has no free reply");
    }

    #[test]
    fn a_workflow_draft_is_approved_or_declined() {
        let out = needs(&json!({ "items": [{
            "id": "decision:t", "kind": "decision", "rank": 1, "task": { "id": "t", "key": "ov-9", "title": "Workflow draft" },
            "question": "Coding workflow: add a lint stage\n\nAnswer `approve ab12cd` to publish it.",
            "actions": [{ "id": "approve ab12cd", "title": "approve ab12cd" }, { "id": "decline", "title": "decline" }],
        }] }));
        let row = &rows(&out)[0];
        assert_eq!(row["title"], "Approve a workflow change: Coding workflow: add a lint stage");
        assert_eq!((row["answers"][0]["title"].as_str(), row["answers"][0]["primary"].as_bool()), (Some("Approve"), Some(true)));
        assert_eq!(row["answers"][0]["press"], json!({ "how": "decide", "task": "t", "body": "approve ab12cd" }));
        assert_eq!((row["answers"][1]["title"].as_str(), row["answers"][1]["destructive"].as_bool()), (Some("Decline"), Some(true)));
        assert!(row.get("reply").is_none(), "a draft takes only its two answers");
        let plain = needs(&json!({ "items": [{ "id": "d", "kind": "decision", "rank": 1, "task": { "id": "t" }, "question": "Which?",
            "actions": [{ "id": "A", "title": "A" }] }] }));
        assert_eq!(rows(&plain)[0]["reply"], json!({ "task": "t" }));
    }

    #[test]
    fn groups_order_the_list_and_ids_stay_apart_across_runners() {
        let item = |id: &str, rank: u64, yours: bool| json!({ "id": id, "kind": "ask", "question": id, "rank": rank,
            "task": { "id": "t", "key": "k" }, "concern": { "yours": yours } });
        let login = json!({ "id": "login", "kind": "claude_login", "question": "Sign in again", "rank": 0 });
        let out = needs(&json!({ "runners": [
            { "id": "", "name": "carson", "items": [item("b", 2, true), item("o", 1, false), login, item("a", 1, true)] },
            { "id": "studio", "name": "studio", "items": [item("a", 0, true)] },
        ] }));
        let list = rows(&out);
        let mut ordered = list.clone();
        ordered.sort_by_key(|r| r["rank"].as_u64().unwrap());
        let ids: Vec<_> = ordered.iter().map(|r| r["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["a", "b", "o", "studio|a", "login"]);
        assert_eq!(ordered[4]["group"], "runner");
        assert_eq!(ordered[4]["headed"], true);
        assert_eq!(ordered[4]["key"], "carson");
        assert_eq!(ordered[3]["runner"], "studio");
    }

    /// A pull request to review is the owner's, not the runner's: Yours (or On
    /// other runners), its number in the id column, and its one way forward,
    /// the link. A thread keeps its answers and its link too. A link that isn't
    /// github.com's is never carried.
    #[test]
    fn a_pull_request_and_a_thread_carry_their_github_link() {
        let review = |id: &str, link: &str| json!({ "id": id, "kind": "pr_review", "rank": 1, "question": "Add retries",
            "detail": "acme/billing #213 \u{b7} bob", "actions": [], "link": link });
        let thread = json!({ "id": "pr-thread:t", "kind": "pr_thread", "rank": 2, "question": "bob asked, says the agent: \u{201c}Why?\u{201d}",
            "task": { "id": "t", "key": "ov-5" }, "actions": [{ "id": "Retry", "title": "Retry" }],
            "link": "https://github.com/acme/billing/pull/213#discussion_r1" });
        let out = needs(&json!({ "runners": [
            { "id": "", "name": "carson", "items": [review("pr-review:a", "https://github.com/acme/billing/pull/213"), thread,
                review("pr-review:b", "https://github.com.evil.example/acme/billing/pull/1"),
                review("pr-review:c", "javascript:alert(1)"), review("pr-review:d", "https://github.com@evil.example/x"),
                review("pr-review:e", "https://github.com:8443/acme/billing/pull/2"), review("pr-review:f", "https://github.com/a b")] },
            { "id": "studio", "name": "studio", "items": [review("pr-review:g", "https://github.com/acme/web/pull/7")] },
        ] }));
        let list = rows(&out);
        let row = |id: &str| list.iter().find(|r| r["id"] == id).unwrap().clone();
        let a = row("pr-review:a");
        assert_eq!((a["group"].as_str(), a["key"].as_str(), a["link"].as_str()),
            (Some("yours"), Some("#213"), Some("https://github.com/acme/billing/pull/213")));
        assert!(a.get("headed").is_none() && a["answers"] == json!([]) && a["counted"] == true);
        assert_eq!(a["body"], "acme/billing #213 \u{b7} bob", "the detail says where it is, and the question is the title's alone");
        let g = row("studio|pr-review:g");
        assert_eq!((g["group"].as_str(), g["key"].as_str(), g["link"].as_str()),
            (Some("elsewhere"), Some("#7"), Some("https://github.com/acme/web/pull/7")));
        let t = row("pr-thread:t");
        assert_eq!((t["group"].as_str(), t["key"].as_str(), t["link"].as_str()),
            (Some("yours"), Some("ov-5"), Some("https://github.com/acme/billing/pull/213#discussion_r1")));
        assert_eq!(t["answers"][0]["press"], json!({ "how": "decide", "task": "t", "body": "Retry" }));
        for unsafe_one in ["pr-review:b", "pr-review:c", "pr-review:d", "pr-review:e", "pr-review:f"] {
            let r = row(unsafe_one);
            assert!(r.get("link").is_none(), "{unsafe_one} carries no link");
            assert_eq!((r["group"].as_str(), r["key"].as_str()), (Some("yours"), Some("")), "{unsafe_one} is still the owner's, not the runner's");
        }
        // Only a pull request's or a thread's link is carried.
        let other = needs(&json!({ "items": [{ "id": "d", "kind": "decision", "task": { "id": "t" }, "question": "?", "link": "https://github.com/x" }] }));
        assert!(rows(&other)[0].get("link").is_none());
    }

    /// ov-1933: the open item says its question once, and only a terminal makes the asker an agent.
    #[test]
    fn a_question_is_said_once_and_its_asker_is_named_rightly() {
        let ask = |terminal: Option<Value>, task: Option<Value>| {
            let mut item = json!({ "id": "q", "kind": "decision", "rank": 1, "question": "Run the deployment checks?\nThey take 4 minutes.",
                "actions": [{ "id": "yes", "title": "Yes" }] });
            if let Some(t) = terminal { item["terminal"] = t }
            if let Some(t) = task { item["task"] = t }
            rows(&needs(&json!({ "items": [item] })))[0].clone()
        };
        let task = || Some(json!({ "id": "t1", "key": "wo-1", "title": "Deploy" }));
        let cli = ask(None, task());
        assert_eq!((cli["title"].as_str(), cli["body"].as_str()), (Some("Run the deployment checks?"), Some("They take 4 minutes.")));
        assert_eq!(cli["who"], "wo-1 asks");
        assert_eq!(ask(Some(json!({ "id": "tm" })), task())["who"], "wo-1's agent asks");
    }

    /// ov-1933: the page's test (glacier-needs.test.ts) reads this core output, not a copy of its own: a runner with a
    /// ticket ready for review, a review item, and a question from the CLI. `UPDATE_FIXTURES=1` rewrites it.
    #[test]
    fn the_page_tests_read_what_the_core_says() {
        let row = |id: &str, status: &str| json!({ "id": id, "key": id, "title": format!("Ticket {id}"), "status": status, "since": 5, "rank": 1, "agent": "" });
        let board = crate::glacier_board::tickets(&json!({ "today": 0, "workspace": "w", "summaries": [
            row("wo-1", "needs_decision"), row("wo-4", "in_review"), row("wo-5", "in_progress") ] }));
        // The same ticket once the runner says its question is answered (ov-2039).
        let mut answered = row("wo-1", "needs_decision");
        answered["answered"] = json!(true);
        let answered = crate::glacier_board::tickets(&json!({ "today": 0, "workspace": "w", "summaries": [answered] }));
        let items = needs(&json!({ "items": [
            { "id": "decision:wo-1", "kind": "decision", "rank": 1, "task": { "id": "wo-1", "key": "wo-1", "title": "Deploy" },
              "question": "Run the deployment checks?\nThey take 4 minutes.", "actions": [{ "id": "yes", "title": "Yes" }] },
            { "id": "review:wo-4", "kind": "review", "rank": 2, "task": { "id": "wo-4", "key": "wo-4", "title": "Ticket wo-4" }, "question": "Ready for review" },
        ] }));
        let made = serde_json::to_string_pretty(&json!({ "board": board["changes"], "answered": { "ticket": answered["changes"]["ticket"] }, "needs": items["changes"] })).unwrap() + "\n";
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../services/web/test/fixtures/core-needs.json");
        if std::env::var("UPDATE_FIXTURES").is_ok() { std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(&path, &made).unwrap() }
        assert_eq!(std::fs::read_to_string(&path).unwrap_or_default(), made, "run with UPDATE_FIXTURES=1 to rewrite {}", path.display());
    }

    #[test]
    fn a_review_says_its_size() {
        let out = needs(&json!({ "items": [{ "id": "r", "kind": "review", "rank": 1, "question": "Ready for review",
            "task": { "id": "t", "key": "ov-1741", "title": "Glacier tokens" }, "worktree": { "insertions": 1140, "deletions": 612 } }] }));
        let row = &rows(&out)[0];
        assert_eq!((row["title"].as_str(), row["meta"].as_str()), (Some("Ready for review: Glacier tokens"), Some("+1,140 −612")));
    }

    #[test]
    fn an_asking_agent_says_its_glyph_without_the_ask() {
        let out = agents(&json!({
            "workspace": "w",
            "terminals": [terminal("a", "Builder", true, false, "running"), terminal("o", "seat", true, true, "running")],
            "needs": { "items": [{ "id": "n", "terminal": { "id": "a" } }, { "id": "m", "terminal": { "id": "o" } }] },
        }));
        let rows = out["changes"]["agent"]["put"].as_array().unwrap();
        let a = rows.iter().find(|r| r["id"] == "a").unwrap();
        assert_eq!((a["glyph"].as_str(), a["calm"].as_str()), (Some("ask"), Some("run")));
        let o = rows.iter().find(|r| r["id"] == "o").unwrap();
        assert_eq!((o["urgent"].as_bool(), o["calm"].as_str()), (Some(true), Some("run")));
    }

    #[test]
    fn bad_input_is_nothing() {
        assert_eq!(agents_json("nope"), r#"{"changes":{}}"#);
    }

    #[test]
    fn a_review_offers_its_changes_only_where_this_page_can_draw_them() {
        let review = json!({ "id": "review:t", "kind": "review", "workspace_id": "w", "task": { "id": "t", "key": "ov-1" },
            "worktree": { "id": "tree" }, "actions": [{ "id": "open", "title": "Open" }] });
        let row = |runner: &str, item: &Value| {
            let out = needs(&json!({ "runners": [{ "id": runner, "name": "studio", "items": [item] }] }));
            out["changes"]["need"]["put"][0].clone()
        };
        let here = row("", &review);
        assert_eq!(here["answers"], json!([{ "id": "changes", "title": "Review Changes", "primary": true,
            "press": { "how": "changes", "task": "t" } }]));
        // Nothing is sent, so the orchestrator pane draws no card for it.
        assert!(here.get("who").is_none());
        // A runner behind the one in front, no worktree, and below Control (which gets no actions).
        assert_eq!(row("r2", &review)["answers"], json!([]));
        for missing in ["worktree", "actions"] {
            let mut item = review.clone();
            item.as_object_mut().unwrap().remove(missing);
            assert_eq!(row("", &item)["answers"], json!([]), "without {missing}");
        }
    }
}
