//! What a step's processes see of the owner's home: everything but the owner's sign-ins (ov-2140, ov-1927 C-1).
//!
//! Agents run as the owner's Unix user. ov-1943 took the owner's GitHub login out of their environment, and any of
//! them could still read `~/.config/gh/hosts.yml`. So on Linux every process a step starts (a build, a review, a check
//! or landing gate, a decision script, the dependency seed) runs in `bwrap`, in a mount namespace where:
//! - each of the owner's sign-ins ([`SIGN_INS`]) is an empty folder or an empty file, whatever the environment says;
//! - so is every folder where a server of the owner's listens that would hand one out, run a line outside the view, or
//!   type one: the runtime folder (the keyring, D-Bus, systemd, gpg and ssh agents), tmux's folder, X11's, IBus's and its
//!   kind's ([`DESKTOP`]), every ssh agent's, and Docker's and its kind's, which would mount the home folder for whoever
//!   asks. So is every other socket found in the home's dotted folders or in `/tmp` itself ([`sockets`]), as no list names
//!   them all. The abstract ones, which have no path, the kernel keeps out of reach (`view_check`);
//! - the daemon's data folder, with the engine's root in it, is read-only but for what a step writes there, so no step can change what the engine, which does
//!   hold the login, runs or reads next to it (`landing.git`, another step's view). The daemon's database, the log
//!   SQLite keeps its last commits in, and its keys are empty, and stay so in a step that outlives the runner ([`logs`]).
//!   The folder the runner is installed in is read-only too, and what the daemon or a login runs from the home folder
//!   ([`programs`]).
//!
//! So is the engine's folder of receipts, which it reads and writes by name after a step: a link left there would have it
//! read a sign-in out to a ticket. Of it, a step may write the one file its receipt goes in, in place.
//!
//! Each of these holds at every path the place is seen at: a disk mounted twice shows it at two.
//!
//! Every folder on the way to a hidden one is a mount of its own, so none can be renamed to leave the next view hiding
//! nothing. One that is there only for a socket someone's program made may be gone again by the time the view is made, as
//! a test's temp folder is when the test ends, and an ssh agent's in `/tmp`. Then there is nothing left in it to hide, and the
//! step starts without it. `bwrap` may have made it again to mount on, and that is removed with the view ([`Passing`]).
//!
//! The view has a user namespace of its own, and that is what keeps the rest out: the kernel lets no process in it read
//! `/proc/<pid>/environ`, `/proc/<pid>/root` or the memory of one outside it, and no mount can be undone from inside. It
//! has no pid or network namespace: the hold, the hook ingress and `caller_seat` know a step's processes by pid, and
//! builds need the network. The daemon still answers a step on its socket, so it refuses it what would run or type
//! something outside the view (`crate::step_caller`).
//!
//! **A server that builds share isn't shared between views.** One that a step started would be asked by the next step to
//! write a tree that is read-only where it runs, and that step's build would fail for it. So each view has a compile cache's
//! server of its own, at its own port, and sees no other's Gradle daemon ([`BUILD_SERVERS`]). What they cache is shared.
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
const READ_ONLY: &[&str] = &[".gitconfig", ".config/git", ".local/bin", ".cargo/bin", ".config/systemd", ".config/environment.d",
    ".config/autostart", ".local/share/systemd", ".local/share/dbus-1", ".profile", ".bash_profile", ".bash_login", ".bashrc", ".zshenv", ".zprofile", ".zshrc", ".zlogin",
    ".config/fish", ".local/share/fish", ".tmux.conf", ".config/tmux"];
/// Those of [`READ_ONLY`] that are made when they aren't there, since only a folder that is there can be read-only. The
/// owner's systemd reads units, drop-ins, variables and what a login starts from the first four, and D-Bus reads what it
/// starts from the last.
const MADE: &[&str] = &[".local/bin", ".cargo/bin", ".config/systemd", ".config/environment.d", ".config/autostart", ".local/share/systemd",
    ".local/share/dbus-1"];
/// Where a variable moves the folders systemd and D-Bus read, each of `XDG_DATA_DIRS` in the home included.
fn started_from(home: &Path, var: impl Fn(&str) -> Option<PathBuf>) -> Vec<PathBuf> {
    let folders = |key: &str| var(key).map(|all| std::env::split_paths(&all).filter(|path| path.is_absolute()).collect::<Vec<_>>()).unwrap_or_default();
    let in_home = |key: &str| folders(key).into_iter().filter(|path| path.starts_with(home)).collect::<Vec<_>>();
    let config = folders("XDG_CONFIG_HOME").into_iter().chain(in_home("XDG_CONFIG_DIRS"));
    let data = folders("XDG_DATA_HOME").into_iter().chain(in_home("XDG_DATA_DIRS"));
    config.flat_map(|at| ["systemd", "environment.d", "autostart"].map(|name| at.join(name)))
        .chain(data.flat_map(|at| ["systemd", "dbus-1"].map(|name| at.join(name)))).collect()
}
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
/// Where servers of the owner's desktop and terminals listen in the home folder, or say where they do. IBus types what it
/// is told into the window in front, a terminal of the owner's say, and so do its kind; `screen` and Emacs run a line.
const DESKTOP: &[&str] = &[".cache/ibus", ".config/ibus", ".cache/at-spi", ".config/fcitx/dbus", ".screen", ".emacs.d/server"];
const DESKTOP_MOVED: &[(&str, &str)] = &[("XDG_CACHE_HOME", "ibus"), ("XDG_CONFIG_HOME", "ibus"), ("XDG_CACHE_HOME", "at-spi"),
    ("XDG_CONFIG_HOME", "fcitx/dbus"), ("SCREENDIR", "")];
/// Folders like them in a temp folder, by how their names start. OpenSSH before 10.1 puts each agent, one a login forwards
/// included, in one of its own.
const DESKTOP_TEMP: &[&str] = &["ssh-", "zellij-", "emacs", "nvim."];
/// Folders in the home where an agent's own program listens for itself.
const AGENTS: &[&str] = &[".claude", ".codex", ".cursor", ".config/cursor"];
/// Where Gradle keeps what leads to its running daemons, in the home folder and where a variable moves it. Seen empty, so a
/// step starts one of its own. The owner's would also run a step's build script outside the view.
const BUILD_SERVERS: &str = ".gradle/daemon";
const BUILD_SERVERS_MOVED: &[(&str, &str)] = &[("GRADLE_USER_HOME", "daemon")];
/// The port a step's sccache finds its server at, and starts it on.
const CACHE_PORT: &str = "SCCACHE_SERVER_PORT";
/// What names a server of the owner's, or carries a token: never in a step's environment.
const UNSET: &[&str] = &["SSH_AUTH_SOCK", "SSH_AGENT_PID", "GPG_AGENT_INFO", "GNOME_KEYRING_CONTROL", "DBUS_SESSION_BUS_ADDRESS",
    "XDG_RUNTIME_DIR", "SCCACHE_SERVER_UDS", "DOCKER_HOST", "TMUX", "TMUX_PANE", "TMUX_TMPDIR", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY",
    "IBUS_ADDRESS", "IBUS_ADDRESS_FILE", "AT_SPI_BUS_ADDRESS", "YDOTOOL_SOCKET", "KITTY_LISTEN_ON", "SCREENDIR", "STY", "NVIM", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN"];
/// What a step's environment tells git: the signing key is out of sight, so a commit that had to be signed with it would
/// fail. A command that clears git's variables loses that.
const SIGNS_NOTHING: &[(&str, &str)] = &[("commit.gpgsign", "false"), ("tag.gpgsign", "false")];
/// Under the engine's root, the files a view shows in place of the machine's own ([`Sees::Copied`]).
const COPIES: &str = "copies";
/// OpenSSH's own config on this machine.
const SSH_CONFIG: &str = "/etc/ssh/ssh_config";
/// The engine's folder of views, under its root. No step sees it.
const VIEWS: &str = "views";
/// Where `bwrap` is looked for: never in a folder a step can write.
const BWRAP: &[&str] = &["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap", "/run/current-system/sw/bin/bwrap"];

/// Why a step doesn't start where its agent would see the owner's login.
pub(in crate::workflow_runtime) const REFUSAL: &str = "This runner's owner is signed in to GitHub or has an ssh key, and the engine couldn't hide \
    it from the step's agent because bubblewrap (bwrap) isn't working here. Install bubblewrap 0.10 or newer on the runner, then try again.";

/// One place in a view, and what is there instead. `Copied` is a file that shows a copy the engine made, and is read-only.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(in crate::workflow_runtime) enum Sees { Pinned, Empty, EmptyShared, ReadOnly, Copied, Writable, NoFile }

/// A port of this machine's own address that nothing listens on, for the step named `id`: from a start of its own, so
/// two steps that begin together don't pick the same. Below 32768, where Linux starts giving ports out by itself.
fn free_port(id: &str) -> Option<u16> {
    const FROM: u32 = 20_000;
    const COUNT: u32 = 12_768;
    let start = u32::from_str_radix(&digest(&("agent-cache/v1", id))[4..11], 16).unwrap_or(std::process::id());
    (0..200).filter_map(|next| u16::try_from(FROM + (start + next) % COUNT).ok()).find(|port| std::net::TcpListener::bind(("127.0.0.1", *port)).is_ok())
}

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
    // `screen` names one for each user in a folder that is root's.
    for (base, names) in [(PathBuf::from("/tmp"), DESKTOP_TEMP), (std::env::temp_dir(), DESKTOP_TEMP), ("/run/screen".into(), &["S-"])] { // tmp-exempt: where these really listen
        found.extend(std::fs::read_dir(base).into_iter().flatten().flatten().filter(|entry| names.iter().any(|name| entry.file_name().to_string_lossy().starts_with(name))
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
/// Whether `path` is a folder of [`DESKTOP_TEMP`], which its program removes as it ends.
fn comes_and_goes(path: &Path) -> bool {
    let temp = [Some(PathBuf::from("/tmp")), std::fs::canonicalize(std::env::temp_dir()).ok()]; // tmp-exempt: where these really listen
    path.parent().is_some_and(|parent| temp.iter().flatten().any(|temp| parent == temp))
        && path.file_name().is_some_and(|name| DESKTOP_TEMP.iter().any(|start| name.to_string_lossy().starts_with(start)))
}
/// Where more of them listen in `home`: the folders of [`DESKTOP`] that are there, and [`sockets`]. In `shared`, the folders
/// that steps' builds and test runs share, a step's own sockets are left out: they come and go with it, and what listens
/// on one is in a view itself.
fn servers_in(home: &Path, data: &Path, shared: &[PathBuf]) -> Vec<(PathBuf, Sees)> {
    let folders = DESKTOP.iter().map(|path| home.join(path)).chain(moved(DESKTOP_MOVED, variable)).filter_map(|path| std::fs::canonicalize(path).ok())
        .filter(|path| path.is_dir() && path.parent().is_some() && !home.starts_with(path)).map(|path| (path, Sees::Empty));
    let table = std::fs::read_to_string("/proc/net/unix").unwrap_or_default();
    let own: Vec<PathBuf> = AGENTS.iter().map(|path| home.join(path)).chain([data.to_path_buf()])
        // A temp folder's sockets come and go with the steps and tests that use it.
        .chain(Some(std::env::temp_dir()).filter(|temp| temp != Path::new("/tmp") && !home.starts_with(temp))) // tmp-exempt: compares the runner's own
        .filter_map(|path| std::fs::canonicalize(path).ok()).collect();
    let shared: Vec<PathBuf> = shared.iter().filter_map(|path| std::fs::canonicalize(path).ok()).collect();
    let mut found = sockets(&table, home, &own);
    let in_shared = |path: &PathBuf| shared.iter().any(|folder| path.starts_with(folder));
    if found.iter().any(in_shared) {
        let (steps, others) = held();
        found.retain(|path| !in_shared(path) || !inodes(&table, path).all(|inode| steps.contains(inode) && !others.contains(inode)));
    }
    folders.chain(found.into_iter().map(|path| (path, Sees::NoFile))).collect()
}
/// The numbers of the sockets that `table` says are at `at`, however it spells that path.
fn inodes<'a>(table: &'a str, at: &'a Path) -> impl Iterator<Item = &'a str> {
    table.lines().filter_map(|line| line.find(" /").map(|split| (&line[..split], Path::new(&line[split + 1..]))))
        .filter(move |(_, path)| *path == at || std::fs::canonicalize(path).is_ok_and(|real| real == at))
        .filter_map(|(before, _)| before.split_whitespace().last())
}
/// The numbers of the sockets this user's processes hold open: those in a view, then the others. One whose process can't be
/// read is in neither, so it is never taken for a step's own.
fn held() -> (BTreeSet<String>, BTreeSet<String>) {
    let uid = unsafe { libc::geteuid() };
    let (mut steps, mut others) = (BTreeSet::new(), BTreeSet::new());
    for process in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Some(pid) = process.file_name().to_str().and_then(|name| name.parse::<i32>().ok()) else { continue };
        if !process.metadata().is_ok_and(|m| m.uid() == uid) { continue; }
        let held = if crate::process_reads::in_a_view(pid) { &mut steps } else { &mut others };
        held.extend(std::fs::read_dir(process.path().join("fd")).into_iter().flatten().flatten().filter_map(|fd| std::fs::read_link(fd.path()).ok())
            .filter_map(|to| Some(to.to_str()?.strip_prefix("socket:[")?.strip_suffix(']')?.to_owned())));
    }
    (steps, others)
}
/// The sockets of this user's in `table`, the kernel's list of them, that are in a dotted folder of `home`, where programs
/// keep their own things, or in `/tmp` itself, and not in one of `own`. Whatever listens on one of them runs outside the
/// view, so what it does for whoever asks isn't known.
fn sockets(table: &str, home: &Path, own: &[PathBuf]) -> BTreeSet<PathBuf> {
    let uid = unsafe { libc::geteuid() };
    use std::os::unix::fs::FileTypeExt;
    let dotted = |path: &Path| path.strip_prefix(home).is_ok_and(|rest| rest.to_string_lossy().starts_with('.'));
    // The path is the eighth field, and may have blanks in it.
    table.lines().filter_map(|line| line.find(" /").map(|at| PathBuf::from(&line[at + 1..])))
        .filter_map(|path| std::fs::canonicalize(path).ok())
        .filter(|path| dotted(path) || path.parent() == Some(Path::new("/tmp"))) // tmp-exempt: where programs really listen
        .filter(|path| !own.iter().any(|own| path.starts_with(own)))
        .filter(|path| path.symlink_metadata().is_ok_and(|m| m.file_type().is_socket() && m.uid() == uid)).collect()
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

/// What is run from the home folder with nobody asking.
struct Programs {
    /// The folders a program is looked for in, those of [`READ_ONLY`], and `also`.
    folders: BTreeSet<PathBuf>,
    /// What links in them lead to. A read-only link to a program that can be written protects nothing.
    led_to: BTreeSet<PathBuf>,
}
fn programs(home: &Path, also: &[PathBuf]) -> Programs {
    let uid = unsafe { libc::geteuid() };
    let path = farcooler_core::programs::search_path();
    let folders = std::env::split_paths(&path).chain(READ_ONLY.iter().map(|path| home.join(path))).chain(also.iter().cloned())
        .filter_map(|path| std::fs::canonicalize(path).ok());
    let (mut own, mut led_to) = (BTreeSet::new(), BTreeSet::new());
    let mut look: Vec<(PathBuf, u8)> = folders.map(|path| (path, 0)).collect();
    while let Some((at, depth)) = look.pop() {
        for entry in std::fs::read_dir(&at).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() && depth == 0 { look.push((entry.path(), 1)); }
            if !kind.is_symlink() { continue; }
            let Ok(real) = std::fs::canonicalize(entry.path()) else { continue };
            // A program reads what is beside it. A folder near the top of the home, though, is more than one program's.
            if real.is_file() && let Some(beside) = real.parent().filter(|folder| folder.strip_prefix(home).map_or(true, |p| p.components().count() > 2)) {
                led_to.insert(beside.to_path_buf());
            }
            led_to.insert(real);
        }
        own.insert(at);
    }
    // Only the owner's own: root's can't be written anyway.
    let ours = |path: &PathBuf| std::fs::metadata(path).is_ok_and(|m| m.uid() == uid) && !home.starts_with(path);
    own.retain(ours);
    led_to.retain(ours);
    Programs { folders: own, led_to }
}
impl Programs {
    /// The places a step of `tree` may only read. What a link leads to in that tree is what the step is there to change.
    fn read_only(&self, home: &Path, tree: &Path) -> BTreeSet<PathBuf> {
        let its_own = |path: &Path| path.starts_with(tree) && !home.starts_with(tree);
        let all: BTreeSet<&PathBuf> = self.folders.iter().chain(self.led_to.iter().filter(|path| !its_own(path))).collect();
        // One in another is read-only with it, but for one in the tree, which is made writable again.
        all.iter().filter(|path| its_own(path) || !path.ancestors().skip(1).any(|above| all.contains(&above.to_path_buf()))).map(|path| (*path).clone()).collect()
    }
}

/// Where a commit in `repository`'s worktrees is written, and whether that is sure. A step may have changed what is in
/// the repository, so a `.git` that names another folder, or a link on the way, is not taken at its word.
fn common_git_dir(repository: &Path) -> Option<(PathBuf, bool)> {
    let real = std::fs::canonicalize(repository).ok()?;
    let git = real.join(".git");
    let plain = real == repository;
    match git.symlink_metadata() {
        Ok(meta) if meta.is_dir() => Some((git, plain)),
        Ok(_) => {
            let named = std::fs::read_to_string(&git).ok()?;
            let folder = std::fs::canonicalize(real.join(named.strip_prefix("gitdir:")?.trim())).ok()?;
            let common = std::fs::read_to_string(folder.join("commondir")).ok().and_then(|to| std::fs::canonicalize(folder.join(to.trim())).ok());
            Some((common.unwrap_or(folder), false))
        }
        Err(_) => Some((real, plain)),
    }
}

/// `path`, and where else a disk that is mounted twice shows it.
fn at_every_path(path: &Path) -> Vec<PathBuf> { crate::view_check::everywhere(path).unwrap_or_else(|_| vec![path.into()]) }

/// Links the owner put in place of the folder of worktrees, or of one in it, and where each leads: a bigger disk, say. A
/// step can't have made one, as the data folder is read-only to it, and so is where one leads.
fn moved_worktrees(base: &Path, home: &Path) -> Vec<(PathBuf, PathBuf)> {
    let leads = |link: &Path| {
        if !link.symlink_metadata().is_ok_and(|m| m.is_symlink()) { return None; }
        std::fs::canonicalize(link).ok().filter(|real| real.is_dir() && real.parent().is_some() && !home.starts_with(real) && !base.starts_with(real) && !real.starts_with(base))
    };
    let folder = base.join("worktrees");
    let mut found: Vec<(PathBuf, PathBuf)> = leads(&folder).map(|real| (folder.clone(), real)).into_iter().collect();
    let folder = found.first().map_or(folder, |(_, real)| real.clone());
    found.extend(std::fs::read_dir(&folder).into_iter().flatten().flatten().map(|entry| entry.path()).filter_map(|link| leads(&link).map(|real| (link, real))));
    found
}
/// `path` with each of `links` on it followed, and no other.
fn followed(path: PathBuf, links: &[(PathBuf, PathBuf)]) -> PathBuf {
    links.iter().fold(path, |path, (link, real)| match path.strip_prefix(link) {
        Ok(rest) if rest.as_os_str().is_empty() => real.clone(),
        Ok(rest) => real.join(rest),
        Err(_) => path,
    })
}

/// The files OpenSSH's `config` includes, and those they do. A pattern is taken in a file's name, not in a folder's.
fn included_by_ssh(config: &Path) -> BTreeSet<PathBuf> {
    let folder = config.parent().unwrap_or(Path::new("/"));
    let (mut found, mut look) = (BTreeSet::new(), vec![config.to_path_buf()]);
    while let Some(file) = look.pop() {
        for line in std::fs::read_to_string(&file).unwrap_or_default().lines() {
            let Some((key, patterns)) = line.trim().split_once(|c: char| c.is_whitespace() || c == '=') else { continue };
            if !key.eq_ignore_ascii_case("include") { continue; }
            for pattern in patterns.split_whitespace().map(|word| folder.join(word.trim_matches('"'))) {
                let (Some(within), Some(name)) = (pattern.parent(), pattern.file_name().and_then(|name| name.to_str())) else { continue };
                for entry in std::fs::read_dir(within).into_iter().flatten().flatten() {
                    if !entry.file_name().to_str().is_some_and(|entry| farcooler_core::charter_landing::glob_matches(name, entry)) { continue; }
                    if let Ok(real) = std::fs::canonicalize(entry.path()) && real.is_file() && found.insert(real.clone()) { look.push(real); }
                }
            }
        }
    }
    found
}
/// The files a step reads as copies: root's own, that OpenSSH's config includes, and no other.
///
/// A view knows one user, so in it root's files are no one's. OpenSSH takes a file its config includes only from root or
/// from its own user, and would stop at the first line of any `ssh`. So a step sees a copy that is its user's. One that
/// others could write is left as it is: ssh refuses that outside a view too.
///
/// The daemon can read what a step can't, `/proc/<pid>/environ` say, and every step can read the copies. So it copies
/// nothing from a path a step could have chosen. The owner's git config is such a path, and is seen as it is.
fn copied() -> Vec<PathBuf> {
    included_by_ssh(Path::new(SSH_CONFIG)).into_iter().filter(|path| roots_own(path)).collect()
}
/// Whether `path`, with every link followed, is a file only root can change or put there.
fn roots_own(path: &Path) -> bool {
    ["/etc", "/usr"].iter().any(|folder| path.starts_with(folder)) && path.ancestors().all(|at| at.symlink_metadata().is_ok_and(|m| m.uid() == 0 && !m.is_symlink() && m.mode() & 0o022 == 0))
}

/// Make the folders in the home that the daemon's own `PATH` names and that aren't there, with [`MADE`] and `also`. A step
/// that made one could put a `ps` or a `gh` in it for the daemon to run, or a unit for systemd to start.
fn make_missing_program_folders(home: &Path, also: &[PathBuf]) {
    let path = std::env::var_os("PATH").unwrap_or_default();
    for folder in std::env::split_paths(&path).filter(|path| path.starts_with(home)).chain(MADE.iter().map(|path| home.join(path))).chain(also.iter().cloned()) {
        if folder.symlink_metadata().is_ok() { continue; }
        if let Err(error) = std::fs::create_dir_all(&folder) { tracing::warn!(%error, folder = %folder.display(), "a folder programs are started from can't be made, so a step could make it"); }
    }
}

/// What in the daemon's data folder no step needs: the database, which says what the engine runs, with its copies, the
/// runner's key and push token, the page `farcooler web` opens its browser on, and the other people's logins. Its log is in
/// [`logs`]. A rollback journal, which SQLite keeps beside a database only while it writes, is left out: it is gone again by
/// the time a mount could be made over it.
fn kept_from_steps(data: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(data).into_iter().flatten().flatten().filter(|entry| {
        let name = entry.file_name().to_string_lossy().into_owned();
        name.starts_with("farcooler.db") && !["-journal", "-wal", "-shm"].iter().any(|end| name.ends_with(end)) || ["runner-key", "push.json", "claude", "codex", farcooler_daemon_contracts::paths::WEB_OPEN].contains(&name.as_str())
    }).filter_map(|entry| std::fs::canonicalize(entry.path()).ok()).collect()
}

/// The database's write-ahead log and the log's index, which hold what the database does for as long as the runner runs
/// (ov-2162), beside where the database really is. Each is made if it isn't there: a file has to be there to be hidden, and
/// SQLite takes an empty one for none and then writes in it. The store never removes either, not at a stop nor at the next
/// start (`farcooler_store`'s `readers`), so a mount over it holds for a step that outlives the runner.
fn logs(data: &Path) -> std::io::Result<BTreeSet<PathBuf>> {
    let database = std::fs::canonicalize(data.join(crate::service::DATABASE))
        .or_else(|_| std::fs::canonicalize(data).map(|data| data.join(crate::service::DATABASE)))?;
    ["-wal", "-shm"].iter().map(|end| {
        let mut at = database.clone().into_os_string();
        at.push(end);
        let at = PathBuf::from(at);
        crate::review_shells::made_if_missing(&at)?;
        Ok(at)
    }).collect()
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
fn arguments(places: &BTreeMap<(usize, PathBuf), Sees>, empty: &Path, copies: &BTreeMap<PathBuf, PathBuf>) -> Vec<String> {
    let mut args: Vec<String> = ["--unshare-user", "--dev-bind", "/", "/"].map(String::from).to_vec();
    for ((_, path), sees) in places {
        let copy = copies.get(path).unwrap_or(path);
        let path = path.to_string_lossy().into_owned();
        args.extend(match sees {
            Sees::Empty => vec!["--perms".into(), "0700".into(), "--tmpfs".into(), path],
            Sees::EmptyShared => vec!["--perms".into(), "1777".into(), "--tmpfs".into(), path],
            Sees::ReadOnly => vec!["--ro-bind".into(), path.clone(), path],
            Sees::Copied => vec!["--ro-bind".into(), copy.to_string_lossy().into_owned(), path],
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
        .chain(home.into_iter().flat_map(|home| servers_in(home, data.as_deref().unwrap_or(home), &[])).map(|(path, _)| path))
        .chain(data.clone().filter(|data| !home.is_some_and(|home| home.starts_with(data))));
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
    /// Says whether the command was started (`view_check::tell`). Named after `args`, which `farcoolerd` is given.
    started: PathBuf,
    /// The owner's sockets it hides one by one. For one that closed as it was mounted, `bwrap` left an empty file.
    sockets: Vec<PathBuf>,
    passing: Vec<Passing>,
    _receipt: Option<Receipt>,
}

/// A folder that may go while the view is made, and which one it was. For one that went at the wrong moment `bwrap` makes
/// another, with nothing in it.
#[derive(Debug)]
struct Passing {
    path: PathBuf,
    was: (u64, u64, Option<std::time::SystemTime>),
    /// Where test runs keep their temp folders. One of theirs that couldn't remove itself, as `bwrap` had just made something
    /// in it, is given up by its test for good.
    shared: bool,
}
impl Passing {
    /// The folders of this user's on the way to `path`, which is there only as long as its program wants it, and `path` where
    /// that is one. `None` when it went as they were read, or `bwrap` made what is there: these may be its too, then.
    fn on_the_way_to(path: &Path, test_runs: &Path) -> Option<Vec<Self>> {
        let uid = unsafe { libc::geteuid() };
        let mut found = Vec::new();
        for folder in path.ancestors() {
            let meta = folder.symlink_metadata().ok()?;
            if meta.uid() != uid && folder != path { break; }
            if meta.is_dir() { found.push(Self { path: folder.into(), was: Self::which(&meta), shared: folder != test_runs && folder.starts_with(test_runs) }); }
        }
        (!crate::view_check::emptied(path)).then_some(found)
    }
    /// A number is soon given out again, so the time it was made too.
    fn which(meta: &std::fs::Metadata) -> (u64, u64, Option<std::time::SystemTime>) { (meta.dev(), meta.ino(), meta.created().ok()) }
    /// Remove what `bwrap` made: another folder than there was, with the mode it gives one, or one of a test run's that held what
    /// it made. One with anything in it stays.
    fn clear(&self, held_bwraps: bool) -> bool {
        let bwraps = |m: &std::fs::Metadata| m.mode() & 0o7777 == 0o755 && Self::which(m) != self.was;
        remove_there(&self.path, |m| m.is_dir() && (bwraps(m) || self.shared && held_bwraps))
    }
}
/// What the file at `path` holds, read through no link: a step may have put one on the way since `path` was looked up.
fn read_there(path: &Path) -> Option<Vec<u8>> {
    use std::io::Read;
    use std::os::fd::AsRawFd;
    let held = crate::review_shells::open_through_no_link(path).ok()??;
    // What is open only names the file. Opened again by its number, so it is the same one.
    let named = std::fs::File::from(held);
    if !named.metadata().ok()?.is_file() { return None; }
    let mut text = Vec::new();
    std::fs::File::open(format!("/proc/self/fd/{}", named.as_raw_fd())).ok()?.read_to_end(&mut text).ok()?;
    Some(text)
}
/// Remove the file or empty folder at `path`, if it `fits`. Another step may have put a link in place of a folder on the way
/// since: to one that every view keeps read-only, say, which the daemon could still remove. So the folder it is in is
/// opened through no link, and what is looked at and removed is what that one holds.
fn remove_there(path: &Path, fits: impl Fn(&std::fs::Metadata) -> bool) -> bool {
    use rustix::fs::{AtFlags, Mode, OFlags};
    let (Some(folder), Some(name)) = (path.parent(), path.file_name()) else { return false };
    let Ok(Some(folder)) = crate::review_shells::open_through_no_link(folder) else { return false };
    let look = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    let Ok(meta) = rustix::fs::openat(&folder, name, look, Mode::empty()).map_err(std::io::Error::from).and_then(|found| std::fs::File::from(found).metadata()) else { return false };
    fits(&meta) && rustix::fs::unlinkat(&folder, name, if meta.is_dir() { AtFlags::REMOVEDIR } else { AtFlags::empty() }).is_ok()
}

/// The one file of the engine's receipts a step may write. It is made before the step, since only a file that is there can
/// be bound, and one still empty after it is taken away: the step left no receipt.
#[derive(Debug)]
struct Receipt(PathBuf);
impl Receipt {
    fn make(path: PathBuf) -> Result<Self> {
        match OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path) {
            Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => return Err(error.into()),
            _ => {}
        }
        let meta = path.symlink_metadata()?;
        if !meta.is_file() || meta.nlink() != 1 { return Err(Error::Refused("a step's receipt is not a file of its own")); }
        Ok(Self(path))
    }
}
impl Drop for Receipt {
    fn drop(&mut self) {
        if self.0.symlink_metadata().is_ok_and(|m| m.is_file() && m.len() == 0) { let _ = std::fs::remove_file(&self.0); }
    }
}

/// Why a view that was planned never started its command.
#[derive(Debug, PartialEq, Eq)]
pub(in crate::workflow_runtime) enum Unstarted {
    /// It couldn't be made, or didn't hide what it should. Empty when nothing said why: `bwrap` itself failed, say.
    NoView(String),
    /// It was made, and the command isn't one that can be run.
    NoCommand(String),
}

impl AgentView {
    /// `argv` started in the view, by the same process: bwrap leads the group its caller made.
    ///
    /// bwrap finds what it binds by path, a while after the daemon chose it. A folder a running step made could be a
    /// link to a hidden one by then, and binding it would bring that back. So `farcoolerd` opens each, through no link,
    /// and bwrap is given what was opened. What was mounted is checked again inside, before the command starts (`view_check`).
    pub(in crate::workflow_runtime) fn wrap(&self, argv: &[String]) -> Vec<String> { self.wrapped("--", argv) }
    /// The same for a command whose exit is an answer: one that a signal ended can then be told from it ([`Self::killed`]).
    pub(in crate::workflow_runtime) fn wrap_watched(&self, argv: &[String]) -> Vec<String> { self.wrapped(crate::review_shells::WATCHED, argv) }
    fn wrapped(&self, before: &str, argv: &[String]) -> Vec<String> {
        let mut wrapped: Vec<String> = Vec::new();
        if let Some((server, socket, wrapper)) = &self.shells {
            wrapped.extend([server.to_string_lossy().into_owned(), crate::review_shells::SERVE.into(),
                socket.to_string_lossy().into_owned(), wrapper.to_string_lossy().into_owned(),
                wrapper.with_extension("folders").to_string_lossy().into_owned(), "--".into()]);
        }
        wrapped.extend([self.enter.to_string_lossy().into_owned(), crate::review_shells::ENTER.into(), self.bwrap.into(),
            self.args.to_string_lossy().into_owned(), before.into()]);
        wrapped.extend(argv.iter().cloned());
        wrapped
    }
    /// Why the command never started, once what `wrap` gave has ended; `None` if it did start. Only `farcoolerd` can have
    /// written what this reads: no step sees the folder it is in, and the command is given no descriptor of it.
    pub(in crate::workflow_runtime) fn unstarted(&self) -> Option<Unstarted> {
        let said = std::fs::read_to_string(&self.started).unwrap_or_default();
        if [crate::view_check::STARTED, crate::view_check::EXITED].contains(&said.as_str()) { return None; }
        Some(match said.strip_prefix(crate::view_check::NO_COMMAND) {
            Some(why) => Unstarted::NoCommand(why.into()),
            None => Unstarted::NoView(said),
        })
    }
    /// Whether what `wrap_watched` gave ended with its command, or what watched it, killed by a signal.
    pub(in crate::workflow_runtime) fn killed(&self) -> bool {
        std::fs::read_to_string(&self.started).is_ok_and(|said| said == crate::view_check::STARTED)
    }
    /// Whether `bwrap` ended before anything ran in the view. A review's server can't be started twice.
    pub(in crate::workflow_runtime) fn bwrap_failed(&self) -> bool { self.shells.is_none() && self.unstarted() == Some(Unstarted::NoView(String::new())) }
    /// A test's command that runs in this process, not through `wrap`, has started.
    #[cfg(test)]
    pub(in crate::workflow_runtime) fn started_in_process(&self) { std::fs::write(&self.started, crate::view_check::STARTED).unwrap(); }
}
impl Drop for AgentView {
    fn drop(&mut self) {
        // A program that starts again may not be able to listen where a file is. No one else makes an empty one with this mode.
        let mut removed: Vec<&Path> = self.sockets.iter().filter(|path| remove_there(path, |m| m.is_file() && m.len() == 0 && m.mode() & 0o777 == 0o444)).map(PathBuf::as_path).collect();
        // The deepest first, as each is empty only once those in it are gone.
        for folder in &self.passing {
            if folder.clear(removed.iter().any(|path| path.parent() == Some(&folder.path))) { removed.push(&folder.path); }
        }
        for path in [&self.args, &self.started].into_iter().chain(&self.spent) { let _ = std::fs::remove_file(path); }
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
    /// The file its receipt goes in, for a step that is told one.
    pub receipt: Option<PathBuf>,
    /// For an agent's review, its own sandbox's wrapper and the engine's hooks, which run in the view itself.
    pub review: Option<(String, Vec<String>, crate::review_shells::Folders)>,
}

impl Exec {
    /// Name the home folder, the engine's data and what steps can't read or change to the limit on what the daemon's own
    /// gits may write. At the runner's start too, as a step may have outlived the last one.
    pub(in crate::workflow_runtime) fn keep_from_gits(&self) {
        if !cfg!(target_os = "linux") { return; }
        let Ok(home) = self.user_home() else { return };
        let home = std::fs::canonicalize(&home).unwrap_or(home);
        let data = self.data_root().unwrap_or_else(|| self.root.clone());
        let places = sign_ins(&home).into_iter().chain(READ_ONLY.iter().map(|path| home.join(path))).chain(started_from(&home, variable))
            .chain([std::fs::canonicalize(&data).unwrap_or(data), home.clone()]);
        crate::git_writes::keep_from_gits(places.flat_map(|path| at_every_path(&path)).collect(), Vec::new());
    }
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
        let started = if mine { started_from(&home, variable) } else { Vec::new() };
        if mine { make_missing_program_folders(&home, &started); }
        let mut places: Vec<(PathBuf, Sees)> = vec![(base.clone(), Sees::ReadOnly), (root.clone(), Sees::ReadOnly), (views.clone(), Sees::Empty)];
        // Made before `farcooler web` writes in it, as for wrangler above.
        if base != root {
            use std::os::unix::fs::DirBuilderExt;
            let _ = std::fs::DirBuilder::new().mode(0o700).create(base.join(farcooler_daemon_contracts::paths::WEB_OPEN));
        }
        let (kept, mut lasting) = if base == root { Default::default() } else { (kept_from_steps(&base), logs(&base)?) };
        places.extend(sign_ins(&home).into_iter().chain(kept).chain(lasting.iter().cloned()).map(|path| { let sees = if path.is_dir() { Sees::Empty } else { Sees::NoFile }; (path, sees) }));
        let test_runs = home.join(".cache/fct");
        let test_runs = std::fs::canonicalize(&test_runs).unwrap_or(test_runs);
        let shared: Vec<PathBuf> = self.build_base().ok().into_iter().chain([test_runs.clone()]).collect();
        let mut on_the_way = BTreeMap::new();
        // Which folders lead to one is noted while it is still there. One that isn't has nothing left to hide.
        let mut noted = |found: Vec<(PathBuf, Sees)>| -> Vec<(PathBuf, Sees)> {
            found.into_iter().filter(|(path, sees)| *sees != Sees::NoFile && !comes_and_goes(path) || Passing::on_the_way_to(path, &test_runs).map(|folders| {
                for folder in folders { on_the_way.entry(folder.path.clone()).or_insert(folder); }
            }).is_some()).collect()
        };
        let of_the_owners = noted(servers(&crate::session_agent::every().await));
        // What a program listens on is there only as long as that program wants it.
        let mut passing: BTreeSet<PathBuf> = of_the_owners.iter().filter(|(path, sees)| *sees == Sees::NoFile || comes_and_goes(path)).map(|(path, _)| path.clone()).collect();
        places.extend(of_the_owners);
        // Made before IBus does, as for wrangler: a desktop that is logged in to while a step runs is out of its sight too.
        if mine && home.join(".cache").is_dir() {
            use std::os::unix::fs::DirBuilderExt;
            let _ = std::fs::DirBuilder::new().mode(0o700).create(home.join(".cache/ibus"));
        }
        let more = noted(servers_in(&home, &base, &shared));
        let sockets: Vec<PathBuf> = more.iter().filter(|(_, sees)| *sees == Sees::NoFile).map(|(path, _)| path.clone()).collect();
        passing.extend(sockets.iter().cloned());
        places.extend(more);
        // Made where there is a Gradle to make it, since only a folder that is there can be hidden.
        let from_step = |key: &str| environment.get(key).map(PathBuf::from).or_else(|| variable(key));
        for folder in std::iter::once(home.join(BUILD_SERVERS)).chain(moved(BUILD_SERVERS_MOVED, from_step)) {
            if mine && folder.parent().is_some_and(Path::is_dir) { let _ = std::fs::create_dir(&folder); }
            if let Some(real) = std::fs::canonicalize(&folder).ok().filter(|real| real.is_dir() && !home.starts_with(real)) { places.push((real, Sees::Empty)); }
        }
        let mut places = outermost(places);
        self.keep_from_gits();
        let runner = runner();
        places.extend(runner.iter().map(|path| (path.clone(), Sees::ReadOnly)));
        // Worktrees the owner keeps on another disk are as much the engine's.
        let links = moved_worktrees(&base, &home);
        places.extend(links.iter().map(|(_, real)| (real.clone(), Sees::ReadOnly)));
        // Where one of these leads into a hidden folder, or out of the home, showing it would show what is hidden.
        let hidden: Vec<PathBuf> = places.iter().filter(|(_, sees)| !matches!(sees, Sees::ReadOnly)).map(|(path, _)| path.clone()).collect();
        // As the engine names it, by a path that may itself lead through a link.
        let named = |path: &Path| followed(path.strip_prefix(&self.root).map(|named| root.join(named))
            .or_else(|_| path.strip_prefix(self.root.parent().filter(|_| base != root).unwrap_or(&base)).map(|named| base.join(named)))
            .unwrap_or(path.to_path_buf()), &links);
        let sought = home.clone();
        let programs = tokio::task::spawn_blocking(move || programs(&sought, &started)).await.map_err(std::io::Error::other)?;
        // A step can make a link that leads into one by its other path, on a disk mounted twice. One that can't be looked
        // for fails the step below.
        let in_hidden = |path: &Path| crate::view_check::everywhere(path).is_ok_and(|all| all.iter().any(|at| hidden.iter().any(|h| at.starts_with(h))));
        let tree = named(step.tree);
        crate::git_writes::keep_from_gits(Vec::new(), programs.folders.iter().flat_map(|path| at_every_path(path)).collect());
        places.extend(programs.read_only(&home, &tree).into_iter().filter(|path| !in_hidden(path)).map(|path| (path, Sees::ReadOnly)));
        let mut copies = BTreeMap::new();
        for path in copied() {
            let Some(held) = read_there(&path) else { continue };
            copies.insert(path.clone(), keep_copy(&root, name, &path, &held)?);
            places.push((path, Sees::Copied));
        }
        // A disk mounted twice shows each at another path too, where it would be neither hidden nor read-only.
        let mut elsewhere = Vec::new();
        for (path, sees) in &places {
            for at in crate::view_check::everywhere(path)?.into_iter().skip(1) {
                if passing.contains(path) { passing.insert(at.clone()); }
                if lasting.contains(path) { lasting.insert(at.clone()); }
                if let Some(copy) = copies.get(path).cloned() { copies.insert(at.clone(), copy); }
                elsewhere.push((at, *sees));
            }
        }
        places.extend(elsewhere);
        // Were a folder on the way to one of these renamed and another put in its place, the next step's view would hide
        // nothing where a sign-in used to be, and the engine would run what a step wrote where its root used to be.
        let uid = unsafe { libc::geteuid() };
        let ours = |path: &&Path| std::fs::metadata(path).is_ok_and(|m| m.uid() == uid);
        // In one that is read-only none can be, and a mount of its own would make it writable.
        let read_only: BTreeSet<PathBuf> = places.iter().filter(|(_, sees)| *sees == Sees::ReadOnly).map(|(path, _)| path.clone()).collect();
        let above = |of_a_socket: bool| -> BTreeSet<PathBuf> {
            places.iter().filter(|(path, _)| passing.contains(path) == of_a_socket).flat_map(|(path, _)| path.ancestors().skip(1).take_while(ours))
                .map(Path::to_path_buf).filter(|path| !path.ancestors().any(|above| read_only.contains(above))).collect()
        };
        let (above, mut may_go) = (above(false), above(true));
        may_go.retain(|path| !above.contains(path));
        // Not only those in `may_go`: one that is gone for now can be made again by then.
        // One that a view hides or keeps read-only for itself is never removed, whoever made it again.
        let mut folders_passing: Vec<Passing> = on_the_way.into_values().filter(|folder| !above.contains(&folder.path)
            && !places.iter().any(|(at, _)| folder.path.starts_with(at) && !passing.contains(at))).collect();
        folders_passing.sort_by_key(|folder| std::cmp::Reverse(folder.path.components().count()));
        places.extend(above.into_iter().chain(may_go.iter().cloned()).map(|path| (path, Sees::Pinned)));
        // The step's own, writable again: its tree and what it was given. In the data folder each is where the engine put
        // it and no link but the owner's: a step can write its tree, its `.git` file included, and what it leaves there
        // must not choose what the next one may write.
        let logins = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"].iter().filter_map(|key| environment.get(*key)).map(PathBuf::from);
        let receipt = step.receipt.map(Receipt::make).transpose()?;
        let given = [step.tree.to_path_buf(), root.join(super::agent_github::FOLDER)].into_iter().chain(step.writable).chain(receipt.iter().map(|receipt| receipt.0.clone())).chain(logins).map(|path| (named(&path), true));
        // A commit is written in the repository's own `.git` too, wherever that is.
        for (at, sure) in given.chain(common_git_dir(&self.repository())) {
            let found = match std::fs::canonicalize(&at) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                found => found?,
            };
            let sure = sure && found == at;
            if std::iter::once(&base).chain(links.iter().map(|(_, real)| real)).any(|data| at != *data && at.starts_with(data)) {
                if at.starts_with(&views) || at == root || !sure { return Err(Error::Refused("a step's own folder is not where the engine put it")); }
                places.push((at, Sees::Writable));
                continue;
            }
            // Outside it all can be written, but for what is hidden, and what is beside a program the owner or the daemon
            // runs. Where that is a repository, a step still has to commit.
            let is_in = |folder: &Path| found.starts_with(folder);
            if hidden.iter().any(|folder| is_in(folder)) { return Err(cannot_write(&found, "it is in a folder that steps see empty, as it may hold a sign-in")); }
            if !read_only.iter().any(|folder| is_in(folder)) { continue; }
            // The folders programs are looked for in stay read-only, whatever tree they hold. A `.git` in one is no program.
            let git = found.file_name().is_some_and(|name| name == ".git");
            if !git && programs.folders.iter().chain(&runner).any(|folder| is_in(folder)) {
                return Err(cannot_write(&found, "it is in a folder this runner starts programs from"));
            }
            if !sure { return Err(cannot_write(&found, "it is beside a program this runner's PATH leads to, and is reached through a link or another worktree")); }
            places.push((found, Sees::Writable));
        }

        for key in UNSET { environment.remove(*key); }
        match free_port(step.id) {
            Some(port) => { environment.insert(CACHE_PORT.into(), port.to_string()); }
            None => tracing::warn!("no free port for the step's own sccache, so it uses the one every step does"),
        }
        environment.retain(|key, _| !crate::view_check::names_a_cloudflare_login(key));
        if environment.get("GH_TOKEN").is_some_and(|token| token != super::agent_github::NO_TOKEN) { environment.remove("GH_TOKEN"); }
        environment.insert(crate::view_check::VIEW_ENV.into(), root.parent().unwrap_or(&root).to_string_lossy().into_owned());
        super::agent_github::pin_git(environment, SIGNS_NOTHING);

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
        // One that the step was given as its own has to be there after all.
        let seen = |path: &PathBuf| places.get(&(path.components().count(), path.clone())).copied();
        may_go.retain(|path| seen(path) == Some(Sees::Pinned));
        may_go.extend(passing.into_iter().filter(|path| seen(path) == Some(Sees::Empty)));
        let plan = crate::review_shells::Plan { arguments: arguments(&places, &empty, &copies), may_go, lasting, read_only: all(&[Sees::ReadOnly, Sees::Copied]),
            hidden: all(&[Sees::Empty, Sees::EmptyShared, Sees::NoFile]).into_iter().map(|path| { let empty = !views_at.contains(&path); (path, empty) }).collect() };
        fresh(&args, &serde_json::to_vec(&plan)?, 0o600)?;
        let started = args.with_extension(crate::view_check::STARTED_FILE);
        fresh(&started, b"", 0o600)?;
        #[cfg(test)]
        if let Some(break_view) = self.seams.break_view { break_view(&args); }
        Ok(Some(AgentView { bwrap, enter, args, shells, spent: None, started, sockets, passing: folders_passing, _receipt: receipt }))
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
        let writable: Vec<PathBuf> = [super::owned_directories::SCRATCH_ENV, super::owned_directories::BUILD_ENV, "FARCOOLER_LANE_GATE_LOG_DIR"]
            .iter().filter_map(|key| environment.get(*key)).map(PathBuf::from).collect();
        // An agent's review is told no receipt path, and writes none (ov-1947).
        let receipt = (!agent_review).then(|| self.provider_path(binding));
        let review = if agent_review && self.native_agent(binding)? == farcooler_agent_hooks::Agent::Claude {
            Some(self.review_shell_text(binding)?)
        } else { None };
        let tree = self.tree(binding);
        let id = digest(&binding.effect);
        let mut view = self.agent_view(Step { id: &id, tree: &tree, writable, receipt, review }, environment).await?;
        if self.is_native_agent(binding) && let Some(view) = &mut view { view.spent = Some(self.root.join("receipts").join(format!("{id}.launch-brief"))); }
        Ok(view)
    }
}

/// Why a step doesn't start that couldn't write what it has to.
fn cannot_write(path: &Path, why: &str) -> Error {
    Error::Kept(format!("a step can't write {}: {why}. Move it, or the program's link, then try again", path.display()))
}

/// The kinds of step that run an agent, or an agent's code.
fn viewed(kind: &StageKind) -> bool { matches!(kind, StageKind::Build | StageKind::Review(_) | StageKind::Check | StageKind::Run) }

/// Keep `held` under the engine's `root` as what a view shows at `path`. One that says so already is left, as other views
/// show it; the step's `name` keeps two that write it at once apart.
fn keep_copy(root: &Path, name: &str, path: &Path, held: &[u8]) -> std::io::Result<PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    let folder = root.join(COPIES);
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&folder)?;
    let copy = folder.join(&digest(&("view-copy/v1", path))[4..20]);
    if !std::fs::read(&copy).is_ok_and(|kept| kept == held) {
        let new = copy.with_extension(name);
        fresh(&new, held, 0o400)?;
        std::fs::rename(&new, &copy)?;
    }
    Ok(copy)
}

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
