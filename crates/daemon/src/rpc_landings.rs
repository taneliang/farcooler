//! Landings as the plan read carries them: the engine's landing groups. This file
//! converts `Plan.landings` and `Plan.ci` for `plan.get`.
//!
//! The old writes, `landing.start` and `landing.set`, are gone (ov-960): the
//! workflow engine lands.

use farcooler_protocol::v1 as pb;
use farcooler_store::board_ci::{CiRead, CiStatus};
use farcooler_store::landing_phase::LandingPhase;
use farcooler_store::landings::{Landing, LandingState, Route, landing_title};
use farcooler_store::plan_read::LandingView;

pub(crate) use crate::landing_pb::{pb_landing_entry, pb_landing_view};

/// A CI read as the wire carries it.
pub(crate) fn pb_ci(r: &CiRead) -> pb::BoardCiRead {
    pb::BoardCiRead {
        subject: r.subject.clone(),
        sha: r.sha.clone(),
        status: (match r.status {
            CiStatus::Passed => pb::BoardCiStatus::Passed,
            CiStatus::Failed => pb::BoardCiStatus::Failed,
            CiStatus::Running => pb::BoardCiStatus::Running,
            CiStatus::Queued => pb::BoardCiStatus::Queued,
            CiStatus::Superseded => pb::BoardCiStatus::Superseded,
            CiStatus::None => pb::BoardCiStatus::None,
            CiStatus::Unknown => pb::BoardCiStatus::Unknown,
        }) as i32,
        url: r.url.clone(),
        jobs: r
            .jobs
            .iter()
            .map(|j| pb::BoardCiJob { name: j.name.clone(), state: j.state.clone(), url: j.url.clone() })
            .collect(),
        fetched_at: r.fetched_at,
        changed_at: r.changed_at,
        asked_at: r.asked_at,
    }
}

