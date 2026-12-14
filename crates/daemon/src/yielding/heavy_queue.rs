//! Read the ticket format shared by scripts/heavy and lane-gate.py.
pub(super) use crate::proc_table::topology as snapshot;
use crate::proc_table::{ProcessState, process_state, stopped_or_gone};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::io::{self, Read};
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// A test's queues are named apart: the real lock finds a queue by this name under any Python process's temp
/// folder, so a fixture ticket under it holds up the machine (ov-1736).
pub(crate) const NAME: &str = if cfg!(test) { "test-gate.lock.queue" } else { "lane-gate.lock.queue" };
const REPORT_AFTER: Duration = Duration::from_secs(300);

#[cfg(not(test))]
pub(super) fn machine() -> PathBuf { Path::new("/tmp").join(NAME) } // tmp-exempt: one queue for the machine, shared with scripts/heavy_lock.py
#[cfg(test)]
pub(super) fn machine() -> PathBuf {
    static QUEUE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    QUEUE.get_or_init(|| farcooler_core::scratch::dir("machine").join(NAME)).clone()
}

pub(super) fn group_stopped(group: i32) -> bool {
    snapshot().is_some_and(|raw| crate::foreground::parse(&raw).in_group(group).all(stopped_or_gone))
}

/// Hold each discovered legacy latch alongside the canonical one until the
/// pause has been checked. The second read can discover more queues.
#[derive(Default)]
pub(super) struct LegacyLatches(BTreeMap<PathBuf, File>);

impl LegacyLatches {
    /// The process groups with a ticket: in the older queues, and in `queue` too when `canonical`.
    pub(super) fn ticket_groups(&mut self, queue: &Path, snapshot: impl FnOnce() -> Option<String>,
        groups: impl Iterator<Item = i32>, canonical: bool) -> io::Result<HashSet<i32>> {
        let raw = snapshot().ok_or_else(|| io::Error::other("process table unavailable"))?;
        let table = crate::foreground::parse(&raw);
        for old in legacy_queues(queue, groups.flat_map(|group| table.in_group(group)))? {
            if let std::collections::btree_map::Entry::Vacant(slot) = self.0.entry(old) {
                let latch = try_enter(slot.key())?;
                slot.insert(latch);
            }
        }
        let mut tickets = if canonical { live_tickets(queue)? } else { Vec::new() };
        for old in self.0.keys() {
            tickets.extend(live_tickets(old)?);
        }
        if tickets.is_empty() { return Ok(HashSet::new()); }
        crate::process_reads::DETAILS.read(move || {
            tickets.into_iter().map(|ticket| unsafe { libc::getpgid(ticket.pid) }).collect()
        }).ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "heavy-job ticket process groups unavailable"))
    }
}

pub(super) fn legacy_queues(queue: &Path, pids: impl IntoIterator<Item = i32>) -> io::Result<BTreeSet<PathBuf>> {
    let canonical = queue.canonicalize()?;
    let mut roots = vec![PathBuf::from("/var/tmp"), PathBuf::from("/usr/tmp")]; // tmp-exempt: older queues, wherever their writers put them
    for pid in pids {
        roots.extend(crate::proc_table::python_temp_roots(pid)
            .ok_or_else(|| io::Error::other("could not inspect legacy heavy-job queue owner"))?);
    }
    Ok(roots.into_iter().filter_map(|root| root.join(NAME).canonicalize().ok())
        .filter(|path| path != &canonical && path.is_dir())
        // Fixtures have private machine and legacy queues under the same test root.
        .filter(|path| !cfg!(test) || canonical.parent().is_some_and(|root| path.starts_with(root)))
        .collect())
}

/// Hold the same admission latch the Python queue takes before publishing a
/// ticket. Keep it until the kernel confirms the stop, so a process cannot
/// publish a ticket (or get stopped holding the latch) in between.
pub(super) fn try_enter(queue: &Path) -> io::Result<File> {
    std::fs::create_dir_all(queue)?;
    let file = OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(queue.join(".enter"))?;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(file)
}

pub(super) struct Ticket {
    /// The holder as this process sees it: for a ticket kept by an flock, whoever holds that flock (ov-1846).
    pub pid: i32,
    /// The PID the ticket's name and text give, which a holder in a PID namespace wrote as seen from inside it.
    named: i32,
    arrived: u128,
    path: PathBuf,
}

/// The second line of a ticket whose holder keeps an flock on it (scripts/heavy_lock.py, `FLOCK_MARK`).
const FLOCK_MARK: &str = "liveness: flock";

/// What a ticket's holder is: gone; the PID its name gives, if that process lives; its flock is held and the PID its
/// name gives is the holder's; its PID here; or alive but outside our PID namespace.
#[allow(dead_code)] // Held is built only off Linux; Pid and Unseen only on it
enum Holder { Gone, Named, Held, Pid(i32), Unseen }

/// A ticket kept by an flock lives exactly as long as that flock: the PID in its name may be one from inside a
/// PID namespace (PID 2 under bwrap, kthreadd on the host). The holder's PID here is the one /proc/locks lists.
fn flock_holder(path: &Path) -> io::Result<Holder> {
    let mut file = match OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Holder::Gone),
        Err(error) => return Err(error),
    };
    let meta = file.metadata()?;
    if !meta.is_file() { return Ok(Holder::Gone); }
    let mut text = String::new();
    (&mut file).take(4096).read_to_string(&mut text)?;
    if !text.lines().skip(1).any(|line| line == FLOCK_MARK) { return Ok(Holder::Named); }
    // Shared, so it never fails another reader's look; the holder's exclusive flock refuses it.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) } == 0 { return Ok(Holder::Gone); }
    let error = io::Error::last_os_error();
    if error.raw_os_error() != Some(libc::EWOULDBLOCK) { return Err(error); }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        let locks = std::fs::read_to_string("/proc/locks")?;
        Ok(lock_owner(&locks, (libc::major(meta.dev()), libc::minor(meta.dev()), meta.ino())).map_or(Holder::Unseen, Holder::Pid))
    }
    // ov-1848: no /proc/locks and no PID namespaces here. The refused flock alone says the ticket is live, and the
    // PID its name gives is the holder's; whether that PID still runs says nothing more.
    #[cfg(not(target_os = "linux"))]
    Ok(Holder::Held)
}

/// The PID /proc/locks gives the holder of the write flock on (major, minor, inode); None when it is not listed
/// or its holder is outside this process's PID namespace (listed as 0).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn lock_owner(locks: &str, file: (u32, u32, u64)) -> Option<i32> {
    locks.lines().find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        let [_, "FLOCK", _, "WRITE", pid, id, ..] = fields[..] else { return None };
        let mut id = id.split(':');
        let found = (u32::from_str_radix(id.next()?, 16).ok()?, u32::from_str_radix(id.next()?, 16).ok()?, id.next()?.parse().ok()?);
        (found == file).then(|| pid.parse().ok().filter(|pid| *pid > 0)).flatten()
    })
}

pub(super) fn live_tickets(queue: &Path) -> io::Result<Vec<Ticket>> {
    let mut tickets = Vec::new();
    for entry in std::fs::read_dir(queue)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some((arrived, pid)) = name.to_str().and_then(|s| s.strip_suffix(".ticket"))
            .and_then(|s| s.split_once('-')) else { continue };
        let (Ok(arrived), Ok(named)) = (arrived.parse::<u128>(), pid.parse::<i32>()) else { continue };
        match entry.file_type() {
            Ok(kind) if kind.is_file() => {}
            Ok(_) => continue,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        }
        let pid = match flock_holder(&entry.path())? {
            Holder::Gone => continue,
            Holder::Pid(pid) => pid,
            Holder::Held => named,
            // Alive, but not where this process can see it: no PID of ours names it, so nothing is paused for it.
            Holder::Unseen => continue,
            Holder::Named => {
                if named <= 1 || process_state(named) == ProcessState::Gone { continue; }
                named
            }
        };
        tickets.push(Ticket { pid, named, arrived, path: entry.path() });
    }
    tickets.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    Ok(tickets)
}

pub(super) fn waiting(queue: &Path, tickets: &[Ticket], candidate_groups: &HashSet<i32>) -> HashMap<i32, String> {
    let Some(cutoff) = SystemTime::now().duration_since(UNIX_EPOCH).ok()
        .and_then(|now| now.checked_sub(REPORT_AFTER)).map(|t| t.as_nanos()) else { return Default::default() };
    let locate = |t: &Ticket| {
        let pid = t.pid;
        let group = crate::process_reads::DETAILS.read(move || unsafe { libc::getpgid(pid) })?;
        let status = process_state(t.pid);
        (group > 0 && status != ProcessState::Gone).then_some((group, status))
    };
    let waiters: Vec<_> = tickets.iter().filter_map(|t| locate(t).map(|(group, status)| (t, group, status))).collect();
    if !waiters.iter().any(|(t, group, _)| t.arrived < cutoff && candidate_groups.contains(group)) {
        return Default::default();
    }
    // An older queue can block the canonical head itself during the transition.
    let legacy = snapshot().and_then(|raw| {
        let pids = raw.lines().filter_map(|row| row.split_whitespace().next()?.parse().ok());
        legacy_queues(queue, pids).ok()?.into_iter()
            .filter_map(|old| live_tickets(&old).ok()?.into_iter().next())
            .min_by_key(|ticket| ticket.arrived)
    });
    let holder = legacy.as_ref().and_then(|t| locate(t).map(|(group, status)| (t, group, status)))
        .or_else(|| waiters.first().copied());
    let Some((holder, holder_group, status)) = holder else { return Default::default() };
    let mut output = HashMap::new();
    for (waiter, group, _) in waiters {
        if waiter.arrived >= cutoff || group == holder_group || !candidate_groups.contains(&group) { continue; }
        output.entry(group).or_insert_with(|| holder.diagnostic(status == ProcessState::Stopped));
    }
    output
}

impl Ticket {
    fn diagnostic(&self, paused: bool) -> String {
        let worktree = (|| {
            let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&self.path).ok()?;
            if !file.metadata().ok()?.is_file() { return None; }
            let mut note = String::new();
            file.take(4096).read_to_string(&mut note).ok()?;
            let (path, _) = note.strip_prefix("worktree ")?.split_once(&format!(", PID {},", self.named))?;
            Some(path.chars().filter(|c| !c.is_control()).take(512).collect::<String>())
        })();
        let holder = match worktree {
            Some(path) => format!("PID {} ({path})", self.pid),
            None => format!("PID {}", self.pid),
        };
        let paused = if paused { " and is paused" } else { "" };
        format!("Waiting for the machine-wide heavy-job lock. {holder} holds it{paused}.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ticket(queue: &Path, named: i32, flock: bool) -> PathBuf {
        let path = queue.join(format!("{:020}-{named}.ticket", 1));
        let mark = if flock { format!("{FLOCK_MARK}\n") } else { String::new() };
        std::fs::write(&path, format!("worktree /wt/step, PID {named}, started now, running tests\n{mark}")).unwrap();
        path
    }

    /// ov-1846: a holder under bwrap --unshare-pid names itself PID 2, which on the host is kthreadd and never ends.
    /// The flock is held by a helper process, not this one: a test beside this one may fork, and its child keeps this
    /// process's open files until it execs, so a flock taken here could outlive its drop.
    #[test]
    fn a_flock_ticket_lives_by_its_flock_and_names_its_holder_here() {
        use std::io::BufRead;
        use std::process::{Command, Stdio};
        let dir = tempfile::tempdir().unwrap();
        let path = ticket(dir.path(), 2, true);
        assert!(live_tickets(dir.path()).unwrap().is_empty(), "an unheld flock ticket naming a live PID is not live");
        let mut holder = Command::new("perl")
            .args(["-MFcntl=:flock", "-e", "open my $f, '<', $ARGV[0] or die; flock($f, LOCK_EX) or die; $| = 1; print \"held\\n\"; sleep 60"])
            .arg(&path).stdin(Stdio::null()).stdout(Stdio::piped()).spawn().unwrap();
        let mut line = String::new();
        io::BufReader::new(holder.stdout.take().unwrap()).read_line(&mut line).unwrap();
        assert_eq!(line, "held\n");
        let live = live_tickets(dir.path()).unwrap();
        assert_eq!(live.len(), 1);
        if cfg!(target_os = "linux") {
            assert_eq!(live[0].pid, holder.id() as i32, "the holder is the flock's, not the PID the ticket names");
        }
        assert!(live[0].diagnostic(false).contains("/wt/step"), "{}", live[0].diagnostic(false));
        holder.kill().unwrap();
        holder.wait().unwrap();
        assert!(live_tickets(dir.path()).unwrap().is_empty(), "the flock let go, the ticket is gone at the next look");
    }

    #[test]
    fn a_ticket_without_the_mark_goes_by_its_pid() {
        let dir = tempfile::tempdir().unwrap();
        ticket(dir.path(), std::process::id() as i32, false);
        assert_eq!(live_tickets(dir.path()).unwrap().len(), 1);
    }

    #[test]
    fn proc_locks_names_the_write_flock_holder_only() {
        let locks = "1: FLOCK  ADVISORY  READ  10 103:01:77 0 EOF\n1: -> FLOCK  ADVISORY  WRITE 11 103:01:77 0 EOF\n\
                     2: POSIX  ADVISORY  WRITE 12 103:01:77 0 EOF\n3: FLOCK  ADVISORY  WRITE 13 103:01:77 0 EOF\n";
        assert_eq!(lock_owner(locks, (0x103, 1, 77)), Some(13));
        assert_eq!(lock_owner(locks, (0x103, 1, 78)), None);
        assert_eq!(lock_owner("1: FLOCK  ADVISORY  WRITE 0 103:01:77 0 EOF\n", (0x103, 1, 77)), None, "0: outside our namespace");
    }
}
