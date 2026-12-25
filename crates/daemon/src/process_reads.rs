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
    /// The host's load, which stretches the deadline (`stretch`).
    load: fn() -> Option<Load>,
}

/// The host's 1-minute load average and its CPU count.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Load {
    pub(crate) average: f64,
    pub(crate) cpus: usize,
}

/// The most a deadline stretches on a busy host: 200 ms becomes at most
/// 1.6 s. A read the kernel holds still ends there, unread (ov-1575).
pub(crate) const MAX_STRETCH: f64 = 8.0;

/// `base` stretched by the host's runnable threads per CPU, from 1× (idle,
/// or the load unread) to `MAX_STRETCH`. With more runnable threads than
/// cores, a read gets about `cpus / load` of a core, so its wall time grows
/// by `load / cpus` (ov-1575): a fixed deadline turned a read that was only
/// slow into `Unreadable` on a busy Mac.
pub(crate) fn stretch(base: Duration, load: Option<Load>) -> Duration {
    let Some(Load { average, cpus }) = load else { return base };
    if !average.is_finite() || cpus == 0 {
        return base;
    }
    base.mul_f64((average / cpus as f64).clamp(1.0, MAX_STRETCH))
}

/// This host's load now: one `getloadavg`, a cheap sysctl that no exec holds.
pub(crate) fn host_load() -> Option<Load> {
    static CPUS: OnceLock<Option<usize>> = OnceLock::new();
    let cpus = (*CPUS.get_or_init(|| std::thread::available_parallelism().ok().map(|n| n.get())))?;
    let mut average = [0f64; 1];
    // SAFETY: `average` holds the one sample asked for.
    if unsafe { libc::getloadavg(average.as_mut_ptr(), 1) } < 1 {
        return None;
    }
    Some(Load { average: average[0], cpus })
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

/// `production` stretched by this host's load (`stretch`), and at least
/// `TEST_DEADLINE` in a unit test build.
pub(crate) fn deadline(production: Duration) -> Duration {
    test_floor(stretch(production, host_load()))
}

fn test_floor(budget: Duration) -> Duration {
    #[cfg(test)]
    let budget = budget.max(TEST_DEADLINE);
    budget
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
    pub(crate) const fn new(name: &'static str, width: usize, deadline: Duration) -> Self {
        Self {
            workers: OnceLock::new(),
            available: Mutex::new(0),
            free_sync: Condvar::new(),
            free_async: Notify::const_new(),
            width, name, deadline, exact: false, load: host_load,
        }
    }

    /// This lane with its deadline kept in tests too, for a test that times
    /// it: no test floor, and an idle host unless `under` says otherwise.
    #[cfg(test)]
    pub(crate) const fn exact(mut self) -> Self {
        self.exact = true;
        self.load = || None;
        self
    }

    /// This lane on a host whose load `load` reports.
    #[cfg(test)]
    const fn under(mut self, load: fn() -> Option<Load>) -> Self {
        self.load = load;
        self
    }

    /// The deadline one read gets, counted from when it is asked.
    fn budget(&self) -> Duration {
        let stretched = stretch(self.deadline, (self.load)());
        if self.exact { stretched } else { test_floor(stretched) }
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

/// Whether `pid` was started under `ancestor`: its chain of parents, read now, reaches it (ov-1947). Each step is the
/// parent the kernel holds for a live process, which that process can't change; a process that left its parent (a
/// daemon that double-forks, or `setsid` and its parent exits) is adopted by a subreaper or by init, and its chain no
/// longer reaches anything it left. `false` when the chain can't be read in time.
pub(crate) fn started_by(pid: i32, ancestor: i32) -> bool {
    if pid <= 1 || ancestor <= 1 || pid == ancestor { return false; }
    DETAILS.read(move || {
        let mut at = pid;
        // A bound, in case reused numbers ever made the chain a loop.
        for _ in 0..256 {
            match read_parent(at) {
                Some(parent) if parent == ancestor => return true,
                Some(parent) if parent > 1 => at = parent,
                _ => return false,
            }
        }
        false
    }).unwrap_or(false)
}

/// For [`reaped_time`], which reads every process of one agent at once.
static REAPED: Lane = Lane::new("reaped-time", 1, Duration::from_secs(2));

/// The CPU time of each of `pids`' children that have exited and been reaped, theirs included, in the order given:
/// zero for a process that has gone. `None` when they can't be read in time. `ps` leaves this out, so a command whose
/// work is all in short-lived children looks idle in it (ov-2127).
pub(crate) async fn reaped_time(pids: Vec<i32>) -> Option<Vec<Duration>> {
    REAPED.read_async(move || pids.into_iter().map(|pid| read_reaped_time(pid).unwrap_or_default()).collect()).await
}

#[cfg(target_os = "linux")]
fn read_reaped_time(pid: i32) -> Option<Duration> {
    let stat = read_linux_stat(pid)?;
    // cutime and cstime, fields 16 and 17 of the whole line; the first here is field 3.
    let ticks = stat.get(13)?.parse::<u64>().ok()? + stat.get(14)?.parse::<u64>().ok()?;
    // SAFETY: sysconf has no preconditions.
    let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    (hz > 0).then(|| Duration::from_secs_f64(ticks as f64 / hz as f64))
}

#[cfg(target_os = "macos")]
// `libc` would have these from the `mach2` crate.
#[allow(deprecated)]
fn read_reaped_time(pid: i32) -> Option<Duration> {
    // SAFETY: a plain C struct of integers, for which all zeroes is valid.
    let mut info: libc::rusage_info_v1 = unsafe { std::mem::zeroed() };
    // SAFETY: `info` is the struct that this flavor fills.
    if unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V1, (&raw mut info).cast()) } != 0 { return None; }
    // The kernel counts these in Mach time units, which are nanoseconds on Intel only.
    let mut base = libc::mach_timebase_info { numer: 0, denom: 0 };
    // SAFETY: `base` is a valid out pointer.
    if unsafe { libc::mach_timebase_info(&raw mut base) } != 0 || base.denom == 0 { return None; }
    let units = u128::from(info.ri_child_user_time) + u128::from(info.ri_child_system_time);
    u64::try_from(units * u128::from(base.numer) / u128::from(base.denom)).ok().map(Duration::from_nanos)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn read_reaped_time(_pid: i32) -> Option<Duration> { None }

#[cfg(target_os = "linux")]
fn read_parent(pid: i32) -> Option<i32> { read_linux_stat(pid)?.get(1)?.parse().ok() }

#[cfg(target_os = "macos")]
fn read_parent(pid: i32) -> Option<i32> {
    // SAFETY: a plain C struct of integers, for which all zeroes is valid.
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: `info` is `size` bytes, and the kernel writes at most that.
    let got = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size) };
    (got == size).then(|| info.pbi_ppid as i32)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn read_parent(_pid: i32) -> Option<i32> { None }

/// Whether the process `pid` is in a step's view (`workflow_runtime::coding::agent_view`, ov-2140): in another user
/// namespace than this process. One that can't be read, or is gone, is taken for one.
#[cfg(target_os = "linux")]
pub(crate) fn in_a_view(pid: i32) -> bool {
    let namespace = |of: &str| std::fs::read_link(format!("/proc/{of}/ns/user")).ok();
    // Without the daemon's own, there is nothing to tell a caller by.
    let Some(own) = namespace("self") else { return false };
    match namespace(&pid.to_string()) {
        Some(theirs) => theirs != own,
        // Root's process can't be read, and nothing in a view is root's.
        None => !std::fs::metadata(format!("/proc/{pid}")).is_ok_and(|m| std::os::unix::fs::MetadataExt::uid(&m) == 0),
    }
}
/// There is no view on macOS.
#[cfg(not(target_os = "linux"))]
pub(crate) fn in_a_view(_pid: i32) -> bool { false }

#[cfg(test)]
mod tests {
    use super::{Lane, Load, MAX_STRETCH};
    use std::sync::mpsc;
    use std::sync::atomic::{AtomicUsize, Ordering};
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

    /// A fake clock on a host running `threads` runnable threads on `cpus`
    /// cores, round robin in 10 ms quanta. A read that needs `work` of one
    /// core starts at turn `phase` and gets a quantum only when its turn
    /// comes. Returns how long after it was asked it ends.
    fn ends_after(work: Duration, threads: usize, cpus: usize, phase: usize) -> Duration {
        const QUANTUM: Duration = Duration::from_millis(10);
        let (mut now, mut done, mut turn) = (Duration::ZERO, Duration::ZERO, phase % threads);
        while done < work {
            if (0..cpus.min(threads)).any(|core| (turn + core) % threads == 0) {
                done += QUANTUM;
            }
            now += QUANTUM;
            turn = (turn + cpus) % threads;
        }
        now
    }

    /// ov-1575: a topology read that is slow but succeeding answers on a Mac
    /// at load 40. The read needs 150 ms of a core, three quarters of the
    /// lane's 200 ms (a real one needs about 2 ms: reports/ov-1575.md). On a
    /// 10-core Mac running 40 threads it gets a quarter of one and ends about
    /// 600 ms after it was asked. The old fixed 200 ms refused it; the
    /// stretched deadline lets it answer.
    #[test]
    fn a_slow_read_answers_at_load_40() {
        static IDLE: Lane = Lane::new("test-idle", 4, Duration::from_millis(200)).exact();
        let work = Duration::from_millis(150);
        static CPUS: AtomicUsize = AtomicUsize::new(0);
        static LOADED: Lane = Lane::new("test-loaded", 4, Duration::from_millis(200)).exact()
            .under(|| Some(Load { average: 40.0, cpus: CPUS.load(Ordering::Relaxed) }));
        for cpus in [5, 8, 10, 16] {
            CPUS.store(cpus, Ordering::Relaxed);
            for phase in 0..40 {
                let took = ends_after(work, 40, cpus, phase);
                assert!(took > IDLE.budget(), "{cpus} cores, phase {phase}: {took:?} would have answered before too");
                assert!(took < LOADED.budget(), "{cpus} cores, phase {phase}: {took:?} missed {:?}", LOADED.budget());
            }
        }
        // On an idle host the read ends well inside the unstretched deadline.
        assert!(ends_after(work, 4, 10, 0) < IDLE.budget());
    }

    /// The stretch is load per CPU, never below the production deadline and
    /// never past `MAX_STRETCH` of it, so a stuck read still ends unread.
    #[test]
    fn the_deadline_stretches_with_load_per_cpu_and_no_further() {
        let base = Duration::from_millis(200);
        let at = |average: f64, cpus: usize| super::stretch(base, Some(Load { average, cpus }));
        assert_eq!(super::stretch(base, None), base);
        assert_eq!(at(2.0, 10), base);
        assert_eq!(at(40.0, 10), base * 4);
        assert_eq!(at(1000.0, 3), base.mul_f64(MAX_STRETCH));
        assert_eq!(at(f64::NAN, 10), base);
        assert_eq!(at(40.0, 0), base);
    }

    /// A genuinely unreadable process still fails closed on a busy host: a
    /// read the kernel holds ends unread at the stretched deadline.
    #[tokio::test]
    async fn a_stuck_read_on_a_busy_host_still_fails_closed() {
        static LANE: Lane = Lane::new("test-stuck-loaded", 1, Duration::from_millis(50)).exact()
            .under(|| Some(Load { average: 40.0, cpus: 10 }));
        assert_eq!(LANE.budget(), Duration::from_millis(200));
        let (release, hold) = mpsc::channel::<()>();
        let started = Instant::now();
        assert_eq!(LANE.read_async(move || { let _ = hold.recv(); }).await, None);
        assert!(started.elapsed() >= LANE.budget());
        let started = Instant::now();
        assert_eq!(LANE.read(|| panic!("a read behind a stuck one ran")), None::<()>);
        assert!(started.elapsed() >= LANE.budget());
        release.send(()).unwrap();
    }
}
