//! A runner told to stop exits within `shutdown::LIMIT`, with a web tab
//! reconnecting the whole time (ov-1674).
//!
//! On Dec 5 the app's runner logged `shutting down` when the app quit, then
//! lived for over four minutes holding the runtime lock: the move off the app
//! timed out on it, and so did the move's own recovery, leaving no runner.
//! Meanwhile its web door kept answering the owner's tab, which reconnected
//! every ~20 s.
//!
//! Two things stand in for that runner here, both real. A repository whose
//! `.farcooler/manager.md` is a FIFO with no writer: the daemon reads it on
//! the blocking pool at start (`prepare_workspace_homes`), and the read never
//! returns, as one on a stuck volume wouldn't. Before this, a runtime dropped
//! at the end of `main` waited on that thread for good. And a relay on
//! loopback whose tab offers a session every quarter second, before the stop
//! and after it.

use crate::common;

use std::os::unix::ffi::OsStrExt as _;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use farcooler_daemon::push::Pairing;
use farcooler_daemon::service::Service;
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message;

/// What the relay heard from the runner, and when.
#[derive(Default)]
struct Heard {
    ends: Vec<(Instant, String)>,
    closed: Option<Instant>,
}

/// A relay that takes the runner's socket and, as a reconnecting tab would,
/// offers a new session every 250 ms until the socket closes. The offers come
/// from a device this runner hasn't enrolled, so a serving door answers each
/// `end not_enrolled`: proof it is still answering.
async fn a_relay(home: &Path) -> Arc<Mutex<Heard>> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    Pairing { relay: format!("http://{}", listener.local_addr().unwrap()), token: "t".into() }.save_in(home).unwrap();
    let heard: Arc<Mutex<Heard>> = Arc::default();
    let h = heard.clone();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let Ok(ws) = tokio_tungstenite::accept_async(tcp).await else { continue };
            let (mut tx, mut rx) = ws.split();
            let mut tick = tokio::time::interval(Duration::from_millis(250));
            let mut n = 0;
            loop {
                tokio::select! {
                    _ = tick.tick() => {
                        n += 1;
                        let offer = format!(r#"{{"session":"tab-{n}","type":"offer","sdp":"v=0\r\n","device":{{"id":"dk","account":"u","fingerprints":["SHA256:a-tab-on-another-device"]}}}}"#);
                        if tx.send(Message::text(offer)).await.is_err() { break }
                    }
                    frame = rx.next() => match frame {
                        Some(Ok(Message::Text(text))) => {
                            if let Ok(v) = serde_json::from_str::<serde_json::Value>(text.as_str())
                                && v["type"] == "end"
                            {
                                h.lock().unwrap().ends.push((Instant::now(), v["reason"].as_str().unwrap_or_default().to_string()));
                            }
                        }
                        Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                        Some(Ok(_)) => {}
                    },
                }
            }
            h.lock().unwrap().closed = Some(Instant::now());
        }
    });
    heard
}

/// A repository registered on the runner whose charter can't be read: the
/// read blocks until somebody writes to the FIFO, and nobody does.
async fn a_repository_on_a_stuck_volume(home: &Path, repo: &Path) {
    let git = |args: &[&str]| {
        let ok = std::process::Command::new("git").arg("-C").arg(repo).args(args).output().unwrap().status.success();
        assert!(ok, "git {args:?}");
    };
    git(&["init", "-q", "-b", "main"]);
    git(&["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-q", "--allow-empty", "-m", "initial"]);
    farcooler_daemon::service::stub_agents_in_this_process();
    {
        let service = Service::open_in(home.to_path_buf()).await.expect("service");
        service.add_root(repo).await.expect("root");
        service.register_repository(repo).await.expect("register");
    }
    let charter = repo.join(".farcooler/manager.md");
    std::fs::create_dir_all(charter.parent().unwrap()).unwrap();
    let path = std::ffi::CString::new(charter.as_os_str().as_bytes()).unwrap();
    // SAFETY: a valid C string, and mkfifo only reads it.
    assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0, "mkfifo");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stopping_runner_with_a_web_tab_open_exits_within_its_limit() {
    let limit = farcooler_daemon::shutdown::LIMIT;
    let home = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    a_repository_on_a_stuck_volume(home.path(), repo.path()).await;
    let heard = a_relay(home.path()).await;
    let mut daemon = common::listening_daemon(home.path()).await;

    let serving = Instant::now() + Duration::from_secs(20);
    while !heard.lock().unwrap().ends.iter().any(|(_, r)| r == "not_enrolled") {
        assert!(Instant::now() < serving, "the runner's door never answered the tab");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let pid = daemon.child.id().expect("running") as i32;
    let stop = Instant::now();
    // SAFETY: a pid this test spawned and still holds, so not reused.
    assert_eq!(unsafe { libc::kill(pid, libc::SIGTERM) }, 0);

    // The socket stops taking connections at once: a CLI or a tab's ssh
    // that dials now is told nothing answers, not left waiting on a
    // listener no one accepts on.
    let socket = home.path().join("farcoolerd.sock");
    let refused_by = stop + Duration::from_secs(1);
    while tokio::net::UnixStream::connect(&socket).await.is_ok() {
        assert!(Instant::now() < refused_by, "the socket still took connections a second after the stop");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let exit_by = stop + limit + Duration::from_secs(3);
    let status = loop {
        if let Some(status) = daemon.child.try_wait().unwrap() {
            break status;
        }
        assert!(
            Instant::now() < exit_by,
            "the runner was still running {:?} after SIGTERM, past its {limit:?} limit",
            stop.elapsed()
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    let took = stop.elapsed();
    assert!(status.success(), "the runner exited {status}");

    let heard = heard.lock().unwrap();
    let closed = heard.closed.expect("the relay socket closed");
    assert!(closed <= stop + Duration::from_secs(3), "the relay socket stayed open {:?} after the stop", closed - stop);
    let after: Vec<&str> = heard.ends.iter().filter(|(at, _)| *at > stop + Duration::from_millis(100)).map(|(_, r)| r.as_str()).collect();
    assert!(after.iter().all(|r| *r == "stopping"), "the stopping runner still answered the tab: {after:?}");
    eprintln!("exited {took:?} after SIGTERM (limit {limit:?}); the tab was told {after:?} after it");
}
