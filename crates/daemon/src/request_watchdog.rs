//! The watchdog's thread and clock do not depend on any Tokio worker.
//!
//! A heartbeat on the runtime ticks every second; the watchdog's own thread
//! reads it every second. When it stops for `STALLED_AFTER` the runner is
//! frozen. Each freeze is logged when it passes that, and again when it ends,
//! with its length and the longest request in flight during it (ov-1500:
//! before, 265 freezes in one evening all read as "about 10 s"). The freezes
//! of the last hour are kept for the runner's health check (`recent`).
//!
//! A shorter stop, over `PAUSED_AFTER`, is a pause (ov-2239): a phone notices
//! a dead link in seconds, so a pause is logged with what held it, as it is
//! seen (the request, the threads that were running or in the kernel, and the
//! machine's pressure), and again when it ends.
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, LazyLock, Mutex, atomic::{AtomicU64, Ordering}};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const STALLED_AFTER: Duration = Duration::from_secs(10);
const PAUSED_AFTER: Duration = Duration::from_secs(2);
/// How often each heartbeat ticks and the watchdog looks.
const BEAT: Duration = Duration::from_millis(250);
/// How far back the health check reports freezes.
pub const REPORTED_FOR: Duration = Duration::from_secs(60 * 60);
static ACTIVE: LazyLock<Mutex<HashMap<u64, Call>>> = LazyLock::new(Mutex::default);
/// Requests that finished after `STALLED_AFTER`, until the watchdog reads them.
static LATE: LazyLock<Mutex<Vec<(&'static str, Duration)>>> = LazyLock::new(Mutex::default);
static FREEZES: LazyLock<Mutex<Freezes>> = LazyLock::new(Mutex::default);
static NEXT: AtomicU64 = AtomicU64::new(0);

/// Requests a client asks the runner to hold (`agent.rows_follow` and
/// `workspace.chats`, up to 25 s): long by design, so never a freeze's worst nor logged as late.
const HELD_BY_DESIGN: &[&str] = &["agent.rows_follow", "workspace.chats"];

struct Call {
    method: &'static str,
    started: Instant,
    reported: bool,
}

pub(crate) struct Request(u64);

impl Request {
    pub(crate) fn begin(method: &str) -> Self {
        use farcooler_protocol::method::Method;
        let method = Method::parse(method).map_or("unknown", Method::name);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        ACTIVE.lock().unwrap().insert(id, Call { method, started: Instant::now(), reported: false });
        Self(id)
    }
}

/// A request reported as still in flight is logged again when it ends, with
/// how long it really took.
impl Drop for Request {
    fn drop(&mut self) {
        let Some(call) = ACTIVE.lock().unwrap().remove(&self.0) else { return };
        let elapsed = call.started.elapsed();
        if elapsed >= STALLED_AFTER && !HELD_BY_DESIGN.contains(&call.method) {
            tracing::warn!(method = call.method, elapsed_ms = elapsed.as_millis(), "runner request finished late");
            LATE.lock().unwrap().push((call.method, elapsed));
        }
    }
}

fn overdue(calls: &mut HashMap<u64, Call>, now: Instant) -> Vec<(&'static str, Duration)> {
    calls.values_mut().filter_map(|call| {
        let elapsed = now.saturating_duration_since(call.started);
        if elapsed < STALLED_AFTER || call.reported { return None; }
        call.reported = true;
        Some((call.method, elapsed))
    }).collect()
}

/// One freeze of the runner's executor, from its last heartbeat before to its
/// first after.
#[derive(Debug, Clone, PartialEq)]
pub struct Freeze {
    /// When it ended, in Unix milliseconds.
    pub ended_ms: i64,
    pub length: Duration,
    /// The longest request in flight during it, and how long it had run.
    pub worst: Option<(&'static str, Duration)>,
}

/// What one look at the heartbeat found.
#[derive(Debug, PartialEq)]
enum Seen {
    /// The heartbeat stopped `STALLED_AFTER` ago, and still has.
    Stalled(Duration),
    /// A freeze ended.
    Ended(Freeze),
}

/// The heartbeat as the watchdog last saw it, and the freeze under way.
struct Watch {
    /// How long without a beat is a freeze.
    after: Duration,
    tick: u64,
    beat: Instant,
    /// The freeze under way, once it passed `STALLED_AFTER`: the longest
    /// request seen in it so far.
    frozen: Option<Option<(&'static str, Duration)>>,
}

impl Watch {
    fn new(now: Instant) -> Watch {
        Watch::after(now, STALLED_AFTER)
    }

    fn after(now: Instant, after: Duration) -> Watch {
        Watch { after, tick: 0, beat: now, frozen: None }
    }

    /// One look, at `now` (Unix `now_ms`), with the heartbeat at `tick`.
    /// `slowest` is the longest request in flight or finished since the last
    /// look.
    fn look(&mut self, now: Instant, now_ms: i64, tick: u64, slowest: Option<(&'static str, Duration)>) -> Option<Seen> {
        let stalled_for = now.saturating_duration_since(self.beat);
        if tick != self.tick {
            self.tick = tick;
            self.beat = now;
            let worst = match self.frozen.take() {
                Some(worst) => worst,
                // The watchdog didn't run either: the whole process stopped.
                None if self.after < STALLED_AFTER && stalled_for >= self.after => None,
                None => return None,
            };
            return Some(Seen::Ended(Freeze { ended_ms: now_ms, length: stalled_for, worst: longer(worst, slowest) }));
        }
        if stalled_for < self.after {
            return None;
        }
        match &mut self.frozen {
            Some(worst) => {
                *worst = longer(*worst, slowest);
                None
            }
            None => {
                self.frozen = Some(slowest);
                Some(Seen::Stalled(stalled_for))
            }
        }
    }
}

fn longer(a: Option<(&'static str, Duration)>, b: Option<(&'static str, Duration)>) -> Option<(&'static str, Duration)> {
    match (a, b) {
        (Some(a), Some(b)) => Some(if b.1 > a.1 { b } else { a }),
        (a, b) => a.or(b),
    }
}

/// The longest of the requests in flight at `now` and those finished late,
/// leaving out the ones held by design.
fn slowest(calls: &HashMap<u64, Call>, late: Vec<(&'static str, Duration)>, now: Instant) -> Option<(&'static str, Duration)> {
    calls.values()
        .filter(|c| !HELD_BY_DESIGN.contains(&c.method))
        .map(|c| (c.method, now.saturating_duration_since(c.started)))
        .chain(late)
        .fold(None, |worst, c| longer(worst, Some(c)))
}

/// The freezes that ended within `REPORTED_FOR`, oldest first.
#[derive(Default)]
pub struct Freezes(VecDeque<Freeze>);

impl Freezes {
    pub fn note(&mut self, freeze: Freeze) {
        self.0.push_back(freeze);
    }

    /// What the health check says of the last `REPORTED_FOR` at `now_ms`, if
    /// the runner froze in it. Older freezes are let go.
    pub fn recent(&mut self, now_ms: i64) -> Option<Recent> {
        let window = REPORTED_FOR.as_millis() as i64;
        self.0.retain(|f| now_ms - f.ended_ms < window);
        let last = self.0.back()?;
        Some(Recent {
            count: self.0.len(),
            longest: self.0.iter().map(|f| f.length).max().unwrap_or_default(),
            last_ended_ms: last.ended_ms,
            worst: self.0.iter().fold(None, |worst, f| longer(worst, f.worst)),
        })
    }
}

/// The runner's freezes in the last hour.
#[derive(Debug, Clone, PartialEq)]
pub struct Recent {
    pub count: usize,
    pub longest: Duration,
    pub last_ended_ms: i64,
    pub worst: Option<(&'static str, Duration)>,
}

impl Recent {
    /// The health check's sentence for it, at `now_ms`.
    pub fn sentence(&self, now_ms: i64) -> String {
        let times = if self.count == 1 { "once".to_string() } else { format!("{} times", self.count) };
        let ago = ((now_ms - self.last_ended_ms).max(0) / 60_000) as u64;
        let ago = match ago {
            0 => "less than a minute ago".to_string(),
            1 => "1 minute ago".to_string(),
            n => format!("{n} minutes ago"),
        };
        let worst = self.worst.map_or(String::new(), |(method, d)| format!(" The slowest request was {method}, at {}.", seconds(d)));
        format!(
            "The runner froze {times} in the last hour, the longest for {}; the last ended {ago}. Requests waited \
             until each freeze ended.{worst}",
            seconds(self.longest)
        )
    }
}

fn seconds(d: Duration) -> String {
    format!("{} s", d.as_secs())
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// The runner's freezes in the last hour, for its health check.
pub fn recent() -> Option<Recent> {
    FREEZES.lock().ok()?.recent(now_ms())
}

/// What a pause was held by, read as it is seen: the longest request in
/// flight, this process's threads that were on a CPU or waiting in the kernel
/// (Linux), and how much of the last ten seconds something waited for a CPU,
/// the disk or memory.
fn held_by(slowest: Option<(&'static str, Duration)>) -> String {
    let request = slowest.map_or_else(|| "no request".into(), |(m, d)| format!("{m} at {} ms", d.as_millis()));
    let me = std::fs::read_link("/proc/thread-self").ok().and_then(|p| p.file_name().map(|n| n.to_os_string()));
    let mut threads: std::collections::BTreeMap<String, usize> = Default::default();
    for task in std::fs::read_dir("/proc/self/task").into_iter().flatten().flatten() {
        if Some(task.file_name()) == me {
            continue;
        }
        let Ok(stat) = std::fs::read_to_string(task.path().join("stat")) else { continue };
        let Some((name, rest)) = stat.split_once('(').and_then(|(_, s)| s.rsplit_once(") ")) else { continue };
        let state = rest.chars().next().unwrap_or('?');
        if !matches!(state, 'R' | 'D') {
            continue;
        }
        let wchan = std::fs::read_to_string(task.path().join("wchan")).unwrap_or_default();
        let wchan = if wchan.is_empty() || wchan == "0" { String::new() } else { format!(" in {wchan}") };
        *threads.entry(format!("{name} {state}{wchan}")).or_default() += 1;
    }
    let mut threads: Vec<_> = threads.into_iter().collect();
    threads.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
    let threads = threads.iter().take(6).map(|(t, n)| format!("{n}x {t}")).collect::<Vec<_>>().join(", ");
    let pressure = |what: &str| {
        let text = std::fs::read_to_string(format!("/proc/pressure/{what}")).ok()?;
        let some = text.lines().find(|l| l.starts_with("some "))?;
        Some(format!("{what} {}", some.split_whitespace().find_map(|f| f.strip_prefix("avg10="))?))
    };
    let pressure = ["cpu", "io", "memory"].into_iter().filter_map(pressure).collect::<Vec<_>>().join(" ");
    format!("{request}; threads: {}; pressure: {pressure}", if threads.is_empty() { "none busy" } else { &threads })
}

/// Say a pause of `executor`, as `watch` sees it begin and end.
fn pause(executor: &str, watch: &mut Watch, now: Instant, tick: u64, slowest: Option<(&'static str, Duration)>) {
    match watch.look(now, now_ms(), tick, slowest) {
        Some(Seen::Stalled(so_far)) => {
            tracing::warn!(executor, elapsed_ms = so_far.as_millis(), held_by = %held_by(slowest), "the runner paused");
        }
        Some(Seen::Ended(freeze)) => {
            let worst = freeze.worst.map_or("", |(m, _)| m);
            // Said again here: a pause this thread slept through is seen only as it ends, and the pressure of
            // the last ten seconds still covers it.
            tracing::warn!(executor, length_ms = freeze.length.as_millis(), worst_method = worst, held_by = %held_by(slowest), "the runner resumed after a pause");
        }
        None => {}
    }
}

/// A heartbeat on `executor`.
fn heartbeat(executor: &tokio::runtime::Handle) -> Arc<AtomicU64> {
    let beat = Arc::new(AtomicU64::new(0));
    let heartbeat = beat.clone();
    executor.spawn(async move {
        loop {
            heartbeat.fetch_add(1, Ordering::Relaxed);
            tokio::time::sleep(BEAT).await;
        }
    });
    beat
}

/// Watch the executor `requests` are served on, and the one this is called on,
/// which does the rest. A freeze of the second is logged and no more: no
/// request waits for it (ov-2162).
pub fn start(requests: &tokio::runtime::Handle) {
    let beat = heartbeat(requests);
    let work_beat = heartbeat(&tokio::runtime::Handle::current());
    if let Err(error) = std::thread::Builder::new().name("request-watchdog".into()).spawn(move || {
        let mut watch = Watch::new(Instant::now());
        let mut work = Watch::new(Instant::now());
        let mut request_pauses = Watch::after(Instant::now(), PAUSED_AFTER);
        let mut work_pauses = Watch::after(Instant::now(), PAUSED_AFTER);
        loop {
            std::thread::sleep(BEAT);
            let now = Instant::now();
            let late = std::mem::take(&mut *LATE.lock().unwrap());
            let (calls, slowest) = {
                let mut active = ACTIVE.lock().unwrap();
                let slowest = slowest(&active, late, now);
                (overdue(&mut active, now), slowest)
            };
            pause("requests", &mut request_pauses, now, beat.load(Ordering::Relaxed), slowest);
            pause("work", &mut work_pauses, now, work_beat.load(Ordering::Relaxed), slowest);
            match watch.look(now, now_ms(), beat.load(Ordering::Relaxed), slowest) {
                Some(Seen::Stalled(stalled_for)) => tracing::error!(elapsed_ms = stalled_for.as_millis(), "runner request executor stalled"),
                Some(Seen::Ended(freeze)) => {
                    let (method, worst) = freeze.worst.map_or(("", 0), |(m, d)| (m, d.as_millis()));
                    tracing::error!(length_ms = freeze.length.as_millis(), worst_method = method, worst_ms = worst, "runner request executor resumed");
                    FREEZES.lock().unwrap().note(freeze);
                }
                None => {}
            }
            if let Some(Seen::Ended(freeze)) = work.look(now, now_ms(), work_beat.load(Ordering::Relaxed), None) {
                tracing::warn!(length_ms = freeze.length.as_millis(), "the runner's own work stalled; requests did not wait for it");
            }
            for (method, elapsed) in calls {
                tracing::warn!(method, elapsed_ms = elapsed.as_millis(), "runner request still in flight");
            }
        }
    }) {
        tracing::error!(%error, "cannot start runner request watchdog");
    }
}

#[cfg(test)]
#[path = "request_watchdog_tests.rs"]
mod tests;
