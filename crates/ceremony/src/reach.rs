//! How a granted runner is reached: the enum a ceremony reply writes and a
//! connection reads.
//!
//! Here rather than in `farcooler-client`'s `ssh` module, where it was defined
//! until the ceremony moved into a crate the browser can build (ov-764): the
//! reply carries one per runner, so the rules that read a reply need it, and
//! `farcooler_client::ssh::Reach` re-exports this one.

/// How to reach a runner: an address, or the relay. Which one this device has
/// is decided when the runner is granted, not per connection.
///
/// **The relay is a browser's.** A browser has no raw TCP, so the reply that
/// grants it a runner says only that: the page finds the runner in the
/// account's directory and the relay signals a WebRTC session to it
/// (ov-1536). There is no token, so a reply carries no secret for it.
///
/// One reach per runner, and no fallback. A `Direct` runner never quietly
/// tries the relay and a `Relay` runner never quietly tries an address —
/// because a transport that races two paths reports the wrong failure, and the
/// failure message is most of what this product is.
/// Serialized because a ceremony reply carries one per runner: this is the
/// enum `farcooler_client::ssh` re-exports rather than redefining, so the
/// shape a manifest writes is the shape a `Destination` reads.
///
/// Internally tagged on `kind` so a third variant is additive on the wire —
/// two optional fields would admit "both set" and "neither set", and then
/// something downstream picks a winner.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Reach {
    /// You exchanged a key yourself and you know where the box is.
    Direct { host: String, port: u16 },
    /// A browser's: through the relay's WebRTC signaling, to the runner the
    /// account's directory names.
    Relay,
    /// The runner through the CLI: `<cli> runner pipe <id>` spawned and
    /// spoken SSH over, as a `ProxyCommand` is.
    ///
    /// For the Mac app, which reads the command from the owner's
    /// `ssh_config`. **Never on a
    /// wire**: `serde(skip)` makes a manifest naming a program to run
    /// undecodable, and serializing it an error. Only
    /// `farcooler_client::pipe::argv_is_a_runner_pipe` shapes are spawned.
    #[serde(skip)]
    #[cfg(target_os = "macos")]
    Pipe { argv: Vec<String> },
}

impl Reach {
    /// What to name in an error.
    pub fn label(&self) -> String {
        match self {
            Self::Direct { host, port } => format!("{host}:{port}"),
            Self::Relay => "the relay".to_string(),
            #[cfg(target_os = "macos")]
            Self::Pipe { .. } => "the runner pipe".to_string(),
        }
    }
}

/// How a connection on one reach finds out that the far end has gone quiet.
///
/// After `probe_after` with nothing received, the client sends one probe
/// that asks for an answer (OpenSSH's `keepalive@openssh.com`), and again
/// every `probe_after` while nothing arrives. Once more than `unanswered`
/// probes have gone unanswered, the connection is over. ANY byte received
/// resets both the clock and the count, so a connection that is carrying
/// output sends no probes at all: the cost is paid only while it is idle.
///
/// Here, beside `Reach`, so the native client and the browser read one
/// definition. Each runs it on its own clock: the native client hands these
/// numbers to russh, and the browser, which has no clock russh can use, has
/// to run its own timer (ov-772).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Liveness {
    pub probe_after: std::time::Duration,
    pub unanswered: usize,
}

impl Liveness {
    /// An address. A dead host there is rare and the probe is paid for in
    /// radio wake-ups on a phone, so it is noticed in two minutes. This is
    /// the setting every direct connection already had; the relay's
    /// tighter one must not leak onto it.
    pub const DIRECT: Liveness =
        Liveness { probe_after: std::time::Duration::from_secs(30), unanswered: 3 };

    /// A stream inside another transport: the browser's data channel, or
    /// the CLI's pipe. A runner crash or restart sends nothing to the device,
    /// since no TCP reset crosses it, so the session hangs until a probe goes
    /// unanswered (ov-781). Three seconds with two allowed to go unanswered
    /// notices within nine, and still waits six seconds for an answer before
    /// giving up, which a slow cellular round trip through TURN fits inside.
    ///
    /// **The cost, accepted by the owner (ov-781):** an idle session sends a
    /// probe and gets an answer every three seconds, 52 and 36 bytes at the
    /// SSH layer (about 1.7 KB a minute before the transport's own framing).
    /// A direct connection never sees this setting.
    pub const TUNNEL: Liveness =
        Liveness { probe_after: std::time::Duration::from_secs(3), unanswered: 2 };

    /// The longest a dead link goes unnoticed, counted from the last byte
    /// received: the probe that is one past `unanswered` is the one that
    /// ends it, so it is `probe_after` times `unanswered + 1`.
    pub fn noticed_within(&self) -> std::time::Duration {
        self.probe_after * (self.unanswered as u32 + 1)
    }
}

impl Reach {
    /// How a connection on this reach notices a far end that went quiet.
    ///
    /// `Pipe` and `Relay` are streams inside another transport: a dead runner
    /// leaves either open and silent.
    pub fn liveness(&self) -> Liveness {
        match self {
            Self::Direct { .. } => Liveness::DIRECT,
            Self::Relay => Liveness::TUNNEL,
            #[cfg(target_os = "macos")]
            Self::Pipe { .. } => Liveness::TUNNEL,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{Liveness, Reach};

    #[test]
    fn the_relay_notices_a_dead_far_end_within_ten_seconds() {
        let relay = Reach::Relay;
        assert_eq!(relay.liveness(), Liveness::TUNNEL);
        assert!(
            relay.liveness().noticed_within() <= Duration::from_secs(10),
            "a dead runner goes unnoticed for {:?}",
            relay.liveness().noticed_within()
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_macs_pipe_is_probed_like_the_relay() {
        let pipe = Reach::Pipe { argv: vec!["/x/farcooler".into()] };
        assert_eq!(pipe.liveness(), Liveness::TUNNEL);
    }

    #[test]
    fn an_address_keeps_the_probe_it_always_had() {
        let direct = Reach::Direct { host: "box".into(), port: 22 };
        assert_eq!(
            direct.liveness(),
            Liveness { probe_after: Duration::from_secs(30), unanswered: 3 }
        );
        assert_eq!(direct.liveness().noticed_within(), Duration::from_secs(120));
    }
}
