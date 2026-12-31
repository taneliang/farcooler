//! What the runner's own process uses, logged once an hour (ov-2290).
//!
//! The service's totals count every build and agent it started, so they can't say whether a new runner costs more
//! than the last one. This is the daemon alone: its CPU over the hour as a share of one core, then what the parts of
//! it known to cost most used, so that two builds can be compared from their logs:
//!
//! ```text
//! runner CPU: 21.4% of a core over 60 min (12.9 user, 8.5 system); engine looks 1.2, pull requests 6.0, ...
//! ```
//!
//! A part's CPU is its threads' own time while they ran it, not the time it took. What the parts leave is everything
//! else. Commands the daemon ran and waited for (git, tmux) are given apart: they aren't in the total.
use std::future::{Future, poll_fn};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::Duration;

const EVERY: Duration = Duration::from_secs(60 * 60);

/// A part of the daemon's work, counted by the CPU it used since the daemon started.
pub struct Part { name: &'static str, nanos: AtomicU64 }

/// The engine's look at every board for work to start, about once a second.
pub(crate) static ENGINE_LOOKS: Part = Part::new("engine looks");
/// The pull request watch's reads of each board's plan.
pub static PULL_REQUESTS: Part = Part::new("pull requests");
/// Measuring the engine's worktrees and build folders.
pub(crate) static DISK_WALKS: Part = Part::new("disk walks");
/// The once-a-second reading of every terminal.
pub(crate) static TERMINALS: Part = Part::new("terminals");
static PARTS: [&Part; 4] = [&ENGINE_LOOKS, &PULL_REQUESTS, &DISK_WALKS, &TERMINALS];

/// This thread's CPU so far.
fn thread_nanos() -> u64 {
    let at = rustix::time::clock_gettime(rustix::time::ClockId::ThreadCPUTime);
    at.tv_sec as u64 * 1_000_000_000 + at.tv_nsec as u64
}

impl Part {
    const fn new(name: &'static str) -> Self { Self { name, nanos: AtomicU64::new(0) } }

    /// Run `work` on this thread, and count its CPU here.
    pub(crate) fn during<T>(&self, work: impl FnOnce() -> T) -> T {
        let before = thread_nanos();
        let done = work();
        self.nanos.fetch_add(thread_nanos().saturating_sub(before), Relaxed);
        done
    }

    /// Await `work`, and count here the CPU of each stretch it runs for. What other tasks use while it waits isn't its.
    /// It is boxed: the engine's futures are large, and one more copy of them on the stack overflowed it in a debug build.
    pub fn metered<F: Future>(&self, work: F) -> impl Future<Output = F::Output> {
        let mut work = Box::pin(work);
        poll_fn(move |cx| self.during(|| work.as_mut().poll(cx)))
    }
}

/// CPU used so far, in nanoseconds.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Used { user: u64, system: u64, commands: u64, parts: [u64; PARTS.len()] }

fn rusage(who: libc::c_int) -> (u64, u64) {
    // SAFETY: an all-zero rusage is a valid one, and `usage` is writable for getrusage to fill.
    let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
    // SAFETY: as above. On an error it stays zero.
    unsafe { libc::getrusage(who, &mut usage) };
    let nanos = |t: libc::timeval| t.tv_sec as u64 * 1_000_000_000 + t.tv_usec as u64 * 1_000;
    (nanos(usage.ru_utime), nanos(usage.ru_stime))
}

impl Used {
    fn now() -> Self {
        let ((user, system), children) = (rusage(libc::RUSAGE_SELF), rusage(libc::RUSAGE_CHILDREN));
        Self { user, system, commands: children.0 + children.1, parts: PARTS.map(|part| part.nanos.load(Relaxed)) }
    }

    /// What was used from `before` to this, over `took`, as the line in the log says it.
    fn since(&self, before: &Self, took: Duration) -> String {
        let share = |now: u64, then: u64| now.saturating_sub(then) as f64 * 100.0 / took.as_nanos().max(1) as f64;
        let (user, system) = (share(self.user, before.user), share(self.system, before.system));
        let parts: Vec<_> = PARTS.iter().zip(self.parts.iter().zip(before.parts))
            .map(|(part, (now, then))| format!("{} {:.1}", part.name, share(*now, then))).collect();
        format!("runner CPU: {:.1}% of a core over {} min ({user:.1} user, {system:.1} system); {}; commands it ran {:.1}",
            user + system, (took.as_secs() + 30) / 60, parts.join(", "), share(self.commands, before.commands))
    }
}

/// For the life of the daemon.
pub async fn run() {
    say_hourly(|line| tracing::info!("{line}")).await;
}

async fn say_hourly(mut say: impl FnMut(String)) {
    let (mut before, mut at) = (Used::now(), tokio::time::Instant::now());
    loop {
        tokio::time::sleep(EVERY).await;
        let (now, read) = (Used::now(), tokio::time::Instant::now());
        say(now.since(&before, read - at));
        (before, at) = (now, read);
    }
}

#[cfg(test)]
mod tests {
    use super::{EVERY, Part, Relaxed, Used, say_hourly, thread_nanos};

    /// Keep this thread busy for `nanos` of its own CPU, however loaded the machine is.
    fn burn(nanos: u64) {
        let start = thread_nanos();
        while thread_nanos() - start < nanos { std::hint::spin_loop(); }
    }

    #[test]
    fn the_line_gives_shares_of_a_core_for_the_time_between() {
        const SECOND: u64 = 1_000_000_000;
        let before = Used { user: 5 * SECOND, system: SECOND, commands: 0, parts: [SECOND, 0, 0, 0] };
        let now = Used { user: 725 * SECOND, system: 361 * SECOND, commands: 36 * SECOND, parts: [361 * SECOND, 36 * SECOND, 0, 0] };
        assert_eq!(now.since(&before, EVERY), "runner CPU: 30.0% of a core over 60 min (20.0 user, 10.0 system); \
            engine looks 10.0, pull requests 1.0, disk walks 0.0, terminals 0.0; commands it ran 1.0");
    }

    #[tokio::test]
    async fn a_part_counts_its_own_cpu_and_not_what_runs_while_it_waits() {
        let part = Part::new("test");
        let work = part.metered(async {
            burn(5_000_000);
            tokio::task::yield_now().await;
            burn(5_000_000);
        });
        // Both on this one thread: the other task runs while the part waits.
        tokio::join!(work, async { burn(200_000_000) });
        let counted = part.nanos.load(Relaxed);
        assert!((10_000_000..100_000_000).contains(&counted), "{counted}");
        assert!(Used::now().user + Used::now().system >= 210_000_000, "the process's own CPU wasn't read");
    }

    #[tokio::test(start_paused = true)]
    async fn it_is_said_once_an_hour() {
        let mut said = Vec::new();
        let _ = tokio::time::timeout(EVERY * 3 + EVERY / 2, say_hourly(|line| said.push(line))).await;
        assert_eq!(said.len(), 3, "{said:?}");
        assert!(said.iter().all(|line| line.contains("over 60 min")), "{said:?}");
    }
}
