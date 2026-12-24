//! Server-only proof retained across caller-seat and bounded inbox waits.
//! No serialization, public constructor, or caller-selected principal.
use std::sync::{Arc, OnceLock};
use uuid::Uuid;
use farcooler_core::{DomainError, Result};
use farcooler_protocol::{v1::Scope, workflow_commands::Action};
use farcooler_store::models::{Terminal, TerminalRole};
use farcooler_transport::Peer;
use super::publication_refusals;
use crate::{caller_seat::{self, Seat}, claude_logins::Login, people::Person,
    person_access::{self, Authority}, service::Service, sessions::Session};

pub(crate) struct Admission {
    service: Arc<Service>,
    peer: Peer,
    session: Arc<Session>,
    authority: Authority,
    owner_device: Option<farcooler_store::access::OwnerDeviceState>,
    caller_pid: Option<i32>,
    incarnation: Option<i64>,
    caller_pane: Arc<OnceLock<Uuid>>,
    workspace: Uuid,
    seat: Seat,
    terminal: Option<(Terminal, Login, Option<String>)>,
    /// Whose the caller is (`caller_person`) when this was captured; every recheck must find the same.
    person: Person,
    /// The caller is an engine step's process (`step_caller`, ov-2140).
    in_a_view: bool,
}

/// What a person decides, and what says which commands the engine runs outside a view: never an engine step's to send.
const NOT_A_STEPS: &str = "An engine step can't publish a workflow or decide for a person. Ask the orchestrator, or do it from your own terminal.";
fn never_a_steps(action: &Action) -> bool {
    person_only(action) || matches!(action, Action::Publish { .. } | Action::PreviewPublication { .. } | Action::Propose { .. } | Action::Approve { .. } | Action::Review { .. })
}

/// Actions that stay person-only even with a workspace publication grant.
pub(in crate::workflow_runtime) fn person_only(action: &Action) -> bool { matches!(action, Action::PublicationGrant { .. } | Action::Rollback { .. } | Action::Settle { .. } | Action::ResolveCancellation { .. }) }

impl Admission {
    pub(crate) async fn capture(
        service: Arc<Service>, peer: Peer, session: Arc<Session>, caller_pid: Option<i32>,
        caller_pane: Arc<OnceLock<Uuid>>, workspace: Uuid,
    ) -> Result<Self> {
        // Capture access and process generations before reading the caller's seat.
        let authority = Authority::read(&service.store, peer.client_id.as_deref())?;
        let owner_device = match peer.client_id.as_deref() {
            Some(id) => service.store.stored_access()?.owner_devices.into_iter()
                .find_map(|(device, state)| (device == id).then_some(state)),
            None => None,
        };
        let incarnation = match caller_pid {
            Some(pid) => Some(crate::claude_registry::process_incarnation(pid).ok_or(DomainError::AuthRequired)?),
            None => None, // Existing trusted in-process/stdio construction.
        };
        // The final recheck already requires this proof. A tmux fallback
        // cannot admit a seat the inventory and process walk cannot prove.
        let seat = caller_pid.map_or(Seat::Person, |pid| caller_seat::walk_seat(&service, pid));
        let terminal = match seat {
            Seat::Person => None,
            Seat::Agent(Some(id)) => {
                let term = service.store.get_terminal(id)?;
                if term.workspace_id != Some(workspace) || term.role != TerminalRole::Orchestrator {
                    return Err(DomainError::ScopeDenied { needed: "workspace orchestrator" });
                }
                let login = service.recorded_login(&term)?;
                service.refuse_another_leads_login(&term, workspace)?;
                let lead = service.store.workspace_lead(workspace)?;
                Some((term, login, lead))
            }
            _ => return Err(DomainError::ScopeDenied { needed: "known caller" }),
        };
        let person = crate::caller_person::caller_person(&service, &peer, caller_pid, &caller_pane)?;
        let admission = Self { service, peer, session, authority, owner_device, caller_pid, incarnation,
            caller_pane, workspace, seat, terminal, person, in_a_view: false };
        admission.recheck()?;
        Ok(admission)
    }

    /// This caller, `in_a_view` or not, as its connection was found to be.
    pub(crate) fn held_to_a_step(self, in_a_view: bool) -> Self { Self { in_a_view, ..self } }

    pub(in crate::workflow_runtime) fn service(&self) -> &Arc<Service> { &self.service }
    pub(in crate::workflow_runtime) fn workspace(&self) -> String { self.workspace.to_string() }
    /// Whom the engine records and decides for. An orchestrator pane is `orchestrator`, whoever leads it;
    /// a member in person is `member:<handle>` (ov-1000), so one member's commands and receipts are never
    /// another's. Never read off the wire.
    pub(crate) fn principal(&self) -> String {
        match (self.seat, &self.person) {
            (Seat::Agent(Some(_)), _) => "orchestrator".into(),
            (Seat::Person, Person::Member(handle)) => format!("member:{handle}"),
            (Seat::Person, Person::Owner) => "owner".into(),
            // `admits` refuses a released person first; were that order to change, no gate names this (R-111, L7).
            (Seat::Person, Person::Released) => "released".into(),
            _ => unreachable!(),
        }
    }
    /// Who sent this, for the receipt (ov-1001): the caller's person as captured (and rechecked since), the
    /// device they called from, and the pane: the orchestrator's, or the shell the caller was walked to.
    pub(in crate::workflow_runtime) fn actor(&self) -> farcooler_store::workflow::WorkflowActor {
        farcooler_store::workflow::WorkflowActor {
            person: match &self.person {
                Person::Owner => "owner".into(),
                Person::Member(handle) => format!("member:{handle}"),
                Person::Released => "released".into(), // `admits` refuses one before anything is written
            },
            device: self.peer.client_id.clone(),
            pane: self.orchestrator().map(|term| term.id).or_else(|| self.caller_pane.get().copied()),
            orchestrator: self.orchestrator().is_some(),
        }
    }
    /// Whether the person behind this caller is the owner, whatever seat they call from.
    pub(crate) fn is_owner(&self) -> bool { self.person == Person::Owner }
    /// The decider names this caller holds, read from the store now (ov-1002): the owner holds `owner`, and
    /// `role:maintainer` as every Maintainer does; a member in person `member:<handle>`, and the role while they
    /// hold it; an orchestrator pane only `orchestrator`, whoever leads it.
    pub(crate) fn deciders(&self) -> Result<Vec<String>> {
        let maintains = crate::people::maintains(&self.service.store, &self.person)?;
        let mut names = vec![self.principal()];
        if self.seat == Seat::Person && maintains { names.push(crate::workflow_deciders::MAINTAINER.into()); }
        Ok(names)
    }
    /// A member in person, rather than the owner or an orchestrator pane: they read runs, and act on them where
    /// they lead or as a Maintainer (R-107, ov-1000).
    fn member_in_person(&self) -> bool { self.seat == Seat::Person && matches!(self.person, Person::Member(_)) }
    // Informational context only. Generation and all retained caller proofs bind
    // the Session guard; receipt/mutation authority is always recomputed here.
    pub(in crate::workflow_runtime) fn context(&self, epoch: u64) -> serde_json::Value {
        let binding = farcooler_workflow::digest(&("workflow-admission/v1", self.service.host_id.to_string(), self.workspace.to_string(),
            format!("{:?}", (&self.authority, &self.owner_device, &self.peer.client_id, self.peer.scope,
                self.caller_pid, self.incarnation, self.seat, &self.terminal, self.session.workflow_auth_generation()))));
        serde_json::json!({"binding":binding,"capabilities":{
            "workspace":self.workspace.to_string(),"epoch":epoch,"inspect":true,
            "controller":self.acts(),"decision_principal":self.principal()}})
    }
    /// For the commands an agent must not run on a person's behalf.
    pub(crate) fn require_person(&self) -> Result<()> {
        if self.seat != Seat::Person { return Err(DomainError::ScopeDenied { needed: "person" }); }
        Ok(())
    }
    /// For what stays the owner's when a member's orchestrator drives the engine (ov-999).
    pub(crate) fn require_owner(&self) -> Result<()> {
        if crate::caller_person::caller_person(&self.service, &self.peer, self.caller_pid, &self.caller_pane)? != Person::Owner {
            return Err(DomainError::ScopeDenied { needed: "owner" });
        }
        Ok(())
    }
    /// The orchestrator pane this admitted, if it admitted one rather than a person.
    pub(crate) fn orchestrator(&self) -> Option<&Terminal> { self.terminal.as_ref().map(|(term, _, _)| term) }
    pub(crate) fn permits(&self, action: &Action) -> Result<()> {
        // Refused here too, not only by `admits`, so nothing below fails open (R-111, L7).
        if self.person == Person::Released { return Err(DomainError::NotYours { what: "not_yours" }); }
        if self.in_a_view && never_a_steps(action) { return Err(DomainError::denied(NOT_A_STEPS)); }
        if matches!(action, Action::PublicationGrant { .. } | Action::Rollback { .. }) {
            self.require_person()?;
            self.require_owner()?;
        }
        if let Action::Publish { reason, expected_pin, definition, adapter, .. } = action {
            if self.seat != Seat::Person {
                let store = &self.service.store;
                if !store.orchestrator_publishes_workflow(&self.workspace()).map_err(|_| DomainError::OperationFailed)? {
                    return Err(DomainError::denied(publication_refusals::RESERVED));
                }
                if !reason.as_ref().is_some_and(|r| farcooler_protocol::workflow_commands::valid_rework_reason(r)) {
                    return Err(DomainError::refused(publication_refusals::NO_REASON.into()));
                }
                // The grant changes how the workflow routes, never what it runs or who says yes first (ov-1201): a
                // gate command, an environment or a hook is how a definition would reach the owner's secrets, flags
                // and deploys, and the approvals and reviews in front of them are what keep those the owner's.
                // Judged against the configuration this one replaces, which the write takes only while it is
                // still the workspace's (`expected_pin`), so nothing published in between slips past.
                let previous = match expected_pin {
                    Some(pin) => Some(store.workflow_bundle(pin).map_err(|_| DomainError::OperationFailed)?
                        .ok_or_else(|| DomainError::refused(publication_refusals::UNKNOWN_PIN.into()))?),
                    None => None,
                };
                // An app update's re-pin of the engine's own hooks counts as the configuration it replaces (ov-1267):
                // this build wrote those files, so the orchestrator publishes it rather than waiting on a person.
                let same = |previous: Option<&farcooler_store::workflow_publication::Configuration>|
                    farcooler_store::workflow_publication::runs_the_same(previous, definition, adapter.as_deref());
                if !same(previous.as_ref()) {
                    let repinned = previous.as_ref().and_then(|p| crate::workflow_starter::engine_repinned(self.service.root_dir(), p));
                    if !repinned.as_ref().is_some_and(|p| same(Some(p))) {
                        // Judged against a workflow that isn't the published one, the difference named would be the
                        // wrong one, so the pin comes first.
                        let current = store.workflow_configuration(&self.workspace()).map_err(|_| DomainError::OperationFailed)?;
                        return Err(match publication_refusals::wrong_pin(current.as_ref().map(|c| c.pin.as_str()), expected_pin.as_deref()) {
                            Some(why) => DomainError::refused(why),
                            None => DomainError::denied(publication_refusals::needs_a_person(
                                [previous.as_ref(), repinned.as_ref()], definition, adapter.as_deref())),
                        });
                    }
                }
            }
        }
        if person_only(action) && self.seat != Seat::Person {
            return Err(DomainError::ScopeDenied { needed: "person" });
        }
        if self.member_in_person() {
            // Read now, at consumption too: a role or a lead taken away while a command waits refuses it.
            let store = &self.service.store;
            return match action {
                Action::Get | Action::GetPage { .. } | Action::Logs { .. } | Action::History { .. } | Action::ArchiveItem { .. } | Action::Receipt { .. } => Ok(()),
                // A gate decides who decides it: the reducer takes the decision only from the name it waits on,
                // which `deciders` holds only for whoever it names (ov-1002).
                Action::Approve { .. } | Action::Review { .. } => Ok(()),
                // Settling a push or attesting to a lost cancellation stays the owner's.
                Action::Settle { .. } | Action::ResolveCancellation { .. } => Err(DomainError::NotYours { what: "not_yours" }),
                // Only through a draft a Maintainer approved (`workflow_drafts`): `workspace.set_workflow` is
                // the owner's at dispatch (R-107).
                Action::Publish { .. } if crate::people::maintains(store, &self.person)? => Ok(()),
                Action::Publish { .. } => Err(DomainError::NotYours { what: "not_yours" }),
                _ if crate::people::acts_on_runs(store, &self.person, self.workspace)? => Ok(()),
                // As the people gate answers a member's device (`Ruling::Engine`).
                _ => Err(DomainError::NotYours { what: "not_yours" }),
            };
        }
        Ok(())
    }
    /// Whether this caller acts on runs, for the apps' `controller` (informational only).
    fn acts(&self) -> bool {
        self.person != Person::Released && (!self.member_in_person() || crate::people::acts_on_runs(&self.service.store, &self.person, self.workspace).unwrap_or(false))
    }

    /// Whether `person`, whose this caller is, may reach this workspace's
    /// engine at all, by what the daemon reads, never the wire. The local
    /// socket's `authority` is the owner's; a device's is its own person's.
    /// - The owner, from the owner's device or the local socket.
    /// - The orchestrator pane a member leads, on their login, while they
    ///   lead this workspace (ov-999). It is still the `orchestrator`
    ///   principal, refused what the owner's orchestrator is refused.
    /// - A member in person, from their own device or a shell pane on their
    ///   login (ov-1000): `permits` then holds them to reading runs, and to
    ///   acting on them where they lead or as a Maintainer (R-107).
    fn admits(&self, person: &Person) -> bool {
        let local = self.peer.client_id.is_none() && self.authority.person == Person::Owner;
        match person {
            Person::Owner => self.authority.person == Person::Owner,
            Person::Member(handle) => match &self.terminal {
                Some((_, Login::Member { handle: login, .. }, Some(lead))) => local && login == handle && lead == handle,
                Some(_) => false,
                None => local || self.authority.person == *person,
            },
            Person::Released => false,
        }
    }

    /// The owning runtime calls this after ALL awaits, at consumption before
    /// receipt lookup/read/fresh admission. No await separates this final check
    /// from its synchronous Store transaction. Later access withdrawal cannot
    /// undo a committed receipt; reply delivery is never an admission ACK.
    pub(in crate::workflow_runtime) fn recheck(&self) -> Result<()> {
        let svc = &self.service;
        if self.session.is_closed() || self.session.revoked_since_open() {
            return Err(DomainError::AuthRequired);
        }
        self.authority.recheck(&svc.store, self.peer.client_id.as_deref())?;
        if let Some(id) = self.peer.client_id.as_deref() {
            // device_is_owners intentionally treats an unknown legacy id as
            // owner too. Compare the positive enrollment row instead so row
            // removal cannot silently become that legacy fallback.
            let current = svc.store.stored_access()?.owner_devices.into_iter()
                .find_map(|(device, state)| (device == id).then_some(state));
            if current != self.owner_device { return Err(DomainError::AuthRequired); }
        }
        let person = crate::caller_person::caller_person(svc, &self.peer, self.caller_pid, &self.caller_pane)?;
        if person != self.person
            || !self.admits(&person)
            || person_access::effective_scope(&svc.store, &self.peer) != self.peer.scope
            || !matches!(self.peer.scope, Scope::Control | Scope::HostAdmin)
        {
            return Err(DomainError::AuthRequired);
        }
        svc.store.get_workspace(self.workspace)?;
        let seat = match self.caller_pid {
            None => Seat::Person,
            Some(pid) => {
                if crate::claude_registry::process_incarnation(pid) != self.incarnation {
                    return Err(DomainError::AuthRequired);
                }
                // Synchronous current process walk: no tmux fallback/await at
                // the commit boundary; unreadable proof refuses closed.
                caller_seat::walk_seat(svc, pid)
            }
        };
        if seat != self.seat { return Err(DomainError::AuthRequired); }
        if let Some((term, login, lead)) = &self.terminal {
            let current = svc.store.get_terminal(term.id)?;
            // resource_version also prevents role/workspace ABA while queued.
            if &current != term || &svc.recorded_login(&current)? != login
                || &svc.store.workspace_lead(self.workspace)? != lead
            {
                return Err(DomainError::AuthRequired);
            }
            svc.refuse_another_leads_login(&current, self.workspace)?;
        }
        Ok(())
    }
}
