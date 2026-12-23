//! ov-1701: once `runner retire` or `runner move --begin` marks a runtime directory, no command, service or ssh
//! session starts a daemon on it, and each says why. `--undo` and `--cancel` let one start again.
//!
//! The real CLI and daemon on a scratch home, which has no service: `runner_retire_tests.rs` covers those commands,
//! and `scripts/linux-runner-systemd-test.sh` runs them on real systemd. Every daemon here is this test's own child.

use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

struct Runner { _dir: farcooler_core::scratch::Scratch, home: PathBuf, daemon: Option<Child> }

fn daemon_binary() -> PathBuf {
    if let Some(named) = std::env::var_os("FARCOOLERD_BIN") { return named.into(); }
    let beside = Path::new(env!("CARGO_BIN_EXE_farcooler")).with_file_name("farcoolerd");
    if beside.is_file() { beside } else { farcooler_protocol::CHANNEL.daemon_binary_name().into() }
}

fn exits(child: &mut Child) -> Option<std::process::ExitStatus> {
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait().unwrap() { return Some(status); }
        std::thread::sleep(Duration::from_millis(50));
    }
    None
}

impl Runner {
    fn new() -> Self {
        let dir = farcooler_core::scratch::short("fcr");
        Runner { home: dir.path().canonicalize().unwrap().join("h"), _dir: dir, daemon: None }
    }

    fn command(&self, program: &Path, args: &[&str]) -> Command {
        let mut command = Command::new(program);
        command.args(args).env("FARCOOLER_HOME", &self.home).env("FARCOOLER_CONFIG", self.home.with_file_name("config.toml"))
            .env("FARCOOLER_TEST_STUB_AGENTS", "1")
            // What the CLI would start: something that leaves a trace, and nothing running.
            .env("FARCOOLERD_BIN", self.home.with_file_name("tripwire")).stdin(Stdio::null());
        command
    }

    fn cli(&self, args: &[&str]) -> Output {
        self.command(Path::new(env!("CARGO_BIN_EXE_farcooler")), args).output().expect("run farcooler")
    }

    /// Run `args`, which has to succeed, and answer what it printed.
    fn ok(&self, args: &[&str]) -> String {
        let out = self.cli(args);
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap()
    }

    fn start(&mut self) {
        let mut child = self.command(&daemon_binary(), &[]).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let deadline = Instant::now() + Duration::from_secs(60);
        while UnixStream::connect(self.home.join("farcoolerd.sock")).is_err() {
            assert!(child.try_wait().unwrap().is_none(), "the daemon exited instead of starting");
            assert!(Instant::now() < deadline, "the daemon never answered");
            std::thread::sleep(Duration::from_millis(50));
        }
        self.daemon = Some(child);
    }

    fn stopped(&mut self) {
        let mut child = self.daemon.take().unwrap();
        let status = exits(&mut child);
        let _ = child.kill();
        let _ = child.wait();
        // Zero, or launchd and systemd would start it again.
        assert_eq!(status.and_then(|s| s.code()), Some(0), "the daemon was not stopped");
    }

    /// Nothing starts a daemon, and each way of asking for one says `why`.
    fn starts_nothing(&self, why: &str) {
        let out = self.cli(&["status"]);
        let said = String::from_utf8_lossy(&out.stderr);
        assert!(!out.status.success() && said.contains(why), "status: {said}");
        assert!(!self.home.with_file_name("tripped").exists(), "the CLI started a daemon");
        // The service manager, and sshd.
        for (args, code) in [(&[][..], 0), (&["--stdio"][..], 1)] {
            let mut child = self.command(&daemon_binary(), args).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().unwrap();
            let status = exits(&mut child);
            let _ = child.kill();
            let out = child.wait_with_output().unwrap();
            assert_eq!(status.and_then(|s| s.code()), Some(code), "farcoolerd {args:?} went on running");
            if code != 0 { assert!(String::from_utf8_lossy(&out.stderr).contains(why), "farcoolerd {args:?}: {out:?}"); }
        }
        assert!(UnixStream::connect(self.home.join("farcoolerd.sock")).is_err());
    }
}

impl Drop for Runner {
    fn drop(&mut self) {
        if let Some(mut child) = self.daemon.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Ok(install) = std::fs::read_to_string(self.home.join("install-id")) {
            farcooler_tmux::reap_server(&format!("farcooler-{}", install.trim()));
        }
    }
}

#[test]
fn a_retired_or_moving_runner_is_started_by_nothing_until_it_is_undone() {
    use std::os::unix::fs::PermissionsExt;
    let mut runner = Runner::new();
    let tripwire = runner.home.with_file_name("tripwire");
    std::fs::write(&tripwire, format!("#!/bin/sh\n: > '{}'\n", runner.home.with_file_name("tripped").display())).unwrap();
    std::fs::set_permissions(&tripwire, std::fs::Permissions::from_mode(0o755)).unwrap();

    let nothing = runner.cli(&["runner", "retire"]);
    assert!(String::from_utf8_lossy(&nothing.stderr).contains("has no farcooler.db"), "{nothing:?}");

    runner.start();
    assert!(runner.ok(&["runner", "retire"]).contains("runner retire --undo"));
    runner.stopped();
    runner.starts_nothing("This runner is retired");
    runner.ok(&["runner", "retire"]);
    runner.ok(&["runner", "retire", "--undo"]);

    runner.start();
    runner.ok(&["status"]);
    runner.ok(&["runner", "move", "--begin"]);
    runner.stopped();
    runner.starts_nothing("Another runner is being moved here");
    // A refused move leaves it that way.
    let refused = runner.cli(&["runner", "move", "--from-root", runner.home.to_str().unwrap()]);
    assert!(!refused.status.success());
    runner.starts_nothing("Another runner is being moved here");
    assert!(runner.ok(&["--json", "runner", "move", "--cancel"]).contains("cancelled"));
    runner.start();
    runner.ok(&["status"]);
}
