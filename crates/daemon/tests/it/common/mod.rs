//! Spawning a real `farcoolerd`, shared by the tests that need one.
//!
//! Shared rather than copied because the interesting part is not the spawn: it
//! is the tmux server the daemon starts and the rule for reaping it. A second
//! copy of that rule is one to get quietly wrong, and getting it wrong leaks a
//! tmux server per test run.

// Each test binary uses a different subset of this, and the ones it does not
// use are not dead code — they are code the other binary uses.
#![allow(dead_code)]

use farcooler_transport::Client;
use tokio::process::{ChildStdin, ChildStdout, Command};

/// A spawned daemon, and the tmux server it will have started.
///
/// `kill_on_drop` ends the daemon and nothing else. The daemon's private tmux
/// server is a separate process, on a socket named after this runtime
/// directory's install id — so the moment the directory is deleted, nothing on
/// the machine can work out what that socket was called, and the server stays
/// up until the machine is restarted. One per tmux-using test, every run.
///
/// They are not idle passengers. tmux is single-threaded per server, and the
/// crowd that accumulated this way was measured slowing `capture-pane` against
/// the real fleet from 50ms to 740ms.
///
/// The same guard `rpc_over_socket.rs`'s `Harness` already carries, for the same
/// reason; this file never got one.
pub struct DaemonChild {
    pub child: tokio::process::Child,
    pub home: std::path::PathBuf,
}

impl Drop for DaemonChild {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
        TmuxReaper::reap(&self.home, None);
    }
}

/// The tmux half of `DaemonChild`, for a test that has no daemon child to
/// hold.
///
/// A session sshd starts from a forced command is a `farcoolerd` this test
/// never spawned and cannot hold a handle to, and it starts a tmux server just
/// the same. Without this the leak is identical to the one `DaemonChild`
/// documents: one orphaned tmux server per test run, on a socket nothing can
/// name once the runtime directory is deleted.
///
/// One copy of the rule, shared by both, because "how an install id becomes a
/// socket name" is the daemon's rule and a second copy is one to get quietly
/// wrong.
pub struct TmuxReaper {
    home: std::path::PathBuf,
    tmux_tmpdir: Option<std::path::PathBuf>,
}

impl TmuxReaper {
    pub fn new(home: &std::path::Path) -> Self {
        Self { home: home.to_path_buf(), tmux_tmpdir: None }
    }

    /// For a daemon started with its own `TMUX_TMPDIR` that this process does
    /// not share: the server's socket is under `tmux_tmpdir`, not `/tmp`, and
    /// `new` would look in the wrong place and reap nothing (ov-985).
    pub fn in_tmux_dir(home: &std::path::Path, tmux_tmpdir: &std::path::Path) -> Self {
        Self { home: home.to_path_buf(), tmux_tmpdir: Some(tmux_tmpdir.to_path_buf()) }
    }

    /// Kill the tmux server belonging to this runtime directory, if it has one,
    /// and remove the pane fanout sockets it left in the temp directory.
    fn reap(home: &std::path::Path, tmux_tmpdir: Option<&std::path::Path>) {
        // Read rather than recomputed: how an install id becomes a socket name
        // is the daemon's rule, and a second copy of it here would be one to
        // get quietly wrong.
        let Ok(install) = std::fs::read_to_string(home.join("install-id")) else { return };
        let socket = format!("farcooler-{}", install.trim());
        farcooler_tmux::reap_server_in(&socket, tmux_tmpdir);
        // The fanout process a pane's pipe-pane starts holds `farcooler-pane-*.sock`
        // in the temp directory and does not always unlink it when its server dies.
        let prefix = farcooler_daemon::fanout::socket_path(&install, "")
            .file_name()
            .map(|n| n.to_string_lossy().trim_end_matches(".sock").to_string())
            .unwrap_or_default();
        if prefix.is_empty() { return; }
        // leak-exempt: this removes the daemon's own fanout sockets, it makes nothing
        if let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) {
            for entry in entries.flatten() {
                if entry.file_name().to_string_lossy().starts_with(&prefix) {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
}

impl Drop for TmuxReaper {
    fn drop(&mut self) {
        Self::reap(&self.home, self.tmux_tmpdir.as_deref());
    }
}

/// Spawn the daemon in stdio mode against a private runtime directory.
pub async fn spawn(dir: &std::path::Path) -> (DaemonChild, Client<ChildStdout, ChildStdin>) {
    spawn_with(dir, &[]).await
}

/// The same, with extra arguments — the ones a forced command in
/// `authorized_keys` would carry.
pub async fn spawn_with(
    dir: &std::path::Path,
    extra: &[&str],
) -> (DaemonChild, Client<ChildStdout, ChildStdin>) {
    spawn_command(stdio_command(dir, extra), dir).await
}

/// The same, with extra environment.
///
/// For a test that has to put its own `gh` ahead of the real one on `PATH`.
/// The daemon resolves that binary through the environment it was STARTED
/// with, and setting it in the test process would not do: the environment is
/// process-global and this suite runs in parallel, so a test that changed it
/// would change it under every other test in the binary. That is the same trap
/// `Harness` documents about `FARCOOLER_HOME`.
pub async fn spawn_with_env(
    dir: &std::path::Path,
    env: &[(&str, &str)],
) -> (DaemonChild, Client<ChildStdout, ChildStdin>) {
    let mut command = stdio_command(dir, &[]);
    for (key, value) in env {
        command.env(key, value);
    }
    spawn_command(command, dir).await
}

/// Spawn a prepared invocation and complete the handshake over its pipes.
async fn spawn_command(
    mut command: Command,
    dir: &std::path::Path,
) -> (DaemonChild, Client<ChildStdout, ChildStdin>) {
    let mut child = command
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .expect("spawn farcoolerd --stdio");

    let stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let client = Client::over(stdout, stdin, "test-client", "0.0.0")
        .await
        .expect("handshake over stdio");
    (DaemonChild { child, home: dir.to_path_buf() }, client)
}

/// The stdio invocation, before its pipes are decided.
///
/// Separate so a test can spawn one it expects to REFUSE the session and read
/// the exit status, which the handshaking helpers above cannot do.
pub fn stdio_command(dir: &std::path::Path, extra: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_farcoolerd"));
    command
        .arg("--stdio")
        .args(extra)
        .env("FARCOOLER_HOME", dir)
        // Its own config.toml, as `listening_daemon_with_env` says.
        .env("FARCOOLER_CONFIG", dir.join("config.toml"))
        // Never the real agent: the daemon stubs every launch and refuses
        // one it cannot vouch for (`agent_program`).
        .env("FARCOOLER_TEST_STUB_AGENTS", "1")
        // Deliberately noisy: if any of this reaches stdout the handshake
        // breaks, which is exactly what `stdio_transport.rs` exists to catch.
        .env("RUST_LOG", "debug");
    command
}

/// A daemon holding the socket for this runtime directory, up and accepting.
///
/// Polled rather than slept on: binding happens after the service opens and the
/// inventory is taken, which is fast on an idle machine and not on a busy one,
/// and a fixed wait would be flaky in exactly the direction that wastes an hour.
pub async fn listening_daemon(dir: &std::path::Path) -> DaemonChild {
    listening_daemon_with_env(dir, &[]).await
}

/// The same, with extra environment: a `gh` of the test's own ahead on `PATH`,
/// for the reason `spawn_with_env` gives.
pub async fn listening_daemon_with_env(dir: &std::path::Path, env: &[(&str, &str)]) -> DaemonChild {
    let mut command = Command::new(env!("CARGO_BIN_EXE_farcoolerd"));
    // This test's own config.toml unless it names one: never this Mac's,
    // whose `[agents] projector` (ov-372) or adapters a test mustn't read
    // or write.
    command.env("FARCOOLER_CONFIG", dir.join("config.toml"));
    for (key, value) in env {
        command.env(key, value);
    }
    let child = command
        .env("FARCOOLER_HOME", dir)
        .env("FARCOOLER_TEST_STUB_AGENTS", "1")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .expect("spawn farcoolerd");
    let daemon = DaemonChild { child, home: dir.to_path_buf() };

    let socket = dir.join("farcoolerd.sock");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while std::time::Instant::now() < deadline {
        if tokio::net::UnixStream::connect(&socket).await.is_ok() {
            return daemon;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("no daemon ever accepted on {}", socket.display());
}

/// Re-runs the named test as a person: in its own tmux server, detached from
/// any agent ancestor, so the caller-seat guard sees a person at a terminal.
///
/// Returns `false` inside the child (the test body then runs), `true` once the
/// child has passed. The status file appears only by rename, whole: a bare
/// `> status` creates it empty before printf writes, and a slow runner reads ""
/// (ov-1036). No authority override or stub switch.
///
/// The child reports plenty of free disk: its builds are tiny, and a real runner
/// holds a build under 71 GB free, which a landing check on this Mac can reach
/// (ov-1508). It reports no processes of its own too, so its steps don't wait on
/// how busy this machine is (ov-1501).
pub async fn as_a_person(prefix: &str, name: &str, wait: std::time::Duration) -> bool {
    if std::env::var_os("FARCOOLER_WORKFLOW_PERSON_CHILD").is_some() { return false; }
    let dir = farcooler_core::scratch::short(prefix);
    let socket = dir.path().join("t.sock");
    struct Reap(std::path::PathBuf);
    impl Drop for Reap { fn drop(&mut self) { farcooler_tmux::reap_server(&self.0.to_string_lossy()); } }
    let _reap = Reap(socket.clone());
    let (log, status) = (dir.path().join("output"), dir.path().join("status"));
    let quote = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
    let command = format!("FARCOOLER_WORKFLOW_PERSON_CHILD=1 FARCOOLER_TEST_BUILD_FREE_BYTES={} FARCOOLER_TEST_PROCESS_COUNT=0 {} --exact {} --nocapture > {} 2>&1; code=$?; printf '%s' \"$code\" > {status}.tmp && mv {status}.tmp {status}",
        u64::MAX, quote(&std::env::current_exe().unwrap().to_string_lossy()), quote(name), quote(&log.to_string_lossy()), status = quote(&status.to_string_lossy()));
    let out = Command::new("tmux").args(["-S", &socket.to_string_lossy(), "-f", "/dev/null", "new-session", "-d", "-s", "person", "/bin/sh", "-c", &command]).output().await.unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    tokio::time::timeout(wait, async { while !status.exists() { tokio::time::sleep(std::time::Duration::from_millis(20)).await; } }).await.unwrap();
    let output = std::fs::read_to_string(log).unwrap();
    println!("{output}");
    assert_eq!(std::fs::read_to_string(status).unwrap(), "0", "{output}");
    true
}

/// Poll an asynchronous condition until it succeeds or the deadline expires.
pub async fn wait_until(deadline: tokio::time::Instant, interval: std::time::Duration,
    mut condition: impl AsyncFnMut() -> bool) -> bool {
    loop {
        if condition().await { return true; }
        if tokio::time::Instant::now() >= deadline { return false; }
        tokio::time::sleep_until((tokio::time::Instant::now() + interval).min(deadline)).await;
    }
}

/// `link`'s reply to `request`, asked again while it is an earlier read's: a `workflow.get` over half a second is
/// answered with the last one, which says its `age_ms` (ov-2162), so on a slow machine a test that just wrote would
/// check the board from before (ov-2215). Any other reply comes back at once.
pub async fn call_fresh(
    link: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
    request: farcooler_protocol::v1::Request,
) -> Result<farcooler_protocol::v1::Result, farcooler_transport::ClientError> {
    use farcooler_protocol::v1::result::Value;
    tokio::time::timeout(std::time::Duration::from_secs(60), async {
        loop {
            let reply = link.call(request.clone()).await?;
            let earlier = matches!(&reply.value, Some(Value::WorkflowReply(workflow))
                if serde_json::from_str::<serde_json::Value>(&workflow.json).unwrap().get("age_ms").is_some());
            if !earlier { return Ok(reply); }
        }
    }).await.expect("a new read of the workflow")
}
