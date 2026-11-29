//! Does the macOS firewall admit incoming UDP to a given `farcoolerd`
//! (ov-1543, last acceptance item)? Run against CI's signed, notarized build
//! with `scripts/rtc-runner-firewall.sh`.
//!
//! The binary runs as a runner would, with a scratch `HOME` and
//! `FARCOOLER_HOME` so nothing of the owner's is read or written. This test
//! stands in for the relay (its WebSocket on 127.0.0.1, which the runner may
//! dial in the clear) and for the browser, a webrtc-rs peer on this Mac's
//! real interfaces. Neither side has a STUN or TURN server, so the only path
//! is direct UDP between two host candidates on the LAN: if the firewall held
//! the runner's incoming UDP, no channel would open.
//!
//! The browser side is this test binary, so it must be signed too (the
//! script does it), or the firewall holds the browser's half instead.
//!
//! Each of `FARCOOLER_RTC_RUNS` (20) sessions must open its channel within
//! 2 s. The runner then splices to sshd on port 22; whether anything answers
//! there does not matter, because the channel has opened by then.

// tungstenite's handshake callback returns its own `Result<Response,
// ErrorResponse>`; the size of that error is not this test's to change.
#![allow(clippy::result_large_err)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use common::Browser;
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;
use webrtc::data_channel::DataChannelEvent;
use webrtc::peer_connection::{RTCIceCandidateInit, RTCSessionDescription};

const OPEN_WITHIN: Duration = Duration::from_secs(2);

/// A throwaway key, enrolled as the daemon would enroll a device, and its
/// fingerprint as the relay would name it. With `FARCOOLER_HOME` set, the
/// daemon's `authorized_keys` is `<FARCOOLER_HOME>/ssh/authorized_keys`, never
/// `~/.ssh` (`runtime_selection.rs`).
fn enroll(state: &std::path::Path) -> String {
    let ssh = state.join("ssh");
    std::fs::create_dir_all(&ssh).unwrap();
    std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o700)).unwrap();
    let key = state.join("device");
    let ok = Command::new("ssh-keygen").args(["-q", "-t", "ed25519", "-N", "", "-C", "device", "-f"]).arg(&key).status().unwrap().success();
    assert!(ok, "ssh-keygen");
    let public = std::fs::read_to_string(key.with_extension("pub")).unwrap();
    let line = farcooler_fence::render(public.trim(), "Firewall check", "dev-fw", farcooler_protocol::v1::Scope::Read, farcooler_fence::Grant::FarCooler, None).unwrap();
    farcooler_fence::write(&ssh.join("authorized_keys"), farcooler_fence::AUTHORIZED_KEYS, std::slice::from_ref(&line), &[], farcooler_fence::Placement::Last).unwrap();
    let out = Command::new("ssh-keygen").arg("-lf").arg(key.with_extension("pub")).output().unwrap();
    String::from_utf8_lossy(&out.stdout).split_whitespace().nth(1).unwrap().to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "runs a farcoolerd binary on the LAN: scripts/rtc-runner-firewall.sh"]
async fn the_runners_incoming_udp_is_admitted() {
    let bin = std::env::var("FARCOOLER_RTC_RUNNER_BIN").expect("FARCOOLER_RTC_RUNNER_BIN names the farcoolerd to check");
    let runs: usize = std::env::var("FARCOOLER_RTC_RUNS").ok().and_then(|n| n.parse().ok()).unwrap_or(20);
    // Short: the daemon binds Unix sockets under FARCOOLER_HOME (104 bytes).
    let root = tempfile::Builder::new().prefix("fcfw").tempdir_in("/tmp").unwrap();
    let home = root.path().join("h");
    let state = root.path().join("f");
    for d in [&home, &state] {
        std::fs::create_dir_all(d).unwrap();
        std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let fingerprint = enroll(&state);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    std::fs::write(state.join("push.json"), json!({"relay": relay, "token": "firewall-check"}).to_string()).unwrap();

    let log = std::fs::File::create(root.path().join("farcoolerd.log")).unwrap();
    let daemon = Command::new(&bin)
        .env("HOME", &home)
        .env("FARCOOLER_HOME", &state)
        .env("RUST_LOG", "farcooler_rtc=info")
        .stdin(Stdio::null())
        .stdout(log.try_clone().unwrap())
        .stderr(log)
        .spawn()
        .expect("start the runner");
    // Stopped by its own pid whatever happens below, never by name: the
    // owner's own farcoolerd runs on this Mac too.
    struct Stop(std::process::Child);
    impl Drop for Stop {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let pid = daemon.id();
    let _stop = Stop(daemon);
    eprintln!("runner pid {pid}: {bin}");

    let (tcp, _) = tokio::time::timeout(Duration::from_secs(60), listener.accept()).await.expect("the runner never dialed the relay").unwrap();
    let ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
    let (mut up, mut down) = ws.split();
    let (to_runner, mut outbox) = tokio::sync::mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        while let Some(text) = outbox.recv().await {
            if up.send(Message::text(text)).await.is_err() {
                return;
            }
        }
    });
    // The runner's frames, by session.
    let routes: std::sync::Arc<std::sync::Mutex<std::collections::HashMap<String, tokio::sync::mpsc::UnboundedSender<serde_json::Value>>>> = Default::default();
    let r = routes.clone();
    let pong = to_runner.clone();
    tokio::spawn(async move {
        while let Some(Ok(frame)) = down.next().await {
            let Ok(text) = frame.into_text() else { continue };
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else { continue };
            if v["type"] == "ping" {
                let _ = pong.send(json!({"type": "pong"}).to_string());
                continue;
            }
            let session = v["session"].as_str().unwrap_or_default().to_string();
            if let Some(tx) = r.lock().unwrap().get(&session) {
                let _ = tx.send(v);
            }
        }
    });

    let mut times = Vec::new();
    let mut failed = Vec::new();
    for i in 0..runs {
        let session = format!("fw{i}");
        let (tx, mut from_runner) = tokio::sync::mpsc::unbounded_channel();
        routes.lock().unwrap().insert(session.clone(), tx);
        let mut browser = Browser::on_interfaces(vec![]).await;
        let mut candidates = browser.take_candidates();
        let started = Instant::now();
        to_runner
            .send(json!({"session": session, "type": "offer", "sdp": browser.offer, "device": {"id": "dk_fw", "account": "user_fw", "fingerprints": [fingerprint]}}).to_string())
            .unwrap();
        let out = to_runner.clone();
        let s = session.clone();
        tokio::spawn(async move {
            while let Some(c) = candidates.recv().await {
                let _ = out.send(json!({"session": s, "type": "candidate", "candidate": c.candidate, "sdpMid": c.sdp_mid, "sdpMLineIndex": c.sdp_mline_index}).to_string());
            }
        });
        let pc = browser.pc.clone();
        let (ended_tx, mut ended) = tokio::sync::mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Some(v) = from_runner.recv().await {
                match v["type"].as_str() {
                    Some("answer") => {
                        let sdp = v["sdp"].as_str().unwrap_or_default().to_string();
                        let _ = pc.set_remote_description(RTCSessionDescription::answer(sdp).unwrap()).await;
                    }
                    Some("candidate") => {
                        let init = RTCIceCandidateInit {
                            candidate: v["candidate"].as_str().unwrap_or_default().to_string(),
                            sdp_mid: v["sdpMid"].as_str().map(String::from),
                            sdp_mline_index: v["sdpMLineIndex"].as_u64().map(|n| n as u16),
                            ..Default::default()
                        };
                        let _ = pc.add_ice_candidate(init).await;
                    }
                    Some("end") => {
                        let _ = ended_tx.send(v["reason"].as_str().unwrap_or_default().to_string());
                    }
                    _ => {}
                }
            }
        });
        let opened = async {
            loop {
                match browser.dc.poll().await {
                    Some(DataChannelEvent::OnOpen) => return Ok(started.elapsed()),
                    Some(_) => continue,
                    None => return Err("the channel ended before it opened".to_string()),
                }
            }
        };
        let result = tokio::select! {
            r = opened => r,
            Some(reason) = ended.recv() => Err(format!("the runner ended it before it opened: {reason}")),
            _ = tokio::time::sleep(Duration::from_secs(10)) => Err("timed out at 10 s".into()),
        };
        match result {
            Ok(t) if t <= OPEN_WITHIN => times.push(t.as_millis()),
            Ok(t) => failed.push(format!("run {i}: opened in {t:?}, over {OPEN_WITHIN:?}")),
            Err(e) => failed.push(format!("run {i}: {e}")),
        }
        // Long enough for the runner's own path line, logged 500 ms in.
        tokio::time::sleep(Duration::from_millis(700)).await;
        let _ = to_runner.send(json!({"session": session, "type": "end", "reason": "closed"}).to_string());
        let _ = browser.pc.close().await;
        routes.lock().unwrap().remove(&session);
    }
    times.sort();
    eprintln!("opened within {OPEN_WITHIN:?} on a direct host pair: {} of {runs}; ms {times:?}", times.len());
    // The runner's own word on each path, from wherever it logs under the
    // scratch root.
    let grep = Command::new("grep").args(["-rah", "web session connected"]).arg(root.path()).output().unwrap();
    let any = Command::new("grep").args(["-rla", "web session"]).arg(root.path()).output().unwrap();
    eprintln!("files with web session lines: {}", String::from_utf8_lossy(&any.stdout).trim());
    let lines = plain(&String::from_utf8_lossy(&grep.stdout));
    let connected: Vec<&str> = lines.lines().collect();
    let host = connected.iter().filter(|l| l.contains("path=host")).count();
    eprintln!("the runner logged {} sessions connected, {host} with path=host; first: {}", connected.len(), connected.first().copied().unwrap_or("none"));
    assert!(failed.is_empty(), "{failed:?}");
}

/// A log line without its terminal colors, which sit between a field's name
/// and its value.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            for d in chars.by_ref() {
                if d.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}
