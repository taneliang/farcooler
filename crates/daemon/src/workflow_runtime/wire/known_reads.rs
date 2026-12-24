//! What each kind of `workflow.get` last read, answered while it is read again (ov-2162).
//!
//! A read is made of SQLite pages, stop receipts, process tails and pinned files, and on a disk busy with builds
//! any of them can take many seconds. The caller of one doesn't wait that out. It waits `GRACE` for a new read, and
//! after that it is answered with the last one, marked with when that was read, while the new one goes on beside it.
//!
//! Identical reads share one: a caller joins the read under way if nothing was written since that began, so a caller
//! that just changed something never gets a reply from before its own change without it being marked. Otherwise it
//! joins the one read that follows. So however often a slow read is asked for again, one runs and one waits.
//!
//! A read whose every caller has gone is given up at its next step, and one still waiting to start never does.
use std::collections::HashMap;
use std::hash::Hash;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tokio::sync::watch;
use super::{Error, Result, now};

/// How long a caller waits for a new read when an earlier one can answer it.
pub(in crate::workflow_runtime) const GRACE: Duration = Duration::from_millis(500);

/// A finished read, and when it began.
pub(in crate::workflow_runtime) struct Known<T> {
    pub read: T,
    pub as_of_ms: i64,
    began: Instant,
}

pub(in crate::workflow_runtime) struct Answer<T> {
    pub known: Arc<Known<T>>,
    /// How old the answer is, when it isn't a new read.
    pub age: Option<Duration>,
}

pub(in crate::workflow_runtime) struct KnownReads<K, T>(Arc<Mutex<HashMap<K, Entry<T>>>>);
impl<K, T> Clone for KnownReads<K, T> { fn clone(&self) -> Self { Self(self.0.clone()) } }
impl<K, T> Default for KnownReads<K, T> { fn default() -> Self { Self(Arc::default()) } }

struct Entry<T> {
    known: Option<Arc<Known<T>>>,
    running: Option<Arc<Flight<T>>>,
    next: Option<Arc<Flight<T>>>,
}
impl<T> Default for Entry<T> { fn default() -> Self { Self { known: None, running: None, next: None } } }

struct Flight<T> {
    /// Who wants it, changed only under the map's lock.
    wanted: Mutex<Wanted>,
    outcome: watch::Sender<Option<Outcome<T>>>,
    /// Why it failed, for the first caller to ask: an error isn't `Clone`.
    failure: Mutex<Option<Error>>,
}
#[derive(Default)]
struct Wanted {
    callers: usize,
    /// A caller was answered with an earlier read and left this one to replace it.
    kept: bool,
    /// The store's count of ended writes when it began.
    writes: u64,
    given_up: bool,
}
enum Outcome<T> { Read(Arc<Known<T>>), Failed, GivenUp }
impl<T> Clone for Outcome<T> {
    fn clone(&self) -> Self {
        match self { Self::Read(known) => Self::Read(known.clone()), Self::Failed => Self::Failed, Self::GivenUp => Self::GivenUp }
    }
}
impl<T> Flight<T> {
    fn new() -> Arc<Self> {
        Arc::new(Self { wanted: Mutex::default(), outcome: watch::Sender::new(None), failure: Mutex::default() })
    }
    fn wanted(&self) -> MutexGuard<'_, Wanted> { self.wanted.lock().unwrap_or_else(PoisonError::into_inner) }
}

/// One caller's interest in a flight, given up when the caller goes.
struct Interest<T>(Arc<Flight<T>>);
impl<T> Interest<T> {
    fn new(flight: &Arc<Flight<T>>) -> Self {
        flight.wanted().callers += 1;
        Self(flight.clone())
    }
}
impl<T> Drop for Interest<T> { fn drop(&mut self) { self.0.wanted().callers -= 1; } }

/// What a read asks between its steps: whether anybody still wants it.
pub(in crate::workflow_runtime) struct StillWanted<'a>(&'a dyn Fn() -> bool);
impl StillWanted<'_> {
    pub(in crate::workflow_runtime) fn check(&self) -> Result<()> {
        if (self.0)() { Ok(()) } else { Err(Error::Refused("nobody is waiting for this read")) }
    }
    /// For a read with one caller, who is waiting for it in place.
    pub(in crate::workflow_runtime) fn always() -> StillWanted<'static> { StillWanted(&|| true) }
}

impl<K, T> KnownReads<K, T> where K: Clone + Eq + Hash + Send + 'static, T: Send + Sync + 'static {
    fn entries(&self) -> MutexGuard<'_, HashMap<K, Entry<T>>> { self.0.lock().unwrap_or_else(PoisonError::into_inner) }

    /// The answer for `key`: a new read if it comes within `GRACE`, else the last one. Only a first read, with
    /// nothing before it to answer with, is waited for. `writes` counts what `read` reads being changed.
    pub(in crate::workflow_runtime) async fn get(
        &self, key: K, writes: impl Fn() -> u64 + Clone + Send + 'static,
        read: impl Fn(&StillWanted) -> Result<T> + Clone + Send + 'static,
    ) -> Result<Answer<T>> {
        let asked = Instant::now();
        loop {
            let (interest, known) = self.join(&key, writes.clone(), read.clone());
            let mut outcome = interest.0.outcome.subscribe();
            let finished = async { outcome.wait_for(Option::is_some).await.ok().and_then(|o| o.clone()) };
            let outcome = match known {
                None => finished.await,
                Some(known) => match crate::request_executor::timeout(GRACE.saturating_sub(asked.elapsed()), finished).await {
                    Some(outcome) => outcome,
                    None => {
                        interest.0.wanted().kept = true;
                        // It may have finished since; the map holds the newest.
                        let known = self.entries().get(&key).and_then(|e| e.known.clone()).unwrap_or(known);
                        let age = (known.began < asked).then(|| known.began.elapsed());
                        return Ok(Answer { known, age });
                    }
                },
            };
            match outcome {
                Some(Outcome::Read(known)) => return Ok(Answer { known, age: None }),
                // Given up between its last caller leaving and this one arriving: ask again.
                Some(Outcome::GivenUp) => continue,
                Some(Outcome::Failed) | None => return Err(interest.0.failure.lock().unwrap_or_else(PoisonError::into_inner).take()
                    .unwrap_or(Error::Refused("workflow read failed"))),
            }
        }
    }

    fn join(&self, key: &K, writes: impl Fn() -> u64 + Send + 'static, read: impl Fn(&StillWanted) -> Result<T> + Send + 'static)
        -> (Interest<T>, Option<Arc<Known<T>>>)
    {
        let mut entries = self.entries();
        let entry = entries.entry(key.clone()).or_default();
        let known = entry.known.clone();
        let Some(running) = &entry.running else {
            let flight = Flight::new();
            let interest = Interest::new(&flight);
            flight.wanted().writes = writes();
            entry.running = Some(flight.clone());
            drop(entries);
            self.fly(key.clone(), flight, writes, read);
            return (interest, known);
        };
        let current = { let wanted = running.wanted(); !wanted.given_up && wanted.writes == writes() };
        let flight = if current { running } else { entry.next.get_or_insert_with(Flight::new) };
        (Interest::new(flight), known)
    }

    /// Run `flight`, then the one that waited for it, on a thread that may block.
    fn fly(&self, key: K, mut flight: Arc<Flight<T>>, writes: impl Fn() -> u64 + Send + 'static, read: impl Fn(&StillWanted) -> Result<T> + Send + 'static) {
        let reads = self.clone();
        tokio::task::spawn_blocking(move || loop {
            let (as_of_ms, began) = (now(), Instant::now());
            let wanted = || {
                let mut wanted = flight.wanted();
                wanted.given_up |= wanted.callers == 0 && !wanted.kept;
                !wanted.given_up
            };
            let result = catch_unwind(AssertUnwindSafe(|| read(&StillWanted(&wanted))))
                .unwrap_or(Err(Error::Refused("workflow read worker failed")));
            let mut entries = reads.entries();
            let entry = entries.entry(key.clone()).or_default();
            let outcome = match result {
                Ok(read) => {
                    let known = Arc::new(Known { read, as_of_ms, began });
                    entry.known = Some(known.clone());
                    Outcome::Read(known)
                }
                Err(_) if flight.wanted().given_up => Outcome::GivenUp,
                Err(error) => {
                    tracing::debug!(%error, "a workflow read failed");
                    *flight.failure.lock().unwrap_or_else(PoisonError::into_inner) = Some(error);
                    Outcome::Failed
                }
            };
            let next = entry.next.take().filter(|next| { let next = next.wanted(); next.callers > 0 || next.kept });
            if let Some(next) = &next { next.wanted().writes = writes(); }
            entry.running = next.clone();
            drop(entries);
            flight.outcome.send_replace(Some(outcome));
            let Some(next) = next else { return };
            flight = next;
        });
    }
}

#[cfg(test)]
#[path = "known_reads_tests.rs"]
mod tests;
