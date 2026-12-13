//! One `Event` the runner sent, as JSON for the browser's push transport
//! (ov-1762).
//!
//! `kind` is the field's name in the proto's `Event.payload`, so a reader names
//! what the runner sent rather than what some client does about it. Beside it
//! are the ids a reader needs to tell which of the things it holds moved, and
//! nothing else: every event is a "re-read" notice, so no state crosses here.
//!
//! The match has no wildcard: a new arm in the proto stops this compiling
//! until somebody says what it names.

use farcooler_protocol::v1::{Event, event::Payload};
use serde_json::{Value, json};

use crate::session::{some_uuid, uuid_of};

/// The names of the parts a `task_changed` says moved (ov-1766): `brief`,
/// `status`, `notes`. Empty when the runner named none, which a reader takes
/// as every part. A part this build does not know is dropped, so an older
/// reader never sees a word it cannot act on.
pub fn task_parts(parts: &[i32]) -> Vec<&'static str> {
    use farcooler_protocol::v1::TaskPart;
    parts
        .iter()
        .filter_map(|part| match TaskPart::try_from(*part).ok()? {
            TaskPart::Brief => Some("brief"),
            TaskPart::Status => Some("status"),
            TaskPart::Notes => Some("notes"),
            TaskPart::Unspecified => None,
        })
        .collect()
}

/// `event` as `{kind, …ids}`, or `None` for one this build can't read: no
/// payload at all, which is an arm added since it was built.
pub fn event_json(event: &Event) -> Option<Value> {
    let id = |bytes: &[u8]| some_uuid(Some(bytes)).map(|id| id.to_string());
    Some(match event.payload.as_ref()? {
        Payload::HostChanged(h) => json!({ "kind": "host_changed", "id": id(&h.id) }),
        Payload::RepositoryRootChanged(r) => json!({ "kind": "repository_root_changed", "id": id(&r.id) }),
        Payload::RepositoryChanged(r) => json!({ "kind": "repository_changed", "repository": id(&r.id) }),
        Payload::WorktreeChanged(w) => json!({
            "kind": "worktree_changed", "worktree": id(&w.id), "repository": id(&w.repository_id),
        }),
        Payload::TerminalChanged(t) => json!({
            "kind": "terminal_changed", "terminal": id(&t.id), "worktree": id(&t.worktree_id),
        }),
        Payload::OperationChanged(o) => json!({ "kind": "operation_changed", "id": id(&o.id) }),
        Payload::LayoutChanged(l) => json!({ "kind": "layout_changed", "worktree": id(&l.worktree_id) }),
        Payload::AgentEvents(a) => json!({ "kind": "agent_events", "terminal": id(&a.terminal_id) }),
        Payload::FleetChanged(_) => json!({ "kind": "fleet_changed" }),
        Payload::ChangeSetChanged(c) => json!({ "kind": "change_set_changed", "worktree": id(&c.worktree_id) }),
        Payload::StackChanged(s) => json!({ "kind": "stack_changed", "repository": id(&s.repository_id) }),
        Payload::TerminalFrame(f) => json!({ "kind": "terminal_frame", "terminal": id(&f.terminal_id) }),
        Payload::TaskChanged(t) => json!({
            "kind": "task_changed",
            "task": id(&t.task_id),
            "repository": uuid_of(&t.repository_id).to_string(),
            // Absent from a runner without `workstreams`: any board in the
            // repository may have moved.
            "workspace": some_uuid(t.workspace_id.as_deref()).map(|id| id.to_string()),
            "fromWorkspace": some_uuid(t.from_workspace_id.as_deref()).map(|id| id.to_string()),
            // The boards' revisions once this is in them (ov-1763), from a
            // runner with `board_summary`.
            "boardRevision": t.board_revision,
            "fromBoardRevision": t.from_board_revision,
            "actor": t.actor,
            // Which of the task moved, so a ticket page re-reads only that
            // part; empty is "all of it" (ov-1766).
            "parts": task_parts(&t.parts),
        }),
        Payload::EventsMissed(_) => json!({ "kind": "events_missed" }),
        Payload::NeedsYouChanged(_) => json!({ "kind": "needs_you_changed" }),
        Payload::Notice(n) => json!({ "kind": "notice", "task": id(&n.task_id) }),
        Payload::BoardReadsChanged(r) => json!({ "kind": "board_reads_changed", "workspace": id(&r.workspace_id) }),
        Payload::PlanChanged(p) => json!({
            "kind": "plan_changed", "workspace": id(&p.workspace_id), "actor": p.actor, "revision": p.revision,
        }),
        Payload::LandingChanged(c) => json!({
            "kind": "landing_changed", "workspace": id(&c.workspace_id),
            "landing": c.landing.as_ref().map(crate::plan_json::landing_entry_json),
        }),
        Payload::DeviceReleased(_) => json!({ "kind": "device_released" }),
        Payload::TerminalWriterLost(l) => json!({ "kind": "terminal_writer_lost", "terminal": id(&l.terminal_id) }),
        Payload::TerminalWriterChanged(c) => {
            json!({ "kind": "terminal_writer_changed", "terminal": id(&c.terminal_id) })
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use farcooler_protocol::v1::{Empty, TaskChanged};
    use uuid::Uuid;

    fn of(payload: Payload) -> Value {
        event_json(&Event { payload: Some(payload), ..Default::default() }).expect("a payload")
    }

    fn bytes(id: Uuid) -> bytes::Bytes {
        bytes::Bytes::copy_from_slice(id.as_bytes())
    }

    #[test]
    fn a_task_change_names_the_boards_it_touched() {
        let (task, repository, board, left) = (Uuid::from_u128(1), Uuid::from_u128(2), Uuid::from_u128(3), Uuid::from_u128(4));
        let json = of(Payload::TaskChanged(TaskChanged {
            task_id: bytes(task),
            repository_id: bytes(repository),
            actor: "user".into(),
            workspace_id: Some(bytes(board)),
            from_workspace_id: Some(bytes(left)),
            parts: vec![],
            board_revision: Some(9),
            ..Default::default()
        }));
        assert_eq!(
            json,
            json!({ "kind": "task_changed", "task": task.to_string(), "repository": repository.to_string(),
                    "workspace": board.to_string(), "fromWorkspace": left.to_string(), "actor": "user", "parts": [],
                    "boardRevision": 9, "fromBoardRevision": null })
        );
    }

    #[test]
    fn a_task_change_from_a_runner_without_workstreams_names_no_board() {
        let json = of(Payload::TaskChanged(TaskChanged::default()));
        assert_eq!(json["workspace"], Value::Null);
        assert_eq!(json["fromWorkspace"], Value::Null);
    }

    /// ov-1766: the parts a write named come out as words, and none named is
    /// an empty list, which a reader takes as every part.
    #[test]
    fn a_task_change_names_the_parts_that_moved() {
        use farcooler_protocol::v1::TaskPart;
        let json = of(Payload::TaskChanged(TaskChanged {
            parts: vec![TaskPart::Status as i32, TaskPart::Notes as i32, 99],
            ..Default::default()
        }));
        assert_eq!(json["parts"], json!(["status", "notes"]));
        assert_eq!(of(Payload::TaskChanged(TaskChanged::default()))["parts"], json!([]));
    }

    #[test]
    fn the_empty_notices_carry_their_name_alone() {
        assert_eq!(of(Payload::EventsMissed(Empty {})), json!({ "kind": "events_missed" }));
        assert_eq!(of(Payload::NeedsYouChanged(Empty {})), json!({ "kind": "needs_you_changed" }));
        assert_eq!(of(Payload::FleetChanged(Empty {})), json!({ "kind": "fleet_changed" }));
    }

    #[test]
    fn an_arm_this_build_does_not_know_is_not_made_up() {
        assert_eq!(event_json(&Event::default()), None);
    }
}
