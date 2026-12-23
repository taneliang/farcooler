//! The browser board, over the existing scoped task and read-state calls.
use super::{Session, SessionError, board_reads::MarkRead, require};
use crate::ticket_keys::Index;
use crate::web_board::{self, Intent};
use farcooler_protocol::{capability, v1::{self as pb, ErrorCode, request, result}};
use serde_json::Value;
use uuid::Uuid;

impl Session {
    pub async fn web_board(&self, workspace: Uuid, repository: Uuid) -> Result<Value, SessionError> {
        require(self.capabilities(), capability::WORKSTREAMS, "task.list")?;
        let board = self.tasks(repository, Some(workspace)).await?;
        Ok(web_board::board(&board, self.granted_scope()))
    }

    /// Every ticket on every board here, by key (ov-1613). A board that can't
    /// be read is left out; the error stands only when none could be.
    pub async fn web_ticket_index(&self) -> Result<Index, SessionError> {
        require(self.capabilities(), capability::WORKSTREAMS, "task.list")?;
        let mut boards = Vec::new();
        let mut refusal = None;
        for workspace in self.workspaces().await? {
            let (Ok(id), Ok(repository)) =
                (Uuid::from_slice(&workspace.id), Uuid::from_slice(&workspace.repository_id))
            else {
                continue;
            };
            match self.tasks(repository, Some(id)).await {
                Ok(board) => boards.push((id.to_string(), board)),
                Err(e) => refusal = Some(e),
            }
        }
        match refusal {
            Some(e) if boards.is_empty() => Err(e),
            _ => Ok(Index::from_boards(boards)),
        }
    }

    /// The ticket a link names by `key`, or by one it used to have (ov-1885):
    /// `{id, key, workspace}`, or null when no one ticket has it. Where very
    /// old boards share a key, a link holds the ticket's UUID instead.
    pub async fn web_ticket_by_key(&self, key: &str) -> Result<Value, SessionError> {
        require(self.capabilities(), capability::TASKS, "task.get_by_key")?;
        // No repository: a key is one ticket's on the whole runner.
        let payload = request::Payload::TaskGetByKey(pb::TaskGetByKeyRequest { repository_id: Default::default(), key: key.into() });
        let found = match self.value("task.get_by_key", None, Some(payload)).await? {
            result::Value::TaskList(list) => list.items,
            other => return Err(super::wrong("task_list", &other)),
        };
        let [task] = found.as_slice() else { return Ok(Value::Null) };
        let id = |bytes: &[u8]| Uuid::from_slice(bytes).ok().map(|id| id.to_string());
        Ok(serde_json::json!({"id": id(&task.id), "key": task.key, "workspace": id(&task.workspace_id)}))
    }

    pub async fn web_ticket(&self, workspace: Uuid, id: Uuid) -> Result<Value, SessionError> {
        let (detail, terminals, trees) = tokio::try_join!(
            self.task_record(id), self.terminals(), self.worktrees(),
        )?;
        let task = on_board(&detail, workspace)?;
        let value = crate::tasks_json::task_json(task, super::now_millis());
        let destinations = web_board::destinations(task, &terminals, &trees);
        let mut ticket = web_board::ticket(&value, self.granted_scope(), self.can(capability::BOARD_READS),
            destinations);
        ticket["review"] = crate::web_review::links(self.granted_scope(), destinations.1.is_some(),
            self.can(capability::WORKTREE_FILES), self.can(capability::CHANGES));
        Ok(ticket)
    }

    pub async fn web_board_intent(&self, workspace: Uuid, intent: Intent) -> Result<(), SessionError> {
        if !web_board::can_write(self.granted_scope()) {
            return Err(refused(ErrorCode::ScopeDenied));
        }
        let Intent::Mark { task, through } = intent;
        let raise = match task {
            Some(task) => MarkRead { opened: vec![(task, through)], floor_ms: None },
            None => MarkRead { opened: vec![], floor_ms: Some(through) },
        };
        self.mark_read(workspace, raise).await?;
        Ok(())
    }
}

pub(super) fn refused(code: ErrorCode) -> SessionError {
    SessionError::Refused { code: code as i32, retryable: false, message: String::new(), what: String::new() }
}

pub(super) fn on_board(detail: &pb::TaskDetail, workspace: Uuid) -> Result<&pb::Task, SessionError> {
    detail.task.as_ref().filter(|task| task.workspace_id.as_ref() == workspace.as_bytes())
        .ok_or_else(|| refused(ErrorCode::NotFound))
}

#[cfg(all(test, feature = "native"))]
#[path = "web_board_ticket_tests.rs"]
mod tests;
