//! Whose account a `farcooler join` command is for, and what it replaces
//! (ov-2147, the ov-1953 review's J-1).
//!
//! The browser's name and passkey are whoever made the command's own choice, so
//! a person talked into running someone else's saw nothing in the question that
//! gave it away. It now names the account, and the relay when that isn't this
//! build's own; moving a paired runner is a question of its own; and the
//! pairing held before the join is told of the new device too.
//!
//! **What is believed.** An email is this build's own relay's word, which it
//! verified. Any other relay could answer with the reader's own address, so
//! with one the account is named by its ID, beside that relay's host.

use std::error::Error;
use std::path::Path;

use farcooler_daemon::join_relay;
use farcooler_daemon::push::Pairing;
use farcooler_daemon::push::key_notice::{self, Added};
use serde_json::{Value, json};

use super::plain;

/// The most columns a name fills in the question, so its line fits a terminal
/// 80 wide and can't wrap into what looks like a line of its own.
const NAME_COLUMNS: usize = 40;

/// The account and relay a command would add this runner to, safe to print.
#[derive(Debug, PartialEq)]
pub(super) struct Destination {
    /// "alice@example.com", or "ID user_01…".
    account: String,
    /// The relay's host, when it isn't this build's own.
    foreign: Option<String>,
}

impl Destination {
    /// `id` is the offer's account and `checked` the relay's answer to `check`.
    /// Refused when they name different accounts, or `id` can't be an ID: an
    /// address there would read as one the relay had verified.
    pub(super) fn of(id: &str, checked: &Value, relay: &str, own_relay: &str) -> Result<Destination, String> {
        let text = |name| checked.get(name).and_then(Value::as_str);
        let is_id = (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !is_id || text("account").is_some_and(|account| account != id) {
            return Err("This command doesn't say truthfully which account it's for, so nothing was added. Don't use it again. Copy a new one from your own browser.".into());
        }
        let foreign = (relay != own_relay).then(|| host_of(relay));
        // Only beside the ID it was looked up for.
        let email = text("email").filter(|e| foreign.is_none() && text("account").is_some() && !e.trim().is_empty());
        Ok(Destination { account: email.map(address).unwrap_or_else(|| format!("ID {id}")), foreign })
    }

    /// The first question, which ends at the `yes`.
    ///
    /// The browser's name, `label` (the command's `--label`) and the listed
    /// name can all be the choice of whoever sent the command. So the account
    /// and relay come before any of them, and each is [`short`], at the end of
    /// a line whose other words are fixed.
    pub(super) fn question(&self, browser: &str, label: &str, passkey: &str, checked: &Value) -> String {
        let mut lines = vec![format!("The account: {}", self.account)];
        if let Some(host) = &self.foreign {
            lines.push(format!("The relay: {host}, which isn't Far Cooler's own. Go on only if you or your team runs it."));
        }
        lines.push(format!("The browser: {}", short(browser)));
        lines.push(format!("The browser's passkey: {passkey}"));
        lines.push(format!("This runner: {}", short(label)));
        lines.extend(self.listed_lines(checked));
        lines.push("This lets that browser open this runner with Control: its terminals, and the work in them.".into());
        lines.push("Check that the account is yours and the passkey matches the browser. If someone sent you this command, stop here. Type yes to continue: ".into());
        lines.join("\n")
    }

    /// What the page's Add a New Runner warns of ("Already in your account: …
    /// Don’t add them again"), said here before the `yes` when this is one of
    /// those (ov-2040). It fits Let This Browser Into as well, whose runner is
    /// always listed. None for a new runner, and from a relay that doesn't say.
    ///
    /// Another relay's word is said as its own: "your account" would vouch for
    /// the very thing the person is asked to check.
    fn listed_lines(&self, checked: &Value) -> Option<String> {
        let name = short(checked.get("listed").and_then(Value::as_str)?);
        Some(match &self.foreign {
            None => format!("Already in your account: {name}\nThis doesn't add it again; it only lets your browser in."),
            Some(_) => format!("Already listed there, that relay says: {name}"),
        })
    }

    /// The second question, for a runner paired with `held`.
    pub(super) fn replace_question(&self, held: &str) -> String {
        let on = self.foreign.as_ref().map(|host| format!(" on {host}")).unwrap_or_default();
        format!(
            "\nThis runner is already paired with {held}.\nThis replaces that pairing with the account {}{on}: this runner's notifications and its link to browsers move there.\nType yes to replace it: ",
            self.account
        )
    }
}

/// `held` in words when joining `account` on `relay` would replace it, or None
/// when it is that same account's. Its own relay says whose it is, under its
/// own token, which goes to no other. A pairing whose account can't be learned
/// is taken for another's.
pub(super) async fn replaced(held: &Pairing, relay: &str, account: &str, runner_key: Option<&str>) -> Option<String> {
    let origin = join_relay::relay_origin(&held.relay).ok();
    let host = plain(&host_of(origin.as_deref().unwrap_or(&held.relay)));
    if origin.as_deref() != Some(relay) {
        return Some(format!("an account on another relay, {host}"));
    }
    match join_relay::post_as(relay, "/v1/runner/account", &held.token, &json!({ "runnerKey": runner_key })).await {
        Ok((200, answer)) => match answer.get("account").and_then(Value::as_str) {
            Some(theirs) if theirs == account => None,
            Some(theirs) => Some(format!("another account, ID {}", plain(theirs))),
            None => Some(format!("an account {host} didn't name")),
        },
        _ => Some(format!("an account {host} didn't name")),
    }
}

/// Save `pairing` and write the browser's key, and answer the device it is.
///
/// The runner tells the pairing on disk of a new device as it writes the key.
/// So a pairing about to be `replaced` stays there until the key is written:
/// its account hears first, with this runner's name sealed to its devices, and
/// the new account is told from here. `add` answers the device's id, and
/// whether it is new here.
pub(super) async fn pair_and_add(
    dir: &Path,
    pairing: Pairing,
    replaced: bool,
    add: impl AsyncFnOnce() -> Result<(String, bool), Box<dyn Error>>,
) -> Result<String, Box<dyn Error>> {
    if !replaced {
        pairing.save_in(dir)?;
        return Ok(add().await?.0);
    }
    let (device, new) = add().await?;
    pairing.save_in(dir)?;
    if new {
        key_notice::tell(&pairing, Added::Device, &device).await;
    }
    Ok(device)
}

/// `https://relay.example.com:8443` as `relay.example.com:8443`.
fn host_of(origin: &str) -> String {
    origin.split_once("://").map_or(origin, |(_, host)| host).to_string()
}

/// `name` made [`plain`], with each run of spaces as one, and cut to
/// `NAME_COLUMNS`. A character outside ASCII counts as two columns, the most
/// one fills.
fn short(name: &str) -> String {
    let name = plain(&name.split(' ').filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" "));
    let columns = |c: char| if c.is_ascii() { 1 } else { 2 };
    if name.chars().map(columns).sum::<usize>() <= NAME_COLUMNS {
        return name;
    }
    let mut room = NAME_COLUMNS - columns('…');
    let kept = name.chars().take_while(|&c| match room.checked_sub(columns(c)) {
        Some(left) => {
            room = left;
            true
        }
        None => false,
    });
    kept.chain(['…']).collect()
}

/// An email whole, with anything but plain ASCII written out: a cut one could
/// hide its domain, and a look-alike letter could pass for the reader's own.
fn address(email: &str) -> String {
    email.chars().map(|c| if c.is_ascii_graphic() { c.to_string() } else { c.escape_unicode().to_string() }).collect()
}

#[cfg(test)]
#[path = "whose_tests.rs"]
mod tests;
