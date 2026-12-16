//! Direct paths on this computer's real interfaces (ov-1535, second and fifth
//! acceptance items, the direct half).
//!
//! Both the door and the stand-in browser gather on every interface, as a
//! runner and a browser do, so the pair ICE picks is a LAN address to a LAN
//! address. On a Mac, macOS's application firewall decides whether incoming
//! UDP reaches this process; an unsigned test binary is held, a Developer ID
//! signed one is admitted (reports/ov-1535/report.md has both runs).
//!
//! `#[ignore]`d: the result depends on the machine's firewall and interfaces,
//! not on the code alone. Run it with `scripts/rtc-direct.sh`, which can sign
//! the test binary first.

use crate::common;

use std::time::Duration;

use common::{Browser, Rig};
use farcooler_rtc::door::Network;

/// How many sessions, and how long each may take to open its channel.
fn runs() -> usize {
    std::env::var("FARCOOLER_RTC_RUNS").ok().and_then(|n| n.parse().ok()).unwrap_or(20)
}
const OPEN_WITHIN: Duration = Duration::from_secs(2);

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "depends on this machine's firewall: scripts/rtc-direct.sh"]
async fn direct_on_the_lan_opens_within_two_seconds_every_time() {
    let echo = common::echo_server().await;
    let mut rig = Rig::new(echo, |c| c.network = Network::Interfaces);
    let mut slow = Vec::new();
    let mut opened_ms = Vec::new();
    for i in 0..runs() {
        let session = format!("lan{i}");
        let mut browser = Browser::on_interfaces(vec![]).await;
        let opened = browser.connect(&rig, &session, Duration::from_secs(30)).await;
        let path = match &opened {
            Ok(_) => Some(rig.path(&session).await),
            Err(_) => None,
        };
        let echo = match &opened {
            Ok(_) => Some(common::median(browser.echoes(20).await)),
            Err(_) => None,
        };
        eprintln!("run {i}: {opened:?} path {path:?} echo median {echo:?}");
        match (&opened, &path) {
            (Ok(t), Some(p)) if *t < OPEN_WITHIN && p.kind == "host" => opened_ms.push(t.as_millis()),
            _ => slow.push((i, opened.clone(), path.clone())),
        }
        rig.end(&session).await;
        let _ = browser.pc.close().await;
    }
    opened_ms.sort();
    eprintln!("opened within {OPEN_WITHIN:?} on a host pair: {} of {}; times {opened_ms:?}", opened_ms.len(), runs());
    assert!(slow.is_empty(), "runs that were slow, failed or not direct: {slow:?}");
}
