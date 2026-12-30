//! `plan.sections` (ov-1758): what runs, what is next and why it waits, the initiatives and the standing rulings, for
//! the web's Plan. Where `plan.get` answers the board's whole plan, this answers four short lists, and of those only
//! the ones whose digest isn't the caller's.
//!
//! It decides membership and order, which paging needs; the words and glyphs are the client core's
//! (`glacier_plan`). Facts come from three places: the open tickets (`plan_sections` in the store), the engine's live
//! state (`CommandHandle::plan_facts`, or the stored state while no engine runs), and the agents at work.

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::Arc;

use farcooler_core::Result;
use farcooler_protocol::v1 as pb;
use farcooler_store::agents::AgentRole;
use farcooler_store::models::TaskStatus;
use farcooler_store::plan_agents::AgentView;
use farcooler_store::plan_sections::OpenTicket;
use farcooler_workflow::{Item, Phase, Progression, Reviewer, StageKind, State};
use uuid::Uuid;

use super::{doing_now, live_working, pb_counts, pb_role, pb_status};
use crate::service::Service;
use crate::task_ops::required_id;
use crate::watch::Watcher;
use crate::wire::id_bytes;
use crate::workflow_runtime::PlanFacts;

/// The tickets that are next a read answers unless it asks for more, and at most.
const NEXT: usize = 50;
const NEXT_MAX: usize = 1000;
/// Decided for you shows two at a time (ov-1751).
const RULINGS: usize = 2;
/// The longest a line of somebody's words is sent: a row draws one line of it.
const WORDS: usize = 240;

pub(super) async fn read(svc: &Arc<Service>, watcher: &Arc<Watcher>, p: pb::PlanSectionsRequest) -> Result<pb::PlanSections> {
    let workspace = required_id(&p.workspace_id)?;
    // Before anything is read, so places that move during it are told of.
    watcher.plan_revisions.reads_slots(workspace);
    let facts = engine(svc, workspace).await;
    compose(svc, watcher, workspace, p, facts).await
}

/// The sections, from the engine's `facts` and what the store holds now.
async fn compose(
    svc: &Arc<Service>,
    watcher: &Arc<Watcher>,
    workspace: Uuid,
    p: pb::PlanSectionsRequest,
    facts: PlanFacts,
) -> Result<pb::PlanSections> {
    let tickets = svc.store.open_tickets(workspace)?;
    let agents = svc.store.agents_at_work(workspace, &|t| live_working(svc, t))?;
    watcher.follow_lapse(workspace, agents.iter().filter_map(AgentView::lapses_at).min());
    let runs = runs(svc, workspace, &facts, &tickets);

    let (mut running, mut next) = (Vec::new(), Vec::new());
    for ticket in &tickets {
        let run = runs.get(&ticket.id);
        let agent = agents.iter().find(|a| {
            a.agent.role != AgentRole::Orchestrator
                && (a.working || ticket.status == TaskStatus::InProgress)
                && a.tickets.iter().any(|t| t.task_id == ticket.id)
        });
        let mut row = row(ticket, run, &facts);
        if let Some(agent) = agent {
            row.agent_role = pb_role(agent.agent.role) as i32;
            row.doing = line(&doing_now(svc, watcher, agent).await);
        }
        let runs_now = match run {
            Some(run) => executing(&run.item.phase),
            None => agent.is_some() && ticket.status != TaskStatus::NeedsDecision,
        };
        if runs_now {
            running.push(row);
        } else {
            let rank = if row.asks { 0 } else if run.is_some() || ticket.status != TaskStatus::Todo { 1 } else { 2 };
            next.push((rank, row));
        }
    }
    // Stable, so each rank keeps the board's order.
    next.sort_by_key(|(rank, _)| *rank);
    let total = next.len() as u32;
    let limit = if p.next_limit == 0 { NEXT } else { (p.next_limit as usize).min(NEXT_MAX) };

    let mut running = pb::PlanRunning {
        digest: 0,
        slots_used: facts.slots.map(|(used, _)| used as u32),
        slots: facts.slots.map(|(_, cap)| cap as u32),
        tickets: running,
    };
    running.digest = digest(&running);
    let mut next = pb::PlanNext { digest: 0, tickets: next.into_iter().take(limit).map(|(_, row)| row).collect(), total };
    next.digest = digest(&next);
    let mut initiatives = pb::PlanInitiatives {
        digest: 0,
        initiatives: svc.store.live_initiatives(workspace)?.into_iter().map(|i| pb::PlanInitiative {
            theme_id: id_bytes(i.id),
            name: i.name,
            outcome: line(&i.outcome),
            next: i.next,
            owner_ask: line(&i.owner_ask),
            paused: i.paused,
            counts: Some(pb_counts(&i.counts)),
            closed_next: i.closed_next,
            closed_story: i.closed_story,
            place: i.place,
        }).collect(),
    };
    initiatives.digest = digest(&initiatives);
    let (standing, standing_total) = svc.store.standing_rulings(workspace, RULINGS)?;
    let mut rulings = pb::PlanRulings {
        digest: 0,
        rulings: standing.iter().map(crate::rpc_rulings::pb_ruling).collect(),
        total: standing_total as u32,
    };
    rulings.digest = digest(&rulings);
    Ok(pb::PlanSections {
        running: (running.digest != p.running).then_some(running),
        next: (next.digest != p.next).then_some(next),
        initiatives: (initiatives.digest != p.initiatives).then_some(initiatives),
        rulings: (rulings.digest != p.rulings).then_some(rulings),
    })
}

/// What a section says, as a number that is never 0 (which says the caller holds none).
pub(super) fn digest(section: &impl prost::Message) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    section.encode_to_vec().hash(&mut hasher);
    hasher.finish().max(1)
}

/// The first line of `text`, cut to what a row could show.
fn line(text: &str) -> String {
    let first = text.trim().lines().next().unwrap_or_default().trim_end();
    if first.chars().count() <= WORDS {
        return first.into();
    }
    first.chars().take(WORDS - 1).chain(['…']).collect()
}

/// The engine's live state for the board. While no engine runs, or it can't be read, the stored state with the waits
/// `plan.get` lays on it, and no places: nothing executes then.
async fn engine(svc: &Arc<Service>, workspace: Uuid) -> PlanFacts {
    let board = workspace.to_string();
    if let Some(handle) = svc.workflow_handle() {
        match handle.plan_facts(board.clone()).await {
            Ok(facts) => return facts,
            Err(error) => tracing::warn!(%error, "the engine's live state is unreadable for the Plan"),
        }
    }
    let mut state = svc.store.workflow_state(&board).ok().flatten();
    if let Some(state) = &mut state {
        if let Err(error) = svc.store.workflow_project_disk_waits(state) {
            tracing::warn!(%error, "workflow disk waits unreadable");
        }
        for item in state.items.values_mut() {
            crate::engine_stuck::project_leftover_wait(&board, item);
            if matches!(item.phase, Phase::Running | Phase::Starting | Phase::Stalled | Phase::WaitingQuestion) {
                item.phase = item.execution.as_ref().map_or(Phase::WaitingSlot, |e| e.phase.clone());
            }
        }
    }
    PlanFacts { state, in_line: Default::default(), slots: None }
}

/// A ticket's engine run as the Plan reads it.
struct Run<'a> {
    /// The item whose step it is at: its own, the one it follows, or its landing group.
    id: &'a str,
    item: &'a Item,
    landing: bool,
    /// The tickets its own run waits for.
    after: Vec<String>,
}

/// Each open ticket's run. A card the engine only tracks has none.
fn runs<'a>(svc: &Service, workspace: Uuid, facts: &'a PlanFacts, tickets: &[OpenTicket]) -> HashMap<Uuid, Run<'a>> {
    let Some(state) = &facts.state else { return HashMap::new() };
    let by_key: HashMap<String, Uuid> = tickets.iter().map(|t| (t.key.to_ascii_lowercase(), t.id)).collect();
    let mut out = HashMap::new();
    for (id, own) in &state.items {
        if own.group_of.is_some() || own.definition.is_ticket() || matches!(own.phase, Phase::Done | Phase::Cancelled) {
            continue;
        }
        // A run may have been started by the card's id or a key it had before.
        let task = by_key.get(&id.to_ascii_lowercase()).copied()
            .or_else(|| svc.store.workflow_item_task(&workspace.to_string(), id).ok().flatten());
        let Some(task) = task else { continue };
        let (lead_id, lead) = own.follows.as_ref().and_then(|lead| state.items.get_key_value(lead)).unwrap_or((id, own));
        let group = lead.grouped_in.as_ref().and_then(|g| state.items.get_key_value(g))
            .filter(|(_, g)| g.group_of.is_some() && !matches!(g.phase, Phase::Done | Phase::Cancelled));
        let (at, item) = group.unwrap_or((lead_id, lead));
        let landing = group.is_some() || matches!(lead.phase, Phase::WaitingJoin | Phase::Joined);
        out.insert(task, Run { id: at, item, landing, after: unfinished(state, lead) });
    }
    out
}

/// The tickets `item` depends on that haven't finished.
fn unfinished(state: &State, item: &Item) -> Vec<String> {
    let done = |id: &String| {
        state.items.get(id).is_some_and(|i| i.phase == Phase::Done) || state.archive.get(id).is_some_and(|i| i.phase == Phase::Done)
    };
    item.dependencies.iter().filter(|id| !done(id)).cloned().collect()
}

/// Something of the run is happening now. `plan_facts` has laid what it observed on the phase, so a run that only
/// intends to run reads as waiting for a slot.
fn executing(phase: &Phase) -> bool {
    matches!(phase, Phase::Running | Phase::Starting | Phase::Stalled | Phase::WaitingQuestion | Phase::Cancelling)
}

/// Whether the run's step waits for a person. One that waits for the orchestrator doesn't.
fn asks(item: &Item) -> bool {
    let Some(stage) = item.definition.stages.get(item.stage) else { return false };
    match item.phase {
        Phase::WaitingQuestion => true,
        Phase::WaitingApproval => matches!(&stage.progression, Progression::AwaitApproval { principal } if principal != "orchestrator"),
        Phase::WaitingReview => matches!(stage.kind, StageKind::Review(Reviewer::Person(_))),
        _ => false,
    }
}

fn row(ticket: &OpenTicket, run: Option<&Run>, facts: &PlanFacts) -> pb::PlanTicket {
    let mut row = pb::PlanTicket {
        task_id: id_bytes(ticket.id),
        key: ticket.key.clone(),
        title: ticket.title.clone(),
        status: pb_status(ticket.status),
        status_since: ticket.status_since,
        after: ticket.blocked_by.clone(),
        question: line(&ticket.question),
        ..Default::default()
    };
    let executes = run.is_some_and(|r| executing(&r.item.phase));
    row.asks = (ticket.status == TaskStatus::NeedsDecision && !executes) || run.is_some_and(|r| asks(r.item));
    let (Some(run), Some(state)) = (run, &facts.state) else { return row };
    let stages = &run.item.definition.stages;
    row.run = crate::plan_run::run_of(state, run.id).map(|mut r| {
        r.reason = r.reason.map(|reason| line(&reason));
        r
    });
    row.step = (run.item.stage + 1).min(stages.len()) as u32;
    row.steps = stages.len() as u32;
    row.step_id = stages.get(run.item.stage).map(|s| s.id.clone()).unwrap_or_default();
    row.landing = run.landing;
    if run.item.group_of.is_some() {
        let check = run.item.execution.as_ref().and_then(|view| view.landing_check.as_ref());
        row.checking = check.map(|c| line(&c.label)).unwrap_or_default();
        // The step's own time: its current check's is shorter, and would read as the landing starting over.
        row.step_since = run.item.since_ms;
    }
    for key in &run.after {
        if !row.after.iter().any(|k| k.eq_ignore_ascii_case(key)) {
            row.after.push(key.clone());
        }
    }
    row.for_slot = facts.in_line.contains(run.id);
    row
}

#[cfg(test)]
#[path = "sections_tests.rs"]
mod tests;
