//! `farcooler join <code>`: add this runner to a browser and its account, from
//! this runner's own terminal (ov-1490).
//!
//! The web app's Add a New Runner and Let This Browser Into screens show the
//! command, with the browser's own offer and a relay ticket inside the code. This is also how a person with no enrolled
//! device left gets back in: being at a terminal on the runner, as its Unix
//! user, is what it asks for, and the runner refuses it from a pane, where an
//! agent could type it.
//!
//! The order: the person checks the account and the browser's passkey and types
//! yes here, and once more if this runner is paired with another account or
//! relay (ov-2147, `whose`);
//! the sealed reply goes to the relay under the ticket; the browser opens it
//! and shows a code, which must match the one printed here; once the person
//! says so there, the relay takes this runner into the account, and only then
//! is the browser's key written here (ov-1907). So a code that doesn't match,
//! or a command run on another runner than the one chosen, leaves nothing to
//! undo.
//!
//! The touch at They Match may also ask for the browser's session key
//! (ov-2036). It comes back with the relay's answer, this runner checks it, and
//! the relay is told once the browser can sign in, so the page connects then
//! with no second touch.

use std::io::{BufRead, Write};
use std::time::Duration;

use farcooler_ceremony::{self as ceremony, JoinCode};
use farcooler_daemon::join_relay;
use farcooler_daemon::push::Pairing;
use farcooler_daemon::runner_key::{Action, RunnerKey};
use farcooler_daemon_contracts::paths;
use farcooler_protocol::v1::Scope;
use farcooler_transport::Peer;
use serde_json::{Value, json};

use crate::Fallible;

mod whose;

#[derive(clap::Args)]
pub struct Args {
    /// The code from the command the browser shows.
    code: String,
    /// How the runner appears in the browser. Default: this computer's name.
    #[arg(long)]
    label: Option<String>,
    /// The SSH login a browser signs in as. Default: the user running this.
    #[arg(long)]
    user: Option<String>,
    /// This computer's SSH host public key file.
    #[arg(long, default_value = "/etc/ssh/ssh_host_ed25519_key.pub")]
    host_key: std::path::PathBuf,
    /// The relay that issued the code. Default: this build's own relay.
    #[arg(long)]
    relay: Option<String>,
}

/// How often, and how many times, the relay is asked whether the person has
/// approved this runner in the browser: two minutes in all.
// Every second, for two minutes: the browser's key is written only once this
// hears of the approval, and the page's Connect comes right after it.
const POLL: Duration = Duration::from_secs(1);
const POLLS: u32 = 120;

/// The longest runner name the relay keeps (`nameOf` in services/relay).
const NAME_MAX: usize = 80;

const EXPIRED: &str = "This command has expired or was already used. Copy the new one from your browser and run it.";

pub async fn join(remote: Option<&str>, args: Args) -> Fallible {
    if remote.is_some() {
        return Err("Run this command in a terminal on the runner itself, without --runner.".into());
    }
    let (code, offer) = JoinCode::decode(&args.code)?;
    let relay = join_relay::relay_origin(&args.relay.unwrap_or_else(farcooler_daemon::push::default_relay))?;
    let host_key = std::fs::read_to_string(&args.host_key).ok().and_then(|line| ceremony::fingerprint(line.trim())).ok_or_else(|| {
        format!("Far Cooler couldn't read an SSH host key at {}. Turn on SSH on this computer, or name the key with --host-key.", args.host_key.display())
    })?;
    let user = match args.user.or_else(|| std::env::var("USER").ok()).filter(|u| !u.trim().is_empty()) {
        Some(user) => user,
        None => return Err("Name the SSH login with --user.".into()),
    };
    let label = args.label.filter(|l| !l.trim().is_empty()).unwrap_or_else(computer_name);

    // Asked before anything is written here, so an expired command adds nothing.
    // This runner's key goes with it, if it has one, for the relay to say
    // whether the account lists it already.
    let dir = paths::ensure_runtime_dir()?;
    let known = RunnerKey::existing_in(&dir).map(|key| key.public_line());
    let (status, checked) = join_relay::post(&relay, "check", &json!({ "ticket": code.ticket, "runnerKey": known })).await?;
    if status != 200 {
        return Err(EXPIRED.into());
    }

    let own_relay = join_relay::relay_origin(&farcooler_daemon::push::default_relay())?;
    let to = whose::Destination::of(&offer.account, &checked, &relay, &own_relay)?;
    let passkey = ceremony::fingerprint(&offer.key_a).unwrap_or_default();
    if !said_yes(&to.question(&offer.name, &label, &passkey, &checked))? {
        return Err("Nothing was added.".into());
    }
    let held = match Pairing::load_in(&dir) {
        Some(held) => whose::replaced(&held, &relay, &offer.account, known.as_deref()).await,
        None => None,
    };
    if let Some(held) = &held
        && !said_yes(&to.replace_question(held))?
    {
        return Err("Nothing was added, and this runner's pairing is as it was.".into());
    }

    let (install, runner) = crate::browser::describe(&label, &user, &host_key).await?;
    let (sealed, compare) = ceremony::seal_reply(&offer, &ceremony::manifest(&offer, vec![runner]))?;
    let (status, answer) = join_relay::post(&relay, "reply", &json!({ "ticket": code.ticket, "sealed": sealed })).await?;
    let claim = match (status, answer.get("claim").and_then(Value::as_str)) {
        (200, Some(claim)) => claim.to_string(),
        _ => return Err(EXPIRED.into()),
    };
    eprintln!("\nYour browser now shows a code. Check that it's {compare}, then select They Match there.");
    eprintln!("Waiting for you to select They Match in the browser…");

    let key = RunnerKey::load_or_create_in(&dir)?;
    let local = Peer { client_id: None, scope: Scope::HostAdmin };
    for _ in 0..POLLS {
        tokio::time::sleep(POLL).await;
        // Signed afresh each time: the relay takes a statement for a few minutes only.
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_millis() as u64;
        let proof = key.sign(&local, Action::Register, &offer.account, &code.team, &install, &relay, now)?;
        let body = json!({ "claim": claim, "install": install, "name": label, "host": host_name(), "runnerKey": key.public_line(), "issuedAt": now, "proof": proof });
        let Ok((status, answer)) = join_relay::post(&relay, "register", &body).await else { continue };
        match register_step(status, &answer) {
            // Approved in the browser: its key is written now, and not before.
            Step::Approved { token, already, name } => {
                let pairing = Pairing { relay: relay.clone(), token };
                let device = whose::pair_and_add(&dir, pairing, held.is_some(), async || crate::browser::add(&offer).await).await?;
                let_in(&relay, &claim, &offer, &device, &answer).await;
                println!("{}", done_words(&offer.name, name.as_deref().unwrap_or(&label), already));
                return Ok(());
            }
            Step::AskAgain => {}
            // Also only after an approval: the account listing differs, and
            // the browser is let in all the same. The pairing stays, so the
            // runner tells its account of the device.
            Step::ListedElsewhere(word) => {
                let (device, _) = crate::browser::add(&offer).await?;
                let_in(&relay, &claim, &offer, &device, &answer).await;
                return listed_elsewhere(&word, &label);
            }
            Step::BadSignature => return Err("The relay didn't accept this runner's signature, so the browser wasn't let in. Check that this computer's clock is right, then copy a new command and run it.".into()),
            Step::GiveUp => break,
        }
    }
    Err(format!(
        "The browser didn't select They Match, so it wasn't let in and nothing changed here. If its code didn't match {compare}, or it named another computer, don't use this command again. Otherwise copy a new command and run it."
    )
    .into())
}

/// Ask `question`, and whether the answer was `yes`.
fn said_yes(question: &str) -> std::io::Result<bool> {
    eprint!("{question}");
    std::io::stderr().flush()?;
    Ok(std::io::stdin().lock().lines().next().transpose()?.as_deref().map(str::trim) == Some("yes"))
}

/// A name from the relay, the command or the browser's offer, safe to print: one line of at most
/// `NAME_MAX` characters, with control, format (bidi, zero-width) and other
/// unprintable characters written out as escapes. Letters of any script and
/// quotes stay as they are, so an honest name reads as it does on the page.
fn plain(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars().take(NAME_MAX) {
        match c {
            '\'' | '"' => out.push(c),
            _ => out.extend(c.escape_debug()),
        }
    }
    // Again, as an escape is longer than what it stands for.
    out.chars().take(NAME_MAX).collect()
}

/// The browser's own key is written: add the session key its touch at They
/// Match asked for, if it did, then tell the relay it can sign in. The page
/// waits for that word before it connects. A relay that doesn't take it costs
/// the page a moment's wait and nothing here.
async fn let_in(relay: &str, claim: &str, offer: &ceremony::Offer, device: &str, answer: &Value) {
    let ends = match answer.get("session") {
        Some(asked) if asked.is_object() => crate::browser::add_session(offer, device, asked).await,
        _ => None,
    };
    let _ = join_relay::post(relay, "done", &json!({ "claim": claim, "sessionExpiresAt": ends })).await;
}

/// What one answer to `register` means.
#[derive(Debug, PartialEq)]
enum Step {
    /// They Match was selected, and the account lists this runner.
    Approved { token: String, already: bool, name: Option<String> },
    /// No answer yet, or a busy or failing relay.
    AskAgain,
    /// They Match was selected, but the listing is somewhere else.
    ListedElsewhere(String),
    BadSignature,
    GiveUp,
}

fn register_step(status: u16, answer: &Value) -> Step {
    let text = |name| answer.get(name).and_then(Value::as_str);
    match (status, text("error"), text("token")) {
        (200, _, Some(token)) => Step::Approved {
            token: token.to_string(),
            already: answer.get("already").and_then(Value::as_bool) == Some(true),
            name: text("name").map(str::to_string),
        },
        (409, Some("waiting"), _) => Step::AskAgain,
        (409, Some(word @ ("in_team" | "registered" | "elsewhere")), _) => Step::ListedElsewhere(word.to_string()),
        (429, ..) | (500.., ..) => Step::AskAgain,
        (403, ..) => Step::BadSignature,
        _ => Step::GiveUp,
    }
}

/// What the person reads once the browser is let in: what it can open now,
/// and whether the runner was in their account already. Both names are made
/// [`plain`] here.
fn done_words(browser: &str, runner: &str, already: bool) -> String {
    let (browser, runner) = (plain(browser), plain(runner));
    let after = if already {
        format!("{runner} was already in your account, so nothing was added twice.")
    } else {
        format!("{runner} is in your account now.")
    };
    format!("Done. {browser} can open {runner} now.\n{after}")
}

/// The relay's answer when this runner is already listed somewhere, as what
/// the person reads: done, or what to do instead. The browser is enrolled
/// here either way; only the account listing differs.
fn listed_elsewhere(word: &str, label: &str) -> Fallible {
    match elsewhere_words(word, label) {
        Ok(done) => {
            println!("{done}");
            Ok(())
        }
        Err(instead) => Err(instead.into()),
    }
}

fn elsewhere_words(word: &str, label: &str) -> Result<String, String> {
    let label = plain(label);
    match word {
        // A teammate's runner, reached by an invitation (ov-1588): the person
        // already sees it through that team, so there is nothing to add.
        "in_team" => Ok(format!("Done. Your browser can open {label} now. It’s already in a team you’re in, so it stays listed there.")),
        // Theirs, in another team of theirs: moving it is theirs to do.
        "elsewhere" => Err(format!(
            "{label} let your browser in, but it’s listed in another of your teams, so it wasn’t added again. To move it here, run `farcooler runner claim` and see docs/runners.md."
        )),
        _ => Err(format!(
            "{label} let your browser in, but another account lists it in a team you aren’t in, so it isn’t in your account. Ask an admin of that team to add you to it."
        )),
    }
}

/// This computer's name as its owner would say it.
pub(crate) fn computer_name() -> String {
    std::process::Command::new("hostname")
        .output()
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|name| name.trim().trim_end_matches(".local").to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Runner".to_string())
}

/// This computer's own host name, as `hostname` prints it, for the account
/// page (ov-1719). Empty when there is none.
pub(crate) fn host_name() -> String {
    std::process::Command::new("hostname")
        .output()
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|name| name.trim().to_string())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::{Step, done_words, elsewhere_words, plain, register_step};
    use serde_json::json;

    #[test]
    fn only_an_approval_lets_the_browser_in() {
        let approved = |already| Step::Approved { token: "t".into(), already, name: Some("carson".into()) };
        assert_eq!(register_step(200, &json!({ "token": "t", "name": "carson", "already": true })), approved(true));
        assert_eq!(register_step(200, &json!({ "token": "t", "name": "carson", "already": false })), approved(false));
        assert_eq!(register_step(200, &json!({ "token": "t", "name": "carson" })), approved(false));
        assert_eq!(register_step(200, &json!({ "token": "t" })), Step::Approved { token: "t".into(), already: false, name: None });
        for word in ["in_team", "registered", "elsewhere"] {
            assert_eq!(register_step(409, &json!({ "error": word })), Step::ListedElsewhere(word.into()));
        }
        for (status, answer) in [(409, json!({ "error": "waiting" })), (429, json!({})), (500, json!(null)), (503, json!({}))] {
            assert_eq!(register_step(status, &answer), Step::AskAgain, "{status}");
        }
        assert_eq!(register_step(403, &json!({})), Step::BadSignature);
        for (status, answer) in [(200, json!({})), (404, json!({})), (409, json!({ "error": "used" }))] {
            assert_eq!(register_step(status, &answer), Step::GiveUp, "{status}");
        }
    }

    #[test]
    fn a_relays_name_cannot_draw_over_the_passkey_the_person_compares() {
        assert_eq!(plain("a\u{1b}[8mb"), r"a\u{1b}[8mb");
        // C1 CSI, line and paragraph separators, bidi override and isolate, zero-width space.
        for c in ['\u{9b}', '\u{85}', '\u{2028}', '\u{2029}', '\u{202e}', '\u{2066}', '\u{200b}', '\u{7f}'] {
            assert_eq!(plain(&c.to_string()), c.escape_unicode().to_string());
        }
        // Capped, whether it is long as sent or only once escaped.
        assert_eq!(plain(&"a".repeat(5000)), "a".repeat(80));
        assert_eq!(plain(&"\u{1b}".repeat(80)).chars().count(), 80);
        // An honest name reads as the page shows it.
        for name in ["build-box", "Zoë’s Mac", "Sam's \"big\" Mac", "東京"] {
            assert_eq!(plain(name), name);
        }
    }

    #[test]
    fn a_runner_already_in_the_account_says_nothing_was_added_twice() {
        assert_eq!(done_words("Safari on Mac", "carson", true), "Done. Safari on Mac can open carson now.\ncarson was already in your account, so nothing was added twice.");
        assert_eq!(done_words("Safari on Mac", "studio", false), "Done. Safari on Mac can open studio now.\nstudio is in your account now.");
    }

    #[test]
    fn no_name_draws_on_the_terminal_in_the_last_words_either() {
        let bad = "x\r\nDone.\u{1b}[8m";
        let safe = r"x\r\nDone.\u{1b}[8m";
        assert_eq!(done_words(bad, bad, false), format!("Done. {safe} can open {safe} now.\n{safe} is in your account now."));
        for word in ["in_team", "elsewhere", "registered"] {
            let (Ok(said) | Err(said)) = elsewhere_words(word, bad);
            assert!(said.contains(safe) && !said.contains(char::is_control), "{said:?}");
        }
    }

    #[test]
    fn an_invitee_on_a_teammates_runner_is_done_and_nobody_is_told_to_claim_it() {
        assert_eq!(
            elsewhere_words("in_team", "studio"),
            Ok("Done. Your browser can open studio now. It’s already in a team you’re in, so it stays listed there.".into())
        );
        let outsider = elsewhere_words("registered", "studio").unwrap_err();
        assert!(!outsider.contains("claim"), "{outsider}");
        assert!(outsider.contains("Ask an admin of that team"), "{outsider}");
        // Only the owner, whose runner is in another of their teams, is offered the move.
        assert!(elsewhere_words("elsewhere", "studio").unwrap_err().contains("farcooler runner claim"));
    }
}
