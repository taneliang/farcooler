//! The runner relayed through Cloudflare TURN (ov-1535's sixth acceptance
//! item, first measured in ov-1543). How to run it:
//! reports/ov-1535/cloudflare-turn-test.md, or `scripts/rtc-cloudflare.sh`.
//! The results are in reports/ov-1543.
//!
//! For each way the runner can reach Cloudflare (UDP, TCP, TLS on 443), 20
//! sessions each make a fresh allocation and must open their channel on a
//! relayed path over that wire; the first one then measures keystroke echo,
//! 100 one-byte round trips through an echo server standing in for sshd. Each
//! prints its open times, offer to open channel, and their median.
//!
//! The runner is relay-only and is given exactly one server URL per wire, so
//! for TCP and TLS nothing it sends leaves the machine as UDP: its one path to
//! Cloudflare is the loopback shim's stream. The stand-in browser is relayed
//! too, over UDP with every UDP URL Cloudflare offers, as a real browser is
//! handed all of them. So neither side needs this Mac's firewall to admit
//! incoming UDP from a peer, and the echo crosses two relay legs, not one.
//!
//! Both peers gather on the machine's real interfaces: a socket on 127.0.0.1
//! cannot reach Cloudflare (ov-1535's version of this test did, and could not
//! have passed).
//!
//! `#[ignore]`d, and it fails rather than skips without credentials:
//! `FARCOOLER_RTC_TURN_CREDENTIALS` names a file holding Cloudflare's
//! generate-ice-servers response (or the relay's `ice_servers` message). The
//! test never prints the username or credential.

use crate::common;

use std::time::Duration;

use common::{Browser, Rig};
use farcooler_rtc::Network;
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
    // Every UDP TURN URL, as a real browser is handed all of them. With one,
    // a source port Cloudflare never answers (ov-1543) failed the stand-in's
    // allocation, and so the session, whatever the runner did.
    let browser_urls: Vec<String> = c
        .urls
        .iter()
        .filter(|u| farcooler_rtc::ice::Url::parse(u).is_some_and(|p| p.scheme == farcooler_rtc::ice::Scheme::Turn && p.wire() == "udp"))
        .cloned()
        .collect();
    let echo = common::echo_server().await;
    let mut rig = Rig::new(echo, |cfg| {
        cfg.relay_only = true;
        // Not loopback: a socket on 127.0.0.1 cannot reach Cloudflare. The
        // first run (ov-1543) was on loopback, and every session timed out.
        cfg.network = Network::Interfaces;
        cfg.open_timeout = Duration::from_secs(20);
    });
    let mut opened = Vec::new();
    let mut failed = Vec::new();
    let mut echo_median = None;
    for i in 0..SESSIONS {
        let session = format!("cf{wire}{i}");
        let browser_ice = vec![RTCIceServer { urls: browser_urls.clone(), username: c.username.clone(), credential: c.credential.clone() }];
        let mut browser = Browser::relayed_on_interfaces(browser_ice).await;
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
    let open_median = opened.get(opened.len() / 2).copied().unwrap_or_default();
    eprintln!("{wire}: {} of {SESSIONS} allocations opened a channel; open ms median {open_median}, all {opened:?}", opened.len());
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

/// The runner learns its public address from Cloudflare's STUN from behind
/// this network's NAT: it trickles a server-reflexive candidate whose address
/// is none of this machine's own. A direct path through NAT between two
/// networks needs a peer on another network, which this test does not have
/// (reports/ov-1543 says what blocks it); this is the runner's half of it.
/// It prints no address: a network's public address is not for the record.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs Cloudflare TURN credentials: reports/ov-1535/cloudflare-turn-test.md"]
async fn the_runner_learns_its_public_address_by_stun() {
    let c = credentials();
    let stun: Vec<String> = c.urls.iter().filter(|u| u.starts_with("stun:")).cloned().collect();
    assert!(!stun.is_empty(), "Cloudflare offered no STUN URL: {:?}", c.urls);
    let echo = common::echo_server().await;
    let mut rig = Rig::new(echo, |cfg| cfg.network = Network::Interfaces);
    let mut browser = Browser::on_interfaces(vec![]).await;
    rig.ice_servers("stun", &stun, "", "").await;
    browser.connect(&rig, "stun", Duration::from_secs(10)).await.expect("the channel opens");
    let path = rig.path("stun").await;
    let candidates = browser.door_candidates.lock().unwrap().clone();
    let field = |c: &str, i: usize| c.split_whitespace().nth(i).unwrap_or_default().to_string();
    let host: Vec<String> = candidates.iter().filter(|c| c.contains(" typ host")).map(|c| field(c, 4)).collect();
    let srflx: Vec<String> = candidates.iter().filter(|c| c.contains(" typ srflx")).map(|c| field(c, 4)).collect();
    eprintln!("stun: the runner trickled {} host and {} server-reflexive candidates; the session's path {path:?}", host.len(), srflx.len());
    assert!(!srflx.is_empty(), "no server-reflexive candidate from Cloudflare's STUN");
    assert!(srflx.iter().all(|a| !host.contains(a)), "a server-reflexive address is one of this machine's own, so no NAT was crossed");
    let public = srflx.iter().filter_map(|a| a.parse::<std::net::IpAddr>().ok()).all(|ip| match ip {
        std::net::IpAddr::V4(v4) => !(v4.is_private() || v4.is_loopback() || v4.is_link_local() || v4.octets()[0] == 100 && (64..128).contains(&v4.octets()[1])),
        std::net::IpAddr::V6(_) => true,
    });
    assert!(public, "a server-reflexive address is not a public one");
}
