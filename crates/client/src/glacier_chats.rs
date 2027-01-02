//! The workspaces as a list of chats (ov-2246), from `workspace.chats` (ov-2245): one row each, as the app's Workspaces
//! draws it. The one grey line, and what it is, are chosen here, so a client compares no state of an orchestrator's.
//!
//! What a row held is told by its version, which is the runner's 64 bits: it goes through JSON as text.

use std::collections::BTreeMap;

use farcooler_protocol::v1::{AgentActivity, WorkspaceChatRow, WorkspaceChats};
use serde::Serialize;
use serde_json::{Value, json};
use typeshare::typeshare;

use crate::glacier_shell::entity_of;
use crate::session::{some_uuid, uuid_of};

/// One workspace in Workspaces, by its id.
#[typeshare]
#[derive(Clone, Debug, Serialize)]
pub struct Chat {
    pub id: String,
    /// Its own name and its repository's, which the client makes one of (`workspaceNames`).
    pub name: String,
    pub repository: String,
    /// What its orchestrator last said or does, in one line, and which of these that is. Empty before its first word.
    pub line: String,
    #[typeshare(typescript(type = "'words' | 'working' | 'asks' | 'problem'"))]
    pub says: &'static str,
    /// When it last said something, by the runner's clock in ms: what it is ordered by, and what reading it names. 0 for never.
    #[typeshare(serialized_as = "I54")]
    pub at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unread: Option<bool>,
    /// How many things need the person there, and that in words ("2 need you").
    #[typeshare(serialized_as = "I54")]
    pub needs: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting: Option<String>,
    /// Its place on the runner, for those that never said anything.
    #[typeshare(serialized_as = "I54")]
    pub rank: u32,
}

fn chat(row: &WorkspaceChatRow) -> Chat {
    let activity = AgentActivity::try_from(row.activity).unwrap_or(AgentActivity::Unspecified);
    let (line, says) = match activity {
        _ if !row.problem.is_empty() => (row.problem.clone(), "problem"),
        AgentActivity::Working => ("Working…".into(), "working"),
        AgentActivity::Blocked if !row.step.is_empty() => (row.step.clone(), "asks"),
        _ => (row.words.clone(), "words"),
    };
    Chat {
        id: uuid_of(&row.workspace_id).to_string(),
        name: row.name.clone(),
        repository: row.repository_name.clone(),
        line,
        says,
        at: row.at_ms,
        unread: row.unread.then_some(true),
        needs: row.needs_you,
        waiting: match row.needs_you {
            0 => None,
            1 => Some("1 needs you".into()),
            n => Some(format!("{n} need you")),
        },
        rank: row.ordinal,
    }
}

/// The rows a client says it holds, by workspace: `after` of its last answer. Nothing held, or nothing it can read, is none.
pub fn held(after: &str) -> BTreeMap<String, u64> {
    let said: BTreeMap<String, String> = serde_json::from_str(after).unwrap_or_default();
    said.into_iter().filter_map(|(id, version)| Some((id, version.parse().ok()?))).collect()
}

/// An answer as `{changes, after}`: the rows that differ from `held`, and what is held with them.
pub fn chats(answer: &WorkspaceChats, mut held: BTreeMap<String, u64>) -> Value {
    let drop: Vec<String> = answer.removed.iter().filter_map(|id| some_uuid(Some(id))).map(|id| id.to_string()).collect();
    for id in &drop {
        held.remove(id);
    }
    for row in &answer.rows {
        held.insert(uuid_of(&row.workspace_id).to_string(), row.version);
    }
    let put: Vec<Value> = answer.rows.iter().map(|row| entity_of(&chat(row))).collect();
    let after: BTreeMap<String, String> = held.into_iter().map(|(id, version)| (id, version.to_string())).collect();
    json!({ "changes": { "chat": { "put": put, "drop": drop } }, "more": null, "after": serde_json::to_string(&after).expect("text by text serializes") })
}

/// What Workspaces says.
pub(crate) fn words() -> Value {
    json!({
        "title": "Workspaces", "label": "Your workspaces", "opening": "Reading your workspaces…",
        "emptyTitle": "No workspaces", "empty": "No workspaces yet.", "none": "No messages yet",
        "pin": "Pin", "unpin": "Unpin", "pinned": "Pinned", "read": "Read", "markRead": "Mark as read", "unread": "Unread",
        "back": "Workspaces", "full": "Full screen", "nothing": "Choose a workspace to open its chat.",
        "elsewhere": { "one": "1 needs you in another workspace", "many": "{n} need you in other workspaces" },
        "yesterday": "Yesterday",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;

    fn row(id: u8, activity: AgentActivity) -> WorkspaceChatRow {
        WorkspaceChatRow {
            workspace_id: Bytes::copy_from_slice(&[id; 16]), name: "Main".into(), repository_name: "farcooler".into(), activity: activity as i32,
            words: "All landed.".into(), step: "Ship it?".into(), at_ms: 1_700_000_000_000, version: u64::MAX - u64::from(id), ordinal: 2, ..Default::default()
        }
    }
    fn first(row: WorkspaceChatRow) -> Value {
        chats(&WorkspaceChats { rows: vec![row], removed: vec![] }, BTreeMap::new())["changes"]["chat"]["put"][0].clone()
    }

    #[test]
    fn the_line_is_what_matters_most() {
        let said = |row: WorkspaceChatRow| { let c = first(row); (c["line"].as_str().unwrap().to_string(), c["says"].as_str().unwrap().to_string()) };
        assert_eq!(said(row(1, AgentActivity::Idle)), ("All landed.".into(), "words".into()));
        assert_eq!(said(row(1, AgentActivity::Working)), ("Working…".into(), "working".into()));
        assert_eq!(said(row(1, AgentActivity::Blocked)), ("Ship it?".into(), "asks".into()));
        // A question this client may not read isn't sent: its last words stand.
        assert_eq!(said(WorkspaceChatRow { step: String::new(), ..row(1, AgentActivity::Blocked) }), ("All landed.".into(), "words".into()));
        assert_eq!(said(WorkspaceChatRow { problem: "Its repository folder is gone.".into(), ..row(1, AgentActivity::Working) }).1, "problem");
    }

    #[test]
    fn what_needs_the_person_is_counted_in_words() {
        let with = |needs_you| first(WorkspaceChatRow { needs_you, unread: needs_you > 0, ..row(1, AgentActivity::Idle) });
        assert!(with(0).get("waiting").is_none() && with(0).get("unread").is_none());
        assert_eq!(with(1)["waiting"], "1 needs you");
        assert_eq!((with(3)["waiting"].as_str(), with(3)["needs"].as_u64(), with(3)["unread"].as_bool()), (Some("3 need you"), Some(3), Some(true)));
    }

    /// A version is 64 bits, more than a JavaScript number holds: it comes back as it went.
    #[test]
    fn what_is_held_goes_round_whole() {
        let one = chats(&WorkspaceChats { rows: vec![row(1, AgentActivity::Idle), row(2, AgentActivity::Idle)], removed: vec![] }, BTreeMap::new());
        let now = held(one["after"].as_str().unwrap());
        assert_eq!(now.values().copied().collect::<Vec<_>>(), [u64::MAX - 1, u64::MAX - 2]);
        let two = chats(&WorkspaceChats { rows: vec![], removed: vec![Bytes::copy_from_slice(&[1; 16])] }, now);
        assert_eq!(two["changes"]["chat"]["drop"].as_array().unwrap().len(), 1);
        assert_eq!(held(two["after"].as_str().unwrap()).len(), 1);
        assert!(held("not ours").is_empty() && held("").is_empty());
    }
}
