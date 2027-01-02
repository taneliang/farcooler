//! Glacier's Board (ov-1756, ov-1751 §3): which group a ticket is drawn
//! under, what each group and tab is called, the glyph a row shows and the
//! Board's own words, from the core (R-112), so the web client compares no
//! status word of its own.
//!
//! Four groups in the order you act on them, on the first tab: Needs you,
//! In progress, Up next, Landed today. Backlog and Done (with Canceled) are
//! tabs of their own, read a page at a time when they open.
//!
//! The rows come from `task.list`'s summary form (ov-1763), which
//! `Session::web_board_summary` reads; `tickets` answers in the browser's
//! `Changes` shape, each entity with a `v` that is a hash of what it says,
//! so the push transport sends the store only the rows that changed.

use serde::Serialize;
use serde_json::{Value, json};
use typeshare::typeshare;

/// A ticket as a row on the Board, Needs you and Plan: the summary, never
/// the whole record (intent, acceptance and notes are the brief's read).
#[typeshare]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ticket {
    pub id: String,
    pub key: String,
    pub title: String,
    /// The `group` it is drawn under on the Board.
    pub group: &'static str,
    /// Milliseconds since the epoch, for its age.
    #[typeshare(serialized_as = "I54")]
    pub since: i64,
    /// Its place within its group, lowest first, as the core orders it.
    #[typeshare(serialized_as = "I54")]
    pub rank: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// The workspace whose Board it is on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    /// The row's status glyph and the tooltip that names its state (and its
    /// agent), as the core chose them (ov-1756). The client never maps a
    /// status word to either.
    #[typeshare(typescript(type = "'todo' | 'run' | 'ask' | 'done' | 'fail'"))]
    pub glyph: &'static str,
    pub detail: String,
    /// Set once the runner says its question is answered: where it is drawn
    /// unless Needs you still lists something about it (its agent's prompt).
    /// An answer is a note, and the ticket's status waits for whoever asked to
    /// move it. A ticket Needs you merely doesn't list has none: a run stopped
    /// at a provider's limit is still the person's (ov-2039).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calm: Option<TicketCalm>,
}

/// A ticket's group, glyph and tooltip while Needs you asks nothing about it.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct TicketCalm {
    pub group: &'static str,
    #[typeshare(typescript(type = "'todo' | 'run' | 'ask' | 'done' | 'fail'"))]
    pub glyph: &'static str,
    pub detail: String,
}

/// One of the Board's groups (ov-1751: Needs you, In progress, Up next,
/// Landed today; Backlog and Done as tabs), as the core names and orders
/// them.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: &'static str,
    pub title: &'static str,
    /// The tab it is on, and that tab's name.
    pub tab: &'static str,
    pub tab_title: &'static str,
    /// Its place among all groups: tabs in the order of their first group.
    #[typeshare(serialized_as = "I54")]
    pub order: usize,
}

/// The groups, in order: id, title, tab, tab's title.
const GROUPS: [(&str, &str, &str, &str); 7] = [
    ("needs", "Needs you", "active", "Active"),
    ("progress", "In progress", "active", "Active"),
    ("next", "Up next", "active", "Active"),
    ("landed", "Landed today", "active", "Active"),
    ("backlog", "Backlog", "backlog", "Backlog"),
    ("done", "Done", "done", "Done"),
    ("cancelled", "Canceled", "done", "Done"),
];

/// A finished ticket's rank, so the newest sorts first. Above any `since` in
/// milliseconds for the next few centuries, and exact in a JS number.
const NEWEST_FIRST: i64 = 9_999_999_999_999;

/// The Board's words, besides the groups' and tabs' own.
pub fn words() -> Value {
    json!({
        "label": "Tickets",
        "columns": { "key": "Ticket", "title": "Title", "now": "Now", "agent": "Agent", "since": "Since" },
        "tabs": "Show",
        "loading": "Loading tickets",
        "emptyTitle": { "active": "No tickets in play", "backlog": "No backlog", "done": "Nothing done yet" },
        "empty": { "active": "Nothing is waiting, running or queued.", "backlog": "The backlog is empty.", "done": "Nothing has landed yet." },
        "more": "Loading more",
        "search": "Search tickets",
        "noMatchTitle": "No matches",
        "noMatch": "No ticket has that key or those words.",
    })
}

/// What the Board reads, by tab: the first tab's reads together (a paged one
/// for its first page alone, which holds today's landings), and each other
/// tab's in turn, a page at a time as the list nears its end. Each read is
/// `Session::web_board_summary`'s `BoardRead`.
pub fn reads() -> Value {
    json!({
        "first": [
            { "status": "needs_decision" }, { "status": "in_progress" }, { "status": "in_review" }, { "status": "todo" },
            { "status": "done", "pageSize": 50 },
        ],
        "tabs": {
            "backlog": [{ "status": "backlog", "pageSize": 100 }],
            "done": [{ "status": "done", "pageSize": 100 }, { "status": "cancelled", "pageSize": 100 }],
        },
    })
}

/// The group entities.
pub fn groups() -> Vec<Value> {
    GROUPS.iter().enumerate().map(|(order, &(id, title, tab, tab_title))| {
        crate::glacier_shell::entity_of(&Group { id, title, tab, tab_title, order })
    }).collect()
}

/// The group a summary row is drawn under. `today` is the start of the
/// viewer's day, in Unix milliseconds: a ticket done since then has landed
/// today. None for a status the Board doesn't show.
fn group_of(status: &str, since: i64, today: i64) -> Option<&'static str> {
    Some(match status {
        // A ticket ready for review waits on the owner, so it is one of Needs you's count (ov-1933). One that Needs
        // you doesn't list is the engine's own review or landing, and `calm` draws it in progress (ov-2204).
        "needs_decision" | "in_review" => "needs",
        "in_progress" => "progress",
        "todo" => "next",
        "backlog" => "backlog",
        "done" if since >= today => "landed",
        "done" => "done",
        "cancelled" => "cancelled",
        _ => return None,
    })
}

/// The glyph, and the word its tooltip starts with.
fn glyph_of(status: &str) -> (&'static str, &'static str) {
    match status {
        "needs_decision" => ("ask", "Needs you"),
        "in_progress" => ("run", "In progress"),
        "in_review" => ("ask", "Ready for review"),
        "done" => ("done", "Landed"),
        "cancelled" => ("fail", "Canceled"),
        "backlog" => ("todo", "Backlog"),
        _ => ("todo", "Up next"),
    }
}

/// The agent's name as a person reads it, for the tooltip.
fn agent_name(agent: &str) -> Option<&'static str> {
    match agent {
        "claude" => Some("Claude"),
        "codex" => Some("Codex"),
        "cursor" => Some("Cursor"),
        _ => None,
    }
}

/// One ticket entity from one summary row (`Session::web_board_summary`'s
/// shape: id, key, title, status, since, rank, agent, answered). It names the
/// `workspace` it was read for, so the Board can leave out another's still
/// held; that is part of `v`, so a ticket moved between boards draws again.
pub fn ticket(row: &Value, today: i64, workspace: Option<&str>) -> Option<Value> {
    let id = row["id"].as_str().filter(|id| !id.is_empty())?;
    let status = row["status"].as_str().unwrap_or("unknown");
    let since = row["since"].as_i64().unwrap_or(0);
    let group = group_of(status, since, today)?;
    let rank = if matches!(status, "done" | "cancelled") { NEWEST_FIRST - since } else { row["rank"].as_i64().unwrap_or(0) };
    let agent = row["agent"].as_str().and_then(agent_name);
    let drawn = |status: &str| {
        let (glyph, state) = glyph_of(status);
        (glyph, agent.map_or_else(|| state.to_string(), |agent| format!("{state} · {agent}")))
    };
    let (glyph, detail) = drawn(status);
    // How it is drawn when Needs you lists nothing about it. An answered question is back with whoever asked. A
    // ticket in review that isn't listed has a run: its agents are reviewing or landing it (ov-2204).
    let calm = match status {
        "needs_decision" if row["answered"] == true => Some(drawn("in_progress")),
        "in_review" => Some(("run", agent.map_or_else(|| "In review".to_string(), |agent| format!("In review · {agent}")))),
        _ => None,
    }
    .map(|(glyph, detail)| TicketCalm { group: "progress", glyph, detail });
    Some(crate::glacier_shell::entity_of(&Ticket {
        id: id.to_string(),
        key: row["key"].as_str().unwrap_or_default().to_string(),
        title: row["title"].as_str().unwrap_or_default().to_string(),
        group,
        since,
        rank,
        agent: row["agent"].as_str().filter(|a| !a.is_empty()).map(str::to_string),
        workspace: workspace.map(str::to_string),
        glyph,
        detail,
        calm,
    }))
}

/// `request`: `{today, workspace, summaries: [row], drop?: [id]}`. The groups, every row
/// the Board shows as a ticket, and `drop`'s ids (and rows it no longer
/// shows) as removals.
pub fn tickets(request: &Value) -> Value {
    let today = request["today"].as_i64().unwrap_or(0);
    let workspace = request["workspace"].as_str();
    let empty = Vec::new();
    let mut put = Vec::new();
    let mut drop: Vec<Value> = request["drop"].as_array().unwrap_or(&empty).clone();
    for row in request["summaries"].as_array().unwrap_or(&empty) {
        match ticket(row, today, workspace) {
            Some(entity) => put.push(entity),
            None => if let Some(id) = row["id"].as_str() { drop.push(json!(id)) },
        }
    }
    let mut ticket = json!({ "put": put });
    if !drop.is_empty() { ticket["drop"] = json!(drop) }
    json!({ "changes": { "group": { "put": groups() }, "ticket": ticket } })
}

/// How old something is, as a row's age column says it: "now", "6m", "4h",
/// "3d", "5w", then "2y".
pub fn age(at: i64, now: i64) -> String {
    let minutes = (now - at).max(0) / 60_000;
    match minutes {
        0 => "now".into(),
        1..60 => format!("{minutes}m"),
        60..1440 => format!("{}h", minutes / 60),
        1440..20160 => format!("{}d", minutes / 1440),
        20160..525_600 => format!("{}w", minutes / 10_080),
        _ => format!("{}y", minutes / 525_600),
    }
}

/// `tickets`, as the browser calls it: JSON text in and out.
pub fn tickets_json(request: &str) -> String {
    serde_json::from_str(request).map(|r| tickets(&r)).unwrap_or_else(|_| json!({ "changes": {} })).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, status: &str, since: i64) -> Value {
        json!({ "id": id, "key": format!("ov-{id}"), "title": "T", "status": status, "since": since, "rank": 7, "agent": "" })
    }

    #[test]
    fn statuses_land_in_the_four_groups_and_the_tabs() {
        let today = 1_000;
        let out = tickets(&json!({ "today": today, "summaries": [
            row("a", "needs_decision", 5), row("b", "in_review", 5), row("c", "todo", 5),
            row("d", "done", 1_500), row("e", "done", 500), row("f", "cancelled", 900), row("g", "backlog", 5),
            row("h", "unknown", 5),
        ]}));
        let put = out["changes"]["ticket"]["put"].as_array().unwrap();
        let group = |id: &str| put.iter().find(|t| t["id"] == id).map(|t| t["group"].as_str().unwrap().to_string());
        assert_eq!(group("a").as_deref(), Some("needs"));
        assert_eq!(group("b").as_deref(), Some("needs"));
        assert_eq!(group("c").as_deref(), Some("next"));
        assert_eq!(group("d").as_deref(), Some("landed"));
        assert_eq!(group("e").as_deref(), Some("done"));
        assert_eq!(group("f").as_deref(), Some("cancelled"));
        assert_eq!(group("g").as_deref(), Some("backlog"));
        assert_eq!(group("h"), None);
        assert_eq!(out["changes"]["ticket"]["drop"], json!(["h"]));
        assert_eq!(out["changes"]["group"]["put"].as_array().unwrap().len(), 7);
    }

    #[test]
    fn finished_tickets_sort_newest_first_and_open_ones_keep_the_board_order() {
        let t = |status: &str, since: i64| ticket(&row("x", status, since), 0, None).unwrap()["rank"].as_i64().unwrap();
        assert!(t("done", 2_000) < t("done", 1_000));
        assert_eq!(t("todo", 2_000), 7);
    }

    #[test]
    fn the_agent_goes_in_the_tooltip_and_the_version_moves_only_with_the_row() {
        let mut r = row("a", "in_progress", 5);
        r["agent"] = json!("claude");
        let one = ticket(&r, 0, None).unwrap();
        assert_eq!(one["detail"], "In progress · Claude");
        assert_eq!(one["glyph"], "run");
        assert_eq!(one["v"], ticket(&r, 0, None).unwrap()["v"]);
        r["title"] = json!("U");
        assert_ne!(one["v"], ticket(&r, 0, None).unwrap()["v"]);
    }

    #[test]
    fn a_ticket_in_review_says_how_it_is_drawn_when_needs_you_does_not_list_it() {
        let mut reviewed = row("a", "in_review", 5);
        reviewed["agent"] = json!("claude");
        let mine = ticket(&reviewed, 0, None).unwrap();
        assert_eq!((&mine["group"], &mine["glyph"]), (&json!("needs"), &json!("ask")));
        assert_eq!(mine["calm"], json!({ "group": "progress", "glyph": "run", "detail": "In review · Claude" }));
    }

    #[test]
    fn a_question_answered_leaves_needs_you_for_in_progress() {
        let mut asked = row("a", "needs_decision", 5);
        asked["agent"] = json!("claude");
        asked["answered"] = json!(false);
        // Not answered, whatever Needs you lists: a run at its provider's limit has no item of its own.
        assert!(ticket(&asked, 0, None).unwrap().get("calm").is_none());
        asked["answered"] = json!(true);
        let asked = ticket(&asked, 0, None).unwrap();
        assert_eq!((asked["group"].as_str(), asked["detail"].as_str()), (Some("needs"), Some("Needs you · Claude")));
        assert_eq!(asked["calm"], json!({ "group": "progress", "glyph": "run", "detail": "In progress · Claude" }));
        for status in ["in_progress", "todo", "done"] {
            assert!(ticket(&row("a", status, 5), 0, None).unwrap().get("calm").is_none(), "{status}");
        }
    }

    #[test]
    fn a_ticket_names_the_workspace_it_was_read_for() {
        let out = tickets(&json!({ "today": 0, "workspace": "w", "summaries": [row("a", "todo", 5)] }));
        assert_eq!(out["changes"]["ticket"]["put"][0]["workspace"], "w");
        let one = ticket(&row("a", "todo", 5), 0, Some("w")).unwrap();
        assert_ne!(one["v"], ticket(&row("a", "todo", 5), 0, Some("x")).unwrap()["v"]);
    }

    #[test]
    fn ages_are_short() {
        let m = 60_000;
        assert_eq!(age(0, 30_000), "now");
        assert_eq!(age(0, 6 * m), "6m");
        assert_eq!(age(0, 4 * 60 * m), "4h");
        assert_eq!(age(0, 3 * 1440 * m), "3d");
        assert_eq!(age(0, 15 * 1440 * m), "2w");
        assert_eq!(age(0, 800 * 1440 * m), "2y");
    }

    #[test]
    fn every_group_is_read_by_its_tab() {
        let reads = reads();
        let tabs = reads["tabs"].as_object().unwrap();
        for group in groups() {
            let tab = group["tab"].as_str().unwrap();
            assert!(tab == "active" || tabs.contains_key(tab), "{tab}");
        }
        let statuses: Vec<_> = reads["first"].as_array().unwrap().iter().map(|r| r["status"].as_str().unwrap()).collect();
        assert!(statuses.iter().all(|s| matches!(group_of(s, 1, 0), Some("needs" | "progress" | "next" | "landed"))));
    }

    #[test]
    fn bad_input_is_nothing() {
        assert_eq!(tickets_json("nope"), r#"{"changes":{}}"#);
    }
}
