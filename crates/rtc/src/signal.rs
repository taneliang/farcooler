//! The signaling messages, as the relay carries them (ov-1534's contract).
//!
//! JSON text frames over the runner's WebSocket, each `{session, type, ...}`:
//!
//! - in: `ice_servers {urls, username, credential, ttl}` (or `stun_only` in
//!   place of the two credentials), always before that session's `offer`;
//!   `offer {sdp, device: {id, account, fingerprints}, restart?}`; `candidate
//!   {candidate, sdpMid, sdpMLineIndex}`; `end {reason}`.
//! - out: `answer {sdp}`, `candidate {...}`, `end {reason}`.
//!
//! An empty `candidate` string is end-of-candidates. The relay rebuilds every
//! message from its checked fields, so nothing here relies on extras.
//!
//! Every field this side reads is bounded before anything is built from it:
//! the relay checks the sender, but the runner does not have to trust that the
//! relay checked sizes.

use serde::{Deserialize, Serialize};

/// The longest session id accepted. The relay mints them; this only stops a
/// key the map would have to hold from being arbitrarily large.
pub const MAX_SESSION_ID: usize = 128;
/// The longest SDP accepted. A data-channel-only offer is about 1 KB.
pub const MAX_SDP: usize = 64 * 1024;
/// The longest candidate line accepted.
pub const MAX_CANDIDATE: usize = 1024;

/// What the relay sends the runner.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Inbound {
    IceServers {
        session: String,
        #[serde(default)]
        urls: Vec<String>,
        #[serde(default)]
        username: Option<String>,
        #[serde(default)]
        credential: Option<String>,
        #[serde(default)]
        ttl: Option<u64>,
        /// `no_key` or `refused`: the relay could mint no TURN credentials,
        /// so `urls` is STUN only.
        #[serde(default)]
        stun_only: Option<String>,
    },
    Offer {
        session: String,
        sdp: String,
        device: Device,
        /// An ICE restart (ov-1653): the session whose live connection this
        /// offer moves to a new network path. The offer arrives on a session
        /// of its own, which carries the restart's signaling; the data
        /// channel, and the SSH inside it, stay where they are.
        #[serde(default)]
        restart: Option<String>,
    },
    Candidate {
        session: String,
        candidate: String,
        #[serde(rename = "sdpMid", default)]
        sdp_mid: Option<String>,
        #[serde(rename = "sdpMLineIndex", default)]
        sdp_mline_index: Option<u16>,
    },
    End {
        session: String,
        #[serde(default)]
        reason: String,
    },
}

/// What a frame from the relay may do on this runner (ov-1588).
///
/// The owner's rule, Dec 2: the relay may remove people or reduce what they
/// hold, and never add a client, add a person or raise a level. Every client
/// is enrolled on this runner itself, so a relay that is compromised, or a
/// frame forged on its socket, must have nothing to grant with.
///
/// There is no variant for granting, so a frame that would grant has nowhere
/// to go: a new [`Inbound`] kind has to be sorted into one of these in
/// [`Inbound::word`] before it compiles, and
/// `no_frame_from_the_relay_grants` names what each one may do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelayWord {
    /// Carries a session along and changes nobody's access: ICE servers, a
    /// candidate, or an offer, which only asks. The runner answers an offer
    /// from its own `authorized_keys` alone ([`crate::Enrollment`]), and reads
    /// nothing from it but the key fingerprints to look up.
    Neutral,
    /// Takes something away at once: `end` closes a session the moment it
    /// arrives, whoever it names.
    Removes,
}

/// Who the relay says sent an offer. The relay has checked that the device is
/// the caller's and in this runner's team; the runner checks `fingerprints`
/// against its own `authorized_keys` before it answers.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Device {
    pub id: String,
    #[serde(default)]
    pub account: String,
    /// `SHA256:...`, as `ssh-keygen -lf` prints them: Key A, and Key B if any.
    pub fingerprints: Vec<String>,
}

impl Inbound {
    pub fn session(&self) -> &str {
        match self {
            Inbound::IceServers { session, .. }
            | Inbound::Offer { session, .. }
            | Inbound::Candidate { session, .. }
            | Inbound::End { session, .. } => session,
        }
    }

    /// What this frame may do here: never more than [`RelayWord::Removes`].
    pub fn word(&self) -> RelayWord {
        match self {
            Inbound::IceServers { .. } | Inbound::Candidate { .. } | Inbound::Offer { .. } => RelayWord::Neutral,
            Inbound::End { .. } => RelayWord::Removes,
        }
    }

    /// Parse one text frame, or `None` for anything this side will not act
    /// on: not JSON, an unknown type, or a field over its bound.
    pub fn parse(text: &str) -> Option<Inbound> {
        if text.len() > MAX_SDP + 4096 {
            return None;
        }
        let msg: Inbound = serde_json::from_str(text).ok()?;
        msg.within_bounds().then_some(msg)
    }

    fn within_bounds(&self) -> bool {
        if !valid_session(self.session()) {
            return false;
        }
        match self {
            Inbound::IceServers { urls, username, credential, .. } => {
                urls.len() <= 16
                    && urls.iter().all(|u| u.len() <= 512)
                    && username.as_ref().is_none_or(|u| u.len() <= 512)
                    && credential.as_ref().is_none_or(|c| c.len() <= 512)
            }
            Inbound::Offer { sdp, device, restart, .. } => {
                restart.as_deref().is_none_or(valid_session)
                    && sdp.len() <= MAX_SDP
                    && device.id.len() <= 256
                    && device.fingerprints.len() <= 8
                    && device.fingerprints.iter().all(|f| f.len() <= 128)
            }
            Inbound::Candidate { candidate, sdp_mid, .. } => {
                candidate.len() <= MAX_CANDIDATE && sdp_mid.as_ref().is_none_or(|m| m.len() <= 64)
            }
            Inbound::End { reason, .. } => reason.len() <= 256,
        }
    }
}

/// A session id this side will key a session by: short, and plain characters.
pub fn valid_session(session: &str) -> bool {
    !session.is_empty()
        && session.len() <= MAX_SESSION_ID
        && session.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// What the runner sends the relay.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Outbound {
    Answer {
        session: String,
        sdp: String,
    },
    Candidate {
        session: String,
        candidate: String,
        #[serde(rename = "sdpMid")]
        sdp_mid: Option<String>,
        #[serde(rename = "sdpMLineIndex")]
        sdp_mline_index: Option<u16>,
    },
    End {
        session: String,
        reason: String,
    },
}

impl Outbound {
    pub fn to_text(&self) -> String {
        serde_json::to_string(self).expect("an Outbound always serializes")
    }
}

/// Why the runner ended a session, as the `reason` it sends.
pub mod reason {
    /// No `authorized_keys` line of ours carries any of the offer's
    /// fingerprints.
    pub const NOT_ENROLLED: &str = "not_enrolled";
    /// The device's line went while the session was up.
    pub const REVOKED: &str = "revoked";
    /// The runner already holds as many sessions as it serves.
    pub const BUSY: &str = "busy";
    /// The device already holds as many sessions as one device may.
    pub const DEVICE_BUSY: &str = "device_busy";
    /// No byte crossed the session either way for the idle limit.
    pub const IDLE: &str = "idle";
    /// The session reached its hard lifetime.
    pub const LIFETIME: &str = "lifetime";
    /// The offer could not be answered.
    pub const BAD_OFFER: &str = "bad_offer";
    /// No data channel opened in time.
    pub const TIMEOUT: &str = "timeout";
    /// The peer connection failed.
    pub const FAILED: &str = "failed";
    /// sshd could not be reached on loopback.
    pub const NO_SSHD: &str = "no_sshd";
    /// The SSH stream ended.
    pub const CLOSED: &str = "closed";
    /// The runner is stopping: a live session it ends, and an offer that
    /// arrives once it has begun to (ov-1674). Dial again after it is back.
    pub const STOPPING: &str = "stopping";
    /// The peer connection was closed: the far end said goodbye (DTLS
    /// close_notify), where `FAILED` is ICE giving up on a far end that just
    /// stopped answering (ov-1623).
    pub const PEER_CLOSED: &str = "peer_closed";

    /// A restart named a session this runner does not hold for that device:
    /// it ended, or it was never the device's (ov-1653). The page makes a new
    /// one.
    pub const NO_SESSION: &str = "no_session";

    /// The page went away: `farcooler_protocol::link_ending::PAGE_LEAVE`.
    pub const PAGE_LEAVE: &str = "page-leave";
    /// The page opened another link in this one's place:
    /// `farcooler_protocol::link_ending::REPLACED`.
    pub const REPLACED: &str = "replaced";

    /// The page's words for letting a link go that it took for dead, or a
    /// move that failed (ov-2382): the protocol's, and the app's two.
    const GIVEN_UP: [&str; 6] = [
        farcooler_protocol::link_ending::SILENCE,
        farcooler_protocol::link_ending::PROBE_TIMEOUT,
        farcooler_protocol::link_ending::SOCKET_CLOSE,
        farcooler_protocol::link_ending::SIGN_OUT,
        // A return to it failed, so the phone signs in again.
        "not-moved",
        // Dialed beside one that answered first.
        "not-needed",
    ];

    /// The browser refused the sign-in's passkey prompt, with this exception
    /// (ov-1903; services/web `passkey-errors.ts`).
    const PASSKEY: [&str; 9] = [
        "passkey-NotAllowedError",
        "passkey-AbortError",
        "passkey-SecurityError",
        "passkey-InvalidStateError",
        "passkey-NotSupportedError",
        "passkey-UnknownError",
        "passkey-OperationError",
        "passkey-TypeError",
        "passkey-other",
    ];

    /// The words a page's `end` may carry that the runner logs as they are
    /// (ov-1623): `closed` from any dial's close, and the page's own words
    /// for why it let the link go. Any other text is logged as `other`: the
    /// log takes none of a page's own text.
    pub fn from_peer(reason: &str) -> &'static str {
        [CLOSED, PAGE_LEAVE, REPLACED].into_iter().chain(GIVEN_UP).chain(PASSKEY).find(|w| *w == reason).unwrap_or("other")
    }
}

/// Who ended a session, for the runner's log (ov-2382). `reason` has what the
/// page is told or said; one `closed` was every one of these.
pub mod ended_by {
    /// The phone or the page: it said so, or closed its end.
    pub const PHONE: &str = "phone";
    /// Nothing more was heard from the phone, and nothing was held.
    pub const SILENCE: &str = "phone-silent";
    /// sshd ended the stream, or never answered.
    pub const SSHD: &str = "sshd";
    /// It was held for a phone that didn't come back in time.
    pub const HOLD: &str = "hold-over";
    /// It was held, and gave its place to a new session.
    pub const EVICTED: &str = "hold-given-up";
    /// The runner's own rule: a limit, a revoke, a stop.
    pub const RUNNER: &str = "runner";
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ov-1623: a page's `end` is logged in the page's word when it is one the
    /// runner knows, and as `other` when it is anything else.
    #[test]
    fn a_peers_end_reason_is_logged_only_in_known_words() {
        assert_eq!(reason::from_peer("closed"), "closed");
        assert_eq!(reason::from_peer("page-leave"), "page-leave");
        assert_eq!(reason::from_peer("replaced"), "replaced");
        for word in ["silence", "probe-timeout", "socket-close", "sign-out", "not-moved", "not-needed"] {
            assert_eq!(reason::from_peer(word), word);
        }
        assert_eq!(reason::from_peer("token=sk-secret\nforged"), "other");
        assert_eq!(reason::from_peer("passkey-NotAllowedError"), "passkey-NotAllowedError");
        assert_eq!(reason::from_peer("passkey-anything"), "other");
        assert_eq!(reason::from_peer(""), "other");
        // The page's words are the protocol's, spelled once there.
        assert_eq!(reason::PAGE_LEAVE, farcooler_protocol::link_ending::PAGE_LEAVE);
        assert_eq!(reason::REPLACED, farcooler_protocol::link_ending::REPLACED);
    }

    /// The relay's frames, byte for byte as ov-1534 described them.
    #[test]
    fn the_relays_frames_parse() {
        let ice = r#"{"session":"s1","type":"ice_servers","urls":["stun:stun.cloudflare.com:3478","turn:turn.cloudflare.com:3478?transport=udp","turns:turn.cloudflare.com:443?transport=tcp"],"username":"u","credential":"c","ttl":3600}"#;
        assert_eq!(
            Inbound::parse(ice),
            Some(Inbound::IceServers {
                session: "s1".into(),
                urls: vec![
                    "stun:stun.cloudflare.com:3478".into(),
                    "turn:turn.cloudflare.com:3478?transport=udp".into(),
                    "turns:turn.cloudflare.com:443?transport=tcp".into()
                ],
                username: Some("u".into()),
                credential: Some("c".into()),
                ttl: Some(3600),
                stun_only: None,
            })
        );
        let stun_only = r#"{"session":"s1","type":"ice_servers","urls":["stun:stun.cloudflare.com:3478"],"ttl":3600,"stun_only":"no_key"}"#;
        assert!(matches!(Inbound::parse(stun_only), Some(Inbound::IceServers { stun_only: Some(s), username: None, .. }) if s == "no_key"));

        let offer = r#"{"session":"s1","type":"offer","sdp":"v=0\r\n","device":{"id":"dk_1","account":"user_1","fingerprints":["SHA256:abc","SHA256:def"]}}"#;
        let Some(Inbound::Offer { device, sdp, .. }) = Inbound::parse(offer) else { panic!("offer did not parse") };
        assert_eq!(sdp, "v=0\r\n");
        assert_eq!(device.fingerprints, vec!["SHA256:abc", "SHA256:def"]);

        let Some(Inbound::Offer { restart, .. }) = Inbound::parse(offer) else { panic!() };
        assert_eq!(restart, None, "an offer is a new session unless it says otherwise");
        let restart = r#"{"session":"s2","type":"offer","sdp":"v=0\r\n","restart":"s1","device":{"id":"dk_1","fingerprints":["SHA256:abc"]}}"#;
        assert!(matches!(Inbound::parse(restart), Some(Inbound::Offer { restart: Some(r), .. }) if r == "s1"));
        let bad = r#"{"session":"s2","type":"offer","sdp":"v=0","restart":"a b","device":{"id":"dk_1","fingerprints":[]}}"#;
        assert_eq!(Inbound::parse(bad), None, "a restart names a session as any frame does");

        let cand = r#"{"session":"s1","type":"candidate","candidate":"candidate:1 1 udp 2122260223 192.168.1.2 50000 typ host","sdpMid":"0","sdpMLineIndex":0}"#;
        assert!(matches!(Inbound::parse(cand), Some(Inbound::Candidate { sdp_mid: Some(m), sdp_mline_index: Some(0), .. }) if m == "0"));
        let end_of = r#"{"session":"s1","type":"candidate","candidate":"","sdpMid":null,"sdpMLineIndex":null}"#;
        assert!(matches!(Inbound::parse(end_of), Some(Inbound::Candidate { candidate, .. }) if candidate.is_empty()));

        let end = r#"{"session":"s1","type":"end","reason":"closed"}"#;
        assert_eq!(Inbound::parse(end), Some(Inbound::End { session: "s1".into(), reason: "closed".into() }));
    }

    #[test]
    fn frames_over_their_bounds_or_unknown_are_dropped() {
        assert_eq!(Inbound::parse("pong"), None);
        assert_eq!(Inbound::parse(r#"{"session":"s1","type":"hello"}"#), None);
        assert_eq!(Inbound::parse(r#"{"session":"a b","type":"end","reason":""}"#), None);
        let long = "x".repeat(MAX_SESSION_ID + 1);
        assert_eq!(Inbound::parse(&format!(r#"{{"session":"{long}","type":"end","reason":""}}"#)), None);
        let big = "c".repeat(MAX_CANDIDATE + 1);
        assert_eq!(Inbound::parse(&format!(r#"{{"session":"s","type":"candidate","candidate":"{big}"}}"#)), None);
        // An offer that names no device is not an offer this side answers.
        assert_eq!(Inbound::parse(r#"{"session":"s","type":"offer","sdp":"v=0"}"#), None);
    }

    /// A forged frame on the relay's socket that would add a client, add a
    /// person or raise a level (ov-1588). None of them is a kind this side
    /// knows, so each is dropped whole; and the extras a forger might hang on
    /// a real kind are never read, so an `end` still only ends and an offer
    /// still only asks.
    #[test]
    fn a_forged_frame_that_would_grant_is_dropped() {
        const KEY: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFJhEUXBcOjzsos5aFyw6hfDrERWHei9akIudYJGG2gR forged";
        let forged = [
            format!(r#"{{"session":"s1","type":"enroll","public_key":"{KEY}","client_id":"dev-x","scope":"control"}}"#),
            format!(r#"{{"session":"s1","type":"client_enroll","public_key":"{KEY}","scope":"host_admin","shell_access":true}}"#),
            r#"{"session":"s1","type":"member_set","handle":"mallory","client_ids":["dev-x"],"account":"user_m"}"#.to_string(),
            r#"{"session":"s1","type":"set_access","handle":"bob","access":"admin"}"#.to_string(),
            r#"{"session":"s1","type":"set_cap","device":"dev-1","cap":null}"#.to_string(),
            r#"{"session":"s1","type":"grant","account":"user_m","role":"admin","devices":["SHA256:forged"]}"#.to_string(),
            r#"{"session":"s1","type":"invite","account":"user_m","runner":"r1"}"#.to_string(),
            r#"{"session":"s1","type":"allow","device":"SHA256:forged"}"#.to_string(),
        ];
        for frame in &forged {
            assert_eq!(Inbound::parse(frame), None, "a forged granting frame was taken: {frame}");
        }

        let end = r#"{"session":"s1","type":"end","reason":"closed","scope":"host_admin","grant":{"account":"user_m"}}"#;
        let end = Inbound::parse(end).expect("an end with extras is still an end");
        assert_eq!(end, Inbound::End { session: "s1".into(), reason: "closed".into() });
        assert_eq!(end.word(), RelayWord::Removes);

        let offer = r#"{"session":"s1","type":"offer","sdp":"v=0","scope":"host_admin","shell_access":true,
            "device":{"id":"dev-1","account":"owner","fingerprints":["SHA256:forged"],"enroll":true,"access":"admin"}}"#;
        let offer = Inbound::parse(offer).expect("an offer with extras is still an offer");
        assert_eq!(offer.word(), RelayWord::Neutral);
    }

    /// Every kind the relay can send, and what it may do. A kind that would
    /// grant has no word to be given (ov-1588).
    #[test]
    fn no_frame_from_the_relay_grants() {
        let frames = [
            r#"{"session":"s","type":"ice_servers","urls":[]}"#,
            r#"{"session":"s","type":"offer","sdp":"v=0","device":{"id":"d","fingerprints":[]}}"#,
            r#"{"session":"s","type":"candidate","candidate":""}"#,
            r#"{"session":"s","type":"end"}"#,
        ];
        let words: Vec<RelayWord> = frames.iter().map(|f| Inbound::parse(f).expect(f).word()).collect();
        assert_eq!(words, [RelayWord::Neutral, RelayWord::Neutral, RelayWord::Neutral, RelayWord::Removes]);
    }

    #[test]
    fn outbound_frames_use_the_contracts_names() {
        let c = Outbound::Candidate { session: "s".into(), candidate: "candidate:x".into(), sdp_mid: Some("0".into()), sdp_mline_index: Some(0) };
        assert_eq!(c.to_text(), r#"{"type":"candidate","session":"s","candidate":"candidate:x","sdpMid":"0","sdpMLineIndex":0}"#);
        assert_eq!(Outbound::End { session: "s".into(), reason: "busy".into() }.to_text(), r#"{"type":"end","session":"s","reason":"busy"}"#);
        assert_eq!(Outbound::Answer { session: "s".into(), sdp: "v=0".into() }.to_text(), r#"{"type":"answer","session":"s","sdp":"v=0"}"#);
    }
}
