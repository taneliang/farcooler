//! Time as a copy of `Exec` reads it: its effects' stamps, and the test clock its waits run on.
use std::time::Duration;
use tokio::time::Instant;
use super::{Exec, now};

impl Exec {
    /// The sweep's clock, moved on by the time this effect has been running.
    pub(crate) fn clock_ms(&self) -> i64 {
        match self.launched {
            Some((at, started)) => at.saturating_add(i64::try_from(self.clock.now().saturating_duration_since(started).as_millis()).unwrap_or(i64::MAX)),
            None => now(),
        }
    }
    /// The deadline `after` from now on this copy's clock.
    pub(in crate::workflow_runtime) fn due_in(&self, after: Duration) -> Instant { self.clock.now() + after }
    /// Whether `deadline` has come on this copy's clock.
    pub(in crate::workflow_runtime) fn is_due(&self, deadline: Instant) -> bool { self.clock.now() >= deadline }
    /// The sweep's stamps: `now_ms`, moved on by this copy's clock since the call.
    pub(in crate::workflow_runtime) fn stamps(&self, now_ms: i64) -> impl Fn() -> i64 + Send + Sync + use<> {
        let (clock, from) = (self.clock.clone(), self.clock.now());
        move || now_ms.saturating_add(i64::try_from(clock.now().saturating_duration_since(from).as_millis()).unwrap_or(i64::MAX))
    }
}

#[cfg(test)]
impl Exec {
    /// Run this copy's waits on a clock that stands still until a test moves it.
    pub(crate) fn on_clock(&mut self, clock: &crate::clock::TestClock) {
        self.clock = std::sync::Arc::new(clock.clone());
        self.seams.test_clock = Some((clock.clone(), Duration::from_millis(20)));
    }
    /// How far `pump` moves the test clock each time a wait falls asleep: zero leaves it standing still.
    pub(crate) fn drive_by(&mut self, step: Duration) {
        if let Some((_, by)) = &mut self.seams.test_clock { *by = step; }
    }
}
