//! TURN over TCP and TLS for the runner, which webrtc-rs 0.21.1 lacks, and
//! UDP TURN that survives a source port the server never answers.
//!
//! webrtc-rs skips every `turns:` and `?transport=tcp` server
//! (`webrtc-0.21.1/src/peer_connection/transport/turn_relayer.rs:272-279`): its
//! TURN client is sans-IO and only the UDP sockets drive it. A runner on a
//! network that blocks UDP (a GCP machine, a corporate network) would have no
//! path at all. So each such server gets a [`Shim`]: a UDP socket on loopback
//! that the library is pointed at as an ordinary `turn:127.0.0.1:<port>`
//! server, and that carries every datagram to the real server over TCP or TLS,
//! framed as RFC 8656 section 12.5 asks. The library's TURN client runs
//! unchanged; it never knows the hop to the server is a stream.
//!
//! Why this rather than patching webrtc-rs or using libdatachannel is in
//! `reports/ov-1535/report.md`.
//!
//! UDP TURN goes through a shim too (ov-1543). Cloudflare's TURN address
//! never answers some source ports at all: measured from this network, 7 to
//! 17 of every 100 fresh ports got no reply to any of 7 retransmits, while
//! every other port was answered the first time. The library has one port per
//! interface, so a dead one cost the whole allocation, and a relay-only
//! session failed about one time in twenty. The shim's [`Wire::Udp`] flow
//! sends from a port of its own and, if the server has not answered within
//! [`UDP_RACE_AFTER`], also from a fresh one, up to [`UDP_RACE_PORTS`]. The
//! first port answered carries the flow; the others close. Nothing is
//! allocated before that first answer (an Allocate without credentials is
//! refused with 401), so no allocation is ever left on a closed port.
//!
//! What it exposes: a UDP port on 127.0.0.1 only, bound when a session's offer
//! is answered and closed when the session ends. Only this machine can reach
//! it. It opens at most [`MAX_FLOWS`] connections, and connects to exactly the
//! one server it was made for. Each sender gets its own connection, because a
//! TURN allocation belongs to the five-tuple its client used. A UDP flow's
//! ports are connected to the server's address, so the kernel drops anything
//! sent to them from anywhere else.

use std::collections::HashMap;
use std::io;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

/// How many senders (TURN allocations) one shim carries.
pub const MAX_FLOWS: usize = 8;
/// How long the TCP connect and TLS handshake may take.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a UDP TURN server may leave a source port unanswered before the
/// flow also tries a fresh one. Cloudflare answers in about 10 ms; a port it
/// has not answered in 400 has, in every probe, never been answered.
pub const UDP_RACE_AFTER: Duration = Duration::from_millis(400);
/// The most source ports a UDP flow tries before the server first answers.
pub const UDP_RACE_PORTS: usize = 4;
/// The largest frame either side may carry: a STUN message or ChannelData is
/// bounded by its 16-bit length.
const MAX_FRAME: usize = 4 + 65535 + 3;

/// How the shim reaches its server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wire {
    Udp,
    Tcp,
    Tls,
}

impl Wire {
    pub fn word(self) -> &'static str {
        match self {
            Wire::Udp => "udp",
            Wire::Tcp => "tcp",
            Wire::Tls => "tls",
        }
    }
}

/// Where a shim connects, and how it checks a TLS server.
#[derive(Clone)]
pub struct Server {
    pub host: String,
    pub port: u16,
    pub wire: Wire,
    pub tls: Arc<rustls::ClientConfig>,
}

/// One loopback TURN port. Dropping it closes the port and every connection.
pub struct Shim {
    local: SocketAddr,
    task: JoinHandle<()>,
}

impl Shim {
    /// The loopback address to hand webrtc-rs as a `turn:` server.
    pub fn local_addr(&self) -> SocketAddr {
        self.local
    }

    pub async fn start(server: Server) -> io::Result<Shim> {
        let socket = Arc::new(bind_udp(([127, 0, 0, 1], 0).into())?);
        let local = socket.local_addr()?;
        let task = tokio::spawn(run(socket, server));
        Ok(Shim { local, task })
    }
}

impl Drop for Shim {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn run(socket: Arc<UdpSocket>, server: Server) {
    // Each flow's task is aborted when this map drops it, so aborting this
    // task (dropping the [`Shim`]) closes every connection at once.
    let mut flows: HashMap<SocketAddr, (mpsc::Sender<Vec<u8>>, Flows)> = HashMap::new();
    let mut buf = vec![0u8; 65536];
    loop {
        // No check on the sender's address: the socket is bound to 127.0.0.1,
        // which only this machine can send to. Another local process could
        // send here too, but every flow it opened would still need this
        // session's TURN credentials, and there are at most MAX_FLOWS.
        let Ok((n, from)) = socket.recv_from(&mut buf).await else { continue };
        flows.retain(|_, (_, task)| !task.0.iter().all(|t| t.is_finished()));
        if !flows.contains_key(&from) {
            if flows.len() >= MAX_FLOWS {
                continue;
            }
            let (tx, rx) = mpsc::channel(256);
            let task = tokio::spawn(flow(socket.clone(), from, server.clone(), rx));
            flows.insert(from, (tx, Flows(vec![task])));
        }
        if let Some((tx, _)) = flows.get(&from) {
            // A full queue drops the datagram, as a congested UDP path would.
            let _ = tx.try_send(buf[..n].to_vec());
        }
    }
}

struct Flows(Vec<JoinHandle<()>>);
impl Drop for Flows {
    fn drop(&mut self) {
        for t in &self.0 {
            t.abort();
        }
    }
}

async fn flow(socket: Arc<UdpSocket>, client: SocketAddr, server: Server, rx: mpsc::Receiver<Vec<u8>>) {
    if server.wire == Wire::Udp {
        return udp_flow(socket, client, server, rx).await;
    }
    stream_flow(socket, client, server, rx).await
}

/// One UDP port's reads, tagged with which port.
async fn read_port(port: Arc<UdpSocket>, index: usize, answers: mpsc::Sender<(usize, Vec<u8>)>) {
    let mut buf = vec![0u8; 65536];
    while let Ok(n) = port.recv(&mut buf).await {
        if answers.send((index, buf[..n].to_vec())).await.is_err() {
            return;
        }
    }
}

/// A UDP socket with the receive buffer the library's own sockets ask for. A
/// relayed connection's bursts wait here too, and the OS default is smaller
/// than one (ov-2199).
fn bind_udp(addr: SocketAddr) -> io::Result<UdpSocket> {
    let socket = webrtc::peer_connection::bind_udp_socket(addr)?;
    socket.set_nonblocking(true)?;
    UdpSocket::from_std(socket)
}

async fn open_port(server: SocketAddr) -> io::Result<Arc<UdpSocket>> {
    let any: SocketAddr = if server.is_ipv4() { ([0, 0, 0, 0], 0).into() } else { (std::net::Ipv6Addr::UNSPECIFIED, 0).into() };
    let port = bind_udp(any)?;
    port.connect(server).await?;
    Ok(Arc::new(port))
}

/// The server's address, IPv4 first, as the library itself picks one.
async fn resolve(server: &Server) -> io::Result<SocketAddr> {
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((server.host.as_str(), server.port)).await?.collect();
    addrs.iter().find(|a| a.is_ipv4()).or(addrs.first()).copied().ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "the TURN server's name resolved to nothing"))
}

/// A UDP TURN flow: race fresh source ports until the server answers one,
/// then carry everything on that one.
async fn udp_flow(socket: Arc<UdpSocket>, client: SocketAddr, server: Server, mut rx: mpsc::Receiver<Vec<u8>>) {
    let addr = match tokio::time::timeout(CONNECT_TIMEOUT, resolve(&server)).await {
        Ok(Ok(addr)) => addr,
        _ => {
            tracing::warn!(host = %server.host, port = server.port, "TURN server name did not resolve");
            return;
        }
    };
    let (answers_tx, mut answers) = mpsc::channel::<(usize, Vec<u8>)>(256);
    // Index i is the i-th port tried; `None` once closed. Dropping a slot
    // aborts its reader, which holds the port's last reference.
    let mut ports: Vec<Option<(Arc<UdpSocket>, Flows)>> = Vec::new();
    let open = |ports: &mut Vec<Option<(Arc<UdpSocket>, Flows)>>, port: Arc<UdpSocket>| {
        let reader = tokio::spawn(read_port(port.clone(), ports.len(), answers_tx.clone()));
        ports.push(Some((port, Flows(vec![reader]))));
    };
    match open_port(addr).await {
        Ok(port) => open(&mut ports, port),
        Err(error) => {
            tracing::warn!(%error, host = %server.host, port = server.port, wire = "udp", "TURN server unreachable");
            return;
        }
    }
    let mut chosen: Option<usize> = None;
    // The latest datagram sent before any answer, to resend on a fresh port.
    let mut unanswered: Option<Vec<u8>> = None;
    // Until the server grants an allocation, the latest Allocate request, so
    // a 437 can be answered by asking again from a fresh port.
    let mut allocated = false;
    let mut last_allocate: Option<Vec<u8>> = None;
    let mut race_at: Option<tokio::time::Instant> = None;
    loop {
        tokio::select! {
            datagram = rx.recv() => {
                let Some(datagram) = datagram else { break };
                if !allocated && stun_type(&datagram) == Some(ALLOCATE_REQUEST) {
                    last_allocate = Some(datagram.clone());
                }
                match chosen {
                    Some(i) => {
                        if let Some(Some((port, _))) = ports.get(i) {
                            let _ = port.send(&datagram).await;
                        }
                    }
                    None => {
                        for (port, _) in ports.iter().flatten() {
                            let _ = port.send(&datagram).await;
                        }
                        race_at.get_or_insert(tokio::time::Instant::now() + UDP_RACE_AFTER);
                        unanswered = Some(datagram);
                    }
                }
            }
            Some((i, datagram)) = answers.recv() => {
                // A port already closed may still have a datagram queued (a
                // second 437, say): never choose it.
                if !matches!(ports.get(i), Some(Some(_))) {
                    continue;
                }
                if chosen.is_none() {
                    chosen = Some(i);
                    race_at = None;
                    unanswered = None;
                    for (j, slot) in ports.iter_mut().enumerate() {
                        if j != i {
                            *slot = None;
                        }
                    }
                    if i > 0 {
                        tracing::debug!(host = %server.host, port = server.port, tried = i + 1, "TURN server answered only a later source port");
                    }
                }
                if chosen != Some(i) {
                    continue;
                }
                if !allocated && stun_type(&datagram) == Some(ALLOCATE_SUCCESS) {
                    allocated = true;
                    last_allocate = None;
                }
                // 437: the server holds an allocation on this five-tuple
                // already (one whose release never reached it). RFC 8656
                // section 7.2: try another five-tuple. The client never sees
                // the 437; its retransmits of the same request go out on the
                // fresh port, which races as the first one did.
                if !allocated && ports.len() < UDP_RACE_PORTS && is_allocation_mismatch(&datagram) {
                    if let (Some(request), Ok(port)) = (last_allocate.clone(), open_port(addr).await) {
                        tracing::debug!(host = %server.host, port = server.port, "TURN server already held an allocation on this source port; asking from a fresh one");
                        ports[i] = None;
                        chosen = None;
                        let _ = port.send(&request).await;
                        open(&mut ports, port);
                        unanswered = Some(request);
                        race_at = Some(tokio::time::Instant::now() + UDP_RACE_AFTER);
                        continue;
                    }
                }
                let _ = socket.send_to(&datagram, client).await;
            }
            _ = tokio::time::sleep_until(race_at.unwrap_or_else(tokio::time::Instant::now)), if race_at.is_some() && chosen.is_none() => {
                race_at = None;
                if ports.len() >= UDP_RACE_PORTS {
                    continue;
                }
                let Ok(port) = open_port(addr).await else { continue };
                if let Some(datagram) = &unanswered {
                    let _ = port.send(datagram).await;
                }
                open(&mut ports, port);
                race_at = Some(tokio::time::Instant::now() + UDP_RACE_AFTER);
            }
        }
    }
}

async fn stream_flow(socket: Arc<UdpSocket>, client: SocketAddr, server: Server, mut rx: mpsc::Receiver<Vec<u8>>) {
    let connected = tokio::time::timeout(CONNECT_TIMEOUT, connect(&server)).await;
    let stream = match connected {
        Ok(Ok(stream)) => stream,
        Ok(Err(error)) => {
            tracing::warn!(%error, host = %server.host, port = server.port, wire = server.wire.word(), "TURN server unreachable");
            return;
        }
        Err(_) => {
            tracing::warn!(host = %server.host, port = server.port, wire = server.wire.word(), "TURN server connect timed out");
            return;
        }
    };
    let (mut rd, mut wr) = tokio::io::split(stream);
    let reader = tokio::spawn(async move {
        let mut frames = Deframer::default();
        let mut chunk = vec![0u8; 16 * 1024];
        loop {
            let n = match rd.read(&mut chunk).await {
                Ok(0) | Err(_) => return,
                Ok(n) => n,
            };
            frames.push(&chunk[..n]);
            loop {
                match frames.next_frame() {
                    Ok(Some(frame)) => {
                        let _ = socket.send_to(&frame, client).await;
                    }
                    Ok(None) => break,
                    Err(NotTurn) => return,
                }
            }
        }
    });
    let _guard = Flows(vec![reader]);
    while let Some(datagram) = rx.recv().await {
        let Some(framed) = frame_for_stream(&datagram) else { continue };
        if wr.write_all(&framed).await.is_err() {
            return;
        }
    }
}

trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

async fn connect(server: &Server) -> io::Result<Box<dyn Stream>> {
    if server.wire == Wire::Udp {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "UDP is not a stream"));
    }
    let tcp = TcpStream::connect((server.host.as_str(), server.port)).await?;
    tcp.set_nodelay(true)?;
    match server.wire {
        Wire::Tcp | Wire::Udp => Ok(Box::new(tcp)),
        Wire::Tls => {
            let name = rustls::pki_types::ServerName::try_from(server.host.clone())
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "not a TLS server name"))?;
            let tls = tokio_rustls::TlsConnector::from(server.tls.clone()).connect(name, tcp).await?;
            Ok(Box::new(tls))
        }
    }
}

/// A rustls client config that trusts the public web roots.
pub fn public_roots() -> Arc<rustls::ClientConfig> {
    let roots = rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
    with_roots(roots)
}

/// A rustls client config that trusts `roots`, on the `ring` provider.
pub fn with_roots(roots: rustls::RootCertStore) -> Arc<rustls::ClientConfig> {
    // See the same allowance in turnsrv: the `ring` provider has no post-quantum key exchange (ov-1951).
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("ring supports the default protocol versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    Arc::new(config)
}

const ALLOCATE_REQUEST: u16 = 0x0003;
const ALLOCATE_SUCCESS: u16 = 0x0103;
const ALLOCATE_ERROR: u16 = 0x0113;
const ERROR_CODE: u16 = 0x0009;

/// A STUN message's type, or `None` for anything that is not one.
fn stun_type(datagram: &[u8]) -> Option<u16> {
    (datagram.len() >= 20 && datagram[0] & 0xc0 == 0 && datagram[4..8] == [0x21, 0x12, 0xa4, 0x42]).then(|| u16::from_be_bytes([datagram[0], datagram[1]]))
}

/// Whether a datagram is an Allocate error response with code 437,
/// Allocation Mismatch (RFC 8656 section 7.2).
fn is_allocation_mismatch(datagram: &[u8]) -> bool {
    if stun_type(datagram) != Some(ALLOCATE_ERROR) {
        return false;
    }
    let end = (20 + u16::from_be_bytes([datagram[2], datagram[3]]) as usize).min(datagram.len());
    let mut at = 20;
    while at + 4 <= end {
        let kind = u16::from_be_bytes([datagram[at], datagram[at + 1]]);
        let len = u16::from_be_bytes([datagram[at + 2], datagram[at + 3]]) as usize;
        let value = &datagram[at + 4..(at + 4 + len).min(end)];
        if kind == ERROR_CODE && value.len() >= 4 {
            return (value[2] & 0x07) as u16 * 100 + value[3] as u16 == 437;
        }
        at += 4 + len.div_ceil(4) * 4;
    }
    false
}

/// Whether a datagram is ChannelData rather than STUN: a channel number in
/// 0x4000-0x4FFF (RFC 8656 section 12). STUN starts with two zero bits.
fn is_channel_data(first: u8) -> bool {
    (0x40..=0x4f).contains(&first)
}

/// A datagram from the TURN client, as it goes on the stream: STUN as is,
/// ChannelData padded to a multiple of four (RFC 8656 section 12.5). `None`
/// for anything that is neither, or whose length field disagrees with it.
pub fn frame_for_stream(datagram: &[u8]) -> Option<Vec<u8>> {
    if datagram.len() < 4 {
        return None;
    }
    let declared = u16::from_be_bytes([datagram[2], datagram[3]]) as usize;
    if is_channel_data(datagram[0]) {
        let body = 4 + declared;
        if datagram.len() < body {
            return None;
        }
        let mut out = datagram[..body].to_vec();
        out.resize(body.div_ceil(4) * 4, 0);
        Some(out)
    } else if datagram[0] & 0xc0 == 0 {
        (datagram.len() == 20 + declared).then(|| datagram.to_vec())
    } else {
        None
    }
}

/// The server's stream is not TURN framing, so the connection must close.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NotTurn;

/// Splits the server's stream back into datagrams.
#[derive(Default)]
pub struct Deframer {
    buf: Vec<u8>,
}

impl Deframer {
    pub fn push(&mut self, bytes: &[u8]) {
        self.buf.extend_from_slice(bytes);
    }

    /// The next whole datagram, `Ok(None)` until one has arrived, or `Err`
    /// when the stream is not TURN framing and the connection must close.
    pub fn next_frame(&mut self) -> Result<Option<Vec<u8>>, NotTurn> {
        if self.buf.len() < 4 {
            return Ok(None);
        }
        let declared = u16::from_be_bytes([self.buf[2], self.buf[3]]) as usize;
        let (datagram, on_wire) = if is_channel_data(self.buf[0]) {
            (4 + declared, (4 + declared).div_ceil(4) * 4)
        } else if self.buf[0] & 0xc0 == 0 {
            (20 + declared, 20 + declared)
        } else {
            return Err(NotTurn);
        };
        if on_wire > MAX_FRAME {
            return Err(NotTurn);
        }
        if self.buf.len() < on_wire {
            return Ok(None);
        }
        let frame = self.buf[..datagram].to_vec();
        self.buf.drain(..on_wire);
        Ok(Some(frame))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stun(body_len: u16) -> Vec<u8> {
        let mut m = vec![0x00, 0x01];
        m.extend_from_slice(&body_len.to_be_bytes());
        m.extend_from_slice(&[0x21, 0x12, 0xa4, 0x42]);
        m.extend_from_slice(&[7u8; 12]);
        m.extend(std::iter::repeat_n(9u8, body_len as usize));
        m
    }

    fn channel_data(len: u16) -> Vec<u8> {
        let mut m = vec![0x40, 0x00];
        m.extend_from_slice(&len.to_be_bytes());
        m.extend(std::iter::repeat_n(5u8, len as usize));
        m
    }

    #[test]
    fn channel_data_is_padded_on_the_stream_and_unpadded_off_it() {
        let cd = channel_data(5);
        let framed = frame_for_stream(&cd).unwrap();
        assert_eq!(framed.len(), 12, "4 header + 5 data, padded to 12");
        let mut d = Deframer::default();
        d.push(&framed);
        assert_eq!(d.next_frame(), Ok(Some(cd)));
        assert_eq!(d.next_frame(), Ok(None));
    }

    #[test]
    fn frames_split_and_joined_anyhow_come_out_whole_and_in_order() {
        let a = stun(8);
        let b = channel_data(3);
        let c = stun(0);
        let mut wire = frame_for_stream(&a).unwrap();
        wire.extend(frame_for_stream(&b).unwrap());
        wire.extend(frame_for_stream(&c).unwrap());
        for cut in 1..wire.len() {
            let mut d = Deframer::default();
            let mut out = Vec::new();
            for part in [&wire[..cut], &wire[cut..]] {
                d.push(part);
                while let Some(f) = d.next_frame().unwrap() {
                    out.push(f);
                }
            }
            assert_eq!(out, vec![a.clone(), b.clone(), c.clone()], "cut at {cut}");
        }
    }

    #[test]
    fn a_stream_that_is_not_turn_closes() {
        let mut d = Deframer::default();
        d.push(b"SSH-2.0-OpenSSH_10.2\r\n");
        assert_eq!(d.next_frame(), Err(NotTurn));
        let mut d = Deframer::default();
        d.push(&[0xff, 0, 0, 0]);
        assert_eq!(d.next_frame(), Err(NotTurn));
    }

    /// A UDP server that never answers the first `dead` source ports it
    /// sees, as Cloudflare's TURN address does for some, and echoes
    /// everything else. Reports each datagram's source port.
    async fn picky_server(dead: usize) -> (SocketAddr, mpsc::UnboundedReceiver<u16>) {
        let server = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let addr = server.local_addr().unwrap();
        let (seen_tx, seen) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let mut ignored: Vec<SocketAddr> = Vec::new();
            let mut answered: Vec<SocketAddr> = Vec::new();
            let mut buf = vec![0u8; 2048];
            while let Ok((n, from)) = server.recv_from(&mut buf).await {
                let _ = seen_tx.send(from.port());
                if !answered.contains(&from) && (ignored.contains(&from) || ignored.len() < dead) {
                    if !ignored.contains(&from) {
                        ignored.push(from);
                    }
                    continue;
                }
                answered.push(from);
                let _ = server.send_to(&buf[..n], from).await;
            }
        });
        (addr, seen)
    }

    async fn udp_shim(server: SocketAddr) -> (Shim, UdpSocket) {
        let shim = Shim::start(Server { host: server.ip().to_string(), port: server.port(), wire: Wire::Udp, tls: public_roots() }).await.unwrap();
        let client = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        client.connect(shim.local_addr()).await.unwrap();
        (shim, client)
    }

    async fn ask(client: &UdpSocket, body: u16, within: Duration) -> Option<Vec<u8>> {
        client.send(&stun(body)).await.unwrap();
        let mut buf = vec![0u8; 2048];
        let n = tokio::time::timeout(within, client.recv(&mut buf)).await.ok()?.ok()?;
        Some(buf[..n].to_vec())
    }

    fn ports(seen: &mut mpsc::UnboundedReceiver<u16>) -> Vec<u16> {
        let mut out = Vec::new();
        while let Ok(p) = seen.try_recv() {
            if !out.contains(&p) {
                out.push(p);
            }
        }
        out
    }

    /// The library sends one request and, as here, waits: the shim must find
    /// a port the server answers on its own, then keep to it.
    #[tokio::test]
    async fn a_udp_server_that_never_answers_a_port_is_tried_from_a_fresh_one() {
        let (server, mut seen) = picky_server(2).await;
        let (_shim, client) = udp_shim(server).await;
        let started = std::time::Instant::now();
        let reply = ask(&client, 4, Duration::from_secs(3)).await;
        assert_eq!(reply, Some(stun(4)), "no answer through the shim");
        let took = started.elapsed();
        assert!(took >= UDP_RACE_AFTER * 2 && took < UDP_RACE_AFTER * 3, "answered on the third port, after two races: {took:?}");
        let tried = ports(&mut seen);
        assert_eq!(tried.len(), 3, "two dead ports, then one answered: {tried:?}");

        // From now on only the port that was answered carries the flow.
        for body in [8, 12] {
            assert_eq!(ask(&client, body, Duration::from_secs(1)).await, Some(stun(body)));
        }
        assert_eq!(ports(&mut seen), vec![tried[2]], "a later datagram left by a port the server never answered");
    }

    #[tokio::test]
    async fn a_udp_server_that_answers_at_once_is_reached_from_one_port() {
        let (server, mut seen) = picky_server(0).await;
        let (_shim, client) = udp_shim(server).await;
        for body in [0, 4, 8] {
            assert_eq!(ask(&client, body, Duration::from_secs(1)).await, Some(stun(body)));
        }
        tokio::time::sleep(UDP_RACE_AFTER * 2).await;
        assert_eq!(ports(&mut seen).len(), 1, "raced a server that had answered");
    }

    fn message(kind: u16, attrs: &[u8]) -> Vec<u8> {
        let mut m = kind.to_be_bytes().to_vec();
        m.extend_from_slice(&(attrs.len() as u16).to_be_bytes());
        m.extend_from_slice(&[0x21, 0x12, 0xa4, 0x42]);
        m.extend_from_slice(&[3u8; 12]);
        m.extend_from_slice(attrs);
        m
    }

    /// SOFTWARE first, so the parser has an attribute to step over, then
    /// ERROR-CODE.
    fn error_code(code: u16) -> Vec<u8> {
        let mut a = vec![0x80, 0x22, 0x00, 0x01, b'x', 0, 0, 0];
        a.extend_from_slice(&[0x00, 0x09, 0x00, 0x04, 0, 0, (code / 100) as u8, (code % 100) as u8]);
        a
    }

    #[test]
    fn a_437_is_told_from_other_errors() {
        assert!(is_allocation_mismatch(&message(ALLOCATE_ERROR, &error_code(437))));
        assert!(!is_allocation_mismatch(&message(ALLOCATE_ERROR, &error_code(401))));
        assert!(!is_allocation_mismatch(&message(0x0118, &error_code(437))), "not an Allocate response");
        assert!(!is_allocation_mismatch(&message(ALLOCATE_ERROR, &[0x00, 0x09, 0x00, 0x04, 0, 0])), "a truncated attribute");
        assert!(!is_allocation_mismatch(&channel_data(8)));
    }

    /// A server that already holds an allocation on the first source port:
    /// it answers that port's Allocate with 437, and grants it on any other.
    #[tokio::test]
    async fn an_allocation_mismatch_is_asked_again_from_a_fresh_port() {
        let server = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let addr = server.local_addr().unwrap();
        let (seen_tx, mut seen) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let mut first: Option<SocketAddr> = None;
            let mut buf = vec![0u8; 2048];
            while let Ok((n, from)) = server.recv_from(&mut buf).await {
                let _ = seen_tx.send(from.port());
                let reply = if *first.get_or_insert(from) == from { message(ALLOCATE_ERROR, &error_code(437)) } else { message(ALLOCATE_SUCCESS, &[]) };
                let _ = (n, server.send_to(&reply, from).await);
            }
        });
        let (_shim, client) = udp_shim(addr).await;
        client.send(&message(ALLOCATE_REQUEST, &[])).await.unwrap();
        let mut buf = vec![0u8; 2048];
        let n = tokio::time::timeout(Duration::from_secs(2), client.recv(&mut buf)).await.expect("an answer").unwrap();
        assert_eq!(stun_type(&buf[..n]), Some(ALLOCATE_SUCCESS), "the client was handed the 437, not a grant from a fresh port");
        assert_eq!(ports(&mut seen).len(), 2);
    }

    #[tokio::test]
    async fn a_udp_server_that_answers_no_port_is_tried_from_at_most_four() {
        let (server, mut seen) = picky_server(usize::MAX).await;
        let (_shim, client) = udp_shim(server).await;
        assert_eq!(ask(&client, 4, UDP_RACE_AFTER * (UDP_RACE_PORTS as u32 + 2)).await, None);
        assert_eq!(ports(&mut seen).len(), UDP_RACE_PORTS);
    }

    #[test]
    fn a_datagram_whose_length_lies_is_not_sent() {
        let mut s = stun(8);
        s.pop();
        assert_eq!(frame_for_stream(&s), None);
        assert_eq!(frame_for_stream(&[0x80, 0, 0, 0]), None);
        assert_eq!(frame_for_stream(&channel_data(4)[..6]), None);
    }
}
