//! Glacier's Board read (ov-1756): `task.list`'s summary form and `since`
//! (ov-1763), in the shape `glacier_board::tickets` projects. A first read
//! of the open columns, a page of a finished one, or what changed since a
//! revision; never the whole record of every card.
//!
//! A runner without `board_summary` answers from a whole read, cut to the
//! same shape, with no revision: the page reads it again when an event says
//! the board moved, and never on a clock.

use super::*;
use farcooler_protocol::{capability, v1::{self as pb, TaskListRequest, TaskStatus, TaskSummary}};
use serde_json::Value;

/// What the page asks for. Every field is optional: `{}` is the whole board.
#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardRead {
    pub status: Option<String>,
    pub since: Option<u64>,
    pub page_size: Option<u32>,
    pub page_after: Option<String>,
    #[serde(default)]
    pub omit_finished: bool,
}

fn status_of(word: &str) -> Option<TaskStatus> {
    Some(match word {
        "backlog" => TaskStatus::Backlog,
        "todo" => TaskStatus::Todo,
        "needs_decision" => TaskStatus::NeedsDecision,
        "in_progress" => TaskStatus::InProgress,
        "in_review" => TaskStatus::InReview,
        "done" => TaskStatus::Done,
        "cancelled" => TaskStatus::Cancelled,
        _ => return None,
    })
}

fn id_text(bytes: &[u8]) -> String {
    Uuid::from_slice(bytes).map(|id| id.to_string()).unwrap_or_default()
}

fn id_bytes(text: &str) -> Result<bytes::Bytes, SessionError> {
    let id = Uuid::parse_str(text).map_err(|_| SessionError::Protocol(format!("not an id: {text}")))?;
    Ok(bytes::Bytes::copy_from_slice(id.as_bytes()))
}

/// One row as `glacier_board::ticket` reads it.
pub fn summary_json(row: &TaskSummary) -> Value {
    json!({
        "id": id_text(&row.id), "key": row.key, "title": row.title,
        "status": crate::tasks_json::status_word(row.status), "since": row.status_since,
        "rank": row.rank, "agent": row.agent, "answered": row.answered,
    })
}

fn reply(summaries: Vec<Value>, revision: Option<u64>, next: Option<String>, removed: Vec<String>, again: bool) -> Value {
    json!({ "summaries": summaries, "revision": revision, "next": next, "removed": removed, "readAgain": again })
}

impl Session {
    /// One read of `workspace`'s board for Glacier's Board: `{summaries,
    /// revision, next, removed, readAgain}`. With `page_size`, one page and
    /// `next` naming where the following one starts; without it, every page.
    pub async fn web_board_summary(&self, workspace: Uuid, read: BoardRead) -> Result<Value, SessionError> {
        require(self.capabilities(), capability::WORKSTREAMS, "task.list")?;
        let status = match read.status.as_deref() {
            Some(word) => Some(status_of(word).ok_or_else(|| SessionError::Protocol(format!("not a status: {word}")))?),
            None => None,
        };
        if !self.can(capability::BOARD_SUMMARY) {
            return self.board_summary_whole(workspace, &read, status).await;
        }
        let required = vec![capability::WORKSTREAMS.to_string(), capability::BOARD_SUMMARY.to_string()];
        let mut request = TaskListRequest {
            workspace_id: Some(bytes::Bytes::copy_from_slice(workspace.as_bytes())),
            summary: true,
            ..Default::default()
        };
        if let Some(since) = read.since {
            request.since = Some(since);
            let list = self.summary_page(workspace, request, &required).await?;
            let removed = list.removed.iter().chain(&list.moved_away).map(|id| id_text(id)).collect();
            return Ok(reply(list.summaries.iter().map(summary_json).collect(), list.board_revision, None, removed, list.read_again));
        }
        request.status = status.map_or(0, |s| s as i32);
        request.omit_finished = read.omit_finished;
        request.page_size = read.page_size;
        request.page_after = read.page_after.as_deref().map(id_bytes).transpose()?;
        let mut summaries = Vec::new();
        let mut revision = None;
        loop {
            let list = self.summary_page(workspace, request.clone(), &required).await?;
            revision = revision.or(list.board_revision);
            summaries.extend(list.summaries.iter().map(summary_json));
            let next = list.next_page_after.filter(|next| !next.is_empty() && Some(next) != request.page_after.as_ref());
            match next {
                Some(next) if read.page_size.is_none() => request.page_after = Some(next),
                next => return Ok(reply(summaries, revision, next.map(|n: bytes::Bytes| id_text(&n)), Vec::new(), false)),
            }
        }
    }

    async fn summary_page(&self, workspace: Uuid, request: TaskListRequest, required: &[String]) -> Result<pb::TaskList, SessionError> {
        let payload = request::Payload::TaskList(request);
        match self.value_requiring("task.list", Some(workspace), Some(payload), required.to_vec()).await? {
            result::Value::TaskList(list) => Ok(list),
            other => Err(wrong("task_list", &other)),
        }
    }

    /// An older runner's board, read whole and cut to the summary's shape.
    async fn board_summary_whole(&self, workspace: Uuid, read: &BoardRead, status: Option<TaskStatus>) -> Result<Value, SessionError> {
        let request = TaskListRequest { workspace_id: Some(bytes::Bytes::copy_from_slice(workspace.as_bytes())), ..Default::default() };
        let whole = self.task_pages(workspace, request, vec![capability::WORKSTREAMS.into()]).await?;
        let finished = |s: i32| s == TaskStatus::Done as i32 || s == TaskStatus::Cancelled as i32;
        let mut rows: Vec<TaskSummary> = whole.items.iter().enumerate()
            .filter(|(_, t)| status.map_or(!(read.omit_finished && finished(t.status)), |s| t.status == s as i32))
            .map(|(place, t)| TaskSummary {
                id: t.id.clone(), key: t.key.clone(), title: t.title.clone(), status: t.status,
                status_since: t.status_since, rank: place as u64, agent: String::new(), resource_version: t.resource_version,
                // A whole card doesn't say, so it stays under Needs you until it moves.
                answered: false,
            })
            .collect();
        if status.is_some_and(|s| finished(s as i32)) {
            rows.sort_by_key(|row| std::cmp::Reverse(row.status_since));
        }
        let start = start_after(&rows, read.page_after.as_deref())?;
        let end = read.page_size.map_or(rows.len(), |n| (start + n.max(1) as usize).min(rows.len()));
        let next = (end < rows.len() && end > start).then(|| id_text(&rows[end - 1].id));
        Ok(reply(rows[start..end].iter().map(summary_json).collect(), None, next, Vec::new(), false))
    }
}

/// Where the page after `after` starts. A ticket no longer in the list is
/// refused, as a runner that pages refuses it (`TaskListRequest.page_after`):
/// an empty last page would leave the rest of the column out.
fn start_after(rows: &[TaskSummary], after: Option<&str>) -> Result<usize, SessionError> {
    let Some(after) = after else { return Ok(0) };
    match rows.iter().position(|row| id_text(&row.id) == after) {
        Some(at) => Ok(at + 1),
        None => Err(SessionError::Refused {
            code: pb::ErrorCode::InvalidArgument as i32,
            retryable: false,
            message: "page_after is not in the list".into(),
            what: "page_after".into(),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_cursor_that_left_the_list_is_refused() {
        let id = Uuid::from_u128(7);
        let rows = [TaskSummary { id: bytes::Bytes::copy_from_slice(id.as_bytes()), ..Default::default() }];
        assert_eq!(start_after(&rows, None).unwrap(), 0);
        assert_eq!(start_after(&rows, Some(&id.to_string())).unwrap(), 1);
        assert!(start_after(&rows, Some(&Uuid::from_u128(8).to_string())).is_err());
    }

    #[test]
    fn a_summary_row_reads_as_the_board_projects_it() {
        let id = Uuid::from_u128(7);
        let row = TaskSummary {
            id: bytes::Bytes::copy_from_slice(id.as_bytes()), key: "ov-7".into(), title: "Seven".into(),
            status: TaskStatus::InReview as i32, status_since: 12, rank: 3, agent: "codex".into(), resource_version: 2, answered: false,
        };
        let json = summary_json(&row);
        assert_eq!(json, json!({ "id": id.to_string(), "key": "ov-7", "title": "Seven", "status": "in_review", "since": 12, "rank": 3, "agent": "codex", "answered": false }));
        let ticket = crate::glacier_board::ticket(&json, 0, None).unwrap();
        assert_eq!((ticket["group"].as_str(), ticket["detail"].as_str()), (Some("needs"), Some("Ready for review · Codex")));
    }

    #[test]
    fn a_read_names_its_fields_as_the_page_writes_them() {
        let read: BoardRead = serde_json::from_str(r#"{"status":"done","pageSize":50,"pageAfter":"x","omitFinished":true,"since":4}"#).unwrap();
        assert_eq!((read.status.as_deref(), read.page_size, read.page_after.as_deref(), read.omit_finished, read.since), (Some("done"), Some(50), Some("x"), true, Some(4)));
        assert!(status_of("nope").is_none());
    }
}
