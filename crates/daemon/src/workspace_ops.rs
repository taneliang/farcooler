//! Workspace operations, one function per RPC method.
//!
//! Separate from `rpc.rs` so the dispatch table stays a table, and from
//! `farcooler_store::workspaces` so the wire shapes stay out of the store.
//! The rules themselves (a prefix unique on the runner, Main never deleted,
//! a claim that sticks, one live orchestrator) are the store's; this file
//! reads requests, calls it, and says what changed.
//!
//! **Every mutation announces `fleet_changed`.** A workspace, its worktrees
//! and its terminals are what a sidebar draws, and a change nobody announces
//! leaves every other client drawing the old one. `task.move` also announces
//! `task_changed` per task that moved, naming both boards.
//!
//! **Every id here is a WORKSPACE id where the store asks for one.**
//! `Store::create_task` and `Store::next_task_key` take a bare `Uuid` that
//! means a workspace; a repository id handed to either type-checks and fails
//! as `NotFound`.

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{self as pb, Scope};
use farcooler_store::landing::LandingPatch;
use farcooler_store::member_roles::NewPeopleEvent;
use farcooler_transport::Peer;
use farcooler_store::models::Workspace;
use uuid::Uuid;

use crate::service::Service;
use crate::task_ops::{actor_from_wire, required_id};
use crate::watch::Watcher;
use crate::wire;

/// One workspace as the wire carries it, with its live orchestrator
/// (`Service::live_orchestrator`: a lost one isn't named).
fn pb_workspace(svc: &Service, workspace: &Workspace, scope: Scope) -> Result<pb::Workspace> {
    let orchestrator = svc.live_orchestrator(workspace.id)?.map(|t| t.id);
    let mut out = wire::workspace(workspace, orchestrator, &svc.workspace_home(workspace.id), scope);
    // How it lands (ov-313): from its own table, and the last read's refusal.
    let landing = svc.store.get_landing(workspace.id)?;
    out.landing = landing.mode.map(|m| crate::landing_read::to_wire_mode(m) as i32);
    out.base = landing.base.clone();
    out.pr_max_lines = landing.budget_lines;
    out.pr_cost_line = Some(landing.pr_cost_line);
    out.pr_nudge = Some(landing.pr_nudge);
    out.pr_nudge_hours = Some(landing.nudge_after_hours());
    out.direct_refused = crate::landing_read::refusal(workspace.id, landing.mode, landing.base.as_deref());
    // Who leads it (R-49, ov-494): a member, or the owner.
    let lead = svc.store.workspace_lead(workspace.id)?;
    out.lead_name = Some(match &lead {
        Some(handle) => svc.store.member(handle).map(|m| m.name).unwrap_or_default(),
        None => String::new(),
    });
    out.lead = Some(lead.unwrap_or_default());
    // Left unsaid when it can't be read, as an older runner leaves it: the list still answers.
    out.workflow_starts_agents = svc.store.workflow_configuration(&workspace.id.to_string()).ok().map(|published| published.is_some());
    Ok(out)
}

/// The version a caller read, or the one there now when it named none.
fn version(svc: &Service, id: Uuid, expected: Option<u64>) -> Result<u64> {
    match expected {
        Some(version) => Ok(version),
        None => Ok(svc.store.get_workspace(id)?.resource_version),
    }
}

/// `workspace.list`: the workspaces in one repository, Main first, or every
/// workspace on the runner when no repository is named.
pub fn list(svc: &Service, repository: Option<Uuid>, scope: Scope) -> Result<pb::WorkspaceList> {
    if let Some(repository) = repository {
        // So a repository that isn't there is `NotFound`, not an empty list.
        svc.store.get_repository(repository)?;
    }
    let items = svc
        .store
        .list_workspaces(repository)?
        .iter()
        .map(|w| pb_workspace(svc, w, scope))
        .collect::<Result<Vec<_>>>()?;
    Ok(pb::WorkspaceList { items })
}

/// `workspace.create`: a new workspace in `repository`, after the others.
///
/// Its home is made here, with a charter copied from Main's when Main has
/// one. A home that can't be made doesn't undo the workspace: it's logged,
/// and the daemon's next start makes it (`prepare_workspace_homes`).
pub fn create(
    svc: &Service,
    watcher: &Watcher,
    repository: Uuid,
    req: &pb::WorkspaceCreate,
    scope: Scope,
) -> Result<pb::Workspace> {
    let workspace = svc.store.create_workspace(repository, &req.name, &req.task_prefix)?;
    if let Err(e) = svc.ensure_workspace_home(&workspace) {
        tracing::warn!(workspace = %workspace.id, error = %e, "could not make a new workspace's home");
    }
    watcher.announce_fleet_changed();
    pb_workspace(svc, &workspace, scope)
}

/// Who called, for the people log: their device and their process
/// (`caller_person::log_actor`).
pub type Caller<'a> = (&'a Peer, Option<i32>);

/// The local socket with no process to walk: the owner, for tests that call
/// an op straight.
#[cfg(test)]
pub(crate) const LOCAL: Caller<'static> = (&Peer { client_id: None, scope: Scope::HostAdmin }, None);

/// Add a workspace change already made to the people log (ov-784), as
/// `caller`'s person's, about `handle` (empty for nobody). A line that
/// can't be written is logged, and isn't the change failing.
fn log_change(svc: &Service, caller: Caller, workspace: Uuid, handle: &str, kind: &str, detail: serde_json::Value) {
    let (peer, pid) = caller;
    let written = crate::caller_person::log_actor(svc, peer, pid).and_then(|actor| {
        let event = NewPeopleEvent { actor: &actor, handle, workspace: Some(workspace), kind, detail: &detail };
        svc.store.record_people_event(event)
    });
    if let Err(e) = written {
        tracing::warn!(%workspace, kind, error = %e.what(), "a workspace change wasn't logged");
    }
}

/// `workspace.rename`. A new name goes to the people log (ov-784): a
/// Maintainer renames, and the team sees who did.
pub fn rename(
    svc: &Service,
    watcher: &Watcher,
    id: Uuid,
    req: &pb::WorkspaceRename,
    scope: Scope,
    caller: Caller,
) -> Result<pb::Workspace> {
    let expected = version(svc, id, req.expected_version)?;
    let was = svc.store.get_workspace(id)?.name;
    let workspace = svc.store.rename_workspace(id, expected, &req.name)?;
    if workspace.name != was {
        log_change(svc, caller, id, "", "rename", serde_json::json!({ "from": was, "to": workspace.name }));
    }
    watcher.announce_fleet_changed();
    // The glance names the board (ov-310 review L3).
    watcher.schedule_count_notice();
    pb_workspace(svc, &workspace, scope)
}

/// `workspace.set_prefix`. Keys already issued keep resolving. A new prefix
/// goes to the people log, as a new name does (ov-784).
pub fn set_prefix(
    svc: &Service,
    watcher: &Watcher,
    id: Uuid,
    req: &pb::WorkspaceSetPrefix,
    scope: Scope,
    caller: Caller,
) -> Result<pb::Workspace> {
    let expected = version(svc, id, req.expected_version)?;
    let was = svc.store.get_workspace(id)?.task_prefix;
    let workspace = svc.store.set_workspace_prefix(id, expected, &req.task_prefix)?;
    if workspace.task_prefix != was {
        log_change(svc, caller, id, "", "prefix", serde_json::json!({ "from": was, "to": workspace.task_prefix }));
    }
    watcher.announce_fleet_changed();
    pb_workspace(svc, &workspace, scope)
}

/// `workspace.set_settings`: each switch present is set, each absent is left
/// alone. One that names no switch is refused (`settings`) rather than read
/// as a no-op, so a client that meant to change something hears it didn't.
///
/// A new lead starts the workspace's orchestrator afresh on their Claude
/// login (`Service::set_lead`, ov-585). A lead whose login can't be launched
/// is refused before anything is written. A restart that fails once the lead
/// is written is no refusal: the answer is the workspace as written, with
/// `orchestrator_not_restarted` saying why. A lead handed on goes to the
/// people log, about the new lead, empty for the owner (ov-784).
pub async fn set_settings(
    svc: &Service,
    watcher: &Watcher,
    id: Uuid,
    req: &pb::WorkspaceSetSettings,
    scope: Scope,
    caller: Caller<'_>,
) -> Result<pb::Workspace> {
    let landing = LandingPatch {
        mode: req.landing.map(|raw| crate::landing_read::from_wire_mode(raw).ok_or(DomainError::InvalidArgument { what: "landing" })).transpose()?,
        base: req.base.clone(),
        budget_lines: req.pr_max_lines,
        pr_cost_line: req.pr_cost_line,
        pr_nudge: req.pr_nudge,
        pr_nudge_hours: req.pr_nudge_hours,
    };
    if req.wake_on_answer.is_none() && landing.is_empty() && req.lead.is_none() {
        return Err(DomainError::InvalidArgument { what: "settings" });
    }
    // The lead (R-49, ov-494) is a runner admin's to hand on, and lives in
    // its own table: no version of the workspace's moves with it. Checked
    // here, before anything is written, and written last, after every other
    // setting has been taken: a refusal anywhere leaves the lead as it was,
    // and a refused lead leaves every other setting as it was.
    // The workspace's orchestrator lock is held from that check to the
    // restart that follows the write (ov-585).
    let lead = req.lead.as_deref().map(str::trim).map(|l| Some(l).filter(|h| !h.is_empty() && *h != "owner"));
    let mut _seat = None;
    if let Some(handle) = lead {
        if scope != Scope::HostAdmin {
            return Err(DomainError::ScopeDenied { needed: "host_admin" });
        }
        // A new lead replaces the sitting orchestrator (`lead_change::follow_lead` starts the new one in the person's
        // seat), so only a person hands it on, never an agent in a pane: on the local socket every caller with no
        // preamble is `host_admin` (ov-1286).
        refuse_unless_a_person(svc, caller.1).await?;
        svc.store.get_workspace(id)?;
        if let Some(handle) = handle {
            svc.store.member(handle).map_err(|_| DomainError::InvalidArgument { what: "lead" })?;
        }
        _seat = Some(svc.orchestrator_locks.hold(id).await);
        svc.ready_for_lead(id, handle).await?;
    }
    // The landing half first: it can be refused (a base that is no branch),
    // and a refusal should leave the wake switch as it was.
    let mut expected = version(svc, id, req.expected_version)?;
    let mut workspace = None;
    if !landing.is_empty() {
        let w = svc.store.set_landing(id, expected, &landing)?;
        // Another base is another branch: what was read of the old one is stale.
        if landing.base.is_some() {
            crate::landing_read::forget(id);
        }
        // The mode decides whether review requests are read at all (ov-315).
        if landing.mode.is_some() {
            crate::pr_review::kick();
        }
        expected = w.resource_version;
        workspace = Some(w);
    }
    if let Some(on) = req.wake_on_answer {
        workspace = Some(svc.store.set_workspace_wake_on_answer(id, expected, on)?);
    }
    let (fresh, not_restarted) = match lead {
        Some(handle) => {
            let was = svc.store.workspace_lead(id)?;
            let set = svc.set_lead(id, handle).await?;
            if was.as_deref() != handle {
                let name = |lead: Option<&str>| lead.unwrap_or("owner").to_string();
                let detail = serde_json::json!({ "from": name(was.as_deref()), "to": name(handle) });
                log_change(svc, caller, id, handle.unwrap_or(""), "lead", detail);
            }
            set
        }
        None => (None, None),
    };
    watcher.announce_fleet_changed();
    // A fresh orchestrator is a new window, as `start_orchestrator` publishes.
    crate::lead_change::publish_layouts(svc, watcher, fresh.as_slice()).await;
    let workspace = match workspace {
        Some(written) => written,
        None => svc.store.get_workspace(id)?,
    };
    Ok(crate::lead_change::with_restart_failure(pb_workspace(svc, &workspace, scope)?, not_restarted))
}

/// `workspace.delete`: refused for Main and for a workspace anything still
/// belongs to. Its home is left on disk: the charter in it is the user's
/// own words, and deleting a workspace shouldn't delete those. Its
/// orchestrator's settings file, which is only Far Cooler's, goes
/// (`remove_orchestrator_settings`).
pub fn delete(svc: &Service, watcher: &Watcher, id: Uuid) -> Result<pb::Empty> {
    svc.store.delete_workspace(id)?;
    crate::service::remove_orchestrator_settings(svc.root_dir(), id);
    watcher.announce_fleet_changed();
    // A deleted board leaves the glance (ov-310 review L3).
    watcher.schedule_count_notice();
    Ok(pb::Empty {})
}

/// `task.move`: put tasks on another board in the same repository.
///
/// All or nothing, in the store. Each task that actually moved is announced
/// naming both boards, so the board it left re-reads as well as the one it
/// arrived on; a task that was already there is not announced, because
/// nothing about it changed.
pub fn move_tasks(svc: &Service, watcher: &Watcher, req: &pb::TaskMove) -> Result<pb::TaskList> {
    let to = required_id(&req.workspace_id)?;
    let actor = actor_from_wire(&req.actor)?;
    let ids = req.task_ids.iter().map(|id| required_id(id)).collect::<Result<Vec<_>>>()?;
    if ids.is_empty() {
        return Err(DomainError::InvalidArgument { what: "task_ids" });
    }
    // Where each one was, read before the move so the announce can say it.
    let before = ids
        .iter()
        .map(|&id| svc.store.get_task(id).map(|t| t.workspace_id))
        .collect::<Result<Vec<_>>>()?;
    let moved = svc.store.move_tasks(&ids, to, actor)?;
    let mut any = false;
    for (task, from) in moved.iter().zip(before) {
        if from != task.workspace_id {
            watcher.announce_task_changed(task, Some(from), actor);
            any = true;
        }
    }
    watcher.announce_fleet_changed();
    // An item takes its task's board as its workspace.
    if any {
        watcher.announce_needs_you();
    }
    Ok(pb::TaskList { next_page_after: None, items: crate::task_starts::pb_tasks(svc, &moved)?, reads: None, ..Default::default() })
}

/// `worktree.assign`: give a worktree to a workspace, whoever owned it.
/// Answers with the worktree as a client now sees it.
pub async fn assign_worktree(
    svc: &Service,
    watcher: &Watcher,
    worktree: Uuid,
    req: &pb::WorktreeAssign,
    scope: Scope,
    caller_pid: Option<i32>,
) -> Result<pb::Worktree> {
    let workspace = required_id(&req.workspace_id)?;
    // Whose it is to give (ov-1288): else an orchestrator moves another workspace's lane to itself, then removes it.
    let caller = crate::caller_seat::caller_seat(svc, caller_pid).await;
    crate::caller_seat::authorize_worktree_assign(svc, caller, &svc.store.get_worktree(worktree)?, workspace)?;
    let assigned = svc.store.assign_worktree(worktree, workspace)?;
    watcher.announce_fleet_changed();
    let view = svc.worktree_view(&assigned).await?;
    Ok(wire::worktree(&view, scope))
}

/// A workspace's orchestrator is seated and unseated by a person, never by an agent, in every workspace, owner-led
/// or member-led (R-111, L5; ov-1267). The orchestrator publishes its workspace's workflow (`Admission::permits`),
/// so a builder or reviewer that could make its own pane the orchestrator, or step the live one down to take the
/// seat, could publish; on the local socket the people gate takes every caller for the owner, so nothing else stops
/// it. A pane that isn't and won't be an orchestrator stays anyone's to recast.
pub async fn refuse_an_agent_moving_the_orchestrator_seat(
    svc: &Service,
    terminal: Uuid,
    req: &pb::TerminalSetRole,
    caller_pid: Option<i32>,
) -> Result<()> {
    use farcooler_store::models::TerminalRole;
    let seats = wire::terminal_role_from_wire(req.role) == Some(TerminalRole::Orchestrator);
    let unseats = svc.store.get_terminal(terminal)?.role == TerminalRole::Orchestrator;
    if !seats && !unseats { return Ok(()); }
    refuse_unless_a_person(svc, caller_pid).await
}

/// Refuse `scope-denied` (`person`) a caller its process doesn't show is a person: an agent, in a pane or out of
/// one, or a caller the runner can't read (`caller_seat`). For the calls that move who holds a workspace's
/// orchestrator seat (ov-1267, ov-1286).
pub(crate) async fn refuse_unless_a_person(svc: &Service, caller_pid: Option<i32>) -> Result<()> {
    if crate::caller_seat::caller_seat(svc, caller_pid).await != crate::caller_seat::Seat::Person {
        tracing::info!("refused: a seat change from a caller who isn't a person");
        return Err(DomainError::ScopeDenied { needed: "person" });
    }
    Ok(())
}

/// `terminal.set_role`: shell, agent, or its workspace's orchestrator.
/// UNSPECIFIED is refused (`role`) rather than read as a default. Answers
/// with nothing; the caller re-reads the terminal, as `rpc.rs` does.
pub async fn set_role(
    svc: &Service,
    watcher: &Watcher,
    terminal: Uuid,
    req: &pb::TerminalSetRole,
) -> Result<()> {
    let role =
        wire::terminal_role_from_wire(req.role).ok_or(DomainError::InvalidArgument { what: "role" })?;
    svc.set_terminal_role(terminal, role).await?;
    watcher.announce_fleet_changed();
    // An orchestrator's items are about its own terminal, never a task's.
    watcher.announce_needs_you();
    Ok(())
}

/// `workspace.start_orchestrator`: open the workspace's orchestrator
/// (`Service::start_orchestrator`). Answers with the new terminal's id; the
/// caller reads it back, as `rpc.rs` does.
///
/// A new pane is a new window, so the worktree's layouts are published, as
/// `terminal.create` does, and the workspace's orchestrator changed, so the
/// fleet is announced.
pub async fn start_orchestrator(
    svc: &Service,
    watcher: &Watcher,
    workspace: Uuid,
    req: &pb::WorkspaceStartOrchestrator,
    caller: crate::caller_seat::Seat,
) -> Result<Uuid> {
    let handoff = Some(req.handoff_task.trim()).filter(|k| !k.is_empty());
    let terminal = svc.start_orchestrator_from(workspace, &req.harness, req.replace, handoff, caller).await?;
    if let Ok(groups) = svc.layout(terminal.worktree_id).await {
        watcher.publish_layout(terminal.worktree_id, &groups);
    }
    watcher.announce_fleet_changed();
    Ok(terminal.id)
}

fn check_in_owner_seat(person: &crate::people::Person, seat: crate::caller_seat::Seat) -> bool {
    *person == crate::people::Person::Owner && seat == crate::caller_seat::Seat::Person
}

async fn require_check_in_owner(svc: &Service, peer: &Peer, caller_pid: Option<i32>) -> Result<()> {
    if !matches!(peer.scope, Scope::Control | Scope::HostAdmin) {
        return Err(DomainError::ScopeDenied { needed: "control" });
    }
    let person = crate::people::person_of(&svc.store, peer)?;
    let seat = crate::caller_seat::caller_seat(svc, caller_pid).await;
    if !check_in_owner_seat(&person, seat) || crate::people::person_of(&svc.store, peer)? != crate::people::Person::Owner {
        return Err(DomainError::Conflict { what: "person_only" });
    }
    if let Some(device) = peer.client_id.as_deref()
        && !svc.store.is_check_in_owner_device(device)?
    {
        return Err(DomainError::Conflict { what: "person_only" });
    }
    Ok(())
}

/// Owner-only inspection includes holds for terminals with no workspace and
/// for records already removed, so uncertain operations are never invisible.
pub async fn check_in_holds(svc: &Service, peer: &Peer, caller_pid: Option<i32>) -> Result<pb::CheckInHoldList> {
    require_check_in_owner(svc, peer, caller_pid).await?;
    let items = svc.store.check_in_target_holds(peer.client_id.as_deref())?.into_iter().map(|hold| pb::CheckInHold {
        token: hold.token.as_bytes().to_vec().into(),
        workspace_id: hold.workspace.map(|id| id.as_bytes().to_vec().into()).unwrap_or_default(),
        terminal_id: hold.terminal.as_bytes().to_vec().into(),
        operation: hold.operation, phase: hold.phase, process_id: hold.process_id,
        process_started: hold.process_started, created_at_ms: hold.created_at,
    }).collect();
    Ok(pb::CheckInHoldList { items })
}

/// Only a conclusively completed owned operation can be reconciled. An
/// ambiguous or still-running one stays held, however old it is.
pub async fn reconcile_check_in_hold(svc: &Service, peer: &Peer, caller_pid: Option<i32>, token: Uuid) -> Result<()> {
    require_check_in_owner(svc, peer, caller_pid).await?;
    if !svc.store.reconcile_check_in_target_change(token, peer.client_id.as_deref())? {
        return Err(DomainError::Conflict { what: "check_in_hold_unresolved" });
    }
    Ok(())
}

/// The fixed check-in's observable state, without exposing rollout paths.
pub fn check_in_status(svc: &Service, watcher: &Watcher, workspace: Uuid) -> Result<pb::CheckInStatus> {
    svc.store.get_workspace(workspace)?;
    let Some(status) = svc.store.check_in_status(workspace)? else {
        return Ok(pb::CheckInStatus { workspace_id: workspace.as_bytes().to_vec().into(), ..Default::default() });
    };
    let mut out = pb::CheckInStatus {
        configured: true,
        workspace_id: workspace.as_bytes().to_vec().into(),
        task_id: status.task.as_bytes().to_vec().into(),
        generation: status.generation.as_bytes().to_vec().into(),
        state: status.state,
        reason: status.reason.unwrap_or_default(),
        authorized_at_ms: status.authorized_at,
        next_due_ms: status.next_due,
        authorizer_source: status.authorizer_source,
        authorizer_handle: status.authorizer_handle.unwrap_or_default(),
        authorizer_role: status.authorizer_role,
        ..Default::default()
    };
    if !watcher.check_in_is_armed() {
        out.state = "unavailable".into();
        if out.reason.is_empty() { out.reason = "scheduler_unavailable_unclean_or_storage".into(); }
        out.scheduler_blocker = watcher.check_in_scheduler_blocker()?;
    }
    if let Some(occurrence) = status.occurrence {
        out.occurrence_id = occurrence.id.as_bytes().to_vec().into();
        out.occurrence_state = occurrence.state;
        out.occurrence_reason = occurrence.reason.unwrap_or_default();
        out.terminal_id = occurrence.terminal.map(|id| id.as_bytes().to_vec().into()).unwrap_or_default();
        out.thread_id = occurrence.thread.unwrap_or_default();
        out.claimed_at_ms = occurrence.claimed_at;
        out.admitted_at_ms = occurrence.admitted_at;
        out.submitted_at_ms = occurrence.submitted_at;
        out.confirmed_at_ms = occurrence.confirmed_at;
        out.receipt_evidence = occurrence.observation.unwrap_or_default();
    }
    Ok(out)
}

/// Values a person selected for the fixed schedule; identity is never among them.
pub struct CheckInEnable {
    pub task: Uuid,
    pub expected_generation: Option<Uuid>,
    pub expected_occurrence: Option<Uuid>,
    pub acknowledge_uncertain: bool,
}

/// Who may turn a workspace's check-ins on (ov-1875, the owner's rule): the
/// owner, the workspace's lead or a Maintainer, each in a person's seat, on a
/// device that is theirs. Anyone else, an agent included, is refused as
/// `person_only`. Returns the member's handle, `None` for the owner; the
/// store proves it again in the write.
async fn require_check_in_enabler(svc: &Service, peer: &Peer, caller_pid: Option<i32>, workspace: Uuid) -> Result<Option<String>> {
    use crate::people::Person;
    let person = crate::people::person_of(&svc.store, peer)?;
    let Person::Member(handle) = &person else {
        require_check_in_owner(svc, peer, caller_pid).await?;
        return Ok(None);
    };
    if !matches!(peer.scope, Scope::Control | Scope::HostAdmin) {
        return Err(DomainError::ScopeDenied { needed: "control" });
    }
    let seat = crate::caller_seat::caller_seat(svc, caller_pid).await;
    if seat != crate::caller_seat::Seat::Person || peer.client_id.is_none() {
        return Err(DomainError::Conflict { what: "person_only" });
    }
    // Same people as edit a charter: a Maintainer, or this workspace's lead.
    if !crate::people::may_edit_charter(&svc.store, &person, workspace)? {
        return Err(DomainError::NotYours { what: "not_yours" });
    }
    Ok(Some(handle.clone()))
}

/// Enable a fixed check-in for a verified person in a person's seat: the
/// owner, the workspace's lead or a Maintainer. The identity comes from the
/// connection and the process walk, never a request's actor or workspace
/// flags. Dispatch must still enforce scope.
pub async fn enable_check_in(
    svc: &Service,
    watcher: &Watcher,
    peer: &Peer,
    caller_pid: Option<i32>,
    workspace: Uuid,
    selected: CheckInEnable,
) -> Result<Uuid> {
    let handle = require_check_in_enabler(svc, peer, caller_pid, workspace).await?;
    let generation = svc.store.enable_check_in(farcooler_store::EnableCheckIn { workspace, task: selected.task, device: peer.client_id.as_deref(), handle: handle.as_deref(), expected_generation: selected.expected_generation, expected_occurrence: selected.expected_occurrence, acknowledge_uncertain: selected.acknowledge_uncertain, now: crate::review::now_millis() })?;
    watcher.accept_unclean_check_in_instance().await?;
    watcher.announce_fleet_changed();
    Ok(generation)
}

/// Disable is available to the verified owner or the current live
/// orchestrator of this same workspace. No agent may enable or rearm.
pub async fn disable_check_in(
    svc: &Service,
    watcher: &Watcher,
    peer: &Peer,
    caller_pid: Option<i32>,
    workspace: Uuid,
) -> Result<bool> {
    disable_check_in_after_read(svc, watcher, peer, caller_pid, workspace, || {}).await
}

async fn disable_check_in_after_read(
    svc: &Service,
    watcher: &Watcher,
    peer: &Peer,
    caller_pid: Option<i32>,
    workspace: Uuid,
    after_read: impl FnOnce(),
) -> Result<bool> {
    if !matches!(peer.scope, Scope::Control | Scope::HostAdmin) {
        return Err(DomainError::ScopeDenied { needed: "control" });
    }
    let person = crate::people::person_of(&svc.store, peer)?;
    if person == crate::people::Person::Released {
        return Err(DomainError::Conflict { what: "person_only" });
    }
    after_read();
    let seat = crate::caller_seat::caller_seat(svc, caller_pid).await;
    let caller_terminal = match seat {
        crate::caller_seat::Seat::Person if person == crate::people::Person::Owner => None,
        crate::caller_seat::Seat::Agent(Some(terminal))
            if svc.live_orchestrator(workspace)?.is_some_and(|t| t.id == terminal) => Some(terminal),
        _ => return Err(DomainError::Conflict { what: "person_only" }),
    };
    let changed = svc.store.disable_check_in(workspace, caller_terminal, peer.client_id.as_deref())?;
    if changed { watcher.announce_fleet_changed(); }
    Ok(changed)
}

#[cfg(all(test, unix))]
#[path = "workspace_ops_check_in_tests.rs"]
mod check_in_tests;

#[cfg(test)]
mod tests {
    use farcooler_protocol::v1::Scope;

    #[test]
    fn check_in_enable_requires_owner_and_person_seat() {
        use crate::caller_seat::Seat;
        use crate::people::Person;
        assert!(super::check_in_owner_seat(&Person::Owner, Seat::Person));
        assert!(!super::check_in_owner_seat(&Person::Owner, Seat::Unreadable));
        assert!(!super::check_in_owner_seat(&Person::Owner, Seat::Agent(None)));
        assert!(!super::check_in_owner_seat(&Person::Member("lead".into()), Seat::Person));
        assert!(!super::check_in_owner_seat(&Person::Released, Seat::Person));
    }

    use super::*;
    use crate::test_support::fixture;

    #[tokio::test]
    async fn check_in_owner_enable_refuses_unreadable_and_read_only_callers() {
        let (_dir, svc, repo) = fixture().await;
        let watcher = Watcher::new(svc.clone());
        let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
        let task = svc.store.create_task(workspace, "audit", farcooler_store::Actor::Manager).unwrap().id;
        let selected = || CheckInEnable { task, expected_generation: None, expected_occurrence: None, acknowledge_uncertain: false };
        let owner = Peer { client_id: None, scope: Scope::HostAdmin };
        let read = Peer { client_id: None, scope: Scope::Read };
        assert!(matches!(enable_check_in(&svc, &watcher, &owner, Some(crate::caller_seat::UNKNOWN_PID), workspace, selected()).await,
            Err(DomainError::Conflict { what: "person_only" })));
        assert!(matches!(enable_check_in(&svc, &watcher, &read, None, workspace, selected()).await,
            Err(DomainError::ScopeDenied { .. })));
        assert!(svc.store.check_in_status(workspace).unwrap().is_none());
        enable_check_in(&svc, &watcher, &owner, None, workspace, selected()).await.unwrap();
        assert_eq!(svc.store.check_in_status(workspace).unwrap().unwrap().state, "enabled");
        let visible = super::check_in_status(&svc, &watcher, workspace).unwrap();
        assert_eq!(visible.state, "unavailable");
        assert_eq!(visible.reason, "scheduler_unavailable_unclean_or_storage");
        assert!(disable_check_in(&svc, &watcher, &owner, None, workspace).await.unwrap());
    }

    // ov-1875: the owner, the workspace's lead and a Maintainer turn check-ins
    // on; anyone else, and anyone not in a person's seat, is refused.

    async fn member_board(role_maintainer: bool, leads: bool) -> (crate::test_support::ScratchDir, std::sync::Arc<Service>, std::sync::Arc<Watcher>, Uuid, Uuid, Peer) {
        let (dir, svc, repo) = fixture().await;
        let watcher = Watcher::new(svc.clone());
        let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
        let task = svc.store.create_task(workspace, "audit", farcooler_store::Actor::Manager).unwrap().id;
        svc.store.set_member("alice", "Alice", &["alice-phone".into()]).unwrap();
        if role_maintainer { svc.store.set_member_role("alice", farcooler_store::member_roles::Role::Maintainer, "user").unwrap(); }
        if leads { svc.store.set_workspace_lead(workspace, Some("alice")).unwrap(); }
        let peer = Peer { client_id: Some("alice-phone".into()), scope: Scope::Control };
        (dir, svc, watcher, workspace, task, peer)
    }

    fn pick(task: Uuid) -> CheckInEnable {
        CheckInEnable { task, expected_generation: None, expected_occurrence: None, acknowledge_uncertain: false }
    }

    #[tokio::test]
    async fn the_workspaces_lead_can_turn_check_ins_on_and_the_status_names_them() {
        let (_dir, svc, watcher, workspace, task, peer) = member_board(false, true).await;
        enable_check_in(&svc, &watcher, &peer, None, workspace, pick(task)).await.unwrap();
        let shown = check_in_status(&svc, &watcher, workspace).unwrap();
        assert!(shown.configured);
        assert_eq!((shown.authorizer_handle.as_str(), shown.authorizer_role.as_str()), ("alice", "lead"));
    }

    #[tokio::test]
    async fn a_maintainer_can_turn_check_ins_on_in_a_workspace_they_do_not_lead() {
        let (_dir, svc, watcher, workspace, task, peer) = member_board(true, false).await;
        enable_check_in(&svc, &watcher, &peer, None, workspace, pick(task)).await.unwrap();
        let shown = check_in_status(&svc, &watcher, workspace).unwrap();
        assert_eq!((shown.authorizer_handle.as_str(), shown.authorizer_role.as_str()), ("alice", "maintainer"));
    }

    #[tokio::test]
    async fn the_owner_can_turn_check_ins_on_and_is_named_as_the_owner() {
        let (_dir, svc, watcher, workspace, task, _peer) = member_board(false, false).await;
        let owner = Peer { client_id: None, scope: Scope::HostAdmin };
        enable_check_in(&svc, &watcher, &owner, None, workspace, pick(task)).await.unwrap();
        let shown = check_in_status(&svc, &watcher, workspace).unwrap();
        assert!(shown.configured);
        assert_eq!((shown.authorizer_handle.as_str(), shown.authorizer_role.as_str()), ("", "owner"));
    }

    #[tokio::test]
    async fn anyone_else_is_refused_and_nothing_is_scheduled() {
        // A member who neither leads nor maintains.
        let (_dir, svc, watcher, workspace, task, peer) = member_board(false, false).await;
        assert!(matches!(enable_check_in(&svc, &watcher, &peer, None, workspace, pick(task)).await, Err(DomainError::NotYours { .. })));
        // Someone else leads: still not them.
        svc.store.set_member("bob", "Bob", &["bob-phone".into()]).unwrap();
        svc.store.set_workspace_lead(workspace, Some("bob")).unwrap();
        assert!(matches!(enable_check_in(&svc, &watcher, &peer, None, workspace, pick(task)).await, Err(DomainError::NotYours { .. })));
        // A lead who is only at Read scope, or whose caller is an agent's pane.
        let (_d2, svc2, watcher2, ws2, task2, peer2) = member_board(false, true).await;
        let read = Peer { scope: Scope::Read, ..peer2.clone() };
        assert!(matches!(enable_check_in(&svc2, &watcher2, &read, None, ws2, pick(task2)).await, Err(DomainError::ScopeDenied { .. })));
        assert!(matches!(enable_check_in(&svc2, &watcher2, &peer2, Some(crate::caller_seat::UNKNOWN_PID), ws2, pick(task2)).await,
            Err(DomainError::Conflict { what: "person_only" })));
        assert!(svc.store.check_in_status(workspace).unwrap().is_none());
        assert!(svc2.store.check_in_status(ws2).unwrap().is_none());
    }

    #[test]
    fn enabling_is_a_members_call_the_handler_decides() {
        use crate::people::{Ruling, member_ruling};
        use farcooler_protocol::method::Method;
        assert_eq!(member_ruling(Method::WorkspaceCheckInEnable), Ruling::Members);
        // The holds stay the owner's.
        assert!(matches!(member_ruling(Method::WorkspaceCheckInHolds), Ruling::Owners(_)));
    }

    #[tokio::test]
    async fn disable_refuses_owner_device_revoked_after_initial_person_read() {
        use farcooler_store::access::Cap;
        for change in 0..3 {
            let (_dir, svc, repo) = fixture().await;
            let watcher = Watcher::new(svc.clone());
            let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
            let task = svc.store.create_task(workspace, "audit", farcooler_store::Actor::Manager).unwrap().id;
            svc.store.enable_check_in(farcooler_store::EnableCheckIn { workspace, task, device: None, handle: None, expected_generation: None, expected_occurrence: None, acknowledge_uncertain: false, now: 1 }).unwrap();
            svc.store.bind_owner_device("owner-device", None).unwrap();
            let peer = Peer { client_id: Some("owner-device".into()), scope: Scope::HostAdmin };
            let result = disable_check_in_after_read(&svc, &watcher, &peer, None, workspace, || {
                match change {
                    0 => { svc.store.set_device_cap("owner-device", Some(Cap::Viewer)).unwrap(); }
                    1 => { svc.store.clear_device_rows("owner-device").unwrap(); }
                    _ => { svc.store.set_member("alice", "Alice", &["owner-device".into()]).unwrap(); }
                }
            }).await;
            assert!(result.is_err(), "revocation {change}");
            assert_eq!(svc.store.check_in_status(workspace).unwrap().unwrap().state, "enabled");
        }
    }

    #[tokio::test]
    async fn completed_concurrent_stops_release_both_tokens_after_a_version_race() {
        use farcooler_protocol::v1::TerminalIntent;
        let (_dir, svc, repo) = fixture().await;
        let worktree = svc.store.list_worktrees_for_repository(repo).unwrap().remove(0);
        let terminal = svc.store.create_terminal(worktree.id, "shell", "shell", TerminalIntent::Running, 80, 24).unwrap();
        let (first, second) = (Uuid::now_v7(), Uuid::now_v7());
        assert!(svc.store.reserve_check_in_target_change(terminal.id, first, "stop", Some(1)).unwrap());
        assert!(svc.store.reserve_check_in_target_change(terminal.id, second, "stop", Some(1)).unwrap());
        assert!(svc.store.complete_check_in_target_change(first).unwrap());
        assert!(svc.store.complete_check_in_target_change(second).unwrap());
        svc.store.set_pane_mode(terminal.id, terminal.resource_version, terminal.pane_mode, None, false).unwrap();
        svc.finish_target_stop(true, first, terminal.id, terminal.resource_version, Ok(())).unwrap();
        let result: Result<()> = svc.finish_target_stop(true, second, terminal.id, terminal.resource_version, Err(DomainError::ResourceConflict));
        assert!(matches!(result, Err(DomainError::ResourceConflict)));
        assert!(svc.store.check_in_target_holds(None).unwrap().is_empty());
    }

    /// Where a workspace's home and charter are is a path on the runner, and
    /// paths go to `host_admin` only. A paired phone at Control or Read sees
    /// the workspace and not where it lives.
    #[tokio::test]
    async fn a_workspaces_paths_are_for_host_admin_only() {
        let (_dir, svc, repo) = fixture().await;
        for scope in [Scope::Read, Scope::Control] {
            let listed = list(&svc, Some(repo), scope).unwrap();
            let main = &listed.items[0];
            assert!(main.is_main, "{main:?}");
            assert_eq!((main.home.as_deref(), main.charter_path.as_deref()), (None, None), "{scope:?}");
        }
        let listed = list(&svc, Some(repo), Scope::HostAdmin).unwrap();
        let main = &listed.items[0];
        assert!(main.home.is_some() && main.charter_path.is_some(), "{main:?}");
    }

    #[tokio::test]
    async fn only_the_person_or_live_orchestrator_can_replace_its_seat() {
        use crate::caller_seat::Seat;
        use farcooler_store::models::TerminalRole;
        let (_dir, svc, repo) = fixture().await;
        let watcher = crate::watch::Watcher::new(svc.clone());
        let main = svc.store.main_workspace(repo).unwrap().id;
        let worktree = svc.store.list_worktrees_for_repository(repo).unwrap()[0].id;
        let other = create(&svc, &watcher, repo, &pb::WorkspaceCreate { name: "Other".into(), task_prefix: "oth".into() }, Scope::HostAdmin).unwrap();
        let other = Uuid::from_slice(&other.id).unwrap();
        let req = pb::WorkspaceStartOrchestrator { harness: "claude".into(), replace: true, ..Default::default() };
        // The app's launch has no existing seat, including when replace is set.
        let first = start_orchestrator(&svc, &watcher, main, &req, Seat::Person).await.unwrap();
        let foreign = start_orchestrator(&svc, &watcher, other, &req, Seat::Person).await.unwrap();
        let builder = svc.store.create_terminal_for_test(worktree, main);
        let reviewer = svc.store.create_terminal_for_test(worktree, main);
        svc.store.set_terminal_role(builder, TerminalRole::Agent).unwrap();
        svc.store.set_terminal_role(reviewer, TerminalRole::Agent).unwrap();
        for (name, caller) in [("builder", builder), ("reviewer", reviewer), ("other orchestrator", foreign)] {
            let result = start_orchestrator(&svc, &watcher, main, &req, Seat::Agent(Some(caller))).await;
            assert!(matches!(result, Err(DomainError::ScopeDenied { .. })), "{name}: {result:?}");
            assert_eq!(svc.live_orchestrator(main).unwrap().map(|t| t.id), Some(first));
        }
        let second = start_orchestrator(&svc, &watcher, main, &req, Seat::Agent(Some(first))).await.unwrap();
        assert_ne!(first, second);
        let third = start_orchestrator(&svc, &watcher, main, &req, Seat::Person).await.unwrap();
        assert_ne!(second, third);
        svc.stop_terminal(third).await.unwrap();
        svc.stop_terminal(foreign).await.unwrap();
    }

    /// The wake switch reads on for every workspace until it's set, is set by
    /// `workspace.set_settings`, and a call naming no switch is refused.
    #[tokio::test]
    async fn a_workspace_wakes_on_answer_until_its_switch_is_turned_off() {
        let (_dir, svc, repo) = fixture().await;
        let watcher = crate::watch::Watcher::new(svc.clone());
        let main = list(&svc, Some(repo), Scope::Control).unwrap().items.remove(0);
        assert_eq!(main.wake_on_answer, Some(true), "on by default");
        let id = Uuid::from_slice(&main.id).unwrap();
        let off = pb::WorkspaceSetSettings { wake_on_answer: Some(false), ..Default::default() };
        let set = set_settings(&svc, &watcher, id, &off, Scope::Control, crate::workspace_ops::LOCAL).await.unwrap();
        assert_eq!(set.wake_on_answer, Some(false));
        assert_eq!(list(&svc, Some(repo), Scope::Read).unwrap().items[0].wake_on_answer, Some(false));
        let nothing = pb::WorkspaceSetSettings::default();
        assert!(matches!(
            set_settings(&svc, &watcher, id, &nothing, Scope::Control, crate::workspace_ops::LOCAL).await,
            Err(DomainError::InvalidArgument { what: "settings" })
        ));
        let stale = pb::WorkspaceSetSettings {
            wake_on_answer: Some(true),
            expected_version: Some(main.resource_version),
            ..Default::default()
        };
        assert!(matches!(set_settings(&svc, &watcher, id, &stale, Scope::Control, crate::workspace_ops::LOCAL).await, Err(DomainError::ResourceConflict)));
    }

    /// Deleting a workspace removes its orchestrator's settings file, and
    /// leaves its home, charter included, and every other workspace's file.
    #[tokio::test]
    async fn a_deleted_workspace_takes_its_orchestrators_settings_with_it() {
        let (_dir, svc, repo) = fixture().await;
        let watcher = crate::watch::Watcher::new(svc.clone());
        let req = pb::WorkspaceCreate { name: "Billing".into(), task_prefix: "bil".into() };
        let made = create(&svc, &watcher, repo, &req, Scope::HostAdmin).unwrap();
        let billing = Uuid::from_slice(&made.id).unwrap();
        let main = svc.store.main_workspace(repo).unwrap().id;
        let settings = |ws: Uuid| svc.root_dir().join(format!("orchestrator-{ws}.json"));

        for ws in [billing, main] {
            let term = svc.start_orchestrator(ws, "claude", false, None).await.expect("started");
            assert!(settings(ws).is_file(), "the launch wrote {}", settings(ws).display());
            svc.stop_terminal(term.id).await.unwrap();
            svc.remove_terminal(term.id).await.unwrap();
        }
        let charter = crate::workspace_home::charter_path(svc.root_dir(), billing);
        std::fs::write(&charter, "Billing's words").unwrap();

        delete(&svc, &watcher, billing).expect("deleted");
        assert!(!settings(billing).exists(), "left behind: {}", settings(billing).display());
        assert!(settings(main).is_file(), "another workspace's file stays");
        assert_eq!(std::fs::read_to_string(&charter).unwrap(), "Billing's words", "the home stays");
    }
}
