//! Turning the relay's `ice_servers` into what webrtc-rs will use.
//!
//! STUN and UDP TURN go to the library as they are. TURN over TCP or TLS goes
//! through a [`Shim`] on loopback, because the library itself would skip it
//! (see `turn_tcp.rs`). The shims live as long as the session.

use std::collections::HashMap;
use std::sync::Arc;

use webrtc::peer_connection::RTCIceServer;

use crate::turn_tcp::{Server, Shim, Wire};

/// The most TCP or TLS TURN servers one session will open shims for.
pub const MAX_SHIMS: usize = 4;

/// One server URL, as `stun:`, `turn:` or `turns:` and its parts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Url {
    pub scheme: Scheme,
    pub host: String,
    pub port: u16,
    pub transport: Transport,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scheme {
    Stun,
    Turn,
    Turns,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Transport {
    Udp,
    Tcp,
}

impl Url {
    /// RFC 7064 and 7065: `scheme:host[:port][?transport=udp|tcp]`, with an
    /// IPv6 host in brackets. `None` for anything else.
    pub fn parse(text: &str) -> Option<Url> {
        let (scheme, rest) = text.split_once(':')?;
        let scheme = match scheme.to_ascii_lowercase().as_str() {
            "stun" => Scheme::Stun,
            "turn" => Scheme::Turn,
            "turns" => Scheme::Turns,
            _ => return None,
        };
        let (hostport, query) = match rest.split_once('?') {
            Some((h, q)) => (h, Some(q)),
            None => (rest, None),
        };
        let transport = match query {
            None => match scheme {
                Scheme::Turns => Transport::Tcp,
                _ => Transport::Udp,
            },
            Some(q) => match q.to_ascii_lowercase().as_str() {
                "transport=udp" => Transport::Udp,
                "transport=tcp" => Transport::Tcp,
                _ => return None,
            },
        };
        if scheme == Scheme::Stun && query.is_some() {
            return None;
        }
        if scheme == Scheme::Turns && transport == Transport::Udp {
            // TURN over DTLS: neither the library nor the shim speaks it.
            return None;
        }
        let default_port = if scheme == Scheme::Turns { 5349 } else { 3478 };
        let (host, port) = if let Some(v6) = hostport.strip_prefix('[') {
            let (host, after) = v6.split_once(']')?;
            let port = match after.strip_prefix(':') {
                Some(p) => p.parse().ok()?,
                None if after.is_empty() => default_port,
                None => return None,
            };
            (host.to_string(), port)
        } else {
            match hostport.rsplit_once(':') {
                Some((h, p)) => (h.to_string(), p.parse().ok()?),
                None => (hostport.to_string(), default_port),
            }
        };
        let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':');
        if host.is_empty() || !host.chars().all(plain) || port == 0 {
            return None;
        }
        Some(Url { scheme, host, port, transport })
    }

    /// How the library needs it written.
    fn for_library(&self) -> String {
        let host = if self.host.contains(':') { format!("[{}]", self.host) } else { self.host.clone() };
        match self.scheme {
            Scheme::Stun => format!("stun:{host}:{}", self.port),
            _ => format!("turn:{host}:{}?transport=udp", self.port),
        }
    }

    /// Which way this server is reached, for the path log.
    pub fn wire(&self) -> &'static str {
        match (self.scheme, self.transport) {
            (Scheme::Turns, _) => "tls",
            (_, Transport::Tcp) => "tcp",
            _ => "udp",
        }
    }
}

/// What a session hands webrtc-rs, and the shims that must outlive it.
pub struct Plan {
    pub servers: Vec<RTCIceServer>,
    pub shims: Vec<Shim>,
    /// A shim's loopback port, to the server it stands for, so a relayed
    /// path's log names the real server and wire.
    pub via: HashMap<u16, Url>,
}

/// Build the servers for one session. A URL this cannot use is skipped and
/// logged; a shim that cannot bind is skipped too, so one bad entry never
/// costs the session its other paths.
pub async fn plan(urls: &[String], username: Option<&str>, credential: Option<&str>, tls: &Arc<rustls::ClientConfig>) -> Plan {
    let mut plan = Plan { servers: Vec::new(), shims: Vec::new(), via: HashMap::new() };
    let user = username.unwrap_or_default().to_string();
    let cred = credential.unwrap_or_default().to_string();
    let mut seen: Vec<Url> = Vec::new();
    for text in urls {
        let Some(url) = Url::parse(text) else {
            tracing::debug!(url = %text, "skipping an ICE server this runner cannot use");
            continue;
        };
        if seen.contains(&url) {
            continue;
        }
        seen.push(url.clone());
        let turn = url.scheme != Scheme::Stun;
        if turn && (user.is_empty() || cred.is_empty()) {
            continue;
        }
        let library_url = if turn && url.transport == Transport::Tcp {
            if plan.shims.len() >= MAX_SHIMS {
                continue;
            }
            let wire = if url.scheme == Scheme::Turns { Wire::Tls } else { Wire::Tcp };
            let server = Server { host: url.host.clone(), port: url.port, wire, tls: tls.clone() };
            let shim = match Shim::start(server).await {
                Ok(shim) => shim,
                Err(error) => {
                    tracing::warn!(%error, "could not open a loopback TURN port");
                    continue;
                }
            };
            let local = shim.local_addr();
            plan.via.insert(local.port(), url.clone());
            plan.shims.push(shim);
            format!("turn:127.0.0.1:{}?transport=udp", local.port())
        } else {
            url.for_library()
        };
        plan.servers.push(RTCIceServer {
            urls: vec![library_url],
            username: if turn { user.clone() } else { String::new() },
            credential: if turn { cred.clone() } else { String::new() },
        });
    }
    plan
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cloudflare_urls_parse() {
        let u = Url::parse("turns:turn.cloudflare.com:443?transport=tcp").unwrap();
        assert_eq!((u.scheme, u.host.as_str(), u.port, u.transport, u.wire()), (Scheme::Turns, "turn.cloudflare.com", 443, Transport::Tcp, "tls"));
        let u = Url::parse("turn:turn.cloudflare.com:80?transport=tcp").unwrap();
        assert_eq!((u.port, u.wire()), (80, "tcp"));
        let u = Url::parse("turn:turn.cloudflare.com:3478?transport=udp").unwrap();
        assert_eq!(u.wire(), "udp");
        let u = Url::parse("stun:stun.cloudflare.com").unwrap();
        assert_eq!((u.port, u.wire()), (3478, "udp"));
        assert_eq!(Url::parse("turns:example.com").unwrap().port, 5349);
        let u = Url::parse("turn:[2606:4700::1]:3478").unwrap();
        assert_eq!(u.host, "2606:4700::1");
        assert_eq!(u.for_library(), "turn:[2606:4700::1]:3478?transport=udp");
    }

    #[test]
    fn urls_it_cannot_use_are_refused() {
        for bad in ["http://x", "turn:", "turn:host:0", "turn:host?transport=sctp", "turns:host?transport=udp", "stun:host?transport=tcp", "turn:ho st:1", "turn:host:99999"] {
            assert_eq!(Url::parse(bad), None, "{bad}");
        }
    }

    #[tokio::test]
    async fn tcp_and_tls_turn_go_through_a_loopback_shim_and_udp_does_not() {
        let tls = crate::turn_tcp::public_roots();
        let urls: Vec<String> = [
            "stun:stun.example.com:3478",
            "turn:turn.example.com:3478?transport=udp",
            "turn:turn.example.com:80?transport=tcp",
            "turns:turn.example.com:443?transport=tcp",
            "turns:turn.example.com:443?transport=tcp",
        ]
        .map(String::from)
        .to_vec();
        let p = plan(&urls, Some("u"), Some("c"), &tls).await;
        let got: Vec<&str> = p.servers.iter().map(|s| s.urls[0].as_str()).collect();
        assert_eq!(got.len(), 4, "the duplicate is dropped: {got:?}");
        assert_eq!(got[0], "stun:stun.example.com:3478");
        assert_eq!(got[1], "turn:turn.example.com:3478?transport=udp");
        assert!(got[2].starts_with("turn:127.0.0.1:") && got[3].starts_with("turn:127.0.0.1:"), "{got:?}");
        assert_eq!(p.shims.len(), 2);
        assert_eq!(p.servers[0].username, "", "STUN carries no credential");
        assert_eq!((p.servers[2].username.as_str(), p.servers[2].credential.as_str()), ("u", "c"));
        let wires: Vec<&str> = p.shims.iter().map(|s| p.via[&s.local_addr().port()].wire()).collect();
        assert_eq!(wires, vec!["tcp", "tls"]);
    }

    #[tokio::test]
    async fn turn_without_credentials_is_left_out() {
        let tls = crate::turn_tcp::public_roots();
        let urls = vec!["stun:stun.example.com".to_string(), "turns:turn.example.com:443?transport=tcp".to_string()];
        let p = plan(&urls, None, None, &tls).await;
        assert_eq!(p.servers.len(), 1);
        assert!(p.shims.is_empty(), "no loopback port for a server nobody can use");
    }
}
