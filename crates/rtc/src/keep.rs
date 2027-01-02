//! One sshd byte stream that outlives the tunnel it came over (ov-1898).
//!
//! A browser holds its SSH connection in a SharedWorker, which has no WebRTC:
//! a tab carries the data channel for it. When that tab reloads or closes, its
//! peer connection goes, and with it, before this, the TCP connection to sshd
//! and the SSH login on it, so the next page cost a passkey touch. Here the
//! stream is kept for [`crate::door::Config::keep`] after its channel goes, and
//! a new data channel may take it up where it stopped. SSH never notices.
//!
//! **This authenticates nobody, and no login is skipped.** What is kept is one
//! SSH connection sshd already authenticated. Whoever takes it up must be the
//! same enrolled device (the door checked the offer, as for any session), must
//! know the 32 random bytes the first channel was given inside DTLS, and must
//! still hold the SSH session's keys: bytes from anybody else fail SSH's own
//! check and end it. A revoke ends a kept stream as it ends a live one, and the
//! stream's lifetime counts from its first offer, so a page that keeps taking
//! one up still signs in again within [`crate::door::Config::lifetime`].
//!
//! # The wire
//!
//! A channel whose `protocol` is [`NEW`] or [`RESUME`] carries one frame in
//! each message: a kind, then its body. Any other `ssh` channel carries sshd's
//! bytes bare, as before. A runner older than this ignores `protocol`, so the
//! page tells the two apart by the first message: sshd's starts `SSH-`.
//!
//! | Kind | From | Body |
//! | --- | --- | --- |
//! | `0` data | both | sshd's bytes, or ssh's |
//! | `1` ack | both | `u64`: how many bytes have arrived in all |
//! | `2` bye | both | none: the stream is over, so don't keep it |
//! | `0x10` hello | runner | the stream's 32-byte token. First on `NEW` |
//! | `0x11` resume | page | the token, then a `u64` as in ack. First on `RESUME` |
//! | `0x12` resumed | runner | a `u64` as in ack. Data follows from there |
//! | `0x13` gone | runner | none: there is no such stream |
//!
//! Each side holds what it sent until it is acked, and sends it again from
//! where the other stopped when a channel takes the stream up.

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use bytes::{Buf, BytesMut};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::{Notify, mpsc};
use webrtc::data_channel::{DataChannel, DataChannelEvent};

use crate::door::{Done, Enrollment};
use crate::signal::{ended_by, reason};

/// The channel `protocol` that starts a stream that may be kept.
pub const NEW: &str = "fc-keep.1";
/// The channel `protocol` that takes a kept one up.
pub const RESUME: &str = "fc-resume.1";

const DATA: u8 = 0;
const ACK: u8 = 1;
const BYE: u8 = 2;
const HELLO: u8 = 0x10;
const TAKE_UP: u8 = 0x11;
const RESUMED: u8 = 0x12;
const GONE: u8 = 0x13;

/// The most of sshd's output held unacked. Past it sshd isn't read, so a page
/// that stops acking pushes back on sshd rather than on this runner's memory.
const WINDOW: usize = 1024 * 1024;
/// How many bytes arrive between two acks. Far less than either side's window.
const ACK_EVERY: u64 = 32 * 1024;
/// The most one message carries, its kind included: what every browser takes.
const MESSAGE: usize = 16 * 1024;
/// How long a channel that says it takes a stream up has to name it.
const NAME_WAIT: Duration = Duration::from_secs(10);

pub type Token = [u8; 32];

fn new_token() -> Token {
    let mut token = [0; 32];
    token[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    token[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    token
}

fn frame(kind: u8, body: &[u8]) -> BytesMut {
    let mut out = BytesMut::with_capacity(1 + body.len());
    out.extend_from_slice(&[kind]);
    out.extend_from_slice(body);
    out
}

/// A `u64` body, big-endian.
fn count(body: &[u8]) -> Option<u64> {
    body.try_into().ok().map(u64::from_be_bytes)
}

/// A session whose channel carries a stream.
struct Carrier {
    session: String,
    dc: Arc<dyn DataChannel>,
    /// How much of sshd's output the page has, when it takes the stream up.
    has: Option<u64>,
    /// Told once, why the session should end.
    done: mpsc::Sender<Done>,
}

enum Msg {
    Carry(Carrier),
    /// The session ended with nobody to carry on: end the stream too.
    End { session: String },
    /// The session's connection went. Keep the stream for another.
    Left { session: String },
    /// Whoever carries it, or nobody: end it.
    Drop,
}

struct Entry {
    client_id: String,
    tell: mpsc::Sender<Msg>,
    /// Since when no channel has carried it.
    parked: Option<Instant>,
}

/// What a stream may do, from the door's [`crate::door::Config`].
#[derive(Clone)]
pub(crate) struct Limits {
    pub keep: Duration,
    pub idle: Duration,
    pub recheck: Duration,
    pub lifetime: Duration,
    /// The most kept with no channel: for one device, and in all.
    pub per_device: usize,
    pub total: usize,
}

/// The door's streams that may be kept.
pub(crate) struct Kept {
    streams: Mutex<HashMap<Token, Entry>>,
    limits: Limits,
    enrollment: Arc<dyn Enrollment>,
}

/// One session's hold on the stream its channel carries.
#[derive(Clone)]
pub(crate) struct Hold {
    session: String,
    tell: Arc<Mutex<Option<mpsc::Sender<Msg>>>>,
}

impl Hold {
    pub fn new(session: &str) -> Hold {
        Hold { session: session.into(), tell: Arc::default() }
    }

    /// The session is over. `keep` says whether another may carry the stream
    /// on; this session's word counts only while it is the one carrying it.
    pub async fn release(&self, keep: bool) {
        let tell = self.tell.lock().unwrap().take();
        if let Some(tell) = tell {
            let session = self.session.clone();
            let _ = tell.send(if keep { Msg::Left { session } } else { Msg::End { session } }).await;
        }
    }
}

impl Kept {
    pub fn new(limits: Limits, enrollment: Arc<dyn Enrollment>) -> Arc<Kept> {
        Arc::new(Kept { streams: Mutex::default(), limits, enrollment })
    }

    /// How many streams wait with no channel.
    pub fn parked(&self) -> usize {
        self.streams.lock().unwrap().values().filter(|e| e.parked.is_some()).count()
    }

    /// End every stream, carried or not: the runner is stopping.
    pub fn drop_all(&self) {
        for (_, entry) in self.streams.lock().unwrap().drain() {
            let _ = entry.tell.try_send(Msg::Drop);
        }
    }

    /// Carry a new stream to sshd over `dc`. `born` is when the session's
    /// offer came.
    pub fn start(self: &Arc<Self>, who: Who, dc: Arc<dyn DataChannel>, tcp: TcpStream, born: Instant, hold: &Hold, done: mpsc::Sender<Done>) {
        let _ = tcp.set_nodelay(true);
        let (rd, wr) = tcp.into_split();
        let token = new_token();
        let (tell, told) = mpsc::channel(16);
        *hold.tell.lock().unwrap() = Some(tell.clone());
        self.streams.lock().unwrap().insert(token, Entry { client_id: who.client_id.clone(), tell, parked: None });
        let stream = Stream {
            token,
            who,
            kept: self.clone(),
            rd,
            wr,
            out: Mutex::default(),
            acked: Notify::new(),
            arrived: 0,
            unwritten: BytesMut::new(),
            end_by: tokio::time::Instant::from_std(born) + self.limits.lifetime,
            told,
        };
        tokio::spawn(stream.run(Carrier { session: hold.session.clone(), dc, has: None, done }));
    }

    /// `dc` says it takes a kept stream up: hear which, and hand it over if
    /// this device holds it.
    pub fn take_up(self: &Arc<Self>, client_id: String, dc: Arc<dyn DataChannel>, hold: Hold, done: mpsc::Sender<Done>) {
        let kept = self.clone();
        tokio::spawn(async move {
            let named = tokio::time::timeout(NAME_WAIT, async {
                loop {
                    match dc.poll().await {
                        Some(DataChannelEvent::OnMessage(m)) => {
                            let m = &m.data;
                            let token: Option<Token> = (m.len() == 41 && m[0] == TAKE_UP).then(|| m[1..33].try_into().unwrap());
                            return token.zip(count(m.get(33..).unwrap_or(&[])));
                        }
                        Some(DataChannelEvent::OnClose) | None => return None,
                        Some(_) => {}
                    }
                }
            })
            .await
            .ok()
            .flatten();
            let found = named.and_then(|(token, has)| {
                let streams = kept.streams.lock().unwrap();
                let entry = streams.get(&token).filter(|e| e.client_id == client_id)?;
                Some((entry.tell.clone(), has))
            });
            if let Some((tell, has)) = found {
                *hold.tell.lock().unwrap() = Some(tell.clone());
                let carrier = Carrier { session: hold.session.clone(), dc: dc.clone(), has: Some(has), done: done.clone() };
                if tell.send(Msg::Carry(carrier)).await.is_ok() {
                    return;
                }
            }
            say_gone(&dc, &done).await;
        });
    }

    /// Note that nothing carries `token` now, and end the streams that have
    /// waited longest past the limits.
    fn park(&self, token: &Token) {
        let mut streams = self.streams.lock().unwrap();
        let Some(entry) = streams.get_mut(token) else { return };
        entry.parked = Some(Instant::now());
        let client_id = entry.client_id.clone();
        for (device, most) in [(Some(client_id), self.limits.per_device), (None, self.limits.total)] {
            let mut waiting: Vec<(Instant, Token)> = streams
                .iter()
                .filter(|(_, e)| device.as_ref().is_none_or(|d| *d == e.client_id))
                .filter_map(|(t, e)| e.parked.map(|at| (at, *t)))
                .collect();
            waiting.sort();
            let over = waiting.len().saturating_sub(most);
            for (_, token) in waiting.into_iter().take(over) {
                if let Some(entry) = streams.remove(&token) {
                    let _ = entry.tell.try_send(Msg::Drop);
                }
            }
        }
    }

    fn carried(&self, token: &Token) {
        if let Some(entry) = self.streams.lock().unwrap().get_mut(token) {
            entry.parked = None;
        }
    }
}

async fn say_gone(dc: &Arc<dyn DataChannel>, done: &mpsc::Sender<Done>) {
    let _ = dc.send(frame(GONE, &[])).await;
    // Left open for the page to close: closing it here can beat the word.
    tokio::time::sleep(Duration::from_secs(2)).await;
    let _ = dc.close().await;
    let _ = done.send((reason::CLOSED, ended_by::RUNNER)).await;
}

/// The device a stream belongs to.
pub(crate) struct Who {
    pub client_id: String,
    pub fingerprints: Vec<String>,
}

/// sshd's output the page has not acked.
#[derive(Default)]
struct Out {
    held: VecDeque<u8>,
    /// Where `held` starts in the stream.
    from: u64,
}

impl Out {
    fn end(&self) -> u64 {
        self.from + self.held.len() as u64
    }
    /// The page has everything before `to`. False for a count that can't be.
    fn acked(&mut self, to: u64) -> bool {
        if to < self.from || to > self.end() {
            return false;
        }
        self.held.drain(..(to - self.from) as usize);
        self.from = to;
        true
    }
    /// One message's worth from `at`.
    fn part_at(&self, at: u64) -> Vec<u8> {
        self.held.iter().skip((at - self.from) as usize).take(MESSAGE - 1).copied().collect()
    }
}

/// Why a channel stopped carrying the stream.
enum Stop {
    /// The channel, or its whole connection, went: keep the stream.
    Gone,
    /// The stream is over, and why.
    Over(Done),
    /// Another channel takes it up.
    Taken(Carrier),
}

struct Stream {
    token: Token,
    who: Who,
    kept: Arc<Kept>,
    rd: OwnedReadHalf,
    wr: OwnedWriteHalf,
    out: Mutex<Out>,
    /// Told when the page acks, which may open the window.
    acked: Notify,
    /// How many bytes have arrived from the page in all.
    arrived: u64,
    /// Those sshd has not taken yet.
    unwritten: BytesMut,
    end_by: tokio::time::Instant,
    told: mpsc::Receiver<Msg>,
}

impl Stream {
    async fn run(mut self, first: Carrier) {
        let mut carrier = first;
        let why = loop {
            match self.carry(&carrier).await {
                Stop::Over(why) => {
                    let _ = carrier.dc.send(frame(BYE, &[])).await;
                    let _ = carrier.dc.close().await;
                    let _ = carrier.done.try_send(why);
                    break why.0;
                }
                Stop::Taken(next) => {
                    let _ = carrier.done.try_send((reason::REPLACED, ended_by::PHONE));
                    let _ = carrier.dc.close().await;
                    carrier = next;
                }
                Stop::Gone => {
                    let _ = carrier.done.try_send((reason::CLOSED, ended_by::PHONE));
                    let _ = carrier.dc.close().await;
                    let at = Instant::now();
                    self.kept.park(&self.token);
                    tracing::info!(session = %carrier.session, device = %self.who.client_id, keep_s = self.kept.limits.keep.as_secs(), "a web session's tunnel went; keeping its SSH connection for the next");
                    match self.wait(&carrier.session).await {
                        Ok(next) => {
                            self.kept.carried(&self.token);
                            tracing::info!(session = %next.session, device = %self.who.client_id, parked_ms = at.elapsed().as_millis() as u64, "a web session took up a kept SSH connection");
                            carrier = next;
                        }
                        Err(why) => break why,
                    }
                }
            }
        };
        self.kept.streams.lock().unwrap().remove(&self.token);
        tracing::info!(device = %self.who.client_id, why, "a kept SSH connection ended");
        // One that asked as this ended is told so.
        self.told.close();
        while let Some(msg) = self.told.recv().await {
            if let Msg::Carry(c) = msg {
                say_gone(&c.dc, &c.done).await;
            }
        }
    }

    /// Whether the device may still hold a session here.
    async fn enrolled(&self) -> bool {
        self.kept.enrollment.enrolled(&self.who.fingerprints).await.as_deref() == Some(self.who.client_id.as_str())
    }

    /// Nothing carries the stream: wait for a channel that does, or say why
    /// it is over.
    async fn wait(&mut self, last: &str) -> Result<Carrier, &'static str> {
        let until = (tokio::time::Instant::now() + self.kept.limits.keep).min(self.end_by);
        let every = self.kept.limits.recheck;
        let mut recheck = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
        loop {
            tokio::select! {
                msg = self.told.recv() => match msg {
                    Some(Msg::Carry(next)) => return Ok(next),
                    Some(Msg::Drop) | None => return Err(reason::STOPPING),
                    // The session that carried it last, ending for good.
                    Some(Msg::End { session }) if session == last => return Err(reason::CLOSED),
                    Some(Msg::End { .. } | Msg::Left { .. }) => {}
                },
                _ = tokio::time::sleep_until(until) => return Err(reason::TIMEOUT),
                _ = recheck.tick() => if !self.enrolled().await {
                    return Err(reason::REVOKED);
                }
            }
        }
    }

    /// Carry the stream over `carrier` until something stops it.
    async fn carry(&mut self, carrier: &Carrier) -> Stop {
        let dc = &carrier.dc;
        // Where this channel's data starts, and what it is told first.
        let start = match carrier.has {
            None => {
                if dc.send(frame(HELLO, &self.token)).await.is_err() {
                    return Stop::Gone;
                }
                0
            }
            Some(has) => {
                if !self.out.lock().unwrap().acked(has) {
                    let _ = dc.send(frame(GONE, &[])).await;
                    return Stop::Over((reason::CLOSED, ended_by::PHONE));
                }
                if dc.send(frame(RESUMED, &self.arrived.to_be_bytes())).await.is_err() {
                    return Stop::Gone;
                }
                has
            }
        };

        let Stream { rd, wr, out, acked, arrived, unwritten, told, .. } = self;
        // Shared by both halves below.
        let out = &*out;
        // When a byte of the stream last crossed, either way.
        let last = Mutex::new(tokio::time::Instant::now());
        let idle = self.kept.limits.idle;

        // Both halves below may be dropped at any await and begun again on the
        // next channel: a byte is counted in the same step that takes it.
        let to_page = async {
            let mut at = start;
            let mut buf = vec![0u8; MESSAGE - 1];
            loop {
                let (next, held) = {
                    let out = out.lock().unwrap();
                    (if at < out.end() { out.part_at(at) } else { Vec::new() }, out.held.len())
                };
                if !next.is_empty() {
                    if dc.send(frame(DATA, &next)).await.is_err() {
                        return Stop::Gone;
                    }
                    at += next.len() as u64;
                } else if held >= WINDOW {
                    acked.notified().await;
                } else {
                    match rd.read(&mut buf).await {
                        Ok(0) | Err(_) => return Stop::Over((reason::CLOSED, ended_by::SSHD)),
                        Ok(n) => {
                            out.lock().unwrap().held.extend(&buf[..n]);
                            *last.lock().unwrap() = tokio::time::Instant::now();
                        }
                    }
                }
            }
        };
        let from_page = async {
            let mut told_page = *arrived;
            loop {
                while !unwritten.is_empty() {
                    match wr.write(unwritten).await {
                        Ok(0) | Err(_) => return Stop::Over((reason::CLOSED, ended_by::SSHD)),
                        Ok(n) => unwritten.advance(n),
                    }
                }
                if *arrived - told_page >= ACK_EVERY {
                    told_page = *arrived;
                    if dc.send(frame(ACK, &arrived.to_be_bytes())).await.is_err() {
                        return Stop::Gone;
                    }
                }
                let m = match dc.poll().await {
                    Some(DataChannelEvent::OnMessage(m)) => m,
                    Some(DataChannelEvent::OnClose) | None => return Stop::Gone,
                    Some(_) => continue,
                };
                match m.data.first() {
                    Some(&DATA) => {
                        *arrived += m.data.len() as u64 - 1;
                        unwritten.extend_from_slice(&m.data[1..]);
                        *last.lock().unwrap() = tokio::time::Instant::now();
                    }
                    Some(&ACK) => {
                        if !count(&m.data[1..]).is_some_and(|to| out.lock().unwrap().acked(to)) {
                            return Stop::Over((reason::CLOSED, ended_by::PHONE));
                        }
                        acked.notify_one();
                    }
                    Some(&BYE) => return Stop::Over((reason::CLOSED, ended_by::PHONE)),
                    _ => return Stop::Over((reason::CLOSED, ended_by::PHONE)),
                }
            }
        };
        let asked = async {
            loop {
                match told.recv().await {
                    Some(Msg::Carry(next)) => return Stop::Taken(next),
                    Some(Msg::Left { session }) if session == carrier.session => return Stop::Gone,
                    Some(Msg::End { session }) if session == carrier.session => return Stop::Over((reason::CLOSED, ended_by::PHONE)),
                    Some(Msg::Left { .. } | Msg::End { .. }) => {}
                    Some(Msg::Drop) | None => return Stop::Over((reason::STOPPING, ended_by::RUNNER)),
                }
            }
        };
        let quiet = async {
            loop {
                let at = *last.lock().unwrap() + idle;
                if at <= tokio::time::Instant::now() {
                    return Stop::Over((reason::IDLE, ended_by::RUNNER));
                }
                tokio::time::sleep_until(at).await;
            }
        };
        tokio::select! {
            stop = to_page => stop,
            stop = from_page => stop,
            stop = asked => stop,
            stop = quiet => stop,
            _ = tokio::time::sleep_until(self.end_by) => Stop::Over((reason::LIFETIME, ended_by::RUNNER)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_page_has_is_let_go_and_the_rest_is_sent_again_from_there() {
        let mut out = Out::default();
        out.held.extend(b"abcdef");
        assert!(out.acked(2));
        assert_eq!((out.from, out.end()), (2, 6));
        assert_eq!(out.part_at(4), b"ef");
        assert!(!out.acked(1), "a count can't go back");
        assert!(!out.acked(7), "or past what was sent");
        assert!(out.acked(6));
        assert!(out.held.is_empty());
    }

    #[test]
    fn a_count_is_eight_bytes_and_nothing_else() {
        assert_eq!(count(&7u64.to_be_bytes()), Some(7));
        assert_eq!(count(&[]), None);
        assert_eq!(count(&[0; 9]), None);
    }
}
