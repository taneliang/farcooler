//! Which builders hold a lock a landing gate needs, so must not be stopped now (ov-2068).
//!
//! A stopped process keeps its file locks, and nothing that waits for one can tell. The engine's own dependency seed
//! was stopped while its cargo held the package-cache lock, and the landing check's cargo waited out its 900 s.
//! Two kinds count: Cargo's package-cache lock, which every gate takes, before anyone waits for it; and any file lock
//! that a process no gate pauses is waiting for now. Linux lists every lock, its holder and who waits for it in
//! /proc/locks. macOS lists none of that, so there only the package-cache lock is known.

/// A builder's process group. `native`: a native hold leads it, and processes that left the group are its too.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // native: read only where locks are listed
pub(super) struct Group { pub builder: u64, pub group: i32, pub native: bool }

/// A builder that has to run on, the process of it that holds the lock, the lock in words if this look could name it,
/// and who waits for it, if that is why. A holder can let go between /proc/locks and the look at its files.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Need { pub builder: u64, pub pid: i32, pub lock: Option<String>, pub waiter: Option<i32> }

impl Need {
    pub(super) fn words(&self) -> &str { self.lock.as_deref().unwrap_or("a lock on a file") }
}

const PACKAGE_CACHE: &str = "Cargo's package-cache lock";

#[cfg(target_os = "linux")]
pub(super) fn needed(groups: &[Group]) -> Vec<Need> {
    if groups.is_empty() { return Vec::new(); }
    let Ok(locks) = std::fs::read_to_string("/proc/locks") else { return Vec::new() };
    // A native hold is its group leader's parent, and every descendant's ancestor (`native_hold::strays::is_below`).
    let holds: Vec<Option<i32>> = groups.iter().map(|g| g.native.then(|| parent(g.group)).flatten().filter(|&p| p > 1)).collect();
    let owner = |pid: i32| {
        // SAFETY: takes and returns plain integers.
        let group = unsafe { libc::getpgid(pid) };
        groups.iter().zip(&holds).find(|(g, hold)| g.group == group
            || hold.is_some_and(|hold| crate::native_hold::is_below(hold, pid, 0))).map(|(g, _)| g.builder)
    };
    decide(&parse(&locks), owner, locked_file)
}

/// No list of locks here: a builder's cargo counts while anyone holds the package-cache lock. A native agent's cargo
/// outside its group is the hold's own to let go (`native_hold::strays::stop`).
#[cfg(not(target_os = "linux"))]
pub(super) fn needed(groups: &[Group]) -> Vec<Need> {
    if groups.is_empty() || !crate::native_hold::cargo_downloading() { return Vec::new(); }
    let Some(raw) = super::heavy_queue::snapshot() else { return Vec::new() };
    let table = crate::foreground::parse(&raw);
    groups.iter().filter_map(|g| {
        let pid = table.in_group(g.group).find(|&pid| crate::proc_table::name_of(pid).as_deref() == Some("cargo"))?;
        Some(Need { builder: g.builder, pid, lock: Some(PACKAGE_CACHE.into()), waiter: None })
    }).collect()
}

/// One held lock of /proc/locks, and the processes that wait for it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, PartialEq, Eq)]
struct Lock { pid: i32, exclusive: bool, inode: u64, waiters: Vec<i32> }

/// `7: FLOCK  ADVISORY  WRITE 4242 103:01:77 0 EOF`, then a line `7: -> FLOCK ...` for each process waiting for it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn parse(text: &str) -> Vec<Lock> {
    let mut locks: Vec<Lock> = Vec::new();
    for line in text.lines() {
        let mut fields: Vec<&str> = line.split_whitespace().skip(1).collect();
        let waits = fields.first() == Some(&"->");
        if waits { fields.remove(0); }
        let [_, _, mode, pid, file, ..] = fields[..] else { continue };
        let Ok(pid) = pid.parse::<i32>() else { continue };
        if waits {
            if let Some(lock) = locks.last_mut() { lock.waiters.push(pid); }
        } else if let Some(inode) = file.rsplit(':').next().and_then(|n| n.parse().ok()) {
            locks.push(Lock { pid, exclusive: mode == "WRITE", inode, waiters: Vec::new() });
        }
    }
    locks
}

/// `owner` is the builder a process belongs to, if it is one a gate pauses. `file` is the path of the locked file.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn decide(locks: &[Lock], owner: impl Fn(i32) -> Option<u64>, file: impl Fn(i32, u64) -> Option<std::path::PathBuf>) -> Vec<Need> {
    let held: Vec<_> = locks.iter().filter_map(|lock| Some((lock, owner(lock.pid)?))).collect();
    let mut needs: Vec<Need> = Vec::new();
    for &(lock, builder) in held.iter().filter(|(lock, _)| lock.exclusive) {
        // Every compiling cargo shares `-mutate`; only its exclusive holder is in anyone's way.
        let cargo = file(lock.pid, lock.inode).is_some_and(|path| path.file_name()
            .is_some_and(|name| name == ".package-cache" || name == ".package-cache-mutate"));
        if cargo && needs.iter().all(|need| need.builder != builder) {
            needs.push(Need { builder, pid: lock.pid, lock: Some(PACKAGE_CACHE.into()), waiter: None });
        }
    }
    // A builder waiting for another is no reason to run either, unless the one that waits runs on itself: then what
    // it waits for must too. So look again until a look finds nothing new.
    loop {
        let next = held.iter().find_map(|&(lock, builder)| {
            if needs.iter().any(|need| need.builder == builder) { return None; }
            let waiter = lock.waiters.iter().find(|&&pid| owner(pid)
                .is_none_or(|waiting| needs.iter().any(|need| need.builder == waiting)))?;
            let name = file(lock.pid, lock.inode).map(|path| format!("a lock on {}", path.display()));
            Some(Need { builder, pid: lock.pid, lock: name, waiter: Some(*waiter) })
        });
        match next { Some(need) => needs.push(need), None => return needs }
    }
}

/// The path of the file with `inode` that `pid` has open. The inode alone: on btrfs a file's device differs from the
/// one /proc/locks gives.
#[cfg(target_os = "linux")]
fn locked_file(pid: i32, inode: u64) -> Option<std::path::PathBuf> {
    use std::os::unix::fs::MetadataExt;
    std::fs::read_dir(format!("/proc/{pid}/fd")).ok()?.flatten().map(|fd| fd.path())
        .find(|fd| std::fs::metadata(fd).is_ok_and(|meta| meta.is_file() && meta.ino() == inode))
        .and_then(|fd| std::fs::read_link(fd).ok())
}

#[cfg(target_os = "linux")]
fn parent(pid: i32) -> Option<i32> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    stat.rsplit_once(')')?.1.split_whitespace().nth(1)?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCKS: &str = "1: FLOCK  ADVISORY  WRITE 10 103:01:77 0 EOF\n1: -> FLOCK  ADVISORY  WRITE 90 103:01:77 0 EOF\n\
        2: POSIX  ADVISORY  READ 20 00:32:78 0 EOF\n2: -> POSIX  ADVISORY  WRITE 11 00:32:78 0 EOF\n\
        3: FLOCK  ADVISORY  WRITE 30 103:01:79 0 EOF\n3: -> FLOCK  ADVISORY  WRITE 31 103:01:79 0 EOF\n\
        4: FLOCK  ADVISORY  READ 40 103:01:80 0 EOF\n5: FLOCK  ADVISORY  WRITE 91 103:01:81 0 EOF\n";
    /// PIDs 10 to 19 are builder 1's, 20 to 29 builder 2's and so on; 90 and up are nobody's that a gate pauses.
    fn owner(pid: i32) -> Option<u64> { (pid < 90).then_some(pid as u64 / 10) }
    fn builders(needs: &[Need]) -> Vec<u64> { needs.iter().map(|need| need.builder).collect() }

    #[test]
    fn a_builder_runs_on_for_a_gate_that_waits_for_it_and_so_does_what_it_waits_for() {
        let needs = decide(&parse(LOCKS), owner, |_, _| Some("/x/some.lock".into()));
        // 1 is what 90 waits for; 2 is what 1 waits for. 3 waits only for itself, and no one for 4.
        assert_eq!(builders(&needs), [1, 2]);
        assert_eq!((needs[0].words(), needs[0].waiter), ("a lock on /x/some.lock", Some(90)));
    }

    #[test]
    fn a_package_cache_lock_counts_before_anyone_waits_unless_it_is_shared() {
        let needs = |name: &'static str| decide(&parse("3: FLOCK  ADVISORY  WRITE 30 103:01:79 0 EOF\n\
            4: FLOCK  ADVISORY  READ 40 103:01:80 0 EOF\n"), owner, move |_, _| Some(name.into()));
        assert_eq!(builders(&needs("/h/.package-cache")), [3]);
        assert_eq!(builders(&needs("/h/.package-cache-mutate")), [3]);
        assert!(needs("/h/target/debug/.cargo-lock").is_empty());
    }
}
