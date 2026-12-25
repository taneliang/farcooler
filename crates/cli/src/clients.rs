//! `farcooler client` — which devices may log in to this runner.
//!
//! The Mac's half of device onboarding. A phone reaches `client.list`,
//! `client.enroll` and `client.revoke` through `Session`; a Mac reaches them through here, and the split is
//! not duplication for its own sake. The CLI runs real `ssh`, so it inherits the
//! agent, the passphrase prompt, `ProxyJump` and everything else a person has
//! already set up — and a phone has no `ssh` at all.
//!
//! **This module owns no rule about what may be written into `authorized_keys`.**
//! The daemon owns all of them, over `crates/fence/src/lib.rs`, and that is
//! why `--shell-access --scope control` is sent rather than refused here: a rule
//! copied into a second place is a rule that drifts from the file that decides.
//! The one judgement made here is the scope WORD, and even that is made with the
//! daemon's own `fence::scope_from_word` rather than a second table.

use clap::Subcommand;
use farcooler_protocol::v1::{self as pb, request, result};

use crate::{Fallible, connect_to, expect_value, req, truncate, with};

#[derive(Subcommand)]
pub enum ClientCmd {
    /// Every key in this runner's `authorized_keys`, Far Cooler's and otherwise.
    List,
    /// Add a device's key to this runner's `authorized_keys`.
    ///
    /// One call writes ONE line. A Mac is TWO calls under one client id — the
    /// restricted line Far Cooler drives, then `--shell-access` for the plain one
    /// Zed, git and Terminal need. They no longer have to be sequential:
    /// `fence::update` holds the lock across the read, so two landing together
    /// cannot lose each other's key.
    Enroll {
        /// One OpenSSH public key line, as the device generated it. Nothing of it
        /// survives into the file except the key material, re-encoded.
        #[arg(long)]
        key: String,
        /// A name for people. The comment written to the file is derived from it
        /// and suffixed with the fingerprint, never used as it arrived.
        #[arg(long)]
        label: String,
        /// The device this line names. A Mac sends the SAME id for both its keys,
        /// which is what lets one `client revoke` remove both.
        #[arg(long)]
        client_id: String,
        /// read, control, or host_admin.
        ///
        /// No default, on purpose. A key with no scope at all already means
        /// host_admin to sshd, so a default here would turn a flag somebody
        /// forgot into the whole runner.
        #[arg(long)]
        scope: String,
        /// Ask for the PLAIN line: an ordinary SSH key with a shell behind it.
        ///
        /// This is the key Zed, git and Terminal use, and the restricted line
        /// cannot be it — a forced command means sshd runs that program and only
        /// that program. A flag with no value so that its ABSENCE is the
        /// restricted line, which is what every caller written before this asked
        /// for. The daemon refuses it beside any scope but host_admin.
        #[arg(long)]
        shell_access: bool,
        /// The device is a teammate's, bound to them by the `member add` that
        /// follows. Until then the runner treats it as nobody's: refused every
        /// call, and never the owner's (ov-828). The Mac's Add Teammate passes it.
        #[arg(long)]
        for_teammate: bool,
        /// The device's model as it said at pairing, such as `iPhone 17 Pro`, shown beside its name
        /// when the owner approves it (ov-989). What the device claims; the runner doesn't check it.
        #[arg(long)]
        model: Option<String>,
    },
    /// Remove a device's keys and close the sessions they were holding.
    ///
    /// EVERY line under that client id, which for a Mac is both of its keys, in
    /// one write — so this takes that Mac's ssh, git and Zed access to this
    /// runner away too, not only its Far Cooler access.
    Revoke {
        /// The device, as `client list` reports it.
        client_id: String,
        /// Also revoke every device this one added, and those they added,
        /// in the same write (ov-838). Without it, the devices it added
        /// stay, and are named after the revoke.
        #[arg(long)]
        with_added: bool,
    },
    /// End one browser's session key at once (ov-1944), leaving its passkey.
    ///
    /// `client list` shows each key under its device with its fingerprint. The
    /// runner refuses the key on its next connection and closes the ones it
    /// logged in. The browser asks for its passkey again.
    RevokeKey {
        /// The browser's device, as `client list` reports it.
        client_id: String,
        /// The session key, as `client list` prints it (`SHA256:…`).
        fingerprint: String,
    },
    /// The devices an app installed, told apart from web devices (ov-1573).
    ///
    /// A runner's `authorized_keys` records no device kind. What it does record
    /// is the key: a browser holds a passkey (an `sk-ecdsa` key), and every
    /// other line Far Cooler wrote is an ed25519 key a phone or Mac app made.
    /// So "app device" here means a line of Far Cooler's that holds no
    /// passkey; a foreign line is never one. Without `--revoke` this only
    /// lists them. With it, it names each device, asks, and removes them with
    /// `client revoke`, refusing when no web device would be left.
    Apps {
        /// Remove the listed devices, after naming each and asking.
        #[arg(long)]
        revoke: bool,
        /// With `--revoke`: don't ask. Each device is still named.
        #[arg(long, requires = "revoke")]
        yes: bool,
    },
}

pub async fn client(runner: Option<&str>, cmd: ClientCmd, json: bool) -> Fallible {
    // The whole request assembled BEFORE the connection, the shape `layout` uses:
    // one call, and every judgement this module makes happens where it costs
    // nothing. A scope word this build does not have is then refused without an
    // ssh round trip, and the answer to a typo is these three words rather than
    // whatever the far end says about an enum it was handed.
    let outbound = match &cmd {
        ClientCmd::List | ClientCmd::Apps { .. } => req("client.list"),
        ClientCmd::Enroll { key, label, client_id, scope, shell_access, for_teammate, model } => with(
            req("client.enroll"),
            request::Payload::ClientEnroll(pb::ClientEnroll {
                public_key: key.clone(),
                label: label.clone(),
                client_id: client_id.clone(),
                scope: parse_scope(scope)? as i32,
                shell_access: *shell_access,
                for_teammate: *for_teammate,
                step_up_key: None,
                teammate: None,
                model: model.clone().unwrap_or_default(),
            }),
        ),
        ClientCmd::Revoke { client_id, with_added } => with(
            req("client.revoke"),
            request::Payload::ClientRevoke(pb::ClientRevoke { client_id: client_id.clone(), with_added: *with_added }),
        ),
        ClientCmd::RevokeKey { client_id, fingerprint } => with(
            req("client.revoke_session"),
            request::Payload::ClientRevokeSession(pb::ClientRevokeSession { client_id: client_id.clone(), fingerprint: fingerprint.clone() }),
        ),
    };

    let mut link = connect_to(runner).await?;
    // Asked before the call rather than after it fails. A runner too old to serve
    // any of the three would answer "unknown method", which is true and tells a
    // person nothing about what to do — and by then a ceremony has already had
    // somebody scan a code. The list arrives in the handshake, so asking is free.
    if !link.daemon_capabilities().iter().any(|c| c == farcooler_protocol::capability::ENROLLMENT) {
        return Err("that runner's Far Cooler is too old to manage device keys; update it".into());
    }
    if matches!(cmd, ClientCmd::RevokeKey { .. }) && !link.daemon_capabilities().iter().any(|c| c == farcooler_protocol::capability::SESSION_KEYS) {
        return Err("that runner's Far Cooler doesn't offer session keys; update it".into());
    }
    let r = link.call(outbound).await?;

    match cmd {
        ClientCmd::List => {
            let result::Value::ClientList(list) = expect_value(r.value)? else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };
            if json {
                println!("{}", clients_json(&list.items));
                return Ok(());
            }
            if list.items.is_empty() {
                println!("no keys in this runner's authorized_keys");
                return Ok(());
            }
            for c in &list.items {
                print_client(c);
            }
        }

        ClientCmd::Enroll { .. } => {
            let result::Value::ClientEnroll(outcome) = expect_value(r.value)? else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };
            if json {
                println!(
                    "{}",
                    serde_json::json!({
                        "client": outcome.client.as_ref().map(client_json),
                        // Its own field rather than an error, in the same shape
                        // the phones' FFI answers with — see `enroll_client` in
                        // `crates/client/src/session.rs`. One decoder, two
                        // transports.
                        "alreadyEnrolled": outcome.already_enrolled,
                    })
                );
                return Ok(());
            }
            // Whatever the file says, which when `already_enrolled` is set is the
            // grant the device HAS rather than the one that was asked for.
            let what = outcome.client.as_ref().map(describe).unwrap_or_else(|| "this key".into());
            if outcome.already_enrolled {
                // Exit 0, and this is the whole point of saying it out loud: it
                // is the ordinary outcome of enrolling a Mac on itself, whose own
                // shell key is usually already in that file, and of a ceremony
                // offered a runner the device can already reach. Treating it as a
                // failure would send somebody looking for a problem that is not
                // there.
                println!("already enrolled · {what} · nothing was written");
            } else {
                println!("enrolled {what}");
            }
        }

        ClientCmd::Apps { revoke, yes } => {
            let result::Value::ClientList(list) = expect_value(r.value)? else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };
            let apps = app_devices(&list.items);
            if !revoke {
                if json {
                    let named: Vec<_> = apps.iter().map(|d| serde_json::json!({ "clientId": d.client_id, "label": d.label, "lines": d.lines })).collect();
                    println!("{}", serde_json::json!({ "apps": named, "webDevices": web_device_count(&list.items) }));
                } else if apps.is_empty() {
                    println!("no app devices on this runner");
                } else {
                    for d in &apps {
                        println!("{}", describe_app(d));
                    }
                }
                return Ok(());
            }
            let apps = plan_app_revoke(&list.items)?;
            if apps.is_empty() {
                println!("no app devices on this runner; nothing to revoke");
                return Ok(());
            }
            println!("This removes {} app device{} from this runner:", apps.len(), if apps.len() == 1 { "" } else { "s" });
            for d in &apps {
                println!("  {}", describe_app(d));
            }
            println!("{} web device{} stay.", web_device_count(&list.items), if web_device_count(&list.items) == 1 { "" } else { "s" });
            if !yes && !confirmed()? {
                println!("nothing was changed");
                return Ok(());
            }
            for d in &apps {
                let reply = link
                    .call(with(
                        req("client.revoke"),
                        request::Payload::ClientRevoke(pb::ClientRevoke { client_id: d.client_id.clone(), with_added: false }),
                    ))
                    .await?;
                expect_value(reply.value)?;
                println!("revoked {} ({})", d.label, d.client_id);
            }
            println!("Any shell those devices already had open stays open. Audit the runner.");
        }

        ClientCmd::RevokeKey { client_id, fingerprint } => {
            let result::Value::ClientList(list) = expect_value(r.value)? else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };
            if json {
                println!("{}", clients_json(&list.items));
                return Ok(());
            }
            println!("revoked session key {fingerprint} of {client_id}; that browser asks for its passkey again");
        }

        ClientCmd::Revoke { client_id, .. } => {
            // What is LEFT, read back out of the file by the daemon after writing
            // it: what `authorized_keys` now says is the only claim worth making
            // about who may log in.
            let result::Value::ClientList(list) = expect_value(r.value)? else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };
            if json {
                println!("{}", clients_json(&list.items));
                return Ok(());
            }
            println!(
                "revoked {client_id} · {} key{} left",
                list.items.len(),
                if list.items.len() == 1 { "" } else { "s" }
            );
            // What it added is still enrolled unless `--with-added` took it
            // (ov-838): named, so a lost phone's browser isn't forgotten.
            let added = added_under(&list.items, &client_id);
            if !added.is_empty() {
                println!(
                    "{client_id} added {}, still enrolled. To revoke {} too: farcooler client revoke {client_id} --with-added",
                    added.join(", "),
                    if added.len() == 1 { "it" } else { "them" }
                );
            }
            // Said every time, because it is the part a person acts on and the
            // one thing a revocation cannot do. sshd reads `authorized_keys` at
            // authentication and never again: the line is gone for the next login
            // and does nothing to a session the device already holds — and a shell
            // that is still open can put both lines back.
            println!("Any shell that device already had open stays open. Audit the runner.");
        }
    }
    Ok(())
}

/// One device an app installed: every line of Far Cooler's under one client id
/// that holds no passkey.
#[derive(Debug, PartialEq)]
struct AppDevice {
    client_id: String,
    label: String,
    /// One for a phone, two for a Mac (its Far Cooler key and its shell key).
    lines: usize,
}

/// Far Cooler's lines that are not a browser's passkey, grouped by device.
/// Foreign lines name no device and are never listed.
fn app_devices(items: &[pb::EnrolledClient]) -> Vec<AppDevice> {
    let mut out: Vec<AppDevice> = Vec::new();
    for c in items.iter().filter(|c| !c.foreign && !c.passkey && !c.client_id.is_empty()) {
        match out.iter_mut().find(|d| d.client_id == c.client_id) {
            Some(d) => {
                d.lines += 1;
                if d.label.is_empty() {
                    d.label = c.label.clone();
                }
            }
            None => out.push(AppDevice { client_id: c.client_id.clone(), label: c.label.clone(), lines: 1 }),
        }
    }
    // A device with a passkey line is a web device, whatever else it holds.
    out.retain(|d| !items.iter().any(|c| c.passkey && c.client_id == d.client_id));
    out
}

fn web_device_count(items: &[pb::EnrolledClient]) -> usize {
    let mut ids: Vec<&str> = items.iter().filter(|c| c.passkey && !c.foreign).map(|c| c.client_id.as_str()).collect();
    ids.sort_unstable();
    ids.dedup();
    ids.len()
}

/// The app devices to revoke, or why not. Refuses when no web device is
/// enrolled: removing the apps would leave this runner with no way in but a
/// shell on the runner itself.
fn plan_app_revoke(items: &[pb::EnrolledClient]) -> Result<Vec<AppDevice>, Box<dyn std::error::Error>> {
    let apps = app_devices(items);
    if !apps.is_empty() && web_device_count(items) == 0 {
        return Err("no web device is enrolled on this runner, so revoking its app devices would leave nothing to sign in with. Add a browser first.".into());
    }
    Ok(apps)
}

fn describe_app(d: &AppDevice) -> String {
    let label = if d.label.is_empty() { "(no name)" } else { &d.label };
    let keys = if d.lines == 1 { "1 key".to_string() } else { format!("{} keys, shell access included", d.lines) };
    format!("{label} · {} · {keys}", d.client_id)
}

fn confirmed() -> Result<bool, Box<dyn std::error::Error>> {
    use std::io::{BufRead, Write};
    print!("Remove them? [y/N] ");
    std::io::stdout().flush()?;
    let mut answer = String::new();
    std::io::stdin().lock().read_line(&mut answer)?;
    Ok(matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes"))
}

/// The devices in `items` that `root` added, and those they added, by
/// `added_by`: each once, sorted.
fn added_under(items: &[pb::EnrolledClient], root: &str) -> Vec<String> {
    let rows: Vec<(String, String)> = items
        .iter()
        .filter(|c| !c.client_id.is_empty() && !c.added_by.is_empty())
        .map(|c| (c.client_id.clone(), c.added_by.clone()))
        .collect();
    farcooler_store::device_added_by::added_under(&rows, root)
}

/// A scope word, refused rather than resolved.
///
/// `fence::scope_from_word` is the daemon's own parser and the one that will read
/// the line back out of the file, so this cannot come to accept a word the runner
/// does not — and cannot round a misspelling UP to host_admin, which is what an
/// unscoped line already means to sshd and therefore what a default here would
/// hand out by accident.
fn parse_scope(word: &str) -> Result<pb::Scope, Box<dyn std::error::Error>> {
    farcooler_fence::scope_from_word(word).ok_or_else(|| {
        format!("unknown scope \"{word}\"; a device is enrolled at read, control or host_admin")
            .into()
    })
}

/// Enrolled devices, in the shape three apps already decode.
///
/// The same keys `enrolled_json` produces for the phones in
/// `crates/client/src/session.rs`, deliberately: the Mac drives runners through
/// this CLI rather than through that FFI, and two spellings of one answer is one
/// of them being wrong the day a field is added.
fn clients_json(items: &[pb::EnrolledClient]) -> serde_json::Value {
    serde_json::json!({ "clients": items.iter().map(client_json).collect::<Vec<_>>() })
}

fn client_json(c: &pb::EnrolledClient) -> serde_json::Value {
    serde_json::json!({
        "clientId": c.client_id,
        "fingerprint": c.fingerprint,
        "label": c.label,
        "scope": scope_label(c.scope),
        // Which local account's `authorized_keys` this line was read from.
        // Nothing in the line names it — the file's location does — so this is
        // the daemon's answer and cannot be derived here.
        "account": c.account,
        // 0 for unknown, which is the ordinary answer: `authorized_keys` records
        // no time, so only the reply to an enrollment that just happened has one.
        "enrolledAt": c.enrolled_at,
        // Far Cooler did not write this line. Reported so a person can see it is
        // there, and never touched.
        "foreign": c.foreign,
        // The device's PLAIN line, and the ONLY thing that tells the two rows of
        // a Mac apart: both carry the same client id and both are ours. Without
        // it a client draws one of them twice, and the removal copy's promise —
        // that this takes the Mac's ssh, git and Zed access away too — lands on
        // whichever row happened to sort first.
        "shellAccess": c.shell_access,
        // The device that added this one, empty for the runner's own socket
        // and for a line from before runners kept it (ov-838).
        "addedBy": c.added_by,
        // A browser's passkey line, so a web device (ov-1573).
        "passkey": c.passkey,
        // The session keys that browser logs in with between touches (ov-1899).
        "sessionKeys": c.session_keys.iter().map(|k| serde_json::json!({ "fingerprint": k.fingerprint, "expiresAt": k.expires_at, "label": k.label, "createdAt": k.created_at, "lastUsedAt": k.last_used_at, "heldBy": k.held_by, "phone": k.phone })).collect::<Vec<_>>(),
    })
}

/// One device, over two lines.
///
/// Two rather than one because everything identifying is long: a client id is a
/// UUID and a fingerprint is fifty characters, and a single row carrying both
/// wraps in any terminal anybody actually has. The handles come first — the
/// client id is what `client revoke` takes — and the fingerprint sits under them,
/// which is the only identity a foreign line has at all.
fn print_client(c: &pb::EnrolledClient) {
    println!(
        "{:22}  {:10}  {:11}  {}",
        truncate(if c.label.is_empty() { "(no name)" } else { &c.label }, 22),
        grant_label(c),
        scope_label(c.scope),
        if c.client_id.is_empty() { "-" } else { &c.client_id },
    );
    println!("  {}  {}", c.fingerprint, c.account);
    for key in &c.session_keys {
        let now = now_ms();
        println!(
            "  {} {}, created {}, last used {}, {}",
            if key.held_by.is_empty() { "session key" } else { "phone's key" },
            key.fingerprint,
            ago(key.created_at, now),
            ago(key.last_used_at, now),
            // A phone's kept key (ov-2167) has no end: its `expires_at` is for older clients.
            if key.held_by.is_empty() { time_left(key.expires_at, now) } else { "lasts until you revoke it".into() }
        );
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// How long since `at` (ms; 0 is none noted), in the largest whole unit.
fn ago(at: i64, now: i64) -> String {
    let minutes = (now - at).max(0) / 60_000;
    let (n, unit) = match minutes {
        _ if at <= 0 => return "never".into(),
        0 => return "just now".into(),
        1..=59 => (minutes, "minute"),
        60..=1439 => (minutes / 60, "hour"),
        _ => (minutes / 1440, "day"),
    };
    format!("{n} {unit}{} ago", if n == 1 { "" } else { "s" })
}

/// How long a browser's session key has, in the largest whole unit.
fn time_left(expires_at: i64, now: i64) -> String {
    let minutes = (expires_at - now).max(0) / 60_000;
    let (n, unit) = match minutes {
        0 => return "expires within a minute".into(),
        1..=59 => (minutes, "minute"),
        60..=1439 => (minutes / 60, "hour"),
        _ => (minutes / 1440, "day"),
    };
    format!("expires in {n} {unit}{}", if n == 1 { "" } else { "s" })
}

/// What kind of line this is, which is the fact a person needs first.
fn grant_label(c: &pb::EnrolledClient) -> &'static str {
    if c.foreign {
        // Named rather than left as a blank column. "Somebody added this by hand"
        // is the most important thing about a row in this file, and Far Cooler
        // will not touch it — including to revoke it.
        "FOREIGN"
    } else if c.shell_access {
        "shell"
    } else {
        "farcooler"
    }
}

/// One enrolled line, in a sentence.
fn describe(c: &pb::EnrolledClient) -> String {
    let label = if c.label.is_empty() { "this key" } else { &c.label };
    if c.shell_access {
        // Spelled out rather than called "shell": what this line grants is a
        // login, and the three things somebody wanted it for are the reason they
        // are reading this.
        format!("{label} · shell access (ssh, git and Zed)")
    } else {
        format!("{label} · {} · Far Cooler only", scope_label(c.scope))
    }
}

/// A scope as `authorized_keys` spells it.
///
/// `unspecified` is reported as itself rather than rounded to anything: it is what
/// a foreign line grants, and what a line of ours whose scope word this build does
/// not have grants — which is nothing, because the daemon serving it refuses the
/// word too. Deliberately NOT `fence::scope_word`, which rounds an absent scope UP
/// to host_admin. That asymmetry is right in the writer, where an unrestricted line
/// is what sshd already sees, and wrong here, where it would tell a person a device
/// has access it does not have. `scope_label` in `crates/client/src/session.rs`
/// makes the same choice for the phones.
fn scope_label(scope: i32) -> &'static str {
    match pb::Scope::try_from(scope) {
        Ok(pb::Scope::Read) => "read",
        Ok(pb::Scope::Control) => "control",
        Ok(pb::Scope::HostAdmin) => "host_admin",
        _ => "unspecified",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(client_id: &str, shell_access: bool, foreign: bool, scope: pb::Scope) -> pb::EnrolledClient {
        pb::EnrolledClient {
            client_id: client_id.to_string(),
            fingerprint: "SHA256:1YyJhFq0y2s9v1s0kQ4c1kFq0y2s9v1s0kQ4c1kFq0y".to_string(),
            label: "MacBook Air".to_string(),
            scope: scope as i32,
            account: "you".to_string(),
            enrolled_at: 0,
            foreign,
            shell_access,
            added_by: String::new(),
            passkey: false,
            session_keys: Vec::new(),
            last_used_at: 0,
        }
    }

    #[test]
    fn a_session_key_says_how_long_ago() {
        const MINUTE: i64 = 60_000;
        assert_eq!(ago(0, 5 * MINUTE), "never");
        assert_eq!(ago(5 * MINUTE, 5 * MINUTE), "just now");
        assert_eq!(ago(MINUTE, 3 * MINUTE), "2 minutes ago");
        assert_eq!(ago(MINUTE, 121 * MINUTE), "2 hours ago");
        assert_eq!(ago(MINUTE, 1441 * MINUTE), "1 day ago");
    }

    #[test]
    fn a_session_key_says_how_long_it_has() {
        const MINUTE: i64 = 60_000;
        for (left, said) in [
            (-5, "expires within a minute"),
            (MINUTE, "expires in 1 minute"),
            (119 * MINUTE, "expires in 1 hour"),
            (7 * 1440 * MINUTE, "expires in 7 days"),
            (7 * 1440 * MINUTE - 1, "expires in 6 days"),
        ] {
            assert_eq!(time_left(1_000 + left, 1_000), said);
        }
    }

    /// The keys the Mac app decodes, on the shape `client list` and
    /// `client revoke` both answer with.
    #[test]
    fn the_json_carries_every_field_of_the_wire_message() {
        let json = clients_json(&[line("device-1", false, false, pb::Scope::Control)]);
        let one = &json["clients"][0];
        for key in [
            "clientId",
            "fingerprint",
            "label",
            "scope",
            "account",
            "enrolledAt",
            "foreign",
            "shellAccess",
            "addedBy",
        ] {
            assert!(!one[key].is_null(), "{key} is missing from a listed client");
        }
        assert_eq!(one["scope"], "control", "the scope is a word, not a number");
    }

    /// What a revoked phone added, named after its revoke (ov-838).
    #[test]
    fn what_a_device_added_is_named_through_every_generation() {
        let mut browser = line("browser", false, false, pb::Scope::Control);
        browser.added_by = "phone".into();
        let mut tablet = line("tablet", false, false, pb::Scope::Control);
        tablet.added_by = "browser".into();
        let laptop = line("laptop", false, false, pb::Scope::Control);
        assert_eq!(added_under(&[tablet, laptop, browser], "phone"), vec!["browser", "tablet"]);
    }

    /// **Both of a Mac's rows are distinguishable.** They carry the same client
    /// id and the same label, so `shellAccess` is the only thing that tells them
    /// apart — and a client that could not would draw one of them twice and
    /// attach the removal warning to whichever sorted first.
    #[test]
    fn a_macs_two_lines_are_told_apart() {
        // The plain line carries no scope, which is what the daemon reports for
        // it: it hands out no Far Cooler grant at all.
        let plain = line("device-1", true, false, pb::Scope::Unspecified);
        let restricted = line("device-1", false, false, pb::Scope::HostAdmin);

        let json = clients_json(&[plain, restricted]);
        let a = &json["clients"][0];
        let b = &json["clients"][1];
        assert_eq!(a["clientId"], b["clientId"], "a Mac's two lines are one device");
        assert_ne!(a, b, "the two rows of a Mac are the same JSON object");
        assert_eq!(a["shellAccess"], true);
        assert_eq!(b["shellAccess"], false);
        assert_eq!(a["scope"], "unspecified", "a plain line grants no Far Cooler scope");
    }

    fn pk(client_id: &str, passkey: bool, shell: bool) -> pb::EnrolledClient {
        let mut c = line(client_id, shell, false, pb::Scope::Control);
        c.passkey = passkey;
        c.label = client_id.to_string();
        c
    }

    /// Lists a phone and a Mac (two lines) as app devices, a browser as not,
    /// and a foreign line as neither.
    #[test]
    fn app_devices_are_told_apart_from_web_devices() {
        let mut foreign = line("", false, true, pb::Scope::Unspecified);
        foreign.label = "ada@laptop".into();
        let items = vec![pk("phone", false, false), pk("mac", false, false), pk("mac", false, true), pk("browser", true, false), foreign];
        let apps = app_devices(&items);
        assert_eq!(apps.iter().map(|d| (d.client_id.as_str(), d.lines)).collect::<Vec<_>>(), vec![("phone", 1), ("mac", 2)]);
        assert_eq!(web_device_count(&items), 1);
        assert!(describe_app(&apps[1]).contains("2 keys, shell access included"));
    }

    /// Revoke plans every app device, and refuses when no web device would
    /// be left to sign in with.
    #[test]
    fn revoking_apps_refuses_when_no_web_device_remains() {
        let with_web = vec![pk("phone", false, false), pk("browser", true, false)];
        assert_eq!(plan_app_revoke(&with_web).unwrap().len(), 1);
        let without = vec![pk("phone", false, false), pk("mac", false, false)];
        let refused = plan_app_revoke(&without).unwrap_err().to_string();
        assert!(refused.contains("no web device"), "{refused}");
        // Nothing to revoke is not a refusal.
        assert!(plan_app_revoke(&[pk("browser", true, false)]).unwrap().is_empty());
    }

    /// A foreign line reports what it is, and is never something to revoke.
    #[test]
    fn a_foreign_line_is_reported_as_one() {
        let mut stranger = line("", false, true, pb::Scope::Unspecified);
        stranger.label = "ada@laptop".to_string();
        let json = client_json(&stranger);
        assert_eq!(json["foreign"], true);
        assert_eq!(json["clientId"], "", "a foreign line names no device");
        assert_eq!(json["scope"], "unspecified");
        assert_eq!(grant_label(&stranger), "FOREIGN");
    }

    /// An enrollment's reply is the shape the FFI answers with, `already_enrolled`
    /// included — and it is a field rather than an error.
    #[test]
    fn an_enrollment_reply_names_already_enrolled() {
        let outcome = pb::ClientEnrollResult {
            client: Some(line("device-1", false, false, pb::Scope::Control)),
            already_enrolled: true,
        };
        let json = serde_json::json!({
            "client": outcome.client.as_ref().map(client_json),
            "alreadyEnrolled": outcome.already_enrolled,
        });
        assert_eq!(json["alreadyEnrolled"], true);
        assert_eq!(json["client"]["clientId"], "device-1");
        // Round-tripped, because what this has to survive is the Mac app's
        // decoder rather than this assertion.
        let text = json.to_string();
        assert!(serde_json::from_str::<serde_json::Value>(&text).is_ok(), "not parseable: {text}");
    }

    /// The three words, and nothing rounded up.
    #[test]
    fn only_the_three_scope_words_are_accepted() {
        for word in ["read", "control", "host_admin"] {
            let scope = parse_scope(word).expect("a scope word this build has");
            assert_eq!(scope_label(scope as i32), word, "the two directions disagree about {word}");
        }
        // Not "close enough to host_admin". Rounding a typo up is privilege
        // escalation by misspelling.
        for word in ["hostadmin", "host-admin", "admin", "unspecified", ""] {
            assert!(parse_scope(word).is_err(), "{word:?} was accepted as a scope");
        }
    }
}
