//! The runner relayed through Cloudflare TURN (ov-1535, sixth acceptance
//! item). The method, and how to run it, is reports/ov-1535/cloudflare-turn-test.md.
//!
//! For each way the runner can reach Cloudflare (UDP, TCP, TLS on 443), 20
//! sessions each make a fresh allocation and must open their channel on a
//! relayed path over that wire; the first one then measures keystroke echo,
//! 100 one-byte round trips through an echo server standing in for sshd.
//!
//! The runner is relay-only and is given exactly one server URL per wire, so
//! for TCP and TLS nothing it sends leaves the machine as UDP: its one path to
//! Cloudflare is the loopback shim's stream. The stand-in browser is relayed
//! too, over UDP, so neither side needs this Mac's firewall to admit incoming
//! UDP; that makes the echo a conservative number (two relay legs, not one).
//!
//! `#[ignore]`d, and it fails rather than skips without credentials:
//! `FARCOOLER_RTC_TURN_CREDENTIALS` names a file holding Cloudflare's
//! generate-ice-servers response (or the relay's `ice_servers` message). The
//! test never prints the username or credential.

mod common;

use std::time::Duration;

use common::{Browser, Rig};
use webrtc::peer_connection::RTCIceServer;

const SESSIONS: usize = 20;
const ECHOES: usize = 100;
const ECHO_MEDIAN_UNDER: Duration = Duration::from_millis(40);

struct Credentials {
    urls: Vec<String>,
    username: String,
    credential: String,
}

/// `{iceServers: {urls, username, credential}}`, `{iceServers: [{...}, ...]}`,
/// or a flat `{urls, username, credential}`.
fn credentials() -> Credentials {
    let path = std::env::var("FARCOOLER_RTC_TURN_CREDENTIALS").expect("FARCOOLER_RTC_TURN_CREDENTIALS names the credentials file; see reports/ov-1535/cloudflare-turn-test.md");
    let text = std::fs::read_to_string(&path).expect("read the credentials file");
    let json: serde_json::Value = serde_json::from_str(&text).expect("the credentials file is JSON");
    let servers = match json.get("iceServers") {
        Some(serde_json::Value::Array(list)) => list.clone(),
        Some(one) => vec![one.clone()],
        None => vec![json.clone()],
    };
    let mut urls = Vec::new();
    let (mut username, mut credential) = (String::new(), String::new());
    for s in &servers {
        match s.get("urls") {
            Some(serde_json::Value::String(u)) => urls.push(u.clone()),
            Some(serde_json::Value::Array(list)) => urls.extend(list.iter().filter_map(|u| u.as_str().map(String::from))),
            _ => {}
        }
        if let (Some(u), Some(c)) = (s.get("username").and_then(|v| v.as_str()), s.get("credential").and_then(|v| v.as_str())) {
            username = u.to_string();
            credential = c.to_string();
        }
    }
    assert!(!username.is_empty() && !credential.is_empty(), "the credentials file holds no TURN username and credential");
    Credentials { urls, username, credential }
}

/// The one URL used for a wire: `udp`, `tcp` or `tls`. TLS must be on 443,
/// the port a network that blocks UDP still lets out.
fn url_for(c: &Credentials, wire: &str) -> String {
    let parsed = |u: &String| farcooler_rtc::ice::Url::parse(u).filter(|p| p.scheme != farcooler_rtc::ice::Scheme::Stun && p.wire() == wire);
    let mut offered: Vec<(farcooler_rtc::ice::Url, &String)> = c.urls.iter().filter_map(|u| parsed(u).map(|p| (p, u))).collect();
    // On 443 first, for every wire: it is the port most likely to be open.
    offered.sort_by_key(|(p, _)| p.port != 443);
    let (p, u) = offered.first().unwrap_or_else(|| panic!("Cloudflare offered no {wire} TURN URL; it offered {:?}", c.urls));
    assert!(wire != "tls" || p.port == 443, "Cloudflare's TLS TURN is not on 443: {u}");
    (*u).clone()
}

async fn through(wire: &str) {
    let c = credentials();
    let runner_url = url_for(&c, wire);
    let browser_url = url_for(&c, "udp");
    let echo = common::echo_server().await;
    let mut rig = Rig::new(echo, |cfg| {
        cfg.relay_only = true;
        cfg.open_timeout = Duration::from_secs(20);
    });
    let mut opened = Vec::new();
    let mut failed = Vec::new();
    let mut echo_median = None;
    for i in 0..SESSIONS {
        let session = format!("cf{wire}{i}");
        let browser_ice = vec![RTCIceServer { urls: vec![browser_url.clone()], username: c.username.clone(), credential: c.credential.clone() }];
        let mut browser = Browser::new(browser_ice, true).await;
        rig.ice_servers(&session, std::slice::from_ref(&runner_url), &c.username, &c.credential).await;
        match browser.connect(&rig, &session, Duration::from_secs(25)).await {
            Ok(t) => {
                let path = rig.path(&session).await;
                if path.kind == "relay" && path.wire == wire {
                    opened.push(t.as_millis());
                } else {
                    failed.push(format!("session {i}: not relayed over {wire}: {path:?}"));
                }
                if i == 0 {
                    let _ = browser.echoes(10).await;
                    let all = browser.echoes(ECHOES).await;
                    let mut ms: Vec<f64> = all.iter().map(|d| d.as_secs_f64() * 1000.0).collect();
                    ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
                    eprintln!("{wire}: {ECHOES} echoes, ms: min {:.1} p50 {:.1} p90 {:.1} max {:.1}; ICE rtt {:.1} ms", ms[0], ms[ECHOES / 2], ms[ECHOES * 9 / 10], ms[ECHOES - 1], path.rtt_ms);
                    echo_median = Some(common::median(all));
                }
            }
            Err(e) => failed.push(format!("session {i}: {e}")),
        }
        rig.end(&session).await;
        let _ = browser.pc.close().await;
    }
    opened.sort();
    eprintln!("{wire}: {} of {SESSIONS} allocations opened a channel; open ms {opened:?}", opened.len());
    assert!(failed.is_empty(), "{wire}: {failed:?}");
    let median = echo_median.expect("the first session measured echo");
    assert!(median < ECHO_MEDIAN_UNDER, "{wire}: echo median {median:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs Cloudflare TURN credentials: reports/ov-1535/cloudflare-turn-test.md"]
async fn through_cloudflare_over_udp() {
    through("udp").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs Cloudflare TURN credentials: reports/ov-1535/cloudflare-turn-test.md"]
async fn through_cloudflare_over_tcp() {
    through("tcp").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs Cloudflare TURN credentials: reports/ov-1535/cloudflare-turn-test.md"]
async fn through_cloudflare_over_tls_443() {
    through("tls").await;
}
