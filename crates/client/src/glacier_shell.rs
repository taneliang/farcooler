//! What Glacier's frame (ov-1742) shows and says, from the core.
//!
//! Three pure functions, one JSON in and one out, shared by every client
//! (R-112), so the web frame holds no word and compares no status of its own:
//!
//! - `words`: every label, tooltip heading and palette group the frame draws.
//! - `agents`: the sidebar's Agents list, from `terminal.list` and Needs You:
//!   the orchestrator first, then agents, then plain shells, each with the
//!   glyph the core chose.
//! - `needs`: the Needs you count's rows, from `needs_you.list`.
//!
//! `agents` and `needs` answer in the browser's `Changes` shape: `{kind:
//! {put: [entity]}}`. An entity's `v` is a hash of what it says, so the push
//! transport can tell which rows changed and sends the store only those.

use serde_json::{Value, json};

/// The frame's words. `count` holds `{n}` where the number goes.
pub fn words() -> Value {
    json!({
        "sidebar": "Workspace", "page": "Page", "pane": "Orchestrator", "skip": "Skip to the page",
        "screens": { "home": "Home", "needs": "Needs you", "board": "Board", "plan": "Plan", "landings": "Landings" },
        "search": "Search", "agents": "Agents", "settings": "Settings", "keyboard": "Keyboard map",
        "orchestrator": "Orchestrator", "foldPane": "Fold the orchestrator", "openPane": "Open the orchestrator",
        "dockPane": "Dock the orchestrator", "closePane": "Close",
        "hideSidebar": "Hide the sidebar", "showSidebar": "Show the sidebar", "switchWorkspace": "Switch workspace",
        "back": "Back", "tabBar": "Sections",
        "palette": {
            "go": "Go to", "agents": "Agents", "workspaces": "Workspaces", "window": "Window",
            "openWorkspace": "Open", "focusComposer": "Message the orchestrator", "tools": "Workspace",
        },
        "runner": "Runner",
        "lost": "{n} lost terminals",
        "help": { "title": "Keyboard map", "close": "Done" },
        "keys": {
            "palette": "Search and run a command", "composer": "The orchestrator's composer, and back",
            "pane": "Fold or dock the orchestrator", "sidebar": "Show or hide the sidebar",
            "workspace": "Switch workspace", "back": "Back", "settings": "Settings", "help": "This map",
            "region": "Next region (Shift: previous)", "go": "Go to Needs you, Board, Plan, Landings",
        },
        "count": "{n} waiting",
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

fn entity(mut value: Value) -> Value {
    let v = version(&value.to_string());
    value["v"] = json!(v);
    value
}

/// The Agents list. `request`: `{workspace, terminals: [work_view::Terminal],
/// needs: needs_you.list}`, and from a runner's inventory `worktrees` and
/// `workspaces` (work_view's `Worktree` and `Workspace`). Terminals of another
/// workspace are left out. A plain shell with no workspace belongs where the
/// old Terminals list put it (work_view's `owner`): its worktree's workspace,
/// else its repository's main one (ov-1778: Billing listed Main's shells).
/// Without the inventory it is every workspace's.
///
/// Only live terminals are agents (ov-1778): one that exited, failed or was
/// lost is not working on anything, so it is not listed (the old Terminals
/// page offered lost ones Recover; the frame offers them once, apart). A
/// workspace has one orchestrator: the first live one listed is it, and any
/// other terminal flagged as an orchestrator is a leftover, not an agent.
pub fn agents(request: &Value) -> Value {
    let workspace = request["workspace"].as_str();
    let empty = Vec::new();
    let terminals = request["terminals"].as_array().unwrap_or(&empty);
    let items = request["needs"]["items"].as_array().unwrap_or(&empty);
    let asking = |terminal: &str| items.iter().any(|i| i["terminal"]["id"].as_str() == Some(terminal));
    let ticket_of = |terminal: &str| {
        items.iter().find(|i| i["terminal"]["id"].as_str() == Some(terminal)).and_then(|i| i["task"]["key"].as_str())
    };
    let spaces = request["workspaces"].as_array().unwrap_or(&empty);
    let trees = request["worktrees"].as_array().unwrap_or(&empty);
    fn owner<'a>(terminal: &'a Value, trees: &'a [Value], spaces: &'a [Value]) -> Option<&'a str> {
        terminal["workspace"].as_str().or_else(|| {
            let tree = trees.iter().find(|t| t["id"].as_str().is_some() && t["id"] == terminal["worktree"])?;
            tree["workspace"].as_str().or_else(|| {
                let repository = tree["repository"].as_str()?;
                let in_repo = || spaces.iter().filter(move |w| w["repository"].as_str() == Some(repository));
                in_repo().find(|w| w["isMain"].as_bool() == Some(true)).or_else(|| in_repo().next())?["id"].as_str()
            })
        })
    }
    let mut rows = Vec::new();
    let mut seated = false;
    for (place, terminal) in terminals.iter().enumerate() {
        let id = terminal["id"].as_str().unwrap_or_default();
        let here = owner(terminal, trees, spaces);
        if id.is_empty() || (here.is_some() && workspace.is_some() && here != workspace) { continue }
        let state = terminal["state"].as_str().unwrap_or("unknown");
        if !matches!(state, "running" | "starting") { continue }
        let orchestrator = terminal["orchestrator"].as_bool().unwrap_or(false);
        if orchestrator && std::mem::replace(&mut seated, true) { continue }
        let agent = terminal["agent"].as_bool().unwrap_or(false);
        let glyph = if asking(id) { "ask" } else { "run" };
        let title = terminal["title"].as_str().unwrap_or_default();
        let (label, rank) = if orchestrator {
            ("Orchestrator", 0)
        } else {
            (title, (if agent { 1 } else { 1_000 }) + place as u64)
        };
        let mut row = json!({
            "id": id, "terminal": id, "label": label, "glyph": glyph, "rank": rank,
        });
        if orchestrator {
            row["orchestrator"] = json!(true);
            if glyph != "run" { row["urgent"] = json!(true) }
        } else if !agent {
            row["shell"] = json!(true);
        }
        if let Some(key) = ticket_of(id) {
            row["ticket"] = json!(key);
            row["detail"] = json!(key);
        }
        // Whose list it is in, so a workspace's list leaves out another's
        // rows its topic still holds; a shell placed in none is every one's.
        if let (Some(_), Some(workspace)) = (here, workspace) { row["workspace"] = json!(workspace) }
        rows.push(entity(row));
    }
    json!({ "changes": { "agent": { "put": rows } } })
}

/// The Needs you rows, from `needs_you.list`.
pub fn needs(list: &Value) -> Value {
    let rows: Vec<Value> = list["items"].as_array().map(Vec::as_slice).unwrap_or_default().iter().filter_map(|item| {
        let id = item["id"].as_str()?;
        let text = item["question"].as_str().filter(|t| !t.is_empty()).or(item["kind"].as_str()).unwrap_or_default();
        let mut row = json!({
            "id": id, "kind": item["kind"].as_str().unwrap_or("unknown"), "text": text,
            "since": item["since"].as_i64().unwrap_or(0),
        });
        if let Some(key) = item["task"]["key"].as_str() { row["ticket"] = json!(key) }
        Some(entity(row))
    }).collect();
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
            "needs": { "items": [{ "id": "n1", "kind": "ask", "terminal": { "id": "a" }, "task": { "key": "ov-1" } }] },
        }));
        let mut rows = out["changes"]["agent"]["put"].as_array().unwrap().clone();
        rows.sort_by_key(|r| r["rank"].as_u64().unwrap());
        let ids: Vec<_> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["o", "a", "sh"]);
        assert_eq!(rows[0]["label"], "Orchestrator");
        assert_eq!(rows[1]["glyph"], "ask");
        assert_eq!(rows[1]["ticket"], "ov-1");
        assert_eq!(rows[2]["shell"], true);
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
        assert_eq!(ids, ["o0", "b", "s"]);
        assert_eq!(rows.iter().filter(|r| r["orchestrator"] == true).count(), 1);
        assert_eq!(rows[1]["label"], "ov-1778");
    }

    /// A shell with no workspace of its own is its worktree's workspace's, or
    /// its repository's main one: Billing does not list Main's shells.
    #[test]
    fn a_shell_with_no_workspace_is_its_worktrees() {
        let shell = |id: &str, tree: &str| json!({ "id": id, "title": id, "agent": false, "state": "running", "worktree": tree });
        let request = |workspace: &str| json!({
            "workspace": workspace,
            "terminals": [shell("main-shell", "t-main"), shell("billing-shell", "t-billing"), shell("loose", "t-unknown")],
            "worktrees": [
                { "id": "t-main", "label": "main", "repository": "r", "workspace": null },
                { "id": "t-billing", "label": "billing", "repository": "r", "workspace": "billing" },
            ],
            "workspaces": [
                { "id": "billing", "name": "Billing", "isMain": false, "repository": "r" },
                { "id": "main", "name": "Main", "isMain": true, "repository": "r" },
            ],
        });
        let ids = |workspace: &str| agents(&request(workspace))["changes"]["agent"]["put"].as_array().unwrap()
            .iter().map(|r| r["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(ids("main"), ["main-shell", "loose"]);
        assert_eq!(ids("billing"), ["billing-shell", "loose"]);
        assert_eq!(ids("sandbox"), ["loose"]);
        let rows = agents(&request("billing"))["changes"]["agent"]["put"].clone();
        assert_eq!(rows[0]["workspace"], "billing");
        assert!(rows[1].get("workspace").is_none(), "a shell placed nowhere is every workspace's");
    }

    #[test]
    fn a_row_changes_its_version_only_when_it_changes() {
        let one = |state: &str| agents(&json!({ "workspace": "w", "terminals": [terminal("a", "A", true, false, state)] }))["changes"]["agent"]["put"][0]["v"].clone();
        assert_eq!(one("running"), one("running"));
        let asked = agents(&json!({ "workspace": "w", "terminals": [terminal("a", "A", true, false, "running")],
            "needs": { "items": [{ "id": "n", "terminal": { "id": "a" } }] } }))["changes"]["agent"]["put"][0]["v"].clone();
        assert_ne!(one("running"), asked);
    }

    #[test]
    fn needs_rows_carry_the_question() {
        let out = needs(&json!({ "items": [{ "id": "n", "kind": "ask", "question": "Run it?", "since": 5, "task": { "key": "ov-2" } }] }));
        let row = &out["changes"]["need"]["put"][0];
        assert_eq!((row["text"].as_str(), row["ticket"].as_str(), row["since"].as_i64()), (Some("Run it?"), Some("ov-2"), Some(5)));
    }

    #[test]
    fn bad_input_is_nothing() {
        assert_eq!(agents_json("nope"), r#"{"changes":{}}"#);
    }
}
