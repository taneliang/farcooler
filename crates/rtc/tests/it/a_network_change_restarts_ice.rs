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

use crate::common;

use std::time::Duration;

use common::{Browser, Rig, go_quiet, next, quick, restart_offer, until, wake};
use farcooler_rtc::signal::Outbound;
use webrtc::peer_connection::{RTCIceCandidateInit, RTCSessionDescription};

const OPEN: Duration = Duration::from_secs(10);

fn ufrag(sdp: &str) -> String {
    sdp.lines().find_map(|l| l.trim().strip_prefix("a=ice-ufrag:")).expect("an ice-ufrag").to_string()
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

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_whose_path_failed_is_held_for_the_page_to_move() {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, quick(Duration::from_secs(60)));
    let mut browser = Browser::new(vec![], false).await;
    browser.connect(&rig, "s1", OPEN).await.expect("the channel opens");
    assert_eq!(browser.echoes(2).await.len(), 2);

    go_quiet(&browser).await;
    until("the door holds the session once its ICE fails", Duration::from_secs(10), || rig.door.held() == 1).await;
    // Past the failure, the session is still there, and has said nothing.
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(rig.door.live(), 1, "held, not ended");
    assert_eq!(browser.ended(Duration::from_millis(10)).await, None, "the page was not told it ended");

    // The page wakes and moves it: the same channel carries bytes again.
    let woke = std::time::Instant::now();
    let trickle = wake(&rig, &browser, "s2", "s1").await.expect("the restart of a held session is answered");
    assert_eq!(browser.echoes(3).await.len(), 3, "the same channel carries bytes after the restart");
    eprintln!("a held session carried bytes {} ms after its restart was sent", woke.elapsed().as_millis());
    until("the session is no longer held once it has a path", Duration::from_secs(5), || rig.door.held() == 0).await;
    assert_eq!(rig.door.live(), 1);
    trickle.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_session_ends_when_its_grace_runs_out() {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, quick(Duration::from_secs(2)));
    let mut browser = Browser::new(vec![], false).await;
    browser.connect(&rig, "s1", OPEN).await.expect("the channel opens");
    go_quiet(&browser).await;
    until("the door holds the session", Duration::from_secs(10), || rig.door.held() == 1).await;
    let ended = browser.ended(Duration::from_secs(6)).await;
    assert!(ended.as_deref().is_some_and(|r| r.starts_with("failed")), "it ends `failed` after its grace: {ended:?}");
    assert_eq!(rig.door.live(), 0);
    let mut late = rig.route("s2");
    restart_offer(&rig, "s2", "s1", &browser.offer, common::FINGERPRINT).await;
    assert!(matches!(next(&mut late).await, Outbound::End { reason, .. } if reason == "no_session"), "a restart after the grace is refused");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_session_gives_its_slot_to_a_new_one() {
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |c| {
        quick(Duration::from_secs(600))(c);
        c.max_per_device = 1;
    });
    let mut first = Browser::new(vec![], false).await;
    first.connect(&rig, "s1", OPEN).await.expect("the channel opens");
    go_quiet(&first).await;
    until("the door holds the session", Duration::from_secs(10), || rig.door.held() == 1).await;

    // The device, at its limit, dials a fresh session: the held one makes way.
    let mut second = Browser::new(vec![], false).await;
    second.connect(&rig, "s3", OPEN).await.expect("a new session opens past a held one");
    assert_eq!(second.echoes(2).await.len(), 2);
    until("the held session is let go", Duration::from_secs(5), || rig.door.live() == 1).await;
    assert_eq!(rig.door.held(), 0);

    // A live session is never let go for a new one: the limit holds.
    let mut third = Browser::new(vec![], false).await;
    let refused = third.connect(&rig, "s4", OPEN).await;
    assert!(refused.as_ref().is_err_and(|e| e.contains("device_busy")), "{refused:?}");
}

/// sshd standing in for a busy terminal: echoes, and writes a tick every
/// 200 ms whatever the page does, so the runner has bytes in flight when the
/// path goes.
async fn ticking_server() -> std::net::SocketAddr {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((s, _)) = listener.accept().await {
            let (mut rd, wr) = s.into_split();
            let wr = std::sync::Arc::new(tokio::sync::Mutex::new(wr));
            let ticks = wr.clone();
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    if ticks.lock().await.write_all(b".").await.is_err() {
                        return;
                    }
                }
            });
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                while let Ok(n) = rd.read(&mut buf).await {
                    if n == 0 || wr.lock().await.write_all(&buf[..n]).await.is_err() {
                        return;
                    }
                }
            });
        }
    });
    addr
}

/// How long until the browser hears a message holding `want`, if it does
/// within `within`.
async fn hears(browser: &Browser, want: u8, within: Duration) -> Option<Duration> {
    use webrtc::data_channel::DataChannelEvent;
    let at = std::time::Instant::now();
    loop {
        let left = within.checked_sub(at.elapsed())?;
        match tokio::time::timeout(left, browser.dc.poll()).await {
            Ok(Some(DataChannelEvent::OnMessage(m))) if m.data.contains(&want) => return Some(at.elapsed()),
            Ok(Some(_)) => continue,
            _ => return None,
        }
    }
}

/// A busy terminal held `hold`: the runner had bytes in flight when the path
/// went, and its SCTP backed off retransmitting them. Once the page moves the
/// connection, a keystroke's echo must come back at once, not after a
/// backed-off retransmission timer of up to a minute (the vendored
/// rtc-sctp's `retransmit_stalled`), which the page would not wait for
/// (reconnect.ts `HEARD_WAIT_MS`). Returns how long the echo took.
async fn busy_session_held(hold: Duration) -> Duration {
    let talker = ticking_server().await;
    let rig = Rig::new(talker, quick(Duration::from_secs(600)));
    let mut browser = Browser::new(vec![], false).await;
    browser.connect(&rig, "s1", OPEN).await.expect("the channel opens");
    browser.dc.send(bytes::BytesMut::from(&b"A"[..])).await.unwrap();
    assert!(hears(&browser, b'A', Duration::from_secs(5)).await.is_some());
    go_quiet(&browser).await;
    until("the door holds the session", Duration::from_secs(10), || rig.door.held() == 1).await;
    tokio::time::sleep(hold).await;
    let trickle = wake(&rig, &browser, "s2", "s1").await.expect("the restart of a held session is answered");
    until("the held session has a path again", Duration::from_secs(10), || rig.door.held() == 0).await;
    browser.dc.send(bytes::BytesMut::from(&b"Z"[..])).await.unwrap();
    let heard = hears(&browser, b'Z', Duration::from_secs(90)).await;
    trickle.abort();
    let took = heard.unwrap_or_else(|| panic!("no echo within 90 s of the restart"));
    eprintln!("held {} s with bytes in flight: the echo came back {} ms after the path did", hold.as_secs(), took.as_millis());
    took
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_busy_session_held_carries_bytes_at_once_when_moved() {
    // Three of SCTP's retransmission timeouts: 1, 2 and 4 s, so the next
    // would be 8 s on.
    let took = busy_session_held(Duration::from_secs(8)).await;
    assert!(took < Duration::from_secs(3), "the echo took {took:?}: SCTP waited out its backoff");
}

/// Past the sixth timeout, where upstream rtc-sctp stopped retransmitting
/// altogether. A minute and more, so not in every run.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "takes 70 s; run with --ignored"]
async fn a_busy_session_held_past_a_minute_carries_bytes_at_once_when_moved() {
    let took = busy_session_held(Duration::from_secs(68)).await;
    assert!(took < Duration::from_secs(3), "the echo took {took:?}");
}
