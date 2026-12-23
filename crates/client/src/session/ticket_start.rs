//! Starting an agent on a ticket (ov-2033): what its page needs to offer it, and the start itself.
use super::{Session, SessionError, require, result, web_board::refused, wrong};
use crate::{glacier_ticket::startable, web_board, work_view::{self, Preset}};
use farcooler_protocol::{capability, v1::{self as pb, ErrorCode, TaskStatus, WorktreeState, request}};
use serde_json::{Value, json};
use uuid::Uuid;

/// How often a ticket revised under us is read again before its worktree is recorded.
const REVISIONS: usize = 3;

impl Session {
    /// What `glacier_ticket::page` needs to offer Start agent on `task`, or `None` where it isn't offered. The agents
    /// and the workflow are left unsaid when the runner can't say: the start itself is refused then, in its words.
    pub(super) async fn ticket_start(&self, task: &pb::Task) -> Result<Option<Value>, SessionError> {
        if !web_board::can_write(self.granted_scope()) || !self.can(capability::TERMINAL_TASK)
            || !startable(crate::tasks_json::status_word(task.status)) {
            return Ok(None);
        }
        let agents = async {
            if !self.can(capability::AGENTS_FOUND) { return Ok(None) }
            quietly(self.host().await).map(|host| host.map(|h| h.agents_found))
        };
        let (agents, workflow) = tokio::try_join!(agents, self.workflow_starts(task))?;
        Ok(Some(json!({ "agents": agents, "workflow": workflow })))
    }

    /// Whether the workspace `task` is on has a workflow that starts its agents. False from a runner that doesn't say.
    async fn workflow_starts(&self, task: &pb::Task) -> Result<bool, SessionError> {
        if !self.can(capability::WORKSTREAMS) { return Ok(false) }
        Ok(quietly(self.workspaces().await)?.into_iter().flatten()
            .any(|w| w.id == task.workspace_id && w.workflow_starts_agents == Some(true)))
    }

    /// Open an agent on `ticket`: in its worktree, or in one made and named for it and recorded on it. A queued ticket
    /// moves to In progress, as it does for a subagent. One that already has an agent running answers that agent, so
    /// a start pressed twice, or tried again after its answer was lost, opens one.
    pub(super) async fn start_on_ticket(&self, ticket: Uuid, preset: Preset) -> Result<Uuid, SessionError> {
        require(self.capabilities(), capability::TERMINAL_TASK, "terminal.create")?;
        if matches!(preset, Preset::Shell) {
            return Err(refused_as(ErrorCode::InvalidArgument, "command_preset"));
        }
        let (detail, terminals, trees) = tokio::try_join!(self.task_record(ticket), self.terminals(), self.worktrees())?;
        let task = detail.task.ok_or_else(|| refused(ErrorCode::NotFound))?;
        let (agent, tree) = web_board::destinations(&task, &terminals, &trees);
        let terminal = match agent {
            Some(running) => running,
            None => {
                // Asked before a worktree is made that nothing would work in.
                if self.workflow_starts(&task).await? {
                    return Err(refused_as(ErrorCode::ResourceConflict, "engine_dispatch"));
                }
                let tree = match tree {
                    Some(tree) => tree,
                    None => self.worktree_for(&task, &trees).await?,
                };
                self.open_on_ticket(tree, &task.key, preset).await?
            }
        };
        if matches!(TaskStatus::try_from(task.status), Ok(TaskStatus::Backlog | TaskStatus::Todo)) {
            let payload = request::Payload::TaskSetStatus(pb::TaskSetStatus {
                task_id: task.id.clone(), status: TaskStatus::InProgress as i32, actor: "user".into(),
            });
            // The agent runs whether or not its card could be moved, and the page shows where the card is.
            if let Err(e) = self.value("task.set_status", Some(ticket), Some(payload)).await {
                tracing::warn!(error = %e, "couldn't move a started ticket to In progress");
            }
        }
        Ok(terminal)
    }

    async fn open_on_ticket(&self, worktree: Uuid, key: &str, preset: Preset) -> Result<Uuid, SessionError> {
        let payload = request::Payload::TerminalCreate(pb::TerminalCreate {
            title: format!("{key} {}", preset.label()),
            command_preset: preset.command().into(),
            task_key: Some(key.into()),
            ..Default::default()
        });
        let required = vec![capability::TERMINAL_TASK.to_string()];
        match self.value_requiring("terminal.create", Some(worktree), Some(payload), required).await? {
            result::Value::Terminal(t) => id_of(&t.id),
            other => Err(wrong("terminal", &other)),
        }
    }

    /// A worktree named for `task`, recorded on it: the one an earlier start made, a branch an earlier one left, or new.
    async fn worktree_for(&self, task: &pb::Task, trees: &[pb::Worktree]) -> Result<Uuid, SessionError> {
        let name = work_view::ticket_worktree(&task.key, &task.title);
        let made = trees.iter().find(|t| {
            t.repository_id == task.repository_id && t.branch == name
                && matches!(WorktreeState::try_from(t.state), Ok(WorktreeState::Ready | WorktreeState::Active))
        });
        let tree = match made {
            Some(tree) => id_of(&tree.id)?,
            None => {
                let repository = id_of(&task.repository_id)?;
                let workspace = Uuid::from_slice(&task.workspace_id).ok();
                let make = |adopt| self.create_worktree_in(repository, &name, &name, "HEAD", "", adopt, workspace);
                let tree = match make(false).await {
                    // The branch has the ticket's key in its name: it is the ticket's own work, picked up again.
                    Err(SessionError::Refused { code, .. }) if code == ErrorCode::BranchExists as i32 => make(true).await?,
                    made => made?,
                };
                id_of(&tree.id)?
            }
        };
        self.record_worktree(task, tree).await?;
        Ok(tree)
    }

    /// Record `worktree` as `task`'s. `task.update` writes the whole row, so what goes back is what was read.
    async fn record_worktree(&self, task: &pb::Task, worktree: Uuid) -> Result<(), SessionError> {
        let ticket = id_of(&task.id)?;
        let mut task = task.clone();
        for tried in 1.. {
            let payload = request::Payload::TaskUpdate(pb::TaskUpdate {
                task_id: task.id.clone(),
                expected_version: task.resource_version,
                title: task.title,
                intent: task.intent,
                acceptance: task.acceptance,
                constraints: task.constraints,
                labels: task.labels,
                worktree_id: Some(bytes::Bytes::copy_from_slice(worktree.as_bytes())),
                actor: "user".into(),
            });
            match self.value("task.update", Some(ticket), Some(payload)).await {
                Err(SessionError::Refused { code, .. }) if code == ErrorCode::ResourceConflict as i32 && tried < REVISIONS => {}
                done => return done.map(|_| ()),
            }
            task = self.task_record(ticket).await?.task.ok_or_else(|| refused(ErrorCode::NotFound))?;
        }
        unreachable!("the loop ends by returning")
    }
}

/// `None` for a read the runner refused. A connection that ended is still an error.
fn quietly<T>(read: Result<T, SessionError>) -> Result<Option<T>, SessionError> {
    match read {
        Ok(value) => Ok(Some(value)),
        Err(e) if e.is_disconnect() => Err(e),
        Err(_) => Ok(None),
    }
}

fn id_of(bytes: &[u8]) -> Result<Uuid, SessionError> {
    Uuid::from_slice(bytes).map_err(|e| SessionError::Protocol(e.to_string()))
}

fn refused_as(code: ErrorCode, what: &str) -> SessionError {
    SessionError::Refused { code: code as i32, retryable: false, message: what.into(), what: what.into() }
}

#[cfg(all(test, feature = "native"))]
#[path = "ticket_start_tests.rs"]
mod tests;
