//! What a step's processes see of the owner's home: everything but the owner's sign-ins (ov-2140, ov-1927 C-1).
//!
//! Agents run as the owner's Unix user. ov-1943 took the owner's GitHub login out of their environment, and any of
//! them could still read `~/.config/gh/hosts.yml`. So on Linux every process a step starts (a build, a review, a check
//! or landing gate, a decision script, the dependency seed) runs in `bwrap`, in a mount namespace where:
//! - each of the owner's sign-ins ([`SIGN_INS`]) is an empty folder or an empty file, whatever the environment says;
//! - so is every folder where a server of the owner's listens that would hand one out or run a line outside the view:
//!   the runtime folder (the keyring, D-Bus, systemd, gpg and ssh agents), tmux's folder, X11's, every ssh agent's, and
//!   Docker's and its kind's, which would mount the home folder for whoever asks;
//! - the daemon's data folder, with the engine's root in it, is read-only but for what a step writes there, so no step can change what the engine, which does
//!   hold the login, runs or reads next to it (`landing.git`, another step's view). The daemon's database and keys are
//!   empty. The folder the runner is installed in is read-only too, and what the daemon or a login runs from the home
//!   folder ([`programs`]).
//!
//! Each of these holds at every path the place is seen at: a disk mounted twice shows it at two.
//!
//! Every folder on the way to a hidden one is a mount of its own, so none can be renamed to leave the next view hiding
//! nothing.
//!
//! The view has a user namespace of its own, and that is what keeps the rest out: the kernel lets no process in it read
//! `/proc/<pid>/environ`, `/proc/<pid>/root` or the memory of one outside it, and no mount can be undone from inside. It
//! has no pid or network namespace: the hold, the hook ingress and `caller_seat` know a step's processes by pid, and
//! builds need the network. The daemon still answers a step on its socket, so it refuses it what would run or type
//! something outside the view (`crate::step_caller`).
//!
//! **What the engine keeps.** The landing push, the CI look, and the daemon's `gh` reads aren't a step's processes in
//! this sense: they start outside any view and sign in as before. A landing takes from the owner's git config only settings
//! that name no program of an agent's (`coding_landing::carried`).
//!
//! **A review** already puts its commands in a `bwrap` of its own (`review_shell`), and one can't start inside another
//! where AppArmor confines `bwrap` (Ubuntu). So a reviewer's Claude runs in a view, and hands its commands to a small
//! server outside it that starts the review's own sandbox for each (`crate::review_shells`).
//!
//! **Without a working `bwrap`** a step runs as before if there is no GitHub login or ssh key to see. That is so inside
//! another step's view, where the engine's own tests run. Otherwise the step fails and says to install it ([`REFUSAL`]).
//! macOS has no view: `sandbox-exec` can't be nested, and `swift build` and `xcodebuild` need their own. A launch there
//! logs that once.
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use super::*;

/// Every sign-in in the home folder that a step doesn't need, by path. A folder is seen empty, and so is a file.
///
/// Not here, because a step does need them: `~/.claude`, `~/.claude.json`, `~/.codex`, `~/.cursor` and
/// `~/.config/cursor` are the agents' own logins; `~/.android` holds the key adb signs in to emulators with.
pub(in crate::workflow_runtime) const SIGN_INS: &[&str] = &[
    // GitHub, and wherever git keeps a login.
    ".config/gh", ".config/hub", ".config/glab-cli", ".git-credentials", ".config/git/credentials", ".netrc", ".config/goa-1.0",
    // Keyrings and password managers.
    ".local/share/keyrings", ".local/share/kwalletd", ".password-store", ".gnupg", ".1password", ".config/1Password", ".config/op",
    ".config/Bitwarden CLI",
    // Keys that can push, or log in here.
    ".ssh",
    // Cloudflare.
    ".wrangler", ".config/.wrangler", ".cloudflared",
    // Package registries.
    ".npmrc", ".yarnrc.yml", ".config/pnpm/auth.ini", ".bunfig.toml", ".cargo/credentials.toml", ".cargo/credentials", ".pypirc",
    ".gem/credentials",
    // Clouds and deploys.
    ".aws", ".azure", ".config/gcloud", ".kube", ".docker/config.json", ".terraform.d", ".vercel", ".local/share/com.vercel.cli",
    ".config/configstore", ".config/netlify", ".fly", ".expo", ".appstoreconnect", ".private_keys",
    // The owner's own VMs, which see the home folder, and the key and sockets that lead into them.
    ".lima", ".colima", ".docker/run", ".docker/desktop",
    // Browsers' and mail's signed-in sessions.
    ".mozilla", "snap", ".thunderbird", ".config/evolution", ".local/share/evolution", ".config/google-chrome", ".config/google-chrome-beta",
    ".config/google-chrome-unstable", ".config/google-chrome-headless", ".config/chromium", ".config/BraveSoftware", ".config/vivaldi",
    ".config/vivaldi-snapshot", ".config/microsoft-edge", ".config/microsoft-edge-dev", ".config/mozilla",
    ".config/Code", ".config/Code - Insiders", ".config/Cursor",
];
/// What the daemon, its login shell, or systemd runs from the home folder with nobody asking: git's config, which names
/// programs, the folders on the runner's `PATH`, and what a login starts. A step may read these and not change them.
const READ_ONLY: &[&str] = &[".gitconfig", ".config/git", ".local/bin", ".cargo/bin", ".config/systemd", ".config/autostart",
    ".config/environment.d", ".profile", ".bash_profile", ".bash_login", ".bashrc", ".zshenv", ".zprofile", ".zshrc", ".zlogin",
    ".config/fish", ".local/share/fish", ".tmux.conf", ".config/tmux"];
/// Where a tool's own variable moves one of them, as the daemon's environment names it: the variable, and the file in it.
const MOVED: &[(&str, &str)] = &[("GH_CONFIG_DIR", ""), ("XDG_CONFIG_HOME", "gh"), ("XDG_CONFIG_HOME", "git/credentials"),
    ("XDG_CONFIG_HOME", "hub"), ("XDG_CONFIG_HOME", "glab-cli"),
    ("XDG_DATA_HOME", "keyrings"), ("GNUPGHOME", ""), ("CARGO_HOME", "credentials.toml"), ("CARGO_HOME", "credentials"),
    ("NPM_CONFIG_USERCONFIG", ""), ("DOCKER_CONFIG", "config.json"), ("AWS_SHARED_CREDENTIALS_FILE", ""), ("CLOUDSDK_CONFIG", ""),
    ("KUBECONFIG", ""), ("NETRC", "")];
/// The files of those that hold a login that can push, by the home folder and by each variable that moves one.
const PUSHES: &[&str] = &[".config/gh/hosts.yml", ".config/hub", ".config/glab-cli/config.yml", ".git-credentials", ".config/git/credentials", ".netrc"];
const PUSHES_MOVED: &[(&str, &str)] = &[("GH_CONFIG_DIR", "hosts.yml"), ("XDG_CONFIG_HOME", "gh/hosts.yml"), ("XDG_CONFIG_HOME", "hub"),
    ("XDG_CONFIG_HOME", "glab-cli/config.yml"), ("XDG_CONFIG_HOME", "git/credentials"), ("NETRC", "")];
/// Folders where a service listens that runs a container or a VM with the home folder in it, for whoever may ask. Docker's
/// own socket is a file in `/run`.
const CONTAINERS: &[&str] = &["/run/podman", "/run/containerd", "/run/libvirt", "/var/lib/incus", "/var/lib/lxd", "/var/snap/lxd/common/lxd"];
const DOCKER: &str = "/run/docker.sock";
/// What names a server of the owner's, or carries a token: never in a step's environment.
const UNSET: &[&str] = &["SSH_AUTH_SOCK", "SSH_AGENT_PID", "GPG_AGENT_INFO", "GNOME_KEYRING_CONTROL", "DBUS_SESSION_BUS_ADDRESS",
    "XDG_RUNTIME_DIR", "DOCKER_HOST", "TMUX", "TMUX_PANE", "TMUX_TMPDIR", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN"];
/// The engine's folder of views, under its root. No step sees it.
const VIEWS: &str = "views";
/// Where `bwrap` is looked for: never in a folder a step can write.
const BWRAP: &[&str] = &["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap", "/run/current-system/sw/bin/bwrap"];

/// Why a step doesn't start where its agent would see the owner's login.
pub(in crate::workflow_runtime) const REFUSAL: &str = "This runner's owner is signed in to GitHub or has an ssh key, and the engine couldn't hide \
    it from the step's agent because bubblewrap (bwrap) isn't working here. Install bubblewrap 0.10 or newer on the runner, then try again.";

/// One place in a view, and what is there instead.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(in crate::workflow_runtime) enum Sees { Pinned, Empty, EmptyShared, ReadOnly, Writable, NoFile }

/// Where the variables in `listed` put each file, as `var` reads them.
fn moved(listed: &[(&str, &str)], var: impl Fn(&str) -> Option<PathBuf>) -> Vec<PathBuf> {
    listed.iter().filter_map(|(key, name)| {
        let at = var(key)?;
        // A step's own gh folder holds no login of the owner's, and this process may itself be under a step (tests).
        (at.is_absolute() && !at.ends_with(super::agent_github::FOLDER)).then(|| if name.is_empty() { at } else { at.join(name) })
    }).collect()
}
fn variable(key: &str) -> Option<PathBuf> { std::env::var_os(key).map(PathBuf::from) }

/// The sign-ins of `home` that are there, each where it really is on disk.
pub(in crate::workflow_runtime) fn sign_ins(home: &Path) -> Vec<PathBuf> {
    let found: BTreeSet<PathBuf> = SIGN_INS.iter().map(|path| home.join(path)).chain(moved(MOVED, variable))
        .filter_map(|path| std::fs::canonicalize(path).ok()).collect();
    // One seen before is hidden for as long as it is there, though what led to it was changed since.
    static SEEN: std::sync::Mutex<BTreeSet<PathBuf>> = std::sync::Mutex::new(BTreeSet::new());
    let mut seen = SEEN.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    seen.extend(found);
    let found: BTreeSet<PathBuf> = seen.iter().filter(|path| std::fs::canonicalize(path).is_ok_and(|real| real == **path)).cloned().collect();
    drop(seen);
    // A folder in one that is hidden already is hidden with it. A variable that names the home itself hides nothing.
    let found: BTreeSet<PathBuf> = found.into_iter().filter(|path| !home.starts_with(path)).collect();
    found.iter().filter(|path| !path.ancestors().skip(1).any(|above| found.contains(above))).cloned().collect()
}

/// Whether a login that can push is there to be read: what a step may never start beside.
fn exposed(home: &Path, var: impl Fn(&str) -> Option<PathBuf>) -> bool {
    let filled = |path: &PathBuf| std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 0);
    has_a_private_key(&home.join(".ssh"), 4) || PUSHES.iter().map(|path| home.join(path)).chain(moved(PUSHES_MOVED, var)).any(|path| filled(&path))
}
/// Whether a private key is in `folder`, or in one `deeper` below it, whatever its name. One that can't be read may be.
fn has_a_private_key(folder: &Path, deeper: u8) -> bool {
    use std::io::Read;
    std::fs::read_dir(folder).into_iter().flatten().flatten().any(|entry| {
        let (path, name) = (entry.path(), entry.file_name().to_string_lossy().into_owned());
        let Ok(meta) = std::fs::metadata(&path) else { return false };
        if meta.is_dir() { return deeper > 0 && has_a_private_key(&path, deeper - 1); }
        if !meta.is_file() || name.ends_with(".pub") { return false; }
        let mut text = Vec::new();
        name.starts_with("id_") || std::fs::File::open(&path).and_then(|file| file.take(64 << 10).read_to_end(&mut text)).is_err()
            || text.starts_with(b"PuTTY-User-Key-File") || text.windows(11).any(|w| w == b"PRIVATE KEY")
    })
}

/// Where servers of the owner's listen that hand out a login, or run a line as the owner outside the view. `agents` are
/// the sockets of the ssh agents a landing could sign in with (`session_agent::every`), wherever they are.
pub(in crate::workflow_runtime) fn servers(agents: &[String]) -> Vec<(PathBuf, Sees)> {
    let uid = unsafe { libc::geteuid() };
    let var = |key: &str| std::env::var_os(key).map(PathBuf::from).filter(|p| p.is_absolute());
    let mut found = vec![(PathBuf::from(format!("/run/user/{uid}")), Sees::Empty)];
    found.extend(var("XDG_RUNTIME_DIR").map(|p| (p, Sees::Empty)));
    for base in [Some(PathBuf::from("/tmp")), var("TMUX_TMPDIR")].into_iter().flatten() { // tmp-exempt: where tmux really listens
        let folder = base.join(format!("tmux-{uid}"));
        // Made as tmux would, so one that starts there later is in a folder the view already hides.
        use std::os::unix::fs::DirBuilderExt;
        let _ = std::fs::DirBuilder::new().mode(0o700).create(&folder);
        found.push((folder, Sees::Empty));
    }
    found.push(("/tmp/.X11-unix".into(), Sees::EmptyShared)); // tmp-exempt: where X really listens
    // OpenSSH before 10.1 puts each agent, one a login forwards included, in a folder of its own there.
    for base in [PathBuf::from("/tmp"), std::env::temp_dir()] { // tmp-exempt: where sshd and ssh-agent really listen
        found.extend(std::fs::read_dir(base).into_iter().flatten().flatten().filter(|entry| entry.file_name().to_string_lossy().starts_with("ssh-")
            && entry.metadata().is_ok_and(|m| m.is_dir() && m.uid() == uid)).map(|entry| (entry.path(), Sees::Empty)));
    }
    // One this user can't enter answers no step of theirs.
    found.extend(CONTAINERS.iter().filter(|path| rustix::fs::access(**path, rustix::fs::Access::EXEC_OK).is_ok()).map(|path| (PathBuf::from(path), Sees::Empty)));
    // A single socket, in a folder that has more in it.
    let docker = std::env::var("DOCKER_HOST").ok().and_then(|host| host.strip_prefix("unix://").map(PathBuf::from));
    found.extend(agents.iter().map(PathBuf::from).chain(docker).chain([DOCKER.into()]).map(|path| (path, Sees::NoFile)));
    let found: BTreeMap<PathBuf, Sees> = found.into_iter().filter_map(|(path, sees)| {
        let path = std::fs::canonicalize(path).ok().filter(|p| p.is_dir() == (sees != Sees::NoFile) && p.parent().is_some())?;
        Some((path, sees))
    }).collect();
    outermost(found.into_iter().collect())
}
/// `places` but for what is hidden in a folder that is hidden whole.
fn outermost(places: Vec<(PathBuf, Sees)>) -> Vec<(PathBuf, Sees)> {
    let empty: Vec<PathBuf> = places.iter().filter(|(_, sees)| matches!(sees, Sees::Empty | Sees::EmptyShared)).map(|(path, _)| path.clone()).collect();
    places.into_iter().filter(|(path, sees)| !matches!(sees, Sees::Empty | Sees::EmptyShared | Sees::NoFile)
        || !empty.iter().any(|folder| path != folder && path.starts_with(folder))).collect()
}

/// The folder this daemon was installed in, when it was: its releases, and the link that says which of them systemd and
/// an unconfined agent's hooks run.
fn runner() -> Option<PathBuf> {
    let program = std::fs::canonicalize(std::env::current_exe().ok()?).ok()?;
    let releases = program.parent()?.parent()?;
    if releases.file_name()? != "releases" { return None; }
    releases.parent().map(Path::to_path_buf)
}

/// What is run from the folders a program is looked for in, and from [`READ_ONLY`]: the folders, and what links in them
/// lead to. A read-only link to a program that can be written protects nothing.
fn programs(home: &Path) -> BTreeSet<PathBuf> {
    let uid = unsafe { libc::geteuid() };
    let path = farcooler_core::programs::search_path();
    let folders = std::env::split_paths(&path).chain(READ_ONLY.iter().map(|path| home.join(path)))
        .filter_map(|path| std::fs::canonicalize(path).ok());
    let mut found = BTreeSet::new();
    let mut look: Vec<(PathBuf, u8)> = folders.map(|path| (path, 0)).collect();
    while let Some((at, depth)) = look.pop() {
        for entry in std::fs::read_dir(&at).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() && depth == 0 { look.push((entry.path(), 1)); }
            if !kind.is_symlink() { continue; }
            let Ok(real) = std::fs::canonicalize(entry.path()) else { continue };
            // A program reads what is beside it. A folder near the top of the home, though, is more than one program's.
            if real.is_file() && let Some(beside) = real.parent().filter(|folder| folder.strip_prefix(home).map_or(true, |p| p.components().count() > 2)) {
                found.insert(beside.to_path_buf());
            }
            found.insert(real);
        }
        found.insert(at);
    }
    // Only the owner's own: root's can't be written anyway. Nor what is in one that is here already.
    found.retain(|path| std::fs::metadata(path).is_ok_and(|m| m.uid() == uid) && !home.starts_with(path));
    found.iter().filter(|path| !path.ancestors().skip(1).any(|above| found.contains(above))).cloned().collect()
}

/// Make the folders in the home that the daemon's own `PATH` names and that aren't there, with those of [`READ_ONLY`] a
/// login puts there. Only a folder that is there can be read-only, and a step that made one could put a `ps` or a `gh` in
/// it for the daemon to run.
fn make_missing_program_folders(home: &Path) {
    let path = std::env::var_os("PATH").unwrap_or_default();
    for folder in std::env::split_paths(&path).filter(|path| path.starts_with(home)).chain([".local/bin", ".cargo/bin"].map(|path| home.join(path))) {
        if folder.symlink_metadata().is_ok() { continue; }
        if let Err(error) = std::fs::create_dir_all(&folder) { tracing::warn!(%error, folder = %folder.display(), "a folder on the PATH can't be made, so a step could make it"); }
    }
}

/// What in the daemon's data folder no step needs: the database, which says what the engine runs, with its copies, the
/// runner's key and push token, and the other people's logins. What SQLite keeps beside the database only while it writes
/// is left out: it is gone again by the time a mount could be made over it, and that would keep the step from starting.
fn kept_from_steps(data: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(data).into_iter().flatten().flatten().filter(|entry| {
        let name = entry.file_name().to_string_lossy().into_owned();
        name.starts_with("farcooler.db") && !["-journal", "-wal", "-shm"].iter().any(|end| name.ends_with(end)) || ["runner-key", "push.json", "claude", "codex"].contains(&name.as_str())
    }).filter_map(|entry| std::fs::canonicalize(entry.path()).ok()).collect()
}

/// `places` in the order they are mounted, each after every folder it is in. At one path, what a step may write wins over
/// what it may only read, and that over an empty folder. A `Pinned` one is the folder itself, which no process in the view
/// can then rename or replace.
fn in_order(places: Vec<(PathBuf, Sees)>) -> BTreeMap<(usize, PathBuf), Sees> {
    places.into_iter().fold(BTreeMap::new(), |mut all, (path, sees)| {
        let at = all.entry((path.components().count(), path)).or_insert(sees);
        *at = sees.max(*at);
        all
    })
}

/// bwrap's arguments for `places`, each place after every folder it is in. `empty` is a file with nothing in it: a tool
/// that reads a hidden file finds no login, where `/dev/null` bound over it would be an error.
fn arguments(places: &BTreeMap<(usize, PathBuf), Sees>, empty: &Path) -> Vec<String> {
    let mut args: Vec<String> = ["--unshare-user", "--dev-bind", "/", "/"].map(String::from).to_vec();
    for ((_, path), sees) in places {
        let path = path.to_string_lossy().into_owned();
        args.extend(match sees {
            Sees::Empty => vec!["--perms".into(), "0700".into(), "--tmpfs".into(), path],
            Sees::EmptyShared => vec!["--perms".into(), "1777".into(), "--tmpfs".into(), path],
            Sees::ReadOnly => vec!["--ro-bind".into(), path.clone(), path],
            Sees::Writable | Sees::Pinned => vec!["--bind".into(), path.clone(), path],
            Sees::NoFile => vec!["--ro-bind".into(), empty.to_string_lossy().into_owned(), path],
        });
    }
    args
}

/// The daemon asks the owner's shell for its `PATH`, and that runs the startup files, with programs from folders a step can
/// write, `~/.nvm` say. So from now on it asks where no sign-in shows, nothing can be written, and what was started ends
/// with the answer.
pub fn ask_the_shell_where_no_sign_in_shows(data: &Path) {
    let _ = DATA.set(data.to_path_buf());
    if cfg!(target_os = "linux") { farcooler_core::programs::ask_shell_in(unseen); }
}
/// The daemon's data folder, which its shell has no use for.
static DATA: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
fn unseen(argv: Vec<std::ffi::OsString>) -> Vec<std::ffi::OsString> {
    static WORKS: std::sync::OnceLock<Option<&'static str>> = std::sync::OnceLock::new();
    let works = WORKS.get_or_init(|| BWRAP.iter().copied().find(|path| Path::new(path).is_file()).filter(|bwrap| {
        let tried = std::process::Command::new(bwrap).args(["--unshare-user", "--unshare-pid", "--ro-bind", "/", "/", "--proc", "/proc", "--", "/bin/sh", "-c", ":"])
            .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
        tried.is_ok_and(|status| status.success())
    }));
    let Some(bwrap) = works else { return argv };
    let home = std::env::var_os("HOME").map(PathBuf::from).and_then(|home| std::fs::canonicalize(home).ok());
    let data = DATA.get().and_then(|data| std::fs::canonicalize(data).ok());
    unseen_in(bwrap, home.as_deref(), data, argv)
}
/// `argv` in a bwrap where all is read-only, and the sign-ins of `home`, the owner's servers and `data` are empty.
fn unseen_in(bwrap: &str, home: Option<&Path>, data: Option<PathBuf>, argv: Vec<std::ffi::OsString>) -> Vec<std::ffi::OsString> {
    let mut wrapped: Vec<std::ffi::OsString> = [bwrap, "--unshare-user", "--unshare-pid", "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"]
        .map(Into::into).to_vec();
    let hidden = home.map(sign_ins).unwrap_or_default().into_iter().chain(servers(&crate::session_agent::every_now()).into_iter().map(|(path, _)| path))
        .chain(data.filter(|data| !home.is_some_and(|home| home.starts_with(data))));
    for path in hidden.flat_map(|path| crate::view_check::everywhere(&path).unwrap_or_else(|_| vec![path])) {
        if path.is_dir() { wrapped.push("--tmpfs".into()); } else { wrapped.extend(["--ro-bind".into(), "/dev/null".into()]); }
        wrapped.push(path.into());
    }
    wrapped.push("--".into());
    wrapped.extend(argv);
    wrapped
}

/// `bwrap`, once it has been seen to make a view here. One that fails is tried again at the next step.
async fn working_bwrap() -> Option<&'static str> {
    static WORKS: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();
    if let Some(found) = WORKS.get() { return Some(found); }
    let found = BWRAP.iter().find(|path| Path::new(path).is_file())?;
    // With a folder it is handed open, as every view has: before 0.10, only a distribution's patched one takes it.
    let tried = tokio::process::Command::new("/bin/sh").args(["-c", r#"exec 3</ && exec "$0" --unshare-user --dev-bind / / --ro-bind-fd 3 /mnt -- /bin/sh -c :"#, found])
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true).status();
    let works = tokio::time::timeout(Duration::from_secs(10), tried).await.is_ok_and(|status| status.is_ok_and(|s| s.success()));
    works.then(|| *WORKS.get_or_init(|| found))
}

/// One step's view, ready to start its command in.
#[derive(Debug)]
pub(in crate::workflow_runtime) struct AgentView {
    bwrap: &'static str,
    /// The `farcoolerd` that opens what is bound, then becomes bwrap.
    enter: PathBuf,
    /// bwrap's arguments, in a file: a native launch travels through tmux, which takes 16 KB at most.
    args: PathBuf,
    /// For an agent's review, the server outside the view and what it runs each command with.
    shells: Option<(PathBuf, PathBuf, PathBuf)>,
    /// A file the launch reads and removes, where the step itself can't remove it.
    spent: Option<PathBuf>,
}

impl AgentView {
    /// `argv` started in the view, by the same process: bwrap leads the group its caller made.
    ///
    /// bwrap finds what it binds by path, a while after the daemon chose it. A folder a running step made could be a
    /// link to a hidden one by then, and binding it would bring that back. So `farcoolerd` opens each, through no link,
    /// and bwrap is given what was opened. What was mounted is checked again inside, before the command starts (`view_check`).
    pub(in crate::workflow_runtime) fn wrap(&self, argv: &[String]) -> Vec<String> {
        let mut wrapped: Vec<String> = Vec::new();
        if let Some((server, socket, wrapper)) = &self.shells {
            wrapped.extend([server.to_string_lossy().into_owned(), crate::review_shells::SERVE.into(),
                socket.to_string_lossy().into_owned(), wrapper.to_string_lossy().into_owned(),
                wrapper.with_extension("folders").to_string_lossy().into_owned(), "--".into()]);
        }
        wrapped.extend([self.enter.to_string_lossy().into_owned(), crate::review_shells::ENTER.into(), self.bwrap.into(),
            self.args.to_string_lossy().into_owned(), "--".into()]);
        wrapped.extend(argv.iter().cloned());
        wrapped
    }
}
impl Drop for AgentView {
    fn drop(&mut self) {
        for path in std::iter::once(&self.args).chain(&self.spent) { let _ = std::fs::remove_file(path); }
        for path in self.shells.iter().flat_map(|(_, socket, wrapper)| [socket.clone(), wrapper.clone(), wrapper.with_extension("prefix"),
            wrapper.with_extension("folders")]) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// What one step's view is made from.
pub(in crate::workflow_runtime) struct Step<'a> {
    /// Names the step: a digest, or an effect's id.
    pub id: &'a str,
    pub tree: &'a Path,
    /// What it writes under the engine's root, besides its tree.
    pub writable: Vec<PathBuf>,
    /// For an agent's review, its own sandbox's wrapper and the engine's hooks, which run in the view itself.
    pub review: Option<(String, Vec<String>, crate::review_shells::Folders)>,
}

impl Exec {
    /// The view `step` runs in, with `environment` made to match it; `None` where there is nothing to hide, or macOS.
    pub(in crate::workflow_runtime) async fn agent_view(&self, step: Step<'_>, environment: &mut BTreeMap<String, String>) -> Result<Option<AgentView>> {
        if !cfg!(target_os = "linux") {
            static SAID: std::sync::Once = std::sync::Once::new();
            SAID.call_once(|| tracing::warn!("agents on this runner can read the owner's sign-ins: only Linux hides them"));
            return Ok(None);
        }
        let home = self.user_home()?;
        let home = std::fs::canonicalize(&home).unwrap_or(home);
        let Some(bwrap) = working_bwrap().await else {
            if self.must_hide(&home) { return Err(Error::Refused(REFUSAL)); }
            tracing::warn!("bwrap doesn't work here, and the runner has no GitHub login or ssh key to hide: the step runs without a view");
            return Ok(None);
        };
        let root = std::fs::canonicalize(&self.root)?;
        let views = root.join(VIEWS);
        std::fs::DirBuilder::new().recursive(true).create(&views)?;
        if !views.symlink_metadata()?.file_type().is_dir() { return Err(Error::Refused("the engine's views folder is not a folder")); }
        std::fs::set_permissions(&views, std::fs::Permissions::from_mode(0o700))?;
        let enter = crate::runtime::fanout_binary().ok_or(Error::Refused("this runner's farcoolerd can't be found to start a step's view"))?;
        let name = &digest(&("agent-view/v1", step.id))[4..20];

        // The daemon's data folder too, which the root is in: its database names the commands the engine runs.
        let base = self.data_root().unwrap_or_else(|| root.clone());
        // Where wrangler signs in, made before it does: a folder that is there can be hidden from a step that is already
        // running. It uses `~/.wrangler` only if that is there first.
        // A test's home is the developer's, unless the test names one.
        #[cfg(test)]
        let mine = self.seams.user_home.is_some();
        #[cfg(not(test))]
        let mine = true;
        if mine && home.join(".config").is_dir() {
            use std::os::unix::fs::DirBuilderExt;
            let _ = std::fs::DirBuilder::new().mode(0o700).create(home.join(".config/.wrangler"));
        }
        if mine { make_missing_program_folders(&home); }
        let mut places: Vec<(PathBuf, Sees)> = vec![(base.clone(), Sees::ReadOnly), (root.clone(), Sees::ReadOnly), (views.clone(), Sees::Empty)];
        let kept = if base == root { Vec::new() } else { kept_from_steps(&base) };
        places.extend(sign_ins(&home).into_iter().chain(kept).map(|path| { let sees = if path.is_dir() { Sees::Empty } else { Sees::NoFile }; (path, sees) }));
        places.extend(servers(&crate::session_agent::every().await));
        let mut places = outermost(places);
        places.extend(runner().map(|path| (path, Sees::ReadOnly)));
        // Where one of these leads into a hidden folder, or out of the home, showing it would show what is hidden.
        let hidden: Vec<PathBuf> = places.iter().filter(|(_, sees)| !matches!(sees, Sees::ReadOnly)).map(|(path, _)| path.clone()).collect();
        let sought = home.clone();
        let programs = tokio::task::spawn_blocking(move || programs(&sought)).await.map_err(std::io::Error::other)?;
        places.extend(programs.into_iter().filter(|path| !hidden.iter().any(|h| path.starts_with(h))).map(|path| (path, Sees::ReadOnly)));
        // A disk mounted twice shows each at another path too, where it would be neither hidden nor read-only.
        let mut elsewhere = Vec::new();
        for (path, sees) in &places {
            for at in crate::view_check::everywhere(path)?.into_iter().skip(1) { elsewhere.push((at, *sees)); }
        }
        places.extend(elsewhere);
        // Were a folder on the way to one of these renamed and another put in its place, the next step's view would hide
        // nothing where a sign-in used to be, and the engine would run what a step wrote where its root used to be.
        let uid = unsafe { libc::geteuid() };
        let ours = |path: &&Path| std::fs::metadata(path).is_ok_and(|m| m.uid() == uid);
        let above: BTreeSet<PathBuf> = places.iter().flat_map(|(path, _)| path.ancestors().skip(1).take_while(ours)).map(Path::to_path_buf)
            .filter(|path| !path.starts_with(&base)).collect();
        places.extend(above.into_iter().map(|path| (path, Sees::Pinned)));
        // The step's own under the root, writable again: its tree and what it was given. Each is where the engine put it
        // and no link: a step can write its tree, its `.git` file included, and what it leaves there must not choose
        // what the next one may write. All else it writes is outside the root, where nothing is read-only.
        let logins = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"].iter().filter_map(|key| environment.get(*key)).map(PathBuf::from);
        for path in [step.tree.to_path_buf(), root.join(super::agent_github::FOLDER)].into_iter().chain(step.writable).chain(logins) {
            // As the engine names it, by a path that may itself lead through a link.
            let path = path.strip_prefix(&self.root).map(|named| root.join(named))
                .or_else(|_| path.strip_prefix(self.root.parent().filter(|_| base != root).unwrap_or(&base)).map(|named| base.join(named))).unwrap_or(path);
            let Some(named) = path.strip_prefix(&base).ok().filter(|p| p.components().next().is_some()) else { continue };
            let at = base.join(named);
            let found = match std::fs::canonicalize(&at) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                found => found?,
            };
            if at.starts_with(&views) || at == root || found != at { return Err(Error::Refused("a step's own folder is not where the engine put it")); }
            places.push((at, Sees::Writable));
        }

        for key in UNSET { environment.remove(*key); }
        environment.retain(|key, _| !crate::view_check::names_a_cloudflare_login(key));
        if environment.get("GH_TOKEN").is_some_and(|token| token != super::agent_github::NO_TOKEN) { environment.remove("GH_TOKEN"); }
        environment.insert(crate::view_check::VIEW_ENV.into(), root.parent().unwrap_or(&root).to_string_lossy().into_owned());
        // The owner's signing key is out of sight, so a commit that had to be signed with it would fail.
        super::agent_github::pin_git(environment, &[("commit.gpgsign", "false"), ("tag.gpgsign", "false")]);

        let shells = match step.review {
            None => None,
            Some((wrapper, hooks, folders)) => {
                let server = enter.clone();
                let (socket, script) = (views.join(name), views.join(format!("{name}.shell")));
                let prefix = script.with_extension("prefix");
                let _ = std::fs::remove_file(&socket);
                for (path, text) in [(&script, wrapper), (&prefix, crate::review_shells::prefix_script(&hooks, &server, &socket))] {
                    fresh(path, text.as_bytes(), 0o700)?;
                }
                fresh(&script.with_extension("folders"), &serde_json::to_vec(&folders)?, 0o600)?;
                environment.insert("CLAUDE_CODE_SHELL_PREFIX".into(), prefix.to_string_lossy().into_owned());
                // The server binds its socket before it starts bwrap.
                places.extend([(socket.clone(), Sees::Writable), (prefix, Sees::ReadOnly)]);
                Some((server, socket, script))
            }
        };
        let views_at = crate::view_check::everywhere(&views)?;
        let args = views.join(format!("{name}.args"));
        let empty = root.join("nothing");
        if !empty.symlink_metadata().is_ok_and(|m| m.is_file() && m.len() == 0) { fresh(&empty, b"", 0o400)?; }
        let places = in_order(places);
        let all = |kinds: &[Sees]| -> Vec<PathBuf> {
            places.iter().filter(|(_, sees)| kinds.contains(*sees)).map(|((_, path), _)| path.clone()).collect()
        };
        let plan = crate::review_shells::Plan { arguments: arguments(&places, &empty), read_only: all(&[Sees::ReadOnly]),
            hidden: all(&[Sees::Empty, Sees::EmptyShared, Sees::NoFile]).into_iter().map(|path| { let empty = !views_at.contains(&path); (path, empty) }).collect() };
        fresh(&args, &serde_json::to_vec(&plan)?, 0o600)?;
        Ok(Some(AgentView { bwrap, enter, args, shells, spent: None }))
    }

    /// Whether a step that got no view would see a login that can push.
    fn must_hide(&self, home: &Path) -> bool {
        // A test's home is the developer's, unless the test names one.
        #[cfg(test)]
        return self.seams.user_home.is_some() && exposed(home, |_| None);
        #[cfg(not(test))]
        exposed(home, variable)
    }

    /// Why a step of this kind may not start here, asked before anything of it does.
    pub(in crate::workflow_runtime) async fn view_refusal(&self, kind: &StageKind) -> Result<Option<&'static str>> {
        Ok((cfg!(target_os = "linux") && viewed(kind) && self.must_hide(&self.user_home()?) && working_bwrap().await.is_none())
            .then_some(REFUSAL))
    }

    /// The view of the step `binding` runs, for the kinds of step that run an agent or an agent's code. The CI look is
    /// the engine's own, and signs in.
    pub(in crate::workflow_runtime) async fn step_view(&self, binding: &Binding, environment: &mut BTreeMap<String, String>) -> Result<Option<AgentView>> {
        let EffectKind::Execute(kind) = &binding.effect.kind else { return Ok(None) };
        if !viewed(kind) { return Ok(None); }
        let agent_review = matches!(kind, StageKind::Review(Reviewer::Agent));
        let mut writable: Vec<PathBuf> = [super::owned_directories::SCRATCH_ENV, super::owned_directories::BUILD_ENV, "FARCOOLER_LANE_GATE_LOG_DIR"]
            .iter().filter_map(|key| environment.get(*key)).map(PathBuf::from).collect();
        // An agent's review is told no receipt path, and writes none (ov-1947).
        if !agent_review { writable.push(self.root.join("receipts")); }
        let review = if agent_review && self.native_agent(binding)? == farcooler_agent_hooks::Agent::Claude {
            Some(self.review_shell_text(binding)?)
        } else { None };
        let tree = self.tree(binding);
        let id = digest(&binding.effect);
        let mut view = self.agent_view(Step { id: &id, tree: &tree, writable, review }, environment).await?;
        if agent_review && let Some(view) = &mut view { view.spent = Some(self.root.join("receipts").join(format!("{id}.launch-brief"))); }
        Ok(view)
    }
}

/// The kinds of step that run an agent, or an agent's code.
fn viewed(kind: &StageKind) -> bool { matches!(kind, StageKind::Build | StageKind::Review(_) | StageKind::Check | StageKind::Run) }

/// Write `path` anew: never through what is there.
fn fresh(path: &Path, bytes: &[u8], mode: u32) -> std::io::Result<()> {
    use std::io::Write;
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    OpenOptions::new().write(true).create_new(true).mode(mode).open(path)?.write_all(bytes)
}

#[cfg(all(test, target_os = "linux"))]
#[path = "agent_view_tests.rs"]
mod tests;
