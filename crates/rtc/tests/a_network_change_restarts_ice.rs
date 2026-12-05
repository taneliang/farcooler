//! A network change under a live session (ov-1653): the page restarts ICE
//! with an offer on a new signaling session that names the live one, and the
//! door moves that session rather than making another. The data channel, and
//! the sshd splice behind it, are the same ones before and after, so the SSH
//! session inside never notices.
//!
//! Only the device that holds a session may move it, and only with the DTLS
//! certificate the session was made with; anything else is answered
//! `end no_session` (or `bad_offer`) on the restart's own session, and the
//! live one is left as it was.

mod common;

use std::time::Duration;

use common::{Browser, Rig};
use farcooler_rtc::signal::{Device, Inbound, Outbound};
use tokio::sync::mpsc;
use webrtc::peer_connection::{RTCIceCandidateInit, RTCSessionDescription};

const OPEN: Duration = Duration::from_secs(10);

fn ufrag(sdp: &str) -> String {
    sdp.lines().find_map(|l| l.trim().strip_prefix("a=ice-ufrag:")).expect("an ice-ufrag").to_string()
}

async fn restart_offer(rig: &Rig, session: &str, restart: &str, sdp: &str, fingerprint: &str) {
    rig.door
        .handle(Inbound::Offer {
            session: session.into(),
            sdp: sdp.into(),
            device: Device { id: "dk_1".into(), account: "user_1".into(), fingerprints: vec![fingerprint.into()] },
            restart: Some(restart.into()),
        })
        .await;
}

async fn next(rx: &mut mpsc::UnboundedReceiver<Outbound>) -> Outbound {
    tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("the door answers in time").expect("the door answers")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_restart_moves_the_live_session_and_keeps_its_channel() {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |_| {});
    let mut browser = Browser::new(vec![], false).await;
    browser.connect(&rig, "s1", OPEN).await.expect("the channel opens");
    let _ = browser.echoes(2).await;
    let first_answer = browser.pc.remote_description().await.expect("the first answer").sdp;

    // What tunnel.ts's `restart` does: a restart offer from the same peer
    // connection, on a session of its own.
    let mut on_s2 = rig.route("s2");
    browser.pc.restart_ice().await.expect("restart asked for");
    let offer = browser.pc.create_offer(None).await.expect("a restart offer");
    browser.pc.set_local_description(offer).await.expect("set the restart offer");
    let sdp = browser.pc.local_description().await.expect("the restart offer").sdp;
    assert_ne!(ufrag(&sdp), ufrag(&browser.offer), "the browser's restart has new ICE credentials");
    restart_offer(&rig, "s2", "s1", &sdp, common::FINGERPRINT).await;

    let answer = match next(&mut on_s2).await {
        Outbound::Answer { sdp, .. } => sdp,
        other => panic!("the restart was not answered on its own session: {other:?}"),
    };
    assert_ne!(ufrag(&answer), ufrag(&first_answer), "the door restarted its own ICE too");
    browser.pc.set_remote_description(RTCSessionDescription::answer(answer).unwrap()).await.expect("the restart answer applies");
    // The restart's candidates come on the new session.
    let pc = browser.pc.clone();
    let trickled = tokio::spawn(async move {
        let mut n = 0;
        while let Some(Outbound::Candidate { candidate, sdp_mid, sdp_mline_index, .. }) = on_s2.recv().await {
            n += 1;
            let _ = pc.add_ice_candidate(RTCIceCandidateInit { candidate, sdp_mid, sdp_mline_index, ..Default::default() }).await;
        }
        n
    });

    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(rig.door.live(), 1, "one session, moved, not a second one made");
    let after = browser.echoes(3).await;
    assert_eq!(after.len(), 3, "the same channel carries bytes after the restart");

    // The page hears the session's end on the session it signals on now.
    let _ = browser.pc.close().await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(rig.door.live(), 0);
    trickled.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_the_holder_may_move_a_session() {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |_| {});
    let mut browser = Browser::new(vec![], false).await;
    browser.connect(&rig, "s1", OPEN).await.expect("the channel opens");
    // An offer with the holder's certificate, never applied here, so the live
    // connection is left alone whatever the door does.
    let sdp = browser.offer.clone();

    // A session that is not here.
    let mut gone = rig.route("r-gone");
    restart_offer(&rig, "r-gone", "nope", &sdp, common::FINGERPRINT).await;
    assert!(matches!(next(&mut gone).await, Outbound::End { reason, .. } if reason == "no_session"));

    // Another device naming this one's session.
    const OTHER: &str = "SHA256:another-enrolled-device";
    rig.enrolled.0.lock().unwrap().insert(OTHER.into(), "dev-other".into());
    let mut other = rig.route("r-other");
    restart_offer(&rig, "r-other", "s1", &sdp, OTHER).await;
    assert!(matches!(next(&mut other).await, Outbound::End { reason, .. } if reason == "no_session"));

    // The holder's key, but another peer connection's certificate.
    let stranger = Browser::new(vec![], false).await;
    let mut cert = rig.route("r-cert");
    restart_offer(&rig, "r-cert", "s1", &stranger.offer, common::FINGERPRINT).await;
    assert!(matches!(next(&mut cert).await, Outbound::End { reason, .. } if reason == "bad_offer"));

    assert_eq!(rig.door.live(), 1, "the live session is left as it was");
    assert_eq!(browser.echoes(2).await.len(), 2);
}
