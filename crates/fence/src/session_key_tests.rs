use super::*;
use crate::{BEGIN, END, Grant, parse, render, with_scope};

/// The P-256 generator as an `ecdsa-sha2-nistp256` key.
pub(crate) const P256: &str = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfU=";
const ED25519: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIi";
/// 2026-12-24 01:02:03 UTC.
const AT: i64 = 1_798_074_123;

fn passkey() -> &'static str {
    match crate::app_host() {
        "app.farcooler.com" => "sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNhLXNoYTItbmlzdHAyNTZAb3BlbnNzaC5jb20AAAAIbmlzdHAyNTYAAABBBGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfUAAAARYXBwLmZhcmNvb2xlci5jb20=",
        _ => "sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNhLXNoYTItbmlzdHAyNTZAb3BlbnNzaC5jb20AAAAIbmlzdHAyNTYAAABBBGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfUAAAAYYXBwLmNhbmFyeS5mYXJjb29sZXIuY29t",
    }
}

fn read(lines: &[&str]) -> Vec<Entry> {
    parse(&format!("{BEGIN}\n{}\n{END}\n", lines.join("\n"))).unwrap()
}

fn session() -> String {
    render_session_key(P256, "Chrome on Mac", "farcooler-1", Scope::Control, AT).unwrap()
}

#[test]
fn an_expiry_is_written_and_read_in_utc() {
    for (at, word) in [(0, "19700101000000Z"), (951_782_400, "20000229000000Z"), (AT, "20261224010203Z"), (253_402_300_799, "99991231235959Z")] {
        assert_eq!(expiry_word(at).as_deref(), Some(word));
        assert_eq!(parse_expiry(word), Some(at), "{word}");
    }
    assert_eq!(expiry_word(-1), None);
    assert_eq!(expiry_word(253_402_300_800), None);
}

/// No `Z` is the runner's own time zone, and a date that isn't one must not
/// become another.
#[test]
fn an_expiry_this_build_does_not_write_is_not_read() {
    for word in ["", "Z", "20261224010203", "20261224Z", "202612240102Z", "20260230000000Z", "20261301000000Z", "20261224250000Z", "20261224016000Z", "2026122401020zZ", "+0261224010203Z", "20261224010203ZZ"] {
        assert_eq!(parse_expiry(word), None, "{word:?}");
    }
}

#[test]
fn a_session_line_is_the_passkeys_line_with_an_expiry_and_its_own_name() {
    let line = session();
    assert!(line.starts_with("restrict,expiry-time=\"20261224010203Z\",command=\"~/.local/bin/"), "{line}");
    let entry = read(&[&line]).remove(0);
    assert_eq!((entry.client_id.as_str(), entry.scope, entry.shell_access), ("farcooler-1", Scope::Control, false));
    assert!(line.contains(&format!("--stdio --client farcooler-1 --scope control --session-key {}\" ecdsa-sha2-nistp256 ", &entry.fingerprint[7..])), "{line}");
    assert_eq!(session_key(&entry), Some(SessionKey { fingerprint: entry.fingerprint.clone(), expires_at: AT, held: None }));
    assert!(session_key(&entry).unwrap().expired(AT));
    assert!(!session_key(&entry).unwrap().expired(AT - 1));
}

/// Only P-256 gets a session line, and P-256 gets no other line: one with no
/// expiry would be a key that logs in without a touch for good.
#[test]
fn p256_is_a_session_key_and_nothing_else_is() {
    for key in [ED25519, passkey()] {
        assert_eq!(render_session_key(key, "b", "c", Scope::Control, AT), Err(Rejected::Algorithm));
    }
    assert_eq!(render(P256, "b", "c", Scope::Control, Grant::FarCooler), Err(Rejected::Algorithm));
    assert_eq!(render_session_key(P256, "b", "c", Scope::Unspecified, AT), Err(Rejected::Unscoped));
    assert_eq!(render_session_key(P256, "b", "a\"b", Scope::Read, AT), Err(Rejected::ClientId));
    assert_eq!(render_session_key(&format!("{P256}\n{ED25519}"), "b", "c", Scope::Read, AT), Err(Rejected::MultiLine));
}

/// A hand edit that lengthens what the line allows leaves it a session line
/// (never the device's own), and one nobody is served on.
#[test]
fn an_edited_session_line_is_still_one_and_is_not_usable() {
    let line = session();
    for edited in [
        line.replace("expiry-time=\"20261224010203Z\",", ""),
        line.replace("20261224010203Z", "20361224010203"),
        line.replace("restrict,", ""),
        line.replace("--session-key ", "--session-key x"),
    ] {
        assert_ne!(edited, line);
        let entry = read(&[&edited]).remove(0);
        assert!(is_session_key_line(&entry), "{edited}");
        assert_eq!(session_key(&entry), None, "{edited}");
        assert!(session_key_with_scope(&entry, Scope::Read).is_err());
    }
}

#[test]
fn a_session_key_lives_only_beside_its_passkey_and_until_it_expires() {
    let own = render(passkey(), "Chrome on Mac", "farcooler-1", Scope::Control, Grant::FarCooler).unwrap();
    let line = session();
    let entries = read(&[&own, &line]);
    assert!(!is_session_key_line(&entries[0]));
    let word = entries[1].fingerprint[7..].to_string();
    assert!(live_session_key(&entries, "farcooler-1", &word, AT - 1).is_some());
    assert_eq!(live_session_key(&entries, "farcooler-1", &word, AT), None, "expired");
    let written = AT - SESSION_KEY_LIFE_SECS;
    assert!(live_session_key(&entries, "farcooler-1", &word, written).is_some(), "the moment it was written");
    assert_eq!(live_session_key(&entries, "farcooler-1", &word, written - 24 * 60 * 60 - 1), None, "longer than any key is given");
    assert_eq!(live_session_key(&entries, "farcooler-2", &word, AT - 1), None, "another device's");
    assert_eq!(live_session_key(&entries, "farcooler-1", &entries[0].fingerprint[7..], AT - 1), None, "the passkey isn't a session key");
    assert_eq!(live_session_key(&entries[1..], "farcooler-1", &word, AT - 1), None, "the passkey's line is gone");
}

/// ov-2144: idle is counted from the last use, or from the enrollment when
/// that is later or there was none.
#[test]
fn a_session_key_is_idle_a_while_after_its_last_use() {
    let key = SessionKey { fingerprint: String::new(), expires_at: AT, held: None };
    let enrolled = AT - SESSION_KEY_LIFE_SECS;
    assert!(!key.idle(0, enrolled + SESSION_KEY_IDLE_SECS - 1));
    assert!(key.idle(0, enrolled + SESSION_KEY_IDLE_SECS));
    let used = enrolled + SESSION_KEY_IDLE_SECS;
    assert!(!key.idle(used, used + SESSION_KEY_IDLE_SECS - 1));
    assert!(key.idle(used, used + SESSION_KEY_IDLE_SECS));
    // A phone's kept key never is (ov-2167).
    let kept = SessionKey { held: Some(Held { platform: Platform::Ios, since: enrolled, phone: [1; 16] }), ..key };
    assert!(!kept.idle(0, enrolled + 1000 * SESSION_KEY_IDLE_SECS));
}

/// A demotion lowers a session line as it does the passkey's, and keeps its
/// expiry; the device's own `with_scope` never touches one.
#[test]
fn only_the_scope_word_changes_on_a_session_line() {
    let line = session();
    let entry = read(&[&line]).remove(0);
    assert_eq!(session_key_with_scope(&entry, Scope::Read).unwrap(), line.replace("--scope control", "--scope read"));
    assert!(with_scope(&entry, Scope::Read).is_err());
}

/// The inventory says what a session key may do and whose it is, so a
/// directory that never heard of the key can still place it; an edited line
/// is nobody's.
#[test]
fn the_inventory_names_the_passkey_a_session_key_stands_for() {
    let own = render(passkey(), "Chrome on Mac", "farcooler-1", Scope::Control, Grant::FarCooler).unwrap();
    let line = session();
    let of = |lines: &[&str]| crate::inventory_of(&format!("{BEGIN}\n{}\n{END}\n", lines.join("\n")), crate::AUTHORIZED_KEYS);
    // The session's line first: the passkey is found on a later one.
    let found = of(&[&line, &own]);
    assert_eq!((found.entries[0].scope, found.entries[0].session_for.as_ref()), ("control", Some(&found.entries[1].fingerprint)));
    assert_eq!((found.entries[1].scope, found.entries[1].session_for.as_ref()), ("control", None));
    assert_eq!(of(&[&line]).entries[0].session_for, None, "its passkey has no line");
    let edited = of(&[&line.replace("20261224", "20991224").replace("Z\"", "\""), &own]);
    assert_eq!((edited.entries[0].scope, edited.entries[0].session_for.as_ref()), ("other", None));
    assert_ne!(found.digest(), edited.digest());
}

/// A phone's kept key (ov-2167): the same line with no expiry, and the word
/// that says why. It never ends, goes with its passkey, and is demoted as any.
#[test]
fn a_phones_kept_key_has_no_end_and_everything_else_a_session_key_has() {
    let own = render(passkey(), "iPhone app", "farcooler-1", Scope::Control, Grant::FarCooler).unwrap();
    let held = Held { platform: Platform::Ios, since: AT, phone: [0xa1; 16] };
    let line = hold_session_key(&read(&[&session()])[0], Scope::Control, held).unwrap();
    let phone = "a1".repeat(16);
    let entries = read(&[&own, &line]);
    let entry = &entries[1];
    assert!(line.starts_with("restrict,command=\"~/.local/bin/"), "{line}");
    assert!(line.contains(&format!("--session-key {} --held ios:{AT}:{phone}\" ecdsa-sha2-nistp256 ", &entry.fingerprint[7..])), "{line}");
    let key = session_key(entry).unwrap();
    assert_eq!((key.held, key.since(), entry.label.as_str()), (Some(held), AT, read(&[&session()])[0].label.as_str()));
    let word = &entry.fingerprint[7..];
    for at in [0, AT, AT + 200 * 365 * 24 * 60 * 60] {
        assert!(live_session_key(&entries, "farcooler-1", word, at).is_some(), "{at}");
    }
    assert!(key.expires_at > AT + 99 * 365 * 24 * 60 * 60, "what an old client reads");
    assert_eq!(live_session_key(&entries[1..], "farcooler-1", word, AT), None, "the passkey's line is gone");
    assert_eq!(session_key_with_scope(entry, Scope::Read).unwrap(), line.replace("--scope control", "--scope read"));
    assert_eq!(session_key_point(entry).unwrap().len(), 65);

    for edited in [
        line.replace(" --held", ""),
        line.replace(&format!("ios:{AT}:{phone}"), ""),
        line.replace("ios:", "web:"),
        line.replace("ios:", "ios:+"),
        line.replace("ios:", "ios:-"),
        line.replace(&phone, &phone.to_uppercase()),
        line.replace(&phone, &phone[2..]),
        line.replace(&phone, &"é".repeat(16)),
        line.replace("restrict,", ""),
        line.replace("restrict,", "restrict,expiry-time=\"20261224010203Z\","),
        line.replace("--session-key ", "--session-key x"),
    ] {
        assert_ne!(edited, line);
        let entry = read(&[&edited]).remove(0);
        assert!(is_session_key_line(&entry), "{edited}");
        assert_eq!(session_key(&entry), None, "{edited}");
        assert!(hold_session_key(&entry, Scope::Control, held).is_err(), "{edited}");
    }
}
