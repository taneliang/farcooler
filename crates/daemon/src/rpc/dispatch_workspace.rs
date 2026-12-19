//! The `workspace.*` and `workflow.*` methods.
//!
//! One link of `Rpc::dispatch`'s chain: it takes the arms for its family and
//! hands anything else back through `unclaimed`, for `dispatch` to try the next
//! link (ov-1995). It never awaits that link itself (ov-2012).

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{Empty, Request, request, result};
use uuid::Uuid;

use super::Rpc;
use crate::wire;

impl Rpc {
    pub(super) async fn dispatch_workspace(&self, req: Request, unclaimed: &mut Option<Request>) -> Result<result::Value> {
        let svc = &self.service;
        let scope = self.peer.scope;
        match req.method.as_str() {
            "workspace.set_workflow" | "workflow.enqueue" | "workflow.get" | "workflow.approve" | "workflow.cancel" | "workflow.resolve_cancellation" | "workflow.resolve" | "workflow.retry" | "workflow.hold" | "workflow.resume_ticket" | "workflow.set_red_main_fix" | "workflow.queue" | "workflow.leave" | "workflow.settle" | "workflow.track" | "workflow.move" | "workflow.start" | "workflow.send_back" | "workflow.set_model" | "workflow.close" | "workflow.reopen" | "workflow.landed" | "workflow.propose" | "workflow.drafts" | "workflow.review" => self.workflow_command(req).await,
            // Watch a running engine agent's terminal, read-only (ov-972). Addressed by workspace and
            // item, never by terminal id: the engine's pane is in a tmux server the daemon's inventory
            // does not list, so `terminal.write` and the rest cannot name it. This only attaches.
            "workflow.watch" => self.workflow_watch(req).await,
            "workflow.pause" | "workflow.resume" => {
                let workspace = Self::target(&req)?;
                self.engine_caller(workspace, &req.method)?;
                crate::engine_steering::authorize(svc, &self.peer, self.caller_pid, workspace).await?;
                let Some(request::Payload::WorkflowCommand(p)) = req.payload else { return Err(DomainError::NotFound) };
                let item = crate::watch_view::item_of(&p).ok_or(DomainError::NotFound)?;
                let id = crate::engine_steering::find(workspace, &item).ok_or(DomainError::NotFound)?;
                let paused = req.method == "workflow.pause";
                let op = if paused { crate::engine_steering::Control::Pause } else { crate::engine_steering::Control::Resume };
                crate::engine_steering::control(id, op).await?;
                self.watcher.announce_plan_changed(workspace, farcooler_store::models::Actor::Runner);
                Ok(result::Value::WorkflowReply(farcooler_protocol::v1::WorkflowReply { schema:1,
                    json:serde_json::json!({"item":item,"paused":paused}).to_string() }))
            }
            "workflow.cutover" => {
                use farcooler_protocol::workflow_cutover::{self, Cutover};
                if self.caller()? != crate::people::Person::Owner { return Err(DomainError::ScopeDenied { needed: "owner" }); }
                let Some(request::Payload::WorkflowCommand(p)) = req.payload else { return Err(DomainError::NotFound) };
                if p.schema != 1 { return Err(DomainError::NotFound); }
                let op = workflow_cutover::parse(&p.json).map_err(|_| DomainError::NotFound)?;
                // A live daemon has writers of its own: it may only inspect, or
                // drain and stop so that the next start can do the rest.
                let value = match &op {
                    Cutover::Prepare { attempt } => {
                        // A person, or the owner's orchestrator, pinned for recovery (ov-974).
                        let (admission, pinned) = crate::cutover_delegate::admit(svc, self.peer.clone(), self.session.clone(),
                            self.caller_pid, self.caller_pane.clone(), attempt).await?;
                        let held = crate::cutover_delegate::pin_and_hold(svc, &admission, pinned.as_ref(), attempt).await?;
                        let stop = self.stop.clone();
                        crate::cutover_admin::STOPPED_FOR_PREPARE.store(true, std::sync::atomic::Ordering::SeqCst);
                        tokio::spawn(async move {
                            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                            stop.notify_one();
                        });
                        held
                    }
                    Cutover::Inspect => Ok(crate::cutover_admin::inspect(svc.root_dir())),
                    _ => Err(crate::cutover_admin::Refused("run this op in the recovery daemon after restart".into())),
                }.map_err(|error| { tracing::warn!(%error, "workflow.cutover refused"); DomainError::OperationFailed })?;
                Ok(result::Value::WorkflowReply(farcooler_protocol::v1::WorkflowReply { schema: 1, json: value.to_string() }))
            }
            // Answer the question a running engine agent waits on in its terminal (ov-1580): the same people
            // who may pause it, and only claude's question box, never a trust or permission prompt.
            "workflow.answer" => {
                let workspace = Self::target(&req)?;
                self.engine_caller(workspace, &req.method)?;
                crate::engine_steering::authorize(svc, &self.peer, self.caller_pid, workspace).await?;
                let Some(request::Payload::WorkflowCommand(p)) = req.payload else { return Err(DomainError::NotFound) };
                let (item, answer) = crate::engine_question::ask_of(&p).ok_or(DomainError::InvalidArgument { what: "answer" })?;
                let (runtime, pane) = crate::watch_view::lookup(&workspace.to_string(), &item).ok_or(DomainError::NotFound)?;
                let on = crate::pane_runner::Pane { id: pane.pane_id, window: pane.window_id, terminal: pane.terminal_id, hold: None };
                crate::engine_question::reply(&runtime.panes(), &on, &item, &answer).await.map(result::Value::WorkflowReply)
            }
            "workspace.write_charter" => crate::survey_ops::write_charter(svc, req).await, // ov-519
            "workspace.charter" => crate::charter_read::handle(svc, &req), // ov-755
            "workspace.set_charter" => crate::charter_write::handle(svc, &self.peer, self.caller_pid, req).await, // ov-757

            // ---- workspaces ----
            //
            // Each arm reads its payload and hands it to `workspace_ops`,
            // which announces. A create targets its parent, the repository;
            // everything else targets the resource it changes.
            "workspace.list" => {
                let repository = req.target_resource_id.as_deref().map(|raw| {
                    wire::parse_id(raw).ok_or(DomainError::NotFound)
                });
                Ok(result::Value::WorkspaceList(crate::workspace_ops::list(
                    svc,
                    repository.transpose()?,
                    scope,
                )?))
            }

            "workspace.create" => {
                let repository = Self::target(&req)?;
                let p = match req.payload {
                    Some(request::Payload::WorkspaceCreate(p)) => p,
                    // An app from before the worktree rename, asking for a
                    // WORKTREE by this method's old name. Refused as the other
                    // retired names are, rather than as a malformed payload:
                    // what it needs is `worktree.create`.
                    Some(request::Payload::WorktreeCreate(_)) => {
                        return Err(DomainError::CapabilityUnsupported { needed: "a newer Far Cooler" });
                    }
                    _ => return Err(DomainError::InvalidArgument { what: "payload" }),
                };
                Ok(result::Value::Workspace(crate::workspace_ops::create(
                    svc,
                    &self.watcher,
                    repository,
                    &p,
                    scope,
                )?))
            }

            "workspace.rename" => {
                let id = Self::target(&req)?;
                let Some(request::Payload::WorkspaceRename(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::Workspace(crate::workspace_ops::rename(svc, &self.watcher, id, &p, scope, (&self.peer, self.caller_pid))?))
            }

            "workspace.set_prefix" => {
                let id = Self::target(&req)?;
                let Some(request::Payload::WorkspaceSetPrefix(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let caller = (&self.peer, self.caller_pid);
                Ok(result::Value::Workspace(crate::workspace_ops::set_prefix(svc, &self.watcher, id, &p, scope, caller)?))
            }

            "workspace.set_settings" => {
                let id = Self::target(&req)?;
                let Some(request::Payload::WorkspaceSetSettings(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let caller = (&self.peer, self.caller_pid);
                Ok(result::Value::Workspace(crate::workspace_ops::set_settings(svc, &self.watcher, id, &p, scope, caller).await?))
            }

            "workspace.check_in_holds" => {
                Ok(result::Value::CheckInHoldList(crate::workspace_ops::check_in_holds(svc, &self.peer, self.caller_pid).await?))
            }

            "workspace.check_in_resolve_hold" => {
                let Some(request::Payload::CheckInHoldResolve(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let token = Uuid::from_slice(&p.token).map_err(|_| DomainError::InvalidArgument { what: "token" })?;
                crate::workspace_ops::reconcile_check_in_hold(svc, &self.peer, self.caller_pid, token).await?;
                Ok(result::Value::Empty(Empty {}))
            }

            "workspace.check_in_show" => {
                let workspace = Self::target(&req)?;
                Ok(result::Value::CheckInStatus(crate::workspace_ops::check_in_status(svc, &self.watcher, workspace)?))
            }

            "workspace.check_in_enable" => {
                let workspace = Self::target(&req)?;
                let Some(request::Payload::CheckInEnable(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let task = Uuid::from_slice(&p.task_id).map_err(|_| DomainError::InvalidArgument { what: "task" })?;
                let expected_generation = if p.expected_generation.is_empty() { None } else {
                    Some(Uuid::from_slice(&p.expected_generation).map_err(|_| DomainError::InvalidArgument { what: "generation" })?)
                };
                let expected_occurrence = if p.expected_occurrence.is_empty() { None } else {
                    Some(Uuid::from_slice(&p.expected_occurrence).map_err(|_| DomainError::InvalidArgument { what: "occurrence" })?)
                };
                let selected = crate::workspace_ops::CheckInEnable { task, expected_generation, expected_occurrence, acknowledge_uncertain: p.acknowledge_uncertain };
                crate::workspace_ops::enable_check_in(svc, &self.watcher, &self.peer, self.caller_pid, workspace, selected).await?;
                Ok(result::Value::CheckInStatus(crate::workspace_ops::check_in_status(svc, &self.watcher, workspace)?))
            }

            "workspace.check_in_disable" => {
                let workspace = Self::target(&req)?;
                crate::workspace_ops::disable_check_in(svc, &self.watcher, &self.peer, self.caller_pid, workspace).await?;
                Ok(result::Value::CheckInStatus(crate::workspace_ops::check_in_status(svc, &self.watcher, workspace)?))
            }

            "workspace.delete" => {
                let id = Self::target(&req)?;
                Ok(result::Value::Empty(crate::workspace_ops::delete(svc, &self.watcher, id)?))
            }

            "workspace.start_orchestrator" => {
                let id = Self::target(&req)?;
                let Some(request::Payload::WorkspaceStartOrchestrator(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let caller = crate::caller_seat::caller_seat(svc, self.caller_pid).await;
                let terminal = crate::workspace_ops::start_orchestrator(svc, &self.watcher, id, &p, caller).await?;
                self.terminal_result(terminal).await
            }
            _ => super::unclaimed(req, unclaimed),
        }
    }
}
