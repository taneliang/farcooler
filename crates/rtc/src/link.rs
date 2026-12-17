//! The runner's WebSocket to the relay, which carries signaling both ways.
//!
//! `GET <relay>/v1/rtc/runner` with `Authorization: Bearer <daemon token>`
//! (ov-1534). The relay finds this runner by the token, so the socket reaches
//! this runner's own Durable Object and nothing else. A second connection
//! replaces the first (close 4000), `ping` is answered `pong`, and anything
//! the relay cannot use it drops without an error frame.
//!
//! Outbound only: the runner dials, nothing listens. A dropped socket is
//! redialed with backoff; sessions already up keep running, since their bytes
//! go peer to peer and only their trickle used the socket.

use std::sync::atomic::{AtomicU16, Ordering};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderValue, StatusCode};

use crate::door::Door;
use crate::signal::{Inbound, Outbound};

/// Where and as whom the runner signs in. Read again before every dial, so a
/// runner paired while it runs comes online without a restart.
#[derive(Clone, PartialEq, Eq)]
pub struct Pairing {
    /// The relay's https origin, or http on loopback.
    pub relay: String,
    pub token: String,
}

impl std::fmt::Debug for Pairing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Pairing").field("relay", &self.relay).field("token", &"<hidden>").finish()
    }
}

/// The socket's URL for a relay origin: https becomes wss, and http is allowed
/// only on this computer, so the token never crosses a network in the clear.
pub fn socket_url(relay: &str) -> Option<String> {
    let relay = relay.trim().trim_end_matches('/');
    if let Some(rest) = relay.strip_prefix("https://") {
        return Some(format!("wss://{rest}/v1/rtc/runner"));
    }
    let rest = relay.strip_prefix("http://")?;
    let host = rest.split('/').next()?;
    let name = host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host);
    matches!(name, "127.0.0.1" | "localhost" | "[::1]").then(|| format!("ws://{rest}/v1/rtc/runner"))
}

/// How often the runner pings an idle socket.
const PING_EVERY: Duration = Duration::from_secs(30);
/// No frame at all for this long and the socket is taken for dead.
const SILENT_FOR: Duration = Duration::from_secs(75);
/// How long a runner waits when the relay refuses its token.
const REFUSED_WAIT: Duration = Duration::from_secs(600);
/// How long a runner with no pairing waits before looking again.
const UNPAIRED_WAIT: Duration = Duration::from_secs(60);
/// The most a stopping runner's link waits for its sessions' ends to go out.
const STOP_FLUSH: Duration = Duration::from_secs(1);

/// Why one connection ended.
#[derive(Debug, PartialEq, Eq)]
pub enum Closed {
    /// The relay said 401 or 403: this token is not a runner's.
    Refused(u16),
    /// Anything else: a network drop, a close frame, a replacement.
    Dropped,
    /// The runner is stopping.
    Stopping,
}

/// Keep the socket up for as long as the runner runs. `pairing` is asked
/// before every dial; `out` is what `door` sends. `refused` holds the status
/// of the relay's last refusal while there is one (0 otherwise), so the
/// daemon can say so where a person looks (ov-1582). Returns only once
/// [`Door::shut`] is called, with the ends it sent by then delivered.
pub async fn run(pairing: impl Fn() -> Option<Pairing>, door: Door, mut out: mpsc::Receiver<Outbound>, refused: &AtomicU16) {
    let mut backoff = Duration::from_secs(1);
    loop {
        if door.is_shut() {
            return;
        }
        let Some(p) = pairing() else {
            refused.store(0, Ordering::Relaxed);
            drain_for(&mut out, UNPAIRED_WAIT, &door, || false).await;
            continue;
        };
        let started = std::time::Instant::now();
        let closed = connect_once(&p, &door, &mut out, refused).await;
        let wait = match closed {
            Closed::Stopping => return,
            Closed::Refused(status) => {
                tracing::warn!(status, "the relay refused this runner's token for web sessions");
                refused.store(status, Ordering::Relaxed);
                // Over as soon as the runner is paired again (a new connect or join
                // saves a new token), not only at the end of the wait.
                drain_for(&mut out, REFUSED_WAIT, &door, || pairing().is_none_or(|now| now != p)).await;
                continue;
            }
            Closed::Dropped => {
                if started.elapsed() > Duration::from_secs(60) {
                    backoff = Duration::from_secs(1);
                }
                let wait = backoff;
                backoff = (backoff * 2).min(Duration::from_secs(60));
                wait
            }
        };
        drain_for(&mut out, wait, &door, || false).await;
    }
}

/// Wait, dropping what sessions send meanwhile: with no socket there is
/// nowhere to send it, and a stale candidate is worse than none. Returns
/// early once `done` says so, which it is asked every few seconds, and at
/// once when the door shuts.
async fn drain_for(out: &mut mpsc::Receiver<Outbound>, wait: Duration, door: &Door, done: impl Fn() -> bool) {
    let until = tokio::time::Instant::now() + wait;
    let mut look = tokio::time::interval(Duration::from_secs(5));
    loop {
        tokio::select! {
            _ = tokio::time::sleep_until(until) => return,
            _ = door.shutting() => return,
            _ = look.tick() => if done() { return },
            m = out.recv() => if m.is_none() { tokio::time::sleep_until(until).await; return },
        }
    }
}

/// One connection, from dial to close.
pub async fn connect_once(p: &Pairing, door: &Door, out: &mut mpsc::Receiver<Outbound>, refused: &AtomicU16) -> Closed {
    let Some(url) = socket_url(&p.relay) else {
        tracing::warn!(relay = %p.relay, "the relay address is not https; no web sessions");
        return Closed::Refused(0);
    };
    let Ok(mut request) = url.as_str().into_client_request() else { return Closed::Dropped };
    let Ok(auth) = HeaderValue::from_str(&format!("Bearer {}", p.token)) else { return Closed::Refused(0) };
    request.headers_mut().insert("authorization", auth);

    let dialed = tokio::select! {
        dialed = tokio::time::timeout(Duration::from_secs(20), tokio_tungstenite::connect_async(request)) => dialed,
        _ = door.shutting() => return Closed::Stopping,
    };
    let ws = match dialed {
        Ok(Ok((ws, _))) => ws,
        Ok(Err(tokio_tungstenite::tungstenite::Error::Http(response))) => {
            let status = response.status();
            if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
                return Closed::Refused(status.as_u16());
            }
            tracing::debug!(status = status.as_u16(), "the relay did not open the web session socket");
            return Closed::Dropped;
        }
        Ok(Err(error)) => {
            tracing::debug!(%error, "could not reach the relay for web sessions");
            return Closed::Dropped;
        }
        Err(_) => return Closed::Dropped,
    };
    refused.store(0, Ordering::Relaxed);
    tracing::info!("listening for web sessions through the relay");
    let (mut tx, mut rx) = ws.split();
    let mut ping = tokio::time::interval_at(tokio::time::Instant::now() + PING_EVERY, PING_EVERY);
    let mut heard = tokio::time::Instant::now();
    loop {
        tokio::select! {
            _ = door.shutting() => {
                // The sessions `shut` ended say so as they go; give them a
                // moment to, then hang up, so the relay tells the next tab
                // the runner is offline rather than routing its offer here.
                let until = tokio::time::Instant::now() + STOP_FLUSH;
                while door.live() > 0 && tokio::time::Instant::now() < until {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                while let Ok(msg) = out.try_recv() {
                    if tx.send(Message::text(msg.to_text())).await.is_err() {
                        break;
                    }
                }
                let _ = tokio::time::timeout(STOP_FLUSH, tx.send(Message::Close(None))).await;
                return Closed::Stopping;
            }
            frame = rx.next() => match frame {
                Some(Ok(Message::Text(text))) => {
                    heard = tokio::time::Instant::now();
                    if let Some(msg) = Inbound::parse(text.as_str()) {
                        door.handle(msg).await;
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return Closed::Dropped,
                Some(Ok(_)) => heard = tokio::time::Instant::now(),
            },
            msg = out.recv() => match msg {
                Some(msg) => {
                    if tx.send(Message::text(msg.to_text())).await.is_err() {
                        return Closed::Dropped;
                    }
                }
                None => return Closed::Dropped,
            },
            _ = ping.tick() => {
                if heard.elapsed() > SILENT_FOR {
                    return Closed::Dropped;
                }
                if tx.send(Message::text("ping")).await.is_err() {
                    return Closed::Dropped;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_token_never_crosses_a_network_in_the_clear() {
        assert_eq!(socket_url("https://relay.farcooler.com/").as_deref(), Some("wss://relay.farcooler.com/v1/rtc/runner"));
        assert_eq!(socket_url("http://127.0.0.1:8787").as_deref(), Some("ws://127.0.0.1:8787/v1/rtc/runner"));
        assert_eq!(socket_url("http://localhost:8787").as_deref(), Some("ws://localhost:8787/v1/rtc/runner"));
        for bad in ["http://relay.farcooler.com", "http://127.0.0.1.evil.example", "ftp://localhost", "relay"] {
            assert_eq!(socket_url(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_token_is_not_in_debug_output() {
        let p = Pairing { relay: "https://r".into(), token: "secret-token".into() };
        assert!(!format!("{p:?}").contains("secret-token"));
    }
}
