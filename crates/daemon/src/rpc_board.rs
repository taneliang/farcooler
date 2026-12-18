//! The board's routes are `task.*` except `task.create` and `task.move`,
//! plus `workspace.mark_read`, whose read state is the board's.
//! Task creation has its own dispatcher for themed and unthemed cards.
//!
//! Out of `rpc.rs` so the dispatch table there stays inside its size budget.
//! `Rpc::dispatch` names every route here in one arm, so its own coverage
//! test (`every_method_is_dispatched_and_every_dispatched_route_is_a_method`)
//! still reads each name out of that file; this match is the other half.

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{self as pb, Request, request, result};
use farcooler_store::models::Actor;

use crate::service::Service;
use crate::watch::Watcher;

/// One board route, as `Rpc::dispatch` hands it over.
///
/// `peer` says whose read state a board read carries and a mark raises
/// (ov-740, `people::reader_of`); on the local socket, a read from a pane
/// carries its person's, a rep's its member's (`caller_person`, ov-744,
/// ov-747), walked once per connection (`caller_pane`). `stepped` is the
/// request's verified step-up, if it carried one (`step_up::OPTIONAL`).
pub(crate) async fn dispatch(
    svc: &Service,
    watcher: &Watcher,
    peer: &farcooler_transport::Peer,
    (caller_pid, caller_pane, stepped): (Option<i32>, &std::sync::OnceLock<uuid::Uuid>, Option<&crate::step_up::Stepped>),
    req: Request,
) -> Result<result::Value> {
    match req.method.as_str() {
        "task.list" => {
            let Some(request::Payload::TaskList(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            let person = crate::caller_person::caller_person(svc, peer, caller_pid, caller_pane)?; // a pane's is its person's (ov-747)
            // The summary form and `since` are their own read (ov-1763).
            let list = if p.summary || p.since.is_some() { crate::rpc_task_summaries::list } else { crate::task_ops::list };
            Ok(result::Value::TaskList(list(svc, &p, &person)?))
        }

        "task.get" => {
            let Some(request::Payload::TaskGet(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            Ok(result::Value::TaskDetail(crate::task_ops::get(svc, &p)?))
        }

        "task.get_by_key" => {
            let Some(request::Payload::TaskGetByKey(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            Ok(result::Value::TaskList(crate::task_ops::get_by_key(svc, &p)?))
        }

        "task.search" => {
            let Some(request::Payload::TaskSearch(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            Ok(result::Value::TaskNoteHitList(crate::task_ops::search(svc, &p)?))
        }

        "task.notes" => {
            let Some(request::Payload::TaskNotes(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            Ok(result::Value::TaskNotesPage(crate::task_ops::notes(svc, &p)?))
        }

        "task.update" => {
            let Some(request::Payload::TaskUpdate(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            Ok(result::Value::Task(crate::task_ops::update(svc, watcher, &p)?))
        }

        "task.set_status" => {
            let Some(request::Payload::TaskSetStatus(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            // Every stop for a person names its reason, who decides, and the choices (ov-1977).
            if let (Ok(id), Some(to)) = (crate::task_ops::required_id(&p.task_id), crate::task_ops::status_from_wire(p.status)) {
                farcooler_store::wait_line::refuse_without(&svc.store, id, to)?;
            }
            // A person's hand never moves a card; an agent's does, through the engine, when the card is a
            // tracker-only ticket (ov-951). Anything else falls through to the store, which refuses an owned card.
            if let Ok(id) = crate::task_ops::required_id(&p.task_id)
                && svc.store.task_is_engine_owned(id)?
            {
                svc.store.refuse_run_write(id)?;
                let seat = crate::caller_seat::caller_seat(svc, caller_pid).await;
                let person = crate::caller_person::caller_person(svc, peer, caller_pid, caller_pane)?;
                if let Some(task) = crate::ticket_moves::move_through_engine(svc, seat, &person, id, &p).await? {
                    return Ok(result::Value::Task(task));
                }
            }
            Ok(result::Value::Task(crate::task_ops::set_status(svc, watcher, &p)?))
        }

        "task.reorder" => {
            use pb::task_reorder::Placement;
            use crate::task_ops::{actor_from_wire, required_id};
            let Some(request::Payload::TaskReorder(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            let (anchor, after) = match p.placement {
                Some(Placement::Before(id)) => (required_id(&id)?, false),
                Some(Placement::After(id)) => (required_id(&id)?, true),
                None => return Err(DomainError::InvalidArgument { what: "placement" }),
            };
            let actor = actor_from_wire(&p.actor)?;
            let id = required_id(&p.task_id)?;
            if svc.store.reorder_task(id, anchor, after)? {
                let task = svc.store.get_task(id)?;
                watcher.announce_task_changed(&task, None, actor);
                watcher.announce_plan_changed(task.workspace_id, actor);
                if let Some(handle) = svc.workflow_handle() { let _ = handle.reconcile().await; }
            }
            Ok(result::Value::Empty(pb::Empty {}))
        }

        "task.note" => {
            let Some(request::Payload::TaskNoteAppend(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            // Only an answer claiming `user` needs its caller's seat (ov-630).
            // And where a person's was said, which only the app or the owner's phone grants with (ov-974).
            let (seat, said_from) = if p.kind == pb::TaskNoteKind::Answer as i32 && matches!(crate::task_ops::actor_from_wire(&p.actor), Ok(Actor::User)) {
                (crate::caller_seat::caller_seat(svc, caller_pid).await, crate::cutover_grant::said_from(svc, peer, caller_pid, stepped))
            } else {
                (crate::caller_seat::Seat::Person, "cli")
            };
            // A grant signed with a key that can't say the owner was there (a
            // phone trusted on the walk alone, or the app's key from something
            // that isn't the app) is refused outright, so the phone says what
            // to do rather than sending an answer that grants nothing (B1).
            if stepped.is_some() && said_from == "cli" && crate::cutover_grant::is_grant(&p.body) {
                tracing::warn!("refused: a signed cutover grant from a key nobody vouched for");
                return Err(DomainError::Conflict { what: "key_unvouched" });
            }
            Ok(result::Value::TaskNote(crate::task_ops::note_from(svc, watcher, &p, seat, said_from)?))
        }

        "task.block" => {
            let Some(request::Payload::TaskBlockSet(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            Ok(result::Value::TaskBlockList(crate::task_ops::block(
                svc,
                watcher,
                &p,
            )?))
        }

        "task.set_wait" => {
            let Some(request::Payload::TaskSetWait(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            Ok(result::Value::Task(crate::task_starts::set_wait(svc, watcher, &p)?))
        }

        "task.set_line" => {
            let Some(request::Payload::TaskSetLine(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            let tasks = crate::task_starts::set_line(svc, watcher, &p)?;
            if !p.task_ids.is_empty() && let Some(handle) = svc.workflow_handle() { let _ = handle.reconcile().await; }
            Ok(result::Value::TaskList(tasks))
        }

        "task.worker" => {
            let Some(request::Payload::TaskWorkerSet(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            let pane = crate::task_starts::orchestrator_pane(svc, &p).await;
            Ok(result::Value::Task(crate::task_starts::worker(svc, watcher, &p, pane)?))
        }
        "workspace.mark_read" => {
            let Some(request::Payload::WorkspaceMarkRead(p)) = req.payload else {
                return Err(DomainError::InvalidArgument { what: "payload" });
            };
            let person = crate::caller_person::caller_person(svc, peer, caller_pid, caller_pane)?; // and its marks (ov-747)
            Ok(result::Value::BoardReads(crate::board_reads_ops::mark_read(svc, watcher, &p, &person)?))
        }
        other => {
            tracing::error!(method = %other, "a board route with no handler");
            Err(DomainError::NotFound)
        }
    }
}

#[cfg(test)]
mod tests {
    use farcooler_protocol::method::Method;

    /// Every board route `Rpc::dispatch` hands here has an arm here: a route
    /// named there and missing here would answer NOT_FOUND on every runner,
    /// and the compiler can't see it.
    #[test]
    fn every_board_route_has_an_arm() {
        let source = include_str!("rpc_board.rs");
        let routes = Method::ALL
            .iter()
            .map(|m| m.name())
            .filter(|m| {
                (m.starts_with("task.") && !matches!(*m, "task.create" | "task.move"))
                    || *m == "workspace.mark_read"
            });
        let mut seen = 0;
        for route in routes {
            assert!(source.contains(&format!("\"{route}\" => {{")), "no arm for {route}");
            seen += 1;
        }
        assert_eq!(seen, 14, "the board's routes");
    }
}

#[cfg(test)]
mod refusal_tests {
    use super::*;
    use farcooler_workflow::{Command, Definition, Grant, Input};

    #[tokio::test]
    async fn run_owned_status_is_refused_before_any_tmux_caller_lookup() {
        let (_dir, svc, repo) = crate::test_support::fixture().await;
        let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
        let card = svc.store.create_task(workspace, "engine run", Actor::Manager).unwrap();
        let definition = Definition::tracker("owner");
        let receipt = svc.store.workflow_apply(&Input { schema:1, id:"enqueue".into(), workspace:workspace.to_string(),
            expected_revision:0, epoch:1, source:"test".into(), source_sequence:1, now_ms:1, grant:Grant::Controller,
            landing_holds: Default::default(), busy_resources:Default::default(), command:Command::Enqueue { item:card.key, policy_pin:definition.pin(),
                resource:"run".into(), dependencies:Default::default(), initial_candidate:Some(definition.pin()), definition } }).unwrap();
        assert!(receipt.result.is_ok());
        let watcher = Watcher::new(svc.clone());
        let before = svc.tmux.calls_total();
        let peer = farcooler_transport::Peer { client_id:None, scope:pb::Scope::Control };
        let req = Request { method:"task.set_status".into(), payload:Some(request::Payload::TaskSetStatus(pb::TaskSetStatus {
            task_id:card.id.as_bytes().to_vec().into(), status:pb::TaskStatus::Done as i32, actor:"manager".into() })), ..Default::default() };
        let result = tokio::time::timeout(std::time::Duration::from_millis(250), dispatch(&svc, &watcher, &peer,
            (Some(std::process::id() as i32), &std::sync::OnceLock::new(), None), req)).await.expect("refusal never waits on tmux");
        assert!(matches!(result, Err(DomainError::Conflict { what:"engine_owned" })), "{result:?}");
        assert_eq!(svc.tmux.calls_total(), before, "no caller-seat lookup for an impossible write");
    }
}
