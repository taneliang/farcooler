//! Landings as the wire carries them: `Landing`, `LandingEntry` and their parts. Held outside the
//! composition layer so the watcher can build `landing_changed` without reaching into `rpc` (ov-1765).

use farcooler_protocol::v1 as pb;
use farcooler_store::landing_phase::LandingPhase;
use farcooler_store::landings::{Landing, LandingState, Route, landing_title};
use farcooler_store::plan_read::LandingView;
use farcooler_store::plan_read::Spend;

fn id_bytes(id: uuid::Uuid) -> bytes::Bytes {
    bytes::Bytes::copy_from_slice(id.as_bytes())
}

pub(crate) fn pb_spend(s: &Spend) -> pb::Spend {
    pb::Spend {
        input_tokens: s.input_tokens,
        output_tokens: s.output_tokens,
        cache_read_tokens: s.cache_read_tokens,
        cache_write_tokens: s.cache_write_tokens,
        cost_micros: s.cost_micros,
        runs: s.runs,
        unmeasured_agents: s.unmeasured_agents,
        shared_agents: s.shared_agents,
    }
}

fn pb_route(r: Route) -> pb::LandingRoute {
    match r {
        Route::Push => pb::LandingRoute::Push,
        Route::PullRequest => pb::LandingRoute::PullRequest,
        Route::Ask => pb::LandingRoute::Ask,
    }
}

fn pb_landing_state(s: LandingState) -> pb::LandingState {
    match s {
        LandingState::Open => pb::LandingState::Open,
        LandingState::Gating => pb::LandingState::Gating,
        LandingState::Pushed => pb::LandingState::Pushed,
        LandingState::Green => pb::LandingState::Green,
        LandingState::Red => pb::LandingState::Red,
        LandingState::Landed => pb::LandingState::Landed,
        LandingState::Dropped => pb::LandingState::Dropped,
    }
}

/// A landing as the wire carries it, with nothing derived.
pub(crate) fn pb_landing(l: &Landing) -> pb::Landing {
    pb::Landing {
        id: id_bytes(l.id),
        workspace_id: id_bytes(l.workspace_id),
        number: l.number,
        route: pb_route(l.route) as i32,
        base: l.base.clone(),
        pushed_sha: l.pushed_sha.clone(),
        state: pb_landing_state(l.state) as i32,
        state_since: l.state_since,
        lander_id: l.lander_id.map(id_bytes),
        collecting: l.collecting,
        actor: l.actor.clone(),
        created_at: l.created_at,
        landed_at: l.landed_at,
        resource_version: l.resource_version,
        task_ids: l.tickets.iter().map(|id| id_bytes(*id)).collect(),
        ci_subject: l.ci_subject().unwrap_or_default(),
        title: landing_title(l),
        summary: String::new(),
        phase: pb::LandingPhase::Unspecified as i32,
        phase_since: 0,
        spend: None,
        reason: None,
    }
}

fn pb_phase(p: LandingPhase) -> pb::LandingPhase {
    match p {
        LandingPhase::WaitingForPreviousLanding => pb::LandingPhase::WaitingForPreviousLanding,
        LandingPhase::WaitingForMain => pb::LandingPhase::WaitingForMain,
        LandingPhase::WaitingForTickets => pb::LandingPhase::WaitingForTickets,
        LandingPhase::Integrating => pb::LandingPhase::Integrating,
        LandingPhase::GatingLocally => pb::LandingPhase::GatingLocally,
        LandingPhase::WaitingForCi => pb::LandingPhase::WaitingForCi,
        LandingPhase::CiFailed => pb::LandingPhase::CiFailed,
        LandingPhase::ReadyToLand => pb::LandingPhase::ReadyToLand,
        LandingPhase::Landed => pb::LandingPhase::Landed,
        LandingPhase::Stalled => pb::LandingPhase::Stalled,
        LandingPhase::Dropped => pb::LandingPhase::Dropped,
    }
}

/// A landing in the plan read: the landing, with the title, summary, phase
/// and lander's spend the read derived.
pub(crate) fn pb_landing_view(v: &LandingView) -> pb::Landing {
    let mut wire = pb_landing(&v.landing);
    wire.title = v.title.clone();
    wire.summary = v.summary.clone();
    wire.phase = pb_phase(v.phase) as i32;
    wire.phase_since = v.phase_since;
    wire.reason = v.reason.clone();
    wire.spend = v.landing.lander_id.map(|_| pb_spend(&v.spend));
    wire
}

/// A landing as `landing.list` and `landing_changed` carry it (ov-1765).
pub(crate) fn pb_landing_entry(e: &farcooler_store::workflow_overlay::LandingEntry) -> pb::LandingEntry {
    use farcooler_store::workflow_overlay::StepProgress as P;
    pb::LandingEntry {
        landing: Some(pb_landing_view(&e.view)),
        version: e.version,
        steps: e.steps.iter().map(|s| pb::LandingStep {
            id: s.id.clone(),
            kind: s.kind.clone(),
            progress: (match s.progress {
                P::Done => pb::LandingStepProgress::Done,
                P::Active => pb::LandingStepProgress::Active,
                P::Waiting => pb::LandingStepProgress::Waiting,
                P::Failed => pb::LandingStepProgress::Failed,
                P::Pending => pb::LandingStepProgress::Pending,
            }) as i32,
        }).collect(),
        commits: e.commits.iter().map(|(task, key, sha, title, rounds)| pb::LandingCommit {
            task_id: id_bytes(*task), key: key.clone(), sha: sha.clone(), title: title.clone(), review_rounds: *rounds,
        }).collect(),
    }
}
