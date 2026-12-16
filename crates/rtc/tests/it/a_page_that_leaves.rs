//! A page that goes away closes its peer connection itself (ov-1623,
//! services/web/src/client/page-leave.ts), and the door ends the session
//! then, in a word that says the page let go, with no help from the relay.
//!
//! The relay drops a page's `end` for a link past its signaling session
//! (services/relay/src/signal.ts: 5 min after its last message, 10 at most),
//! which is the usual case: a tab closed after long use. Before this, such a
//! link reached the runner only when ICE's consent check gave up on the
//! silent page, ~30 s on, and the door logged `failed`.

use crate::common;

use std::time::{Duration, Instant};

use common::{Browser, Rig};

const OPEN: Duration = Duration::from_secs(10);

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_page_that_closes_its_link_is_let_go_at_once_without_the_relay() {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |_| {});
    let mut browser = Browser::new(vec![], false).await;
    browser.connect(&rig, "s", OPEN).await.expect("the channel opens");
    let _ = browser.echoes(1).await;
    assert_eq!(rig.door.live(), 1);

    // What a leaving page does (tunnel.ts's `close`), with no `end` through
    // the relay: no `rig.end`, as for a link older than its relay session.
    let closed = Instant::now();
    let _ = browser.dc.close().await;
    let _ = browser.pc.close().await;

    let reason = browser.ended(Duration::from_secs(10)).await;
    let after = closed.elapsed();
    assert!(
        matches!(reason.as_deref(), Some("closed" | "peer_closed")),
        "the door ended a page's closed link as {reason:?}, not as one the page let go"
    );
    // Well short of the 5 s an ICE check first misses the page by, let alone
    // the 30 s the soak's links took to fail.
    assert!(after < Duration::from_secs(3), "the door took {after:?} to let a closed link go");
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(rig.door.live(), 0);
}
