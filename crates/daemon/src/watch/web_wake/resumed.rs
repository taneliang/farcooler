//! Work that a usage limit stopped has resumed (ov-2052): one wake, however
//! many runs, boards or providers.
//!
//! - **Resumed means still going `RESUMED_AFTER` later.** A run started again
//!   can stop at the limit again at once. If they all do, nothing resumed and
//!   nothing is said; nor is the stop told a second time (`web_news`).
//! - **Once per stop.** Runs of one stop can start again at different times.
//!   Those that follow after the owner was told are not news.
//! - **A run somebody retried by hand** isn't told: they know.
//!
//! Sent as a landing is (`news`): only to a browser that can read it, again
//! until the relay takes it, and kept in memory only.

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::Duration;

use farcooler_workflow::Phase;

use super::*;
use crate::engine_stuck::{LIMIT_ITEM, Resumed, provider_name};

/// How long runs started again have to meet the limit again. An agent at its
/// limit says so on its first request, seconds after it launches.
pub(in crate::watch) const RESUMED_AFTER: Duration = Duration::from_secs(2 * 60);

/// How long a resume nobody could be told of is still news.
const NEWS_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Default)]
pub(super) struct Resumes(Mutex<Untold>);

#[derive(Default)]
struct Untold {
    /// Runs started again, and when, which the owner hasn't been told of.
    runs: Vec<(i64, Resumed)>,
    /// When the owner was last told each provider's work resumed, by harness.
    told: BTreeMap<String, i64>,
    /// A sender has them.
    sending: bool,
}

impl Resumes {
    fn locked(&self) -> std::sync::MutexGuard<'_, Untold> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether a sender is at work.
    #[cfg(test)]
    pub(super) fn busy(&self) -> bool {
        self.locked().sending
    }

    /// Whether `provider`'s runs were started again and may yet stop again.
    pub(super) fn unsure(&self, provider: &str) -> bool {
        self.locked().runs.iter().any(|(_, r)| provider_name(&r.harness) == provider)
    }
}

/// The provider whose limit the needs-you item `id` is about, if it is one.
pub(super) fn limited(id: &str) -> Option<&str> {
    id.split_once(LIMIT_ITEM).map(|(_, provider)| provider)
}

/// The one key of `provider`'s limit, on every board.
pub(super) fn limit_key(provider: &str) -> String {
    format!("{LIMIT_ITEM}{provider}")
}

impl Watcher {
    /// The runner started these again because their provider's limit lifted.
    pub(crate) fn web_resumed(&self, resumed: &[Resumed]) {
        {
            let mut untold = self.web_wakes.resumes.locked();
            let now = now_millis();
            let new: Vec<_> = resumed.iter().filter(|r| untold.told.get(&r.harness).is_none_or(|told| r.stopped_ms > *told)).cloned().collect();
            untold.runs.extend(new.into_iter().map(|r| (now, r)));
        }
        self.web_send_resumed();
    }

    /// Tell what resumed, once it has shown it did, unless a sender already is.
    pub(super) fn web_send_resumed(&self) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        {
            let mut untold = self.web_wakes.resumes.locked();
            if untold.sending || untold.runs.is_empty() {
                return;
            }
            untold.sending = true;
        }
        let (me, after) = (self.me.clone(), self.timing().resumed_after);
        runtime.spawn(async move {
            loop {
                tokio::time::sleep(after).await;
                let Some(watcher) = me.upgrade() else { return };
                let resumes = &watcher.web_wakes.resumes;
                let looked = resumes.locked().runs.clone();
                let since = now_millis() - NEWS_MS;
                let going: Vec<Resumed> = looked.iter().filter(|(at, r)| *at > since && watcher.still_going(r)).map(|(_, r)| r.clone()).collect();
                let sent = if going.is_empty() {
                    Sent::Landed
                } else {
                    watcher.stop_is_over(&going);
                    watcher.send_news("resumed", Some(summary(&going)), &|| true).await
                };
                let mut untold = resumes.locked();
                if sent != Sent::Unreached {
                    // Any that came meanwhile are looked at next, unless they are of the stop just told.
                    untold.runs.drain(..looked.len());
                    for run in &going {
                        untold.told.insert(run.harness.clone(), now_millis());
                    }
                    let Untold { runs, told, .. } = &mut *untold;
                    runs.retain(|(_, r)| told.get(&r.harness).is_none_or(|at| r.stopped_ms > *at));
                    if !runs.is_empty() {
                        continue;
                    }
                }
                untold.sending = false;
                drop(untold);
                watcher.owed(sent);
                return;
            }
        });
    }

    /// Work did resume, so the next stop at these providers' limits is news again.
    fn stop_is_over(&self, going: &[Resumed]) {
        let mut told = self.web_wakes.told.lock().unwrap_or_else(|e| e.into_inner());
        for run in going {
            let key = limit_key(provider_name(&run.harness));
            if told.items.get(&key).is_some_and(|entry| entry.gone) {
                told.items.remove(&key);
            }
        }
    }

    /// Whether `run` hasn't stopped at a limit again since it was started.
    fn still_going(&self, run: &Resumed) -> bool {
        let state = self.service.store.workflow_state(&run.workspace).ok().flatten();
        !state.is_some_and(|s| s.items.get(&run.item).is_some_and(|i| i.phase == Phase::Failed && i.limit_stop.is_some()))
    }
}

/// "Work resumed", and which provider's limit lifted and what started again.
fn summary(going: &[Resumed]) -> Summary {
    let mut by_provider: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for run in going {
        let items = by_provider.entry(&run.harness).or_default();
        if !items.contains(&run.item.as_str()) {
            items.push(&run.item);
        }
    }
    let lines: Vec<Line> = by_provider
        .into_iter()
        .map(|(harness, mut items)| {
            items.sort_unstable();
            Line {
                id: format!("resumed:{harness}"),
                line: "Work resumed".to_string(),
                about: format!("{}'s usage limit lifted. Started again: {}.", provider_name(harness), items.join(", ")),
                ticket: None,
                terminal: None,
                workspace: None,
            }
        })
        .collect();
    Summary::new("resumed", u32::try_from(lines.len()).unwrap_or(u32::MAX), lines)
}
