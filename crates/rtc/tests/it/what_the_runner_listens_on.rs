//! What the runner listens on, and for whom (ov-1535, third acceptance item).
//!
//! - Nothing before a signaled offer, and nothing for an offer from a device
//!   that is not enrolled: counted with `lsof` on this process.
//! - Once an enrolled device's offer is answered, the session's UDP port
//!   answers a STUN check only when it carries that session's ICE username and
//!   is signed with its password. The checks here are built by hand, so a
//!   right one is answered (the control) and each wrong one is not.
//! - The port closes with the session: after the browser's `end`, after a
//!   revoke, and when no channel opens in time.

use crate::common;

use std::collections::BTreeSet;
use std::net::SocketAddr;
use std::time::{Duration, Instant};

use common::{Browser, Rig, FINGERPRINT};
use farcooler_rtc::signal::Outbound;
use hmac::{Hmac, Mac};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;

/// The tests here count this process's sockets, so they take turns: one
/// test's session would be another's stray port.
static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// This process's sockets of a kind, as `lsof` names them: their local ports.
fn ports(kind: &str) -> BTreeSet<u16> {
    let pid = std::process::id().to_string();
    let mut args = vec!["-a", "-n", "-P", "-p", pid.as_str(), "-F", "n"];
    match kind {
        "udp" => args.extend(["-i", "UDP"]),
        _ => args.extend(["-i", "TCP", "-s", "TCP:LISTEN"]),
    }
    let out = std::process::Command::new("lsof").args(&args).output().expect("lsof is needed to count this process's sockets");
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| l.strip_prefix('n'))
        .filter_map(|n| n.split("->").next()?.rsplit(':').next()?.parse().ok())
        .collect()
}

async fn wait_for_ports(kind: &str, want: &BTreeSet<u16>) -> BTreeSet<u16> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let now = ports(kind);
        if &now == want || Instant::now() > deadline {
            return now;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Everything the door sends for a session, collected until `stop` says.
async fn take_until(rx: &mut mpsc::UnboundedReceiver<Outbound>, stop: impl Fn(&[Outbound]) -> bool) -> Vec<Outbound> {
    let mut got = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(15);
    while !stop(&got) {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, rx.recv()).await {
            Ok(Some(m)) => got.push(m),
            _ => panic!("the door never sent what this waited for; it sent {got:?}"),
        }
    }
    got
}

fn sdp_attr(sdp: &str, name: &str) -> String {
    sdp.lines().find_map(|l| l.trim().strip_prefix(&format!("a={name}:"))).unwrap_or_else(|| panic!("no a={name} in {sdp}")).trim().to_string()
}

const MAGIC: [u8; 4] = [0x21, 0x12, 0xa4, 0x42];

fn attr(msg: &mut Vec<u8>, typ: u16, value: &[u8]) {
    msg.extend_from_slice(&typ.to_be_bytes());
    msg.extend_from_slice(&(value.len() as u16).to_be_bytes());
    msg.extend_from_slice(value);
    while msg.len() % 4 != 0 {
        msg.push(0);
    }
}

fn set_len(msg: &mut [u8], extra: usize) {
    let len = (msg.len() - 20 + extra) as u16;
    msg[2..4].copy_from_slice(&len.to_be_bytes());
}

/// An ICE connectivity check (RFC 8445 section 7.1.2) as a browser sends it.
fn binding_request(txid: [u8; 12], username: &str, password: &str) -> Vec<u8> {
    let mut m = vec![0x00, 0x01, 0x00, 0x00];
    m.extend_from_slice(&MAGIC);
    m.extend_from_slice(&txid);
    attr(&mut m, 0x0006, username.as_bytes());
    attr(&mut m, 0x0024, &0x6e7f_00ffu32.to_be_bytes());
    attr(&mut m, 0x802a, &0x0102_0304_0506_0708u64.to_be_bytes());
    set_len(&mut m, 24);
    let mut mac = Hmac::<sha1::Sha1>::new_from_slice(password.as_bytes()).unwrap();
    mac.update(&m);
    let digest = mac.finalize().into_bytes();
    attr(&mut m, 0x0008, &digest);
    set_len(&mut m, 8);
    let crc = crc32fast::hash(&m) ^ 0x5354_554e;
    attr(&mut m, 0x8028, &crc.to_be_bytes());
    set_len(&mut m, 0);
    m
}

/// Send a check and say whether a success response with its id came back.
async fn answered(to: SocketAddr, username: &str, password: &str) -> bool {
    let sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let txid: [u8; 12] = std::array::from_fn(|i| (i as u8).wrapping_mul(37).wrapping_add(username.len() as u8));
    let req = binding_request(txid, username, password);
    let mut buf = [0u8; 1500];
    for _ in 0..3 {
        if sock.send_to(&req, to).await.is_err() {
            return false;
        }
        let until = Instant::now() + Duration::from_millis(400);
        while let Ok(Ok((n, from))) = tokio::time::timeout(until.saturating_duration_since(Instant::now()), sock.recv_from(&mut buf)).await {
            if from == to && n >= 20 && buf[0..2] == [0x01, 0x01] && buf[8..20] == txid {
                return true;
            }
        }
    }
    false
}

struct Opened {
    host: SocketAddr,
    local_ufrag: String,
    local_pwd: String,
    remote_ufrag: String,
    rx: mpsc::UnboundedReceiver<Outbound>,
}

/// Offer as `session` and collect the door's answer and its host candidate,
/// without letting the browser connect, so the only checks the port sees are
/// this test's.
async fn offer_only(rig: &Rig, browser: &Browser, session: &str) -> Opened {
    let mut rx = rig.route(session);
    rig.offer(session, &browser.offer, &[FINGERPRINT]).await;
    let got = take_until(&mut rx, |g| {
        g.iter().any(|m| matches!(m, Outbound::Answer { .. })) && g.iter().any(|m| matches!(m, Outbound::Candidate { candidate, .. } if candidate.contains(" typ host")))
    })
    .await;
    let answer = got.iter().find_map(|m| match m { Outbound::Answer { sdp, .. } => Some(sdp.clone()), _ => None }).unwrap();
    let host = got
        .iter()
        .find_map(|m| match m {
            Outbound::Candidate { candidate, .. } if candidate.contains(" typ host") => {
                let f: Vec<&str> = candidate.split_whitespace().collect();
                Some(SocketAddr::new(f[4].parse().unwrap(), f[5].parse().unwrap()))
            }
            _ => None,
        })
        .unwrap();
    Opened {
        host,
        local_ufrag: sdp_attr(&answer, "ice-ufrag"),
        local_pwd: sdp_attr(&answer, "ice-pwd"),
        remote_ufrag: sdp_attr(&browser.offer, "ice-ufrag"),
        rx,
    }
}

fn ended(got: &[Outbound]) -> Option<String> {
    got.iter().find_map(|m| match m { Outbound::End { reason, .. } => Some(reason.clone()), _ => None })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn nothing_listens_before_an_offer_or_for_a_device_not_enrolled() {
    let _turn = ONE_AT_A_TIME.lock().await;
    let sshd = common::echo_server().await;
    let rig = Rig::new(sshd, |_| {});
    let browser = Browser::new(vec![], false).await;
    // The browser's own sockets are in this process too; they are the baseline.
    let udp_before = ports("udp");
    let tcp_before = ports("tcp");
    assert!(!udp_before.is_empty(), "the browser's socket is not visible to lsof, so a count here would prove nothing");

    let mut rx = rig.route("stranger");
    rig.offer("stranger", &browser.offer, &["SHA256:not-on-this-runner"]).await;
    let got = take_until(&mut rx, |g| ended(g).is_some()).await;
    assert_eq!(ended(&got).as_deref(), Some("not_enrolled"));
    assert!(!got.iter().any(|m| matches!(m, Outbound::Answer { .. })), "an unenrolled device was answered");
    assert_eq!(rig.door.live(), 0);
    assert_eq!(ports("udp"), udp_before, "an offer from a device not enrolled opened a UDP port");
    assert_eq!(ports("tcp"), tcp_before, "an offer from a device not enrolled opened a TCP listener");

    let opened = offer_only(&rig, &browser, "enrolled").await;
    let during = ports("udp");
    assert!(during.contains(&opened.host.port()), "the session's port {} is not this process's: {during:?}", opened.host.port());
    assert_eq!(ports("tcp"), tcp_before, "a session opened a TCP listener");

    rig.end("enrolled").await;
    assert_eq!(wait_for_ports("udp", &udp_before).await, udp_before, "the session's UDP port outlived its end");
    assert_eq!(rig.door.live(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_port_answers_only_this_sessions_ice_credentials_and_closes_with_it() {
    let _turn = ONE_AT_A_TIME.lock().await;
    let sshd = common::echo_server().await;
    let rig = Rig::new(sshd, |_| {});
    let browser = Browser::new(vec![], false).await;
    let o = offer_only(&rig, &browser, "creds").await;
    let right_user = format!("{}:{}", o.local_ufrag, o.remote_ufrag);

    // The control: without it, every "no answer" below proves nothing.
    assert!(answered(o.host, &right_user, &o.local_pwd).await, "a check with the session's own credentials was not answered");

    assert!(!answered(o.host, &format!("wrongufrag:{}", o.remote_ufrag), &o.local_pwd).await, "answered another session's username");
    assert!(!answered(o.host, &right_user, "not-the-session-password-at-all").await, "answered a check signed with the wrong password");

    // A second session's credentials do not open the first one's port.
    let other_browser = Browser::new(vec![], false).await;
    let other = offer_only(&rig, &other_browser, "other").await;
    assert_ne!(other.host, o.host);
    assert!(!answered(o.host, &format!("{}:{}", other.local_ufrag, other.remote_ufrag), &other.local_pwd).await, "one session's port answered another's credentials");

    rig.end("creds").await;
    let deadline = Instant::now() + Duration::from_secs(10);
    while rig.door.live() > 1 && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!ports("udp").contains(&o.host.port()), "the ended session's port is still open");
    assert!(!answered(o.host, &right_user, &o.local_pwd).await, "the ended session's port still answers its credentials");
    drop(o.rx);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_revoked_device_loses_its_session_and_its_port() {
    let _turn = ONE_AT_A_TIME.lock().await;
    let sshd = common::echo_server().await;
    let rig = Rig::new(sshd, |c| c.recheck = Duration::from_millis(200));
    let mut browser = Browser::new(vec![], false).await;
    let udp_before = ports("udp");
    // Connect for real, then take the device's line away.
    browser.connect(&rig, "revoked", Duration::from_secs(20)).await.expect("the channel opens");
    let mut rx = rig.route("revoked");
    rig.enrolled.revoke_all();
    let got = take_until(&mut rx, |g| ended(g).is_some()).await;
    assert_eq!(ended(&got).as_deref(), Some("revoked"));
    assert_eq!(wait_for_ports("udp", &udp_before).await, udp_before, "a revoked session's port stayed open");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_whose_channel_never_opens_is_closed() {
    let _turn = ONE_AT_A_TIME.lock().await;
    let sshd = common::echo_server().await;
    let rig = Rig::new(sshd, |c| c.open_timeout = Duration::from_millis(800));
    let browser = Browser::new(vec![], false).await;
    let udp_before = ports("udp");
    let mut o = offer_only(&rig, &browser, "idle").await;
    let got = take_until(&mut o.rx, |g| ended(g).is_some()).await;
    assert_eq!(ended(&got).as_deref(), Some("timeout"));
    assert_eq!(wait_for_ports("udp", &udp_before).await, udp_before, "a timed-out session's port stayed open");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn offers_past_the_limit_are_turned_away() {
    let _turn = ONE_AT_A_TIME.lock().await;
    let sshd = common::echo_server().await;
    let rig = Rig::new(sshd, |c| c.max_sessions = 1);
    let a = Browser::new(vec![], false).await;
    let b = Browser::new(vec![], false).await;
    let _first = offer_only(&rig, &a, "first").await;
    let mut rx = rig.route("second");
    rig.offer("second", &b.offer, &[FINGERPRINT]).await;
    let got = take_until(&mut rx, |g| ended(g).is_some()).await;
    assert_eq!(ended(&got).as_deref(), Some("busy"));
    assert_eq!(rig.door.live(), 1);
}
