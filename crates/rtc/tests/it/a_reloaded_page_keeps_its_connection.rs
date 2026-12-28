//! A page that reloads takes up the connection to sshd the last one left
//! (ov-1898, `keep.rs`), so its SSH session, and the login on it, go on.
//!
//! sshd is an echo server that counts its connections: one, however many pages
//! carried it. The frames are written out here rather than taken from the
//! crate, so a change to the wire the browser speaks fails.

use crate::common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use bytes::BytesMut;
use common::{Browser, Rig, until};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use webrtc::data_channel::DataChannelEvent;

const OPEN: Duration = Duration::from_secs(10);
const NEW: &str = "fc-keep.1";
const RESUME: &str = "fc-resume.1";
const HELLO: u8 = 0x10;
const RESUMED: u8 = 0x12;
const GONE: u8 = 0x13;

/// An echo server, and how many connections it took and how many are open.
async fn counting_echo() -> (SocketAddr, Arc<AtomicUsize>, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (taken, open) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let (t, o) = (taken.clone(), open.clone());
    tokio::spawn(async move {
        while let Ok((mut s, _)) = listener.accept().await {
            t.fetch_add(1, Ordering::SeqCst);
            o.fetch_add(1, Ordering::SeqCst);
            let o = o.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 64 * 1024];
                while let Ok(n) = s.read(&mut buf).await {
                    if n == 0 || s.write_all(&buf[..n]).await.is_err() {
                        break;
                    }
                }
                o.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    (addr, taken, open)
}

async fn send(b: &Browser, kind: u8, body: &[u8]) {
    let mut m = BytesMut::from(&[kind][..]);
    m.extend_from_slice(body);
    b.dc.send(m).await.expect("send a frame");
}

/// The next message from the runner, or `None` once the channel is over.
/// `what` names the message waited for, for a runner that stays quiet.
async fn hear(b: &Browser, what: &str) -> Option<Vec<u8>> {
    loop {
        let Ok(event) = tokio::time::timeout(OPEN, b.dc.poll()).await else {
            panic!("the runner says nothing, waiting for {what}; came before the channel opened: {:?}", b.early);
        };
        match event {
            Some(DataChannelEvent::OnMessage(m)) => return Some(m.data.to_vec()),
            Some(DataChannelEvent::OnClose) | None => return None,
            Some(_) => {}
        }
    }
}

/// `n` bytes of sshd's output, whatever messages they come in.
async fn output(b: &Browser, n: usize) -> Vec<u8> {
    let mut got = Vec::new();
    while got.len() < n {
        let m = hear(b, "output").await.expect("more output");
        if m[0] == 0 {
            got.extend_from_slice(&m[1..]);
        }
    }
    got
}

/// A page with a stream of its own, and the stream's token.
async fn first_page(rig: &Rig, session: &str) -> (Browser, Vec<u8>) {
    let mut b = Browser::speaking(NEW).await;
    b.connect(rig, session, OPEN).await.expect("the channel opens");
    let hello = hear(&b, "the hello").await.expect("a hello");
    assert_eq!((hello[0], hello.len()), (HELLO, 33));
    (b, hello[1..].to_vec())
}

/// A page that asks to take `token` up, having `has` bytes of its output.
async fn next_page(rig: &Rig, session: &str, fingerprint: &str, token: &[u8], has: u64) -> (Browser, Vec<u8>) {
    let mut b = Browser::speaking(RESUME).await;
    b.connect_as(rig, session, fingerprint, OPEN).await.expect("the channel opens");
    send(&b, 0x11, &[token, &has.to_be_bytes()].concat()).await;
    let answer = hear(&b, "the answer to a resume").await.expect("an answer");
    (b, answer)
}

async fn leaves(b: &Browser) {
    let _ = b.dc.close().await;
    let _ = b.pc.close().await;
}

fn resumed(arrived: u64) -> Vec<u8> {
    [&[RESUMED][..], &arrived.to_be_bytes()].concat()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_next_page_goes_on_with_every_byte_in_place() {
    let (sshd, taken, open) = counting_echo().await;
    let rig = Rig::new(sshd, |_| {});
    let (page, token) = first_page(&rig, "a").await;
    send(&page, 0, b"hello").await;
    assert_eq!(output(&page, 5).await, b"hello");

    leaves(&page).await;
    until("the stream was not kept", OPEN, || rig.door.live() == 0 && rig.door.parked() == 1).await;

    // It had three bytes when it went: the runner sends the other two again,
    // and says it has all five of the page's.
    let (page, answer) = next_page(&rig, "b", common::FINGERPRINT, &token, 3).await;
    assert_eq!(answer, resumed(5));
    assert_eq!(output(&page, 2).await, b"lo");
    send(&page, 0, b" again").await;
    assert_eq!(output(&page, 6).await, b" again");
    assert_eq!(rig.door.parked(), 0);

    // And once more, with more output than one window in between.
    let big: Vec<u8> = (0..3_000_000u32).map(|i| (i % 251) as u8).collect();
    let half = big.len() / 4;
    for part in big[..half].chunks(16 * 1024 - 1) {
        send(&page, 0, part).await;
    }
    let first = output(&page, 500_000).await;
    leaves(&page).await;
    until("the stream was not kept again", OPEN, || rig.door.parked() == 1).await;
    let (page, answer) = next_page(&rig, "c", common::FINGERPRINT, &token, 11 + first.len() as u64).await;
    assert_eq!(answer[0], RESUMED);
    let arrived = u64::from_be_bytes(answer[1..].try_into().unwrap()) - 11;
    // What the runner had not taken, the page sends again; acks open its window.
    let mut all = first;
    for part in big[arrived as usize..].chunks(16 * 1024 - 1) {
        send(&page, 0, part).await;
    }
    while all.len() < big.len() {
        all.extend(output(&page, 1).await);
        send(&page, 1, &(11 + all.len() as u64).to_be_bytes()).await;
    }
    assert!(all == big, "the bytes across two tunnels are not the bytes sent");
    assert_eq!((taken.load(Ordering::SeqCst), open.load(Ordering::SeqCst)), (1, 1), "sshd saw more than one connection");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_the_same_device_with_the_token_takes_one_up() {
    let (sshd, _, open) = counting_echo().await;
    let rig = Rig::new(sshd, |_| {});
    rig.enrolled.0.lock().unwrap().insert("SHA256:another".into(), "dev-2".into());
    let (page, token) = first_page(&rig, "a").await;
    leaves(&page).await;
    until("the stream was not kept", OPEN, || rig.door.parked() == 1).await;

    let (_b, answer) = next_page(&rig, "b", "SHA256:another", &token, 0).await;
    assert_eq!(answer, [GONE], "another enrolled device took the stream up with a stolen token");
    let (_c, answer) = next_page(&rig, "c", common::FINGERPRINT, &[7; 32], 0).await;
    assert_eq!(answer, [GONE], "a token nobody was given took a stream up");
    let (_d, answer) = next_page(&rig, "d", common::FINGERPRINT, &token, 0).await;
    assert_eq!(answer, resumed(0), "the refusals cost the page that held it its stream");
    assert_eq!(open.load(Ordering::SeqCst), 1);
}

/// A tab that stopped answering still holds its session: another takes the
/// stream from it without waiting for the runner to notice.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stream_still_carried_moves_to_the_page_that_asks() {
    let (sshd, taken, _) = counting_echo().await;
    let rig = Rig::new(sshd, |_| {});
    let (mut old, token) = first_page(&rig, "a").await;
    let (page, answer) = next_page(&rig, "b", common::FINGERPRINT, &token, 0).await;
    assert_eq!(answer, resumed(0));
    assert_eq!(old.ended(OPEN).await.as_deref(), Some("replaced"));
    until("the old session stayed", OPEN, || rig.door.live() == 1).await;
    send(&page, 0, b"x").await;
    assert_eq!(output(&page, 1).await, b"x");
    assert_eq!(taken.load(Ordering::SeqCst), 1);
}

/// A stream ends when it did before: on a goodbye, a revoke, a stop, its
/// lifetime, and once nobody has come for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_kept_stream_is_not_kept_past_what_ended_it_before() {
    type Tweak = fn(&mut farcooler_rtc::Config);
    let cases: [(&str, Tweak); 5] = [
        ("bye", |_| {}),
        ("revoke", |c| c.recheck = Duration::from_millis(200)),
        ("stop", |_| {}),
        ("lifetime", |c| c.lifetime = Duration::from_secs(3)),
        ("nobody came", |c| c.keep = Duration::from_secs(1)),
    ];
    for (case, tweak) in cases {
        let (sshd, _, open) = counting_echo().await;
        let rig = Rig::new(sshd, tweak);
        let (page, token) = first_page(&rig, "a").await;
        if case == "bye" {
            send(&page, 2, &[]).await;
        } else {
            leaves(&page).await;
            until("the stream was not kept", OPEN, || rig.door.parked() == 1).await;
            assert_eq!(open.load(Ordering::SeqCst), 1, "{case}");
        }
        match case {
            "revoke" => rig.enrolled.revoke_all(),
            "stop" => rig.door.shut(),
            _ => {}
        }
        until(case, OPEN, || open.load(Ordering::SeqCst) == 0 && rig.door.parked() == 0).await;
        if case == "bye" || case == "nobody came" {
            let (_b, answer) = next_page(&rig, "b", common::FINGERPRINT, &token, 0).await;
            assert_eq!(answer, [GONE], "{case}");
        }
    }
}

/// The lifetime counts from the login, not from the last page.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn taking_a_stream_up_does_not_make_it_younger() {
    // The second page must ask before the stream's lifetime is out, and a
    // connection alone takes well over a second here, so leave it seconds.
    const LIFETIME: Duration = Duration::from_secs(8);
    const AWAY: Duration = Duration::from_secs(3);
    let (sshd, _, open) = counting_echo().await;
    let rig = Rig::new(sshd, |c| c.lifetime = LIFETIME);
    let born = std::time::Instant::now();
    let (page, token) = first_page(&rig, "a").await;
    tokio::time::sleep(AWAY).await;
    leaves(&page).await;
    let (mut page, answer) = next_page(&rig, "b", common::FINGERPRINT, &token, 0).await;
    assert_eq!(answer, resumed(0));
    assert_eq!(page.ended(OPEN).await.as_deref(), Some("lifetime"));
    // Counted from the second page, it could not have ended before this.
    assert!(born.elapsed() < AWAY + LIFETIME, "it lived {:?}", born.elapsed());
    until("sshd's connection stayed", OPEN, || open.load(Ordering::SeqCst) == 0).await;
}

/// No device keeps more waiting than it may hold live.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_streams_waiting_are_bounded() {
    let (sshd, taken, open) = counting_echo().await;
    let rig = Rig::new(sshd, |c| c.max_per_device = 2);
    for n in 0..4 {
        let (page, _) = first_page(&rig, &format!("s{n}")).await;
        leaves(&page).await;
        until("a session stayed", OPEN, || rig.door.live() == 0).await;
    }
    until("more than two wait", OPEN, || rig.door.parked() == 2 && open.load(Ordering::SeqCst) == 2).await;
    assert_eq!(taken.load(Ordering::SeqCst), 4);
}
