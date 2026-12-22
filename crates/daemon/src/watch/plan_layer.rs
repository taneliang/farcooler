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

    /// Schedules `landing_changed` for `workspace`, off the caller (ov-1765). Reading the landings
    /// parses the workflow state and reads each ticket and CI, which an engine commit or an RPC
    /// handler must not pay inline, so the pass runs on a blocking thread after a short wait that
    /// folds a burst of announces into one. An announce that arrives while a pass runs makes it
    /// run once more, so the last change is always told.
    pub(super) fn announce_landings_changed(&self, workspace: Uuid) {
        {
            let mut pending = self.landings_pending.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(rerun) = pending.get_mut(&workspace) {
                *rerun = true;
                return;
            }
            pending.insert(workspace, false);
        }
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            self.landings_pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&workspace);
            return;
        };
        let me = self.me.clone();
        runtime.spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            let _ = tokio::task::spawn_blocking(move || {
                let Some(watcher) = me.upgrade() else { return };
                // Clears the board's mark if a pass panics, so the board is not left unannounced
                // for good. A pass that ends normally clears it itself, under the same lock as
                // its check for a rerun, so an announce in between is never lost.
                struct Clear<'a>(&'a Watcher, Uuid);
                impl Drop for Clear<'_> {
                    fn drop(&mut self) { self.0.landings_pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.1); }
                }
                let clear = Clear(&watcher, workspace);
                loop {
                    watcher.landings_pending.lock().unwrap_or_else(|e| e.into_inner()).insert(workspace, false);
                    watcher.tell_landings_changed(workspace);
                    let mut pending = watcher.landings_pending.lock().unwrap_or_else(|e| e.into_inner());
                    if pending.get(&workspace) != Some(&true) {
                        pending.remove(&workspace);
                        drop(pending);
                        std::mem::forget(clear);
                        return;
                    }
                }
            }).await;
        });
    }

    /// `landing_changed` for each landing on `workspace` that differs from what it last told, so a
    /// page holding the landing replaces it without a read (ov-1765). A board never told of
    /// before announces its landings that are still moving, since a page may hold an older copy of
    /// one from before this runner started; its finished ones are read when a page opens. Only one
    /// pass per board runs at a time (see `announce_landings_changed`), and no lock is held
    /// while the landings are read.
    pub(crate) fn tell_landings_changed(&self, workspace: Uuid) {
        let (first, known) = {
            let told = self.landings_told.lock().unwrap_or_else(|e| e.into_inner());
            (!told.contains_key(&workspace), told.get(&workspace).cloned().unwrap_or_default())
        };
        // A failed read records nothing, so the change is told on the next announce.
        let Ok((prints, changed)) = self.service.store.landing_changes(workspace, &known, first) else { return };
        self.landings_told.lock().unwrap_or_else(|e| e.into_inner()).insert(workspace, prints.into_iter().collect());
        // Main turning red or green may change no landing here, so it is looked at on every pass.
        self.web_main();
        for entry in changed {
            let _ = self.events.send(Event {
                event_id: bytes::Bytes::copy_from_slice(Uuid::now_v7().as_bytes()),
                sequence: 0,
                payload: Some(event::Payload::LandingChanged(farcooler_protocol::v1::LandingChanged {
                    workspace_id: id_bytes(workspace),
                    landing: Some(crate::landing_pb::pb_landing_entry(&entry)),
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

#[cfg(test)]
#[path = "landing_changed_tests.rs"]
mod landing_changed_tests;
