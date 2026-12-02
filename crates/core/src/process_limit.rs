//! The per-user process limit (ov-1501).
//!
//! macOS lets one user run `kern.maxprocperuid` processes (4000 on this runner's Mac). Four engine builds and a
//! landing check came near it on Nov 26, and for 25 seconds every `fork` the runner made failed with EAGAIN:
//! tmux and git could not start, so terminals and landings failed with a generic error nobody could act on.
//!
//! Two things here. `headroom` counts this user's processes against the limit, so the engine can hold a new
//! build, test or landing check while too few are left. `note_spawn_failure` remembers a spawn that failed
//! for this reason, so the runner's health and Needs You can say "process limit reached" rather than nothing.
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// How a spawn refused by the process limit is named in health and Needs You.
pub const PROCESS_LIMIT_REACHED: &str = "Process limit reached.";

/// How long a refused spawn stays reported after the last one.
pub const REPORTED_FOR: Duration = Duration::from_secs(10 * 60);

/// This user's processes and how many the system allows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Headroom {
    pub used: usize,
    pub limit: usize,
}

impl Headroom {
    pub fn left(&self) -> usize { self.limit.saturating_sub(self.used) }
}

/// True when `error` is a spawn the process limit refused. `fork` fails with EAGAIN when the user is at
/// `kern.maxprocperuid` (or `RLIMIT_NPROC` on Linux); nothing else a spawn does returns it.
pub fn is_process_limit(error: &std::io::Error) -> bool {
    #[cfg(unix)]
    { error.raw_os_error() == Some(libc::EAGAIN) }
    #[cfg(not(unix))]
    { let _ = error; false }
}

/// The last spawns the process limit refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refused {
    /// What could not start the last time: `tmux`, `git` or a build's command.
    pub program: String,
    /// Refusals since the first one of this run of them.
    pub count: u32,
    pub first_ms: i64,
    pub last_ms: i64,
}

impl Refused {
    /// What health and Needs You say.
    pub fn sentence(&self, limit: Option<usize>) -> String {
        let times = if self.count == 1 { "once".to_owned() } else { format!("{} times", self.count) };
        let limit = limit.map_or_else(String::new, |n| format!(" of {n}"));
        // Whole minutes, rounded up: the first refusal to the last.
        let window = match ((self.last_ms - self.first_ms).max(0) + 59_999) / 60_000 {
            0 | 1 => "minute".to_owned(),
            minutes => format!("{minutes} minutes"),
        };
        format!("{PROCESS_LIMIT_REACHED} The runner's user is at its process limit{limit}, so the runner could not \
            start {} ({times} in the last {window}). Terminals and landings fail until processes end. Engine builds \
            wait for room on their own; end stray builds or test processes to free it sooner.", self.program)
    }
}

/// Spawns refused by the process limit, newest kept.
#[derive(Default)]
pub struct Recorder(Mutex<Option<Refused>>);

impl Recorder {
    pub const fn new() -> Self { Self(Mutex::new(None)) }

    /// Remember a failed spawn of `program` at `now_ms` when the process limit refused it. True when it did.
    pub fn note(&self, program: &str, error: &std::io::Error, now_ms: i64) -> bool {
        if !is_process_limit(error) { return false; }
        if let Ok(mut last) = self.0.lock() {
            let window = REPORTED_FOR.as_millis() as i64;
            *last = Some(match last.take() {
                Some(prior) if now_ms - prior.last_ms < window =>
                    Refused { program: program.into(), count: prior.count.saturating_add(1), first_ms: prior.first_ms, last_ms: now_ms },
                _ => Refused { program: program.into(), count: 1, first_ms: now_ms, last_ms: now_ms },
            });
        }
        true
    }

    /// The refusals still worth reporting at `now_ms`.
    pub fn recent(&self, now_ms: i64) -> Option<Refused> {
        let last = self.0.lock().ok()?.clone()?;
        (now_ms - last.last_ms < REPORTED_FOR.as_millis() as i64).then_some(last)
    }
}

static RECORDER: Recorder = Recorder::new();

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// Remember a spawn of `program` that failed with `error`, and log it by name when the process limit refused
/// it. True when it did.
pub fn note_spawn_failure(program: &str, error: &std::io::Error) -> bool {
    let limited = RECORDER.note(program, error, now_ms());
    if limited { tracing::warn!(program, "process limit reached: spawn refused with EAGAIN"); }
    limited
}

/// The runner's recent refused spawns, for health and Needs You.
pub fn recent() -> Option<Refused> { RECORDER.recent(now_ms()) }

/// This user's processes and limit now, or `None` where they can't be read (the caller then doesn't wait).
pub fn headroom() -> Option<Headroom> {
    Some(Headroom { used: count_user_processes()?, limit: user_limit()? })
}

/// How many processes the system lets this user run: the lower of the per-user limit and this process's
/// `RLIMIT_NPROC`, which is what a `fork` from here is held to.
pub fn user_limit() -> Option<usize> {
    #[cfg(unix)]
    {
        let mut rlimit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
        // SAFETY: getrlimit writes one rlimit into the struct it is given.
        let rlimit = (unsafe { libc::getrlimit(libc::RLIMIT_NPROC, &mut rlimit) } == 0
            && rlimit.rlim_cur != libc::RLIM_INFINITY).then_some(rlimit.rlim_cur as usize);
        let system = system_per_user_limit();
        match (rlimit, system) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }
    #[cfg(not(unix))]
    { None }
}

#[cfg(target_os = "macos")]
fn system_per_user_limit() -> Option<usize> {
    let mut value: libc::c_int = 0;
    let mut size = std::mem::size_of::<libc::c_int>();
    let mut name = [libc::CTL_KERN, libc::KERN_MAXPROCPERUID];
    // SAFETY: the name is two ints and the out buffer one c_int, whose size is passed.
    let ok = unsafe { libc::sysctl(name.as_mut_ptr(), 2, (&mut value as *mut libc::c_int).cast(), &mut size, std::ptr::null_mut(), 0) } == 0;
    (ok && value > 0).then_some(value as usize)
}

#[cfg(not(target_os = "macos"))]
fn system_per_user_limit() -> Option<usize> { None }

/// How many processes this user runs now. The limit counts by real user id.
pub fn count_user_processes() -> Option<usize> {
    #[cfg(target_os = "macos")]
    {
        /// libproc.h's `PROC_RUID_ONLY`.
        const PROC_RUID_ONLY: u32 = 5;
        // SAFETY: getuid cannot fail.
        let uid = unsafe { libc::getuid() };
        // SAFETY: a null buffer asks only for the size the list needs.
        let bytes = unsafe { libc::proc_listpids(PROC_RUID_ONLY, uid, std::ptr::null_mut(), 0) };
        if bytes <= 0 { return None; }
        // Room for processes started between the two calls.
        let mut pids = vec![0 as libc::pid_t; bytes as usize / std::mem::size_of::<libc::pid_t>() + 256];
        let size = (pids.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int;
        // SAFETY: the buffer is `size` bytes of pid_t.
        let filled = unsafe { libc::proc_listpids(PROC_RUID_ONLY, uid, pids.as_mut_ptr().cast(), size) };
        if filled <= 0 { return None; }
        Some(pids[..filled as usize / std::mem::size_of::<libc::pid_t>()].iter().filter(|&&pid| pid > 0).count())
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: getuid cannot fail.
        let uid = unsafe { libc::getuid() };
        let count = std::fs::read_dir("/proc").ok()?.flatten()
            .filter(|entry| entry.file_name().to_str().is_some_and(|name| name.bytes().all(|b| b.is_ascii_digit())))
            .filter(|entry| entry.metadata().is_ok_and(|meta| meta.uid() == uid))
            .count();
        Some(count)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    { None }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn eagain() -> std::io::Error { std::io::Error::from_raw_os_error(libc::EAGAIN) }

    #[test]
    fn only_eagain_is_the_process_limit() {
        let recorder = Recorder::new();
        assert!(!recorder.note("tmux", &std::io::Error::from_raw_os_error(libc::ENOENT), 0));
        assert_eq!(recorder.recent(0), None);
        assert!(recorder.note("tmux", &eagain(), 1_000));
        assert!(recorder.note("git", &eagain(), 61_000));
        let refused = recorder.recent(61_000).unwrap();
        assert_eq!((refused.program.as_str(), refused.count, refused.first_ms), ("git", 2, 1_000));
        let said = refused.sentence(Some(4000));
        assert!(said.starts_with(PROCESS_LIMIT_REACHED) && said.contains("of 4000") && said.contains("could not start git")
            && said.contains("2 times in the last minute)"), "{said}");
    }

    #[test]
    fn a_refusal_stops_being_reported_after_its_window() {
        let recorder = Recorder::new();
        recorder.note("tmux", &eagain(), 0);
        let window = REPORTED_FOR.as_millis() as i64;
        assert!(recorder.recent(window - 1).is_some());
        assert_eq!(recorder.recent(window), None);
        // A new run of refusals counts from one again.
        recorder.note("tmux", &eagain(), window + 5);
        assert_eq!(recorder.recent(window + 5).unwrap().count, 1);
    }

    #[test]
    fn this_users_processes_are_counted_against_a_limit() {
        let headroom = headroom();
        if cfg!(target_os = "macos") { assert!(headroom.is_some(), "macOS always says both"); }
        let Some(headroom) = headroom else { return };
        // This test's own process is one of them.
        assert!(headroom.used >= 1 && headroom.limit > 0, "{headroom:?}");
    }
}
