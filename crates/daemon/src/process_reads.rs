//! A kernel process query can wait for another process to finish exec. Keep
//! queries off Tokio and its shared blocking pool, with independent capacity
//! for display scans, ancestry, and individual process reads.
use std::sync::{Arc, Condvar, Mutex, OnceLock, mpsc};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

type Job = Box<dyn FnOnce() + Send>;

pub(crate) struct Lane {
    workers: OnceLock<Option<mpsc::SyncSender<Job>>>,
    available: Mutex<usize>,
    free_sync: Condvar,
    free_async: Notify,
    width: usize,
    name: &'static str,
    deadline: Duration,
    /// A lane a test made to time its own deadline, which `budget` leaves as it is.
    exact: bool,
}

/// How long a unit test's process read may take, in place of the production
/// deadline (ov-1539). The deadlines bound a read the kernel holds while
/// another process finishes exec; on a loaded 3-core CI runner a read that
/// is merely slow missed them too, and a caller seat came back `Unreadable`
/// or a send `process_unreadable`, failing tests about something else. A test
/// that checks what a missed deadline does stalls the read on purpose
/// (`StalledRead`, `STALLED_PS`) or makes its own lane (`Lane::exact`).
#[cfg(test)]
pub(crate) const TEST_DEADLINE: Duration = Duration::from_secs(20);

/// `production`, or `TEST_DEADLINE` in a unit test build.
pub(crate) fn deadline(production: Duration) -> Duration {
    #[cfg(test)]
    let production = production.max(TEST_DEADLINE);
    production
}

pub(crate) static TOPOLOGY: Lane = Lane::new("process-topology", 4, Duration::from_millis(200));
pub(crate) static DETAILS: Lane = Lane::new("process-details", 4, Duration::from_millis(100));
pub(crate) static ARGUMENTS: Lane = Lane::new("process-arguments", 4, Duration::from_millis(100));
pub(crate) static LABELS: Lane = Lane::new("process-labels", 1, Duration::from_millis(500));
// Log discovery can wait on subprocesses without using the caller-attribution lane.
pub(crate) static LOG_TOPOLOGY: Lane = Lane::new("log-topology", 2, Duration::from_millis(200));
pub(crate) static OPEN_FILES: Lane = Lane::new("process-open-files", 2, Duration::from_secs(1));

/// One process's executable and argv, with a deadline independent of the caller.
pub(crate) fn command_of(pid: i32) -> Option<(String, String)> {
    ARGUMENTS.read(move || read_command_of(pid)).flatten()
}

#[cfg(target_os = "macos")]
pub(crate) fn read_command_of(pid: i32) -> Option<(String, String)> {
    let buf = procargs2(pid)?;
    let path = buf.get(4..)?.split(|&b| b == 0).next().map(|p| String::from_utf8_lossy(p).into_owned()).unwrap_or_default();
    Some((path, parse_procargs2(&buf)?))
}

/// The same on Linux: `/proc/<pid>/exe` and `cmdline`. A node program can
/// rewrite its `cmdline` (`process.title`); the executable link still names
/// the binary.
#[cfg(target_os = "linux")]
pub(crate) fn read_command_of(pid: i32) -> Option<(String, String)> {
    let raw = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    let args: Vec<String> = raw.split(|&b| b == 0).filter(|a| !a.is_empty()).map(|a| String::from_utf8_lossy(a).into_owned()).collect();
    let args = args.join(" ");
    let exe = std::fs::read_link(format!("/proc/{pid}/exe")).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    (!args.trim().is_empty() || !exe.is_empty()).then_some((exe, args))
}

/// No in-process reader elsewhere: never known.
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(crate) fn read_command_of(_pid: i32) -> Option<(String, String)> {
    None
}

/// The kernel's `KERN_PROCARGS2` buffer for `pid`.
#[cfg(target_os = "macos")]
pub(crate) fn procargs2(pid: i32) -> Option<Vec<u8>> {
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut size: libc::size_t = 0;
    // SAFETY: a null buffer asks for the size.
    let rc = unsafe { libc::sysctl(mib.as_mut_ptr(), 3, std::ptr::null_mut(), &mut size, std::ptr::null_mut(), 0) };
    if rc != 0 || size < 4 {
        return None;
    }
    // A little slack: the arguments can grow between the two calls.
    size += 4096;
    let mut buf = vec![0u8; size];
    // SAFETY: `buf` holds `size` bytes.
    let rc = unsafe { libc::sysctl(mib.as_mut_ptr(), 3, buf.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0) };
    if rc != 0 {
        return None;
    }
    buf.truncate(size);
    Some(buf)
}

/// `KERN_PROCARGS2`'s layout: an `i32` argc, the executable path, NUL
/// padding, then argc NUL-terminated arguments, then the environment.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn procargs_payload(buf: &[u8]) -> Option<(usize, &[u8])> {
    let argc = i32::from_ne_bytes(buf.get(..4)?.try_into().ok()?);
    if argc <= 0 {
        return None;
    }
    let mut rest = &buf[4..];
    let end = rest.iter().position(|&b| b == 0)?;
    rest = &rest[end..];
    let start = rest.iter().position(|&b| b != 0)?;
    Some((argc as usize, &rest[start..]))
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_procargs2(buf: &[u8]) -> Option<String> {
    let (argc, argv) = procargs_payload(buf)?;
    let args: Vec<String> = argv
        .split(|&b| b == 0)
        .take(argc)
        .map(|a| String::from_utf8_lossy(a).into_owned())
        .collect();
    let joined = args.join(" ");
    (!joined.trim().is_empty()).then_some(joined)
}

/// Signal zero checks existence and permission without sending a signal.
pub(crate) fn probe_pid(pid: i32) -> std::io::Result<()> {
    DETAILS.read(move || {
        if unsafe { libc::kill(pid, 0) } == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }).ok_or_else(|| std::io::Error::new(std::io::ErrorKind::TimedOut, "process existence query timed out"))?
}

struct Place(&'static Lane);
impl Drop for Place {
    fn drop(&mut self) {
        *self.0.available.lock().unwrap() += 1;
        self.0.free_sync.notify_all();
        self.0.free_async.notify_waiters();
    }
}

impl Lane {
    const fn new(name: &'static str, width: usize, deadline: Duration) -> Self {
        Self {
            workers: OnceLock::new(),
            available: Mutex::new(0),
            free_sync: Condvar::new(),
            free_async: Notify::const_new(),
            width, name, deadline, exact: false,
        }
    }

    /// This lane with its deadline kept in tests too, for a test that times it.
    #[cfg(test)]
    const fn exact(mut self) -> Self {
        self.exact = true;
        self
    }

    fn budget(&self) -> Duration {
        if self.exact { self.deadline } else { deadline(self.deadline) }
    }

    fn workers(&self) -> Option<&mpsc::SyncSender<Job>> {
        self.workers.get_or_init(|| {
            let (send, recv) = mpsc::sync_channel::<Job>(self.width);
            let recv = Arc::new(Mutex::new(recv));
            let mut available = self.available.lock().unwrap();
            for _ in 0..self.width {
                let recv = recv.clone();
                if std::thread::Builder::new().name(self.name.into()).spawn(move || loop {
                    let job = recv.lock().unwrap().recv();
                    let Ok(job) = job else { break };
                    job();
                }).is_ok() {
                    *available += 1;
                }
            }
            (*available > 0).then_some(send)
        }).as_ref()
    }

    fn reserve(&'static self, available: &mut usize, until: Instant) -> Option<Place> {
        if Instant::now() >= until { return None; }
        *available = available.checked_sub(1)?;
        Some(Place(self))
    }

    /// For checks that must stay synchronous at a commit or signal boundary.
    /// A timed-out read keeps its worker occupied until the kernel returns.
    pub(crate) fn read<T: Send + 'static>(&'static self, read: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let until = Instant::now() + self.budget();
        let workers = self.workers()?;
        let mut available = self.available.lock().unwrap();
        let place = loop {
            if let Some(place) = self.reserve(&mut available, until) { break place; }
            let remaining = until.saturating_duration_since(Instant::now());
            if remaining.is_zero() { return None; }
            available = self.free_sync.wait_timeout(available, remaining).unwrap().0;
        };
        drop(available);
        let (send, recv) = mpsc::channel();
        workers.try_send(Box::new(move || {
            if Instant::now() >= until { return; }
            let value = read();
            let in_time = Instant::now() < until;
            drop(place);
            if in_time { let _ = send.send(value); }
        })).ok()?;
        recv.recv_timeout(until.saturating_duration_since(Instant::now())).ok()
    }

    pub(crate) async fn read_async<T: Send + 'static>(&'static self, read: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let budget = self.budget();
        let until = Instant::now() + budget;
        let deadline = tokio::time::Instant::now() + budget;
        let workers = self.workers()?;
        let place = loop {
            // Listen before checking capacity so a release cannot be missed.
            let freed = self.free_async.notified();
            if let Some(place) = self.reserve(&mut self.available.lock().unwrap(), until) { break place; }
            if Instant::now() >= until { return None; }
            tokio::time::timeout_at(deadline, freed).await.ok()?;
        };
        let (send, recv) = tokio::sync::oneshot::channel();
        workers.try_send(Box::new(move || {
            if Instant::now() >= until || send.is_closed() { return; }
            let value = read();
            let in_time = Instant::now() < until;
            drop(place);
            if in_time { let _ = send.send(value); }
        })).ok()?;
        tokio::time::timeout_at(deadline, recv).await.ok()?.ok()
    }
}

/// One `struct kinfo_proc` on 64-bit macOS (`<sys/sysctl.h>`), and the offsets
/// this reads from it. The `libc` crate has no definition. They were read off
/// the kernel's own answer against `ps`'s for every process on a live host
/// (all 979 agreed), and the layout has been fixed since the 64-bit ABI.
#[cfg(target_os = "macos")]
pub(crate) mod kinfo {
    pub const SIZE: usize = 648;
    pub const P_START: usize = 0;
    pub const P_FLAG: usize = 32;
    pub const P_PID: usize = 40;
    pub const E_PPID: usize = 560;
    pub const E_PGID: usize = 564;
    pub const E_TDEV: usize = 572;
    pub const E_TPGID: usize = 576;
    /// `p_flag`: the process has a controlling terminal.
    pub const P_CONTROLT: i32 = 0x2;
}

/// A retained child can already be a zombie when its owner receipt is written.
/// KERN_PROC_PID includes that child, whereas proc_pidinfo only finds live processes.
#[cfg(target_os = "macos")]
pub(crate) fn owner_start_micros(pid: i32) -> Option<i64> {
    DETAILS.read(move || {
        let mut mib = [libc::CTL_KERN, libc::KERN_PROC, libc::KERN_PROC_PID, pid];
        let mut record = [0u8; kinfo::SIZE];
        let mut size = record.len();
        // SAFETY: sysctl receives valid MIB, output buffer, and in/out length pointers.
        let result = unsafe { libc::sysctl(mib.as_mut_ptr(), 4, record.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0) };
        if result != 0 || size != record.len() || i32::from_ne_bytes(record[kinfo::P_PID..][..4].try_into().ok()?) != pid {
            return None;
        }
        let start = &record[kinfo::P_START..];
        let seconds = i64::from_ne_bytes(start[..8].try_into().ok()?);
        let micros = i32::from_ne_bytes(start[8..12].try_into().ok()?);
        if seconds <= 0 || !(0..1_000_000).contains(&micros) { return None; }
        seconds.checked_mul(1_000_000)?.checked_add(i64::from(micros))
    }).flatten()
}

#[cfg(target_os = "linux")]
pub(crate) fn owner_start_micros(pid: i32) -> Option<i64> {
    let ticks: i64 = linux_stat(pid)?.get(19)?.parse().ok()?;
    let boot: i64 = std::fs::read_to_string("/proc/stat").ok()?.lines()
        .find_map(|line| line.strip_prefix("btime ")?.trim().parse().ok())?;
    // SAFETY: sysconf has no preconditions.
    let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    if hz <= 0 { return None }
    boot.checked_mul(1_000_000)?.checked_add(ticks.checked_mul(1_000_000)?.checked_div(hz)?)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(crate) fn owner_start_micros(_: i32) -> Option<i64> { None }

#[cfg(target_os = "linux")]
pub(crate) fn linux_stat(pid: i32) -> Option<Vec<String>> {
    DETAILS.read(move || read_linux_stat(pid)).flatten()
}

#[cfg(target_os = "linux")]
fn read_linux_stat(pid: i32) -> Option<Vec<String>> {
    let text = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The command name is parenthesized and may hold spaces; fields resume
    // after its closing parenthesis, at field 3 (state).
    let after = &text[text.rfind(')')? + 1..];
    Some(after.split_whitespace().map(str::to_string).collect())
}

#[cfg(test)]
mod tests {
    use super::Lane;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};
    use std::future::{Future, poll_fn};
    use std::task::Poll;

    #[tokio::test]
    async fn width_plus_one_concurrent_reads_all_succeed() {
        static LANE: Lane = Lane::new("test-overflow", 2, Duration::from_secs(2)).exact();
        let (started, mut running) = tokio::sync::mpsc::unbounded_channel();
        let (release_sync, hold_sync) = mpsc::channel();
        let (release_async, hold_async) = mpsc::channel();
        let sync_started = started.clone();
        let sync = std::thread::spawn(move || LANE.read(move || {
            sync_started.send(()).unwrap();
            let _ = hold_sync.recv();
            1
        }));
        let asynchronous = tokio::spawn(LANE.read_async(move || {
            started.send(()).unwrap();
            let _ = hold_async.recv();
            2
        }));
        for _ in 0..2 {
            tokio::time::timeout(Duration::from_secs(1), running.recv()).await.unwrap().unwrap();
        }

        let mut overflow = std::pin::pin!(LANE.read_async(|| 3));
        poll_fn(|cx| {
            assert!(overflow.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        }).await;
        release_sync.send(()).unwrap();
        assert_eq!(overflow.await, Some(3));
        release_async.send(()).unwrap();
        assert_eq!(sync.join().unwrap(), Some(1));
        assert_eq!(asynchronous.await.unwrap(), Some(2));
    }

    #[tokio::test]
    async fn busy_lane_expires_waiters_without_running_their_reads() {
        static LANE: Lane = Lane::new("test-stuck", 1, Duration::from_millis(100)).exact();
        let (started, running) = tokio::sync::oneshot::channel();
        let (release, hold) = mpsc::channel();
        let stuck = tokio::spawn(LANE.read_async(move || {
            started.send(()).unwrap();
            hold.recv().unwrap();
        }));
        running.await.unwrap();
        let until = Instant::now() + LANE.deadline;
        let sync = std::thread::spawn(|| {
            let started = Instant::now();
            assert_eq!(LANE.read(|| panic!("expired sync read ran")), None::<()>);
            assert!(started.elapsed() >= LANE.deadline);
        });
        assert_eq!(LANE.read_async(|| panic!("expired async read ran")).await, None::<()>);
        sync.join().unwrap();
        assert!(Instant::now() >= until);
        assert_eq!(stuck.await.unwrap(), None);
        release.send(()).unwrap();
        assert_eq!(LANE.read_async(|| 1).await, Some(1));
    }
}
