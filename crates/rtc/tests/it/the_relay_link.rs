//! The runner's WebSocket to the relay, against a WebSocket server in this
//! test standing in for ov-1534's `/v1/rtc/runner`.
//!
//! What it shows: the runner dials the right path with its token as a bearer,
//! a frame the relay sends reaches the door, the door's reply goes back up the
//! same socket as the contract's JSON, and a
//! 401 or 403 is a refusal rather than a reconnect loop.

// tungstenite's handshake callback returns its own `Result<Response,
// ErrorResponse>`; the size of that error is not this test's to change.
#![allow(clippy::result_large_err)]

use crate::common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use farcooler_rtc::link::{Closed, Pairing, connect_once};
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_frame_from_the_relay_reaches_the_door_and_its_reply_comes_back() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen: Arc<Mutex<Option<(String, String)>>> = Arc::default();
    let seen2 = seen.clone();
    let relay = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_hdr_async(tcp, move |req: &Request, resp: Response| {
            let auth = req.headers().get("authorization").map(|v| v.to_str().unwrap().to_string()).unwrap_or_default();
            *seen2.lock().unwrap() = Some((req.uri().path().to_string(), auth));
            Ok::<Response, ErrorResponse>(resp)
        })
        .await
        .unwrap();
        // An offer from a device this runner has not enrolled, as the relay
        // forwards it, and the end the door must send back.
        ws.send(Message::text(r#"{"session":"s9","type":"offer","sdp":"v=0\r\n","device":{"id":"dk","account":"u","fingerprints":["SHA256:stranger"]}}"#)).await.unwrap();
        let reply = tokio::time::timeout(Duration::from_secs(10), ws.next()).await.unwrap().unwrap().unwrap();
        ws.close(None).await.ok();
        reply.into_text().unwrap().to_string()
    });

    let echo = common::echo_server().await;
    let rig = common::Rig::new(echo, |_| {});
    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel(16);
    let door = farcooler_rtc::Door::new(farcooler_rtc::Config::new(echo), rig.enrolled.clone(), out_tx);
    let pairing = Pairing { relay: format!("http://127.0.0.1:{}", addr.port()), token: "tok-123".into() };
    let closed = tokio::time::timeout(Duration::from_secs(15), connect_once(&pairing, &door, &mut out_rx, &Default::default())).await.unwrap();
    assert_eq!(closed, Closed::Dropped, "the relay's close is a drop, to be redialed");
    let reply = relay.await.unwrap();
    assert_eq!(reply, r#"{"type":"end","session":"s9","reason":"not_enrolled"}"#);
    let (path, auth) = seen.lock().unwrap().clone().unwrap();
    assert_eq!(path, "/v1/rtc/runner");
    assert_eq!(auth, "Bearer tok-123");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_token_is_a_refusal_not_a_drop() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let _ = tokio_tungstenite::accept_hdr_async(tcp, |_: &Request, _resp: Response| {
            let mut e = ErrorResponse::new(Some("not a runner".into()));
            *e.status_mut() = StatusCode::FORBIDDEN;
            Err::<Response, ErrorResponse>(e)
        })
        .await;
    });
    let echo = common::echo_server().await;
    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel(16);
    let door = farcooler_rtc::Door::new(farcooler_rtc::Config::new(echo), common::Enrolled::one(), out_tx);
    let pairing = Pairing { relay: format!("http://127.0.0.1:{}", addr.port()), token: "old".into() };
    let closed = tokio::time::timeout(Duration::from_secs(15), connect_once(&pairing, &door, &mut out_rx, &Default::default())).await.unwrap();
    assert_eq!(closed, Closed::Refused(403));
}

/// ov-1582: a runner paired the old way is refused with 403 "not a runner"
/// every ten minutes, and the only trace was a log line. `run` now leaves the
/// status where the daemon reads it for `Host.web_link_refused`, and the next
/// socket that opens clears it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_is_left_where_the_daemon_can_say_so_until_a_socket_opens() {
    use std::sync::atomic::{AtomicU16, Ordering};
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let _ = tokio_tungstenite::accept_hdr_async(tcp, |_: &Request, _resp: Response| {
            let mut e = ErrorResponse::new(Some("not a runner".into()));
            *e.status_mut() = StatusCode::FORBIDDEN;
            Err::<Response, ErrorResponse>(e)
        })
        .await;
    });
    let echo = common::echo_server().await;
    let (out_tx, out_rx) = tokio::sync::mpsc::channel(16);
    let door = farcooler_rtc::Door::new(farcooler_rtc::Config::new(echo), common::Enrolled::one(), out_tx);
    let relay = format!("http://127.0.0.1:{}", addr.port());
    let refused: &'static AtomicU16 = Box::leak(Box::new(AtomicU16::new(0)));
    let pairing = move || Some(Pairing { relay: relay.clone(), token: "old".into() });
    let task = tokio::spawn(farcooler_rtc::link::run(pairing, door, out_rx, refused));
    let mut said = 0;
    for _ in 0..100 {
        said = refused.load(Ordering::Relaxed);
        if said != 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    task.abort();
    assert_eq!(said, 403, "the refusal was not left for the app to show");

    // The next socket that opens clears it.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
        ws.close(None).await.ok();
    });
    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel(16);
    let door = farcooler_rtc::Door::new(farcooler_rtc::Config::new(echo), common::Enrolled::one(), out_tx);
    let pairing = Pairing { relay: format!("http://127.0.0.1:{}", addr.port()), token: "new".into() };
    connect_once(&pairing, &door, &mut out_rx, refused).await;
    assert_eq!(refused.load(Ordering::Relaxed), 0, "an open socket left the old refusal standing");
}

/// What the runner logged, as text.
#[derive(Clone, Default)]
struct Sink(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Sink {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// How the stand-in relay treats the runner's dial.
enum Relay {
    /// Takes the TCP connection and never answers.
    Mute,
    Answers(StatusCode),
    /// Opens the socket, then drops the connection with no close frame.
    Vanishes,
    /// Opens the socket, then never sends a frame.
    Silent,
    Closes(u16),
    /// Nothing listens there at all.
    Gone,
}

/// Dial `relay` once at the runner's own log level, and return the lines about
/// the close. The caller's test must run on one thread: the subscriber is the
/// thread's own, and so is the paused clock that skips the long waits.
async fn closes_logged(relay: Relay) -> Vec<String> {
    let sink = Sink::default();
    let writer = sink.clone();
    let subscriber = tracing_subscriber::fmt().with_writer(move || writer.clone()).with_ansi(false).with_max_level(tracing::Level::INFO).finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    tracing::callsite::rebuild_interest_cache();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let task = tokio::spawn(async move {
        if matches!(relay, Relay::Gone) {
            return;
        }
        let (tcp, _) = listener.accept().await.unwrap();
        // Long enough on the real clock for the runner to be waiting.
        let settle = Duration::from_millis(200);
        match relay {
            Relay::Gone => {}
            Relay::Mute => {
                tokio::time::sleep(settle).await;
                tokio::time::pause();
                std::future::pending::<()>().await;
                drop(tcp);
            }
            Relay::Answers(status) => {
                let _ = tokio_tungstenite::accept_hdr_async(tcp, |_: &Request, _resp: Response| {
                    let mut e = ErrorResponse::new(None);
                    *e.status_mut() = status;
                    Err::<Response, ErrorResponse>(e)
                })
                .await;
            }
            Relay::Vanishes => drop(tokio_tungstenite::accept_async(tcp).await.unwrap()),
            Relay::Silent => {
                let _ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
                tokio::time::sleep(settle).await;
                tokio::time::pause();
                std::future::pending::<()>().await;
            }
            Relay::Closes(code) => {
                use tokio_tungstenite::tungstenite::protocol::CloseFrame;
                let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
                tokio::time::sleep(settle).await;
                ws.close(Some(CloseFrame { code: code.into(), reason: "said-by-the-relay".into() })).await.unwrap();
            }
        }
    });
    tokio::task::yield_now().await;

    let echo = common::echo_server().await;
    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel(16);
    let door = farcooler_rtc::Door::new(farcooler_rtc::Config::new(echo), common::Enrolled::one(), out_tx);
    let pairing = Pairing { relay: format!("http://127.0.0.1:{port}"), token: "secret-token".into() };
    connect_once(&pairing, &door, &mut out_rx, &Default::default()).await;
    task.abort();

    let log = String::from_utf8(sink.0.lock().unwrap().clone()).unwrap();
    assert!(!log.contains("secret-token"), "the token reached the log: {log}");
    assert!(!log.contains("said-by-the-relay"), "the relay's own text reached the log: {log}");
    log.lines().filter(|l| l.contains("the relay socket closed")).map(str::to_string).collect()
}

fn up_ms(line: &str) -> u64 {
    line.split("up_ms=").nth(1).and_then(|r| r.split_whitespace().next()).and_then(|n| n.parse().ok()).unwrap_or_else(|| panic!("no up_ms: {line}"))
}

/// ov-1610: the runner's socket came back four times in a day and the log
/// could not say why. Every close now logs one info line with its cause and
/// how long the socket was up.
#[tokio::test]
async fn each_close_logs_one_line_with_its_cause_and_how_long_it_was_up() {
    for (relay, cause) in [
        (Relay::Answers(StatusCode::SERVICE_UNAVAILABLE), "cause=http-503 "),
        (Relay::Answers(StatusCode::FORBIDDEN), "cause=http-403 "),
        (Relay::Gone, "cause=dial-error "),
        (Relay::Vanishes, "cause=read-error "),
    ] {
        let lines = closes_logged(relay).await;
        assert_eq!(lines.len(), 1, "{cause}: {lines:?}");
        assert!(lines[0].contains(cause) && lines[0].contains("INFO"), "{cause}: {lines:?}");
        up_ms(&lines[0]);
    }
    let lines = closes_logged(Relay::Closes(4000)).await;
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("cause=relay-close ") && lines[0].contains("code=4000"), "{lines:?}");
    assert!((100..10_000).contains(&up_ms(&lines[0])), "{lines:?}");
}

#[tokio::test]
async fn a_relay_that_never_answers_the_dial_logs_a_dial_timeout() {
    let lines = closes_logged(Relay::Mute).await;
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("cause=dial-timeout up_ms=0"), "{lines:?}");
}

#[tokio::test]
async fn a_relay_that_goes_quiet_logs_a_pong_timeout() {
    let lines = closes_logged(Relay::Silent).await;
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("cause=pong-timeout "), "{lines:?}");
    assert!(up_ms(&lines[0]) >= 75_000, "{lines:?}");
}
