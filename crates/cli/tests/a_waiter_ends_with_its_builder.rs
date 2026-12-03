//! ov-1608: a builder's mailbox waiter ends with the builder, so the step
//! finishes. Claude runs `farcooler hook wait` through `/bin/sh -c` outside
//! its own process group, so when the builder exits the hold can't signal it
//! and waits for it. The waiter looked for its session by asking whether
//! claude's pid still existed, and a claude the hold hasn't reaped yet still
//! does, as a zombie; the hold reaps it only once nothing it started is left.
//! Each waited for the other, and on Dec 3 two steps sat "Waiting for
//! processes left by the agent to exit" for over an hour.
//!
//! Here the real `farcoolerd` hold runs an agent that starts the real waiter
//! as claude does, in a session of its own, then exits while the waiter is
//! blocked. The hold must exit.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use farcooler_agent_hooks::mailbox::{Mailbox, pid_alive};

const SESSION: &str = "1608c0de-31c6-4c8e-9704-b2d582039d04";

/// The daemon built beside the CLI under test.
fn daemon_binary() -> PathBuf {
    if let Some(named) = std::env::var_os("FARCOOLERD_BIN") {
        return named.into();
    }
    Path::new(env!("CARGO_BIN_EXE_farcooler")).with_file_name("farcoolerd")
}

fn quote(path: &Path) -> String {
    format!("'{}'", path.display().to_string().replace('\'', "'\\''"))
}

/// The waiter, killed when the test ends however it ends.
struct Waiter(Option<u32>);
impl Drop for Waiter {
    fn drop(&mut self) {
        if let Some(pid) = self.0 {
            // SAFETY: integer arguments only; the pid was this test's waiter.
            unsafe { libc::kill(pid as i32, libc::SIGKILL); }
        }
    }
}

#[test]
fn a_builder_that_exits_while_its_waiter_is_blocked_finishes() {
    let dir = tempfile::Builder::new().prefix("w").tempdir_in("/tmp").unwrap();
    let root = dir.path().join("mailbox");
    std::fs::create_dir_all(&root).unwrap();
    let mailbox = Mailbox::of_session(&root, SESSION).unwrap();
    std::fs::write(dir.path().join("payload"), format!(r#"{{"session_id":"{SESSION}","hook_event_name":"Stop"}}"#)).unwrap();
    // The hook command as `claude_mailbox::arm` writes it, started the way
    // claude starts a hook: `/bin/sh -c`, outside the agent's group. The agent
    // exits once the waiter is waiting.
    let hook = format!("{} hook wait --mailbox {}; c=$?; [ \"$c\" = 42 ] && exit 2; exit 0", quote(Path::new(env!("CARGO_BIN_EXE_farcooler"))), quote(&root));
    let agent = format!(
        "perl -MPOSIX -e 'setsid; exec @ARGV' /bin/sh -c {} < payload & \
         while [ ! -f go ]; do sleep 0.01; done; exit 0",
        quote(Path::new(&hook)),
    );
    let socket = dir.path().join("t.hold.sock");
    let mut hold = Command::new(daemon_binary())
        .args(["--native-hold", socket.to_str().unwrap(), "--", "/bin/sh", "-c", &agent])
        .current_dir(dir.path())
        .stdin(Stdio::null())
        .spawn()
        .expect("build farcoolerd before this test");
    let started = Instant::now();
    let waiter = loop {
        if let Some(pid) = mailbox.waiter(&pid_alive) { break Waiter(Some(pid)); }
        assert!(started.elapsed() < Duration::from_secs(30), "the waiter never claimed its mailbox");
        std::thread::sleep(Duration::from_millis(20));
    };
    std::fs::write(dir.path().join("go"), "").unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    let status = loop {
        if let Some(status) = hold.try_wait().unwrap() { break Some(status); }
        if Instant::now() >= deadline { break None; }
        std::thread::sleep(Duration::from_millis(50));
    };
    let Some(status) = status else {
        let _ = hold.kill();
        drop(waiter);
        let _ = hold.wait();
        panic!("the step never finished: the hold still waited for the builder's waiter 30s after the builder exited");
    };
    assert_eq!(status.code(), Some(0), "the builder's own status");
    assert!(!waiter.0.is_some_and(pid_alive), "the waiter ended with its builder");
}
