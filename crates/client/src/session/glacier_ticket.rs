//! Glacier's ticket page read (ov-1757): the ticket's record with its newest
//! notes, a page of older ones (ov-1766), and how many files it changes.

use super::*;
use farcooler_protocol::{capability, v1 as pb};
use serde_json::Value;

/// The newest notes the page opens with, and the older pages after it.
const NEWEST_NOTES: u32 = 50;
const OLDER_NOTES: u32 = 100;

fn id_text(bytes: &[u8]) -> Option<String> {
    Uuid::from_slice(bytes).ok().map(|id| id.to_string())
}

impl Session {
    /// The ticket `task` as `glacier_ticket::page` projects it. `front`: this
    /// is the runner in front, so its terminals and source can be opened. A
    /// runner before `notes_limit` sends every note, and then no `more`.
    pub async fn glacier_ticket(&self, task: Uuid, front: bool) -> Result<Value, SessionError> {
        require(self.capabilities(), capability::TASKS, "task.get")?;
        let record = async {
            let payload = request::Payload::TaskGet(pb::TaskGetRequest {
                task_id: bytes::Bytes::copy_from_slice(task.as_bytes()), note_kind: 0, notes_limit: Some(NEWEST_NOTES),
            });
            match self.value("task.get", Some(task), Some(payload)).await? {
                result::Value::TaskDetail(d) => Ok(d),
                other => Err(wrong("task_detail", &other)),
            }
        };
        let (detail, terminals, trees) = tokio::try_join!(record, self.terminals(), self.worktrees())?;
        let Some(found) = detail.task.as_ref() else { return Err(wrong("task", &result::Value::TaskDetail(detail))) };
        let (_, tree) = crate::web_board::destinations(found, &terminals, &trees);
        let tree = tree.and_then(|id| trees.iter().find(|t| t.id.as_ref() == id.as_bytes()));
        let start = if front { self.ticket_start(found).await? } else { None };
        Ok(crate::glacier_ticket::page(&json!({
            "task": crate::tasks_json::task_json(found, now_millis()),
            "notes": detail.notes.iter().map(crate::tasks_json::note_json).collect::<Vec<_>>(),
            "older": detail.older_notes_before.as_deref().and_then(id_text),
            "worktree": tree.map(|t| json!({ "id": id_text(&t.id), "branch": t.branch })),
            "scope": self.granted_scope(), "front": front, "start": start,
            "files": self.can(capability::WORKTREE_FILES), "changes": self.can(capability::CHANGES), "reads": self.can(capability::BOARD_READS),
        })))
    }

    /// The notes of `task` older than `before`, newest first.
    pub async fn glacier_notes(&self, task: Uuid, before: Uuid) -> Result<Value, SessionError> {
        let payload = request::Payload::TaskNotes(pb::TaskNotesRequest {
            task_id: bytes::Bytes::copy_from_slice(task.as_bytes()),
            before: Some(bytes::Bytes::copy_from_slice(before.as_bytes())),
            limit: OLDER_NOTES, note_kind: 0,
        });
        match self.value("task.notes", Some(task), Some(payload)).await? {
            result::Value::TaskNotesPage(page) => Ok(crate::glacier_ticket::notes(&json!({
                "notes": page.notes.iter().map(crate::tasks_json::note_json).collect::<Vec<_>>(),
                "next": page.next_before.as_deref().and_then(id_text),
            }), &task.to_string())),
            other => Err(wrong("task_notes_page", &other)),
        }
    }

    /// How many files `worktree` changes, from the runner's last comparison:
    /// asked of git again only when the Changes tab opens it.
    pub async fn glacier_changed(&self, task: Uuid, worktree: Uuid) -> Result<Value, SessionError> {
        let changes = self.change_set_record(worktree, false).await?;
        Ok(crate::glacier_ticket::changed(&task.to_string(), changes.files.len()))
    }
}

#[cfg(all(test, feature = "native"))]
mod tests {
    use super::*;
    use crate::session::teammate::tests::{a_scripted_runner, every_capability, ok};
    use farcooler_protocol::v1::Scope;

    fn id(n: u128) -> bytes::Bytes { bytes::Bytes::copy_from_slice(Uuid::from_u128(n).as_bytes()) }
    fn note(n: u128) -> pb::TaskNote {
        pb::TaskNote { id: id(n), task_id: id(7), kind: pb::TaskNoteKind::Progress as i32, actor: "builder".into(), at: n as i64, body: format!("note {n}"), ..Default::default() }
    }

    /// The newest notes come with the ticket, and the ones before them a page at a time from the cursor it named.
    #[tokio::test]
    async fn a_ticket_opens_with_its_newest_notes_and_pages_older_ones() {
        let runner = a_scripted_runner(Scope::Control, every_capability(), Box::new(|r| match (r.method.as_str(), &r.payload) {
            ("task.get", Some(request::Payload::TaskGet(asked))) => {
                assert_eq!(asked.notes_limit, Some(NEWEST_NOTES));
                ok(result::Value::TaskDetail(pb::TaskDetail {
                    task: Some(pb::Task { id: id(7), key: "ov-7".into(), status: pb::TaskStatus::InProgress as i32, worktree_id: Some(id(3)), ..Default::default() }),
                    notes: vec![note(40), note(41)], older_notes_before: Some(id(40)), ..Default::default()
                }))
            }
            ("task.notes", Some(request::Payload::TaskNotes(asked))) => {
                assert_eq!((asked.before.clone(), asked.task_id.clone()), (Some(id(40)), id(7)));
                ok(result::Value::TaskNotesPage(pb::TaskNotesPage { notes: vec![note(39)], next_before: None }))
            }
            ("terminal.list", _) => ok(result::Value::TerminalList(Default::default())),
            ("worktree.list", _) => ok(result::Value::WorktreeList(pb::WorktreeList { items: vec![pb::Worktree {
                id: id(3), branch: "ov-7-x".into(), state: pb::WorktreeState::Ready as i32, ..Default::default() }] })),
            ("host.health", _) => ok(result::Value::Host(pb::Host { agents_found: vec!["codex".into()], ..Default::default() })),
            ("workspace.list", _) => ok(result::Value::WorkspaceList(Default::default())),
            other => panic!("unexpected {}", other.0),
        })).await;
        let session = runner.session().await;
        let page = session.glacier_ticket(Uuid::from_u128(7), true).await.unwrap();
        assert_eq!(page["changes"]["page"]["put"][0]["branch"], "ov-7-x");
        assert_eq!(page["changes"]["page"]["put"][0]["start"]["agents"][0]["label"], "Claude Code · Not Installed");
        assert_eq!(page["changes"]["note"]["put"].as_array().unwrap().len(), 2);
        let before = Uuid::parse_str(page["more"].as_str().unwrap()).unwrap();
        let older = session.glacier_notes(Uuid::from_u128(7), before).await.unwrap();
        assert_eq!(older["changes"]["note"]["put"][0]["text"], "note 39");
        assert!(older["more"].is_null());
    }
}
