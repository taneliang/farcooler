//! A remote runner is reached over plain SSH, with no tunnel in the way
//! (ov-1537).
//!
//! `farcooler runner pipe` was the Tailcat tunnel as an `ssh` `ProxyCommand`.
//! It is gone, so what is left to show is that everything which could have gone
//! through it reaches a real runner from an ordinary `Host` block: a real
//! unprivileged sshd, a real `farcoolerd` behind it, and the real CLI.
//!
//! The callers, one step each below:
//!
//! - `farcooler --runner`, the request and response path (`remote::connect`);
//! - `farcooler --runner`, the streaming path (`remote::exec`), which runs the
//!   runner's own CLI;
//! - plain `ssh` and `git`, which is also how an editor reaches a runner.
//!
//! And `runner install` onto a runner with nothing on it (ov-1557), with what
//! reaches that runner the way the installer does: `runner status`, `runner
//! probe`, `push --runner`, `runner claim` and `sign-registration`.
//!
//! This CLI is built with no tunnel in it at all, and `ssh` is the system's.
//! The one thing added is a stand-in `ssh` on `PATH` that logs its arguments
//! and passes `-F`, so the test's config is read in place of the developer's
//! `~/.ssh/config`.
//!
//! A missing sshd fails the test rather than skipping it.

use std::os::unix::fs::PermissionsExt as _;
use std::os::unix::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

const CLI: &str = env!("CARGO_BIN_EXE_farcooler");

/// The daemon built beside the CLI under test.
fn daemon_binary() -> PathBuf {
    if let Some(named) = std::env::var_os("FARCOOLERD_BIN") {
        return named.into();
    }
    let beside = Path::new(CLI).with_file_name("farcoolerd");
    assert!(
        beside.is_file(),
        "no {} to be the runner; build it first (cargo build -p farcooler-daemon --bins)",
        beside.display()
    );
    beside
}

/// Starts the runner's daemon (`$1`) and sshd (`$2`, config `$3`, log `$4`),
/// and holds both for as long as stdin stays open. Only the test holds the
/// other end, so it closes when `Runner` drops and also when the test process
/// dies without running a destructor. Both are ended by their own pids, never
/// by a pattern: this machine runs the developer's sshd and daemon too.
const OWNER: &str = r#"
daemon=
if [ -n "$1" ]; then
  "$1" </dev/null >/dev/null 2>&1 &
  daemon=$!
fi
"$2" -D -f "$3" -E "$4" </dev/null >/dev/null 2>&1 &
sshd=$!
read -r _
kill -TERM $daemon "$sshd" 2>/dev/null
wait $daemon "$sshd" 2>/dev/null
"#;

/// One runner, and what this computer needs to reach it.
struct Runner {
    owner: Option<Child>,
    /// The runner's `FARCOOLER_HOME`.
    runtime: PathBuf,
    /// This computer's `ssh` stand-in directory, its log, and its config.
    shim: PathBuf,
    ssh_log: PathBuf,
    config: PathBuf,
    /// What the runner's own CLI was run with, over ssh.
    remote_cli_log: PathBuf,
    sshd_log: PathBuf,
    root: tempfile::TempDir,
}

impl Drop for Runner {
    fn drop(&mut self) {
        if let Some(mut owner) = self.owner.take() {
            drop(owner.stdin.take());
            let _ = owner.wait();
        }
        // A bare runner's daemon was started over ssh, not by the owner. Ask
        // it to stop; one nobody asks leaves 5 s after its last connection.
        let socket = self.runtime.join("farcoolerd.sock");
        if std::os::unix::net::UnixStream::connect(&socket).is_ok() {
            let _ = self.on_the_runner(&["daemon", "stop"]);
        }
        // The daemon's private tmux server outlives it, and only the install
        // id in this directory names its socket.
        if let Ok(install) = std::fs::read_to_string(self.runtime.join("install-id")) {
            farcooler_tmux::reap_server_in(&format!("farcooler-{}", install.trim()), None);
        }
    }
}

fn write(path: &Path, text: &str, mode: u32) {
    std::fs::write(path, text).unwrap_or_else(|e| panic!("write {}: {e}", path.display()));
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
}

fn keygen(path: &Path) -> String {
    let ok = Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "", "-C", "test", "-f"])
        .arg(path)
        .status()
        .expect("run ssh-keygen")
        .success();
    assert!(ok, "ssh-keygen did not write {}", path.display());
    std::fs::read_to_string(path.with_extension("pub")).expect("the public key").trim().to_string()
}

/// What is on the runner before a test touches it.
#[derive(Clone, Copy, PartialEq)]
enum Starts {
    /// What `runner install` leaves, with its daemon running.
    Installed,
    /// Nothing of Far Cooler. It answers as a Linux host with systemd.
    Bare,
}

/// The programs a bare runner finds ahead of this computer's own. They make it
/// a Linux host wherever the test runs, and keep `runner install` away from
/// this computer's service manager: on a Mac it would load a real launch agent
/// into the developer's session. Each service call is logged.
fn linux_stand_ins(root: &Path) {
    let bin = root.join("remote-bin");
    std::fs::create_dir_all(&bin).expect("a scratch directory");
    let log = root.join("services.log");
    let stand_in = |name: &str, body: String| write(&bin.join(name), &format!("#!/bin/sh\n{body}\n"), 0o755);
    stand_in("uname", "case \"$1\" in -s) echo Linux ;; -m) echo x86_64 ;; -r) echo 6.8.0-test ;; esac".into());
    stand_in(
        "systemctl",
        format!("echo \"systemctl $*\" >> '{}'\n[ \"$2\" != is-active ] || echo active", log.display()),
    );
    stand_in(
        "loginctl",
        format!("echo \"loginctl $*\" >> '{}'\n[ \"$1\" != show-user ] || echo yes", log.display()),
    );
    stand_in("launchctl", format!("echo \"launchctl $*\" >> '{}'\nexit 1", log.display()));
    // The runner's sshd host key is the test sshd's, not this computer's, so
    // the installer sees two machines.
    stand_in(
        "cat",
        format!(
            "[ \"$1\" != /etc/ssh/ssh_host_ed25519_key.pub ] || exec /bin/cat '{}'\nexec /bin/cat \"$@\"",
            root.join("host.pub").display()
        ),
    );
    let tmux = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .find(|dir| dir.join("tmux").is_file())
        .expect("no tmux on PATH, so nothing was tested");
    write(
        &root.join("remote-shell"),
        &format!(
            "#!/bin/sh\nPATH='{}':/usr/bin:/bin:/usr/sbin:/sbin:'{}'\nexport PATH\nexec /bin/sh -c \"$SSH_ORIGINAL_COMMAND\"\n",
            bin.display(),
            tmux.display()
        ),
        0o755,
    );
}

fn start(starts: Starts) -> Runner {
    let sshd = Path::new("/usr/sbin/sshd");
    assert!(sshd.exists(), "no {} here, so nothing was tested", sshd.display());

    let root = tempfile::tempdir().expect("tempdir");
    let at = |name: &str| root.path().join(name);
    for dir in ["rt", "home/.local/bin", "shim"] {
        std::fs::create_dir_all(at(dir)).expect("a scratch directory");
    }
    let host_key = keygen(&at("host"));
    let device_key = keygen(&at("device"));
    let remote_cli_log = at("remote-cli.log");

    // What `runner install` leaves on a runner: both binaries in
    // `~/.local/bin`, under this channel's names. The CLI's stand-in says what
    // it was run with.
    if starts == Starts::Installed {
        let bin = at("home/.local/bin");
        let channel = farcooler_protocol::CHANNEL;
        std::os::unix::fs::symlink(daemon_binary(), bin.join(channel.daemon_binary_name())).expect("link the daemon");
        write(
            &bin.join(channel.cli_binary_name()),
            &format!("#!/bin/sh\necho \"$*\" >> '{}'\nexec '{CLI}' \"$@\"\n", remote_cli_log.display()),
            0o755,
        );
    }

    // A plain key: the line an owner's computer holds. `environment=` is how
    // the session gets a scratch home, so `~` on the runner is never this
    // developer's.
    let mut options = format!(
        "environment=\"HOME={}\",environment=\"FARCOOLER_HOME={}\",environment=\"FARCOOLER_TEST_STUB_AGENTS=1\"",
        at("home").display(),
        at("rt").display(),
    );
    if let Ok(tmux) = std::env::var("TMUX_TMPDIR") {
        options.push_str(&format!(",environment=\"TMUX_TMPDIR={tmux}\""));
    }
    write(&at("authorized_keys"), &format!("{options} {device_key}\n"), 0o600);

    let port = {
        let free = std::net::TcpListener::bind("127.0.0.1:0").expect("a free port");
        free.local_addr().expect("its address").port()
    };
    let forced = match starts {
        Starts::Installed => String::new(),
        Starts::Bare => {
            linux_stand_ins(root.path());
            format!("ForceCommand {}\n", at("remote-shell").display())
        }
    };
    write(
        &at("sshd_config"),
        &format!(
            "Port {port}\nListenAddress 127.0.0.1\nHostKey {}\nAuthorizedKeysFile {}\nPidFile {}\n\
             StrictModes no\nUsePAM no\nPermitUserEnvironment yes\nPasswordAuthentication no\n\
             KbdInteractiveAuthentication no\nLogLevel DEBUG1\n{forced}",
            at("host").display(),
            at("authorized_keys").display(),
            at("sshd.pid").display(),
        ),
        0o600,
    );

    // The whole of how this computer reaches the runner: an address, a port, a
    // user, a key and a pinned host key. No `ProxyCommand`.
    let user = {
        let out = Command::new("id").arg("-un").output().expect("id -un");
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    write(&at("known_hosts"), &format!("[127.0.0.1]:{port} {host_key}\n"), 0o600);
    write(
        &at("ssh_config"),
        &format!(
            "Host fc-box\n  HostName 127.0.0.1\n  Port {port}\n  User {user}\n  IdentityFile {}\n  \
             IdentitiesOnly yes\n  UserKnownHostsFile {}\n  GlobalKnownHostsFile /dev/null\n  \
             StrictHostKeyChecking yes\n",
            at("device").display(),
            at("known_hosts").display(),
        ),
        0o600,
    );
    let ssh_log = at("ssh.log");
    write(
        &at("shim/ssh"),
        &format!(
            "#!/bin/sh\necho \"$*\" >> '{}'\nexec /usr/bin/ssh -F '{}' \"$@\"\n",
            ssh_log.display(),
            at("ssh_config").display()
        ),
        0o755,
    );

    let owner = Command::new("/bin/sh")
        .args(["-c", OWNER, "runner-owner"])
        .arg(if starts == Starts::Installed { daemon_binary() } else { PathBuf::new() })
        .arg(sshd)
        .arg(at("sshd_config"))
        .arg(at("sshd.log"))
        .env("HOME", at("home"))
        .env("FARCOOLER_HOME", at("rt"))
        .env("FARCOOLER_CONFIG", at("rt/config.toml"))
        .env("FARCOOLER_TEST_STUB_AGENTS", "1")
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("start the runner's owner");

    let runner = Runner {
        owner: Some(owner),
        runtime: at("rt"),
        shim: at("shim"),
        ssh_log,
        config: at("ssh_config"),
        remote_cli_log,
        sshd_log: at("sshd.log"),
        root,
    };
    let socket = runner.runtime.join("farcoolerd.sock");
    let deadline = Instant::now() + Duration::from_secs(60);
    while (starts == Starts::Installed && std::os::unix::net::UnixStream::connect(&socket).is_err())
        || std::net::TcpStream::connect(("127.0.0.1", port)).is_err()
    {
        assert!(Instant::now() < deadline, "the runner never came up: {}", runner.sshd_said());
        std::thread::sleep(Duration::from_millis(50));
    }
    runner
}

impl Runner {
    fn sshd_said(&self) -> String {
        let log = std::fs::read_to_string(&self.sshd_log).unwrap_or_default();
        let lines: Vec<&str> = log.lines().collect();
        lines[lines.len().saturating_sub(15)..].join("\n")
    }

    /// This computer's environment: its own empty Far Cooler home, which must
    /// not be what answers, and the logging `ssh`.
    fn here(&self, program: &str) -> Command {
        // Long, so the CLI finds no room for a multiplexing socket under it and
        // leaves no master behind. The Far Cooler home is beside it, because a
        // daemon's socket path has to stay short.
        let home = self.root.path().join("this-computers-home-is-too-long-a-path-for-a-control-socket");
        let fc = self.root.path().join("here");
        for dir in [&home, &fc] {
            std::fs::create_dir_all(dir).expect("this computer's homes");
        }
        let path = format!("{}:{}", self.shim.display(), std::env::var("PATH").unwrap_or_default());
        let mut command = Command::new(program);
        command
            .env("PATH", path)
            .env("HOME", &home)
            .env("FARCOOLER_HOME", &fc)
            .env("FARCOOLER_CONFIG", home.join("config.toml"))
            // No daemon of this computer's may start and answer instead.
            .env("FARCOOLERD_BIN", home.join("no-daemon-here"))
            .env_remove("SSH_AUTH_SOCK")
            .stdin(Stdio::null());
        command
    }

    fn farcooler(&self, args: &[&str]) -> Output {
        self.here(CLI).args(["--runner", "fc-box"]).args(args).output().expect("run farcooler")
    }

    /// Ask the runner's daemon on its own socket, without ssh.
    fn on_the_runner(&self, args: &[&str]) -> Output {
        Command::new(CLI)
            .env("FARCOOLER_HOME", &self.runtime)
            .env("FARCOOLER_CONFIG", self.runtime.join("config.toml"))
            .env("FARCOOLER_TEST_STUB_AGENTS", "1")
            .env("FARCOOLERD_BIN", self.root.path().join("no-second-daemon"))
            .args(args)
            .output()
            .expect("run farcooler on the runner")
    }

    fn ssh_ran(&self) -> Vec<String> {
        std::fs::read_to_string(&self.ssh_log).unwrap_or_default().lines().map(str::to_string).collect()
    }
}

fn said(out: &Output) -> String {
    format!("stdout: {}\nstderr: {}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr))
}

#[test]
fn every_caller_reaches_a_real_runner_over_plain_ssh() {
    let runner = start(Starts::Installed);

    // The request and response path. A root added from here is in the runner's
    // own daemon, so it was that daemon that answered.
    let repos = runner.root.path().join("added-from-the-other-computer");
    std::fs::create_dir(&repos).expect("a directory on the runner");
    let added = runner.farcooler(&["root", "add", repos.to_str().expect("a utf-8 path")]);
    assert!(added.status.success(), "{}\nsshd: {}", said(&added), runner.sshd_said());
    let listed = String::from_utf8_lossy(&runner.on_the_runner(&["root", "list"]).stdout).into_owned();
    assert!(listed.contains("added-from-the-other-computer"), "the runner has no such root: {listed}");

    let status = runner.farcooler(&["--json", "status"]);
    assert!(status.status.success(), "{}", said(&status));
    let json: serde_json::Value = serde_json::from_slice(&status.stdout).expect("status as JSON");
    assert!(json.is_object(), "{json}");

    // One ssh per connection, and it is the connection: nothing asks ssh how it
    // would get there, because there is one way.
    let ran = runner.ssh_ran();
    assert_eq!(ran.len(), 2, "two commands ran ssh {} times: {ran:#?}", ran.len());
    for line in &ran {
        assert!(line.contains(" -- fc-box ") && line.ends_with("--stdio"), "{line}");
        assert!(line.contains("ServerAliveInterval=15"), "{line}");
    }

    // The streaming path runs the runner's own CLI, which asks the runner's
    // daemon and answers here with its words and its exit status. All three
    // commands that take it.
    for args in [
        &["terminal", "read", "ffffffff", "--lines", "5"][..],
        &["terminal", "screen", "ffffffff"],
        &["terminal", "stream", "ffffffff"],
    ] {
        let read = runner.farcooler(args);
        let ran_there = std::fs::read_to_string(&runner.remote_cli_log).unwrap_or_default();
        assert!(
            ran_there.lines().any(|l| l == args.join(" ")),
            "the runner's CLI never ran {args:?}: {ran_there:?}\n{}",
            said(&read)
        );
        assert!(!read.status.success(), "a terminal that does not exist was read: {}", said(&read));
        let asked_there = runner.on_the_runner(args);
        assert_eq!(read.status.code(), asked_there.status.code(), "{}", said(&read));
        assert_eq!(read.stdout, asked_there.stdout, "{}", said(&read));
        // The last line is the refusal itself. Either side may log above it.
        let last = |out: &Output| String::from_utf8_lossy(&out.stderr).trim().lines().last().unwrap_or_default().to_string();
        assert!(last(&asked_there).starts_with("error: "), "{}", said(&asked_there));
        assert_eq!(last(&read), last(&asked_there), "over ssh: {}\non the runner: {}", said(&read), said(&asked_there));
    }

    // Plain ssh, and git over it: what an editor or a person's own tools do.
    let there = runner.here("ssh").args(["fc-box", "echo reached"]).output().expect("run ssh");
    assert_eq!(String::from_utf8_lossy(&there.stdout).trim(), "reached", "{}", said(&there));

    let repo = runner.root.path().join("repo.git");
    let made = Command::new("git").args(["init", "-q", "--bare"]).arg(&repo).status().expect("git init");
    assert!(made.success());
    let cloned = runner.root.path().join("clone");
    let clone = runner
        .here("git")
        .env("GIT_SSH_COMMAND", format!("'{}'", runner.shim.join("ssh").display()))
        .args(["clone", "-q", &format!("fc-box:{}", repo.display())])
        .arg(&cloned)
        .output()
        .expect("git clone");
    assert!(clone.status.success(), "{}", said(&clone));

    // And the block that did all of it names no program to carry the bytes.
    let resolved = runner.here("ssh").args(["-G", "fc-box"]).output().expect("ssh -G");
    let resolved = String::from_utf8_lossy(&resolved.stdout).to_lowercase();
    assert!(resolved.contains("hostname 127.0.0.1"), "{resolved}");
    assert!(
        !resolved.lines().any(|l| l.starts_with("proxycommand ")),
        "{} has a ProxyCommand: {resolved}",
        runner.config.display()
    );
}

/// `runner install` puts a working runner on a host that has none, over plain
/// ssh, and what talks to that runner the installer's way then does.
#[test]
fn runner_install_puts_a_working_runner_on_a_bare_host_over_plain_ssh() {
    let runner = start(Starts::Bare);
    let root = runner.root.path();
    let channel = farcooler_protocol::CHANNEL;
    let bin = root.join("home/.local/bin");

    // What a build leaves for `--from`, under cargo's names. The two stand-ins
    // hold every byte value, so an upload that isn't binary safe shows.
    let dist = root.join("dist");
    std::fs::create_dir(&dist).expect("a dist directory");
    std::os::unix::fs::symlink(daemon_binary(), dist.join("farcoolerd")).expect("link the daemon");
    std::os::unix::fs::symlink(CLI, dist.join("farcooler")).expect("link the CLI");
    let every_byte: Vec<u8> = (0..=u8::MAX).cycle().take(70_000).collect();
    for name in ["farcooler-tunnel", "farcooler-lfs-filter"] {
        std::fs::write(dist.join(name), &every_byte).expect("a stand-in binary");
    }

    let install = || {
        let from = dist.to_str().expect("a utf-8 path");
        runner.here(CLI).args(["runner", "install", "fc-box", "--from", from]).output().expect("run farcooler")
    };
    let installed = install();
    assert!(installed.status.success(), "{}\nsshd: {}", said(&installed), runner.sshd_said());
    let told = String::from_utf8_lossy(&installed.stdout).into_owned();
    assert!(told.contains("Installed on fc-box."), "{told}");
    assert!(told.contains("A systemd user service keeps it running."), "{told}");

    // Each file arrived whole, under this channel's name, and can be run.
    for (sent, name) in [
        ("farcoolerd", channel.daemon_binary_name()),
        ("farcooler", channel.cli_binary_name()),
        ("farcooler-tunnel", channel.tunnel_binary_name()),
        ("farcooler-lfs-filter", "farcooler-lfs-filter"),
    ] {
        let there = bin.join(name);
        let bytes = std::fs::read(&there).unwrap_or_else(|e| panic!("{name} is not on the runner: {e}\n{told}"));
        assert!(bytes == std::fs::read(dist.join(sent)).expect("what was sent"), "{name} differs from {sent}");
        let mode = std::fs::metadata(&there).expect("its metadata").permissions().mode();
        assert_eq!(mode & 0o111, 0o111, "{name} cannot be run: {mode:o}");
        assert!(!bin.join(format!("{name}.new")).exists(), "{name}.new was left behind");
    }

    // The service was written and started.
    let unit = format!("{}.service", channel.cli_binary_name());
    let written = std::fs::read_to_string(root.join("home/.config/systemd/user").join(&unit)).expect("the unit");
    assert!(written.contains(&format!("ExecStart=%h/.local/bin/{}", channel.daemon_binary_name())), "{written}");
    let services = std::fs::read_to_string(root.join("services.log")).unwrap_or_default();
    for call in [
        "loginctl enable-linger".to_string(),
        "systemctl --user daemon-reload".to_string(),
        format!("systemctl --user enable {unit}"),
        format!("systemctl --user restart {unit}"),
    ] {
        assert!(services.lines().any(|l| l.starts_with(&call)), "no `{call}`: {services}");
    }

    // The first-key code is shown here, and the CLI just installed kept its
    // hash there. A computer with no sshd host keys can't tell itself from the
    // runner, so it makes none.
    let kept = runner.runtime.join(farcooler_daemon::first_key::FILE);
    if farcooler_daemon::step_up::host_pins(Path::new("/etc/ssh")).is_empty() {
        assert!(told.contains("No first-key code was made: couldn't read the host keys"), "{told}");
    } else {
        let code = told
            .lines()
            .map(str::trim)
            .find(|l| farcooler_daemon::first_key::normalized(l).is_some())
            .unwrap_or_else(|| panic!("no first-key code was shown: {told}"));
        let hash = std::fs::read_to_string(&kept).unwrap_or_else(|e| panic!("no hash was kept: {e}\n{told}"));
        assert_eq!(hash.trim(), farcooler_daemon::first_key::hash_of(code));
    }

    // The installed daemon answers over ssh.
    let status = runner.farcooler(&["--json", "status"]);
    assert!(status.status.success(), "{}\nsshd: {}", said(&status), runner.sshd_said());
    serde_json::from_slice::<serde_json::Value>(&status.stdout).expect("status as JSON");

    // `runner status` and `runner probe` read it back.
    let status = runner.here(CLI).args(["runner", "status", "fc-box"]).output().expect("run farcooler");
    assert!(status.status.success(), "{}", said(&status));
    let report = String::from_utf8_lossy(&status.stdout).into_owned();
    let field = |key: &str| {
        let line = report.lines().find_map(|l| l.trim().strip_prefix(key));
        line.unwrap_or_else(|| panic!("no {key}: {report}")).trim().to_string()
    };
    assert_ne!(field("daemon "), "none", "{report}");
    assert_ne!(field("cli "), "none", "{report}");
    assert_eq!(field("service "), "active", "{report}");

    let probe = || {
        let out = runner.here(CLI).args(["--json", "runner", "probe", "fc-box"]).output().expect("run farcooler");
        assert!(out.status.success(), "{}", said(&out));
        serde_json::from_slice::<serde_json::Value>(&out.stdout).expect("the probe as JSON")
    };
    let found = probe();
    assert_eq!(found["platform"], "linux", "{found}");
    assert_eq!(found["persistence"], "systemd", "{found}");
    assert!(found["installedDaemon"].is_string() && found["installedCli"].is_string(), "{found}");
    assert_eq!(found["paired"], false, "{found}");

    // `push --runner`: the token goes down ssh's stdin, never in its arguments.
    // The relay is a port nothing listens on.
    let mut pair = runner
        .here(CLI)
        .args(["--runner", "fc-box", "push", "pair", "--relay", "http://127.0.0.1:9"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("run farcooler");
    std::io::Write::write_all(&mut pair.stdin.take().expect("its stdin"), b"a-secret-token\n").expect("the token");
    let pair = pair.wait_with_output().expect("push pair");
    assert!(pair.status.success(), "{}", said(&pair));
    assert!(!runner.ssh_ran().iter().any(|l| l.contains("a-secret-token")), "the token was an argument");
    assert_eq!(probe()["paired"], true);
    let push = |what: &str| {
        let out = runner.farcooler(&["push", what]);
        assert!(out.status.success(), "push {what}: {}", said(&out));
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    assert!(push("status").contains("paired · relay http://127.0.0.1:9"));
    assert!(push("forget").contains("forgotten"));
    assert!(push("status").contains("not paired"));

    // `runner claim` and `sign-registration` sign on the runner.
    for verb in ["sign-registration", "claim"] {
        let args = ["runner", verb, "--account", "user_01", "--team", "7f3e", "--relay", "http://127.0.0.1:9"];
        let proof = runner.farcooler(&args);
        assert!(proof.status.success(), "{verb}: {}", said(&proof));
        let json: serde_json::Value = serde_json::from_slice(&proof.stdout).expect("a proof as JSON");
        assert!(json.is_object(), "{json}");
    }

    // Installing again, now over a daemon that answers, keeps the one code.
    let again = install();
    assert!(again.status.success(), "{}\nsshd: {}", said(&again), runner.sshd_said());
    let told = String::from_utf8_lossy(&again.stdout);
    assert!(told.contains("Installed on fc-box."), "{told}");
    if kept.exists() {
        assert!(told.contains("A first-key code was already made"), "{told}");
    }

    let services = std::fs::read_to_string(root.join("services.log")).unwrap_or_default();
    assert!(!services.contains("launchctl"), "a Linux runner was given launchd: {services}");
}

/// The pipe and the six commands that only kept its files are gone, rather
/// than left to fail on a tunnel nobody can open.
#[test]
fn the_tunnel_commands_are_gone() {
    let help = Command::new(CLI).args(["runner", "--help"]).output().expect("help");
    let help = String::from_utf8_lossy(&help.stdout);
    assert!(help.contains("install"), "this is not `runner`'s help: {help}");

    for command in
        ["pipe", "mint-node-key", "store-node-key", "store-runners", "forget-runners", "pinned-key", "known-host"]
    {
        let out = Command::new(CLI)
            .args(["runner", command, "--help"])
            .output()
            .expect("run farcooler");
        assert!(!out.status.success(), "`runner {command}` is still a command");
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(stderr.contains("unrecognized subcommand"), "{command}: {stderr}");
        assert!(!help.lines().any(|l| l.trim_start().starts_with(command)), "{help}");
    }
}
