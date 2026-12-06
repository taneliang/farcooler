//! Only one daemon may own a runtime directory, even when several start at once.
//!
//! The bug this exists to prevent had been running on a developer's machine for
//! days: sixty-three live `farcoolerd` processes, in groups whose start times
//! matched to the second. Each group was one moment when several clients tried
//! to auto-start the daemon together.
//!
//! They raced a check against a condition they were about to change. Every one
//! probed the socket, found nothing listening, spent a hundred milliseconds or
//! more opening SQLite and inventorying tmux, and only then bound — by which
//! point the last to arrive had unlinked everyone else's socket. The losers
//! never noticed and never exited. They held the database open and went on
//! sampling every pane once a second, through a watcher no client could reach,
//! until the machine was restarted.
//!
//! So this test starts them the way that happened: all at once, deliberately.

use std::process::{Command, Stdio};

/// How many to start together.
///
/// More than two, because two can pass by luck — the loser may simply have been
//. slow enough to see the winner's socket. Eight makes the old race essentially
/// certain to produce at least one duplicate.
const RACERS: usize = 8;

fn daemon_binary() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_BIN_EXE_farcoolerd"))
}

/// Kill the tmux server a daemon started, which killing the daemon does not do.
fn reap_tmux(home: &std::path::Path) {
    let Ok(install) = std::fs::read_to_string(home.join("install-id")) else { return };
    farcooler_tmux::reap_server(&format!("farcooler-{}", install.trim()));
}

#[test]
fn eight_daemons_started_at_once_leave_exactly_one_running() {
    let home = tempfile::tempdir().unwrap();

    let mut started: Vec<std::process::Child> = (0..RACERS)
        .map(|_| {
            Command::new(daemon_binary())
                .env("FARCOOLER_HOME", home.path())
                .env("FARCOOLER_CONFIG", home.path().join("config.toml"))
                .env("FARCOOLER_TEST_STUB_AGENTS", "1")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn farcoolerd")
        })
        .collect();

    // The redundant ones exit on their own; the owner never does. So rather than
    // waiting a fixed time and hoping, poll until exactly one is still up.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    let mut alive = RACERS;
    while std::time::Instant::now() < deadline {
        alive = 0;
        for child in &mut started {
            if matches!(child.try_wait(), Ok(None)) {
                alive += 1;
            }
        }
        if alive <= 1 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }

    // Cleanup before asserting, so a failure does not also leak eight daemons
    // and a tmux server into the machine running the suite.
    for child in &mut started {
        let _ = child.kill();
        let _ = child.wait();
    }
    reap_tmux(home.path());

    assert_eq!(
        alive, 1,
        "exactly one daemon may own a runtime directory; {alive} of {RACERS} were still running, \
         which means the losers bound a socket and then kept the database and a tmux sampler open \
         where nothing could reach them"
    );
}

fn start(home: &std::path::Path) -> std::process::Child {
    Command::new(daemon_binary())
        .env("FARCOOLER_HOME", home)
        .env("FARCOOLER_CONFIG", home.join("config.toml"))
        .env("FARCOOLER_TEST_STUB_AGENTS", "1")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn farcoolerd")
}

/// The pid of the process listening on the hook socket, once something answers on it, within twenty seconds.
///
/// The kernel's answer for the connection, not anything about the file: ext4 hands a freed inode to the next socket, so
/// an inode can't tell one daemon's socket from another's (ov-1671).
fn answering(socket: &std::path::Path) -> Option<u32> {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_io().build().expect("runtime");
    let _entered = runtime.enter();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while std::time::Instant::now() < deadline {
        if let Ok(stream) = std::os::unix::net::UnixStream::connect(socket) {
            stream.set_nonblocking(true).expect("nonblocking");
            let stream = tokio::net::UnixStream::from_std(stream).expect("register the stream");
            let peer = stream.peer_cred().expect("peer credentials");
            return Some(peer.pid().expect("a peer pid") as u32);
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    None
}

fn exited_within(child: &mut std::process::Child, wait: std::time::Duration) -> bool {
    let deadline = std::time::Instant::now() + wait;
    while std::time::Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) { return true; }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    false
}

/// A daemon never deletes another daemon's hook socket (ov-1665). A move stops one runner and starts the other on the
/// same runtime directory, and its undo does the same the other way; a start beside a live daemon happens whenever
/// launchd or a client starts one early. The runtime's `h.sock` is where every pane's agent hooks report, so a second
/// daemon that unlinked it would leave the first deaf with nothing in its log.
#[test]
fn a_second_daemon_leaves_the_first_ones_hook_socket_and_the_next_one_binds_its_own() {
    let home = tempfile::tempdir().unwrap();
    let socket = home.path().join("h.sock");
    let mut first = start(home.path());
    let owner = answering(&socket);

    let mut second = start(home.path());
    let second_exited = exited_within(&mut second, std::time::Duration::from_secs(20));
    let kept = answering(&socket);

    // A daemon told to stop, as a move or its undo stops one, hands the directory to the next.
    // SAFETY: a signal to our own child.
    unsafe { libc::kill(first.id() as i32, libc::SIGTERM); }
    let first_exited = exited_within(&mut first, std::time::Duration::from_secs(30));
    let mut next = start(home.path());
    let after = answering(&socket);
    let (first_pid, next_pid) = (first.id(), next.id());

    for child in [&mut first, &mut second, &mut next] {
        let _ = child.kill();
        let _ = child.wait();
    }
    reap_tmux(home.path());

    assert_eq!(owner, Some(first_pid), "the first daemon never answered on {}", socket.display());
    assert!(second_exited, "a daemon started beside a live one must exit");
    assert_eq!(kept, Some(first_pid), "the second daemon took the first one's hook socket");
    assert!(first_exited, "the first daemon did not stop on SIGTERM");
    assert_eq!(after, Some(next_pid), "the next daemon must bind a hook socket of its own, not leave pid {first_pid}'s");
}
