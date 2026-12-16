//! A runner that is stopping lets its web tabs go and lets none back in
//! (ov-1674).
//!
//! On Dec 5 the app's runner logged `shutting down` and then went on
//! answering the owner's web tab for four minutes: the tab reconnected every
//! ~20 s, each session `connected` and then `ended reason=closed`, and the
//! runner held its runtime lock the whole time, so the move off the app could
//! not start the new runner. A stopping door answers each new offer `end
//! stopping`, ends each live session the same way, and its relay link closes.

// tungstenite's handshake callback returns its own `Result<Response,
// ErrorResponse>`; the size of that error is not this test's to change.
#![allow(clippy::result_large_err)]

use crate::common;

use std::time::{Duration, Instant};

use common::{Browser, Rig};
use farcooler_rtc::link::{Closed, Pairing, connect_once};
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

const OPEN: Duration = Duration::from_secs(10);

/// A tab with a live session, then the runner stops, then the tab does what
/// the page does when its link ends: it dials again, more than once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_live_tab_is_ended_and_its_reconnects_are_refused() {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |_| {});
    let mut tab = Browser::new(vec![], false).await;
    tab.connect(&rig, "first", OPEN).await.expect("the channel opens");
    let _ = tab.echoes(1).await;
    assert_eq!(rig.door.live(), 1);

    let stopping = Instant::now();
    rig.door.shut();
    let reason = tab.ended(Duration::from_secs(5)).await;
    assert_eq!(reason.as_deref(), Some("stopping"), "the live tab was not told the runner is stopping");
    assert!(stopping.elapsed() < Duration::from_secs(2), "ending the live tab took {:?}", stopping.elapsed());
    let gone = Instant::now() + Duration::from_secs(2);
    while rig.door.live() > 0 && Instant::now() < gone {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(rig.door.live(), 0, "a session outlived the stop");

    for attempt in 0..3 {
        let mut again = Browser::new(vec![], false).await;
        let dialed = Instant::now();
        let refused = again.connect(&rig, &format!("again-{attempt}"), OPEN).await;
        assert_eq!(
            refused.as_ref().map_err(|e| e.split(" (").next().unwrap_or_default().to_string()),
            Err("the door ended it: stopping".to_string()),
            "reconnect {attempt} was let in: {refused:?}"
        );
        assert!(dialed.elapsed() < Duration::from_secs(2), "the refusal took {:?}", dialed.elapsed());
        assert_eq!(rig.door.live(), 0);
    }
}

/// The relay link, against a relay standing in for `/v1/rtc/runner` whose tab
/// keeps offering: once the door shuts, the offer it sends is answered
/// `end stopping` and the link closes, where before it would have been
/// answered for as long as the process lived.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_relay_link_refuses_and_closes_once_the_door_shuts() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (offer_tx, mut offer_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let relay = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
        let mut heard = Vec::new();
        loop {
            tokio::select! {
                session = offer_rx.recv() => {
                    let Some(session) = session else { break };
                    let offer = format!(
                        r#"{{"session":"{session}","type":"offer","sdp":"v=0\r\n","device":{{"id":"dk","account":"u","fingerprints":["{}"]}}}}"#,
                        common::FINGERPRINT
                    );
                    if ws.send(Message::text(offer)).await.is_err() { break }
                }
                frame = ws.next() => match frame {
                    Some(Ok(Message::Text(text))) => heard.push(text.to_string()),
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(_)) => {}
                },
            }
        }
        heard
    });

    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |_| {});
    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel(16);
    let door = farcooler_rtc::Door::new(farcooler_rtc::Config::new(echo), rig.enrolled.clone(), out_tx);
    let pairing = Pairing { relay: format!("http://127.0.0.1:{}", addr.port()), token: "tok".into() };
    let link = {
        let door = door.clone();
        tokio::spawn(async move { connect_once(&pairing, &door, &mut out_rx, &Default::default()).await })
    };
    tokio::time::sleep(Duration::from_millis(300)).await;
    door.shut();
    offer_tx.send("after-the-stop".into()).unwrap();
    let closed = tokio::time::timeout(Duration::from_secs(5), link).await.expect("the link stayed open after the stop").unwrap();
    assert_eq!(closed, Closed::Stopping);
    drop(offer_tx);
    let heard = tokio::time::timeout(Duration::from_secs(5), relay).await.unwrap().unwrap();
    assert!(
        heard.iter().all(|f| !f.contains(r#""type":"answer""#)),
        "the stopping runner answered an offer: {heard:?}"
    );
}
