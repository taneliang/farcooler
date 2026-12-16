//! A web tab that dials while the runner is being replaced waits for the
//! replacement, rather than starting a runner of its own (ov-1674).
//!
//! A tab reaches the runner through sshd's forced `farcoolerd --stdio`, and
//! when nothing answers on the socket that relay starts an on-demand runner.
//! During the move off the app that relay is the app's own binary, so it
//! doesn't know launchd is about to start the new runner, and the tab
//! reconnects every ~20 s. One landing in the gap between the old runner's
//! exit and the new one's start would take the runtime lock from the
//! LaunchAgent the move just loaded. The updater holds the landing-update lock
//! from its reservation until its runner answers; a relay that finds it held
//! waits instead.

use crate::common;

use std::time::{Duration, Instant};

use common::{stdio_command, TmuxReaper};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tab_that_dials_during_an_update_waits_for_the_updaters_runner() {
    let home = tempfile::tempdir().unwrap();
    let _reaper = TmuxReaper::new(home.path());
    let socket = home.path().join("farcoolerd.sock");
    let reservation = farcooler_daemon::landing_update::try_update(home.path()).unwrap().expect("the lock is free");

    let mut tab = stdio_command(home.path(), &[])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();

    let held_until = Instant::now() + Duration::from_millis(1500);
    while Instant::now() < held_until {
        assert!(
            farcooler_daemon::landing_update::runner_stopped(&socket).unwrap(),
            "the tab's relay started a runner while an update held the directory"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // The update is over with no runner of its own (one that failed and gave
    // up): the tab's relay starts one as it always has, within its wait.
    drop(reservation);
    let answered_by = Instant::now() + Duration::from_secs(8);
    let runner = loop {
        if let Ok(stream) = tokio::net::UnixStream::connect(&socket).await {
            break stream;
        }
        assert!(Instant::now() < answered_by, "no runner answered once the update let go");
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    let _ = tab.kill().await;
    end_the_runner(&runner);
}

/// The on-demand runner is its own session (`setsid`); end it by the pid the
/// kernel gives for its end of the socket. Elsewhere it idles out on its own,
/// 5 s after its last connection.
fn end_the_runner(stream: &tokio::net::UnixStream) {
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        let mut pid: libc::pid_t = 0;
        let mut len = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
        // SAFETY: a live socket, and an out-parameter of the size given.
        let got = unsafe { libc::getsockopt(stream.as_raw_fd(), 0, 2, (&mut pid as *mut libc::pid_t).cast(), &mut len) };
        if got == 0 && pid > 0 {
            // SAFETY: the runner this test's relay started, still connected.
            unsafe { libc::kill(pid, libc::SIGTERM) };
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = stream;
}
