//! A browser's session key (ov-1899): the line that lets one browser log in
//! for seven days with no passkey touch.
//!
//! A passkey costs a touch on every login, so after one the browser makes a
//! key of its own (a WebCrypto P-256 key the page can use and never read) and
//! the daemon writes a line for it here. That line is the passkey's own line
//! with another key, plus two things:
//!
//! - **`expiry-time="YYYYMMDDHHMMSSZ"`**, which sshd enforces: after it the
//!   key is refused as any unknown key is. Always UTC. The `Z` needs OpenSSH
//!   9.1, and without it sshd reads the runner's own time zone, so the daemon
//!   offers session keys only on 9.1 and newer.
//! - **`--session-key <fingerprint>`** in the forced command, so the daemon
//!   knows the login was this key's and not a touch. Only a touch may enroll
//!   a session key, and this flag is how the two are told apart.
//!
//! **It shares the passkey's client id.** The id is who the device is on this
//! runner, so a session key has exactly its passkey's person, access and cap,
//! and every revoke of the device takes its session keys in the same write.
//! An id of its own would read as a device nobody is bound to, which is the
//! owner's.
//!
//! **`ecdsa-sha2-nistp256` is admitted here and nowhere else.** `render`
//! still refuses it, so no line without an expiry can hold one, but for a
//! phone's kept key (ov-2167, [`Held`]).
//!
//! **A phone's kept key** has no `expiry-time`, and `--held
//! <platform>:<since>:<phone>` after its fingerprint: the runner saw proof
//! that the key is in the phone's secure hardware, so it lasts until its line
//! is taken out. A line with neither an expiry nor that word admits nobody.
//! The word is the runner's own note of what it checked, and proves nothing by
//! itself: whoever can edit the file can write it. A build from before it
//! reads such a line as an edited session key, and refuses it.

use farcooler_protocol::v1::Scope;
use ssh_key::{Algorithm, EcdsaCurve, PublicKey};

use super::{Entry, Rejected, comment_for, forced_command, forced_program, scope_word, split_options, usable_client_id};

/// How long a session key lasts, from the touch that enrolled it (the owner,
/// Dec 16). Never extended for a browser: a new touch enrolls a new key.
pub const SESSION_KEY_LIFE_SECS: i64 = 7 * 24 * 60 * 60;

/// How long a session key may go unused before the daemon refuses it
/// (ov-2144), counted from its last use or, never used, from its enrollment.
/// A copy of a browser's files opens the runner until its key ends, so a key
/// nobody uses shouldn't last the whole seven days. The owner chose three
/// (Dec 24), and this is the one place to change it. sshd knows nothing of it.
pub const SESSION_KEY_IDLE_SECS: i64 = 3 * 24 * 60 * 60;

/// The end a kept key is given where a number is wanted, a hundred years on
/// from when it was kept: a client from before ov-2167 reads one as a key with
/// a long time left, and not as one that has ended.
const HELD_SECS: i64 = 36_500 * 24 * 60 * 60;

/// The forced command's flag.
const FLAG: &str = "--session-key";

/// The flag of a phone's kept key.
const HELD_FLAG: &str = "--held";

/// The secure hardware a kept key was proven to be in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Ios,
    Android,
}

impl Platform {
    pub fn word(self) -> &'static str {
        match self {
            Platform::Ios => "ios",
            Platform::Android => "android",
        }
    }

    fn from_word(word: &str) -> Option<Platform> {
        [Platform::Ios, Platform::Android].into_iter().find(|p| p.word() == word)
    }
}

/// What a phone's kept key says of itself (ov-2167).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Held {
    pub platform: Platform,
    /// When it was kept, in seconds since the epoch.
    pub since: i64,
    /// Which phone: the same bytes for each of its keys under one account.
    pub phone: [u8; 16],
}

impl Held {
    /// The phone's id as the line and the wire write it: 32 hex digits.
    pub fn phone_word(&self) -> String {
        self.phone.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn word(&self) -> String {
        format!("{}:{}:{}", self.platform.word(), self.since, self.phone_word())
    }

    /// Loose: `session_key` writes the line again and compares.
    fn from_word(word: &str) -> Option<Held> {
        let mut parts = word.split(':');
        let (platform, since, phone) = (Platform::from_word(parts.next()?)?, parts.next()?.parse().ok()?, parts.next()?);
        if !(0..=i64::MAX - HELD_SECS).contains(&since) || phone.len() != 32 || !phone.is_ascii() {
            return None;
        }
        let mut id = [0; 16];
        for (at, byte) in id.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&phone[at * 2..at * 2 + 2], 16).ok()?;
        }
        Some(Held { platform, since, phone: id })
    }
}

/// When a line's key ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum End {
    At(i64),
    Held(Held),
}

/// What a session key's line says about itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionKey {
    /// `SHA256:…` of the key on the line.
    pub fingerprint: String,
    /// When sshd stops taking it, in seconds since the epoch. For a kept key,
    /// which it never does, a hundred years after it was kept.
    pub expires_at: i64,
    /// Set for a phone's kept key (ov-2167), which ends only by its line going.
    pub held: Option<Held>,
}

impl SessionKey {
    pub fn expired(&self, now_secs: i64) -> bool {
        self.held.is_none() && self.expires_at <= now_secs
    }

    /// When it was enrolled, or kept, in seconds since the epoch.
    pub fn since(&self) -> i64 {
        self.held.map_or(self.expires_at - SESSION_KEY_LIFE_SECS, |h| h.since)
    }

    /// Whether it has gone unused for [`SESSION_KEY_IDLE_SECS`]. `last_used`
    /// is when it was last seen in use, in seconds, or 0 for never. A phone's
    /// kept key never has (ov-2167): it can't be copied off the phone.
    pub fn idle(&self, last_used: i64, now_secs: i64) -> bool {
        self.held.is_none() && now_secs - last_used.max(self.since()) >= SESSION_KEY_IDLE_SECS
    }
}

/// The line for a browser's session key: `received`, at `scope`, under the
/// passkey's `client_id`, until `expires_at`.
///
/// Rebuilt from the decoded key, never the bytes that arrived, as `render` is.
pub fn render_session_key(received: &str, label: &str, client_id: &str, scope: Scope, expires_at: i64) -> Result<String, Rejected> {
    if received.contains(['\r', '\n']) {
        return Err(Rejected::MultiLine);
    }
    if !usable_client_id(client_id) || client_id == "-" {
        return Err(Rejected::ClientId);
    }
    if matches!(scope, Scope::Unspecified) {
        return Err(Rejected::Unscoped);
    }
    let parsed = PublicKey::from_openssh(received).map_err(|e| {
        tracing::debug!(error = %e, "a received session key did not parse");
        Rejected::Unparseable
    })?;
    if !is_p256(&parsed) {
        return Err(Rejected::Algorithm);
    }
    let fingerprint = parsed.fingerprint(ssh_key::HashAlg::Sha256).to_string();
    line(&parsed, &comment_for(label, &fingerprint), client_id, scope, End::At(expires_at))
}

/// `entry`'s line as a phone's kept key at `scope` (ov-2167): the same key and
/// label, with no expiry. Only a line [`session_key`] reads can become one.
/// That the key is in the hardware `held` names is the caller's to have checked.
pub fn hold_session_key(entry: &Entry, scope: Scope, held: Held) -> Result<String, Rejected> {
    session_key(entry).ok_or(Rejected::Unparseable)?;
    relined(entry, scope, End::Held(held))
}

fn line(key: &PublicKey, comment: &str, client_id: &str, scope: Scope, end: End) -> Result<String, Rejected> {
    let fingerprint = key.fingerprint(ssh_key::HashAlg::Sha256).to_string();
    let options = options(client_id, scope, &fingerprint, end).ok_or(Rejected::Unparseable)?;
    let body = PublicKey::new(key.key_data().clone(), comment.to_string()).to_openssh().map_err(|e| {
        tracing::debug!(error = %e, "a parsed session key could not be re-encoded");
        Rejected::Unparseable
    })?;
    let line = format!("{options} {body}");
    debug_assert!(!line.contains(['\r', '\n']));
    Ok(line)
}

fn is_p256(key: &PublicKey) -> bool {
    key.algorithm() == Algorithm::Ecdsa { curve: EcdsaCurve::NistP256 }
}

/// The options field, spelled once for writing and for reading back.
fn options(client_id: &str, scope: Scope, fingerprint: &str, end: End) -> Option<String> {
    let (expiry, held) = match end {
        End::At(at) => (format!("expiry-time=\"{}\",", expiry_word(at)?), String::new()),
        End::Held(held) => (String::new(), format!(" {HELD_FLAG} {}", held.word())),
    };
    Some(format!(
        "restrict,{expiry}command=\"{} --client {client_id} --scope {} {FLAG} {}{held}\"",
        forced_program(),
        scope_word(scope),
        bare(fingerprint)?,
    ))
}

/// The 43 characters after `SHA256:`.
fn bare(fingerprint: &str) -> Option<&str> {
    fingerprint.strip_prefix("SHA256:").filter(|f| f.len() == 43)
}

/// Whether `entry` is meant as a session key's line: its forced command has
/// the flag, whatever else was done to it by hand. Such a line is never a
/// device's own line. [`session_key`] says whether it may be used.
pub fn is_session_key_line(entry: &Entry) -> bool {
    !entry.client_id.is_empty()
        && split_options(&entry.line)
            .and_then(|(options, _)| forced_command(options))
            .is_some_and(|command| command.split_whitespace().any(|word| word == FLAG))
}

/// The session key on `entry`'s line, if the line is byte for byte one this
/// build writes: the expiry or the held word, the restrictions and the key the
/// flag names. A line somebody edited, one with its expiry taken off included,
/// is `None`, and the daemon serves nobody on it.
pub fn session_key(entry: &Entry) -> Option<SessionKey> {
    if !is_session_key_line(entry) || matches!(entry.scope, Scope::Unspecified) {
        return None;
    }
    let (had, rest) = split_options(&entry.line)?;
    let end = match quoted(had, "expiry-time=\"") {
        Some(word) => End::At(parse_expiry(word)?),
        None => {
            let command = forced_command(had)?;
            End::Held(Held::from_word(command.split_whitespace().skip_while(|w| *w != HELD_FLAG).nth(1)?)?)
        }
    };
    if !is_p256(&PublicKey::from_openssh(rest).ok()?) {
        return None;
    }
    let ours = options(&entry.client_id, entry.scope, &entry.fingerprint, end)?;
    let (expires_at, held) = match end {
        End::At(at) => (at, None),
        End::Held(held) => (held.since + HELD_SECS, Some(held)),
    };
    (had == ours).then(|| SessionKey { fingerprint: entry.fingerprint.clone(), expires_at, held })
}

/// Which of this device's session keys a forced command's `--session-key`
/// word names, live at `now_secs`, with the passkey's line still there.
/// `None` refuses the session: the line is gone, edited or expired, or the
/// passkey it stands for was removed. One good for longer than this build
/// ever writes is refused too: somebody else wrote it. A day is allowed for a
/// clock set back since.
pub fn live_session_key(entries: &[Entry], client_id: &str, word: &str, now_secs: i64) -> Option<SessionKey> {
    let passkey = entries.iter().any(|e| e.client_id == client_id && super::passkey_point(e).is_some());
    if !passkey {
        return None;
    }
    entries
        .iter()
        .filter(|e| e.client_id == client_id)
        .filter_map(session_key)
        .find(|key| bare(&key.fingerprint) == Some(word) && !key.expired(now_secs) && (key.held.is_some() || key.expires_at <= now_secs + SESSION_KEY_LIFE_SECS + 24 * 60 * 60))
}

/// The point of the key on a session key's line: 65 bytes, uncompressed.
pub fn session_key_point(entry: &Entry) -> Option<Vec<u8>> {
    session_key(entry)?;
    let (_, rest) = split_options(&entry.line)?;
    Some(PublicKey::from_openssh(rest).ok()?.key_data().ecdsa()?.as_sec1_bytes().to_vec())
}

/// A session key's line with its scope word changed, and nothing else: what
/// `with_scope` is for a device's own line. The expiry, or that it has none,
/// stays as it was.
pub fn session_key_with_scope(entry: &Entry, scope: Scope) -> Result<String, Rejected> {
    if matches!(scope, Scope::Unspecified) {
        return Err(Rejected::Unscoped);
    }
    let key = session_key(entry).ok_or(Rejected::Unparseable)?;
    relined(entry, scope, key.held.map_or(End::At(key.expires_at), End::Held))
}

fn relined(entry: &Entry, scope: Scope, end: End) -> Result<String, Rejected> {
    if matches!(scope, Scope::Unspecified) {
        return Err(Rejected::Unscoped);
    }
    let (_, rest) = split_options(&entry.line).ok_or(Rejected::Unparseable)?;
    let parsed = PublicKey::from_openssh(rest).map_err(|_| Rejected::Unparseable)?;
    line(&parsed, parsed.comment().as_ref(), &entry.client_id, scope, end)
}

/// `name"…"` out of an options field.
fn quoted<'a>(options: &'a str, name: &str) -> Option<&'a str> {
    let at = options.match_indices(name).map(|(at, _)| at).find(|at| *at == 0 || options.as_bytes()[at - 1] == b',')?;
    options[at + name.len()..].split_once('"').map(|(value, _)| value)
}

/// `YYYYMMDDHHMMSSZ`, as sshd's `expiry-time` takes it. `None` outside the
/// years 1970 to 9999, which no clock here should say.
pub fn expiry_word(at: i64) -> Option<String> {
    if at < 0 {
        return None;
    }
    let (days, secs) = (at / 86_400, at % 86_400);
    let (y, m, d) = civil(days);
    (y <= 9999).then(|| format!("{y:04}{m:02}{d:02}{:02}{:02}{:02}Z", secs / 3600, secs / 60 % 60, secs % 60))
}

/// The time an `expiry-time` this build writes names. Strict: 14 digits and
/// `Z`, a real date and time. sshd takes other shapes, in the runner's own
/// time zone; none is ours, so none is read here.
pub fn parse_expiry(word: &str) -> Option<i64> {
    let digits = word.strip_suffix('Z')?;
    if digits.len() != 14 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let part = |from: usize, to: usize| digits[from..to].parse::<i64>().ok();
    let (y, m, d) = (part(0, 4)?, part(4, 6)?, part(6, 8)?);
    let (hour, minute, second) = (part(8, 10)?, part(10, 12)?, part(12, 14)?);
    if y < 1970 || !(1..=12).contains(&m) || !(1..=31).contains(&d) || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let days = days_from_civil(y, m, d);
    // The 31st of a month without one comes back as another date.
    (civil(days) == (y, m, d)).then_some(days * 86_400 + hour * 3600 + minute * 60 + second)
}

/// Days since 1970-01-01 as a Gregorian date, counted in 400-year eras that
/// start on March 1, so a leap day is a year's last.
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let (era, doe) = (z.div_euclid(146_097), z.rem_euclid(146_097));
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, doy - (153 * mp + 2) / 5 + 1)
}

/// The other way round.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - i64::from(m <= 2);
    let (era, yoe) = (y.div_euclid(400), y.rem_euclid(400));
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

#[cfg(test)]
#[path = "session_key_tests.rs"]
mod tests;
