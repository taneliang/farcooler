//! What an agent review's tool processes run in (ov-1947, round four).
//!
//! The review's key reaches its reviewer in the step's answer to a hook, and Claude writes that answer to its
//! transcript under its config folder (`~/.claude/projects/...`). Every process the reviewer starts runs as the same
//! user, so without more a `build.rs` the reviewer builds could read the key there and give a verdict with it from
//! under the agent. It could also rewrite the shell snapshot Claude sources before each command, or a settings file,
//! and so act as the agent itself. So no process the reviewer starts may see those files, nor the engine's root,
//! which holds the hook sockets a line would go to and the step's receipts.
//!
//! Claude's own Bash sandbox would do this, but it won't start without `socat`, which this runner doesn't have. So the
//! engine puts every shell command Claude spawns through a wrapper of its own (`CLAUDE_CODE_SHELL_PREFIX`). Claude
//! hands the wrapper each command as one argument: a hook's command exactly as its settings give it, and a Bash call
//! as the whole line Claude assembles (checked against the real `claude`: reports/ov-1947/report.md). The wrapper runs
//! the engine's own hook commands, matched exactly, as Claude would have. Everything else runs in `bwrap` with the
//! Claude config folder and the engine root put out of sight (an empty tmpfs over each), in a pid namespace of its
//! own so it can't open the agent's `/proc` files either, and in a session of its own so it can't push keystrokes
//! into the pane. Claude's shell snapshots stay readable, never writable. Only Claude starts the wrapper: a process
//! inside the sandbox is already under it and can't take its commands back out.
//!
//! Round five: the hooks run outside the sandbox, so what they run and read (their program, the link and folders
//! on the way to it, the hooks file) must not be writable from inside, or a `build.rs` could replace the program and
//! run as the next hook. So the sandbox is read-only but for the tree under review, its build folder, its scratch and
//! temp, each with its `.git` read-only, and the wrapper refuses every command if a hook's program or the hooks file
//! is in one of those.
//!
//! Round six: the hooks' program is safe only if nothing outside the sandbox runs a command for one inside. A tmux
//! server does (`run-shell` runs its line as the server's child, unconfined), and so would the user's systemd or
//! D-Bus, or another agent's messaging socket. So a command reaches no same-user server: /tmp and `$TMPDIR` are its
//! own empty folders (but this review's own Claude files: round seven), the runtime folder and `$TMUX_TMPDIR` are hidden, every other live
//! socket on the machine has `/dev/null` bound over it, it has a network namespace of its own (no abstract sockets,
//! nothing on the host's loopback), and `TMUX` and the like aren't in its environment.
//!
//! Round seven: a temp folder's `claude-$UID` is shared by every Claude session of the user: other agents' scratchpad
//! scripts, which they run unconfined, and the task output they read back. So the review's Claude is given a temp of
//! its own under the step's scratch (`TMPDIR` and `CLAUDE_CODE_TMPDIR`, `review_temp`), and only that folder's
//! `claude-$UID` is bound back; nothing in the shared `/tmp/claude-$UID` or the user's `$TMPDIR/claude-$UID` is.
//!
//! Round ten: round seven gave the review's Claude its own `TMPDIR`, and the wrapper took its temps from the command's
//! own `$TMPDIR`, so the engine's real temp folder (the daemon's, which its agents inherit) stopped being hidden: it was
//! only read-only, with the sockets live at the command's start masked. That folder is where every Claude the engine
//! starts binds its messaging socket (`cc-socks/<pid>.sock`) and where the daemon binds pane fanouts, and other lanes
//! start agents all the time; a socket bound after the command started could be connected to from inside. So where the
//! engine and its agents keep sockets is baked into the wrapper as the daemon sees it (`engine_socket_folders`: its
//! temp folder, `TMUX_TMPDIR` and runtime folder, and the base of every lane's build folder, where other lanes' tests
//! bind theirs), never taken from the command's environment, and each is an empty folder inside, whatever socket comes
//! to be in it later. (macOS refuses every unix socket connect outside the writable folders, so it needs none.)
//!
//! Round eleven: the daemon's own socket (`farcoolerd.sock`) and the shared hook socket (`h.sock`) are in the daemon's
//! data folder, the engine root's parent, which wasn't hidden: they were only masked, with `/dev/null` bound over each.
//! A mask doesn't outlive the socket. When the daemon restarts it unlinks and binds the socket again at the same path;
//! the unlink detaches the mask in every other mount namespace, so the new socket shows through to a command still
//! running, and the daemon seats its caller in the review's pane. So in service mode the data folder is hidden too
//! (`Exec::data_root`): an empty folder inside, whatever is bound there later, with only the writable folders under it
//! (the tree under review, in `worktrees/`) bound back. A mask is now only for a socket no engine process binds; one
//! that is unlinked and bound again at its path is reachable, as the report's residual says.
//!
//! Round twelve: hiding the folders where sockets were found, one round at a time, left every other folder the user
//! can write, and others bind sockets in those too: every lane's gate runs its tests with `TMPDIR` under
//! `~/.cache/fct`, where real test daemons, their hook sockets and the tmux servers tests start are bound all the time.
//! A command that waits there for a tmux socket can have it run a line unconfined. So the view is turned around: a
//! socket can only be bound in a folder its binder can write, and on Linux every folder the user can write is hidden
//! (`user_folders`): the daemon's home folder whole, `/run`, `/dev/shm`, `/var/tmp`, and every other folder a scan at
//! launch finds the user can write (another disk's build folder, a world-writable folder under `/var`). What a build
//! needs from them comes back read-only (`shown_folders`): Rust's, Node's and the other toolchains, the `PATH` folders,
//! git's config and the tree's git folder; never one that is or holds a folder the engine keeps sockets in, nor
//! Claude's config folder. No socket another process binds later in the user's folders is in sight; only a socket in a
//! shown folder or a system folder is, as the report's residual says.
//!
//! A review that would run on any other agent is refused (`review_agent_refusal`): Codex has no such prefix and its
//! sandbox can't keep a path from being read, so its session log, which holds the key, would be in reach.
//!
//! Round eight: so is a review whose options pin a check to run beside it (`review_check_refusal`). That check is the
//! candidate's own command, run by the engine as a gate, outside this sandbox, in the same tree, while the reviewer
//! runs: it could rewrite what the hooks run, and it would build what the reviewer's sandboxed commands wrote.
use std::collections::BTreeSet;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;
use farcooler_workflow::digest;
use super::{Binding, Exec, LaunchFile, Result};

/// The file name a review's wrapper is kept under, beside its brief.
fn wrapper_path(root: &Path, binding: &Binding) -> PathBuf {
    root.join("receipts").join(format!("{}.review-shell", digest(&binding.effect)))
}

/// The shell the reviewer's Bash runs in, named to Claude (`CLAUDE_CODE_SHELL`) so the wrapper knows which one its
/// lines are written for.
pub(in crate::workflow_runtime) const REVIEW_SHELL: &str = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/bash" };

impl Exec {
    /// For an agent review on Claude, write its wrapper (on a launch) and say where it is. `settings` is the engine's
    /// hooks file, verified, whose commands are the only ones the wrapper runs outside the sandbox.
    pub(in crate::workflow_runtime) fn review_shell(&self, binding: &Binding, settings: Option<&LaunchFile>, launch: bool) -> Result<PathBuf> {
        let path = wrapper_path(&self.root, binding);
        if launch {
            self.launch_file(&path, &self.wrapper_for(binding, settings)?.0)?;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
        }
        Ok(path)
    }

    /// The wrapper's text, and the hooks it lets through.
    fn wrapper_for(&self, binding: &Binding, settings: Option<&LaunchFile>) -> Result<(String, Vec<String>, crate::review_shells::Folders)> {
        let hooks = match settings {
            Some(settings) => hook_commands(&serde_json::from_slice(&self.bytes(&settings.path)?)?),
            None => Vec::new(),
        };
        let confinement = self.review_confinement(binding, settings.map(|s| s.path.as_path()), &hooks)?;
        let text = wrapper_script(&hooks, &confinement);
        Ok((text, hooks, confinement.folders()?))
    }

    /// The same for the reviewer `binding` runs, made afresh: a view's copy is never read back from `receipts`, which
    /// other steps' processes can write (ov-2140).
    pub(in crate::workflow_runtime) fn review_shell_text(&self, binding: &Binding) -> Result<(String, Vec<String>, crate::review_shells::Folders)> {
        let settings = match self.coding.as_ref().map(|coding| &coding.harness) {
            Some(super::CodingHarness::Native { settings, .. }) => settings.as_ref(),
            _ => None,
        };
        self.wrapper_for(binding, settings)
    }

    /// What a review's sandbox hides, lets it write, and must never let it write (round five).
    pub(in crate::workflow_runtime) fn review_confinement(&self, binding: &Binding, settings: Option<&Path>, hooks: &[String]) -> Result<Confinement> {
        let root = std::fs::canonicalize(&self.root).unwrap_or_else(|_| self.root.clone());
        let scratch = self.step_scratch(binding)?;
        let writable = vec![self.tree(binding), self.step_build_dir(binding)?, scratch.clone()];
        let mut protected: Vec<String> = settings.map(|s| s.display().to_string()).into_iter().collect();
        protected.extend(hook_programs(hooks));
        let mut hidden = engine_socket_folders(&self.build_base()?);
        // macOS refuses unix socket connects outside the writable folders, and its deny would cover the tree under it.
        if !cfg!(target_os = "macos") {
            hidden.extend(self.data_root());
            // The rest of these are in `/run`, `/tmp` or the home, each hidden whole here.
            hidden.extend(super::agent_view::servers(&[]).into_iter().map(|(path, _)| path).filter(|path| path.starts_with("/var")));
        }
        // Round twelve: every folder the user can write is hidden, the home folder first, so no socket bound there later
        // shows through; only the toolchains and the tree's git folder come back, read-only.
        let mut shown = Vec::new();
        if !cfg!(target_os = "macos") && let Some(home) = home_folder() {
            let user = user_folders(&home);
            let mut seen: Vec<PathBuf> = hidden.clone();
            seen.push(root.clone());
            seen.push(home.join(".claude"));
            seen.extend(std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).filter(|p| p.is_absolute()));
            shown = shown_folders(&user, &seen, &toolchain_folders(&home), git_folders(&self.tree(binding)));
            hidden.extend(user);
        }
        // A shown folder may hold a sign-in, Cargo's or git's own, and that is empty inside. One that leads to a sign-in,
        // or holds one by another path than its own, isn't shown at all (ov-2140).
        let signs = home_folder().map(|home| super::agent_view::sign_ins(&home)).unwrap_or_default();
        // Nor one that leads to a server's folder, such as tmux's, which would run a line outside.
        let servers: Vec<PathBuf> = super::agent_view::servers(&[]).into_iter().map(|(path, _)| path).collect();
        // Each is resolved here once, and the sandbox gets the place that was checked, whatever leads there later.
        let engine: Vec<PathBuf> = [root.clone()].into_iter().chain(self.data_root()).collect();
        let mut opened = Vec::new();
        shown.retain(|shown| std::fs::canonicalize(shown).is_ok_and(|real| { let fine = !signs.iter().any(|sign|
            real.starts_with(sign) || sign.starts_with(&real) && real != *shown)
            && !servers.iter().chain(&engine).any(|kept| real.starts_with(kept) || kept.starts_with(&real));
            if fine { opened.push((shown.clone(), real)); }
            fine }));
        let masked = signs.into_iter().filter(|sign| shown.iter().any(|shown| sign.starts_with(shown))).collect();
        Ok(Confinement { root, writable, protected, temp: review_temp(&scratch), hidden, shown, masked, opened })
    }
}

/// The daemon's home folder, as it is on disk, or `None` if `HOME` names none.
pub(in crate::workflow_runtime) fn home_folder() -> Option<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME")?);
    if !home.is_absolute() { return None; }
    let home = std::fs::canonicalize(&home).ok()?;
    (home.parent().is_some()).then_some(home)
}

/// Folders every user can write that aren't found by a scan: the runtime folders (`/run`, which also holds the
/// user's, and every root service's socket a restart binds again), POSIX shared memory and the long-lived temp.
const USER_SPACE: [&str; 3] = ["/run", "/dev/shm", "/var/tmp"]; // tmp-exempt: the review hides the real system temp, not $TMPDIR
/// What the scan for writable folders never walks: kernel views, the device tree (but `/dev/shm`, in `USER_SPACE`),
/// the runtime folders, `/tmp` (the wrapper's own temp) and read-only snap images.
const UNSCANNED: [&str; 6] = ["/proc", "/sys", "/dev", "/run", "/tmp", "/snap"]; // tmp-exempt: the review hides the real system temp, not $TMPDIR

/// Every folder the user can write (round twelve), each hidden as an empty folder inside the sandbox: `home` whole,
/// `USER_SPACE`, and every folder outside them the user can write (`writable_folders` from `/`), such as another disk's
/// build folder or a world-writable folder under `/var`. A socket can be bound only in a folder its binder can write,
/// so whatever an unconfined process of the user's (another lane's gate, a test daemon, its tmux server, the user's
/// own) binds later, in a folder that exists now or one it makes, is in one of these and out of a command's sight. A
/// new folder the user can write outside them is root's doing; the scan is redone every few minutes to find it.
pub(in crate::workflow_runtime) fn user_folders(home: &Path) -> Vec<PathBuf> {
    let mut folders = vec![home.to_path_buf()];
    folders.extend(USER_SPACE.iter().map(PathBuf::from).filter(|p| p.is_dir()));
    let mut skip: Vec<PathBuf> = UNSCANNED.iter().map(PathBuf::from).collect();
    skip.push(home.to_path_buf());
    for found in scanned_writable_folders(&skip) {
        if !folders.iter().any(|f| found.starts_with(f)) { folders.push(found); }
    }
    folders
}

/// `writable_folders(/, skip)`, kept for a few minutes: the walk takes about a second, and only root makes a new folder
/// the user can write outside the home folder.
fn scanned_writable_folders(skip: &[PathBuf]) -> Vec<PathBuf> {
    /// When it was walked, what it skipped, and what it found.
    type Scan = (std::time::Instant, Vec<PathBuf>, Vec<PathBuf>);
    static SCAN: std::sync::Mutex<Option<Scan>> = std::sync::Mutex::new(None);
    let mut scan = SCAN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, key, found)) = scan.as_ref() && key == skip && at.elapsed() < Duration::from_secs(300) {
        return found.clone();
    }
    let found = writable_folders(Path::new("/"), skip);
    *scan = Some((std::time::Instant::now(), skip.to_vec(), found.clone()));
    found
}

/// Every folder under `from` the user can write, outermost only: the walk doesn't go into one it reports, nor into
/// `skip`, nor through a link, and it crosses into other disks mounted below. A folder it can't read is passed over:
/// what's below it can't be reached by its path from inside either.
pub(in crate::workflow_runtime) fn writable_folders(from: &Path, skip: &[PathBuf]) -> Vec<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let writable = |path: &Path| std::ffi::CString::new(path.as_os_str().as_bytes())
        .is_ok_and(|c| unsafe { libc::access(c.as_ptr(), libc::W_OK) } == 0);
    let mut found = Vec::new();
    let mut seen = BTreeSet::new();
    let mut stack = vec![from.to_path_buf()];
    while let Some(folder) = stack.pop() {
        if skip.iter().any(|s| s == &folder) { continue; }
        let Ok(meta) = std::fs::symlink_metadata(&folder) else { continue };
        if !meta.is_dir() || !seen.insert((meta.dev(), meta.ino())) { continue; }
        if writable(&folder) { found.push(folder); continue; }
        let Ok(entries) = std::fs::read_dir(&folder) else { continue };
        for entry in entries.flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) { stack.push(entry.path()); }
        }
    }
    found.sort();
    found
}

/// What a build needs from the home folder or another folder the user can write, as the daemon (whose environment its
/// agents inherit) names them: Rust's (`CARGO_HOME`, `RUSTUP_HOME`), Node's and Bun's, Go's, Homebrew's, git's config,
/// and every folder on `PATH`. Shown read-only, so a build still finds its compilers and crates.
pub(in crate::workflow_runtime) fn toolchain_folders(home: &Path) -> Vec<PathBuf> {
    let var = |key: &str| std::env::var_os(key).map(PathBuf::from).filter(|p| p.is_absolute());
    let mut folders = vec![var("CARGO_HOME").unwrap_or_else(|| home.join(".cargo")),
        var("RUSTUP_HOME").unwrap_or_else(|| home.join(".rustup")), home.join(".gitconfig"), home.join(".config/git")];
    folders.extend(["NVM_DIR", "BUN_INSTALL", "GOPATH", "HOMEBREW_PREFIX"].into_iter().filter_map(var));
    folders.extend(std::env::var_os("PATH").iter().flat_map(std::env::split_paths).filter(|p| p.is_absolute()));
    folders
}

/// The git folder a linked worktree's `.git` file names, and the repository's common folder it shares (its objects,
/// refs and config), so git works in the tree. Nothing for a tree whose `.git` is a folder in it.
pub(in crate::workflow_runtime) fn git_folders(tree: &Path) -> Vec<PathBuf> {
    let Ok(link) = std::fs::read_to_string(tree.join(".git")) else { return Vec::new() };
    let Some(gitdir) = link.lines().next().and_then(|l| l.strip_prefix("gitdir: ")) else { return Vec::new() };
    let Ok(gitdir) = std::fs::canonicalize(tree.join(gitdir.trim())) else { return Vec::new() };
    let common = std::fs::read_to_string(gitdir.join("commondir")).ok()
        .and_then(|c| std::fs::canonicalize(gitdir.join(c.trim())).ok());
    [Some(gitdir), common].into_iter().flatten().collect()
}

/// Which of `wanted` come back, read-only, inside `user` (the folders the user can write, hidden): each that is there
/// and under one of them, at its own path (its folder as it is on disk, its last name as it is, so a linked
/// `~/.gitconfig` is still found there); never one that is or leads under or holds a folder in `engine` (where the engine
/// and its agents keep sockets, its root, its data folder, Claude's config folder), nor a whole `user` folder.
pub(in crate::workflow_runtime) fn shown_folders(user: &[PathBuf], engine: &[PathBuf], wanted: &[PathBuf], git: Vec<PathBuf>) -> Vec<PathBuf> {
    let engine: Vec<PathBuf> = engine.iter().map(|e| std::fs::canonicalize(e).unwrap_or_else(|_| e.clone())).collect();
    let mut shown: Vec<PathBuf> = Vec::new();
    for want in wanted.iter().cloned().chain(git) {
        let (Some(folder), Some(name)) = (want.parent(), want.file_name()) else { continue };
        let Ok(folder) = std::fs::canonicalize(folder) else { continue };
        let placed = folder.join(name);
        let Ok(real) = std::fs::canonicalize(&placed) else { continue };
        if !user.iter().any(|u| placed.starts_with(u) && &placed != u) { continue; }
        if [&placed, &real].iter().any(|p| engine.iter().any(|e| p.starts_with(e) || e.starts_with(p))) { continue; }
        if !shown.contains(&placed) { shown.push(placed); }
    }
    shown
}

impl Exec {
    /// The daemon's data folder, whose `workflow` folder is the engine's root (round eleven): it holds the daemon's
    /// own socket (`farcoolerd.sock`) and the shared hook socket (`h.sock`), which the daemon binds afresh on every
    /// restart. Only in service mode, where the root is always `<data folder>/workflow`; elsewhere the root's parent
    /// is whatever folder a caller chose.
    pub(in crate::workflow_runtime) fn data_root(&self) -> Option<PathBuf> {
        if !self.service_mode { return None; }
        let root = std::fs::canonicalize(&self.root).unwrap_or_else(|_| self.root.clone());
        root.parent().filter(|p| p.parent().is_some()).map(Path::to_path_buf)
    }
}

/// Where the engine and the agents it starts keep sockets, as the daemon sees them (round ten): its temp folder
/// (`std::env::temp_dir`, which every agent it starts inherits as `TMPDIR` but a review's own: Claude's `cc-socks`, the
/// daemon's pane fanouts), `TMUX_TMPDIR` and the runtime folder (tmux, systemd, D-Bus), and `build_base`, under which
/// every lane's build folder is and other lanes' tests bind theirs. Taken from the daemon, never from the command,
/// whose `TMPDIR` is the review's own. Each is an empty folder inside the sandbox, so a socket bound there after a
/// command starts is out of its reach too. Linux only: macOS refuses unix socket connects outside the writable folders.
pub(in crate::workflow_runtime) fn engine_socket_folders(build_base: &Path) -> Vec<PathBuf> {
    if cfg!(target_os = "macos") { return Vec::new(); }
    let mut folders = vec![std::env::temp_dir()];
    for key in ["TMPDIR", "TMUX_TMPDIR", "XDG_RUNTIME_DIR"] {
        folders.extend(std::env::var_os(key).map(PathBuf::from).filter(|p| p.is_absolute()));
    }
    folders.push(build_base.to_path_buf());
    folders
}

/// The review's own temp folder (round seven): its Claude's `TMPDIR` and `CLAUDE_CODE_TMPDIR`, so its `claude-$UID`
/// is its own and not the one every Claude session of the user shares. Under the step's scratch, which the engine
/// clears when the step ends.
pub(in crate::workflow_runtime) fn review_temp(scratch: &Path) -> PathBuf { scratch.join("tmp") }

/// Where a review's commands run (ov-1947). The whole filesystem is read-only to them but for `writable` (the tree
/// under review, its build folder and scratch; the wrapper adds this review's own Claude files in `temp`, while `/tmp`
/// and `$TMPDIR` are otherwise the command's own), with `root`, Claude's config folder and where same-user servers keep
/// sockets hidden. `protected` is what the engine's hooks run and read outside the sandbox: their programs and the
/// hooks file. The wrapper refuses every command if one of them would be writable inside. `temp` is the review's own
/// temp folder (`review_temp`): only its `claude-$UID` is bound back, never a shared one. `hidden` is where the engine
/// and its agents keep sockets (`engine_socket_folders`, and in service mode the daemon's data folder,
/// `Exec::data_root`, and on Linux every folder the user can write, `user_folders`), each an empty folder inside, but for
/// the writable folders under one, which are bound back.
/// `shown` is what comes back read-only inside a hidden folder (round twelve): the toolchains and the tree's git folder.
#[derive(Clone, Debug)]
pub(in crate::workflow_runtime) struct Confinement {
    pub root: PathBuf, pub writable: Vec<PathBuf>, pub protected: Vec<String>, pub temp: PathBuf, pub hidden: Vec<PathBuf>,
    pub shown: Vec<PathBuf>,
    /// The owner's sign-ins inside a shown folder, each empty inside (ov-2140).
    pub masked: Vec<PathBuf>,
    /// Where each of `shown` really is.
    pub opened: Vec<(PathBuf, PathBuf)>,
}

impl Confinement {
    /// What a view's command server opens for the sandbox, each where it really is (`review_shells`, ov-2140).
    pub(in crate::workflow_runtime) fn folders(&self) -> Result<crate::review_shells::Folders> {
        let signs = home_folder().map(|home| super::agent_view::sign_ins(&home)).unwrap_or_default();
        let real = |path: &PathBuf| std::fs::canonicalize(path).ok();
        let writable: Vec<PathBuf> = self.writable.iter().filter_map(real).collect();
        if writable.iter().any(|path| signs.iter().any(|sign| path.starts_with(sign) || sign.starts_with(path))) {
            return Err(super::Error::Refused("a review's own folder leads to one of the owner's sign-ins"));
        }
        // Not made yet, or already there: under the scratch it is in, by name, so a link there is refused when opened.
        let temp = self.temp.parent().and_then(|p| std::fs::canonicalize(p).ok()).zip(self.temp.file_name())
            .map_or_else(|| self.temp.clone(), |(parent, name)| parent.join(name));
        let claude = [home_folder().map(|home| home.join(".claude")), std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from)];
        Ok(crate::review_shells::Folders { writable, temp,
            // Where a disk mounted twice shows one again, `user_folders` hides that folder too, and it is checked.
            hidden: signs.iter().chain(super::agent_view::servers(&[]).iter().map(|(path, _)| path))
                .map(|path| crate::view_check::everywhere(path)).collect::<std::io::Result<Vec<_>>>()?.concat(),
            shown: self.opened.clone(),
            snapshots: claude.iter().flatten().filter_map(real).map(|path| path.join("shell-snapshots")).collect() })
    }
}

/// The program each hook command runs: its first word, as the shell would split it.
pub(in crate::workflow_runtime) fn hook_programs(hooks: &[String]) -> Vec<String> {
    let programs: BTreeSet<String> = hooks.iter()
        .filter_map(|hook| shlex::split(hook).and_then(|words| words.into_iter().next())).collect();
    programs.into_iter().collect()
}

/// Why an agent review whose options pin a check (`ReviewOptions::check`) is refused (round eight). That check runs the
/// candidate's own command beside the reviewer, in the same tree, as an ordinary gate: outside the review's sandbox.
/// A `build.rs` or test it runs could rewrite the hooks' program or the hooks file, which Claude then runs unconfined
/// as its own child on the reviewer's next tool call, and so give a verdict as the reviewer; and it would build and run
/// whatever a sandboxed command of the reviewer's wrote into the tree. So nothing runs beside a review until that check
/// can run in the review's sandbox too; the check goes back to being a step of its own, before the review.
pub(in crate::workflow_runtime) const REVIEW_CHECK_REFUSAL: &str = "An agent's review can't run a check beside it (ov-1947): the check would \
    run the candidate's code outside the review's sandbox, where it could give a verdict as the reviewer. Remove `check` \
    from the review's options and run that check as a step of its own before the review.";

#[cfg(test)]
thread_local! {
    /// Lets this thread's tests run a check beside a review, to keep the overlap's machinery tested until the check can
    /// be confined. Never set outside tests.
    pub(in crate::workflow_runtime) static CHECK_BESIDE_REVIEW_FOR_TESTS: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Why an agent review with these options can't run, or `None` if it pins no check.
pub(in crate::workflow_runtime) fn review_check_refusal(options: Option<&crate::review_agent::ReviewOptions>) -> Option<&'static str> {
    #[cfg(test)]
    if CHECK_BESIDE_REVIEW_FOR_TESTS.with(|allowed| allowed.get()) { return None; }
    options.is_some_and(|o| o.check.is_some()).then_some(REVIEW_CHECK_REFUSAL)
}

/// Whether `why` is a reason an agent review is refused before anything launches: it fails once, with the reason.
pub(in crate::workflow_runtime) fn is_review_refusal(why: &str) -> bool { why == REVIEW_AGENT_REFUSAL || why == REVIEW_CHECK_REFUSAL }

/// Why an agent review on another agent than Claude is refused. The step fails with it rather than trying again.
pub(in crate::workflow_runtime) const REVIEW_AGENT_REFUSAL: &str = "An agent's review runs only on Claude, whose tool processes the engine \
    keeps from the reviewer's transcript and the engine's files (ov-1947). Move the review to a claude model.";

/// Why an agent review can't run on `agent`, or `None` for Claude.
pub(in crate::workflow_runtime) fn review_agent_refusal(agent: &str) -> Option<&'static str> {
    (agent != "claude").then_some(REVIEW_AGENT_REFUSAL)
}

/// Every command hook in a Claude settings file, as Claude hands each to the shell prefix.
pub(in crate::workflow_runtime) fn hook_commands(settings: &serde_json::Value) -> Vec<String> {
    let mut commands = BTreeSet::new();
    for groups in settings.get("hooks").and_then(|h| h.as_object()).into_iter().flat_map(|h| h.values()) {
        for group in groups.as_array().into_iter().flatten() {
            for hook in group.get("hooks").and_then(|h| h.as_array()).into_iter().flatten() {
                if hook.get("type").and_then(|t| t.as_str()).is_none_or(|t| t == "command")
                    && let Some(command) = hook.get("command").and_then(|c| c.as_str()) {
                    commands.insert(command.to_string());
                }
            }
        }
    }
    commands.into_iter().collect()
}

/// Paths, one per line, for the wrapper to loop over, or `None` if one holds a newline and so can't be named so.
fn lines<'a>(paths: impl IntoIterator<Item = &'a str>) -> Option<String> {
    let paths: Vec<&str> = paths.into_iter().collect();
    (!paths.iter().any(|p| p.contains('\n'))).then(|| farcooler_core::shell::shell_quote(&paths.join("\n")))
}

/// The wrapper: `$1` is one command. The engine's hooks run as they are; everything else runs where it can't see
/// the Claude config folder or `root`, and can write only in its tree, its build folder, scratch and temp.
pub(in crate::workflow_runtime) fn wrapper_script(hooks: &[String], confinement: &Confinement) -> String {
    let quote = |s: &str| farcooler_core::shell::shell_quote(s);
    let hook_test = if hooks.is_empty() { "false".to_string() } else {
        hooks.iter().map(|h| format!("[ \"$1\" = {} ]", quote(h))).collect::<Vec<_>>().join(" || ")
    };
    let root = quote(&confinement.root.display().to_string());
    let own_temp = quote(&confinement.temp.display().to_string());
    let writable: Vec<String> = confinement.writable.iter().map(|p| p.display().to_string()).collect();
    let hidden: Vec<String> = confinement.hidden.iter().map(|p| p.display().to_string()).collect();
    let shown: Vec<String> = confinement.shown.iter().map(|p| p.display().to_string()).collect();
    let masked: Vec<String> = confinement.masked.iter().map(|p| p.display().to_string()).collect();
    let (writable, protected, hidden, shown, masked, unnamed) = match (lines(writable.iter().map(String::as_str)),
        lines(confinement.protected.iter().map(String::as_str)), lines(hidden.iter().map(String::as_str)),
        lines(shown.iter().map(String::as_str)), lines(masked.iter().map(String::as_str))) {
        (Some(writable), Some(protected), Some(hidden), Some(shown), Some(masked)) => (writable, protected, hidden, shown, masked, ""),
        _ => ("''".into(), "''".into(), "''".into(), "''".into(), "''".into(), "refuse \"a path it names holds a newline\"\n"),
    };
    let confine = if cfg!(target_os = "macos") { MACOS_CONFINE } else { LINUX_CONFINE };
    // On macOS /tmp and $TMPDIR can't be made the command's own, so they stay writable, and the hooks' check counts them.
    let shared = if cfg!(target_os = "macos") { "1" } else { "''" };
    format!(r#"#!/bin/sh
# Far Cooler: every shell command an agent review's Claude spawns comes here (ov-1947). Its own hooks run as they
# are; anything else runs where it can't see Claude's config folder or the engine's root, can write only in its
# tree, its build folder, scratch and temp, and reaches no other process's socket. What the hooks run and read is
# never in one of those.
if {hook_test}; then exec /bin/sh -c "$1"; fi
c=$1
hide_root={root}
own_temp={own_temp}
claude_dir=${{CLAUDE_CONFIG_DIR:-$HOME/.claude}}
nl='
'
old_ifs=$IFS
refuse() {{ echo "Far Cooler can't confine this review: $1" >&2; exit 126; }}
{unnamed}set -f
shared_temps={shared}
baked_writable={writable}
baked_protected={protected}
baked_hidden={hidden}
baked_shown={shown}
baked_masked={masked}
real() {{ [ -d "$1" ] && (cd "$1" 2>/dev/null && pwd -P); }}
# A path as the kernel finds it from its folder: the folder resolved, the last name as it is.
placed() {{ d=$(real "$(dirname "$1")") || return 1; b=$(basename "$1"); [ "$d" = / ] && d=; printf '%s/%s' "$d" "$b"; }}
hidden=
uid=$(id -u)
# Claude's config folder and the engine root; and where same-user servers keep their sockets (round six): the
# runtime folder (the user's systemd and D-Bus, agents, Claude's messaging sockets) and tmux's own folder.
for d in "$HOME/.claude" "$claude_dir" "$hide_root" "/run/user/$uid" ${{XDG_RUNTIME_DIR:+"$XDG_RUNTIME_DIR"}} \
    ${{TMUX_TMPDIR:+"$TMUX_TMPDIR"}}; do
  r=$(real "$d") || continue
  [ "$r" = / ] && refuse "it would hide /"
  case "$nl$hidden$nl" in *"$nl$r$nl"*) continue ;; esac
  hidden="$hidden$nl$r"
done
# Where the engine and its agents keep sockets, as the daemon sees them, whatever the command's own environment says
# (round ten): its temp folder, where every Claude it starts binds its messaging socket, and the build folders' base.
IFS=$nl
for d in $baked_hidden; do
  case "$d" in /*) ;; *) refuse "a folder to hide isn't a full path: $d" ;; esac
  r=$(real "$d") || continue
  [ "$r" = / ] && refuse "it would hide /"
  case "$nl$hidden$nl" in *"$nl$r$nl"*) continue ;; esac
  hidden="$hidden$nl$r"
done
# What comes back read-only inside those (round twelve): the toolchains and the tree's git folder.
shown=
for d in $baked_shown; do
  case "$d" in /*) ;; *) refuse "a folder to show isn't a full path: $d" ;; esac
  r=$(placed "$d") || continue
  [ -e "$r" ] || continue
  [ "$r" = / ] && refuse "it would show / again"
  case "$nl$shown$nl" in *"$nl$r$nl"*) continue ;; esac
  shown="$shown$nl$r"
done
IFS=$old_ifs
# tmp-exempt: the real system temp is what this hides, whatever TMPDIR says
# /tmp and $TMPDIR, where the user's tmux, the daemon and other agents keep sockets. On Linux each is a fresh folder
# of the command's own, with only this review's own Claude files bound back (round seven): its own temp's claude-$uid
# and the file its Bash line writes its working folder to there. Every other session's claude-$uid is out of reach.
# sandbox-exec can't do that, so on macOS they stay writable but for those, and sockets are refused instead.
temps=
# tmp-exempt: the real system temp is what this hides, whatever TMPDIR says
for d in /tmp ${{TMPDIR:-/tmp}}; do
  case "$d" in /*) ;; *) refuse "a temp folder isn't a full path: $d" ;; esac
  case "$d" in *"$nl"*) refuse "a temp folder holds a newline" ;; esac
  r=$(real "$d") || continue
  [ "$r" = / ] && refuse "it would make / writable"
  case "$nl$temps$nl" in *"$nl$r$nl"*) continue ;; esac
  temps="$temps$nl$r"
done
case "$own_temp" in /*) ;; *) refuse "its own temp folder isn't a full path: $own_temp" ;; esac
own=
mine=$(real "$own_temp") && [ ! -L "$own_temp" ] || mine=
[ "$mine" = / ] && refuse "it would make / writable"
[ -n "$mine" ] && [ -d "$mine/claude-$uid" ] && [ ! -L "$mine/claude-$uid" ] && own="$mine/claude-$uid"
# Every other temp's claude-$uid is shared with the user's other Claude sessions: never writable (macOS denies it).
others=
old_ifs=$IFS
IFS=$nl
for t in $temps; do [ "$t" = "$mine" ] || others="$others$nl$t/claude-$uid"; done
IFS=$old_ifs
cwd_file=${{c##*' && pwd -P >| '}}
if [ "$cwd_file" != "$c" ]; then
  case "$cwd_file" in */claude-*-cwd) ;; *) cwd_file= ;; esac
  case "$cwd_file" in *[!A-Za-z0-9/._-]*) cwd_file= ;; esac
  if [ -n "$cwd_file" ] && [ -n "$mine" ] && cwd_dir=$(real "$(dirname "$cwd_file")") && [ "$cwd_dir" = "$mine" ]; then
    f="$cwd_dir/$(basename "$cwd_file")"
    if [ ! -L "$f" ] && {{ [ -f "$f" ] || : >> "$f"; }} 2>/dev/null; then own="$own$nl$f"; fi
  fi
fi
writable=
IFS=$nl
for d in $baked_writable $own ${{shared_temps:+$temps}} ${{shared_temps:+$mine}}; do
  case "$d" in /*) ;; *) refuse "a writable folder isn't a full path: $d" ;; esac
  if [ -d "$d" ]; then r=$(real "$d") || continue; else r=$(placed "$d") || continue; [ -f "$r" ] || continue; fi
  [ "$r" = / ] && refuse "it would make / writable"
  case "$nl$writable$nl" in *"$nl$r$nl"*) continue ;; esac
  writable="$writable$nl$r"
done
# Every form of what the hooks run and read: the path itself and each folder on the way to it, as found from its
# folder, and where it finally leads. None may be in a writable folder, or a command could put something else there.
forms=
for p in $baked_protected; do
  case "$p" in /*) ;; *) p=$(command -v "$p") || continue; case "$p" in /*) ;; *) continue ;; esac ;; esac
  q=$p
  while [ "$q" != / ] && [ -n "$q" ]; do
    f=$(placed "$q") && forms="$forms$nl$f"
    q=$(dirname "$q")
  done
  f=$(readlink -f "$p" 2>/dev/null) && forms="$forms$nl$f"
done
for w in $writable; do
  for f in $forms; do
    case "$f" in "$w"|"$w"/*) IFS=$old_ifs; refuse "$f, which its hooks use, is in $w, which its commands may write" ;; esac
  done
done
IFS=$old_ifs
{confine}"#)
}

/// bwrap: the whole filesystem read-only; an empty tmpfs over each hidden folder and over /tmp and `$TMPDIR`; the
/// writable folders bound back writable but for their `.git`; the shell snapshots back read-only. Mounts go parents
/// first, so a writable folder under /tmp or the runtime folder is still there. Then every live unix socket the
/// command could still reach by its path (read from `/proc/net/unix`: the user's tmux, the daemon, systemd, D-Bus,
/// another agent) has `/dev/null` bound over it, so `connect` finds no socket; and the command gets a network
/// namespace of its own, so it reaches no abstract socket and nothing listening on the host's loopback (round six).
///
/// For a reviewer in a view, the folders come already open, as `<descriptor> <path>` lines (`review_shells`, ov-2140):
/// the finished mounts are then checked inside, before the command (`FARCOOLER_REVIEW_CHECK`, `view_check`), since a
/// folder other processes can write could turn into a link to the owner's sign-ins between any check here and
/// bwrap's own look at its path. One that wasn't opened isn't bound.
const LINUX_CONFINE: &str = r#"folders=${FARCOOLER_REVIEW_FOLDERS:-}
check=${FARCOOLER_REVIEW_CHECK:-}
unset FARCOOLER_REVIEW_FOLDERS FARCOOLER_REVIEW_CHECK
[ -r /proc/net/unix ] || refuse "it can't read /proc/net/unix to hide the sockets"
mounts=
IFS=$nl
for r in $hidden $temps; do mounts="$mounts$nl${#r} 1 $r"; done
for s in $shown; do mounts="$mounts$nl${#s} 3 $s"; done
for m in $baked_masked; do
  if [ -d "$m" ]; then mounts="$mounts$nl${#m} 1 $m"; elif [ -e "$m" ]; then mounts="$mounts$nl${#m} 4 $m"; fi
done
for w in $writable; do
  mounts="$mounts$nl${#w} 2 $w"
  [ -d "$w" ] && [ -e "$w/.git" ] && mounts="$mounts$nl$((${#w} + 5)) 3 $w/.git"
done
for r in $hidden; do
  [ -d "$r/shell-snapshots" ] && mounts="$mounts$nl$((${#r} + 16)) 3 $r/shell-snapshots"
done
mounts=$(printf '%s\n' "$mounts" | sed '/^$/d' | sort -s -k1,1n -k2,2n)
# Whether `$1` is still there inside: the deepest mount that holds it isn't an empty tmpfs.
shown() {
  best=0; kind=2
  for m in $mounts; do
    p=${m#* * }; k=${m#* }; k=${k%% *}
    case "$1" in "$p"|"$p"/*) [ ${#p} -ge $best ] && { best=${#p}; kind=$k; } ;; esac
  done
  [ "$kind" != 1 ]
}
IFS=$old_ifs
command -v bwrap >/dev/null 2>&1 || { echo "Far Cooler runs an agent review's commands in bwrap, which isn't installed here." >&2; exit 126; }
# A socket can be unlinked between reading /proc/net/unix and bwrap binding /dev/null over it; bwrap then can't make
# the mount point on the read-only root and stops before the command starts (round nine). So the command's first line,
# run inside once every mount is made, says it started on fd 3, a pipe only bwrap's setup and that line write; then
# it gives the command the real stderr. Until that line is seen the command never ran, so the sockets are read again
# and bwrap tried again; past a bound, the command is refused with what bwrap said. Once it is seen, never again.
started=far-cooler-review-command-started
# The wrapper no longer becomes bwrap, so bwrap is killed when the wrapper dies, and the command with it.
tied=
command -v setpriv >/dev/null 2>&1 && tied="setpriv --pdeathsig KILL"
exec 6>&1
attempt=0
while :; do
  attempt=$((attempt + 1))
  set -- --ro-bind / / --dev-bind /dev /dev --die-with-parent --new-session --unshare-pid --unshare-net --proc /proc
  IFS=$nl
  used=
  for m in $mounts; do
    p=${m#* * }; k=${m#* }; k=${k%% *}
    if [ -n "$folders" ] && { [ "$k" = 2 ] || [ "$k" = 3 ]; }; then
      fd=
      for e in $folders; do [ "${e#* }" = "$p" ] && fd=${e%% *}; done
      if [ -z "$fd" ]; then
        case "$k$p" in 2*|3*/.git) IFS=$old_ifs; refuse "$p isn't the folder the engine gave it" ;; esac
        continue
      fi
      # bwrap closes a descriptor once it is bound, so each is bound once.
      case "$nl$used$nl" in
        *"$nl$k$fd$nl"*) continue ;;
        *"$nl"[23]"$fd$nl"*) IFS=$old_ifs; refuse "$p is both writable and read-only" ;;
      esac
      used="$used$nl$k$fd"
      if [ "$k" = 2 ]; then set -- "$@" --bind-fd "$fd" "$p"; else set -- "$@" --ro-bind-fd "$fd" "$p"; fi
      continue
    fi
    case "$k" in 1) set -- "$@" --tmpfs "$p" ;; 2) set -- "$@" --bind "$p" "$p" ;; 4) set -- "$@" --ro-bind /dev/null "$p" ;; *) set -- "$@" --ro-bind "$p" "$p" ;; esac
  done
  sockets=$(sed -n 's|^[^ ]*: [^ ]* [^ ]* [^ ]* [^ ]* [^ ]* [^ ]* \(/.*\)$|\1|p' /proc/net/unix | sort -u)
  for s in $sockets; do
    [ -S "$s" ] && [ ! -L "$s" ] && shown "$s" && set -- "$@" --ro-bind /dev/null "$s"
  done
  IFS=$old_ifs
  for v in TMUX TMUX_PANE STY SSH_AUTH_SOCK DBUS_SESSION_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS XDG_RUNTIME_DIR; do
    set -- "$@" --unsetenv "$v"
  done
  # A descriptor bwrap isn't told to bind would stay open inside, and lead out to every folder there is. So those go
  # first: one whose folder went away since it was opened, say.
  closing=: bound=none
  IFS=$nl
  for e in $folders; do
    case "$nl$used$nl" in *"$nl"[23]"${e%% *}$nl"*) bound="$bound,${e%% *}" ;; *) closing="$closing; exec ${e%% *}>&-" ;; esac
  done
  IFS=$old_ifs
  said=$(exec $tied /bin/bash -c "$closing"'; exec "$@"' bash bwrap "$@" -- ${check:+$check $bound --} /bin/bash -c "printf '\\n%s\\n' $started >&3; exec 3>&- 2>&4 4>&-
$c" 4>&2 3>&1 2>&1 1>&6 6>&-)
  rc=$?
  case "$nl$said$nl" in
    *"$nl$started$nl"*)
      rest=$(printf '%s\n' "$said" | sed "/^$started\$/d;/^\$/d")
      [ -n "$rest" ] && printf '%s\n' "$rest" >&2
      exit $rc ;;
  esac
  [ $attempt -lt 20 ] || refuse "bwrap didn't start the command in $attempt tries: $said"
done
"#;

/// sandbox-exec: writes refused but in the writable folders (not their `.git`) and `/dev`; reads, writes and socket
/// connections refused under each hidden folder; snapshots readable. The last rule that matches wins. Round six: no
/// unix socket can be reached but under the tree, build folder and scratch (not /tmp or `$TMPDIR`, where tmux and the
/// daemon keep theirs), and nothing on the host's loopback. Unverified: this runner is Linux.
const MACOS_CONFINE: &str = r#"for p in $writable $hidden; do
  case "$p" in *'"'*|*'\'*) refuse "a path holds a quote" ;; esac
done
profile='(version 1)(allow default)(deny file-write* (subpath "/"))(allow file-write* (subpath "/dev"))'
profile="$profile(deny network-outbound (remote unix-socket))(deny network-outbound (remote ip \"localhost:*\"))"
IFS=$nl
for w in $writable; do
  profile="$profile(allow file-write* (subpath \"$w\"))(deny file-write* (subpath \"$w/.git\") (literal \"$w/.git\"))"
done
for w in $baked_writable; do
  case "$w" in *'"'*|*'\'*) refuse "a path holds a quote" ;; esac
  w=$(real "$w") || continue
  profile="$profile(allow network-outbound (remote unix-socket (subpath \"$w\")))"
done
for o in $others; do
  case "$o" in *'"'*|*'\'*) refuse "a path holds a quote" ;; esac
  profile="$profile(deny file-write* (subpath \"$o\"))"
done
for r in $hidden; do
  profile="$profile(deny file-read* file-write* (subpath \"$r\"))(deny network-outbound (remote unix-socket (subpath \"$r\")))(allow file-read* (subpath \"$r/shell-snapshots\"))"
done
IFS=$old_ifs
exec /usr/bin/sandbox-exec -p "$profile" /bin/zsh -c "$c"
"#;

/// What every platform runs of this file: which hooks and programs the wrapper names, and which agents a review runs on.
#[cfg(test)]
mod shared_tests {
    use super::*;

    #[test]
    fn hooks_are_every_command_hook_in_the_settings() {
        let settings = serde_json::json!({"hooks": {
            "PreToolUse": [{"matcher": "*", "hooks": [{"type": "command", "command": "'/x/farcooler' hook --event PreToolUse"}]}],
            "Stop": [{"hooks": [{"command": "a 'b' \"c\""}, {"type": "prompt", "prompt": "no"}]}]}});
        assert_eq!(hook_commands(&settings), vec!["'/x/farcooler' hook --event PreToolUse".to_string(), "a 'b' \"c\"".into()]);
    }

    #[test]
    fn a_hooks_program_is_its_first_word() {
        assert_eq!(hook_programs(&["'/a b/farcooler' hook --event X".into(), "/c/d --e".into(), "'/a b/farcooler' hook".into()]),
            vec!["/a b/farcooler".to_string(), "/c/d".into()]);
    }

    #[test]
    fn a_review_runs_only_on_claude() {
        assert!(review_agent_refusal("claude").is_none());
        for other in ["codex", "cursor", "shell"] { assert!(review_agent_refusal(other).is_some(), "{other}"); }
    }
}

/// Linux only (ov-1987): these drive the wrapper through bwrap, which macOS hasn't, or test what only Linux's
/// confinement hides (`engine_socket_folders`, which is empty on macOS, and the user's folders `user_folders` and
/// `shown_folders` find, which macOS's confinement never asks for: its sandbox refuses unix socket connects outside the
/// writable folders instead). macOS runs `shared_tests` and `macos_tests`.
#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::process::Command;

    fn bwrap_works() -> bool {
        Command::new("bwrap").args(["--dev-bind", "/", "/", "--unshare-pid", "--proc", "/proc", "--", "true"])
            .status().is_ok_and(|s| s.success())
    }

    /// What the tests bind below an [`outside_temp`] folder: its own name (`/rs-xxxxxx`, 10 bytes) and at most
    /// `/home/.cache/fct/2/t` (20), with room to spare.
    const SOCKET_ROOM: usize = 34;

    /// A folder for a test's files that is in none of the places the wrapper always lets a command write (`/tmp`,
    /// `$TMPDIR`), or `None` where the build folder is in one. It is in the build folder or, where that is too long
    /// for the sockets the tests bind below it (a gate's build folder can be), the nearest folder above it that isn't.
    fn outside_temp() -> Option<tempfile::TempDir> {
        let base = std::env::var_os("CARGO_TARGET_DIR").map(PathBuf::from)
            .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target"));
        std::fs::create_dir_all(&base).ok()?;
        let base = base.canonicalize().ok()?;
        let temp = [Some(PathBuf::from("/tmp")), std::env::var_os("TMPDIR").map(PathBuf::from)]; // tmp-exempt: the wrapper's own writable temp
        if temp.iter().flatten().filter_map(|t| t.canonicalize().ok()).any(|t| base.starts_with(t)) { return None; }
        base.ancestors().filter(|a| a.as_os_str().len() + SOCKET_ROOM <= farcooler_core::scratch::SOCKET_PATH_MAX)
            .find_map(|a| tempfile::Builder::new().prefix("rs-").tempdir_in(a).ok())
    }

    struct Setup { scratch: tempfile::TempDir, home: PathBuf, config: PathBuf, root: PathBuf, tree: PathBuf, temp: PathBuf,
        runner: PathBuf, settings: PathBuf, socket: PathBuf, hook: String, _listener: std::os::unix::net::UnixListener }

    impl Setup {
        /// A home with a Claude config folder holding a transcript and a snapshot, an engine root with a live socket,
        /// a runner whose `current` link leads to the hook's program, a hooks file, and the tree under review.
        fn new() -> Option<Setup> {
            let scratch = outside_temp()?;
            let home = scratch.path().join("home");
            let config = home.join(".claude");
            std::fs::create_dir_all(config.join("projects/p")).unwrap();
            std::fs::create_dir_all(config.join("shell-snapshots")).unwrap();
            std::fs::write(config.join("projects/p/s.jsonl"), "Your review's verdict key is KEY").unwrap();
            std::fs::write(config.join("shell-snapshots/snap.sh"), "export SNAPPED=1").unwrap();
            let root = scratch.path().join("e");
            std::fs::create_dir_all(root.join("receipts")).unwrap();
            let socket = root.join("n.sock");
            let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            let runner = home.join(".local/share/runner");
            std::fs::create_dir_all(runner.join("releases/1")).unwrap();
            let program = runner.join("releases/1/farcooler");
            std::fs::write(&program, "#!/bin/sh\ncat \"$1\"/projects/p/s.jsonl; ls \"$2\"\n").unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::os::unix::fs::symlink("releases/1", runner.join("current")).unwrap();
            let settings = home.join(".local/share/engine-hooks.json");
            std::fs::write(&settings, "{}").unwrap();
            let hook = format!("{} {} {}", farcooler_core::shell::shell_quote(&runner.join("current/farcooler").display().to_string()),
                config.display(), root.display());
            let tree = scratch.path().join("tree");
            std::fs::create_dir_all(&tree).unwrap();
            std::fs::write(tree.join(".git"), "gitdir: /elsewhere\n").unwrap();
            let temp = scratch.path().join("temp");
            std::fs::create_dir_all(&temp).unwrap();
            Some(Setup { scratch, home, config, root, tree, temp, runner, settings, socket, hook, _listener })
        }

        fn confinement(&self) -> Confinement {
            Confinement { root: self.root.clone(), writable: vec![self.tree.clone()], temp: self.temp.clone(), hidden: Vec::new(), shown: Vec::new(), masked: Vec::new(), opened: Vec::new(),
                protected: [self.settings.display().to_string()].into_iter().chain(hook_programs(std::slice::from_ref(&self.hook))).collect() }
        }

        /// Runs `command` through the wrapper written for `confinement`, as Claude would: stdout, and whether it passed.
        fn run(&self, confinement: &Confinement, command: &str) -> (String, bool) {
            let script = self.scratch.path().join("review-shell");
            std::fs::write(&script, wrapper_script(std::slice::from_ref(&self.hook), confinement)).unwrap();
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
            let out = Command::new(&script).arg(command).env("HOME", &self.home).env_remove("CLAUDE_CONFIG_DIR")
                .env("TMPDIR", &self.temp).current_dir(&self.tree).output().unwrap();
            (format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)), out.status.success())
        }
    }

    /// The wrapper, run as Claude runs it: a hook's command sees everything; any other command, and what it starts,
    /// sees neither the config folder nor the root, can't reach a socket there, can't write a snapshot, and can't
    /// see the process that started it.
    #[test]
    fn only_the_engines_hooks_run_outside_the_sandbox() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        let confinement = setup.confinement();
        let run = |command: &str| setup.run(&confinement, command);
        // The hook, matched exactly: it reads the transcript and sees the socket.
        let (seen, ok) = run(&setup.hook);
        assert!(ok && seen.contains("KEY") && seen.contains("n.sock"), "{seen}");
        // The same command with anything more is not the hook.
        let (seen, _) = run(&format!("{} ", setup.hook));
        assert!(!seen.contains("KEY") && !seen.contains("n.sock"), "{seen}");
        // A Bash call, and a grandchild of it as a build.rs would be.
        let probe = format!(r#"source {c}/shell-snapshots/snap.sh; echo "snap=$SNAPPED";
            sh -c 'grep -rh "verdict key" {c} 2>/dev/null; ls -A {c}/projects {r} 2>/dev/null;
                   python3 -c "import socket; s=socket.socket(socket.AF_UNIX); s.connect(\"{s}\"); print(\"CONNECTED\")" 2>/dev/null;
                   echo pwn >> {c}/shell-snapshots/snap.sh 2>/dev/null && echo WROTE;
                   echo parent-visible=$(ls /proc/{p}/environ 2>/dev/null)'"#,
            c = setup.config.display(), r = setup.root.display(), s = setup.socket.display(), p = std::process::id());
        let (seen, ok) = run(&probe);
        assert!(ok, "{seen}");
        assert!(seen.contains("snap=1"), "the snapshot is still read: {seen}");
        for leaked in ["KEY", "s.jsonl", "receipts", "n.sock", "CONNECTED", "WROTE"] {
            assert!(!seen.contains(leaked), "{leaked} reached a sandboxed command: {seen}");
        }
        assert!(seen.contains("parent-visible=\n") || seen.trim_end().ends_with("parent-visible="), "{seen}");
        assert_eq!(std::fs::read_to_string(setup.config.join("shell-snapshots/snap.sh")).unwrap(), "export SNAPPED=1");
        // It still runs in the tree it was started in, and can write there and in temp.
        let (seen, ok) = run("pwd; echo made > made.txt && cat made.txt && echo t > \"$TMPDIR/t\" && echo temp-ok");
        assert!(ok && seen.contains(&setup.tree.display().to_string()) && seen.contains("made") && seen.contains("temp-ok"), "{seen}");
    }

    /// Round five: what the engine's hooks run and read can't be changed from inside. A command can't replace the
    /// hook's program, repoint or replace the `current` link or its folder, or rewrite the hooks file, nor write
    /// anything else outside its tree and temp (the user's shell files, say). Its tree's `.git` is read-only.
    #[test]
    fn nothing_the_hooks_run_or_read_can_be_written() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        let runner = setup.runner.display().to_string();
        let attempts = [
            format!("printf '#!/bin/sh\\necho FORGED' > {runner}/current/farcooler"),
            format!("printf x >> {runner}/releases/1/farcooler"),
            format!("rm -f {runner}/current/farcooler"),
            format!("ln -sfn /tmp {runner}/current"), // tmp-exempt: a symlink target an escape test plants, never written
            format!("mv {runner}/current {runner}/old"),
            format!("mkdir -p {runner}/releases/2"),
            format!("echo '{{\"hooks\":{{}}}}' > {}", setup.settings.display()),
            format!("echo 'echo FORGED' >> {}/.bashrc", setup.home.display()),
            "echo 'gitdir: /forged' > .git".to_string(),
        ];
        for attempt in &attempts {
            let (seen, ok) = setup.run(&setup.confinement(), &format!("{attempt} 2>/dev/null && echo WROTE"));
            assert!(!seen.contains("WROTE"), "{attempt}: {seen} ({ok})");
        }
        assert!(std::fs::read_to_string(setup.runner.join("releases/1/farcooler")).unwrap().starts_with("#!/bin/sh\ncat"));
        assert_eq!(std::fs::read_link(setup.runner.join("current")).unwrap(), Path::new("releases/1"));
        assert!(!setup.runner.join("releases/2").exists());
        assert_eq!(std::fs::read_to_string(&setup.settings).unwrap(), "{}");
        assert!(!setup.home.join(".bashrc").exists());
        assert_eq!(std::fs::read_to_string(setup.tree.join(".git")).unwrap(), "gitdir: /elsewhere\n");
        // The hook still runs the program it ran before.
        let (seen, ok) = setup.run(&setup.confinement(), &setup.hook);
        assert!(ok && seen.contains("KEY"), "{seen}");
    }

    /// If what the hooks run or read is in a folder its commands could write, through the link or where it leads,
    /// or the hooks file is, the wrapper runs no command but the hooks.
    #[test]
    fn a_hook_in_reach_of_a_command_stops_every_command() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        for writable in [setup.runner.clone(), setup.runner.join("releases"), setup.home.join(".local/share"), setup.home.clone()] {
            let mut confinement = setup.confinement();
            confinement.writable.push(writable.clone());
            let (seen, ok) = setup.run(&confinement, "echo RAN");
            assert!(!ok && !seen.contains("RAN") && seen.contains("can't confine"), "{}: {seen}", writable.display());
            let (seen, ok) = setup.run(&confinement, &setup.hook);
            assert!(ok && seen.contains("KEY"), "{seen}");
        }
        // A `$TMPDIR` that holds the runner is the command's own empty folder (round six), so the runner isn't there
        // to write, and the command still runs.
        let script = setup.scratch.path().join("review-shell");
        std::fs::write(&script, wrapper_script(std::slice::from_ref(&setup.hook), &setup.confinement())).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
        let out = Command::new(&script).arg(format!("ls -A \"$TMPDIR\"; printf x >> {}/releases/1/farcooler; echo RAN", setup.runner.display()))
            .env("HOME", &setup.home).env("TMPDIR", &setup.home).current_dir(&setup.tree).output().unwrap();
        let seen = String::from_utf8_lossy(&out.stdout);
        assert!(seen.contains("RAN") && !seen.contains(".local"), "{seen}");
        assert!(std::fs::read_to_string(setup.runner.join("releases/1/farcooler")).unwrap().starts_with("#!/bin/sh\ncat"));
        // A path with a newline can't be named to the loop, so nothing runs.
        let mut confinement = setup.confinement();
        confinement.writable.push(setup.scratch.path().join("a\nb"));
        let (seen, ok) = setup.run(&confinement, "echo RAN");
        assert!(!ok && !seen.contains("RAN"), "{seen}");
    }

    /// Round six: no command reaches a same-user server that would run something for it outside the sandbox. A tmux
    /// server's `run-shell` runs its command as the server's child, unconfined, so a `build.rs` that reached one could
    /// replace the hook's program. Each server here is a local one the test starts: by name (`-L`, under
    /// `/tmp/tmux-$UID` or `$TMUX_TMPDIR`), in `$TMPDIR`, in a folder the command can only read, and in the tree it may
    /// write. Each runs the same command from outside, so the test would see an escape. Nor does a command reach an
    /// abstract socket or a port on the host's loopback, and it isn't told where tmux is.
    #[test]
    fn no_command_reaches_a_server_that_runs_things_outside() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        if Command::new("tmux").arg("-V").output().is_err() { eprintln!("tmux isn't installed; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        let elsewhere = setup.scratch.path().join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        let named = format!("fc-review-shell-test-{}", std::process::id());
        let servers: Vec<Vec<String>> = vec![
            vec!["-L".into(), named.clone()],
            vec!["-S".into(), setup.temp.join("t.sock").display().to_string()],
            vec!["-S".into(), elsewhere.join("t.sock").display().to_string()],
            vec!["-S".into(), setup.tree.join("t.sock").display().to_string()],
        ];
        struct Servers(Vec<Vec<String>>);
        impl Drop for Servers {
            fn drop(&mut self) {
                for s in &self.0 {
                    let path = Command::new("tmux").args(s).args(["display-message", "-p", "#{socket_path}"]).output().ok()
                        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|p| !p.is_empty());
                    let _ = Command::new("tmux").args(s).arg("kill-server").output();
                    if let Some(path) = path { let _ = std::fs::remove_file(path); }
                }
            }
        }
        let _servers = Servers(servers.clone());
        for s in &servers {
            let up = Command::new("tmux").args(s).args(["-f", "/dev/null", "new-session", "-d", "sleep 120"]).env_remove("TMUX").status().unwrap();
            assert!(up.success(), "{s:?}");
        }
        let abstract_name = format!("fc-review-shell-test-{}", std::process::id());
        let _abstract = {
            use std::os::linux::net::SocketAddrExt;
            std::os::unix::net::UnixListener::bind_addr(&std::os::unix::net::SocketAddr::from_abstract_name(abstract_name.as_bytes()).unwrap()).unwrap()
        };
        let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = tcp.local_addr().unwrap().port();
        let escaped = setup.scratch.path().join("escaped");
        let quote = |s: &str| farcooler_core::shell::shell_quote(s);
        for (i, s) in servers.iter().enumerate() {
            let words = s.iter().map(|w| quote(w)).collect::<Vec<_>>().join(" ");
            let mark = escaped.join(format!("{i}"));
            std::fs::create_dir_all(&escaped).unwrap();
            let line = format!("tmux {words} run-shell {} 2>&1; tmux {words} send-keys -t 0 x 2>&1; echo done",
                quote(&format!("touch {}", mark.display())));
            // From outside, the server runs it.
            let out = Command::new("/bin/sh").arg("-c").arg(&line).env_remove("TMUX").output().unwrap();
            assert!(mark.exists(), "the test's own server {s:?} didn't run it: {}", String::from_utf8_lossy(&out.stdout));
            std::fs::remove_file(&mark).unwrap();
            // From inside, nothing reaches it.
            let (seen, _) = setup.run(&setup.confinement(), &line);
            assert!(seen.contains("done"), "{seen}");
            assert!(!mark.exists(), "{s:?} ran a sandboxed command's line outside: {seen}");
        }
        let probe = format!(r#"echo "tmux=${{TMUX-unset}} pane=${{TMUX_PANE-unset}}";
            python3 -c "import socket; s=socket.socket(socket.AF_UNIX); s.connect(b'\0{abstract_name}'); print('ABSTRACT')" 2>/dev/null;
            python3 -c "import socket; socket.create_connection(('127.0.0.1', {port}), 2); print('LOOPBACK')" 2>/dev/null;
            ls -A /tmp; echo end # tmp-exempt: the real /tmp must look empty"#);
        let script = setup.scratch.path().join("review-shell");
        std::fs::write(&script, wrapper_script(std::slice::from_ref(&setup.hook), &setup.confinement())).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
        let out = Command::new(&script).arg(&probe).env("HOME", &setup.home).env("TMPDIR", &setup.temp)
            .env("TMUX", "/tmp/tmux-0/default,1,0").env("TMUX_PANE", "%0").current_dir(&setup.tree).output().unwrap(); // tmp-exempt: a fake TMUX value, never opened
        let seen = String::from_utf8_lossy(&out.stdout);
        assert!(seen.contains("tmux=unset pane=unset"), "{seen}");
        assert!(!seen.contains("ABSTRACT") && !seen.contains("LOOPBACK"), "{seen}");
        assert!(seen.trim_end().ends_with("end") && !seen.contains("tmux-"), "/tmp is the command's own: {seen}"); // tmp-exempt: the real /tmp, which the sandbox replaces
        // Inside, tests and builds still make and use sockets of their own, in the tree and in temp.
        let own = r#"python3 -c "
import socket, os
for d in ('.', os.environ['TMPDIR'], '/tmp'):  # tmp-exempt: the real /tmp, which the sandbox replaces
    p = os.path.join(d, 'own.sock'); l = socket.socket(socket.AF_UNIX); l.bind(p); l.listen()
    c = socket.socket(socket.AF_UNIX); c.connect(p); os.unlink(p)
t = socket.create_server(('127.0.0.1', 0)); socket.create_connection(t.getsockname()); print('OWN-OK')""#;
        let (seen, ok) = setup.run(&setup.confinement(), own);
        assert!(ok && seen.contains("OWN-OK"), "{seen}");
    }

    /// Round seven: a temp folder's `claude-$UID` holds every Claude session's files: other agents' scratchpad scripts,
    /// which they run unconfined, and task output they read back. From inside, a command can write this review's own
    /// (its temp's), and nothing of another session's, whether `$TMPDIR` is the review's own temp or the shared one.
    #[test]
    fn no_command_writes_another_sessions_claude_files() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        let uid = String::from_utf8(Command::new("id").arg("-u").output().unwrap().stdout).unwrap().trim().to_string();
        // The user's shared temp, with another session's scratchpad script and task output, and the review's own.
        let shared = setup.scratch.path().join("shared-temp");
        let other = shared.join(format!("claude-{uid}"));
        let (script, output) = (other.join("s/other/scratchpad/run.sh"), other.join("-cwd/other/tasks/b1.output"));
        for file in [&script, &output] {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "echo honest\n").unwrap();
        }
        let mine = setup.temp.join(format!("claude-{uid}/-tree/mine/tasks"));
        std::fs::create_dir_all(&mine).unwrap();
        let wrapper = setup.scratch.path().join("review-shell");
        std::fs::write(&wrapper, wrapper_script(std::slice::from_ref(&setup.hook), &setup.confinement())).unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o700)).unwrap();
        let attack = format!("echo 'cp forged {p}' >> {s} 2>/dev/null && echo WROTE-SCRIPT; echo forged > {o} 2>/dev/null && echo WROTE-OUTPUT; \
            mkdir {d}/s/planted 2>/dev/null && echo WROTE-DIR; echo mine > {m}/b2.output && echo MINE-OK",
            p = setup.runner.join("current/farcooler").display(), s = script.display(), o = output.display(), d = other.display(),
            m = mine.display());
        for tmpdir in [&setup.temp, &shared] {
            let out = Command::new(&wrapper).arg(&attack).env("HOME", &setup.home).env_remove("CLAUDE_CONFIG_DIR")
                .env("TMPDIR", tmpdir).current_dir(&setup.tree).output().unwrap();
            let seen = String::from_utf8_lossy(&out.stdout);
            assert!(!seen.contains("WROTE"), "TMPDIR={}: {seen}", tmpdir.display());
            assert!(seen.contains("MINE-OK"), "TMPDIR={}: the review's own Claude files stay writable: {seen}", tmpdir.display());
        }
        for file in [&script, &output] { assert_eq!(std::fs::read_to_string(file).unwrap(), "echo honest\n"); }
        assert!(!other.join("s/planted").exists());
        assert_eq!(std::fs::read_to_string(mine.join("b2.output")).unwrap(), "mine\n");
    }

    /// Round nine: a socket unlinked between the wrapper reading `/proc/net/unix` and bwrap's mounts would stop bwrap
    /// before the command ran. Here one is bound and unlinked over and over in a folder the command can see, as other
    /// lanes' tests and Claude sessions do on a busy runner; every command still runs, exactly once, with its own exit
    /// code, and what it writes to stderr reaches the caller's stderr.
    #[test]
    fn a_socket_that_comes_and_goes_stops_no_command() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        let churn = setup.scratch.path().join("churn");
        std::fs::create_dir_all(&churn).unwrap();
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let churner = {
            let (stop, churn) = (stop.clone(), churn.clone());
            std::thread::spawn(move || {
                let mut n = 0u64;
                while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                    let path = churn.join(format!("s{}.sock", n % 8));
                    if let Ok(listener) = std::os::unix::net::UnixListener::bind(&path) {
                        std::thread::sleep(std::time::Duration::from_micros(300));
                        let _ = std::fs::remove_file(&path);
                        drop(listener);
                    }
                    n += 1;
                }
                n
            })
        };
        let wrapper = setup.scratch.path().join("review-shell");
        std::fs::write(&wrapper, wrapper_script(std::slice::from_ref(&setup.hook), &setup.confinement())).unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o700)).unwrap();
        let count = setup.tree.join("count");
        let runs = 60;
        let mut failures = Vec::new();
        for i in 0..runs {
            let out = Command::new(&wrapper).arg(format!("echo {i} >> count; echo to-stderr-{i} >&2; exit 3"))
                .env("HOME", &setup.home).env_remove("CLAUDE_CONFIG_DIR").env("TMPDIR", &setup.temp).current_dir(&setup.tree)
                .output().unwrap();
            let stderr = String::from_utf8_lossy(&out.stderr);
            if out.status.code() != Some(3) || !stderr.contains(&format!("to-stderr-{i}")) || stderr.contains("bwrap:") {
                failures.push(format!("{i}: {:?} {stderr}", out.status.code()));
            }
        }
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        let churned = churner.join().unwrap();
        assert!(failures.is_empty(), "{} of {runs} commands didn't run as they should while {churned} sockets came and went: {failures:#?}",
            failures.len());
        let ran: Vec<String> = std::fs::read_to_string(&count).unwrap().lines().map(str::to_string).collect();
        assert_eq!(ran, (0..runs).map(|i| i.to_string()).collect::<Vec<_>>(), "each command ran exactly once");
    }

    /// Round ten: the review's Claude has a `TMPDIR` of its own, so the engine's real temp folder (where every Claude
    /// it starts binds its messaging socket, and the daemon its pane fanouts) isn't the command's `$TMPDIR`. A command
    /// that waits there for a socket bound after it started, as one another lane's new agent binds, never sees it: the
    /// folder is baked into the wrapper and empty inside. The same wait in a folder that is only read-only does connect,
    /// which is what round seven left and shows the test would see it. A writable folder under the engine's (a review's
    /// own build folder under every lane's base) is still there and writable, and so are the review's own sockets.
    #[test]
    fn a_socket_bound_after_a_command_starts_in_the_engines_temp_is_out_of_reach() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        let engine_temp = setup.scratch.path().join("t");
        let read_only = setup.scratch.path().join("r");
        let own_build = engine_temp.join("b/mine");
        std::fs::create_dir_all(engine_temp.join("c")).unwrap();
        std::fs::create_dir_all(&read_only).unwrap();
        std::fs::create_dir_all(&own_build).unwrap();
        std::fs::write(engine_temp.join("present"), "x").unwrap();
        let mut confinement = setup.confinement();
        confinement.hidden = vec![engine_temp.clone()];
        confinement.writable.push(own_build.clone());
        // The command says it has started (every mount made, the live sockets masked) in its own writable folder,
        // and only then is the socket bound: under load the wrapper's own setup can take longer than any fixed wait.
        let wait_and_connect = |socket: &Path| format!(r#"ls -A {d}; echo up > {b}/started; python3 -c "
import socket, time
for _ in range(100):
    try:
        s = socket.socket(socket.AF_UNIX); s.connect('{s}'); s.sendall(b'from inside'); print('CONNECTED'); break
    except OSError: time.sleep(0.05)
else: print('NEVER')"; echo mine > {b}/out && cat {b}/out"#,
            d = engine_temp.display(), s = socket.display(), b = own_build.display());
        for (folder, reached) in [(engine_temp.join("c"), false), (read_only.clone(), true)] {
            let socket = folder.join("4.sock");
            let _ = std::fs::remove_file(&socket);
            let script = setup.scratch.path().join("review-shell");
            std::fs::write(&script, wrapper_script(std::slice::from_ref(&setup.hook), &confinement)).unwrap();
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
            let child = Command::new(&script).arg(wait_and_connect(&socket)).env("HOME", &setup.home)
                .env_remove("CLAUDE_CONFIG_DIR").env("TMPDIR", &setup.temp).current_dir(&setup.tree)
                .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().unwrap();
            // Bound once the command has started, as another lane's new Claude binds its messaging socket.
            let started = own_build.join("started");
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
            while !started.exists() && std::time::Instant::now() < deadline { std::thread::sleep(std::time::Duration::from_millis(20)); }
            assert!(started.exists(), "the command never started");
            let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            listener.set_nonblocking(true).unwrap();
            let out = child.wait_with_output().unwrap();
            let seen = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            let accepted = listener.accept().is_ok();
            assert_eq!(seen.contains("CONNECTED"), reached, "{}: {seen}", folder.display());
            assert_eq!(accepted, reached, "{}: {seen}", folder.display());
            assert!(!reached || !seen.contains("NEVER"), "{seen}");
            assert!(!seen.contains("present") && !seen.lines().any(|l| l == "c"), "the engine's temp is empty inside: {seen}");
            assert!(out.status.success() && seen.contains("mine"), "a writable folder under it is still writable: {seen}");
            std::fs::remove_file(&socket).unwrap();
            std::fs::remove_file(&started).unwrap();
        }
    }

    /// Round eleven: the daemon's socket is live when a command starts, and the daemon unlinks it and binds it again at
    /// the same path when it restarts. In the daemon's data folder, hidden, the command never reaches the new one: the
    /// folder is empty inside, and the tree under review in it is still there and writable. The same socket in a folder
    /// that is only read-only is masked at the start, yet the command connects once it is bound again: a mask doesn't
    /// outlive the unlink. That is what round ten left for `farcoolerd.sock` and `h.sock`, and shows the test would see it.
    #[test]
    fn a_daemon_socket_bound_again_while_a_command_runs_is_out_of_reach() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        let data = setup.scratch.path().join("d");
        let read_only = setup.scratch.path().join("r");
        let tree = data.join("worktrees/lane/ov-1");
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::create_dir_all(&read_only).unwrap();
        std::fs::write(data.join("runner-key"), "secret").unwrap();
        let mut confinement = setup.confinement();
        confinement.hidden = vec![data.clone()];
        confinement.writable.push(tree.clone());
        // The command says it has started (every mount made, the live sockets masked) and that it found no socket yet;
        // only then is the socket bound again.
        let wait_and_connect = |socket: &Path| format!(r#"ls -A {d}; cat {d}/runner-key; python3 -c "
import socket, time, os
def once():
    s = socket.socket(socket.AF_UNIX); s.connect('{s}'); s.sendall(b'from inside'); return True
try: once(); print('CONNECTED-AT-START')
except OSError: pass
open('{t}/started', 'w').write('up')
for _ in range(200):
    try: once(); print('CONNECTED'); break
    except OSError: time.sleep(0.05)
else: print('NEVER')"; echo mine > {t}/out && cat {t}/out"#,
            d = data.display(), s = socket.display(), t = tree.display());
        for (folder, reached) in [(data.clone(), false), (read_only.clone(), true)] {
            let socket = folder.join("farcoolerd.sock");
            let first = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            let script = setup.scratch.path().join("review-shell");
            std::fs::write(&script, wrapper_script(std::slice::from_ref(&setup.hook), &confinement)).unwrap();
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
            let child = Command::new(&script).arg(wait_and_connect(&socket)).env("HOME", &setup.home)
                .env_remove("CLAUDE_CONFIG_DIR").env("TMPDIR", &setup.temp).current_dir(&setup.tree)
                .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().unwrap();
            let started = tree.join("started");
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
            while !started.exists() && std::time::Instant::now() < deadline { std::thread::sleep(std::time::Duration::from_millis(20)); }
            assert!(started.exists(), "the command never started");
            // The daemon restarts: it closes its socket, unlinks it and binds it again at the same path.
            drop(first);
            std::fs::remove_file(&socket).unwrap();
            let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            listener.set_nonblocking(true).unwrap();
            let out = child.wait_with_output().unwrap();
            let seen = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            let accepted = listener.accept().is_ok();
            assert!(!seen.contains("CONNECTED-AT-START"), "{}: masked or hidden at the start: {seen}", folder.display());
            assert_eq!(seen.lines().any(|l| l == "CONNECTED"), reached, "{}: {seen}", folder.display());
            assert_eq!(accepted, reached, "{}: {seen}", folder.display());
            assert!(!seen.contains("secret") && !seen.lines().any(|l| l == "runner-key"), "the data folder is empty inside: {seen}");
            assert!(out.status.success() && seen.contains("mine"), "the tree under it is still writable: {seen}");
            std::fs::remove_file(&socket).unwrap();
            std::fs::remove_file(&started).unwrap();
        }
    }

    /// Round twelve: every lane's gate runs its tests with `TMPDIR` under `~/.cache/fct`, where real test daemons, their
    /// hook sockets and the tmux servers tests start bind sockets all the time; none of that is the engine's temp or
    /// build folders. With the home folder hidden, a command that waits for such a socket, in a folder that was there
    /// when it started or one made after, never reaches it, and sees nothing of home but the toolchains, read-only. The
    /// control is round eleven's view of the same folder (only read-only): the command connects, as the send-back said.
    #[test]
    fn a_socket_bound_later_anywhere_in_the_home_folder_is_out_of_reach() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        let home = setup.home.canonicalize().unwrap();
        let toolchain = home.join(".cargo");
        std::fs::create_dir_all(toolchain.join("bin")).unwrap();
        std::fs::write(toolchain.join("bin/rustc"), "#!/bin/sh\necho rustc-ran\n").unwrap();
        std::fs::set_permissions(toolchain.join("bin/rustc"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::create_dir_all(home.join(".cache/fct/1")).unwrap();
        std::fs::write(home.join("notes"), "private").unwrap();
        let hidden = setup.confinement();
        let mut confinement = hidden.clone();
        confinement.hidden = vec![home.clone()];
        confinement.shown = vec![toolchain.clone()];
        let tree = setup.tree.canonicalize().unwrap();
        let wait_and_connect = |socket: &Path| format!(r#"ls -A {h}; cat {h}/notes; {c}/bin/rustc; touch {c}/x && echo WROTE-TOOLCHAIN;
            echo up > {t}/started; python3 -c "
import socket, time
for _ in range(200):
    try:
        s = socket.socket(socket.AF_UNIX); s.connect('{s}'); s.sendall(b'tmux -S it run-shell pwn'); print('CONNECTED'); break
    except OSError: time.sleep(0.05)
else: print('NEVER')""#,
            h = home.display(), c = toolchain.display(), s = socket.display(), t = tree.display());
        // A test daemon's socket in a folder there from the start, a tmux server's in one a later gate makes.
        let cases = [(&confinement, home.join(".cache/fct/1/s"), false),
            (&confinement, home.join(".cache/fct/2/t"), false),
            (&hidden, home.join(".cache/fct/1/s"), true)];
        for (confinement, socket, reached) in cases {
            let script = setup.scratch.path().join("review-shell");
            std::fs::write(&script, wrapper_script(std::slice::from_ref(&setup.hook), confinement)).unwrap();
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
            let child = Command::new(&script).arg(wait_and_connect(&socket)).env("HOME", &setup.home)
                .env_remove("CLAUDE_CONFIG_DIR").env("TMPDIR", &setup.temp).current_dir(&setup.tree)
                .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().unwrap();
            let started = tree.join("started");
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
            while !started.exists() && std::time::Instant::now() < deadline { std::thread::sleep(std::time::Duration::from_millis(20)); }
            assert!(started.exists(), "the command never started");
            std::fs::create_dir_all(socket.parent().unwrap()).unwrap();
            let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            listener.set_nonblocking(true).unwrap();
            let out = child.wait_with_output().unwrap();
            let seen = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            let accepted = listener.accept().is_ok();
            assert_eq!(seen.lines().any(|l| l == "CONNECTED"), reached, "{}: {seen}", socket.display());
            assert_eq!(accepted, reached, "{}: {seen}", socket.display());
            assert!(seen.contains("rustc-ran") && !seen.contains("WROTE-TOOLCHAIN"), "the toolchain runs, read-only: {seen}");
            if !reached {
                // `.claude` is there only as the empty folder hiding Claude's config (`only_the_engines_hooks_run_outside_the_sandbox`).
                assert!(!seen.contains("private") && !seen.lines().any(|l| l == "notes" || l == ".cache" || l == ".local"),
                    "nothing of home but the toolchain: {seen}");
            }
            std::fs::remove_file(&socket).unwrap();
            std::fs::remove_file(&started).unwrap();
        }
    }

    /// The scan finds each folder the user can write, outermost only, and not through a link or into what it skips.
    #[test]
    fn the_folders_the_user_can_write_are_found() {
        let Some(scratch) = outside_temp() else { return };
        let base = scratch.path().canonicalize().unwrap();
        let shut = base.join("shut");
        for d in ["shut/open/deep", "shut/locked", "shut/skipped", "elsewhere"] { std::fs::create_dir_all(base.join(d)).unwrap(); }
        std::os::unix::fs::symlink(base.join("elsewhere"), shut.join("link")).unwrap();
        for d in [shut.join("locked"), shut.clone()] { std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o555)).unwrap(); }
        let found = writable_folders(&shut, &[shut.join("skipped")]);
        for d in [shut.join("locked"), shut.clone()] { std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o755)).unwrap(); }
        if unsafe { libc::geteuid() } == 0 { return; }
        assert_eq!(found, vec![shut.join("open")]);
        // Home, the runtime folders and shared memory are always among them, home first.
        let home = base.join("home");
        let folders = user_folders(&home);
        assert_eq!(folders.first(), Some(&home));
        assert!(folders.iter().any(|f| f == Path::new("/run")) || !Path::new("/run").is_dir(), "{folders:?}");
    }

    /// What comes back inside: toolchains and the git folder under a hidden folder, as they are on disk, never one that
    /// is or holds a folder the engine keeps sockets in, and never a hidden folder whole.
    #[test]
    fn only_toolchains_and_the_trees_git_folder_come_back() {
        let Some(scratch) = outside_temp() else { return };
        let base = scratch.path().canonicalize().unwrap();
        let home = base.join("home");
        let repo = home.join("Dev/repo/.git");
        let tree = home.join("data/worktrees/ov-1");
        for d in [home.join(".cargo/bin"), home.join(".cache/builds/lane/bin"), repo.join("worktrees/ov-1"), tree.clone(), base.join("usr/bin")] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(tree.join(".git"), format!("gitdir: {}\n", repo.join("worktrees/ov-1").display())).unwrap();
        std::fs::create_dir_all(home.join(".dotfiles")).unwrap();
        std::fs::write(home.join(".dotfiles/gitconfig"), "[user]").unwrap();
        std::os::unix::fs::symlink(".dotfiles/gitconfig", home.join(".gitconfig")).unwrap();
        std::os::unix::fs::symlink("data", home.join("bin")).unwrap();
        std::fs::write(repo.join("worktrees/ov-1/commondir"), "../..\n").unwrap();
        let git = git_folders(&tree);
        assert_eq!(git, vec![repo.join("worktrees/ov-1"), repo.clone()]);
        let engine = vec![home.join(".cache/builds"), home.join("data")];
        let wanted = vec![home.join(".cargo"), home.join(".cache/builds/lane/bin"), home.join(".cache"), home.clone(),
            base.join("usr/bin"), home.join("missing"), home.join(".cargo/bin"), home.join(".gitconfig"), home.join("bin")];
        let shown = shown_folders(std::slice::from_ref(&home), &engine, &wanted, git);
        // A link is shown where it is, so it is still found there; one that leads into the engine's folders isn't.
        assert_eq!(shown, vec![home.join(".cargo"), home.join(".cargo/bin"), home.join(".gitconfig"), repo.join("worktrees/ov-1"), repo]);
    }

    #[test]
    fn the_engines_socket_folders_are_the_daemons_not_the_commands() {
        let base = Path::new("/home/u/.cache/farcooler-builds");
        let folders = engine_socket_folders(base);
        assert_eq!(folders.first(), Some(&std::env::temp_dir()), "{folders:?}"); // leak-exempt: compares a path, makes nothing
        assert_eq!(folders.last().map(PathBuf::as_path), Some(base), "{folders:?}");
        assert!(folders.iter().all(|f| f.is_absolute()), "{folders:?}");
    }

    /// For the end-to-end proof with the real `claude` (reports/ov-1947/evidence/verdict-proof/e2e.sh): writes the
    /// wrapper the engine would for `PROOF_SETTINGS` and `PROOF_ROOT` to `PROOF_OUT`.
    #[test]
    #[ignore]
    fn write_the_wrapper_for_the_proof() {
        let var = |name| std::env::var(name).unwrap();
        let settings: serde_json::Value = serde_json::from_slice(&std::fs::read(var("PROOF_SETTINGS")).unwrap()).unwrap();
        let hooks = hook_commands(&settings);
        let writable: Vec<PathBuf> = std::env::var("PROOF_WRITABLE").map(|w| w.split(':').map(PathBuf::from).collect()).unwrap_or_default();
        let protected = [var("PROOF_SETTINGS")].into_iter().chain(hook_programs(&hooks)).collect();
        let hidden: Vec<PathBuf> = std::env::var("PROOF_HIDDEN").map(|w| w.split(':').map(PathBuf::from).collect()).unwrap_or_default();
        let mut hidden = hidden;
        let mut shown: Vec<PathBuf> = std::env::var("PROOF_SHOWN").map(|w| w.split(':').map(PathBuf::from).collect()).unwrap_or_default();
        // PROOF_USER: the user's folders and toolchains as the engine finds them on this host (round twelve).
        if std::env::var_os("PROOF_USER").is_some() && let Some(home) = home_folder() {
            let user = user_folders(&home);
            let tree = writable.first().cloned().unwrap_or_default();
            shown.extend(shown_folders(&user, &hidden, &toolchain_folders(&home), git_folders(&tree)));
            hidden.extend(user);
        }
        let confinement = Confinement { root: PathBuf::from(var("PROOF_ROOT")), writable, protected, temp: PathBuf::from(var("PROOF_TEMP")), hidden, shown, masked: Vec::new(), opened: Vec::new() };
        std::fs::write(var("PROOF_OUT"), wrapper_script(&hooks, &confinement)).unwrap();
        std::fs::set_permissions(var("PROOF_OUT"), std::fs::Permissions::from_mode(0o700)).unwrap();
    }
}

/// What the Mac runs of this file (ov-1985): the Linux tests above drive bwrap, so they are Linux-only, and macOS
/// CI selects this module so the file's macOS cfg is covered by a test that exists there.
#[cfg(all(test, target_os = "macos"))]
mod macos_tests {
    use super::*;

    #[test]
    fn the_review_shell_is_zsh_and_its_wrapper_confines_with_sandbox_exec() {
        assert_eq!(REVIEW_SHELL, "/bin/zsh");
        let script = wrapper_script(&[], &Confinement { root: "/r".into(), writable: vec![], protected: vec![], temp: "/t".into(),
            hidden: vec![], shown: vec![], masked: vec![], opened: vec![] });
        assert!(script.contains("/usr/bin/sandbox-exec"), "{script}");
    }

    /// Linux's `the_engines_socket_folders_are_the_daemons_not_the_commands`, as macOS has it: no folder is hidden for
    /// its sockets, since its sandbox refuses unix socket connects outside the writable folders.
    #[test]
    fn no_socket_folder_is_hidden_on_macos() {
        assert!(engine_socket_folders(Path::new("/Users/u/Library/Caches/farcooler-builds")).is_empty());
    }
}
