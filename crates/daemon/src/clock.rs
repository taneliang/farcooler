//! Time as the daemon's timers read it, so a test can set it (ov-1794). How to use it: `clock.md`, beside this file.
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;

pub(crate) type Sleep = Pin<Box<dyn Future<Output = ()> + Send>>;

pub(crate) trait Clock: Send + Sync {
    fn now(&self) -> Instant;
    /// Ready once `time` has passed on this clock, counted from this call.
    fn sleep(&self, time: Duration) -> Sleep;
    /// Unix milliseconds, for a time of this process's own that a restart reads back.
    fn unix_millis(&self) -> i64;
}

/// Tokio's clock, which production runs on.
struct SystemClock;
impl Clock for SystemClock {
    fn now(&self) -> Instant { Instant::now() }
    fn sleep(&self, time: Duration) -> Sleep { Box::pin(tokio::time::sleep(time)) }
    fn unix_millis(&self) -> i64 { unix_now() }
}
fn unix_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
pub(crate) fn system() -> Arc<dyn Clock> { Arc::new(SystemClock) }

#[cfg(test)]
pub(crate) use test::TestClock;

#[cfg(test)]
mod test {
    use super::{Clock, Sleep};
    use std::{sync::Arc, time::Duration};
    use tokio::time::Instant;
    use tokio::sync::watch;

    #[derive(Default)]
    struct Time {
        passed: Duration,
        /// When each live sleep wakes, as time passed since the clock was made.
        sleepers: Vec<Duration>,
    }

    /// Stands still until [`advance`](Self::advance) is called. Unlike tokio's paused time it never moves on its own,
    /// so a test can wait on real processes and sockets without a timeout running out underneath it.
    #[derive(Clone)]
    pub(crate) struct TestClock {
        start: Instant,
        unix: i64,
        time: Arc<watch::Sender<Time>>,
    }

    impl TestClock {
        pub(crate) fn new() -> Self { Self { start: Instant::now(), unix: super::unix_now(), time: Arc::new(watch::Sender::default()) } }

        /// Move time on, waking every sleep that is now due. A woken task runs when the caller next awaits.
        pub(crate) fn advance(&self, by: Duration) { self.time.send_modify(|time| time.passed += by); }

        /// Whether something is asleep that `advance(within)` would wake, now.
        pub(crate) fn sleeping(&self, within: Duration) -> bool {
            let time = self.time.borrow();
            time.sleepers.iter().any(|&wake| wake > time.passed && wake <= time.passed + within)
        }

        /// Wait until something is asleep that `advance(within)` would wake. Call it before advancing, so the sleep
        /// exists, and after, to know that a loop has done its work and gone back to sleep.
        pub(crate) async fn asleep(&self, within: Duration) {
            let mut time = self.time.subscribe();
            let due = |time: &Time| time.sleepers.iter().any(|&wake| wake > time.passed && wake <= time.passed + within);
            // A hang guard, in real time.
            tokio::time::timeout(Duration::from_secs(10), time.wait_for(due)).await
                .unwrap_or_else(|_| panic!("nothing went to sleep for {within:?} or less")).expect("the clock lives");
        }
    }

    impl TestClock {
        /// Move time on by `step` each time something falls asleep for `step` or less, for as long as it is polled:
        /// a wait that polls and sleeps runs through its sleeps as fast as its work lets it, and the time it counts
        /// is still the clock's. A longer sleep (a once-a-second rescan) waits for the test to advance. It never
        /// ends, so race it against the work.
        pub(crate) async fn drive(&self, step: Duration) -> std::convert::Infallible {
            let mut time = self.time.subscribe();
            loop {
                time.wait_for(|time| time.sleepers.iter().any(|&wake| wake > time.passed && wake <= time.passed + step)).await.expect("the clock lives");
                self.advance(step);
                // Let the woken sleep leave the list before looking for the next one.
                tokio::task::yield_now().await;
            }
        }
    }

    impl Clock for TestClock {
        fn now(&self) -> Instant { self.start + self.time.borrow().passed }

        fn unix_millis(&self) -> i64 { self.unix + self.time.borrow().passed.as_millis() as i64 }

        fn sleep(&self, length: Duration) -> Sleep {
            let mut changes = self.time.subscribe();
            let mut wake = Duration::ZERO;
            self.time.send_modify(|time| { wake = time.passed + length; time.sleepers.push(wake); });
            let registered = Registered(self.time.clone(), wake);
            Box::pin(async move {
                let _registered = registered;
                let _ = changes.wait_for(|time| time.passed >= wake).await;
            })
        }
    }

    /// Takes a sleep off the list when it ends, whether it finished or was dropped.
    struct Registered(Arc<watch::Sender<Time>>, Duration);
    impl Drop for Registered {
        fn drop(&mut self) {
            self.0.send_modify(|time| {
                if let Some(at) = time.sleepers.iter().position(|&wake| wake == self.1) { time.sleepers.swap_remove(at); }
            });
        }
    }

    /// The time a restart reads back is the host's, not this process's own (ov-1851).
    #[test]
    fn the_system_clocks_unix_millis_is_the_hosts_time() {
        let host = || std::time::UNIX_EPOCH.elapsed().expect("after 1970").as_millis() as i64;
        let before = host();
        let at = super::system().unix_millis();
        assert!(before <= at && at <= host(), "{at} from {before}");
    }
}
