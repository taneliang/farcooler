//! What a view's mounts really show, read from inside once they are made and before the command starts (ov-2140).
//!
//! `bwrap` mounts by path, also when it is handed a folder open: it looks up where the folder is, and where it is to be
//! seen, at the moment it mounts. An agent already running can swap a folder it made for a link and back within that
//! moment, and once in some hundred tries a real sign-in was mounted back over the empty folder that hid it. No check
//! before the mount can see that. The finished mounts can't change, though, and the kernel's table says where in which
//! filesystem each comes from. So `bwrap` starts `farcoolerd --step-view-check` in place of the command, which becomes
//! the command only if no mount shows a hidden place anywhere but where it was, and it is empty there, and each place
//! that was asked for has its own mount, of what was asked for. bwrap makes one mount for each place, so one that landed
//! somewhere else, on the engine's own folder say, leaves its own place without.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]
use std::path::{Path, PathBuf};

/// The flag the check runs with: `farcoolerd --step-view-check <descriptor> <all, or the ids bound> -- <the command>`.
pub(crate) const CHECK: &str = "--step-view-check";
/// Names the runner a view belongs to, so a `farcooler` in it can't start that runner's daemon inside the view.
pub(crate) const VIEW_ENV: &str = "FARCOOLER_AGENT_VIEW";

/// What the engine reads to know whether a step's command started, beside the plan of its view. Without it, a view that
/// failed would read as the command failing: as a check rejecting its candidate, say.
pub(crate) const STARTED_FILE: &str = "started";
/// All it holds once the view was right and the command took over.
pub(crate) const STARTED: &str = "started\n";
/// What it holds instead once a command that was watched has exited by itself. One that a signal ended leaves [`STARTED`]:
/// `bwrap` says `128 + 9` for a command that was killed, which is also how a shell says that of its own child, and only
/// the second is the command's own answer.
pub(crate) const EXITED: &str = "exited\n";
/// What it starts with when the view was right and the command couldn't be run. Any other text says why there is no view.
pub(crate) const NO_COMMAND: &str = "no command: ";
/// Make `text` all that `file` holds.
pub(crate) fn tell(file: &std::fs::File, text: &str) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    file.set_len(0)?;
    file.write_all_at(text.as_bytes(), 0)
}

/// What must hold inside.
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct Wanted {
    pub hidden: Vec<Hidden>,
    /// Places the command may not write.
    pub read_only: Vec<PathBuf>,
    pub placed: Vec<Placed>,
    /// The mounts there were outside, for [`unasked`].
    #[serde(default)]
    pub outside: String,
    /// The descriptor of the step's [`STARTED_FILE`].
    #[serde(default)]
    pub started: Option<i32>,
    /// Stay beside the command, to say in that file whether it exited by itself ([`EXITED`]).
    #[serde(default)]
    pub watched: bool,
}
/// A mount that was asked for.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct Placed {
    /// What the wrapper calls it, where it is the wrapper that decides what to mount.
    id: String,
    at: PathBuf,
    /// The filesystem and the path in it of what is mounted; `None` for an empty folder.
    source: Option<(String, PathBuf)>,
    /// How many mounts are at `at` outside, each of which a mount of a folder above it brings along again.
    outside: usize,
    /// Nothing is what was to be seen here, so a place that is gone by now is as good: an ssh agent's folder in `/tmp`, or
    /// an old copy of the database. Its mount goes with it (`emptied`).
    #[serde(default)]
    pub nothing: bool,
    /// A folder that is there only as long as a program's socket in it is, and may be gone with that socket (`left`).
    #[serde(default)]
    pub may_go: bool,
}
impl Placed { pub(crate) fn at(&self) -> &Path { &self.at } }
/// A place that must show nothing.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct Hidden {
    path: PathBuf,
    /// The filesystem it is in, and its path there.
    device: String,
    within: PathBuf,
    /// Whether it must be empty, or only appear nowhere else: the engine's folder of views has the step's own socket.
    empty: bool,
}

struct Mount { device: String, within: PathBuf, at: PathBuf }

fn mounts(table: &str) -> Vec<Mount> {
    // A blank, a tab, a newline or a backslash in a path is written as its octal code.
    let path = |text: &str| {
        let (mut bytes, mut rest) = (Vec::new(), text.as_bytes());
        while let Some((&first, after)) = rest.split_first() {
            let code = (first == b'\\').then(|| after.get(..3)).flatten().and_then(|c| u8::from_str_radix(std::str::from_utf8(c).ok()?, 8).ok());
            match code { Some(code) => { bytes.push(code); rest = &after[3..]; } None => { bytes.push(first); rest = after; } }
        }
        PathBuf::from(<std::ffi::OsString as std::os::unix::ffi::OsStringExt>::from_vec(bytes))
    };
    table.lines().filter_map(|line| {
        let mut fields = line.split(' ').skip(2);
        Some(Mount { device: fields.next()?.into(), within: path(fields.next()?), at: path(fields.next()?) })
    }).collect()
}

/// Where each of `paths` is, as this process sees them: asked outside, for the check inside.
pub(crate) fn locate(paths: impl IntoIterator<Item = (PathBuf, bool)>) -> std::io::Result<Vec<Hidden>> {
    let mounts = mounts(&std::fs::read_to_string("/proc/self/mountinfo")?);
    paths.into_iter().map(|(path, empty)| {
        // The last mounted of the deepest.
        let mount = mounts.iter().filter(|mount| path.starts_with(&mount.at)).max_by_key(|mount| mount.at.components().count())
            .ok_or_else(|| std::io::Error::other("a hidden place is on no filesystem"))?;
        Ok(Hidden { within: joined(&mount.within, path.strip_prefix(&mount.at).unwrap_or(Path::new(""))), device: mount.device.clone(), path, empty })
    }).collect()
}
/// `path`, and every other path the same file or folder is seen at: a disk mounted twice, or a folder of one bound
/// elsewhere, shows it at each. A place is hidden, or read-only, only when it is at all of them. One that is gone since it
/// was listed is only itself: `review_shells::enter` leaves it out.
pub(crate) fn everywhere(path: &Path) -> std::io::Result<Vec<PathBuf>> {
    use std::os::unix::fs::MetadataExt;
    if !cfg!(target_os = "linux") { return Ok(vec![path.into()]); }
    let table = std::fs::read_to_string("/proc/self/mountinfo")?;
    let itself = locate([(path.to_path_buf(), false)])?.remove(0);
    let is = match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(vec![path.into()]),
        found => found?,
    };
    let mut all = vec![path.to_path_buf()];
    for mount in mounts(&table).iter().filter(|mount| mount.device == itself.device) {
        let Ok(rest) = itself.within.strip_prefix(&mount.within) else { continue };
        let at = joined(&mount.at, rest);
        // One that can't be reached, or has something else mounted over it, doesn't show it. `astray` decides about those.
        if !all.contains(&at) && std::fs::symlink_metadata(&at).is_ok_and(|m| (m.dev(), m.ino()) == (is.dev(), is.ino())) { all.push(at); }
    }
    Ok(all)
}
/// Whether a folder of someone else's on the way to `path` keeps this user out, as root's own mounts of a disk do. No
/// agent can make such a folder.
fn out_of_reach(path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let uid = rustix::process::geteuid().as_raw();
    path.ancestors().skip(1).any(|above| std::fs::symlink_metadata(above).is_ok_and(|m| m.is_dir() && m.uid() != uid)
        && rustix::fs::access(above, rustix::fs::Access::EXEC_OK) == Err(rustix::io::Errno::ACCESS))
}

/// The mount of `source`, or of an empty folder, that was asked for at each place.
pub(crate) fn place(asked: impl IntoIterator<Item = (String, PathBuf, Option<PathBuf>)>) -> std::io::Result<Vec<Placed>> {
    let outside = mounts(&std::fs::read_to_string("/proc/self/mountinfo")?);
    asked.into_iter().map(|(id, at, source)| {
        let source = source.map(|path| locate([(path, false)])).transpose()?.and_then(|mut found| found.pop()).map(|h| (h.device, h.within));
        Ok(Placed { id, outside: outside.iter().filter(|mount| mount.at == at).count(), at, source, nothing: false, may_go: false })
    }).collect()
}

/// The first place in `placed` without the mount asked for there.
fn missing(placed: &[&Placed], table: &str) -> Option<PathBuf> {
    let mounts = mounts(table);
    placed.iter().find(|place| {
        let there: Vec<&Mount> = mounts.iter().filter(|mount| mount.at == place.at).collect();
        let brought = placed.iter().filter(|above| above.source.is_some() && above.at != place.at && place.at.starts_with(&above.at)).count();
        // The last is the one that shows.
        there.len() < place.outside * (1 + brought) + 1 || !there.last().is_some_and(|mount| place.source.as_ref()
            .is_none_or(|(device, within)| *device == mount.device && *within == mount.within))
    }).map(|place| place.at.clone())
}

/// `rest` below `base`, and `base` itself for none: `join` would end it with a slash.
fn joined(base: &Path, rest: &Path) -> PathBuf { if rest.as_os_str().is_empty() { base.into() } else { base.join(rest) } }

/// The first way `table`'s mounts show a hidden place at a path that isn't hidden itself.
fn astray(hidden: &[Hidden], table: &str) -> Option<String> {
    // One place may be hidden at several paths, each an entry of its own.
    let covered = |place: &Hidden, at: &Path| hidden.iter().any(|other| other.device == place.device && other.within == place.within && at.starts_with(&other.path));
    mounts(table).iter().find_map(|mount| hidden.iter().filter(|hidden| hidden.device == mount.device).find(|hidden| {
        if let Ok(rest) = hidden.within.strip_prefix(&mount.within) {
            let at = joined(&mount.at, rest);
            !covered(hidden, &at) && !out_of_reach(&at)
        }
        else { mount.within.starts_with(&hidden.within) && !covered(hidden, &mount.at) }
    }).map(|hidden| format!("{} would show at {}", hidden.path.display(), mount.at.display())))
}

/// Whether what was to be hidden at `path` is gone by itself, and its mount with it: a program closed its socket, say. For
/// one that went a moment sooner `bwrap` makes an empty file to mount on, and a view made beside this one then finds that
/// file here with no mount of its own.
pub(crate) fn emptied(path: &Path) -> bool {
    match std::fs::symlink_metadata(path) {
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
        Ok(meta) => meta.is_file() && meta.len() == 0,
    }
}

/// Whether a folder that `may_go` is gone, or is only what `bwrap` made of it again to mount an empty file on: folders with
/// nothing in them but such files. Followed no deeper than a socket's path can be.
fn left(path: &Path, deeper: u8) -> bool {
    // It may go between any two looks at it, too.
    let gone = |error: std::io::Error| error.kind() == std::io::ErrorKind::NotFound;
    match std::fs::symlink_metadata(path) {
        Err(error) => gone(error),
        Ok(meta) if !meta.is_dir() => meta.is_file() && meta.len() == 0,
        Ok(_) => deeper > 0 && match std::fs::read_dir(path) {
            Err(error) => gone(error),
            Ok(mut entries) => entries.all(|entry| entry.map_or_else(gone, |entry| left(&entry.path(), deeper - 1))),
        },
    }
}

/// A mount in `table` that is neither one of `placed` nor there `outside`. A folder that is gone has no mount to be looked
/// at, so this is what tells it from one a step took away once its mount had landed somewhere else.
fn unasked(placed: &[Placed], outside: &str, table: &str) -> Option<PathBuf> {
    let outside: std::collections::HashSet<(String, PathBuf, PathBuf)> = mounts(outside).into_iter().map(|m| (m.device, m.within, m.at)).collect();
    mounts(table).into_iter().filter(|mount| !placed.iter().any(|place| place.at == mount.at))
        .find(|mount| !outside.contains(&(mount.device.clone(), mount.within.clone(), mount.at.clone()))).map(|mount| mount.at)
}

/// Whether nothing is to be read at `path`.
fn nothing_at(path: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return std::fs::symlink_metadata(path).is_err_and(|e|
        matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory)) };
    if meta.is_dir() { std::fs::read_dir(path).is_ok_and(|mut entries| entries.next().is_none()) }
    // `/dev/null` is what a review's sandbox puts over a file.
    else if meta.is_file() { meta.len() == 0 } else { !meta.is_symlink() }
}

fn holds(wanted: &Wanted, bound: &str) -> Result<(), String> {
    let table = std::fs::read_to_string("/proc/self/mountinfo").map_err(|e| format!("its mounts can't be read: {e}"))?;
    if let Some(why) = astray(&wanted.hidden, &table) { return Err(why); }
    let placed: Vec<&Placed> = wanted.placed.iter().filter(|place| bound == "all" || bound.split(',').any(|id| id == place.id)).collect();
    let placed: Vec<&Placed> = placed.into_iter().filter(|place| !(place.nothing && emptied(&place.at))).collect();
    if missing(&placed, &table).is_some() {
        // A folder that was removed took its mount with it, and the `bwrap` of a view made beside this one may have made it
        // again since, empty.
        let (gone, placed): (Vec<&Placed>, Vec<&Placed>) = placed.into_iter().partition(|place| place.may_go && left(&place.at, 64));
        if !gone.is_empty() && let Some(at) = unasked(&wanted.placed, &wanted.outside, &table) { return Err(format!("{} was not to be mounted", at.display())); }
        if let Some(at) = missing(&placed, &table) { return Err(format!("{} isn't what was to be there", at.display())); }
    }
    if let Some(shown) = wanted.hidden.iter().find(|hidden| hidden.empty && !nothing_at(&hidden.path)) {
        return Err(format!("{} isn't empty", shown.path.display()));
    }
    let writable = |path: &&PathBuf| !rustix::fs::statvfs(path.as_path()).is_ok_and(|s| s.f_flag.contains(rustix::fs::StatVfsMountFlags::RDONLY));
    if let Some(path) = wanted.read_only.iter().find(writable) { return Err(format!("{} isn't read-only", path.display())); }
    Ok(())
}

/// `CLOUDFLARE_API_TOKEN` and every other by that name, and the older `CF_API_*` ones.
pub(crate) fn names_a_cloudflare_login(key: &str) -> bool { key.starts_with("CLOUDFLARE_") || key.starts_with("CF_API_") }

/// Keep this process, and all it starts, from the abstract sockets of processes outside it. Those have no path a mount
/// could hide, and the view shares the network they are in: X11 listens on one, and an older IBus or D-Bus. Before Linux
/// 6.12 the kernel can't, and the step starts all the same.
#[cfg(target_os = "linux")]
fn out_of_abstract_reach() -> Result<(), String> {
    use landlock::{Ruleset, RulesetAttr, Scope};
    Ruleset::default().scope(Scope::AbstractUnixSocket).and_then(|rules| rules.create()).and_then(|rules| rules.restrict_self())
        .map(|_| ()).map_err(|error| format!("the owner's abstract sockets can't be kept from it: {error}"))
}
#[cfg(not(target_os = "linux"))]
fn out_of_abstract_reach() -> Result<(), String> { Ok(()) }

/// Start the command, wait for it, and exit as it did. Only an error to start it returns.
fn watch(mut command: std::process::Command, say: impl Fn(&str) -> std::io::Result<()>) -> std::io::Error {
    use std::os::unix::process::ExitStatusExt;
    // This process still holds the file open, and is the step's own user's. Undumpable, it can't be traced, nor its
    // descriptors opened through `/proc`. What it starts becomes an ordinary process again as it runs its program.
    #[cfg(target_os = "linux")]
    // SAFETY: sets a flag of this process, from plain integers.
    if unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0) } != 0 { return std::io::Error::last_os_error(); }
    let status = match command.spawn().and_then(|mut child| child.wait()) { Ok(status) => status, Err(error) => return error };
    if let Some(code) = status.code() {
        // Were this not said, a failure would read as a kill, which is no verdict on the candidate.
        if let Err(error) = say(EXITED) { eprintln!("Far Cooler couldn't note how this command ended: {error}"); }
        std::process::exit(code);
    }
    std::process::exit(128 + status.signal().unwrap_or(0));
}

/// Check, then become the command, or start it and wait where it is `watched`. Only an error returns.
pub(crate) fn check(descriptor: &str, bound: &str, command: &[String]) -> std::io::Error {
    use std::os::unix::process::CommandExt;
    let read = || -> std::io::Result<Wanted> {
        let raw = std::fs::read(format!("/proc/self/fd/{descriptor}"))?;
        Ok(serde_json::from_slice(&raw)?)
    };
    let wanted = match read() { Ok(wanted) => wanted, Err(error) => return error };
    use std::os::fd::FromRawFd;
    // SAFETY: a descriptor `review_shells::enter` opened for this process alone, which nothing else here closes.
    let started = wanted.started.map(|fd| unsafe { std::fs::File::from_raw_fd(fd) });
    let say = |text: &str| started.as_ref().map_or(Ok(()), |file| tell(file, text));
    // A review's commands have no network, so no abstract socket either.
    let reach = || if wanted.started.is_some() { out_of_abstract_reach() } else { Ok(()) };
    if let Err(why) = holds(&wanted, bound).and_then(|()| reach()) {
        let _ = say(&why);
        return std::io::Error::other(why);
    }
    // This program and its list were left open to get here. The command gets its own input and outputs, and what a
    // wrapper asked for by number below ten.
    for entry in std::fs::read_dir("/proc/self/fd").into_iter().flatten().flatten() {
        if let Some(fd) = entry.file_name().to_str().and_then(|n| n.parse::<i32>().ok()).filter(|fd| *fd > 9) {
            // SAFETY: only marks a descriptor of this process to close when it becomes the command.
            unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC); }
        }
    }
    // Whatever environment this was started with: a pane's is its tmux server's too.
    let mut next = std::process::Command::new(&command[0]);
    for (key, _) in std::env::vars_os() { if key.to_str().is_some_and(names_a_cloudflare_login) { next.env_remove(key); } }
    next.args(&command[1..]);
    // Said before, as nothing is left to say it after. The command has none of this program's descriptors to unsay it with.
    if let Err(error) = say(STARTED) { return error; }
    let error = if wanted.watched { watch(next, say) } else { next.exec() };
    let _ = say(&format!("{NO_COMMAND}{}: {error}", command[0]));
    error
}

#[cfg(test)]
mod tests {
    use super::{Hidden, Path, Placed, astray, emptied, left, missing, mounts, nothing_at, unasked};

    fn hidden(path: &str, device: &str, within: &str) -> Hidden { Hidden { path: path.into(), device: device.into(), within: within.into(), empty: true } }

    #[test]
    fn a_hidden_place_may_show_only_where_it_was() {
        let gh = [hidden("/home/o/.config/gh", "8:1", "/@home/o/.config/gh"), hidden("/run/user/1", "0:9", "/")];
        let line = |within: &str, at: &str, device: &str| format!("5 1 {device} {within} {at} rw - ext4 /dev/x rw\n");
        // The whole tree, the folders pinned on the way, the empty folder over it, and what was mounted there before.
        let fine = [line("/@", "/", "8:1"), line("/@home", "/home", "8:1"), line("/@home/o/.config", "/home/o/.config", "8:1"),
            line("/", "/home/o/.config/gh", "0:77"), line("/", "/run/user/1", "0:9"), line("/@home/o/.config/ghost", "/x", "8:1")].concat();
        assert_eq!(astray(&gh, &fine), None);
        for (within, at) in [("/@home/o/.config/gh", "/home/o/.config/pnpm"), ("/@home/o/.config", "/mnt"), ("/@home/o/.config/gh/hosts.yml", "/tree/x")] {
            assert!(astray(&gh, &(fine.clone() + &line(within, at, "8:1"))).is_some(), "{within} at {at}");
        }
        // Mounted back in its own place it isn't astray, and then it isn't empty.
        assert_eq!(astray(&gh, &(fine + &line("/@home/o/.config/gh", "/home/o/.config/gh", "8:1"))), None);
    }

    #[test]
    fn a_disk_mounted_twice_is_hidden_at_both_paths_or_not_at_all() {
        let line = |within: &str, at: &str| format!("5 1 8:1 {within} {at} rw - ext4 /dev/x rw\n");
        let table = [line("/data", "/home/o/data"), line("/", "/mnt/disk"), line("/data/views/socket", "/home/o/data/views/socket")].concat();
        let (one, other) = (hidden("/home/o/data/views", "8:1", "/data/views"), hidden("/mnt/disk/data/views", "8:1", "/data/views"));
        assert!(astray(std::slice::from_ref(&one), &table).is_some_and(|why| why.ends_with("at /mnt/disk")));
        assert_eq!(astray(&[one, other], &table), None);
    }

    #[test]
    fn a_mount_that_landed_elsewhere_leaves_its_own_place_without() {
        let place = |at: &str, source: Option<&str>, outside| Placed { id: at.into(), at: at.into(), source: source.map(|s| ("8:1".into(), s.into())), outside, nothing: false, may_go: false };
        let line = |within: &str, at: &str, device: &str| format!("5 1 {device} {within} {at} rw - ext4 /dev/x rw\n");
        // The home is bound over itself, and brings the disk mounted in it along.
        let asked = [place("/h", Some("/h"), 0), place("/h/disk", Some("/disk"), 1), place("/h/gh", None, 0), place("/h/made", Some("/h/made"), 0)];
        let asked: Vec<&Placed> = asked.iter().collect();
        let base = [line("/", "/", "8:1"), line("/disk", "/h/disk", "8:1"), line("/h", "/h", "8:1"), line("/disk", "/h/disk", "8:1")].concat();
        let rest = [line("/disk", "/h/disk", "8:1"), line("/", "/h/gh", "0:7"), line("/h/made", "/h/made", "8:1")];
        assert_eq!(missing(&asked, &(base.clone() + &rest.concat())), None);
        for (at, instead) in [(0, line("/disk", "/h/views", "8:1")), (1, line("/", "/h/x", "0:7")), (2, line("/views", "/h/views", "8:1")), (2, line("/views", "/h/made", "8:1"))] {
            let mut rest = rest.clone();
            rest[at] = instead;
            assert!(missing(&asked, &(base.clone() + &rest.concat())).is_some(), "{rest:?}");
        }
    }

    /// A folder that was only pinned for a socket may be gone with it, unless its mount went somewhere else first.
    #[test]
    fn a_folder_that_may_go_is_gone_only_with_nothing_left_of_it_anywhere() {
        let line = |within: &str, at: &str| format!("5 1 8:1 {within} {at} rw - ext4 /dev/x rw\n");
        let placed = [Placed { id: String::new(), at: "/h/t".into(), source: Some(("8:1".into(), "/h/t".into())), outside: 0, nothing: false, may_go: true }];
        let outside = line("/", "/") + &line("/disk", "/disk");
        assert_eq!(unasked(&placed, &outside, &outside), None);
        assert_eq!(unasked(&placed, &outside, &(outside.clone() + &line("/h/t", "/h/t"))), None);
        for landed in ["/h/t", "/h/t//deleted", "/h/other"] {
            assert_eq!(unasked(&placed, &outside, &(outside.clone() + &line(landed, "/usr/bin"))).as_deref(), Some(Path::new("/usr/bin")));
        }
        assert!(unasked(&placed, &outside, &(outside.clone() + &line("/h/t", "/disk"))).is_some(), "over a mount there was");

        let base = farcooler_core::scratch::dir("view-left");
        assert!(left(&base.join("gone/s"), 4));
        std::fs::create_dir_all(base.join("a/b")).unwrap();
        std::fs::write(base.join("a/b/s"), "").unwrap();
        assert!(left(&base.join("a"), 4) && !left(&base.join("a"), 1));
        std::fs::write(base.join("a/note"), "x").unwrap();
        assert!(!left(&base.join("a"), 4));
    }

    #[test]
    fn a_path_with_a_blank_is_read_as_it_is() {
        let read = mounts("5 1 8:1 /a\\040b /home/o/Code\\040-\\040Insiders rw - ext4 /dev/x rw\n");
        assert_eq!((read[0].within.as_path(), read[0].at.as_path()), (Path::new("/a b"), Path::new("/home/o/Code - Insiders")));
    }

    #[test]
    fn a_login_isnt_nothing_and_an_empty_place_is() {
        let base = farcooler_core::scratch::dir("view-check");
        std::fs::write(base.join("login"), "x").unwrap();
        std::fs::write(base.join("empty"), "").unwrap();
        assert!(!nothing_at(&base) && !nothing_at(&base.join("login")));
        assert!(emptied(&base.join("empty")) && emptied(&base.join("absent")) && !emptied(&base.join("login")) && !emptied(&base));
        let _socket = std::os::unix::net::UnixListener::bind(base.join("s")).unwrap();
        assert!(!emptied(&base.join("s")), "one that still listens is no empty file");
        assert!(nothing_at(&base.join("empty")) && nothing_at(&base.join("absent")) && nothing_at(Path::new("/dev/null")));
    }
}
