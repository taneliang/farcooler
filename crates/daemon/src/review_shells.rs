//! A reviewer's commands, started outside the view its Claude runs in (ov-2140).
//!
//! An agent review keeps its commands from the reviewer's transcript with a `bwrap` around each (ov-1947,
//! `workflow_runtime::review_shell`). The reviewer's Claude now runs in a `bwrap` of its own, which keeps the owner's
//! sign-ins from it (`agent_view`), and where AppArmor confines `bwrap` one can't start inside another. So the step's
//! pane runs `farcoolerd --review-shells <socket> <wrapper> <folders> -- <the view>`: it starts the view as its child, in its own
//! process group, and stays outside. Claude's shell prefix (`prefix_script`) hands each command to it with
//! `farcoolerd --review-shell <socket> <command>`, and it runs the wrapper for it, on the caller's own stdin and output.
//!
//! **It widens nothing.** Whatever reaches the socket gets the wrapper's sandbox, which hides the home folder whole and
//! has no network. The wrapper, its environment and its `PATH` are the step's own, never the caller's: the caller's
//! environment is set by the shell inside the sandbox, as text in front of the command. The engine's hooks aren't run
//! here at all; they run in the view.
//!
//! **It ends with its caller.** A command whose client is gone, as when Claude stops it, is killed with its group.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]
use std::path::{Path, PathBuf};

/// The folders a review's sandbox binds, by where they really are when the step starts.
///
/// The sandbox is made outside the view, and other steps' agents can write the folders these are in. So each is opened
/// here for each command from `/`, one name at a time and through no link, and `bwrap` binds what was opened. A folder
/// swapped for a link to a sign-in is then refused, whenever that happens.
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct Folders {
    /// The tree, the build folder and the scratch.
    pub writable: Vec<PathBuf>,
    /// The review's own temp folder. Only Claude's folder and working-folder file in it are bound.
    pub temp: PathBuf,
    /// What comes back read-only: where it is seen, and where it is.
    pub shown: Vec<(PathBuf, PathBuf)>,
    pub snapshots: Vec<PathBuf>,
    /// The owner's sign-ins and servers, which no mount may show.
    pub hidden: Vec<PathBuf>,
}

/// How a step's view is made: bwrap's arguments, and what must hold once it is.
#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct Plan {
    pub arguments: Vec<String>,
    /// Folders hidden, or kept from being renamed, only for a socket in them. One that is gone by now held nothing else.
    #[serde(default)]
    pub may_go: std::collections::BTreeSet<PathBuf>,
    /// Hidden files that are never taken away: the database's log and its index. One that isn't there is made, so the view
    /// hides it before anything is written to it.
    #[serde(default)]
    pub lasting: std::collections::BTreeSet<PathBuf>,
    pub read_only: Vec<PathBuf>,
    /// Each hidden place, and whether it is empty inside.
    pub hidden: Vec<(PathBuf, bool)>,
}

/// Make an empty file at `path`, for its owner alone, if there is none.
pub(crate) fn made_if_missing(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    match std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path) {
        Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => Err(error),
        _ => Ok(()),
    }
}

/// The `farcoolerd` flag that starts a review's view and serves its commands.
pub(crate) const SERVE: &str = "--review-shells";
/// The flag a step's view is entered with: `farcoolerd --step-view <bwrap> <arguments> -- <the command>`.
pub(crate) const ENTER: &str = "--step-view";
/// What stands in place of the `--` before a command that is watched, so a kill can be told from an exit (`view_check::EXITED`).
pub(crate) const WATCHED: &str = "--watched";
/// The flag its client runs with.
const ASK: &str = "--review-shell";

/// What Claude's `CLAUDE_CODE_SHELL_PREFIX` names in a view: the engine's hooks run as they are, all else is handed over.
pub(crate) fn prefix_script(hooks: &[String], server: &Path, socket: &Path) -> String {
    let quote = |path: &Path| farcooler_core::shell::shell_quote(&path.to_string_lossy());
    let hooks: String = hooks.iter().map(|hook|
        format!("if [ \"$1\" = {} ]; then exec /bin/sh -c \"$1\"; fi\n", farcooler_core::shell::shell_quote(hook))).collect();
    format!("#!/bin/sh\n# Far Cooler: a reviewer's commands run in a sandbox started outside this one (ov-2140).\n{hooks}exec {} {ASK} {} \"$1\"\n",
        quote(server), quote(socket))
}

/// `path`, an absolute one, opened from `/` through no link; `None` when it isn't there.
pub(crate) fn open_through_no_link(path: &Path) -> std::io::Result<Option<std::os::fd::OwnedFd>> {
    #[cfg(target_os = "linux")]
    return linux::open(path);
    #[cfg(not(target_os = "linux"))]
    { let _ = path; Ok(None) }
}

/// Run as the server or its client, if that is how this process was started: the exit status for `main`.
#[cfg(not(target_os = "linux"))]
pub fn from_args() -> Option<i32> { None }
#[cfg(target_os = "linux")]
pub fn from_args() -> Option<i32> {
    let args: Vec<String> = std::env::args_os().map(|arg| arg.to_string_lossy().into_owned()).collect();
    match args.get(1).map(String::as_str) {
        Some(SERVE) if args.len() > 6 && args[5] == "--" =>
            Some(linux::serve(Path::new(&args[2]), Path::new(&args[3]), Path::new(&args[4]), &args[6..])),
        Some(ASK) if args.len() == 4 => Some(linux::ask(Path::new(&args[2]), &args[3]).unwrap_or_else(|error| {
            eprintln!("Far Cooler couldn't run this review's command: {error}");
            126
        })),
        Some(ENTER) if args.len() > 5 && ["--", WATCHED].contains(&args[4].as_str()) => {
            let error = linux::enter(&args[2], Path::new(&args[3]), args[4] == WATCHED, &args[5..]);
            eprintln!("Far Cooler couldn't start this step where the owner's sign-ins are hidden: {error}");
            Some(126)
        }
        Some(crate::view_check::CHECK) if args.len() > 5 && args[4] == "--" => {
            let error = crate::view_check::check(&args[2], &args[3], &args[5..]);
            eprintln!("Far Cooler stopped this before it started, as the owner's sign-ins may not be hidden from it: {error}");
            Some(126)
        }
        Some(SERVE | ASK | ENTER) => { eprintln!("{SERVE}, {ASK} and {ENTER} are run by the engine"); Some(125) }
        _ => None,
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::io::{IoSlice, IoSliceMut, Read, Write};
    use std::mem::MaybeUninit;
    use std::ffi::OsStr;
    use std::os::fd::{AsFd, AsRawFd, IntoRawFd, OwnedFd};
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::os::unix::process::{CommandExt, ExitStatusExt};
    use std::path::{Component, Path, PathBuf};
    use std::process::{Command, ExitStatus};
    use std::sync::Arc;
    use std::time::Duration;

    use rustix::fs::{FileType, Mode, OFlags};
    use rustix::net::{RecvAncillaryBuffer, RecvAncillaryMessage, RecvFlags, SendAncillaryBuffer, SendAncillaryMessage, SendFlags};

    use super::{Folders, Plan};
    use crate::view_check::Wanted;

    /// Where the wrapper's own programs (`bwrap`, `sed`, `setpriv`) are found: never in a folder a step can write.
    const PATH: &str = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/run/current-system/sw/bin";
    /// A command and an environment, both bounded by what `exec` takes.
    const LARGEST: usize = 4 << 20;
    /// Never set again inside: how the wrapper's shell itself works, and what names a server of the owner's.
    const DROPPED: [&str; 13] = ["_", "SHLVL", "PWD", "OLDPWD", "IFS", "TMUX", "TMUX_PANE", "STY", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS", "DBUS_SYSTEM_BUS_ADDRESS", "BASHOPTS"];

    #[derive(serde::Serialize, serde::Deserialize)]
    struct Asked { dir: String, command: String, environment: Vec<(String, String)> }

    fn code(status: ExitStatus) -> i32 { status.code().unwrap_or_else(|| 128 + status.signal().unwrap_or(0)) }

    /// Become bwrap, with every folder and file it binds opened here. Only an error returns.
    pub(super) fn enter(bwrap: &str, arguments: &Path, watched: bool, command: &[String]) -> std::io::Error {
        // The engine made it. Without it no step is started, as nothing could say that one was.
        let started = match std::fs::OpenOptions::new().write(true).custom_flags(libc::O_NOFOLLOW)
            .open(arguments.with_extension(crate::view_check::STARTED_FILE)) { Ok(file) => file, Err(error) => return error };
        let prepared = || -> std::io::Result<Vec<String>> {
            let mut plan: Plan = serde_json::from_slice(&std::fs::read(arguments)?)?;
            for path in &plan.lasting { super::made_if_missing(path)?; }
            let (mut given, mut arguments, mut placed) = (Vec::new(), plan.arguments.into_iter(), Vec::new());
            while let Some(argument) = arguments.next() {
                // A place that is gone since the plan was made, an ended ssh agent's folder or an old copy of the database
                // say, has nothing to hide or protect. bwrap would make it again, and can't in a folder that is read-only.
                let there = |seen: &str| Ok::<_, std::io::Error>(open(Path::new(seen))?.is_some());
                if argument == "--tmpfs" && let Some(seen) = arguments.next() {
                    if !there(&seen)? { for _ in 0..2 { given.pop(); } continue; }
                    placed.push((String::new(), PathBuf::from(&seen), None));
                    given.extend([argument, seen]);
                    continue;
                }
                if !matches!(argument.as_str(), "--bind" | "--ro-bind") { given.push(argument); continue; }
                let (Some(source), Some(seen)) = (arguments.next(), arguments.next()) else { return Err(std::io::Error::other("a mount names no place")) };
                if argument == "--ro-bind" && !there(&seen)? {
                    plan.read_only.retain(|path| path != Path::new(&seen));
                    continue;
                }
                let opened = open(Path::new(&source))?;
                if argument == "--bind" && plan.may_go.contains(Path::new(&seen)) {
                    // Gone now, or as bwrap comes to it: it takes no folder that is only open for one that isn't there any
                    // more, so it looks for this one by path. What it then mounted is checked inside, as all is.
                    if opened.is_some() {
                        placed.push((String::new(), PathBuf::from(&seen), Some(PathBuf::from(&source))));
                        given.extend(["--bind-try".into(), source, seen]);
                    }
                    continue;
                }
                let opened = opened.ok_or_else(|| std::io::Error::other(format!("{source} is gone")))?;
                placed.push((String::new(), PathBuf::from(&seen), Some(PathBuf::from(&source))));
                given.extend([format!("{argument}-fd"), kept(opened)?.to_string(), seen]);
            }
            // The source of a place that must be seen as it is, is that place. Any other is empty.
            let nothing: Vec<bool> = placed.iter().map(|(_, at, source)| source.as_ref() != Some(at)).collect();
            let mut placed = crate::view_check::place(placed)?;
            for (place, nothing) in placed.iter_mut().zip(nothing) {
                // Its mount must be there even while the file is empty, as it won't stay so.
                place.nothing = nothing && !plan.lasting.contains(place.at());
                place.may_go = plan.may_go.contains(place.at());
            }
            let given: Vec<u8> = given.iter().flat_map(|argument| [argument.as_bytes(), b"\0"].concat()).collect();
            let listed = kept(held(&given)?)?.to_string();
            let [program, wanted] = check_with(&Wanted { hidden: crate::view_check::locate(plan.hidden)?, read_only: plan.read_only,
                outside: std::fs::read_to_string("/proc/self/mountinfo")?, placed, started: Some(kept(dup_high(&started)?)?), watched })?;
            Ok(vec!["--args".into(), listed, "--".into(), format!("/proc/self/fd/{}", kept(program)?), crate::view_check::CHECK.into(),
                kept(wanted)?.to_string(), "all".into(), "--".into()])
        };
        let error = match prepared() { Ok(before) => Command::new(bwrap).args(before).args(command).exec(), Err(error) => error };
        let _ = crate::view_check::tell(&started, &error.to_string());
        error
    }
    /// `bytes` in a file no path leads to.
    fn held(bytes: &[u8]) -> std::io::Result<OwnedFd> {
        let mut file = std::fs::File::from(rustix::fs::memfd_create("step-view", rustix::fs::MemfdFlags::CLOEXEC)?);
        file.write_all(bytes)?;
        std::io::Seek::rewind(&mut file)?;
        dup_high(&file)
    }
    /// Clear of the numbers a wrapper uses itself.
    fn dup_high(fd: &impl AsFd) -> std::io::Result<OwnedFd> { Ok(rustix::io::fcntl_dupfd_cloexec(fd, 20)?) }
    /// This program, open, and what it is to check: inside, neither may be where any path leads.
    fn check_with(wanted: &Wanted) -> std::io::Result<[OwnedFd; 2]> {
        Ok([dup_high(&std::fs::File::open("/proc/self/exe")?)?, held(&serde_json::to_vec(wanted)?)?])
    }
    /// `fd`, left open for the program this process becomes. bwrap closes it once it has used it.
    fn kept(fd: OwnedFd) -> std::io::Result<i32> {
        rustix::io::fcntl_setfd(&fd, rustix::io::FdFlags::empty())?;
        Ok(fd.into_raw_fd())
    }

    pub(super) fn serve(socket: &Path, wrapper: &Path, folders: &Path, argv: &[String]) -> i32 {
        let folders: Arc<Folders> = match std::fs::read(folders).and_then(|raw| Ok(serde_json::from_slice(&raw)?)) {
            Ok(folders) => Arc::new(folders),
            Err(error) => { eprintln!("{}: cannot read the review's folders: {error}", super::SERVE); return 126; }
        };
        // SAFETY: `umask` takes and returns plain integers, and no other thread runs yet.
        let mask = unsafe { libc::umask(0o177) };
        let listener = UnixListener::bind(socket);
        unsafe { libc::umask(mask); }
        let listener = match listener {
            Ok(listener) => listener,
            Err(error) => { eprintln!("{}: cannot listen on {}: {error}", super::SERVE, socket.display()); return 126; }
        };
        let mut view = match Command::new(&argv[0]).args(&argv[1..]).spawn() {
            Ok(view) => view,
            Err(error) => { eprintln!("{}: cannot start the review: {error}", super::SERVE); return 126; }
        };
        let wrapper = wrapper.to_path_buf();
        std::thread::spawn(move || for stream in listener.incoming().flatten() {
            let (wrapper, folders) = (wrapper.clone(), folders.clone());
            std::thread::spawn(move || if let Err(error) = answer(&stream, &wrapper, &folders) {
                let _ = writeln!(&stream, "{error}");
            });
        });
        // Whatever it left running is ended by the hold this runs under.
        view.wait().map_or(126, code)
    }

    /// Run what one client asks for, and tell it how that ended: `=<code>`, or why it didn't run.
    fn answer(stream: &UnixStream, wrapper: &Path, folders: &Folders) -> std::io::Result<()> {
        let peer = rustix::net::sockopt::socket_peercred(stream)?;
        if peer.uid != rustix::process::geteuid() { return Err(std::io::Error::other("not this user")); }
        let (asked, [input, output, errors]) = receive(stream)?;
        let opened = opened(folders, &asked.command)?;
        let named: Vec<String> = opened.iter().map(|(path, fd)| format!("{} {path}", fd.as_raw_fd())).collect();
        // The wrapper says which of these it bound, by descriptor.
        let placed: Vec<_> = opened.iter().map(|(path, fd)| Ok((fd.as_raw_fd().to_string(), PathBuf::from(path),
            Some(std::fs::read_link(format!("/proc/self/fd/{}", fd.as_raw_fd()))?)))).collect::<std::io::Result<_>>()?;
        let check = check_with(&Wanted { hidden: crate::view_check::locate(folders.hidden.iter().map(|path| (path.clone(), true)))?,
            read_only: Vec::new(), outside: String::new(), placed: crate::view_check::place(placed)?, started: None, watched: false })?;
        let raw: Vec<i32> = opened.iter().map(|(_, fd)| fd).chain(&check).map(|fd| fd.as_raw_fd()).collect();
        let mut command = Command::new(wrapper);
        command.env("FARCOOLER_REVIEW_FOLDERS", named.join("\n"))
            .env("FARCOOLER_REVIEW_CHECK", format!("/proc/self/fd/{} {} {}", raw[raw.len() - 2], crate::view_check::CHECK, raw[raw.len() - 1]));
        command.arg(with_environment(&asked)).current_dir(&asked.dir).env("PATH", PATH)
            .stdin(input).stdout(output).stderr(errors);
        // SAFETY: `setsid` and `fcntl` are async-signal-safe, and the descriptors stay open until the child has started.
        // The group `setsid` makes is what is killed below. bwrap closes each descriptor before the command starts.
        unsafe { command.pre_exec(move || {
            if libc::setsid() < 0 || raw.iter().any(|fd| libc::fcntl(*fd, libc::F_SETFD, 0) < 0) { return Err(std::io::Error::last_os_error()); }
            Ok(())
        }); }
        let mut child = command.spawn()?;
        drop((opened, check));
        // The child holds its own copies now, so its output ends when it does.
        drop(command);
        stream.set_read_timeout(Some(Duration::from_millis(20)))?;
        loop {
            if let Some(status) = child.try_wait()? { return writeln!(&*stream, "={}", code(status)); }
            match (&*stream).read(&mut [0u8; 1]) {
                Err(error) if matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut | std::io::ErrorKind::Interrupted) => {}
                // It hung up. The child isn't reaped yet, so its number is still its group's.
                _ => {
                    unsafe { libc::killpg(child.id() as i32, libc::SIGKILL); }
                    child.wait()?;
                    return Ok(());
                }
            }
        }
    }

    /// `path`, an absolute one, opened from `/` through no link; `None` when it isn't there.
    pub(super) fn open(path: &Path) -> std::io::Result<Option<OwnedFd>> {
        let mut at = rustix::fs::open("/", OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC, Mode::empty())?;
        for part in path.components().skip(1) {
            let Component::Normal(name) = part else { return Err(std::io::Error::other("not a plain path")) };
            match inside(&at, name)? { Some(next) => at = next, None => return Ok(None) }
        }
        Ok(Some(at))
    }
    /// `name` in `folder`, itself and not where it leads.
    fn inside(folder: &OwnedFd, name: &OsStr) -> std::io::Result<Option<OwnedFd>> {
        let found = match rustix::fs::openat(folder, name, OFlags::PATH | OFlags::NOFOLLOW | OFlags::CLOEXEC, Mode::empty()) {
            Err(rustix::io::Errno::NOENT) => return Ok(None),
            found => found?,
        };
        let kind = FileType::from_raw_mode(rustix::fs::fstat(&found)?.st_mode);
        if kind == FileType::Symlink {
            return Err(std::io::Error::other(format!("{} became a link", name.to_string_lossy())));
        }
        Ok(Some(found))
    }

    /// Every folder and file the sandbox binds, open, by the path it is seen at.
    fn opened(folders: &Folders, command: &str) -> std::io::Result<Vec<(String, OwnedFd)>> {
        let said = |path: &Path| path.to_string_lossy().into_owned();
        let mut all = Vec::new();
        for path in &folders.writable {
            let Some(folder) = open(path)? else { continue };
            // A file in the tree under review, or its folder: never writable.
            if let Some(git) = inside(&folder, OsStr::new(".git"))? { all.push((said(&path.join(".git")), git)); }
            all.push((said(path), folder));
        }
        // SAFETY: takes nothing and returns this process's user.
        let claude = format!("claude-{}", unsafe { libc::getuid() });
        if let Some(temp) = open(&folders.temp)? {
            if let Some(own) = inside(&temp, OsStr::new(&claude))? { all.push((said(&folders.temp.join(&claude)), own)); }
            // Where Claude's Bash line says to write its working folder, as the wrapper reads it.
            if let Some((_, file)) = command.rsplit_once(" && pwd -P >| ") {
                let name = Path::new(file).file_name().and_then(OsStr::to_str).unwrap_or_default();
                if name.starts_with("claude-") && name.ends_with("-cwd") {
                    let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
                    drop(rustix::fs::openat(&temp, name, flags, Mode::from_raw_mode(0o600))?);
                    if let Some(file) = inside(&temp, OsStr::new(name))? { all.push((said(&folders.temp.join(name)), file)); }
                }
            }
        }
        let shown = folders.shown.iter().map(|(seen, real)| (seen, real)).chain(folders.snapshots.iter().map(|path| (path, path)));
        for (seen, real) in shown {
            // One that isn't what it was isn't shown; the rest of the review goes on.
            if let Ok(Some(folder)) = open(real) { all.push((said(seen), folder)); }
        }
        // Each path once, and clear of the numbers the wrapper uses itself.
        let mut seen = std::collections::BTreeSet::new();
        all.retain(|(path, _)| seen.insert(path.clone()));
        all.into_iter().map(|(path, fd)| Ok((path, dup_high(&fd)?))).collect()
    }

    /// The caller's environment as the sandbox's own shell sets it, then the command, untouched to its end: the wrapper
    /// reads the file Claude keeps its folder in from there.
    fn with_environment(asked: &Asked) -> String {
        let mut text = String::new();
        for (key, value) in &asked.environment {
            let named = key.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
            if named && !DROPPED.contains(&key.as_str()) && (key == "PATH" || std::env::var(key).ok().as_ref() != Some(value)) {
                text.push_str(&format!("export {key}={}\n", farcooler_core::shell::shell_quote(value)));
            }
        }
        // The server's own PATH isn't the caller's, whatever the two say.
        if !asked.environment.iter().any(|(key, _)| key == "PATH") { text.push_str("unset PATH\n"); }
        text + &asked.command
    }

    fn receive(stream: &UnixStream) -> std::io::Result<(Asked, [OwnedFd; 3])> {
        let mut size = [0u8; 4];
        let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(3))];
        let mut control = RecvAncillaryBuffer::new(&mut space);
        let got = rustix::net::recvmsg(stream, &mut [IoSliceMut::new(&mut size)], &mut control, RecvFlags::CMSG_CLOEXEC)?;
        let fds: Vec<OwnedFd> = control.drain().filter_map(|message| match message {
            RecvAncillaryMessage::ScmRights(fds) => Some(fds), _ => None }).flatten().collect();
        (&*stream).read_exact(&mut size[got.bytes..])?;
        let fds = fds.try_into().map_err(|_| std::io::Error::other("a command comes with its input and outputs"))?;
        let size = u32::from_be_bytes(size) as usize;
        if size > LARGEST { return Err(std::io::Error::other("the command is too long")); }
        let mut asked = vec![0u8; size];
        (&*stream).read_exact(&mut asked)?;
        Ok((serde_json::from_slice(&asked)?, fds))
    }

    pub(super) fn ask(socket: &Path, command: &str) -> std::io::Result<i32> {
        let stream = UnixStream::connect(socket)?;
        let asked = serde_json::to_vec(&Asked { dir: std::env::current_dir()?.to_string_lossy().into_owned(), command: command.into(),
            environment: std::env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).collect() })?;
        let (input, output, errors) = (std::io::stdin(), std::io::stdout(), std::io::stderr());
        let fds = [input.as_fd(), output.as_fd(), errors.as_fd()];
        let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(3))];
        let mut control = SendAncillaryBuffer::new(&mut space);
        control.push(SendAncillaryMessage::ScmRights(&fds));
        let size = u32::try_from(asked.len()).map_err(std::io::Error::other)?.to_be_bytes();
        if rustix::net::sendmsg(&stream, &[IoSlice::new(&size)], &mut control, SendFlags::empty())? != size.len() {
            return Err(std::io::Error::other("the review's command server took no command"));
        }
        (&stream).write_all(&asked)?;
        let mut said = String::new();
        (&stream).read_to_string(&mut said)?;
        said.trim().strip_prefix('=').and_then(|code| code.parse().ok()).ok_or_else(|| std::io::Error::other(
            if said.trim().is_empty() { "the review's command server went away".to_owned() } else { said.trim().to_owned() }))
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    /// Only the engine's own hooks run in the view; any other command, however like one, goes to the server.
    #[test]
    fn the_prefix_runs_the_hooks_and_hands_over_the_rest() {
        let script = super::prefix_script(&["echo 'the hook'".to_owned()], Path::new("/bin/echo"), Path::new("/a socket"));
        let run = |command: &str| {
            let out = std::process::Command::new("/bin/sh").args(["-c", &script, "prefix", command]).output().unwrap();
            assert!(out.status.success(), "{out:?}");
            String::from_utf8(out.stdout).unwrap()
        };
        assert_eq!(run("echo 'the hook'"), "the hook\n");
        assert_eq!(run("echo 'the hook'; id"), "--review-shell /a socket echo 'the hook'; id\n");
    }
}
