//! The runner's door: answer an offer from an enrolled device, and splice its
//! data channel to sshd on loopback.
//!
//! What listens, and when (the ticket's third acceptance item):
//!
//! - Nothing before an offer. The relay link is an outbound WebSocket.
//! - An offer is checked first: its fingerprints must match one of our
//!   `authorized_keys` lines ([`Enrollment`]). A miss is answered `end
//!   not_enrolled` and binds nothing.
//! - A checked offer gets one peer connection: one UDP socket, bound to
//!   0.0.0.0 on an ephemeral port. ICE answers only STUN checks that carry this
//!   session's random ufrag and are signed with its password; DTLS then
//!   accepts only the certificate whose fingerprint the offer carried.
//! - mDNS is off, so no multicast socket is opened, and no ICE-TCP listener
//!   is configured.
//! - TURN over TCP or TLS adds one UDP port on 127.0.0.1 per such server
//!   (`turn_tcp.rs`).
//! - Every one of those closes when the session ends: the browser's `end`,
//!   the SSH stream ending, the device's line going ([`Config::recheck`]), the
//!   connection failing, or no data channel within [`Config::open_timeout`].
//!
//! A network change under a live session (ov-1653): the page restarts ICE
//! with an offer on a new signaling session that names the live one
//! (`restart`). The door hands it to that session, if the same device holds
//! it and the offer keeps the session's DTLS fingerprint, and the session
//! answers on the new one and trickles there from then on. The peer
//! connection, its data channel and the sshd splice are kept, so the page's
//! SSH session never notices. Anything else is answered `end no_session` on
//! the new session alone, and the page dials a fresh one.
//!
//! A page that sleeps (a locked phone, a closed lid) or changes network in a
//! pocket stops answering for longer than ICE allows, and ICE fails 30 s on.
//! A session that had spliced is not ended then: it is held, peer
//! connection, data channel and sshd splice, for [`Config::grace`], so the
//! restart the page sends when it wakes still finds it. A fresh session would
//! need the passkey again, and Safari asks for one only inside a click. A
//! held session still counts against both limits below, but gives its slot
//! up to any new offer that needs one (oldest held first), so holding never
//! refuses anybody.
//!
//! A page that reloads takes its peer connection with it, and no restart can
//! reach the next page's. A channel that asks for it (`keep.rs`, ov-1898) has
//! its connection to sshd kept for [`Config::keep`], and the next session of
//! the same device takes it up, so one browser signs in once for all its tabs.
//!
//! Limits once a session is spliced (ov-1543): no byte either way for
//! [`Config::idle`] ends it, and so does [`Config::lifetime`] after the offer
//! however busy it is. One device holds at most [`Config::max_per_device`]
//! sessions at once, so one key cannot take every slot of
//! [`Config::max_sessions`]. TURN and STUN servers are used only when their
//! host is on [`Config::ice_hosts`], Cloudflare's by default.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::BytesMut;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    MediaEngine, PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
    RTCIceCandidateInit, RTCIceTransportPolicy, RTCPeerConnectionIceEvent, RTCPeerConnectionState,
    RTCSessionDescription, RTCStatsReportEntry, Registry, SettingEngineBuilder, StatsSelector,
    register_default_interceptors,
};

use crate::ice;
use crate::keep::{self, Hold, Kept, Limits, Who};
use crate::signal::{Inbound, Outbound, ended_by, reason};

/// Whether a device may open a session here.
#[async_trait::async_trait]
pub trait Enrollment: Send + Sync + 'static {
    /// The enrolled device, by its `client_id`, whose `authorized_keys` line
    /// carries one of these fingerprints; `None` when no line of ours does.
    /// Read fresh on every call: a revoke must reach the next check.
    async fn enrolled(&self, fingerprints: &[String]) -> Option<String>;
}

/// Which addresses a session gathers on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Network {
    /// Every interface, as a runner does.
    Interfaces,
    /// 127.0.0.1 alone, host candidate included. For tests on a machine whose
    /// firewall holds incoming UDP to an unsigned binary.
    Loopback,
}

#[derive(Clone)]
pub struct Config {
    /// sshd on loopback, where the data channel is delivered.
    pub sshd: SocketAddr,
    /// The most sessions at once. An offer past it is answered `end busy`.
    pub max_sessions: usize,
    /// The most sessions one device holds at once. An offer past it is
    /// answered `end device_busy`.
    pub max_per_device: usize,
    /// A spliced session with no byte either way for this long ends `idle`.
    pub idle: Duration,
    /// How long a spliced session whose path failed is held for the page's
    /// ICE restart, before it ends `failed` (ov-1653).
    pub grace: Duration,
    /// How long a connection to sshd whose channel went waits for another to
    /// take it up (ov-1898). Zero keeps none.
    pub keep: Duration,
    /// ICE's own timers: to disconnected, then on to failed; its keepalive is
    /// a quarter of the first. `None` keeps webrtc-rs's 5 s and 25 s, and its
    /// 2 s keepalive. For tests, which can't wait those out.
    pub ice_timeouts: Option<(Duration, Duration)>,
    /// A session ends `lifetime` this long after its offer, busy or not.
    pub lifetime: Duration,
    /// The STUN and TURN hosts a session may use.
    pub ice_hosts: ice::Hosts,
    /// From the offer to an open data channel.
    pub open_timeout: Duration,
    /// How often a live session re-checks that its device is still enrolled.
    pub recheck: Duration,
    /// How a TLS TURN server's certificate is checked.
    pub tls: Arc<rustls::ClientConfig>,
    pub network: Network,
    /// Gather and use relayed candidates only. For tests and the probe, which
    /// need to prove a relayed path.
    pub relay_only: bool,
    /// Told each session's path once it connects, beside the log line. For
    /// tests and the probe.
    pub paths: Option<mpsc::UnboundedSender<(String, Path)>>,
}

impl Config {
    pub fn new(sshd: SocketAddr) -> Config {
        Config {
            sshd,
            max_sessions: 16,
            max_per_device: MAX_PER_DEVICE,
            idle: IDLE,
            grace: GRACE,
            keep: KEEP,
            ice_timeouts: None,
            lifetime: LIFETIME,
            ice_hosts: ice::Hosts::default(),
            open_timeout: Duration::from_secs(30),
            recheck: Duration::from_secs(10),
            tls: crate::turn_tcp::public_roots(),
            network: Network::Interfaces,
            relay_only: false,
            paths: None,
        }
    }
}

/// A device's sessions at once: a few tabs, not every slot.
pub const MAX_PER_DEVICE: usize = 4;
/// No byte either way for an hour. A terminal that is only watched still
/// counts as busy while its program writes.
pub const IDLE: Duration = Duration::from_secs(60 * 60);
/// How long a session whose path failed waits for its page to come back: a
/// phone locked through a meeting or a commute. It costs a UDP socket and an
/// idle SSH connection, and gives its slot up to any offer that needs one. sshd
/// may be set to end a silent client sooner; the daemon keeps it from that for
/// as long (`farcooler_protocol::link_hold`, ov-2382).
pub const GRACE: Duration = farcooler_protocol::link_hold::GRACE;
/// How long a connection to sshd waits with no tunnel: a page that reloads is
/// back in seconds. The browser ends the worker that holds the SSH session's
/// keys about 30 s after the last tab closes, so more would keep nothing anyone
/// could use.
pub const KEEP: Duration = Duration::from_secs(60);
/// However busy, a session is renewed at least daily: a new offer re-runs
/// every check the first one passed.
pub const LIFETIME: Duration = Duration::from_secs(24 * 60 * 60);

/// How long an `ice_servers` waits for its offer.
const PENDING_TTL: Duration = Duration::from_secs(60);
/// How many sessions may hold `ice_servers` with no offer yet.
const MAX_PENDING: usize = 64;
/// How many remote candidates a session takes.
const MAX_REMOTE_CANDIDATES: usize = 64;
/// How long sshd's loopback connect may take.
const SSHD_CONNECT: Duration = Duration::from_secs(5);
/// The most of sshd's output a session holds that the browser has not yet
/// acknowledged. Past it the splice stops reading sshd, so TCP pushes back on
/// sshd. Without a limit webrtc-rs never blocks a send, and a browser that
/// stalls (a dead network, a suspended tab) would have the runner buffer
/// sshd's output until ICE gave up.
const SEND_BUFFER: usize = 1024 * 1024;

struct IceServers {
    urls: Vec<String>,
    username: Option<String>,
    credential: Option<String>,
    at: Instant,
}

enum Cmd {
    Candidate(RTCIceCandidateInit),
    /// An ICE restart, signaled on the session `session` (ov-1653).
    Restart { session: String, sdp: String, ice: Option<IceServers> },
    /// The browser ended it; nothing is sent back.
    PeerEnded(String),
    /// The runner is stopping: end it, and say so to the browser.
    Stop,
    /// Held with no path, it gives its slot to a new session (ov-1653).
    Evicted,
}

struct Live {
    client_id: String,
    cmds: mpsc::Sender<Cmd>,
    task: tokio::task::JoinHandle<()>,
    /// Since when it has been held with no path, in milliseconds after
    /// [`Inner::epoch`] (plus one, so 0 is never held). 0 while it has one.
    held: Arc<AtomicU64>,
}

impl Live {
    fn held_since(&self) -> Option<u64> {
        match self.held.load(Ordering::Relaxed) {
            0 => None,
            at => Some(at),
        }
    }
}

struct Inner {
    config: Config,
    enrollment: Arc<dyn Enrollment>,
    out: mpsc::Sender<Outbound>,
    sessions: Mutex<HashMap<String, Live>>,
    pending: Mutex<HashMap<String, IceServers>>,
    /// Set once by [`Door::shut`] and never cleared.
    shut: tokio::sync::watch::Sender<bool>,
    /// A restart's signaling session, to the live session it restarted
    /// (ov-1653): its candidates and its `end` go there.
    restarts: Mutex<HashMap<String, String>>,
    /// What [`Live::held`] counts from.
    epoch: Instant,
    /// The connections to sshd that may outlive their session (ov-1898).
    kept: Arc<Kept>,
}

/// One per runner. Cheap to clone.
#[derive(Clone)]
pub struct Door {
    inner: Arc<Inner>,
}

impl Door {
    /// A door whose answers, candidates and ends go to `out`.
    pub fn new(config: Config, enrollment: Arc<dyn Enrollment>, out: mpsc::Sender<Outbound>) -> Door {
        let limits = Limits {
            keep: config.keep,
            idle: config.idle,
            recheck: config.recheck,
            lifetime: config.lifetime,
            per_device: config.max_per_device,
            total: config.max_sessions,
        };
        Door {
            inner: Arc::new(Inner {
                kept: Kept::new(limits, enrollment.clone()),
                config,
                enrollment,
                out,
                sessions: Mutex::new(HashMap::new()),
                pending: Mutex::new(HashMap::new()),
                shut: tokio::sync::watch::channel(false).0,
                restarts: Mutex::new(HashMap::new()),
                epoch: Instant::now(),
            }),
        }
    }

    /// How many sessions are up.
    pub fn live(&self) -> usize {
        self.inner.sessions.lock().unwrap().len()
    }

    /// How many of those are held with no path, waiting for a restart.
    pub fn held(&self) -> usize {
        self.inner.sessions.lock().unwrap().values().filter(|l| l.held_since().is_some()).count()
    }

    /// How many connections to sshd wait for a session to take them up.
    pub fn parked(&self) -> usize {
        self.inner.kept.parked()
    }

    /// The runner is stopping (ov-1674): from now on every offer is answered
    /// `end stopping`, and every live session ends with that word too, its
    /// sockets closed. For good: a door is never opened again, and the relay
    /// link closes once it has sent those ends ([`crate::link::run`]).
    ///
    /// Before this the door went on answering while the runner wound down,
    /// and a web tab that reconnects by itself kept a stopping runner serving.
    pub fn shut(&self) {
        self.inner.shut.send_replace(true);
        self.inner.pending.lock().unwrap().clear();
        for live in self.inner.sessions.lock().unwrap().values() {
            // A session whose queue is full is busy with candidates; it still
            // ends, unannounced, as the runner's process does.
            if live.cmds.try_send(Cmd::Stop).is_err() {
                live.task.abort();
            }
        }
        self.inner.kept.drop_all();
    }

    /// Whether [`Door::shut`] has been called.
    pub fn is_shut(&self) -> bool {
        *self.inner.shut.borrow()
    }

    /// Returns once [`Door::shut`] has been called.
    pub async fn shutting(&self) {
        let mut shut = self.inner.shut.subscribe();
        let _ = shut.wait_for(|s| *s).await;
    }

    /// Act on one message from the relay.
    pub async fn handle(&self, msg: Inbound) {
        match msg {
            Inbound::IceServers { session, urls, username, credential, .. } => {
                if self.inner.sessions.lock().unwrap().contains_key(&session) {
                    return;
                }
                let mut pending = self.inner.pending.lock().unwrap();
                pending.retain(|_, p| p.at.elapsed() < PENDING_TTL);
                if pending.len() >= MAX_PENDING && !pending.contains_key(&session) {
                    return;
                }
                pending.insert(session, IceServers { urls, username, credential, at: Instant::now() });
            }
            Inbound::Offer { session, sdp, device, restart: Some(live) } => self.restart(session, live, sdp, device.fingerprints).await,
            Inbound::Offer { session, sdp, device, restart: None } => self.offer(session, sdp, device.fingerprints).await,
            Inbound::Candidate { session, candidate, sdp_mid, sdp_mline_index } => {
                if candidate.is_empty() {
                    return;
                }
                let init = RTCIceCandidateInit { candidate, sdp_mid, sdp_mline_index, ..Default::default() };
                if let Some(cmds) = self.cmds_for(&session) {
                    let _ = cmds.try_send(Cmd::Candidate(init));
                }
            }
            Inbound::End { session, reason } => {
                if let Some(cmds) = self.cmds_for(&session) {
                    let _ = cmds.try_send(Cmd::PeerEnded(reason));
                }
            }
        }
    }

    /// The live session `session` signals for: its own, or the one a restart
    /// signaled on it restarted.
    fn cmds_for(&self, session: &str) -> Option<mpsc::Sender<Cmd>> {
        let sessions = self.inner.sessions.lock().unwrap();
        if let Some(live) = sessions.get(session) {
            return Some(live.cmds.clone());
        }
        let restarted = self.inner.restarts.lock().unwrap().get(session).cloned()?;
        sessions.get(&restarted).map(|live| live.cmds.clone())
    }

    /// An ICE restart of `live`, signaled on `session` (ov-1653). Only the
    /// device that holds `live` may move it: the relay checked the caller, and
    /// this checks the fingerprints against our own `authorized_keys` again,
    /// as any offer is. The session itself checks the DTLS fingerprint.
    async fn restart(&self, session: String, live: String, sdp: String, fingerprints: Vec<String>) {
        let inner = &self.inner;
        // A shut door moves nothing either (ov-1674): the session it would
        // move is ending with `stopping`.
        if self.is_shut() {
            let _ = inner.out.try_send(Outbound::End { session, reason: reason::STOPPING.into() });
            return;
        }
        let ice = inner.pending.lock().unwrap().remove(&session);
        let client_id = inner.enrollment.enrolled(&fingerprints).await;
        let cmds = {
            let sessions = inner.sessions.lock().unwrap();
            match sessions.get(&live) {
                Some(l) if Some(&l.client_id) == client_id.as_ref() && !sessions.contains_key(&session) => Some(l.cmds.clone()),
                _ => None,
            }
        };
        let Some(cmds) = cmds.filter(|_| !inner.restarts.lock().unwrap().contains_key(&session)) else {
            tracing::info!(session = %session, restart = %live, "refused an ICE restart of a session this device does not hold here");
            let _ = inner.out.try_send(Outbound::End { session, reason: reason::NO_SESSION.into() });
            return;
        };
        inner.restarts.lock().unwrap().insert(session.clone(), live);
        if cmds.try_send(Cmd::Restart { session: session.clone(), sdp, ice }).is_err() {
            inner.restarts.lock().unwrap().remove(&session);
            let _ = inner.out.try_send(Outbound::End { session, reason: reason::NO_SESSION.into() });
        }
    }

    async fn offer(&self, session: String, sdp: String, fingerprints: Vec<String>) {
        let inner = &self.inner;
        if inner.sessions.lock().unwrap().contains_key(&session) {
            return;
        }
        if self.is_shut() {
            let _ = inner.out.try_send(Outbound::End { session, reason: reason::STOPPING.into() });
            return;
        }
        let ice = inner.pending.lock().unwrap().remove(&session);
        let Some(client_id) = inner.enrollment.enrolled(&fingerprints).await else {
            tracing::info!(session = %session, "refused a web session offer from a device not enrolled here");
            // `try_send`, never `send().await`: the relay link calls this and is
            // also the only reader of `out`, so waiting on a full queue here
            // would stall the link for good.
            let _ = inner.out.try_send(Outbound::End { session, reason: reason::NOT_ENROLLED.into() });
            return;
        };
        let (cmds, rx) = mpsc::channel(MAX_REMOTE_CANDIDATES + 4);
        {
            let mut sessions = inner.sessions.lock().unwrap();
            if sessions.contains_key(&session) {
                return;
            }
            // `shut` walks the sessions under this lock: one inserted after
            // its walk would be missed, so look again here.
            if self.is_shut() {
                drop(sessions);
                let _ = inner.out.try_send(Outbound::End { session, reason: reason::STOPPING.into() });
                return;
            }
            // A full door first lets go of a session held with no path:
            // this device's own for its limit, anybody's for the door's.
            if sessions.values().filter(|l| l.client_id == client_id).count() >= inner.config.max_per_device {
                evict_held(&mut sessions, Some(&client_id));
            }
            if sessions.len() >= inner.config.max_sessions {
                evict_held(&mut sessions, None);
            }
            if sessions.len() >= inner.config.max_sessions {
                drop(sessions);
                let _ = inner.out.try_send(Outbound::End { session, reason: reason::BUSY.into() });
                return;
            }
            if sessions.values().filter(|l| l.client_id == client_id).count() >= inner.config.max_per_device {
                drop(sessions);
                tracing::info!(session = %session, device = %client_id, "refused a web session: the device holds its most sessions already");
                let _ = inner.out.try_send(Outbound::End { session, reason: reason::DEVICE_BUSY.into() });
                return;
            }
            let held = Arc::new(AtomicU64::new(0));
            let run = Session {
                inner: inner.clone(),
                id: session.clone(),
                signal: Mutex::new(session.clone()),
                client_id: client_id.clone(),
                fingerprints,
                started: Instant::now(),
                held: held.clone(),
                hold: Hold::new(&session),
            };
            let task = tokio::spawn(run.run(sdp, ice, rx));
            sessions.insert(session, Live { client_id, cmds, task, held });
        }
    }
}

/// Take the session held longest with no path out of `sessions`, `device`'s
/// own when given, and tell it to end. Its task logs the end as any other.
fn evict_held(sessions: &mut HashMap<String, Live>, device: Option<&str>) {
    let oldest = sessions
        .iter()
        .filter(|(_, l)| device.is_none_or(|d| l.client_id == d))
        .filter_map(|(id, l)| l.held_since().map(|at| (at, id.clone())))
        .min();
    if let Some((_, id)) = oldest
        && let Some(live) = sessions.remove(&id)
    {
        tracing::info!(session = %id, device = %live.client_id, "let a web session held with no path go, for a new one");
        if live.cmds.try_send(Cmd::Evicted).is_err() {
            live.task.abort();
        }
    }
}

enum Event {
    Candidate(RTCIceCandidateInit),
    State(RTCPeerConnectionState),
    Channel(Arc<dyn DataChannel>),
}

struct Handler(mpsc::UnboundedSender<Event>);

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_candidate(&self, event: RTCPeerConnectionIceEvent) {
        if let Ok(init) = event.candidate.to_json() {
            let _ = self.0.send(Event::Candidate(init));
        }
    }
    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        let _ = self.0.send(Event::State(state));
    }
    async fn on_data_channel(&self, dc: Arc<dyn DataChannel>) {
        let _ = self.0.send(Event::Channel(dc));
    }
}

struct Session {
    inner: Arc<Inner>,
    id: String,
    /// The signaling session the page hears this one on: its own, then each
    /// restart's (ov-1653).
    signal: Mutex<String>,
    client_id: String,
    fingerprints: Vec<String>,
    started: Instant,
    /// This session's [`Live::held`].
    held: Arc<AtomicU64>,
    /// Its connection to sshd, when that may outlive it (ov-1898).
    hold: Hold,
}

/// How a session ended: what to tell the relay, if anything, and why.
struct Ending {
    reason: String,
    /// One of `ended_by`'s words.
    by: &'static str,
    tell_peer: bool,
}

/// Why a splice ended: a `reason` word, and an `ended_by` one.
pub(crate) type Done = (&'static str, &'static str);

impl Session {
    async fn run(self, sdp: String, ice: Option<IceServers>, cmds: mpsc::Receiver<Cmd>) {
        let mut path = None;
        let ending = self.serve(sdp, ice, cmds, &mut path).await;
        // A page that went may be back; a session the runner ended for good
        // takes its connection to sshd with it.
        let over = [reason::STOPPING, reason::REVOKED, reason::LIFETIME, reason::IDLE].contains(&ending.reason.as_str());
        self.hold.release(!over).await;
        let held = self.started.elapsed();
        match &path {
            Some(p) => tracing::info!(
                session = %self.id, device = %self.client_id, reason = %ending.reason, ended_by = ending.by,
                path = %p.kind, wire = %p.wire, rtt_ms = p.rtt_ms, held_s = held.as_secs(),
                "web session ended"
            ),
            None => tracing::info!(
                session = %self.id, device = %self.client_id, reason = %ending.reason, ended_by = ending.by, held_s = held.as_secs(),
                "web session ended before it connected"
            ),
        }
        // The end is queued before the session leaves the map, so a stopping
        // link that waits for `live` to reach 0 finds it queued (ov-1674).
        if ending.tell_peer {
            // The page hears on the session it signals on now: the last
            // restart's, if there was one.
            let to = self.signal.lock().unwrap().clone();
            let _ = self.inner.out.send(Outbound::End { session: to, reason: ending.reason }).await;
        }
        self.inner.sessions.lock().unwrap().remove(&self.id);
        self.inner.restarts.lock().unwrap().retain(|_, live| *live != self.id);
    }

    async fn serve(&self, sdp: String, ice: Option<IceServers>, mut cmds: mpsc::Receiver<Cmd>, path: &mut Option<Path>) -> Ending {
        let end = |r: &str| {
            let by = match r {
                reason::FAILED | reason::TIMEOUT => ended_by::SILENCE,
                reason::NO_SSHD => ended_by::SSHD,
                reason::PEER_CLOSED => ended_by::PHONE,
                _ => ended_by::RUNNER,
            };
            Ending { reason: r.to_string(), by, tell_peer: true }
        };
        let config = &self.inner.config;
        let mut plan = match &ice {
            Some(i) => ice::plan(&i.urls, i.username.as_deref(), i.credential.as_deref(), &config.tls, &config.ice_hosts).await,
            None => ice::plan(&[], None, None, &config.tls, &config.ice_hosts).await,
        };
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let pc = match build(config, &plan, events_tx).await {
            Ok(pc) => pc,
            Err(error) => {
                tracing::warn!(%error, session = %self.id, "could not make a peer connection");
                return end(reason::FAILED);
            }
        };
        // Whatever happens below, the connection and its sockets close here.
        // The shims go with it, but only once it has closed: its TURN
        // allocations are released (Refresh, lifetime 0) through them.
        let mut close = CloseOnDrop { pc: pc.clone(), shims: std::mem::take(&mut plan.shims) };

        // webrtc-rs gives its own candidates an empty sdpMid, which a browser
        // refuses; a data-only session has one m-line, so name the offer's.
        let mid = sdp.lines().find_map(|l| l.trim().strip_prefix("a=mid:")).unwrap_or("0").to_string();
        let first_offer = sdp.clone();
        let offer = match RTCSessionDescription::offer(sdp) {
            Ok(offer) => offer,
            Err(_) => return end(reason::BAD_OFFER),
        };
        if let Err(error) = pc.set_remote_description(offer).await {
            tracing::info!(%error, session = %self.id, "refused an offer");
            return end(reason::BAD_OFFER);
        }
        let answer = match pc.create_answer(None).await {
            Ok(a) => a,
            Err(_) => return end(reason::BAD_OFFER),
        };
        if pc.set_local_description(answer).await.is_err() {
            return end(reason::BAD_OFFER);
        }
        let Some(local) = pc.local_description().await else { return end(reason::FAILED) };
        let _ = self.inner.out.send(Outbound::Answer { session: self.id.clone(), sdp: local.sdp }).await;

        let open_by = tokio::time::Instant::now() + config.open_timeout;
        let end_by = tokio::time::Instant::from_std(self.started) + config.lifetime;
        let mut recheck = tokio::time::interval_at(tokio::time::Instant::now() + config.recheck, config.recheck);
        let (spliced_tx, mut spliced) = mpsc::channel::<Done>(1);
        let idle = config.idle;
        let mut splicing = false;
        let mut remote_candidates = 0usize;
        let mut log_path_at: Option<tokio::time::Instant> = None;
        // When the last ICE restart was asked for, until it connects.
        let mut restarted_at: Option<tokio::time::Instant> = None;
        // Held with no path since then, until a restart connects it or
        // `config.grace` runs out (ov-1653).
        let mut held_at: Option<tokio::time::Instant> = None;
        // The page's DTLS certificate, which a restart must keep: a restart
        // moves this connection, it never makes another.
        let dtls = fingerprint_lines(&first_offer);

        loop {
            tokio::select! {
                cmd = cmds.recv() => match cmd {
                    Some(Cmd::Candidate(init)) => {
                        remote_candidates += 1;
                        if remote_candidates > MAX_REMOTE_CANDIDATES {
                            continue;
                        }
                        if let Err(error) = pc.add_ice_candidate(init).await {
                            tracing::debug!(%error, session = %self.id, "skipped a remote candidate");
                        }
                    }
                    Some(Cmd::Restart { session, sdp, ice }) => {
                        restarted_at = Some(tokio::time::Instant::now());
                        if let Err(why) = self.restart(&*pc, &mut plan, &mut close.shims, &dtls, &session, sdp, ice).await {
                            tracing::info!(session = %self.id, restart = %session, why, "refused an ICE restart");
                            self.inner.restarts.lock().unwrap().remove(&session);
                            let _ = self.inner.out.send(Outbound::End { session, reason: reason::BAD_OFFER.into() }).await;
                            restarted_at = None;
                        }
                    }
                    // The page's own word, if the runner knows it (ov-1623).
                    Some(Cmd::PeerEnded(r)) => {
                        return Ending { reason: format!("peer: {}", reason::from_peer(&r)), by: ended_by::PHONE, tell_peer: false };
                    }
                    Some(Cmd::Stop) => return end(reason::STOPPING),
                    // Its page made a new session, or another needed the
                    // slot: the page, if it is still there, has moved on.
                    Some(Cmd::Evicted) => return Ending { reason: format!("{} (held, then evicted)", reason::FAILED), by: ended_by::EVICTED, tell_peer: false },
                    None => return Ending { reason: "runner stopping".into(), by: ended_by::RUNNER, tell_peer: false },
                },
                event = events.recv() => match event {
                    Some(Event::Candidate(init)) => {
                        let session = self.signal.lock().unwrap().clone();
                        let _ = self.inner.out.send(Outbound::Candidate {
                            session,
                            candidate: init.candidate,
                            sdp_mid: init.sdp_mid.filter(|m| !m.is_empty()).or_else(|| Some(mid.clone())),
                            sdp_mline_index: init.sdp_mline_index.or(Some(0)),
                        }).await;
                    }
                    Some(Event::State(RTCPeerConnectionState::Connected)) => {
                        log_path_at = Some(tokio::time::Instant::now() + Duration::from_millis(500));
                        if let Some(at) = held_at.take() {
                            self.held.store(0, Ordering::Relaxed);
                            tracing::info!(session = %self.id, device = %self.client_id, held_ms = at.elapsed().as_millis() as u64, "a held web session has a path again");
                        }
                        if let Some(at) = restarted_at.take() {
                            tracing::info!(
                                session = %self.id, device = %self.client_id, signal = %self.signal.lock().unwrap(),
                                restart_ms = at.elapsed().as_millis() as u64, "web session moved to a new path"
                            );
                        }
                    }
                    // Failed is ICE's consent check giving up on a far end
                    // that went quiet, 30 s on; Closed is a far end that said
                    // goodbye. Kept apart so the log tells a page that left
                    // from one that vanished (ov-1623).
                    // A session that spliced is held for the page's restart
                    // instead (ov-1653): a page that slept, or moved network
                    // in a pocket, comes back to it with no passkey.
                    Some(Event::State(RTCPeerConnectionState::Failed)) => {
                        if !splicing || config.grace.is_zero() {
                            return end(reason::FAILED);
                        }
                        if held_at.is_none() {
                            let now = tokio::time::Instant::now();
                            held_at = Some(now);
                            restarted_at = None;
                            let since = self.inner.epoch.elapsed().as_millis() as u64 + 1;
                            self.held.store(since, Ordering::Relaxed);
                            tracing::info!(
                                session = %self.id, device = %self.client_id, grace_s = config.grace.as_secs(),
                                "a web session lost its path; holding it for the page to move it"
                            );
                        }
                    }
                    Some(Event::State(RTCPeerConnectionState::Closed)) => return end(reason::PEER_CLOSED),
                    Some(Event::State(_)) => {}
                    Some(Event::Channel(dc)) => {
                        let label = dc.label().await.unwrap_or_default();
                        if splicing || label != "ssh" {
                            tracing::info!(session = %self.id, label = %label, "closed a data channel that is not the session's ssh");
                            let _ = dc.close().await;
                            continue;
                        }
                        let protocol = dc.protocol().await.unwrap_or_default();
                        if protocol == keep::RESUME {
                            splicing = true;
                            self.inner.kept.take_up(self.client_id.clone(), dc, self.hold.clone(), spliced_tx.clone());
                            continue;
                        }
                        let tcp = match tokio::time::timeout(SSHD_CONNECT, TcpStream::connect(config.sshd)).await {
                            Ok(Ok(tcp)) => tcp,
                            _ => {
                                tracing::warn!(session = %self.id, sshd = %config.sshd, "sshd did not answer on loopback");
                                let _ = dc.close().await;
                                return end(reason::NO_SSHD);
                            }
                        };
                        splicing = true;
                        let done = spliced_tx.clone();
                        if protocol == keep::NEW {
                            let who = Who { client_id: self.client_id.clone(), fingerprints: self.fingerprints.clone() };
                            self.inner.kept.start(who, dc, tcp, self.started, &self.hold, done);
                            continue;
                        }
                        tokio::spawn(async move {
                            let why = splice(dc, tcp, idle).await;
                            let _ = done.send(why).await;
                        });
                    }
                    None => return end(reason::FAILED),
                },
                Some((r, by)) = spliced.recv() => return Ending { reason: r.to_string(), by, tell_peer: true },
                _ = tokio::time::sleep_until(open_by), if !splicing => return end(reason::TIMEOUT),
                _ = tokio::time::sleep_until(end_by) => return end(reason::LIFETIME),
                _ = tokio::time::sleep_until(held_at.map(|at| at + config.grace).unwrap_or(end_by)), if held_at.is_some() => {
                    return Ending { reason: format!("{} (held {} s)", reason::FAILED, config.grace.as_secs()), by: ended_by::HOLD, tell_peer: true };
                }
                _ = tokio::time::sleep_until(log_path_at.unwrap_or(open_by)), if log_path_at.is_some() => {
                    log_path_at = None;
                    *path = selected_path(&*pc, &plan.via).await;
                    if let (Some(p), Some(tell)) = (path.as_ref(), &config.paths) {
                        let _ = tell.send((self.id.clone(), p.clone()));
                    }
                    match path {
                        Some(p) => tracing::info!(
                            session = %self.id, device = %self.client_id, path = %p.kind, wire = %p.wire,
                            rtt_ms = p.rtt_ms, connect_ms = self.started.elapsed().as_millis() as u64,
                            "web session connected"
                        ),
                        None => tracing::info!(session = %self.id, "web session connected; no selected pair to report"),
                    }
                }
                _ = recheck.tick() => {
                    if self.inner.enrollment.enrolled(&self.fingerprints).await.as_deref() != Some(self.client_id.as_str()) {
                        return end(reason::REVOKED);
                    }
                    if path.is_some() {
                        // Keep the round trip current for the line logged at the end.
                        if let Some(p) = selected_path(&*pc, &plan.via).await {
                            *path = Some(p);
                        }
                    }
                }
            }
        }
    }
}

impl Session {
    /// Apply an ICE restart's offer, and answer it on `session`, the restart's
    /// signaling session, which the page hears this one on from now (ov-1653).
    /// The relay's fresh TURN credentials for that session replace the old
    /// ones, which may have run out; the old shims stay until the connection
    /// closes, since its current path may still be on one.
    #[allow(clippy::too_many_arguments)]
    async fn restart(
        &self,
        pc: &dyn PeerConnection,
        plan: &mut ice::Plan,
        shims: &mut Vec<crate::turn_tcp::Shim>,
        dtls: &[String],
        session: &str,
        sdp: String,
        servers: Option<IceServers>,
    ) -> Result<(), &'static str> {
        if fingerprint_lines(&sdp) != dtls {
            return Err("the offer has another DTLS certificate");
        }
        let config = &self.inner.config;
        if let Some(i) = &servers {
            let mut fresh = ice::plan(&i.urls, i.username.as_deref(), i.credential.as_deref(), &config.tls, &config.ice_hosts).await;
            let mut rtc = RTCConfigurationBuilder::new().with_ice_servers(fresh.servers.clone());
            if config.relay_only {
                rtc = rtc.with_ice_transport_policy(RTCIceTransportPolicy::Relay);
            }
            match pc.set_configuration(rtc.build()).await {
                Ok(()) => {
                    shims.append(&mut fresh.shims);
                    plan.via.extend(fresh.via.drain());
                    plan.servers = fresh.servers;
                }
                Err(error) => tracing::info!(%error, session = %self.id, "kept the old ICE servers for a restart"),
            }
        }
        let offer = RTCSessionDescription::offer(sdp).map_err(|_| "the offer is unreadable")?;
        pc.set_remote_description(offer).await.map_err(|_| "the offer was refused")?;
        let answer = pc.create_answer(None).await.map_err(|_| "no answer")?;
        pc.set_local_description(answer).await.map_err(|_| "no answer")?;
        let local = pc.local_description().await.ok_or("no answer")?;
        // Before the answer leaves: every candidate the restart gathers is
        // the new session's.
        *self.signal.lock().unwrap() = session.to_string();
        let _ = self.inner.out.send(Outbound::Answer { session: session.to_string(), sdp: local.sdp }).await;
        Ok(())
    }
}

/// An offer's `a=fingerprint` lines: the page's DTLS certificate.
fn fingerprint_lines(sdp: &str) -> Vec<String> {
    let mut lines: Vec<String> = sdp.lines().map(str::trim).filter(|l| l.starts_with("a=fingerprint:")).map(str::to_string).collect();
    lines.sort();
    lines
}

/// How long the shims stay after the connection closes, for its TURN
/// releases to reach the servers. Dropped at once (ov-1535), they never did,
/// and each allocation stayed on Cloudflare for its 10-minute lifetime; a later
/// source port that met one of those five-tuples was refused with 437.
const RELEASE_GRACE: Duration = Duration::from_millis(250);

struct CloseOnDrop {
    pc: Arc<dyn PeerConnection>,
    shims: Vec<crate::turn_tcp::Shim>,
}

impl Drop for CloseOnDrop {
    fn drop(&mut self) {
        let pc = self.pc.clone();
        let shims = std::mem::take(&mut self.shims);
        tokio::spawn(async move {
            let _ = pc.close().await;
            if !shims.is_empty() {
                tokio::time::sleep(RELEASE_GRACE).await;
            }
            drop(shims);
        });
    }
}

async fn build(config: &Config, plan: &ice::Plan, events: mpsc::UnboundedSender<Event>) -> webrtc::error::Result<Arc<dyn PeerConnection>> {
    let mut media = MediaEngine::default();
    let registry = register_default_interceptors(Registry::new(), &mut media)?;
    let mut rtc = RTCConfigurationBuilder::new().with_ice_servers(plan.servers.clone());
    if config.relay_only {
        rtc = rtc.with_ice_transport_policy(RTCIceTransportPolicy::Relay);
    }
    // An ICE restart gathers afresh, on new sockets (ov-1653). A session held
    // after its ICE failed has no local candidates left to keep: ICE drops
    // them when it fails, and a restart that kept them would connect on a
    // candidate the agent no longer knows, and fail again a second later.
    let mut settings = SettingEngineBuilder::new()
        .with_multicast_dns_mode(rtc::ice::mdns::MulticastDnsMode::Disabled)
        .with_discard_local_candidates_during_ice_restart(true);
    if let Some((disconnected, failed)) = config.ice_timeouts {
        settings = settings.with_ice_timeouts(Some(disconnected), Some(failed), Some(disconnected / 4));
    }
    let bind = match config.network {
        Network::Interfaces => "0.0.0.0:0",
        Network::Loopback => {
            settings = settings.with_include_loopback_candidate(true);
            "127.0.0.1:0"
        }
    };
    let runtime = webrtc::runtime::default_runtime().ok_or_else(|| webrtc::error::Error::Other("no async runtime".into()))?;
    let pc = PeerConnectionBuilder::new()
        .with_configuration(rtc.build())
        .with_media_engine(media)
        .with_interceptor_registry(registry)
        .with_setting_engine(settings.build())
        .with_handler(Arc::new(Handler(events)))
        .with_runtime(runtime)
        .with_udp_addrs(vec![bind])
        .with_data_channel_send_buffer_limit(SEND_BUFFER)
        .build()
        .await?;
    Ok(Arc::new(pc))
}

/// Data channel to sshd and back, until either side ends or no byte has
/// crossed either way for `idle`. Returns why it ended.
async fn splice(dc: Arc<dyn DataChannel>, tcp: TcpStream, idle: Duration) -> Done {
    let _ = tcp.set_nodelay(true);
    let (mut rd, mut wr) = tcp.into_split();
    let out = dc.clone();
    // Milliseconds since `base` at the last byte either way.
    let base = tokio::time::Instant::now();
    let last = Arc::new(AtomicU64::new(0));
    let since = move || base.elapsed().as_millis() as u64;
    let seen = last.clone();
    let mut to_peer = tokio::spawn(async move {
        let mut buf = vec![0u8; 16 * 1024];
        loop {
            match rd.read(&mut buf).await {
                Ok(0) | Err(_) => break ended_by::SSHD,
                Ok(n) => {
                    seen.store(since(), Ordering::Relaxed);
                    if out.send(BytesMut::from(&buf[..n])).await.is_err() {
                        break ended_by::PHONE;
                    }
                }
            }
        }
    });
    let why = loop {
        let idle_at = base + Duration::from_millis(last.load(Ordering::Relaxed)) + idle;
        tokio::select! {
            ev = dc.poll() => match ev {
                Some(DataChannelEvent::OnMessage(m)) => {
                    last.store(since(), Ordering::Relaxed);
                    if wr.write_all(&m.data).await.is_err() {
                        break (reason::CLOSED, ended_by::SSHD);
                    }
                }
                Some(DataChannelEvent::OnClose) | None => break (reason::CLOSED, ended_by::PHONE),
                Some(_) => {}
            },
            by = &mut to_peer => break (reason::CLOSED, by.unwrap_or(ended_by::RUNNER)),
            // Re-armed each pass from the latest byte; it fires only when
            // that byte is `idle` old.
            _ = tokio::time::sleep_until(idle_at) => {
                if base + Duration::from_millis(last.load(Ordering::Relaxed)) + idle <= tokio::time::Instant::now() {
                    break (reason::IDLE, ended_by::RUNNER);
                }
            }
        }
    };
    to_peer.abort();
    let _ = dc.close().await;
    why
}

/// The path a connected session took, as logged.
#[derive(Debug, Clone, PartialEq)]
pub struct Path {
    /// `host`, `srflx`, `prflx` or `relay`: the runner's end of the pair,
    /// or the browser's when the runner's is a host or peer-reflexive one
    /// and the browser's is relayed, so a relay on either side reads `relay`.
    pub kind: String,
    /// `udp`, or for the runner's own relay, how it reaches its TURN server.
    pub wire: String,
    /// The ICE round trip on the selected pair.
    pub rtt_ms: f64,
}

async fn selected_path(pc: &dyn PeerConnection, via: &HashMap<u16, ice::Url>) -> Option<Path> {
    let report = pc.get_stats(Instant::now(), StatsSelector::None).await;
    let selected = report.transport().map(|t| t.selected_candidate_pair_id.clone()).filter(|id| !id.is_empty());
    let pair = report
        .candidate_pairs()
        .find(|p| Some(&p.stats.id) == selected.as_ref())
        .or_else(|| report.candidate_pairs().find(|p| p.nominated))?;
    // webrtc-rs 0.21.1 names a candidate's entry `RTCLocalIceCandidate_<id>`
    // while the pair refers to it as `<id>`; take either.
    let find = |prefix: &str, id: &str| report.get(id).or_else(|| report.get(&format!("{prefix}{id}")));
    let local = match find("RTCLocalIceCandidate_", &pair.local_candidate_id) {
        Some(RTCStatsReportEntry::LocalCandidate(c)) => c,
        _ => return None,
    };
    let remote = match find("RTCRemoteIceCandidate_", &pair.remote_candidate_id) {
        Some(RTCStatsReportEntry::RemoteCandidate(c)) => Some(c),
        _ => None,
    };
    let local_kind = local.candidate_type.to_string();
    let remote_kind = remote.map(|c| c.candidate_type.to_string()).unwrap_or_default();
    let kind = if local_kind == "relay" || remote_kind == "relay" { "relay".to_string() } else { local_kind.clone() };
    let wire = if local_kind == "relay" {
        // A shim's relay names 127.0.0.1:<port> as its server; say what it stands for.
        let port = local.url.rsplit(':').next().and_then(|p| p.split('?').next()).and_then(|p| p.parse::<u16>().ok());
        port.and_then(|p| via.get(&p)).map(|u| u.wire()).unwrap_or("udp").to_string()
    } else {
        "udp".to_string()
    };
    Some(Path { kind, wire, rtt_ms: pair.current_round_trip_time * 1000.0 })
}
