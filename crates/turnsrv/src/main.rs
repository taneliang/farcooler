//! A local TURN server for tests (ov-1535, ov-1536; in Rust since ov-1538).
//!
//! Not product code. It stands in for Cloudflare TURN so relayed paths can be
//! shown without a key: UDP, TCP and TLS listeners, each optional, all on
//! loopback, with one long-term credential.
//!
//!     turnsrv -udp 127.0.0.1:0 -tcp 127.0.0.1:0 -tls 127.0.0.1:0 -cert c.pem -key k.pem
//!
//! It prints one line per listener, `udp 127.0.0.1:NNNN`, then `ready`, and
//! serves until stdin closes, so a test that dies takes it with it.
//!
//! It is as much of RFC 8656 as browsers and webrtc-rs use: Binding, Allocate
//! (UDP relays only, on 127.0.0.1), Refresh, CreatePermission, ChannelBind,
//! Send and Data indications, and ChannelData. The nonce never goes stale, and
//! channel bindings last as long as their allocation.

use std::collections::HashMap;
use std::error::Error;
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use hmac::{Hmac, Mac};
use md5::{Digest, Md5};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, UdpSocket};
use tokio::sync::mpsc;
use tokio::task::AbortHandle;
use tokio::time::Instant;

const COOKIE: u32 = 0x2112_A442;

const BINDING: u16 = 0x001;
const ALLOCATE: u16 = 0x003;
const REFRESH: u16 = 0x004;
const SEND: u16 = 0x006;
const DATA: u16 = 0x007;
const CREATE_PERMISSION: u16 = 0x008;
const CHANNEL_BIND: u16 = 0x009;

const REQUEST: u16 = 0;
const INDICATION: u16 = 1;
const SUCCESS: u16 = 2;
const ERROR: u16 = 3;

const USERNAME: u16 = 0x0006;
const MESSAGE_INTEGRITY: u16 = 0x0008;
const ERROR_CODE: u16 = 0x0009;
const CHANNEL_NUMBER: u16 = 0x000C;
const LIFETIME: u16 = 0x000D;
const XOR_PEER_ADDRESS: u16 = 0x0012;
const DATA_ATTR: u16 = 0x0013;
const REALM: u16 = 0x0014;
const NONCE: u16 = 0x0015;
const XOR_RELAYED_ADDRESS: u16 = 0x0016;
const REQUESTED_ADDRESS_FAMILY: u16 = 0x0017;
const REQUESTED_TRANSPORT: u16 = 0x0019;
const XOR_MAPPED_ADDRESS: u16 = 0x0020;
const FINGERPRINT: u16 = 0x8028;

const DEFAULT_LIFETIME: u32 = 600;
const MAX_LIFETIME: u32 = 3600;
const PERMISSION_LIFETIME: Duration = Duration::from_secs(300);
/// Frames queued for one TCP or TLS client before more are dropped, as UDP
/// would drop them, so a client that stops reading cannot grow the queue.
const STREAM_QUEUE: usize = 1024;

type Failure = (u16, &'static str);

fn u16_at(b: &[u8], i: usize) -> u16 {
    u16::from_be_bytes([b[i], b[i + 1]])
}

fn u32_at(b: &[u8], i: usize) -> u32 {
    u32::from_be_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}

/// A parsed STUN message, borrowing the datagram it came in.
struct Msg<'a> {
    method: u16,
    class: u16,
    txid: [u8; 12],
    raw: &'a [u8],
    /// Each attribute's type, value and the offset of its header in `raw`.
    attrs: Vec<(u16, &'a [u8], usize)>,
}

impl<'a> Msg<'a> {
    fn parse(b: &'a [u8]) -> Option<Msg<'a>> {
        if b.len() < 20 || b[0] & 0xc0 != 0 || u32_at(b, 4) != COOKIE {
            return None;
        }
        let raw = b.get(..20 + u16_at(b, 2) as usize)?;
        let t = u16_at(raw, 0);
        let mut attrs = Vec::new();
        let mut off = 20;
        while off + 4 <= raw.len() {
            let len = u16_at(raw, off + 2) as usize;
            attrs.push((u16_at(raw, off), raw.get(off + 4..off + 4 + len)?, off));
            off += 4 + len.next_multiple_of(4);
        }
        Some(Msg {
            method: (t & 0xf) | ((t >> 1) & 0x70) | ((t >> 2) & 0xf80),
            class: ((t >> 4) & 1) | ((t >> 7) & 2),
            txid: raw[8..20].try_into().unwrap(),
            raw,
            attrs,
        })
    }

    fn get(&self, ty: u16) -> Option<&'a [u8]> {
        self.attrs.iter().find(|a| a.0 == ty).map(|a| a.1)
    }

    fn text(&self, ty: u16) -> Option<&'a str> {
        self.get(ty).and_then(|v| std::str::from_utf8(v).ok())
    }

    fn peer(&self) -> Option<SocketAddr> {
        unxor(self.get(XOR_PEER_ADDRESS)?, &self.txid)
    }

    /// The lifetime a request asks for, in the range RFC 8656 section 7.2 allows.
    fn lifetime(&self) -> u32 {
        match self.get(LIFETIME) {
            Some(v) if v.len() == 4 => u32_at(v, 0).clamp(DEFAULT_LIFETIME, MAX_LIFETIME),
            _ => DEFAULT_LIFETIME,
        }
    }
}

fn xor_key(txid: &[u8; 12]) -> [u8; 16] {
    let mut k = [0; 16];
    k[..4].copy_from_slice(&COOKIE.to_be_bytes());
    k[4..].copy_from_slice(txid);
    k
}

fn unxor(v: &[u8], txid: &[u8; 12]) -> Option<SocketAddr> {
    let port = u16_at(v.get(..4)?, 2) ^ (COOKIE >> 16) as u16;
    let k = xor_key(txid);
    let ip = match v[1] {
        1 => IpAddr::V4(Ipv4Addr::from(u32_at(v.get(..8)?, 4) ^ COOKIE)),
        2 => {
            let mut a: [u8; 16] = v.get(4..20)?.try_into().unwrap();
            a.iter_mut().zip(k).for_each(|(b, k)| *b ^= k);
            IpAddr::V6(Ipv6Addr::from(a))
        }
        _ => return None,
    };
    Some(SocketAddr::new(ip, port))
}

/// A STUN message being written.
struct Out(Vec<u8>);

impl Out {
    fn new(method: u16, class: u16, txid: &[u8; 12]) -> Out {
        let t = (method & 0xf) | ((method & 0x70) << 1) | ((method & 0xf80) << 2) | ((class & 1) << 4) | ((class & 2) << 7);
        let mut b = Vec::with_capacity(128);
        b.extend_from_slice(&t.to_be_bytes());
        b.extend_from_slice(&[0, 0]);
        b.extend_from_slice(&COOKIE.to_be_bytes());
        b.extend_from_slice(txid);
        Out(b)
    }

    fn set_len(&mut self, len: usize) {
        self.0[2..4].copy_from_slice(&(len as u16).to_be_bytes());
    }

    fn attr(&mut self, ty: u16, v: &[u8]) {
        self.0.extend_from_slice(&ty.to_be_bytes());
        self.0.extend_from_slice(&(v.len() as u16).to_be_bytes());
        self.0.extend_from_slice(v);
        self.0.resize(self.0.len().next_multiple_of(4), 0);
        self.set_len(self.0.len() - 20);
    }

    fn addr(&mut self, ty: u16, a: SocketAddr) {
        let txid: [u8; 12] = self.0[8..20].try_into().unwrap();
        let mut v = vec![0, 0];
        v.extend_from_slice(&(a.port() ^ (COOKIE >> 16) as u16).to_be_bytes());
        match a.ip() {
            IpAddr::V4(ip) => {
                v[1] = 1;
                v.extend_from_slice(&(u32::from(ip) ^ COOKIE).to_be_bytes());
            }
            IpAddr::V6(ip) => {
                v[1] = 2;
                v.extend(ip.octets().iter().zip(xor_key(&txid)).map(|(b, k)| b ^ k));
            }
        }
        self.attr(ty, &v);
    }

    fn error(method: u16, txid: &[u8; 12], (code, reason): Failure) -> Out {
        let mut out = Out::new(method, ERROR, txid);
        let mut v = vec![0, 0, (code / 100) as u8, (code % 100) as u8];
        v.extend_from_slice(reason.as_bytes());
        out.attr(ERROR_CODE, &v);
        out
    }

    /// MESSAGE-INTEGRITY covers the header with its length already counting
    /// the attribute itself (RFC 8489 section 14.5).
    fn integrity(&mut self, key: &[u8]) {
        self.set_len(self.0.len() - 20 + 24);
        let mut mac = Hmac::<sha1::Sha1>::new_from_slice(key).unwrap();
        mac.update(&self.0);
        self.attr(MESSAGE_INTEGRITY, &mac.finalize().into_bytes());
    }

    fn fingerprint(&mut self) {
        self.set_len(self.0.len() - 20 + 8);
        let crc = crc32fast::hash(&self.0) ^ 0x5354_554e;
        self.attr(FINGERPRINT, &crc.to_be_bytes());
    }
}

/// The way back to one client.
#[derive(Clone)]
enum Back {
    Udp(Arc<UdpSocket>, SocketAddr),
    Stream(mpsc::Sender<Vec<u8>>),
}

impl Back {
    fn send(&self, mut m: Vec<u8>) {
        match self {
            Back::Udp(sock, to) => {
                let _ = sock.try_send_to(&m, *to);
            }
            Back::Stream(tx) => {
                // On a stream ChannelData is padded to four bytes (RFC 8656
                // section 12.5); STUN messages already are.
                m.resize(m.len().next_multiple_of(4), 0);
                let _ = tx.try_send(m);
            }
        }
    }
}

/// One client five-tuple, and the allocation it holds, if any.
struct Session {
    back: Back,
    client: SocketAddr,
    alloc: Mutex<Option<Alloc>>,
}

struct Alloc {
    relay: Arc<UdpSocket>,
    state: Arc<Mutex<Relay>>,
    /// The Allocate that made it, so a retransmission gets the same answer.
    txid: [u8; 12],
    task: AbortHandle,
}

impl Drop for Alloc {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Relay {
    expires: Instant,
    perms: HashMap<IpAddr, Instant>,
    channels: HashMap<u16, SocketAddr>,
}

impl Relay {
    fn permits(&self, ip: IpAddr) -> bool {
        self.perms.get(&ip).is_some_and(|t| *t > Instant::now())
    }

    fn channel_of(&self, peer: SocketAddr) -> Option<u16> {
        self.channels.iter().find(|(_, p)| **p == peer).map(|(c, _)| *c)
    }
}

struct Server {
    user: String,
    realm: String,
    /// The long-term key, MD5(user:realm:pass) (RFC 8489 section 9.2.2).
    key: [u8; 16],
    nonce: String,
}

impl Server {
    fn handle(&self, s: &Arc<Session>, b: &[u8]) {
        if b.len() >= 4 && b[0] & 0xc0 == 0x40 {
            let Some(data) = b.get(4..4 + u16_at(b, 2) as usize) else { return };
            if let Some(a) = s.alloc.lock().unwrap().as_ref()
                && let Some(peer) = a.state.lock().unwrap().channels.get(&u16_at(b, 0)).copied()
            {
                let _ = a.relay.try_send_to(data, peer);
            }
            return;
        }
        let Some(m) = Msg::parse(b) else { return };
        let fingerprint = m.get(FINGERPRINT).is_some();
        let mut out = match (m.class, m.method) {
            (INDICATION, SEND) => return self.send(s, &m),
            (REQUEST, BINDING) => {
                let mut out = Out::new(BINDING, SUCCESS, &m.txid);
                out.addr(XOR_MAPPED_ADDRESS, s.client);
                out
            }
            (REQUEST, ALLOCATE | REFRESH | CREATE_PERMISSION | CHANNEL_BIND) => match self.authenticate(&m) {
                Err(mut out) => {
                    if fingerprint {
                        out.fingerprint();
                    }
                    return s.back.send(out.0);
                }
                Ok(()) => {
                    let mut out = Out::new(m.method, SUCCESS, &m.txid);
                    let done = match m.method {
                        ALLOCATE => self.allocate(s, &m, &mut out),
                        REFRESH => refresh(s, &m, &mut out),
                        CREATE_PERMISSION => permit(s, &m),
                        _ => bind_channel(s, &m),
                    };
                    let mut out = done.map_or_else(|f| Out::error(m.method, &m.txid, f), |()| out);
                    out.integrity(&self.key);
                    out
                }
            },
            _ => return,
        };
        if fingerprint {
            out.fingerprint();
        }
        s.back.send(out.0);
    }

    /// Checks a request's long-term credential, or gives the unsigned error
    /// that tells the client what to use (RFC 8489 section 9.2.4).
    fn authenticate(&self, m: &Msg) -> Result<(), Out> {
        let challenge = |f: Failure| {
            let mut out = Out::error(m.method, &m.txid, f);
            out.attr(REALM, self.realm.as_bytes());
            out.attr(NONCE, self.nonce.as_bytes());
            out
        };
        let Some(&(_, mac, at)) = m.attrs.iter().find(|a| a.0 == MESSAGE_INTEGRITY) else {
            return Err(challenge((401, "Unauthorized")));
        };
        if m.text(NONCE) != Some(self.nonce.as_str()) {
            return Err(challenge((438, "Stale Nonce")));
        }
        if m.text(USERNAME) != Some(self.user.as_str()) || m.text(REALM) != Some(self.realm.as_str()) {
            return Err(challenge((401, "Unauthorized")));
        }
        let mut signed = m.raw[..at].to_vec();
        signed[2..4].copy_from_slice(&((at - 20 + 24) as u16).to_be_bytes());
        let mut check = Hmac::<sha1::Sha1>::new_from_slice(&self.key).unwrap();
        check.update(&signed);
        check.verify_slice(mac).map_err(|_| challenge((401, "Unauthorized")))
    }

    fn allocate(&self, s: &Arc<Session>, m: &Msg, out: &mut Out) -> Result<(), Failure> {
        let mut slot = s.alloc.lock().unwrap();
        if let Some(a) = slot.as_ref() {
            if a.txid != m.txid {
                return Err((437, "Allocation Mismatch"));
            }
            let left = a.state.lock().unwrap().expires.saturating_duration_since(Instant::now());
            out.addr(XOR_RELAYED_ADDRESS, a.relay.local_addr().unwrap());
            out.attr(LIFETIME, &(left.as_secs() as u32).to_be_bytes());
            out.addr(XOR_MAPPED_ADDRESS, s.client);
            return Ok(());
        }
        if m.get(REQUESTED_TRANSPORT).and_then(|v| v.first()) != Some(&17) {
            return Err((442, "Unsupported Transport Protocol"));
        }
        if m.get(REQUESTED_ADDRESS_FAMILY).is_some_and(|v| v.first() != Some(&1)) {
            return Err((440, "Address Family not Supported"));
        }
        let relay = std::net::UdpSocket::bind("127.0.0.1:0")
            .and_then(|r| r.set_nonblocking(true).map(|()| r))
            .and_then(UdpSocket::from_std)
            .map_err(|_| (508, "Insufficient Capacity"))?;
        let relay = Arc::new(relay);
        let lifetime = m.lifetime();
        let state = Arc::new(Mutex::new(Relay {
            expires: Instant::now() + Duration::from_secs(lifetime.into()),
            perms: HashMap::new(),
            channels: HashMap::new(),
        }));
        let task = tokio::spawn(relay_out(relay.clone(), state.clone(), s.back.clone(), Arc::downgrade(s))).abort_handle();
        out.addr(XOR_RELAYED_ADDRESS, relay.local_addr().unwrap());
        out.attr(LIFETIME, &lifetime.to_be_bytes());
        out.addr(XOR_MAPPED_ADDRESS, s.client);
        *slot = Some(Alloc { relay, state, txid: m.txid, task });
        Ok(())
    }

    fn send(&self, s: &Session, m: &Msg) {
        let (Some(peer), Some(data)) = (m.peer(), m.get(DATA_ATTR)) else { return };
        if let Some(a) = s.alloc.lock().unwrap().as_ref()
            && a.state.lock().unwrap().permits(peer.ip())
        {
            let _ = a.relay.try_send_to(data, peer);
        }
    }
}

fn refresh(s: &Session, m: &Msg, out: &mut Out) -> Result<(), Failure> {
    let mut slot = s.alloc.lock().unwrap();
    let Some(a) = slot.as_ref() else { return Err((437, "Allocation Mismatch")) };
    if m.get(LIFETIME).is_some_and(|v| v.len() == 4 && u32_at(v, 0) == 0) {
        *slot = None;
        out.attr(LIFETIME, &0u32.to_be_bytes());
        return Ok(());
    }
    let lifetime = m.lifetime();
    a.state.lock().unwrap().expires = Instant::now() + Duration::from_secs(lifetime.into());
    out.attr(LIFETIME, &lifetime.to_be_bytes());
    Ok(())
}

fn permit(s: &Session, m: &Msg) -> Result<(), Failure> {
    let slot = s.alloc.lock().unwrap();
    let Some(a) = slot.as_ref() else { return Err((437, "Allocation Mismatch")) };
    let peers: Vec<_> = m.attrs.iter().filter(|a| a.0 == XOR_PEER_ADDRESS).map(|a| unxor(a.1, &m.txid)).collect();
    if peers.is_empty() || peers.iter().any(Option::is_none) {
        return Err((400, "Bad Request"));
    }
    let mut st = a.state.lock().unwrap();
    for p in peers.into_iter().flatten() {
        st.perms.insert(p.ip(), Instant::now() + PERMISSION_LIFETIME);
    }
    Ok(())
}

fn bind_channel(s: &Session, m: &Msg) -> Result<(), Failure> {
    let slot = s.alloc.lock().unwrap();
    let Some(a) = slot.as_ref() else { return Err((437, "Allocation Mismatch")) };
    let channel = m.get(CHANNEL_NUMBER).filter(|v| v.len() == 4).map(|v| u16_at(v, 0));
    let (Some(channel @ 0x4000..=0x7ffe), Some(peer)) = (channel, m.peer()) else { return Err((400, "Bad Request")) };
    let mut st = a.state.lock().unwrap();
    // A channel is bound to one peer and a peer to one channel, for good.
    let taken = st.channels.get(&channel).is_some_and(|p| *p != peer) || st.channel_of(peer).is_some_and(|c| c != channel);
    if taken {
        return Err((400, "Bad Request"));
    }
    st.channels.insert(channel, peer);
    st.perms.insert(peer.ip(), Instant::now() + PERMISSION_LIFETIME);
    Ok(())
}

/// Carries what peers send to a relay address back to its client, from
/// permitted peers only, until the allocation expires or is dropped.
async fn relay_out(relay: Arc<UdpSocket>, state: Arc<Mutex<Relay>>, back: Back, session: Weak<Session>) {
    static TXID: AtomicU64 = AtomicU64::new(1);
    let mut buf = vec![0; 65536];
    loop {
        let expires = state.lock().unwrap().expires;
        tokio::select! {
            r = relay.recv_from(&mut buf) => {
                let Ok((n, peer)) = r else { continue };
                let channel = {
                    let st = state.lock().unwrap();
                    if !st.permits(peer.ip()) {
                        continue;
                    }
                    st.channel_of(peer)
                };
                let msg = match channel {
                    Some(c) => {
                        let mut v = Vec::with_capacity(4 + n);
                        v.extend_from_slice(&c.to_be_bytes());
                        v.extend_from_slice(&(n as u16).to_be_bytes());
                        v.extend_from_slice(&buf[..n]);
                        v
                    }
                    None => {
                        let mut txid = [0; 12];
                        txid[4..].copy_from_slice(&TXID.fetch_add(1, Ordering::Relaxed).to_be_bytes());
                        let mut out = Out::new(DATA, INDICATION, &txid);
                        out.addr(XOR_PEER_ADDRESS, peer);
                        out.attr(DATA_ATTR, &buf[..n]);
                        out.0
                    }
                };
                back.send(msg);
            }
            _ = tokio::time::sleep_until(expires) => {
                if state.lock().unwrap().expires <= Instant::now() {
                    if let Some(s) = session.upgrade() {
                        s.alloc.lock().unwrap().take();
                    }
                    return;
                }
            }
        }
    }
}

async fn serve_udp(server: Arc<Server>, sock: Arc<UdpSocket>) {
    let mut sessions: HashMap<SocketAddr, Arc<Session>> = HashMap::new();
    let mut buf = vec![0; 65536];
    loop {
        let Ok((n, from)) = sock.recv_from(&mut buf).await else { continue };
        let s = sessions.entry(from).or_insert_with(|| {
            Arc::new(Session { back: Back::Udp(sock.clone(), from), client: from, alloc: Mutex::new(None) })
        });
        server.handle(s, &buf[..n]);
    }
}

/// One TCP or TLS client: STUN and ChannelData frames back to back
/// (RFC 8656 section 12.5), and at most one allocation, which ends with the
/// connection.
async fn serve_stream<S: AsyncRead + AsyncWrite + Send + 'static>(server: Arc<Server>, stream: S, client: SocketAddr) {
    let (mut rd, mut wr) = tokio::io::split(stream);
    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(STREAM_QUEUE);
    let writer = tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            if wr.write_all(&m).await.is_err() {
                break;
            }
        }
    });
    let session = Arc::new(Session { back: Back::Stream(tx), client, alloc: Mutex::new(None) });
    let mut buf = Vec::new();
    let mut chunk = vec![0; 65536];
    'conn: loop {
        while buf.len() >= 4 {
            let len = u16_at(&buf, 2) as usize;
            let frame = match buf[0] >> 6 {
                0 => 20 + len,
                1 => (4 + len).next_multiple_of(4),
                _ => break 'conn,
            };
            if buf.len() < frame {
                break;
            }
            server.handle(&session, &buf[..frame]);
            buf.drain(..frame);
        }
        match rd.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    session.alloc.lock().unwrap().take();
    writer.abort();
}

fn tls_config(cert: &str, key: &str) -> Result<rustls::ServerConfig, Box<dyn Error>> {
    use rustls::pki_types::pem::PemObject;
    use rustls::pki_types::{CertificateDer, PrivateKeyDer};
    let certs = CertificateDer::pem_file_iter(cert)?.collect::<Result<Vec<_>, _>>()?;
    let key = PrivateKeyDer::from_pem_file(key)?;
    // rustls 0.23.48 deprecated the `ring` provider for lacking post-quantum key exchange. TURN
    // here is classical TLS on `ring`, as before; a PQ provider is its own change (ov-1951).
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    Ok(rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(certs, key)?)
}

/// The flags as Go's `flag` package took them, since that is what callers
/// pass: `-name value`, `--name value` or `-name=value`.
fn flags() -> Result<HashMap<String, String>, String> {
    const NAMES: [&str; 8] = ["udp", "tcp", "tls", "cert", "key", "user", "pass", "realm"];
    let mut out = HashMap::from([("user", "rtc"), ("pass", "rtc"), ("realm", "farcooler.test")].map(|(k, v)| (k.to_string(), v.to_string())));
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let name = arg.strip_prefix("--").or_else(|| arg.strip_prefix('-')).ok_or(format!("unexpected argument {arg}"))?;
        let (name, value) = match name.split_once('=') {
            Some((n, v)) => (n, v.to_string()),
            None => (name, args.next().ok_or(format!("-{name} needs a value"))?),
        };
        if !NAMES.contains(&name) {
            return Err(format!("unknown flag -{name}; flags are -{}", NAMES.join(" -")));
        }
        out.insert(name.to_string(), value);
    }
    Ok(out)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    let f = flags().unwrap_or_else(|e| {
        eprintln!("turnsrv: {e}");
        std::process::exit(2)
    });
    let key: [u8; 16] = Md5::digest(format!("{}:{}:{}", f["user"], f["realm"], f["pass"])).into();
    let started = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_nanos();
    let server = Arc::new(Server { user: f["user"].clone(), realm: f["realm"].clone(), key, nonce: format!("{started:x}") });
    let mut out = std::io::stdout().lock();
    if let Some(addr) = f.get("udp") {
        let sock = Arc::new(UdpSocket::bind(addr).await?);
        writeln!(out, "udp {}", sock.local_addr()?)?;
        tokio::spawn(serve_udp(server.clone(), sock));
    }
    if let Some(addr) = f.get("tcp") {
        let listener = TcpListener::bind(addr).await?;
        writeln!(out, "tcp {}", listener.local_addr()?)?;
        let server = server.clone();
        tokio::spawn(async move {
            while let Ok((stream, client)) = listener.accept().await {
                tokio::spawn(serve_stream(server.clone(), stream, client));
            }
        });
    }
    if let Some(addr) = f.get("tls") {
        let (Some(cert), Some(key)) = (f.get("cert"), f.get("key")) else { return Err("-tls needs -cert and -key".into()) };
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(tls_config(cert, key)?));
        let listener = TcpListener::bind(addr).await?;
        writeln!(out, "tls {}", listener.local_addr()?)?;
        let server = server.clone();
        tokio::spawn(async move {
            while let Ok((stream, client)) = listener.accept().await {
                let (acceptor, server) = (acceptor.clone(), server.clone());
                tokio::spawn(async move {
                    if let Ok(stream) = acceptor.accept(stream).await {
                        serve_stream(server, stream, client).await;
                    }
                });
            }
        });
    }
    writeln!(out, "ready")?;
    out.flush()?;
    drop(out);
    // Serve until whoever started this closes our stdin (or dies).
    tokio::io::copy(&mut tokio::io::stdin(), &mut tokio::io::sink()).await?;
    Ok(())
}
