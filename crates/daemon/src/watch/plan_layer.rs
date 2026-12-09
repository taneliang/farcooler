//! The announce for the plan layer (ov-268), and the plan's glance the
//! count notice carries to the relay (ov-310).

use farcooler_protocol::v1::{Event, event};
use farcooler_store::models::Actor;
use uuid::Uuid;

use super::Watcher;
use crate::wire::id_bytes;

impl Watcher {
    /// A theme, a lane or the plan on a board was written.
    ///
    /// Carries the board, the actor and the plan's revision (ov-1764), at most
    /// one event per 250 ms a board: a client with the Plan view open reads
    /// `plan.get since=<revision>`. Not
    /// `task_changed`, since no task moved and that event wakes managers.
    pub fn announce_plan_changed(&self, workspace: Uuid, actor: Actor) {
        self.announce_plan_parts(workspace, actor, super::plan_revision::Parts::ALL);
    }

    /// `landing_changed` for each landing on `workspace` that differs from what it last told, so a
    /// page holding the landing replaces it without a read (ov-1765). A board never told of
    /// before announces its landings that are still moving, since a page may hold an older copy of
    /// one from before this runner started; its finished ones are read when a page opens.
    pub(super) fn announce_landings_changed(&self, workspace: Uuid) {
        let Ok(now) = self.service.store.landing_fingerprints(workspace) else { return };
        let (changed, first) = {
            let mut told = self.landings_told.lock().unwrap_or_else(|e| e.into_inner());
            let first = !told.contains_key(&workspace);
            let known = told.entry(workspace).or_default();
            let changed: Vec<Uuid> = now.iter().filter(|(id, print)| known.get(id) != Some(print)).map(|(id, _)| *id).collect();
            *known = now.into_iter().collect();
            (changed, first)
        };
        for id in changed {
            let Ok(Some(entry)) = self.service.store.landing_entry(workspace, id) else { continue };
            let finished = matches!(entry.view.landing.state, farcooler_store::landings::LandingState::Landed | farcooler_store::landings::LandingState::Dropped);
            if first && finished { continue; }
            let _ = self.events.send(Event {
                event_id: bytes::Bytes::copy_from_slice(Uuid::now_v7().as_bytes()),
                sequence: 0,
                payload: Some(event::Payload::LandingChanged(farcooler_protocol::v1::LandingChanged {
                    workspace_id: id_bytes(workspace),
                    landing: Some(crate::rpc_landings::pb_landing_entry(&entry)),
                })),
            });
        }
    }

    /// Every board with a plan, as the glance says it (`plan_glance`).
    /// `None` when the store can't be read, which sends nothing. The
    /// needs-you list is gathered only when some board has a plan.
    pub(crate) async fn plan_glance(&self) -> Option<Vec<crate::plan_glance::BoardGlance>> {
        let now = std::time::SystemTime::now();
        let now_ms = now.duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        let planned = crate::plan_glance::planned(&self.service.store, now_ms).ok()?;
        if planned.is_empty() {
            return Some(Vec::new());
        }
        let asks = self.service.store.theme_asks().ok()?;
        let inputs = crate::needs_you::gather(&self.service, self).await.ok()?;
        Some(crate::plan_glance::boards(planned, &crate::needs_you::assemble(&inputs, now), &asks))
    }

    /// Whether `glance` is news to the relay: not the last one it took.
    pub(crate) fn plan_moved(&self, glance: &Option<Vec<crate::plan_glance::BoardGlance>>) -> bool {
        glance.is_some() && *self.last_plan.lock().unwrap_or_else(|e| e.into_inner()) != *glance
    }

    /// Note that the relay now holds `glance`: once a notice carrying it
    /// landed, as `told` is for the count.
    pub(crate) fn told_plan(&self, glance: Option<Vec<crate::plan_glance::BoardGlance>>) {
        if glance.is_some() {
            *self.last_plan.lock().unwrap_or_else(|e| e.into_inner()) = glance;
        }
    }
}
