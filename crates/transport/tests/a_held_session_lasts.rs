//! A phone that went silent keeps its session for the whole hold (ov-2382).
//!
//! The door holds a lost session's path for 15 minutes, but the SSH inside it
//! is sshd's, and a host may have sshd end a client that stops answering:
//! `ClientAliveInterval 30` with `ClientAliveCountMax 6`, as the owner's has,
//! did so 181 to 621 s after the path was lost. OpenSSH 10.2 asks only after
//! an interval in which nothing at all happened on the connection (measured on
//! a real sshd, reports/ov-2382), so what the daemon writes puts it off, and
//! [`Sshd`] is that rule. The clock is tokio's, paused: 16 minutes take none.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use farcooler_protocol::v1::{self, Event, Request, Response, WireEnvelope, wire_envelope};
use farcooler_protocol::{PROTOCOL_VERSION, link_hold, link_ping};
use farcooler_transport::{Connection, Handler, HandshakeConfig, Peer, serve_connection};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::broadcast;
use tokio::time::Instant;

struct Device {
    client: Option<String>,
    events: broadcast::Sender<Event>,
}

impl Handler for Device {
    fn peer(&self) -> Peer {
        Peer { client_id: self.client.clone(), scope: v1::Scope::Control }
    }
    fn events(&self) -> Option<broadcast::Receiver<Event>> {
        Some(self.events.subscribe())
    }
    async fn handle(&self, _: Request) -> Response {
        Response::default()
    }
}

/// sshd between the phone and the daemon, with the client-alive rule of
/// OpenSSH 10.2. `phone` is the phone's end, and `ended` when sshd gave it up.
struct Sshd {
    phone: tokio::io::DuplexStream,
    ended: Arc<Mutex<Option<Instant>>>,
}

fn sshd(daemon: tokio::io::DuplexStream, every: Duration, most: u32) -> Sshd {
    // Room for everything the daemon says meanwhile: the door's and sshd's own
    // buffers, which hold it until the phone is back.
    let (phone, mut client) = tokio::io::duplex(4 << 20);
    let ended = Arc::new(Mutex::new(None));
    let at = ended.clone();
    tokio::spawn(async move {
        let (mut from_daemon, mut to_daemon) = tokio::io::split(daemon);
        let (mut up, mut down) = (vec![0; 4096], vec![0; 4096]);
        let mut unanswered = 0;
        loop {
            tokio::select! {
                n = client.read(&mut up) => match n {
                    Ok(n) if n > 0 => {
                        unanswered = 0;
                        to_daemon.write_all(&up[..n]).await.unwrap();
                    }
                    _ => return,
                },
                n = from_daemon.read(&mut down) => match n {
                    Ok(n) if n > 0 => client.write_all(&down[..n]).await.unwrap(),
                    _ => return,
                },
                // A whole interval with nothing either way.
                () = tokio::time::sleep(every) => {
                    unanswered += 1;
                    if unanswered > most {
                        *at.lock().unwrap() = Some(Instant::now());
                        return;
                    }
                }
            }
        }
    });
    Sshd { phone, ended }
}

/// A phone signed in, through an sshd that gives a silent client `every` times
/// `most`, to a daemon with news for it every 47 s.
async fn signed_in(client: Option<&str>, every: u64, most: u32) -> (Connection<tokio::io::ReadHalf<tokio::io::DuplexStream>>, Arc<Mutex<Option<Instant>>>) {
    let (daemon, inside) = tokio::io::duplex(64 * 1024);
    let (events, _) = broadcast::channel(64);
    let news = events.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(47)).await;
            let _ = news.send(Event { payload: Some(v1::event::Payload::FleetChanged(v1::Empty {})), ..Default::default() });
        }
    });
    let handler = Device { client: client.map(str::to_string), events };
    tokio::spawn(async move {
        let (read, write) = tokio::io::split(daemon);
        let mut conn = Connection::new(read, write);
        let _ = serve_connection(&mut conn, &HandshakeConfig { daemon_version: "test".into() }, &handler).await;
    });
    let sshd = sshd(inside, Duration::from_secs(every), most);
    let (read, write) = tokio::io::split(sshd.phone);
    let mut phone = Connection::new(read, write);
    phone.client_handshake("phone", "test").await.expect("the phone signs in");
    (phone, sshd.ended)
}

/// Ask over the session, and wait for the answer behind everything that waited.
async fn answers(phone: &mut Connection<tokio::io::ReadHalf<tokio::io::DuplexStream>>) -> Result<(), String> {
    let request = Request { request_id: bytes::Bytes::from_static(b"back"), method: link_ping::METHOD.into(), ..Default::default() };
    let ask = WireEnvelope { protocol_version: PROTOCOL_VERSION, body: Some(wire_envelope::Body::Request(request)), ..Default::default() };
    phone.send(&ask).await.map_err(|e| e.to_string())?;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), phone.recv()).await.map_err(|_| "no answer")?.map_err(|e| e.to_string())?;
        if matches!(frame.body, Some(wire_envelope::Body::Response(r)) if r.request_id == "back") {
            return Ok(());
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_silent_phone_is_kept_for_the_whole_hold_and_answers_after_fourteen_minutes() {
    // The owner's sshd, and a stricter one.
    for (every, most) in [(30, 6), (15, 3)] {
        let (mut phone, ended) = signed_in(Some("phone-1"), every, most).await;
        tokio::time::sleep(Duration::from_secs(14 * 60)).await;
        assert!(ended.lock().unwrap().is_none(), "sshd ({every} s, {most} times) ended the held session");
        answers(&mut phone).await.expect("the same session answers after 14 minutes");

        // To the hold's own end: the path's 30 s, then the grace.
        let silent = Instant::now();
        tokio::time::sleep(Duration::from_secs(30) + link_hold::GRACE).await;
        assert!(ended.lock().unwrap().is_none(), "sshd ({every} s, {most} times) ended it before the hold did");
        // And past it, one that never came back is sshd's to end again.
        tokio::time::sleep(Duration::from_secs(10 * 60)).await;
        let at = ended.lock().unwrap().expect("a client that is gone for good is ended");
        assert!(at - silent < link_hold::GRACE + Duration::from_secs(6 * 60), "{:?}", at - silent);
    }
}

/// A phone that talks is sent nothing it didn't ask for, and neither is a
/// client of this computer's own, which no sshd watches.
#[tokio::test(start_paused = true)]
async fn only_a_silent_device_is_sent_beats() {
    for (client, asks) in [(Some("phone-1"), true), (None, false)] {
        let (mut phone, _ended) = signed_in(client, 3600, 6).await;
        let until = Instant::now() + Duration::from_secs(45);
        while Instant::now() < until {
            if asks {
                answers_with_no_beat(&mut phone).await;
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
        if !asks {
            assert!(tokio::time::timeout(Duration::from_millis(100), phone.recv()).await.is_err(), "a local client was sent something");
        }
    }
}

async fn answers_with_no_beat(phone: &mut Connection<tokio::io::ReadHalf<tokio::io::DuplexStream>>) {
    let request = Request { request_id: bytes::Bytes::from_static(b"live"), method: link_ping::METHOD.into(), ..Default::default() };
    phone.send(&WireEnvelope { protocol_version: PROTOCOL_VERSION, body: Some(wire_envelope::Body::Request(request)), ..Default::default() }).await.unwrap();
    let frame = phone.recv().await.unwrap();
    assert!(matches!(frame.body, Some(wire_envelope::Body::Response(_))), "{frame:?}");
}
