//! The two QR payloads of the enrollment ceremony, and every rule that refuses
//! one.
//!
//! Here rather than in each app because these are the rules that decide whether
//! an enrollment is safe, and three apps agreeing about them by inspection is
//! three chances to disagree. iOS, Android and macOS get a camera and a screen;
//! they get no say in whether a scan is acceptable.
//!
//! ## Nothing in either code is a secret
//!
//! Three drafts of this design put one there and each was broken the same way.
//! Draft one proved possession of a short code with an HMAC, and the transcript
//! is fetchable, so all 2^40 codes fall on a GPU in about two minutes. Draft two
//! reached for SPAKE2 and specified none of it. Draft three put a 128-bit
//! symmetric secret in the QR — and a symmetric secret on a screen is a bearer
//! token, so whoever films it derives exactly what the scanner derives.
//!
//! So the first code carries public keys, a name, an opaque account id, a
//! channel and a random ceremony id; the reply carries addresses and runner
//! names. A photograph of the first is worth nothing on its own: enrolling
//! those keys grants access to a device the photographer does not hold. A
//! photograph of the reply is worth your fleet topology, which is why it is
//! stated in the threat model rather than waved away.
//!
//! A browser's runner is granted as [`Reach::Relay`], which carries nothing:
//! the browser finds the runner in the account's directory and the relay
//! signals the WebRTC session, so there is no token to film.
//! `the_offer_carries_no_secret` exists so a future field cannot undo that
//! quietly.
//!
//! ## The ceremony id is a correlator, not a secret
//!
//! An earlier draft removed it, reasoning that enrolling a key twice is the same
//! as enrolling it once. True of the first leg; false of the reply, which was
//! then left with nothing tying it to the request — two devices onboarded in one
//! room could scan each other's manifests, and yesterday's was as acceptable as
//! today's.
//!
//! ## What the reply leg is, precisely
//!
//! It is not authenticated. Coming off a screen identifies no signer, and an
//! earlier draft claimed otherwise and was wrong. What the echoed ceremony id,
//! account, channel and target fingerprint give is *correlation*: a reply can be
//! consumed only by the device that asked, for the ceremony it asked in, once.
//! The residual risk is someone who filmed the first code, is in the room, and
//! presents a forged reply before the real one arrives.

use std::time::Duration;

use rand::RngExt;
use serde::{Deserialize, Serialize};

/// How a granted runner is reached.
///
/// One enum, because a reply writes it and `farcooler_client::ssh::Destination`
/// reads it: two definitions that agree today are two definitions that
/// disagree after the next variant.
mod reach;
pub use reach::{Liveness, Reach};

mod fit;
pub use fit::{Fitted, Reaches, fit_manifest, fit_manifest_from, reaches};

mod teammate;
pub use teammate::{HeldKey, Teammate, TeammateOffer, accept_teammate_offer, teammates};

mod join;
pub use join::{JoinCode, accept_browser_offer, join_command, relayed_runner};

mod route;
use route::alternative_is_an_address_beside_the_relay;
pub use route::usable_address;

mod seal;
pub use seal::{CODE_LENGTH, ReplyKey, check_reply_key, open_reply, seal_reply, take_sealed_reply};

/// The payload version both codes carry.
///
/// Checked before any other field is read, so a code from a build that knows
/// more than this one is refused rather than half-understood.
///
/// 3 since the tunnel was deleted (ov-1538): a browser's runner is granted as
/// [`Reach::Relay`], which a v=2 page can't read, and a v=2 page's runner
/// answer needed a tunnel token this runner no longer has. Either side of
/// that change refuses the other with `version`, which says to update, rather
/// than failing on a field.
pub const VERSION: u8 = 3;

/// Which versions this build can act on: this one only.
pub fn accepts(v: u8) -> bool {
    v == VERSION
}

/// How long a scan may sit unanswered on the scanner's own clock.
///
/// Judged by the SCANNER, never by a timestamp inside the code — the displaying
/// device controls that timestamp, so a code carrying its own freshness proves
/// only that its author can write a number. What this window bounds is how long
/// a confirmation may sit open, not how old the photograph was: a screenshot of
/// the first code carries only public keys, so presenting one later gets someone
/// an enrollment of a device they still do not hold.
pub const FRESHNESS: Duration = Duration::from_secs(120);

/// The byte budget for one manifest, before QR encoding and error correction.
///
/// A stated budget is the mechanism and a runner count is the consequence.
/// Conservative on purpose: a version-40 code at medium error correction holds
/// 2331 binary bytes, and the app is still expected to ask its own encoder
/// whether what it built fits. This is the floor, not a promise.
///
/// ## What the consequence actually is
///
/// The estimate this constant was written against — "fifteen records at roughly
/// 120 bytes" — was wrong about both halves, and the measurement is
/// `the_ceiling_is_measured`:
///
/// | record | bytes | fits in 1800 |
/// | --- | --- | --- |
/// | relayed, a 36-byte id and a pinned host key | 190 | **8** |
/// | direct, the same plus an address and port | 230 | **7** |
/// | relayed, with a LAN address kept as the alternative (ov-485) | 255 | **6** |
///
/// A reply over budget is first degraded, not refused: see [`fit_manifest`],
/// which gives up pending reasons and then alternatives before it refuses.
///
/// The 120-byte record never existed: a UUID id is 36 bytes and a `SHA256:`
/// fingerprint 50 before anything else is counted. With a 165-byte envelope
/// that is `165 + 190n <= 1800` for relayed runners, so n = 8, and
/// `165 + 230n <= 1800` for direct ones, so n = 7.
///
/// Seven is a real limit on a real screen and it is stated here rather than
/// discovered: a fleet of a dozen direct runners takes two ceremonies. Every
/// number is a floor — every field is variable-width, and a long label or an
/// alias costs what it costs — which is why the test measures rather than
/// restating them.
///
/// ## What happens at the ceiling
///
/// The whole manifest is refused, with [`CeremonyError::TooLarge`], and nothing
/// is trimmed. A manifest that silently dropped its last runner would hand
/// somebody a QR code that looks like the grant they made and is not: the
/// missing runner would surface days later as a box that is simply absent from
/// a phone, with nothing on either screen having said so. Refusing is louder and
/// the remedy is one the granting screen can state — grant fewer, then run the
/// ceremony again for the rest.
pub const BUDGET: usize = 1_800;

/// The first code: what a new device shows.
///
/// Every field is public. `account` is an opaque relay identifier rather than a
/// credential — a WorkOS token here would be a bearer token for the account,
/// which is a worse version of draft three's mistake.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Offer {
    pub v: u8,
    /// The device's Far Cooler public key, in OpenSSH form.
    pub key_a: String,
    /// The device's shell public key. Macs only, and only when shell access was
    /// chosen — there is no Zed on a phone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_b: Option<String>,
    pub name: String,
    pub account: String,
    /// Which of the four deployments this is, so they cannot accept each
    /// other's ceremonies.
    pub channel: String,
    /// 128 random bits as hex. A correlator the reply must echo.
    pub ceremony: String,
    /// The public X25519 key a camera-less device's reply is sealed to: [`seal_reply`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_key: Option<String>,
    /// The device's model as it says it, such as `iPhone 17 Pro` (ov-989), for the approve list on the
    /// side that pairs it. A claim, not a proof: the runner keeps it cleaned and shows it beside the name.
    /// Absent from an older device, which says none.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub model: String,
}

/// One runner in a reply: everything a device needs to reach it and nothing it
/// needs to trust it with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunnerEntry {
    pub id: String,
    pub label: String,
    /// The `~/.ssh/config` alias, which is per runner rather than per host —
    /// two runners on one box would both want `Host box`.
    pub alias: String,
    pub user: String,
    /// The host key to pin, as a `SHA256:` fingerprint. It travels with the
    /// reach it belongs to, which is what stops the unknown-host prompt from
    /// ever appearing and what makes an interception a refusal.
    ///
    /// Pinned on a relayed runner too. The relay's signaling and the data
    /// channel's DTLS say nothing about which SSHD answered at the far end;
    /// the host key does.
    pub host_key: String,
    /// An address and a port, or the relay. One or the other and never both:
    /// see [`Reach`]. This is the route the new device dials.
    pub reach: Reach,
    /// The address the granting side also knows for a relayed runner, kept
    /// as the route a person can CHOOSE when the relay fails (ov-485).
    ///
    /// Never dialed on its own. One route at a time still holds: a device
    /// dials `reach`, and only a person answering "Connect directly to …
    /// instead?" moves it here. Absent from older builds and from a direct
    /// runner, and [`accept_manifest`] refuses one anywhere but beside the
    /// relay, so "both are addresses" or "the alternative is the relay" cannot
    /// arrive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alternative: Option<Reach>,
    /// This runner does NOT have the new device's key.
    ///
    /// A write that failed, a runner that could not be reached, and one never
    /// attempted are all the same value here, because the runner's
    /// `authorized_keys` is in the same state in all three. So the CAUSE is not
    /// recoverable from this flag and nothing downstream should guess at one.
    ///
    /// It is still listed, and it is the END STATE rather than a waiting room.
    /// Nothing retries it: the new device cannot enroll itself anywhere, and
    /// the granting Mac, CLI or phone (each through `client.enroll`) already
    /// tried. Access follows only when somebody runs the ceremony again from a
    /// device that CAN reach this runner. Both join screens read this to decide
    /// what not to add and what to say: see `Joined` in the Mac's `JoinView.swift`.
    pub pending: bool,
    /// Why `pending`, when the granting device knows (ov-828): `too_old`,
    /// `no_passkeys`, `not_allowed`, `not_owner`, `read_only`, `not_connected`
    /// or `failed`. Shown, never
    /// trusted; absent from older builds, and the first thing [`fit`] gives up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_why: Option<String>,
}

mod manifest;
pub use manifest::Manifest;

/// Why a code was refused.
///
/// The `Display` strings are for this crate's own logs. What crosses the FFI is
/// [`CeremonyError::code`] — a stable machine-readable word — because the apps
/// own the sentence a human reads and a Rust error string must never reach a
/// screen.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum CeremonyError {
    #[error("this code was made by a newer Far Cooler (version {0})")]
    Version(u8),
    #[error("this code belongs to the {0} channel")]
    Channel(String),
    #[error("this code could not be read: {0}")]
    Malformed(String),
    #[error("this reply answers a different ceremony")]
    WrongCeremony,
    #[error("this reply belongs to a different account")]
    WrongAccount,
    #[error("this reply is addressed to a different device key")]
    WrongTarget,
    #[error("this scan is older than the freshness window")]
    Stale,
    #[error("this ceremony has already taken a reply")]
    AlreadyTaken,
    #[error("this manifest is larger than the byte budget")]
    TooLarge,
    /// A reply granted a runner reachable only through the relay to a device
    /// that isn't a browser, or a browser's reply granted no runner at all.
    #[error("this reply grants a runner this device cannot reach")]
    NoTunnel,
    /// A teammate's code, scanned when the team directory couldn't be asked
    /// or gave an answer that can't decide it. Refused, never waved through.
    #[error("the team directory could not be checked")]
    DirectoryUnreachable,
    /// A code from another account that the directory doesn't put in any of
    /// the scanning person's teams.
    #[error("this code's account shares no team with this one")]
    NotATeammate,
    /// A teammate's Mac asked for shell access, which a teammate is never
    /// granted (R-65).
    #[error("a teammate's device asked for shell access")]
    TeammateShell,
    /// The directory lists the teammate's registered keys, and this code's
    /// Key A isn't one of them.
    #[error("this code's key isn't registered to that teammate")]
    UnregisteredKey,
    /// The directory holds this code's key while it waits out a trust
    /// reset's hold (R-76), and the caller didn't say it will confirm it
    /// in person (ov-565 fix round 1, Low 1).
    #[error("this code's key is held after a trust reset")]
    HeldKey,
    #[error("this sealed reply does not open with this device's key")]
    Unopened,
    /// A code that isn't a browser's, where only a browser's is approved
    /// (ov-1490).
    #[error("this code isn't from a browser")]
    NotABrowser,
}

impl CeremonyError {
    /// The word the apps map to copy.
    ///
    /// Stable in the way a proto field name is stable: an app in the field
    /// matches on these, so a rename is a breaking change and not a tidy-up.
    pub fn code(&self) -> &'static str {
        match self {
            CeremonyError::Version(_) => "version",
            CeremonyError::Channel(_) => "channel",
            CeremonyError::Malformed(_) => "malformed",
            CeremonyError::WrongCeremony => "wrong_ceremony",
            CeremonyError::WrongAccount => "wrong_account",
            CeremonyError::WrongTarget => "wrong_target",
            CeremonyError::Stale => "stale",
            CeremonyError::AlreadyTaken => "already_taken",
            CeremonyError::TooLarge => "too_large",
            CeremonyError::NoTunnel => "no_tunnel",
            CeremonyError::DirectoryUnreachable => "directory_unreachable",
            CeremonyError::NotATeammate => "not_a_teammate",
            CeremonyError::TeammateShell => "teammate_shell",
            CeremonyError::UnregisteredKey => "unregistered_key",
            CeremonyError::HeldKey => "held_key",
            CeremonyError::Unopened => "unopened",
            CeremonyError::NotABrowser => "not_a_browser",
        }
    }
}

/// Build the code a new device shows.
///
/// The channel comes from the build rather than from a caller: a device that
/// could be told which channel it is could be told wrong, and the whole point of
/// binding it is that four deployments refuse each other.
pub fn offer(name: &str, account: &str, key_a: &str, key_b: Option<&str>) -> Offer {
    Offer {
        v: VERSION,
        key_a: key_a.to_string(),
        key_b: key_b.map(str::to_string),
        name: name.to_string(),
        account: account.to_string(),
        channel: farcooler_protocol::CHANNEL.as_str().to_string(),
        ceremony: fresh_ceremony_id(),
        reply_key: None,
        model: String::new(),
    }
}

/// 128 random bits as hex.
///
/// Wide enough that two ceremonies in one room never collide by accident, which
/// is the only thing it has to do — it is a correlator, so guessing it buys an
/// attacker nothing they did not already have by filming the code it came from.
fn fresh_ceremony_id() -> String {
    let bits: u128 = rand::rng().random();
    format!("{bits:032x}")
}

/// The first code, as the string an app hands its QR encoder.
pub fn encode_offer(o: &Offer) -> String {
    // Compact rather than pretty: every byte here is a module in the code, and
    // `serde_json::to_string` cannot fail for a struct of strings.
    serde_json::to_string(o).unwrap_or_default()
}

/// Read a scanned first code, refusing one this build must not act on.
pub fn decode_offer(s: &str) -> Result<Offer, CeremonyError> {
    let value = parse(s)?;
    check_version(&value)?;

    let offer: Offer =
        serde_json::from_value(value).map_err(|e| CeremonyError::Malformed(e.to_string()))?;
    check_channel(&offer.channel).and_then(|()| check_reply_key(&offer))?;
    Ok(offer)
}

/// Read a scanned first code on behalf of the account that is asking, refusing
/// one that belongs to somebody else.
///
/// The account check is HERE rather than beside the call for the reason every
/// other rule in this module is here: it was implemented in Swift, because
/// `decode_offer` was never told who was scanning — so the rule that decides
/// whether a stranger's device may be granted your fleet existed in one app and
/// not in the other two. `accept_manifest` has always enforced the same rule on
/// the reply leg; this is that rule on the leg where it stops something, since
/// the reply leg is what a device does to itself.
///
/// Strict equality, with no exemption for an empty `expecting_account`: an
/// account that may be omitted is a check an app can switch off by passing
/// nothing, which is how it came to be missing in the first place. A device that
/// names no account is answered by one that names none either, and by nothing
/// else.
pub fn accept_offer(encoded: &str, expecting_account: &str) -> Result<Offer, CeremonyError> {
    let offer = decode_offer(encoded)?;
    if offer.account != expecting_account {
        return Err(CeremonyError::WrongAccount);
    }
    Ok(offer)
}

/// Build the reply for a scanned offer.
///
/// `target` is the fingerprint of the offer's Key A rather than the key itself:
/// it is an echo, so the shortest thing that names one key is the right size,
/// and the new device already holds the key to compare it against.
pub fn manifest(offer: &Offer, runners: Vec<RunnerEntry>) -> Manifest {
    Manifest {
        proof: None,
        v: VERSION,
        ceremony: offer.ceremony.clone(),
        account: offer.account.clone(),
        channel: offer.channel.clone(),
        // A key that will not parse yields an empty target, which then matches
        // nothing: `accept_manifest` compares against a fingerprint it computed
        // itself, and that always starts with `SHA256:`. So an unreadable key
        // produces a reply the asking device refuses, rather than one that is
        // accidentally addressed to everybody.
        target: fingerprint(&offer.key_a).unwrap_or_default(),
        runners,
        granted_by: None,
    }
}

/// The reply, as the string an app hands its QR encoder.
pub fn encode_manifest(m: &Manifest) -> String {
    serde_json::to_string(m).unwrap_or_default()
}

/// Whether a manifest fits a stated byte budget.
///
/// Measured, never assumed. The caller passes the budget its own encoder
/// reported for the error-correction level it chose; [`BUDGET`] is the
/// conservative default.
pub fn manifest_fits(m: &Manifest, budget_bytes: usize) -> bool {
    encode_manifest(m).len() <= budget_bytes
}

/// Whether a scan taken `held_for` ago may still be acted on.
///
/// Takes an elapsed duration rather than two instants because the only clock
/// that counts is the scanner's own, and a function that accepted a timestamp
/// would invite a caller to pass the one out of the code.
pub fn still_fresh(held_for: Duration) -> Result<(), CeremonyError> {
    if held_for > FRESHNESS { Err(CeremonyError::Stale) } else { Ok(()) }
}

/// Take a reply on the new device's side: the whole leg-two check, in its order.
///
/// A second reply is refused before anything else is considered, a stale one
/// before the payload is read, and only then is the reply itself judged by
/// [`accept_manifest`]. `held_for` is the new device's own time since its code
/// went up.
///
/// One function rather than three calls at each entry point: the FFI used to
/// spell this order out, and the browser's first build called
/// `accept_manifest` alone and so had no freshness window at all (ov-764 fix
/// round 1). A rule a platform can forget to invoke ships unenforced on the one
/// that forgets it.
pub fn take_reply(
    encoded: &str,
    expecting: &Offer,
    already_taken: bool,
    held_for: Duration,
) -> Result<Manifest, CeremonyError> {
    if already_taken {
        return Err(CeremonyError::AlreadyTaken);
    }
    still_fresh(held_for)?;
    accept_manifest(encoded, expecting, already_taken)
}

/// Take a reply, or refuse it.
///
/// Every rule the design's security argument rests on is here, in this order:
/// a ceremony that already took a reply refuses before anything is parsed, then
/// version, then channel, then the three echoes — ceremony, account and the
/// target key. `already_taken` is the caller's, because "have I already taken
/// one" is state on the device rather than anything a code can say.
pub fn accept_manifest(
    encoded: &str,
    expecting: &Offer,
    already_taken: bool,
) -> Result<Manifest, CeremonyError> {
    // First, and before parsing: one reply per ceremony. A forged reply must not
    // be able to follow a real one, and whether this one is well-formed has no
    // bearing on that.
    if already_taken {
        return Err(CeremonyError::AlreadyTaken);
    }

    let value = parse(encoded)?;
    check_version(&value)?;
    let manifest: Manifest =
        serde_json::from_value(value).map_err(|e| CeremonyError::Malformed(e.to_string()))?;
    check_channel(&manifest.channel)?;

    if manifest.ceremony != expecting.ceremony {
        return Err(CeremonyError::WrongCeremony);
    }
    if manifest.account != expecting.account {
        return Err(CeremonyError::WrongAccount);
    }

    // The target is checked against a fingerprint computed here, from the key
    // this device is showing — not against anything either code carries.
    let mine = fingerprint(&expecting.key_a)
        .ok_or_else(|| CeremonyError::Malformed("this device's own key will not parse".into()))?;
    if manifest.target != mine {
        return Err(CeremonyError::WrongTarget);
    }

    // Last, because it is the only rule here that is about capability rather
    // than about who a reply belongs to: a relayed runner granted to a device
    // that isn't a browser is a bug on the GRANTING side, and it must not be
    // reported as a reply meant for somebody else.
    if !join::is_a_browser(expecting) && has_a_relayed_runner(&manifest) {
        return Err(CeremonyError::NoTunnel);
    }
    let odd = manifest.runners.iter().find(|r| !alternative_is_an_address_beside_the_relay(r));
    if let Some(odd) = odd {
        return Err(CeremonyError::Malformed(format!(
            "{} holds an alternative route that is not an address beside the relay",
            odd.label
        )));
    }

    Ok(manifest)
}

fn has_a_relayed_runner(manifest: &Manifest) -> bool {
    manifest.runners.iter().any(|r| matches!(r.reach, Reach::Relay))
}

/// The SHA256 fingerprint of an OpenSSH public key, in the form a person reads
/// on screen.
///
/// `None` when the text is not a public key. Far Cooler implements no
/// cryptography of its own: this is `ssh-key`, which is what the daemon's fence
/// and the host-key check already use, so one string format is produced in one
/// place.
///
/// `pub` because the confirmation screen shows this string, and it must be the
/// same one `manifest` addresses a reply to. The app used to get it by building
/// a throwaway reply with no runners in it and reading `target` out; an entry
/// point of its own is not a new computation, it is this one, reached directly.
pub fn fingerprint(public_key: &str) -> Option<String> {
    ssh_key::PublicKey::from_openssh(public_key)
        .ok()
        .map(|k| k.fingerprint(ssh_key::HashAlg::Sha256).to_string())
}

/// The client id a device is enrolled under, derived from its own key.
///
/// Here, once, because nothing in the ceremony carries one — so without this
/// each app would invent its own format, and three apps would invent it three
/// ways. The daemon's fingerprint check keeps that from being a correctness bug,
/// but its "this device is already enrolled" arm compares client ids, and that
/// comparison only works if every app spells the same device the same way.
///
/// Derived from the key rather than random so it is stable: a device that
/// re-runs a ceremony against a runner it is already on must land on the id
/// already in that runner's fence, or it enrolls a second line naming one
/// device and the daemon can no longer say which session arrived on which key.
///
/// The fingerprint's own base64 is not safe here — it can contain `/` and `+`,
/// and this string goes inside a forced command in `authorized_keys`. Hex of the
/// leading bytes is, and `fence::render` refuses anything that would close the
/// quote regardless.
pub fn client_id(public_key: &str) -> Option<String> {
    let key = ssh_key::PublicKey::from_openssh(public_key).ok()?;
    let printed = key.fingerprint(ssh_key::HashAlg::Sha256);
    let hex: String =
        printed.as_bytes().iter().take(6).map(|b| format!("{b:02x}")).collect();
    Some(format!("farcooler-{hex}"))
}

fn parse(s: &str) -> Result<serde_json::Value, CeremonyError> {
    serde_json::from_str(s).map_err(|e| CeremonyError::Malformed(e.to_string()))
}

/// The version, before any other field is read.
///
/// Deliberately taken off the raw JSON rather than a decoded struct: a future
/// version is free to have moved every other field, so a build that insisted on
/// decoding first would report "malformed" for something it simply does not
/// speak yet — and the app would tell the user to try again instead of to
/// update.
///
/// Both legs come through here, so widening the window widens it for the reply
/// too — which is right: an older trusted device grants a v=1 manifest, and a
/// new device that refused one could never be granted anything by the fleet it
/// is joining.
fn check_version(value: &serde_json::Value) -> Result<(), CeremonyError> {
    let Some(v) = value.get("v").and_then(|v| v.as_u64()) else {
        return Err(CeremonyError::Malformed("no version".into()));
    };
    // Saturating rather than truncating, and load-bearing rather than tidy:
    // truncation would land a `v` of 259 on 3, and 3 is the version this build
    // acts on. A number too large for a version is not a version.
    let v = v.min(u8::MAX as u64) as u8;
    if !accepts(v) {
        return Err(CeremonyError::Version(v));
    }
    Ok(())
}

fn check_channel(channel: &str) -> Result<(), CeremonyError> {
    if channel != farcooler_protocol::CHANNEL.as_str() {
        return Err(CeremonyError::Channel(channel.to_string()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Real keys rather than plausible-looking strings: `target` is a
    /// fingerprint, and a fingerprint of something that will not parse is
    /// nothing at all.
    const KEY_A: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB1iLbeqDzK4CDeUC3t+ffVPDI9Gk+sBwIZqJZW1NfS5 device-a";
    const KEY_B: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDMdwe233CUbxjpEHkissIUGdCxhkTsDE/Zg7f+LB6S+ device-b";

    /// A browser's passkey, the one kind of Key A that may be granted a
    /// runner through the relay.
    const PASSKEY: &str = "sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNhLXNoYTItbmlzdHAyNTZAb3BlbnNzaC5jb20AAAAIbmlzdHAyNTYAAABBBGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfUAAAAYYXBwLmNhbmFyeS5mYXJjb29sZXIuY29t farcooler-web";

    /// A browser's offer.
    fn a_browser(name: &str, account: &str) -> Offer {
        offer(name, account, PASSKEY, None)
    }

    /// A payload as a build of version `v` would have written it, built as
    /// JSON rather than by serializing `Offer`, because serializing today's
    /// struct cannot reproduce another version's shape.
    fn v_offer_json(v: u64, name: &str, account: &str, key_a: &str) -> String {
        serde_json::json!({
            "v": v,
            "key_a": key_a,
            "name": name,
            "account": account,
            "channel": farcooler_protocol::CHANNEL.as_str(),
            "ceremony": "0123456789abcdef0123456789abcdef",
        })
        .to_string()
    }

    fn a_runner() -> RunnerEntry {
        a_runner_named("box")
    }

    fn a_runner_named(label: &str) -> RunnerEntry {
        a_runner_reached(
            label,
            Reach::Direct { host: format!("{label}.tail-1234.ts.net"), port: 22 },
        )
    }

    fn a_runner_reached(label: &str, reach: Reach) -> RunnerEntry {
        RunnerEntry {
            id: "0198f0c3-0000-7000-8000-00000000000a".into(),
            label: label.into(),
            alias: label.into(),
            user: "you".into(),
            host_key: "SHA256:iDqoxaySm9gzxtvLrNXXpM5PimPLeBknaaNj0Rg7vz4".into(),
            reach,
            alternative: None,
            pending: false,
            pending_why: None,
        }
    }

    fn a_relayed_runner_named(label: &str) -> RunnerEntry {
        a_runner_reached(label, Reach::Relay)
    }

    /// The relay, with the address a LAN-only runner has kept beside it
    /// (ov-485).
    fn a_relayed_runner_with_its_address(label: &str) -> RunnerEntry {
        let mut runner = a_relayed_runner_named(label);
        runner.alternative = Some(Reach::Direct { host: "192.168.1.180".into(), port: 22 });
        runner
    }

    // MARK: - The first code

    /// Nothing in the first code is a secret.
    ///
    /// Three drafts of this design put one there and each was broken by the
    /// same attack: a symmetric secret on a screen is a bearer token, and
    /// whoever films it holds what the scanner holds. This test exists so a
    /// future field cannot be added quietly.
    #[test]
    fn the_offer_carries_no_secret() {
        let o = offer("iPhone 17", "acct_1", KEY_A, None);
        let json = encode_offer(&o);
        assert!(json.contains("key_a"), "no key: {json}");
        for forbidden in ["secret", "token", "password", "seed", "jwt"] {
            assert!(!json.contains(forbidden), "{forbidden} in an offer: {json}");
        }
    }

    /// And neither does the reply carry a KEY. The reply is worth filming — it
    /// is a fleet topology — but filming it must not be the same as holding one.
    #[test]
    fn the_manifest_carries_no_secret() {
        let o = a_browser("Chrome on Mac", "acct_1");
        let json = encode_manifest(&manifest(&o, vec![a_runner(), a_relayed_runner_named("web")]));
        for forbidden in ["secret", "token", "password", "seed", "jwt", "private"] {
            assert!(!json.contains(forbidden), "{forbidden} in a manifest: {json}");
        }
    }

    /// A ceremony id is a correlator, and two are never the same.
    #[test]
    fn every_offer_gets_its_own_ceremony_id() {
        let a = offer("iPhone", "acct_1", KEY_A, None);
        let b = offer("iPhone", "acct_1", KEY_A, None);
        assert_ne!(a.ceremony, b.ceremony);
        assert_eq!(a.ceremony.len(), 32, "128 bits as hex");
    }

    /// Four deployments cannot accept each other's ceremonies.
    #[test]
    fn an_offer_from_another_channel_is_refused() {
        let mut o = offer("iPhone", "acct_1", KEY_A, None);
        o.channel = "canary-but-we-are-not".into();
        let json = encode_offer(&o);
        assert!(matches!(decode_offer(&json), Err(CeremonyError::Channel(_))));
    }

    /// A future version is refused rather than half-understood.
    #[test]
    fn a_newer_version_is_refused_with_its_number() {
        let json = r#"{"v":99,"key_a":"x","name":"n","account":"a","channel":"stable","ceremony":"0"}"#;
        match decode_offer(json) {
            Err(CeremonyError::Version(99)) => {}
            other => panic!("a v99 offer was not refused by version: {other:?}"),
        }
    }

    /// A Mac offers both keys; a phone offers one.
    #[test]
    fn key_b_is_present_only_when_there_is_one() {
        assert!(offer("iPhone", "a", KEY_A, None).key_b.is_none());
        assert!(offer("MacBook", "a", KEY_A, Some(KEY_B)).key_b.is_some());
    }

    #[test]
    fn an_offer_round_trips() {
        let o = offer("MacBook Air", "acct_1", KEY_A, Some(KEY_B));
        let back = decode_offer(&encode_offer(&o)).expect("decode");
        assert_eq!(back.ceremony, o.ceremony);
        assert_eq!(back.key_a, o.key_a);
        assert_eq!(back.name, o.name);
    }

    /// Junk is a refusal with a code, not a panic and not a guess.
    #[test]
    fn something_that_is_not_a_far_cooler_code_is_refused() {
        assert!(matches!(decode_offer("https://example.com"), Err(CeremonyError::Malformed(_))));
        assert!(matches!(decode_offer("{}"), Err(CeremonyError::Malformed(_))));
    }

    /// The account is bound on the offer leg, by Rust.
    ///
    /// This is the leg where the check stops something. The reply leg's copy in
    /// `accept_manifest` protects a device from a manifest meant for another
    /// account; this one is what stops a trusted device from granting your fleet
    /// to a stranger's phone held up in front of its camera.
    #[test]
    fn an_offer_for_another_account_is_refused_when_it_is_scanned() {
        let theirs = encode_offer(&offer("someone else's iPhone", "acct_2", KEY_A, None));
        assert!(matches!(accept_offer(&theirs, "acct_1"), Err(CeremonyError::WrongAccount)));
        assert_eq!(accept_offer(&theirs, "acct_2").expect("the account it names").account, "acct_2");
    }

    /// No exemption for an account nobody named.
    ///
    /// An empty `expecting_account` that skipped the check would be a rule an
    /// app can switch off by passing nothing — which is precisely how this rule
    /// came to live in Swift instead of here.
    #[test]
    fn an_empty_account_matches_only_an_offer_that_names_none() {
        let anonymous = encode_offer(&offer("iPhone", "", KEY_A, None));
        assert!(accept_offer(&anonymous, "").is_ok());
        assert!(matches!(accept_offer(&anonymous, "acct_1"), Err(CeremonyError::WrongAccount)));

        let named = encode_offer(&offer("iPhone", "acct_1", KEY_A, None));
        assert!(matches!(accept_offer(&named, ""), Err(CeremonyError::WrongAccount)));
    }

    /// Version and channel still come first: a code this build must not act on
    /// is refused before anything about it is compared to anything.
    #[test]
    fn a_code_this_build_cannot_read_is_refused_before_the_account() {
        let mut wrong_channel = offer("iPhone", "acct_2", KEY_A, None);
        wrong_channel.channel = "a-channel-we-are-not".into();
        assert!(matches!(
            accept_offer(&encode_offer(&wrong_channel), "acct_1"),
            Err(CeremonyError::Channel(_))
        ));
        assert!(matches!(
            accept_offer(r#"{"v":99,"account":"acct_2"}"#, "acct_1"),
            Err(CeremonyError::Version(99))
        ));
    }

    // MARK: - Versions

    /// An offer from a page or app built before the relay replaced the tunnel
    /// is refused with its version, which says to update, rather than taken
    /// and answered with a reply it can't read.
    #[test]
    fn an_offer_from_before_the_relay_is_refused_with_its_version() {
        for v in [1u8, 2] {
            let old = v_offer_json(u64::from(v), "phone", "acct", KEY_A);
            assert_eq!(accept_offer(&old, "acct"), Err(CeremonyError::Version(v)), "v{v}");
        }
        let current = accept_offer(&v_offer_json(u64::from(VERSION), "phone", "acct", KEY_A), "acct");
        assert_eq!(current.expect("this version").v, VERSION);
    }

    #[test]
    fn an_offer_from_a_future_build_is_refused_rather_than_half_understood() {
        let future = v_offer_json(u64::from(VERSION) + 1, "phone", "acct", KEY_A);
        assert_eq!(accept_offer(&future, "acct"), Err(CeremonyError::Version(VERSION + 1)));
    }

    /// A browser's offer is held to the account like any other.
    #[test]
    fn another_accounts_browser_offer_is_still_refused() {
        let offer = a_browser("Chrome on Mac", "theirs");
        assert!(accept_offer(&encode_offer(&offer), "ours").is_err());
    }

    /// A number too large to be a version is not this one.
    ///
    /// The saturation in `check_version` is load-bearing rather than tidy:
    /// `259 as u8` truncates to 3, and 3 is the version this build acts on — so
    /// a truncating check would read a number that means nothing as a current
    /// code and act on it.
    #[test]
    fn a_version_that_overflows_a_byte_is_not_mistaken_for_this_one() {
        for v in [256u64, 257, 258, 259, 515, u64::from(u32::MAX)] {
            let json = v_offer_json(v, "phone", "acct", KEY_A);
            assert!(
                matches!(accept_offer(&json, "acct"), Err(CeremonyError::Version(255))),
                "v{v} was not refused as a version this build cannot read"
            );
        }
    }

    /// Exactly one version, and no others.
    ///
    /// Spelled out so that widening the window is a deliberate edit to a test
    /// rather than a side effect of bumping `VERSION`.
    #[test]
    fn this_build_acts_on_version_three_and_nothing_else() {
        assert!(accepts(3));
        assert_eq!(VERSION, 3);
        for v in [0u8, 1, 2, 4, 99, u8::MAX] {
            assert!(!accepts(v), "v{v} was accepted by a build that cannot read it");
        }
    }

    // MARK: - The reply

    /// A reply for another ceremony is not this ceremony's reply.
    ///
    /// Two devices onboarded in one room would otherwise scan each other's
    /// manifests, and yesterday's would be as acceptable as today's.
    #[test]
    fn a_manifest_for_another_ceremony_is_refused() {
        let mine = offer("iPhone", "acct_1", KEY_A, None);
        let theirs = offer("iPad", "acct_1", KEY_B, None);
        let reply = encode_manifest(&manifest(&theirs, vec![a_runner()]));
        assert!(matches!(
            accept_manifest(&reply, &mine, false),
            Err(CeremonyError::WrongCeremony)
        ));
    }

    /// A reply addressed to another key is refused even with the right id.
    #[test]
    fn a_manifest_for_another_target_is_refused() {
        let mine = offer("iPhone", "acct_1", KEY_A, None);
        let mut m = manifest(&mine, vec![a_runner()]);
        m.target = "SHA256:someone-else".into();
        assert!(matches!(
            accept_manifest(&encode_manifest(&m), &mine, false),
            Err(CeremonyError::WrongTarget)
        ));
    }

    /// The target is the fingerprint of the key that asked, and a device holding
    /// a different key refuses a reply meant for its neighbour — same ceremony
    /// id or not.
    #[test]
    fn the_target_names_the_key_that_asked() {
        let mine = offer("iPhone", "acct_1", KEY_A, None);
        let m = manifest(&mine, vec![a_runner()]);
        assert_eq!(m.target, fingerprint(KEY_A).unwrap());
        assert!(m.target.starts_with("SHA256:"));

        let neighbour = Offer { key_a: KEY_B.into(), ..mine.clone() };
        assert!(matches!(
            accept_manifest(&encode_manifest(&m), &neighbour, false),
            Err(CeremonyError::WrongTarget)
        ));
    }

    /// One key, one client id, every time and on every platform.
    ///
    /// The daemon's "this device is already enrolled" arm compares client ids,
    /// so an id derived differently per app means the same device enrolls twice
    /// under two names and the daemon can no longer say which session arrived
    /// on which key. Derived from the key rather than random for the same
    /// reason: re-running a ceremony must land on the id already in the fence.
    #[test]
    fn a_key_always_derives_the_same_client_id() {
        let once = client_id(KEY_A).expect("an id for a real key");
        let again = client_id(KEY_A).expect("an id for a real key");
        assert_eq!(once, again);
        assert_ne!(once, client_id(KEY_B).expect("an id for the other key"));
    }

    /// The id cannot close the forced command's quote.
    ///
    /// It is interpolated inside `command="…"` in `authorized_keys`, so a `"`
    /// in it would end the command and let what follows become its own approved
    /// line — the same hole as a smuggled newline. `fence::render` refuses such
    /// an id anyway; this makes sure the one we generate never needs refusing.
    #[test]
    fn a_derived_client_id_is_safe_inside_a_forced_command() {
        let id = client_id(KEY_A).expect("an id");
        assert!(
            id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'),
            "an id that needs escaping: {id}"
        );
        assert!(id.starts_with("farcooler-"), "an id nobody will recognize: {id}");
    }

    /// Nonsense has no id, rather than an id nobody can trace to a key.
    #[test]
    fn text_that_is_not_a_key_has_no_client_id() {
        assert!(client_id("not a key").is_none());
        assert!(client_id("").is_none());
    }

    /// One reply per ceremony, so a forged one cannot follow a real one.
    #[test]
    fn a_second_manifest_is_refused_once_one_is_taken() {
        let mine = offer("iPhone", "acct_1", KEY_A, None);
        let reply = encode_manifest(&manifest(&mine, vec![a_runner()]));
        assert!(accept_manifest(&reply, &mine, false).is_ok());
        assert!(accept_manifest(&reply, &mine, true).is_err());
    }

    /// Account and channel are bound here too, not only in the offer.
    #[test]
    fn a_manifest_from_another_account_is_refused() {
        let mine = offer("iPhone", "acct_1", KEY_A, None);
        let mut m = manifest(&mine, vec![a_runner()]);
        m.account = "acct_2".into();
        assert!(accept_manifest(&encode_manifest(&m), &mine, false).is_err());
    }

    #[test]
    fn a_manifest_from_another_channel_is_refused() {
        let mine = offer("iPhone", "acct_1", KEY_A, None);
        let mut m = manifest(&mine, vec![a_runner()]);
        m.channel = "canary-but-we-are-not".into();
        assert!(matches!(
            accept_manifest(&encode_manifest(&m), &mine, false),
            Err(CeremonyError::Channel(_))
        ));
    }

    /// The cap is measured bytes, never an assumed runner count.
    ///
    /// A count is a consequence; the budget is the mechanism. What the count
    /// works out to is `the_ceiling_is_measured`.
    #[test]
    fn the_manifest_is_capped_by_measured_bytes() {
        let mine = offer("iPhone", "acct_1", KEY_A, None);
        let many: Vec<_> =
            (0..200).map(|i| a_runner_named(&format!("runner-{i}"))).collect();
        let m = manifest(&mine, many);
        assert!(!manifest_fits(&m, 1_800), "a 200-runner manifest claimed to fit");
        let few = manifest(&mine, vec![a_runner()]);
        assert!(manifest_fits(&few, 1_800));
    }

    /// The budget is bytes of THIS manifest, so a long address costs what it
    /// costs — which a runner count would have hidden.
    #[test]
    fn the_budget_measures_this_manifest_rather_than_a_count() {
        let mine = offer("iPhone", "acct_1", KEY_A, None);
        let short = manifest(&mine, vec![a_runner(), a_runner()]);
        let wordy =
            a_runner_reached("box", Reach::Direct { host: "a".repeat(1_600), port: 22 });
        let long = manifest(&mine, vec![wordy, a_runner()]);
        assert_eq!(short.runners.len(), long.runners.len());
        assert!(manifest_fits(&short, BUDGET));
        assert!(!manifest_fits(&long, BUDGET), "two runners fit only if they are small");
    }

    /// A pinned host key travels with the address it belongs to.
    #[test]
    fn every_runner_carries_the_host_key_to_pin() {
        let mine = offer("iPhone", "acct_1", KEY_A, None);
        let m = manifest(&mine, vec![a_runner()]);
        assert!(m.runners[0].host_key.starts_with("SHA256:"));
    }

    /// A runner the granting device could not write to is listed, marked
    /// pending, rather than dropped — the flag is what lets the receiving side
    /// tell it apart from a runner it can actually reach.
    #[test]
    fn a_manifest_round_trips_including_pending_runners() {
        let mine = offer("iPhone", "acct_1", KEY_A, None);
        let mut asleep = a_runner_named("build-vm");
        asleep.pending = true;
        let m = manifest(&mine, vec![a_runner(), asleep]);
        let back = accept_manifest(&encode_manifest(&m), &mine, false).expect("accept");
        assert_eq!(back.runners.len(), 2);
        assert!(back.runners[1].pending);
        assert!(matches!(&back.runners[1].reach, Reach::Direct { port: 22, .. }));
    }

    // MARK: - How a granted runner is reached

    /// A reply carries either kind, and each survives the round trip whole.
    #[test]
    fn a_manifest_round_trips_both_kinds_of_reach() {
        let mine = a_browser("Chrome on Mac", "acct_1");
        let m = manifest(
            &mine,
            vec![a_runner_named("direct"), a_relayed_runner_named("relayed")],
        );
        let back = accept_manifest(&encode_manifest(&m), &mine, false).expect("accept");
        assert!(matches!(
            &back.runners[0].reach,
            Reach::Direct { host, port } if host == "direct.tail-1234.ts.net" && *port == 22
        ));
        assert_eq!(back.runners[1].reach, Reach::Relay);
    }

    /// The wire shape is tagged, so a third kind of reach is additive rather
    /// than a field two decoders disagree about.
    #[test]
    fn a_reach_is_tagged_on_the_wire() {
        let mine = a_browser("Chrome on Mac", "acct_1");
        let json = encode_manifest(&manifest(&mine, vec![a_runner()]));
        assert!(json.contains(r#""kind":"direct""#), "{json}");
        let relayed =
            encode_manifest(&manifest(&mine, vec![a_relayed_runner_named("box")]));
        assert!(relayed.contains(r#""reach":{"kind":"relay"}"#), "{relayed}");
        // No alternative, no key at all.
        assert!(!relayed.contains("alternative"), "{relayed}");
    }

    /// A relayed runner's address travels beside it, as the route a person
    /// may choose when the relay fails, and comes back whole (ov-485).
    #[test]
    fn a_relayed_runner_keeps_its_address_as_the_alternative() {
        let mine = a_browser("Chrome on Mac", "acct_1");
        let m = manifest(&mine, vec![a_relayed_runner_with_its_address("box")]);
        let back = accept_manifest(&encode_manifest(&m), &mine, false).expect("accept");
        assert_eq!(back.runners[0].reach, Reach::Relay);
        assert!(matches!(
            &back.runners[0].alternative,
            Some(Reach::Direct { host, port }) if host == "192.168.1.180" && *port == 22
        ));
    }

    /// An alternative that isn't one address on one port is refused: a
    /// space, a newline or a `%` in the host, or a port of 0. A port past
    /// 65535 doesn't decode at all (ov-485 M1).
    #[test]
    fn an_alternative_that_isnt_an_address_is_refused() {
        let mine = a_browser("Chrome on Mac", "acct_1");
        for (host, port) in [("a b", 22), ("box\nProxyCommand x", 22), ("box%h", 22), ("box", 0), ("-oProxy", 22)] {
            let mut odd = a_relayed_runner_named("box");
            odd.alternative = Some(Reach::Direct { host: host.into(), port });
            let m = manifest(&mine, vec![odd]);
            assert!(
                matches!(accept_manifest(&encode_manifest(&m), &mine, false), Err(CeremonyError::Malformed(_))),
                "{host:?}:{port} was accepted"
            );
        }
        let mut fine = a_relayed_runner_with_its_address("box");
        let json = encode_manifest(&manifest(&mine, vec![fine.clone()])).replace(":22}", ":65536}");
        assert!(accept_manifest(&json, &mine, false).is_err(), "port 65536 decoded");
        fine.alternative = Some(Reach::Direct { host: "fe80::1".into(), port: 2222 });
        accept_manifest(&encode_manifest(&manifest(&mine, vec![fine])), &mine, false).expect("IPv6");
    }

    /// A reply with no alternative decodes as having none.
    #[test]
    fn a_reply_without_an_alternative_still_decodes() {
        let mine = a_browser("Chrome on Mac", "acct_1");
        let json = encode_manifest(&manifest(&mine, vec![a_relayed_runner_named("box")]));
        let back = accept_manifest(&json, &mine, false).expect("accept");
        assert_eq!(back.runners[0].alternative, None);
    }

    /// The alternative is an address beside the relay, and nothing else: an
    /// address beside an address leaves two routes and nobody choosing, and
    /// the relay held in reserve is a route the device might never dial.
    #[test]
    fn an_alternative_that_is_not_an_address_beside_the_relay_is_refused() {
        let mine = a_browser("Chrome on Mac", "acct_1");
        let mut two_addresses = a_runner_named("box");
        two_addresses.alternative = Some(Reach::Direct { host: "other".into(), port: 22 });
        let mut relay_in_reserve = a_runner_named("box");
        relay_in_reserve.alternative = Some(Reach::Relay);
        let mut relay_twice = a_relayed_runner_named("box");
        relay_twice.alternative = Some(Reach::Relay);
        for odd in [two_addresses, relay_in_reserve, relay_twice] {
            let m = manifest(&mine, vec![odd]);
            assert!(
                matches!(
                    accept_manifest(&encode_manifest(&m), &mine, false),
                    Err(CeremonyError::Malformed(_))
                ),
                "an odd alternative was accepted"
            );
        }
    }

    /// Only a browser reaches a runner through the relay, so a relayed runner
    /// in a reply addressed to anything else is a bug on the granting side.
    /// Refuse the whole reply rather than hand somebody a runner that can only
    /// ever fail to connect.
    #[test]
    fn a_relayed_runner_is_refused_to_a_device_that_isnt_a_browser() {
        let phone = offer("iPhone", "acct_1", KEY_A, None);
        let m = manifest(&phone, vec![a_relayed_runner_named("box")]);
        assert_eq!(accept_manifest(&encode_manifest(&m), &phone, false), Err(CeremonyError::NoTunnel));
    }

    /// The refusal is about the relay and nothing else: a device that isn't a
    /// browser is still granted every direct runner it was given.
    #[test]
    fn a_device_that_isnt_a_browser_is_still_granted_direct_runners() {
        let phone = offer("iPhone", "acct_1", KEY_A, None);
        let m = manifest(&phone, vec![a_runner(), a_runner_named("build-vm")]);
        let back = accept_manifest(&encode_manifest(&m), &phone, false).expect("accept");
        assert_eq!(back.runners.len(), 2);
    }

    /// The relay does not replace the pin. The relay's signaling and the data
    /// channel's DTLS say nothing about which SSHD answered; the host key does.
    #[test]
    fn a_host_key_is_still_pinned_on_a_relayed_runner() {
        let mine = a_browser("Chrome on Mac", "acct_1");
        let m = manifest(&mine, vec![a_relayed_runner_named("box")]);
        let back = accept_manifest(&encode_manifest(&m), &mine, false).expect("accept");
        assert!(
            back.runners[0].host_key.starts_with("SHA256:"),
            "a relayed runner lost its host key"
        );
    }

    // MARK: - The ceiling

    /// What the budget works out to in runners, measured rather than assumed.
    ///
    /// This is the number a person feels, and it is smaller than `BUDGET`'s
    /// first comment claimed: see the table there.
    ///
    /// Asserted exactly rather than as a range. A range wide enough to survive
    /// a new field is a range that would not have caught this one — the estimate
    /// this replaces was out by a factor of two and nothing failed. A field that
    /// moves the ceiling should fail here, be measured again, and be written
    /// into `BUDGET`'s table, because it is a limit somebody meets while ticking
    /// boxes on a screen.
    #[test]
    fn the_ceiling_is_measured() {
        let mine = a_browser("Chrome on Mac", "acct_1");
        let fits = |n: usize, make: fn(&str) -> RunnerEntry| {
            let runners: Vec<_> = (0..n).map(|i| make(&format!("r{i}"))).collect();
            manifest_fits(&manifest(&mine, runners), BUDGET)
        };
        let ceiling = |make| (1..=40).take_while(|n| fits(*n, make)).count();

        assert_eq!(
            ceiling(a_relayed_runner_named),
            8,
            "the relayed ceiling moved; measure it again and update BUDGET's table"
        );
        assert_eq!(
            ceiling(a_relayed_runner_with_its_address),
            6,
            "the ceiling with an address beside the relay moved; measure it again and \
             update BUDGET's table"
        );
        assert_eq!(
            ceiling(a_runner_named),
            7,
            "the direct ceiling moved; measure it again and update BUDGET's table"
        );
    }

    /// At the ceiling the whole reply is refused, and nothing is trimmed.
    ///
    /// A manifest that silently dropped its last runner would hand somebody a
    /// code that looks like the grant they made and is not — the missing runner
    /// surfaces days later as a box that is simply absent from a phone, with
    /// nothing on either screen having said so. `manifest` keeps every runner it
    /// was given; `manifest_fits` is what says no.
    #[test]
    fn a_manifest_over_budget_is_refused_rather_than_trimmed() {
        let mine = a_browser("Chrome on Mac", "acct_1");
        let granted: Vec<_> =
            (0..20).map(|i| a_relayed_runner_named(&format!("r{i}"))).collect();
        let m = manifest(&mine, granted.clone());
        assert_eq!(m.runners.len(), granted.len(), "the builder dropped a runner");
        assert!(!manifest_fits(&m, BUDGET), "20 relayed runners claimed to fit");
    }

    // MARK: - Freshness

    /// Freshness is the scanner's clock and nothing else.
    #[test]
    fn a_scan_older_than_the_window_is_refused() {
        assert!(still_fresh(Duration::from_secs(1)).is_ok());
        assert!(still_fresh(FRESHNESS).is_ok());
        assert!(matches!(
            still_fresh(FRESHNESS + Duration::from_secs(1)),
            Err(CeremonyError::Stale)
        ));
    }

    /// The new device's whole leg two: a reply that arrives after the window
    /// is refused even though everything in it is right, and a second reply is
    /// refused before freshness is even asked.
    #[test]
    fn a_reply_taken_after_the_window_is_refused_however_right_it_is() {
        let o = offer("Browser", "acct-1", KEY_A, None);
        let reply = encode_manifest(&manifest(&o, vec![a_runner()]));
        assert!(take_reply(&reply, &o, false, FRESHNESS).is_ok());
        assert_eq!(
            take_reply(&reply, &o, false, FRESHNESS + Duration::from_millis(1)),
            Err(CeremonyError::Stale)
        );
        assert_eq!(
            take_reply(&reply, &o, true, FRESHNESS * 10),
            Err(CeremonyError::AlreadyTaken)
        );
    }

    /// A timestamp inside the code buys nothing, because nothing reads it.
    ///
    /// The displaying device controls that number, so a code that claimed to
    /// have been minted a second ago would be believed forever. Decoding
    /// ignores it, and the only clock that governs is the one passed in.
    #[test]
    fn a_timestamp_inside_the_code_cannot_buy_freshness() {
        let mut value = serde_json::to_value(offer("iPhone", "acct_1", KEY_A, None)).unwrap();
        value["issued_at"] = serde_json::json!(4_102_444_800u64);
        value["expires_at"] = serde_json::json!(4_102_444_800u64);
        let claiming = value.to_string();

        let back = decode_offer(&claiming).expect("an unknown field is not a parse failure");
        assert_eq!(back.account, "acct_1");
        // Whatever the code says about itself, the scanner's own elapsed time is
        // what refuses it.
        assert!(still_fresh(FRESHNESS + Duration::from_secs(1)).is_err());
    }

    // MARK: - Codes

    /// Every refusal has a stable word, and no two share one.
    #[test]
    fn every_refusal_has_its_own_stable_code() {
        let all = [
            CeremonyError::Version(2),
            CeremonyError::Channel("canary".into()),
            CeremonyError::Malformed("whatever".into()),
            CeremonyError::WrongCeremony,
            CeremonyError::WrongAccount,
            CeremonyError::WrongTarget,
            CeremonyError::Stale,
            CeremonyError::AlreadyTaken,
            CeremonyError::TooLarge,
            CeremonyError::NoTunnel,
            CeremonyError::DirectoryUnreachable,
            CeremonyError::NotATeammate,
            CeremonyError::TeammateShell,
            CeremonyError::UnregisteredKey,
        ];
        let mut codes: Vec<&str> = all.iter().map(CeremonyError::code).collect();
        codes.sort_unstable();
        let count = codes.len();
        codes.dedup();
        assert_eq!(codes.len(), count, "two refusals share a code: {codes:?}");
        for code in codes {
            assert!(
                code.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{code} is not a machine-readable word"
            );
        }
    }

    /// ov-989: a phone's model rides in its offer for the approve list, and an offer without one (a
    /// Mac, or a build that doesn't say) reads as none and writes no key.
    #[test]
    fn an_offer_carries_the_model_a_phone_says_and_none_from_an_older_one() {
        let said = Offer { model: "iPhone 17 Pro".to_string(), ..offer("phone", "acct", KEY_A, None) };
        let back = decode_offer(&encode_offer(&said)).expect("round trip");
        assert_eq!(back.model, "iPhone 17 Pro");
        assert!(!encode_offer(&offer("phone", "acct", KEY_A, None)).contains("model"), "none is not written");
        let older = v_offer_json(u64::from(VERSION), "phone", "acct", KEY_A);
        assert_eq!(decode_offer(&older).expect("older").model, "");
    }
}

/// Device-signed teammate replies, pinned to live runner authority.
pub mod signed;
