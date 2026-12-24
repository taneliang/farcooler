//! The command boundary: the local capabilities, the bounded inbox behind `CommandHandle`, and how the owner
//! answers each message.
use std::collections::BTreeSet;
use farcooler_store::workflow::Receipt;
use farcooler_workflow::*;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use tokio::sync::{mpsc, oneshot};
use super::{Admission, Error, Exec, Result, Runtime, now, publication_refusals, wire_commands};

/// Never serialized or accepted from a request body. Authority is local to one open.
pub struct Controller { pub(in crate::workflow_runtime) instance: Uuid }
pub struct DecisionSession { pub(in crate::workflow_runtime) instance: Uuid, pub(in crate::workflow_runtime) principal: String }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub id: String,
    pub workspace: String,
    pub expected_revision: u64,
    pub sequence: u64,
    pub command: Command,
}

/// Bounded mutation inbox and committed reads. Both paths recheck caller admission before use.
#[derive(Clone)]
pub struct CommandHandle {
    pub(in crate::workflow_runtime) send: mpsc::Sender<Inbox>,
    // Reads use the committed store without waiting for the effect owner or its git/cleanup work.
    pub(in crate::workflow_runtime) reader: Exec,
    /// What `workflow.get` last read, for every caller of every connection (ov-2162).
    pub(in crate::workflow_runtime) known: super::known_reads::KnownReads<(String, super::wire_commands::GetView), super::wire_history::WorkflowRead>,
}
pub(in crate::workflow_runtime) enum Authority { Controller(Uuid), Decision(Uuid, String) }
pub(in crate::workflow_runtime) enum Inbox {
    Apply(Authority, Box<Request>, i64, oneshot::Sender<Result<Receipt>>),
    State(String, oneshot::Sender<Result<Option<State>>>),
    Wire(Box<Admission>, Box<farcooler_protocol::workflow_commands::Action>, oneshot::Sender<Result<serde_json::Value>>),
    PublicationPreview(Box<Admission>, Box<farcooler_protocol::workflow_commands::Action>, oneshot::Sender<Result<std::collections::BTreeMap<String, String>>>),
    /// Bring cards under the engine with no run: (workspace, item, column).
    Track(Vec<(String, String, String)>, oneshot::Sender<Result<usize>>),
    /// Move a tracker-only ticket to a column: (workspace, item, column), as `MoveBy` says.
    MoveTicket(String, String, String, MoveBy, oneshot::Sender<Result<bool>>),
    Reconcile,
    /// `resolve_provision` as the wire's Resolve runs it, inside the loop, without an RPC admission (ov-1220).
    #[cfg(test)]
    Resolve(String, String, oneshot::Sender<Result<()>>),
}
impl Inbox {
    pub(in crate::workflow_runtime) fn is_read_only(&self) -> bool {
        matches!(self, Self::State(..) | Self::PublicationPreview(..))
            || matches!(self, Self::Wire(_, action, _) if matches!(**action, farcooler_protocol::workflow_commands::Action::Get))
    }
}
/// Who moves a ticket, for its card's history, and whether they still may when the engine takes the move: asked
/// in the inbox, with no await before the write (R-111, L8). A move the daemon makes for itself always may.
pub struct MoveBy { pub actor: farcooler_store::models::Actor, pub still: Box<dyn FnOnce() -> bool + Send> }
impl MoveBy {
    /// The daemon's own move (a draft's card closed): the runner's, with nobody to recheck.
    pub fn runner() -> Self { Self { actor: farcooler_store::models::Actor::Runner, still: Box::new(|| true) } }
}
impl CommandHandle {
    pub(crate) fn is_closed(&self) -> bool { self.send.is_closed() }
    pub async fn submit(&self, controller: &Controller, request: Request, now_ms: i64) -> Result<Receipt> {
        self.apply(Authority::Controller(controller.instance), request, now_ms).await
    }
    pub async fn decide(&self, session: &DecisionSession, request: Request, now_ms: i64) -> Result<Receipt> {
        self.apply(Authority::Decision(session.instance, session.principal.clone()), request, now_ms).await
    }
    async fn apply(&self, authority: Authority, request: Request, now_ms: i64) -> Result<Receipt> {
        let (send, receive) = oneshot::channel();
        self.send.send(Inbox::Apply(authority, Box::new(request), now_ms, send)).await
            .map_err(|_| Error::Refused("runtime inbox closed"))?;
        receive.await.map_err(|_| Error::Refused("runtime reply closed"))?
    }
    pub async fn state(&self, workspace: &str) -> Result<Option<State>> {
        let (send, receive) = oneshot::channel();
        self.send.send(Inbox::State(workspace.into(), send)).await
            .map_err(|_| Error::Refused("runtime inbox closed"))?;
        receive.await.map_err(|_| Error::Refused("runtime reply closed"))?
    }
    /// Move a tracker-only ticket to `column` on the orchestrator's say. False when the item is not a ticket
    /// at rest (a run owns it), so the caller can say so.
    pub async fn move_ticket(&self, workspace: &str, item: &str, column: &str, by: MoveBy) -> Result<bool> {
        let (send, receive) = oneshot::channel();
        self.send.send(Inbox::MoveTicket(workspace.into(), item.into(), column.into(), by, send)).await
            .map_err(|_| Error::Refused("runtime inbox closed"))?;
        receive.await.map_err(|_| Error::Refused("runtime reply closed"))?
    }
    /// Bring cards under the engine as tracker-only tickets, each in the column it is in. Returns how many were taken.
    pub async fn track(&self, tickets: Vec<(String, String, String)>) -> Result<usize> {
        let (send, receive) = oneshot::channel();
        self.send.send(Inbox::Track(tickets, send)).await.map_err(|_| Error::Refused("runtime inbox closed"))?;
        receive.await.map_err(|_| Error::Refused("runtime reply closed"))?
    }
    /// Trusted runner signals that a delayed local receipt is available; never supplies a result.
    pub async fn reconcile(&self) -> Result<()> {
        self.send.send(Inbox::Reconcile).await.map_err(|_| Error::Refused("runtime inbox closed"))
    }
}
impl Runtime {
    pub(in crate::workflow_runtime) async fn receive(&self, message: Inbox) {
        // The orchestrator's word may have written the receipt an Uncertain effect waits on: look at once (ov-1301).
        if !message.is_read_only() { self.recovery.wake(); }
        match message {
            Inbox::Apply(authority, request, time, reply) => {
                let request = *request;
                let result = match authority {
                    Authority::Controller(instance) => self.submit(&Controller { instance }, request, time).await,
                    Authority::Decision(instance, principal) =>
                        self.decide(&DecisionSession { instance, principal }, request, time),
                };
                // A dropped caller never rolls back an accepted durable command.
                let _ = reply.send(result);
            }
            Inbox::State(workspace, reply) => { let _ = reply.send(self.execution_state(&workspace)); }
            #[cfg(test)]
            Inbox::Resolve(workspace, item, reply) => {
                let _ = reply.send(self.resolve_provision(&self.controller(), &workspace, &item).await);
            }
            Inbox::PublicationPreview(admission, action, reply) => {
                let result = admission.recheck().and_then(|()| admission.permits(&action)).map_err(Error::Domain)
                    .and_then(|()| self.publication_preview(&admission.workspace(), &admission.principal(), &action));
                let _ = reply.send(result);
            }
            Inbox::Wire(admission, action, reply) => {
                let result = async {
                    admission.recheck().and_then(|()| admission.permits(&action))
                        .map_err(|_| Error::Refused(publication_refusals::AUTHORITY_CHANGED))?;
                    self.validate_wire_publication(&admission.workspace(), &admission.principal(), &action).await?;
                    let tree = self.prepare_start(&admission.workspace(), &admission.principal(), &action).await?;
                    let close_verified = self.verify_close(&admission.workspace(), &admission.principal(), &action).await?;
                    let queue_check = self.wire_queue_check(&admission.workspace(), &admission.principal(), &action).await?;
                    // The remote is read before anything is written: a commit it does not hold lands nothing.
                    // It is the last await, so the recheck below sees any authority lost while it was pending.
                    // A Failed run moved to done closes as landed (ov-1958), so its commit is read for the same way.
                    let (landed_refusal, landed) = match &*action {
                        farcooler_protocol::workflow_commands::Action::Landed { item, run, pin, sha, .. } =>
                            (self.landed_check(&admission.workspace(), item, run, pin, sha).await?, None),
                        farcooler_protocol::workflow_commands::Action::Move { item, run, pin, to, .. } =>
                            match self.move_landed_sha(&admission.workspace(), item, run, pin, to)? {
                                Some(sha) => match self.landed_check(&admission.workspace(), item, run, pin, &sha).await? {
                                    Some(why) => (Some(why), None),
                                    None => (None, Some(sha)),
                                },
                                None => (None, None),
                            },
                        _ => (None, None),
                    };
                    // No await separates final retained authority recheck from receipt/transaction.
                    admission.recheck().and_then(|()| admission.permits(&action))
                        .map_err(|_| Error::Refused(publication_refusals::AUTHORITY_CHANGED))?;
                    let deciders = admission.deciders().map_err(|_| Error::Refused(publication_refusals::AUTHORITY_CHANGED))?;
                    let queue_hold = if let farcooler_protocol::workflow_commands::Action::Queue { item, .. } = &*action {
                        self.apply_queue_check(&admission.workspace(), item, queue_check, now())?
                    } else { None };
                    let get = matches!(*action, farcooler_protocol::workflow_commands::Action::Get);
                    let mut result = if let farcooler_protocol::workflow_commands::Action::Settle { mutation, item, run, pin, landed } = &*action {
                        self.settle_wire(&admission.workspace(), item, run, pin, *landed, mutation.epoch).await?
                    } else if let Some(why) = landed_refusal {
                        serde_json::json!({ "schema": 1, "receipt": { "result": { "Err": why } } })
                    } else if let farcooler_protocol::workflow_commands::Action::Resolve { mutation, item, run, pin } = &*action {
                        self.resolve_wire(&admission.workspace(), item, run, pin, mutation.epoch).await?
                    } else {
                        self.wire_command_with(&admission.workspace(), &admission.principal(), &deciders, Some(&admission.actor()), *action, wire_commands::Prepared { tree, close_verified, queue_hold, landed })?
                    };
                    if get {
                        let epoch = result.pointer("/state/epoch").and_then(|v| v.as_u64()).unwrap_or(1);
                        result["context"] = admission.context(epoch);
                        // A gate's settings can carry secrets the owner set (`--gate-env`): theirs alone (R-111, M1).
                        if !admission.is_owner() { wire_commands::hide_environment(&mut result); }
                    }
                    Ok(result)
                }.await;
                let _ = reply.send(result);
            }
            Inbox::Track(tickets, reply) => { let _ = reply.send(self.track_tickets(&tickets)); }
            Inbox::MoveTicket(workspace, item, column, MoveBy { actor, still }, reply) => {
                let result = if still() { self.move_ticket_now(&workspace, &item, &column, actor) }
                    else { Err(Error::Refused("ticket mover authority changed")) };
                let _ = reply.send(result);
            }
            Inbox::Reconcile => {}
        }
    }
    fn move_ticket_now(&self, workspace: &str, item: &str, column: &str, by: farcooler_store::models::Actor) -> Result<bool> {
        let Some(state) = self.state(workspace)? else { return Ok(false) };
        if !state.items.get(item).is_some_and(|i| i.definition.is_ticket()) { return Ok(false); }
        let sequence = state.source_sequences.get("runtime").copied().unwrap_or(0) + 1;
        let receipt = self.apply_by(Request { id: format!("runtime:{}", Uuid::now_v7()), workspace: workspace.into(),
            expected_revision: state.revision, sequence, command: Command::Move { item: item.into(), to: column.into() } },
            "runtime", Grant::Controller, now(), Some(&by))?;
        // Moving a card to the column it is in changes nothing, and that is not a failure.
        Ok(receipt.result.is_ok() || receipt.result == Err(Refusal::Invalid))
    }
    /// A card the engine refuses (a live worker or landing owns it) stays out and is not an error.
    pub(in crate::workflow_runtime) fn track_tickets(&self, tickets: &[(String, String, String)]) -> Result<usize> {
        let mut taken = 0;
        for (workspace, item, column) in tickets {
            let Some(definition) = Definition::ticket_at(column) else { continue };
            let policy_pin = self.store.workflow_ticket_bundle(&definition)?;
            let Ok(Some(state)) = self.state(workspace).map(|s| Some(s.unwrap_or_else(|| State::empty(workspace.clone(), 1)))) else { continue };
            let sequence = state.source_sequences.get("runtime").copied().unwrap_or(0) + 1;
            let receipt = self.apply(Request { id: format!("track:{}", Uuid::now_v7()), workspace: workspace.clone(),
                expected_revision: state.revision, sequence, command: Command::Enqueue { item: item.clone(),
                    initial_candidate: Some(definition.pin()), definition, policy_pin,
                    resource: Exec::item_resource(workspace, item), dependencies: BTreeSet::new() } },
                "runtime", Grant::Controller, now());
            if receipt.is_ok_and(|r| r.result.is_ok()) { taken += 1; }
        }
        Ok(taken)
    }
}
