//! A stand-in browser and relay for the door's tests.
//!
//! The browser is a second webrtc-rs peer that offers, as a page would, a data
//! channel labelled `ssh`. The relay is a router in this process: it hands the
//! browser's offer and candidates to [`Door::handle`] as the parsed messages
//! the real relay's frames become, and the door's answers back. Both sides
//! gather on 127.0.0.1 only ([`Network::Loopback`]), because this Mac's
//! firewall holds incoming UDP to an unsigned test binary on its LAN address
//! (reports/ov-1502, problem 2).

#![allow(dead_code)]

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::BytesMut;
use farcooler_rtc::door::{Config, Door, Enrollment, Network, Path};
use farcooler_rtc::signal::{Device, Inbound, Outbound};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use webrtc::data_channel::{DataChannel, DataChannelEvent, RTCDataChannelInit};
use webrtc::peer_connection::{
    MediaEngine, PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
    RTCIceCandidateInit, RTCIceServer, RTCIceTransportPolicy, RTCPeerConnectionIceEvent, RTCSessionDescription,
    Registry, SettingEngineBuilder, register_default_interceptors,
};

pub const FINGERPRINT: &str = "SHA256:enrolled-device-key";
pub const CLIENT_ID: &str = "dev-1";

/// Which fingerprints are enrolled, changeable mid-test to stand for a revoke.
#[derive(Default)]
pub struct Enrolled(pub Mutex<HashMap<String, String>>);

impl Enrolled {
    pub fn one() -> Arc<Enrolled> {
        let e = Enrolled::default();
        e.0.lock().unwrap().insert(FINGERPRINT.into(), CLIENT_ID.into());
        Arc::new(e)
    }
    pub fn revoke_all(&self) {
        self.0.lock().unwrap().clear();
    }
}

#[async_trait::async_trait]
impl Enrollment for Enrolled {
    async fn enrolled(&self, fingerprints: &[String]) -> Option<String> {
        let map = self.0.lock().unwrap();
        fingerprints.iter().find_map(|f| map.get(f).cloned())
    }
}

/// The door, its enrollment, and the router standing in for the relay.
pub struct Rig {
    pub door: Door,
    pub enrolled: Arc<Enrolled>,
    pub paths: mpsc::UnboundedReceiver<(String, Path)>,
    routes: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<Outbound>>>>,
}

impl Rig {
    pub fn new(sshd: SocketAddr, tweak: impl FnOnce(&mut Config)) -> Rig {
        // The door's own lines and the library's warnings show with a failed
        // test, so one that fails in CI leaves a trace (ov-2199). RUST_LOG
        // replaces this: farcooler_rtc=debug shows more.
        let filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "farcooler_rtc=info,webrtc=warn,rtc=warn".into());
        let _ = tracing_subscriber::fmt().with_env_filter(filter).with_test_writer().try_init();
        let (paths_tx, paths) = mpsc::unbounded_channel();
        let mut config = Config::new(sshd);
        config.network = Network::Loopback;
        config.paths = Some(paths_tx);
        tweak(&mut config);
        let enrolled = Enrolled::one();
        let (out_tx, mut out) = mpsc::channel::<Outbound>(256);
        let door = Door::new(config, enrolled.clone(), out_tx);
        let routes: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<Outbound>>>> = Arc::default();
        let r = routes.clone();
        tokio::spawn(async move {
            while let Some(msg) = out.recv().await {
                let session = match &msg {
                    Outbound::Answer { session, .. } | Outbound::Candidate { session, .. } | Outbound::End { session, .. } => session.clone(),
                };
                if let Some(tx) = r.lock().unwrap().get(&session) {
                    let _ = tx.send(msg);
                }
            }
        });
        Rig { door, enrolled, paths, routes }
    }

    /// What the door sends for `session`, from now on.
    pub fn route(&self, session: &str) -> mpsc::UnboundedReceiver<Outbound> {
        let (tx, rx) = mpsc::unbounded_channel();
        self.routes.lock().unwrap().insert(session.to_string(), tx);
        rx
    }

    pub async fn ice_servers(&self, session: &str, urls: &[String], user: &str, pass: &str) {
        self.door
            .handle(Inbound::IceServers {
                session: session.into(),
                urls: urls.to_vec(),
                username: Some(user.into()),
                credential: Some(pass.into()),
                ttl: Some(3600),
                stun_only: None,
            })
            .await;
    }

    pub async fn offer(&self, session: &str, sdp: &str, fingerprints: &[&str]) {
        self.door
            .handle(Inbound::Offer {
                session: session.into(),
                sdp: sdp.into(),
                device: Device { id: "dk_1".into(), account: "user_1".into(), fingerprints: fingerprints.iter().map(|s| s.to_string()).collect() },
                restart: None,
            })
            .await;
    }

    pub async fn end(&self, session: &str) {
        self.door.handle(Inbound::End { session: session.into(), reason: "closed".into() }).await;
    }

    /// Wait for the door's path report for `session`.
    pub async fn path(&mut self, session: &str) -> Path {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match tokio::time::timeout(left, self.paths.recv()).await {
                Ok(Some((s, p))) if s == session => return p,
                Ok(Some(_)) => continue,
                _ => panic!("the door never reported a path for {session}"),
            }
        }
    }
}

enum BrowserEvent {
    Candidate(RTCIceCandidateInit),
}

struct BrowserHandler(mpsc::UnboundedSender<BrowserEvent>);

#[async_trait::async_trait]
impl PeerConnectionEventHandler for BrowserHandler {
    async fn on_ice_candidate(&self, event: RTCPeerConnectionIceEvent) {
        if let Ok(init) = event.candidate.to_json() {
            let _ = self.0.send(BrowserEvent::Candidate(init));
        }
    }
}

/// The page's peer: an offer with one `ssh` data channel.
pub struct Browser {
    pub pc: Arc<dyn PeerConnection>,
    pub dc: Arc<dyn DataChannel>,
    pub offer: String,
    events: Option<mpsc::UnboundedReceiver<BrowserEvent>>,
    /// The door's `end` reasons for this session, once connected.
    ends: Option<mpsc::UnboundedReceiver<String>>,
    /// Every candidate the door trickled to this browser.
    pub door_candidates: Arc<Mutex<Vec<String>>>,
    /// Messages that came before the channel said it was open, which
    /// `connect` throws away: the first byte of each, and its length
    /// (ov-2199). A test that then hears nothing says these.
    pub early: Vec<(Option<u8>, usize)>,
}

impl Browser {
    pub async fn new(ice: Vec<RTCIceServer>, relay_only: bool) -> Browser {
        Browser::build(ice, relay_only, Network::Loopback).await
    }

    /// A browser that gathers on every interface, as a real one does.
    pub async fn on_interfaces(ice: Vec<RTCIceServer>) -> Browser {
        Browser::build(ice, false, Network::Interfaces).await
    }

    /// A relay-only browser on every interface, for a TURN server off this
    /// machine: a socket on 127.0.0.1 cannot send to one.
    ///
    /// It nominates a relayed pair as soon as one works. webrtc-rs, as the
    /// controlling side, otherwise waits 2 s from the start of checks before
    /// it will (`relay_acceptance_min_wait`, after pion), which would be the
    /// largest part of any open time measured here and is the browser's
    /// policy, not the runner's: the runner answers, so it never nominates.
    pub async fn relayed_on_interfaces(ice: Vec<RTCIceServer>) -> Browser {
        Browser::build_with(ice, true, Network::Interfaces, Some(Duration::ZERO), "").await
    }

    /// A page whose `ssh` channel names `protocol` (ov-1898).
    pub async fn speaking(protocol: &str) -> Browser {
        Browser::build_with(vec![], false, Network::Loopback, None, protocol).await
    }

    async fn build(ice: Vec<RTCIceServer>, relay_only: bool, network: Network) -> Browser {
        Browser::build_with(ice, relay_only, network, None, "").await
    }

    async fn build_with(ice: Vec<RTCIceServer>, relay_only: bool, network: Network, relay_wait: Option<Duration>, protocol: &str) -> Browser {
        let mut media = MediaEngine::default();
        let registry = register_default_interceptors(Registry::new(), &mut media).unwrap();
        let mut rtc = RTCConfigurationBuilder::new().with_ice_servers(ice);
        if relay_only {
            rtc = rtc.with_ice_transport_policy(RTCIceTransportPolicy::Relay);
        }
        let loopback = network == Network::Loopback;
        let settings = SettingEngineBuilder::new()
            .with_multicast_dns_mode(rtc::ice::mdns::MulticastDnsMode::Disabled)
            .with_include_loopback_candidate(loopback)
            .with_relay_acceptance_min_wait(relay_wait)
            .build();
        let (tx, rx) = mpsc::unbounded_channel();
        let pc = PeerConnectionBuilder::new()
            .with_configuration(rtc.build())
            .with_media_engine(media)
            .with_interceptor_registry(registry)
            .with_setting_engine(settings)
            .with_handler(Arc::new(BrowserHandler(tx)))
            .with_runtime(webrtc::runtime::default_runtime().unwrap())
            .with_udp_addrs(vec![if loopback { "127.0.0.1:0" } else { "0.0.0.0:0" }])
            .build()
            .await
            .expect("the browser's peer connection");
        let pc: Arc<dyn PeerConnection> = Arc::new(pc);
        let dc = pc.create_data_channel("ssh", Some(RTCDataChannelInit { ordered: true, protocol: protocol.into(), ..Default::default() })).await.expect("the ssh data channel");
        let offer = pc.create_offer(None).await.expect("an offer");
        pc.set_local_description(offer).await.expect("set the offer");
        let offer = pc.local_description().await.expect("the offer").sdp;
        Browser { pc, dc, offer, events: Some(rx), ends: None, door_candidates: Arc::default(), early: Vec::new() }
    }

    /// The browser's own trickled candidates, for a test that carries them
    /// itself rather than through a [`Rig`].
    pub fn take_candidates(&mut self) -> mpsc::UnboundedReceiver<RTCIceCandidateInit> {
        let mut events = self.events.take().expect("candidates are taken once");
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Some(BrowserEvent::Candidate(c)) = events.recv().await {
                if tx.send(c).is_err() {
                    return;
                }
            }
        });
        rx
    }

    /// Offer through `rig` as `session`, trickle both ways, and return when
    /// the data channel is open, or the door's `end` reason if it ended it.
    pub async fn connect(&mut self, rig: &Rig, session: &str, timeout: Duration) -> Result<Duration, String> {
        self.connect_as(rig, session, FINGERPRINT, timeout).await
    }

    /// [`Browser::connect`] as the device holding `fingerprint`.
    pub async fn connect_as(&mut self, rig: &Rig, session: &str, fingerprint: &str, timeout: Duration) -> Result<Duration, String> {
        let started = Instant::now();
        let mut from_door = rig.route(session);
        rig.offer(session, &self.offer, &[fingerprint]).await;
        let door = rig.door.clone();
        let mut events = self.events.take().expect("connect once");
        let s = session.to_string();
        // Relayed candidates each side gathered, so a failure says whose
        // allocation never came up.
        let relays = Arc::new([std::sync::atomic::AtomicUsize::new(0), std::sync::atomic::AtomicUsize::new(0)]);
        let is_relay = |c: &str| c.contains(" typ relay");
        let mine = relays.clone();
        tokio::spawn(async move {
            while let Some(BrowserEvent::Candidate(c)) = events.recv().await {
                if is_relay(&c.candidate) {
                    mine[1].fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
                door.handle(Inbound::Candidate { session: s.clone(), candidate: c.candidate, sdp_mid: c.sdp_mid, sdp_mline_index: c.sdp_mline_index }).await;
            }
        });
        let pc = self.pc.clone();
        let theirs = relays.clone();
        let heard = self.door_candidates.clone();
        let (ended_tx, mut ended) = mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Some(msg) = from_door.recv().await {
                match msg {
                    Outbound::Answer { sdp, .. } => {
                        pc.set_remote_description(RTCSessionDescription::answer(sdp).unwrap()).await.expect("the answer applies");
                    }
                    Outbound::Candidate { candidate, sdp_mid, sdp_mline_index, .. } => {
                        if is_relay(&candidate) {
                            theirs[0].fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        }
                        heard.lock().unwrap().push(candidate.clone());
                        let _ = pc.add_ice_candidate(RTCIceCandidateInit { candidate, sdp_mid, sdp_mline_index, ..Default::default() }).await;
                    }
                    Outbound::End { reason, .. } => {
                        let _ = ended_tx.send(reason);
                    }
                }
            }
        });
        let opened = async {
            loop {
                match self.dc.poll().await {
                    Some(DataChannelEvent::OnOpen) => return Ok(started.elapsed()),
                    Some(DataChannelEvent::OnMessage(m)) => self.early.push((m.data.first().copied(), m.data.len())),
                    Some(_) => continue,
                    None => return Err("the channel ended before it opened".to_string()),
                }
            }
        };
        let counts = || {
            let n = |i: usize| relays[i].load(std::sync::atomic::Ordering::Relaxed);
            format!("relayed candidates: door {}, browser {}", n(0), n(1))
        };
        let r = tokio::select! {
            r = opened => r,
            Some(reason) = ended.recv() => Err(format!("the door ended it: {reason} ({})", counts())),
            _ = tokio::time::sleep(timeout) => Err(format!("timed out ({})", counts())),
        };
        self.ends = Some(ended);
        r
    }

    /// The reason the door ends this session with, if it does within `within`.
    pub async fn ended(&mut self, within: Duration) -> Option<String> {
        let ends = self.ends.as_mut().expect("connect first");
        tokio::time::timeout(within, ends.recv()).await.ok().flatten()
    }

    /// A TCP port on loopback whose one connection is spliced to the channel,
    /// for a real `ssh` client to dial.
    pub async fn tcp_port(&self) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let dc = self.dc.clone();
        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let (mut rd, mut wr) = tcp.into_split();
            let out = dc.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 16 * 1024];
                loop {
                    match rd.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if out.send(BytesMut::from(&buf[..n])).await.is_err() {
                                break;
                            }
                        }
                    }
                }
            });
            while let Some(ev) = dc.poll().await {
                match ev {
                    DataChannelEvent::OnMessage(m) => {
                        if wr.write_all(&m.data).await.is_err() {
                            break;
                        }
                    }
                    DataChannelEvent::OnClose => break,
                    _ => {}
                }
            }
        });
        port
    }

    /// Keystroke echo through the channel: one byte out, wait for it back.
    /// The door must be splicing to [`echo_server`]. Returns each round trip.
    pub async fn echoes(&self, n: usize) -> Vec<Duration> {
        let mut out = Vec::with_capacity(n);
        for i in 0..n {
            let t = Instant::now();
            self.dc.send(BytesMut::from(&[b'a' + (i % 26) as u8][..])).await.expect("send a keystroke");
            loop {
                match tokio::time::timeout(Duration::from_secs(5), self.dc.poll()).await {
                    Ok(Some(DataChannelEvent::OnMessage(_))) => break,
                    Ok(Some(_)) => continue,
                    _ => panic!("no echo for keystroke {i}"),
                }
            }
            out.push(t.elapsed());
        }
        out
    }
}

/// A TCP echo server, standing in for sshd and the pty.
pub async fn echo_server() -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = listener.accept().await {
            tokio::spawn(async move {
                let _ = s.set_nodelay(true);
                let mut buf = [0u8; 4096];
                loop {
                    match s.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => {
                            if s.write_all(&buf[..n]).await.is_err() {
                                return;
                            }
                        }
                    }
                }
            });
        }
    });
    addr
}

pub fn median(mut d: Vec<Duration>) -> Duration {
    d.sort();
    d[d.len() / 2]
}

/// Whether anything answers on a TCP address, for sshd's readiness.
pub async fn answers(addr: SocketAddr) -> bool {
    TcpStream::connect(addr).await.is_ok()
}

// ICE restarts (ov-1653), for the tests that move a session.

pub async fn restart_offer(rig: &Rig, session: &str, restart: &str, sdp: &str, fingerprint: &str) {
    rig.door
        .handle(Inbound::Offer {
            session: session.into(),
            sdp: sdp.into(),
            device: Device { id: "dk_1".into(), account: "user_1".into(), fingerprints: vec![fingerprint.into()] },
            restart: Some(restart.into()),
        })
        .await;
}

pub async fn next(rx: &mut mpsc::UnboundedReceiver<Outbound>) -> Outbound {
    tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("the door answers in time").expect("the door answers")
}

/// What a page that slept looks like to the runner: the browser stops
/// answering the session's ICE (its own credentials change, unsignaled), so
/// the door's consent checks go unanswered and ICE fails.
pub async fn go_quiet(browser: &Browser) {
    browser.pc.restart_ice().await.expect("restart asked for");
    let offer = browser.pc.create_offer(None).await.expect("a restart offer");
    browser.pc.set_local_description(offer).await.expect("set the restart offer");
}

/// The restart a woken page sends, on `session`, naming `live`: a fresh one,
/// as tunnel.ts makes it on waking; answered and trickled as tunnel.ts does.
/// The browser's own candidates still reach the door through `connect`'s
/// forwarder, on the first session, which the door maps to the live one.
/// Returns the trickle task.
pub async fn wake(rig: &Rig, browser: &Browser, session: &str, live: &str) -> Result<tokio::task::JoinHandle<()>, String> {
    let mut on = rig.route(session);
    go_quiet(browser).await;
    let sdp = browser.pc.local_description().await.expect("the restart offer").sdp;
    restart_offer(rig, session, live, &sdp, FINGERPRINT).await;
    let answer = match next(&mut on).await {
        Outbound::Answer { sdp, .. } => sdp,
        other => return Err(format!("{other:?}")),
    };
    browser.pc.set_remote_description(RTCSessionDescription::answer(answer).unwrap()).await.expect("the restart answer applies");
    let pc = browser.pc.clone();
    Ok(tokio::spawn(async move {
        while let Some(Outbound::Candidate { candidate, sdp_mid, sdp_mline_index, .. }) = on.recv().await {
            let _ = pc.add_ice_candidate(RTCIceCandidateInit { candidate, sdp_mid, sdp_mline_index, ..Default::default() }).await;
        }
    }))
}

/// Short ICE timers, so a failed path takes 2 s here and not 30.
pub fn quick(grace: Duration) -> impl FnOnce(&mut farcooler_rtc::door::Config) {
    move |c| {
        c.ice_timeouts = Some((Duration::from_millis(500), Duration::from_millis(1500)));
        c.grace = grace;
    }
}

pub async fn until(what: &str, within: Duration, mut done: impl FnMut() -> bool) {
    let by = std::time::Instant::now() + within;
    while !done() {
        assert!(std::time::Instant::now() < by, "{what}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}
