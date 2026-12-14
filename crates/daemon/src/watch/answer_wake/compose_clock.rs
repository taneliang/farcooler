//! ov-1851: the compose tests' clock. A composed message's own waits (a held
//! message's retries, the wait for its Enter and its parking) run on a
//! `TestClock` that only the test moves. What a real process does (the
//! stand-in drawing and logging, tmux, the store a task writes) is polled
//! for, with a hang guard: nothing here waits a fixed time for it, and no
//! test reads how long anything took.

use super::*;
use crate::clock::TestClock;
use crate::watch::Timing;
use crate::watch::answer_wake::compose::held::{Napper, Teller, Wait, naps};

/// The longest a test waits for something real before it fails.
const HANG: Duration = Duration::from_secs(30);

/// One look later. For a test whose loop has work of its own each time round.
pub(super) async fn pause() {
    tokio::time::sleep(Duration::from_millis(10)).await;
}

/// Wait until `done`, failing with `what` after `HANG`.
pub(super) async fn until(what: impl Fn() -> String, mut done: impl FnMut() -> bool) {
    let guard = async {
        while !done() {
            pause().await;
        }
    };
    if tokio::time::timeout(HANG, guard).await.is_err() {
        panic!("never {}", what());
    }
}

/// Put `b`'s composed messages' waits on a clock of the test's own, at the
/// daemon's timing but for the space between two sends.
pub(super) fn on_clock(b: &Board) -> TestClock {
    let clock = TestClock::new();
    b.watcher.on_clock(&clock);
    b.watcher.with_timing(|t| t.told_spacing = Timing::SHORT);
    clock
}

/// Move the clock `by`, which must wake `who`, and wait until it has tried
/// and gone back to sleep, or `over` says it has stopped.
async fn tick(clock: &TestClock, who: Napper, by: Duration, over: impl Fn() -> bool) {
    until(|| format!("asleep for {by:?} or less"), || over() || (naps(who) > 0 && clock.sleeping(by))).await;
    if over() {
        return;
    }
    let before = naps(who);
    clock.advance(by);
    until(|| format!("asleep again after {by:?}"), || naps(who) > before || over()).await;
}

/// One try of the message waiting in `terminal`'s box for its Enter, the
/// clock moved `by`.
pub(super) async fn wait_tick(b: &Board, clock: &TestClock, terminal: Uuid, by: Duration) {
    tick(clock, Wait(terminal), by, || b.svc.store.compose_waits().unwrap().is_empty()).await;
}

/// One retry of `terminal`'s held messages by its teller, the clock moved `by`.
pub(super) async fn retry(b: &Board, clock: &TestClock, terminal: Uuid, by: Duration) {
    tick(clock, Teller(terminal), by, || !b.svc.store.holds_compose(terminal).unwrap()).await;
}

/// Move the clock `step` each time something sleeps that it would wake, until
/// `done`.
pub(super) async fn run_until(clock: &TestClock, step: Duration, what: impl Fn() -> String, mut done: impl FnMut() -> bool) {
    until(what, || {
        let done = done();
        if !done && clock.sleeping(step) {
            clock.advance(step);
        }
        done
    })
    .await;
}
