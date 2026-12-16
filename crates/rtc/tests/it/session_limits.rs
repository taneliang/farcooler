//! Limits on a session once it is up, and on where the runner dials
//! (ov-1543). Each test fails with its check removed from `door.rs` or
//! `ice.rs`; the report (reports/ov-1543) records that it was tried.
//!
//! - A spliced session with no byte either way for `Config::idle` ends `idle`;
//!   one in use does not.
//! - A session ends `lifetime` at `Config::lifetime`, however busy.
//! - One device holds at most `Config::max_per_device` sessions; past that it
//!   is answered `device_busy`, while another device still gets in.
//! - The runner opens no connection to a TURN server whose host is not on
//!   `Config::ice_hosts`, whatever the relay names.

use crate::common;

use std::time::{Duration, Instant};

use common::{Browser, Rig};
use tokio::net::TcpListener;

const OPEN: Duration = Duration::from_secs(10);

/// One keystroke out and its echo back, which is traffic both ways.
async fn keystroke(browser: &Browser) {
    let _ = browser.echoes(1).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_quiet_session_ends_idle_and_a_busy_one_does_not() {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |c| c.idle = Duration::from_millis(700));
    let mut browser = Browser::new(vec![], false).await;
    browser.connect(&rig, "s", OPEN).await.expect("the channel opens");

    // Busy for three idle limits: a keystroke every 200 ms keeps it up.
    let busy_until = Instant::now() + Duration::from_millis(2100);
    let mut last = Instant::now();
    while Instant::now() < busy_until {
        tokio::time::sleep(Duration::from_millis(200)).await;
        keystroke(&browser).await;
        last = Instant::now();
    }
    assert_eq!(rig.door.live(), 1, "a session in use was ended");

    // Then quiet: it ends `idle`, about one limit after the last byte, the
    // last keystroke's echo.
    let reason = browser.ended(Duration::from_secs(5)).await;
    let after = last.elapsed();
    assert_eq!(reason.as_deref(), Some("idle"), "a quiet session was not ended for idling");
    assert!(after >= Duration::from_millis(650) && after < Duration::from_millis(2000), "ended {after:?} after the last byte, not about 700 ms");
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(rig.door.live(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_ends_at_its_lifetime_however_busy() {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |c| c.lifetime = Duration::from_millis(1500));
    let mut browser = Browser::new(vec![], false).await;
    let offered = Instant::now();
    browser.connect(&rig, "s", OPEN).await.expect("the channel opens");

    let ended = async {
        loop {
            keystroke(&browser).await;
            tokio::time::sleep(Duration::from_millis(100)).await;
            if rig.door.live() == 0 {
                return offered.elapsed();
            }
        }
    };
    let at = tokio::time::timeout(Duration::from_secs(6), ended).await.expect("a busy session outlived its lifetime");
    assert!(at >= Duration::from_millis(1500) && at < Duration::from_millis(3000), "ended {at:?} after the offer, not at 1.5 s");
    assert_eq!(browser.ended(Duration::from_secs(1)).await.as_deref(), Some("lifetime"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_device_holds_at_most_its_cap_and_another_still_gets_in() {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |c| c.max_per_device = 2);
    rig.enrolled.0.lock().unwrap().insert("SHA256:second-device".into(), "dev-2".into());

    let mut first = Browser::new(vec![], false).await;
    first.connect(&rig, "a1", OPEN).await.expect("the device's first session");
    let mut second = Browser::new(vec![], false).await;
    second.connect(&rig, "a2", OPEN).await.expect("the device's second session");

    let mut third = Browser::new(vec![], false).await;
    let refused = third.connect(&rig, "a3", OPEN).await;
    assert!(matches!(&refused, Err(e) if e.contains("device_busy")), "a device opened more sessions than its cap: {refused:?}");

    let mut other = Browser::new(vec![], false).await;
    other.connect_as(&rig, "b1", "SHA256:second-device", OPEN).await.expect("another device is not held to the first one's cap");
    assert_eq!(rig.door.live(), 3);

    // A slot the device frees is its own again.
    rig.end("a1").await;
    let deadline = Instant::now() + Duration::from_secs(5);
    while rig.door.live() > 2 && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let mut again = Browser::new(vec![], false).await;
    again.connect(&rig, "a4", OPEN).await.expect("the device's freed slot");
}

/// A TCP port standing in for a TURN server the relay names. Reports each
/// connection the runner makes to it.
async fn turn_listener() -> (u16, tokio::sync::mpsc::UnboundedReceiver<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((s, _)) = listener.accept().await {
            let _ = tx.send(());
            // Hold it open and say nothing: no TURN here.
            tokio::spawn(async move {
                let _s = s;
                tokio::time::sleep(Duration::from_secs(30)).await;
            });
        }
    });
    (port, rx)
}

async fn dials(hosts: Option<farcooler_rtc::ice::Hosts>) -> bool {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |c| {
        c.relay_only = true;
        c.open_timeout = Duration::from_secs(3);
        if let Some(h) = hosts {
            c.ice_hosts = h;
        }
    });
    let (port, mut connections) = turn_listener().await;
    let urls = [format!("turn:127.0.0.1:{port}?transport=tcp"), format!("turn:127.0.0.1:{port}?transport=udp")];
    rig.ice_servers("s", &urls, "u", "c").await;
    let mut browser = Browser::new(vec![], false).await;
    let _ = browser.connect(&rig, "s", Duration::from_secs(4)).await;
    connections.try_recv().is_ok()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_runner_dials_no_turn_server_off_its_allowlist() {
    assert!(!dials(None).await, "the runner connected to a TURN server the relay named off the default allowlist (Cloudflare's)");
    // The control: configured to allow it, the same offer does connect, so
    // the refusal above is the allowlist and not a broken rig.
    assert!(dials(Some(farcooler_rtc::ice::Hosts::parse("127.0.0.1"))).await, "the runner never dialed a TURN server on its allowlist");
}
