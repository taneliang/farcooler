//! `farcooler runner connect`: put this runner in a Far Cooler account by a
//! code the person types in a signed-in browser (ov-1612; the design is
//! reports/ov-1587.md, with the owner's Dec 3 answers).
//!
//! The order: the relay gives this runner a code and a secret; the person
//! types the code at the web app's /connect and presses Connect Runner; this
//! command, asking the relay every few seconds, then names the account that
//! confirmed and asks for a `y` here; only then does it sign, as this runner's
//! own key, and collect its token, which is saved as its push pairing.
//!
//! **It lets no client in.** Connecting lists the runner in the account and
//! lets it send that account notifications. A browser still opens it only once
//! its key is added here, by a command run on this runner (`farcooler join`,
//! which the web app shows), and nothing here writes a key.
//!
//! A runner its paired account already lists has nothing to connect, so the
//! command stops before it makes a code (ov-1907); `--again` goes on.
//!
//! The code is shown, never put in a link: the URL printed is the bare
//! /connect page. `--claim` takes the runner back from another account, as
//! `runner claim` does, on this runner's own signature.

use std::io::{BufRead, Write};

use farcooler_daemon::join_relay;
use farcooler_daemon::runner_key::{Action, RunnerKey};
use farcooler_daemon_contracts::paths;
use farcooler_protocol::v1::Scope;
use farcooler_transport::Peer;
use serde_json::{Value, json};

use crate::Fallible;

#[derive(clap::Args)]
pub struct Args {
    /// Connect without asking, once an account confirms: for scripts, where
    /// nobody would read the question.
    #[arg(long)]
    yes: bool,
    /// Take this runner back from whichever account has it now, into the
    /// account that confirms.
    #[arg(long)]
    claim: bool,
    /// Connect again a runner that's already in your account, as when it
    /// stopped sending notifications.
    #[arg(long)]
    again: bool,
    /// How the runner appears in the account. Default: this computer's name.
    #[arg(long)]
    name: Option<String>,
    /// The relay to connect through. Default: this build's own relay.
    #[arg(long)]
    relay: Option<String>,
}

/// The code's letters, as the relay draws them: no vowels, no look-alikes.
const CODE_ALPHABET: &str = "BCDFGHJKLMNPQRSTVWXZ";

/// How long this command waits in all before it calls a code expired, should
/// the relay never say so itself: the code's 10 minutes and a little more.
const GIVE_UP_MS: u64 = 11 * 60 * 1000;

/// What a connect needs of the world: the relay, a clock and a way to wait.
/// The real one is HTTP and tokio; the tests script it.
pub(crate) trait Relay {
    async fn post(&mut self, route: &str, body: &Value) -> Result<(u16, Value), String>;
    async fn sleep(&mut self, seconds: u64);
    fn now_ms(&self) -> u64;
}

struct Http {
    origin: String,
}

impl Relay for Http {
    async fn post(&mut self, route: &str, body: &Value) -> Result<(u16, Value), String> {
        join_relay::post_to(&self.origin, &format!("/v1/connect/{route}"), body).await
    }
    async fn sleep(&mut self, seconds: u64) {
        tokio::time::sleep(std::time::Duration::from_secs(seconds)).await
    }
    fn now_ms(&self) -> u64 {
        now_ms()
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// This runner, as the relay is told about it.
pub(crate) struct Runner<'a> {
    pub install: &'a str,
    pub name: &'a str,
    pub key_line: &'a str,
    /// This computer's host name, which the account page shows beside the
    /// name (ov-1719). Empty when it has none.
    pub host: &'a str,
}

/// What a connect ended in, when it didn't fail.
#[derive(Debug, PartialEq)]
pub(crate) enum Connected {
    /// The relay's token, to save as this runner's pairing, and who has it now.
    Token { token: String, account: String },
    /// Already in a team the person is in: nothing to add, and no token.
    AlreadyListed,
}

/// The whole conversation with the relay. `ask` puts a question to the person
/// and says whether they answered `y`; `sign` signs this runner's statement for
/// an action, an account and a team at a time. Progress goes to `out`.
pub(crate) async fn connect_with<R: Relay>(
    relay: &mut R,
    runner: &Runner<'_>,
    yes: bool,
    claim: bool,
    mut ask: impl FnMut(&str) -> bool,
    sign: impl Fn(Action, &str, &str, u64) -> Result<String, String>,
    out: &mut impl Write,
) -> Result<Connected, String> {
    let cli = crate::runner_install::cli_name();
    let command = format!("`{cli} runner connect{}`", if claim { " --claim" } else { "" });
    let again = format!("Run {command} again.");
    let expired = format!("The code expired. {again}");
    let name = runner.name;

    let (status, started) = relay.post("start", &json!({ "install": runner.install, "name": name, "runnerKey": runner.key_line })).await?;
    if status == 429 {
        return Err(format!("This computer has too many connects waiting. Wait 10 minutes, then run {command} again."));
    }
    let secret = started.get("secret").and_then(Value::as_str).filter(|s| s.len() == 64);
    let code = started.get("code").and_then(Value::as_str).and_then(shown_code);
    let (Some(secret), Some(code), 200) = (secret, code, status) else {
        return Err(format!("The relay couldn't start a connect ({status}). {again}"));
    };
    let url = connect_page(started.get("url").and_then(Value::as_str));
    let mut interval = started.get("interval").and_then(Value::as_u64).filter(|i| (1..=60).contains(i)).unwrap_or(5);

    let w = |out: &mut dyn Write, text: String| {
        let _ = writeln!(out, "{text}");
        let _ = out.flush();
    };
    w(out, format!("To connect this runner ({name}) to your Far Cooler account, open\n\n    {url}\n\nin a browser where you're signed in, and type this code:\n\n    {code}\n\nThe code works once, for the next 10 minutes. Waiting…"));

    let began = relay.now_ms();
    let (account, team, email) = loop {
        relay.sleep(interval).await;
        if relay.now_ms().saturating_sub(began) > GIVE_UP_MS {
            return Err(expired);
        }
        // A dropped connection is asked again, until the code's time is up.
        let Ok((status, answer)) = relay.post("poll", &json!({ "secret": secret })).await else { continue };
        match (status, answer.get("error").and_then(Value::as_str)) {
            (200, _) => {
                let account = answer.get("account").and_then(Value::as_str);
                let team = answer.get("team").and_then(Value::as_str);
                let (Some(account), Some(team)) = (account, team) else { return Err(format!("The relay's answer was incomplete. {again}")) };
                let who = answer.get("email").and_then(Value::as_str).filter(|e| !e.trim().is_empty()).map(str::to_string);
                break (account.to_string(), team.to_string(), who);
            }
            (409, Some("waiting")) => {}
            (429, Some("slow_down")) => interval += 5,
            (404, _) => return Err(expired),
            (429, _) | (500.., _) => {}
            _ => return Err(format!("The relay refused this connect ({status}). {again}")),
        }
    };

    // An account with no email is named by id: "The account …" opening a
    // sentence, "the account …" inside one. An email is never recased.
    let opener = email.clone().unwrap_or_else(|| format!("The account {account}"));
    let who = email.clone().unwrap_or_else(|| format!("the account {account}"));
    let holder = email.map(|e| format!("{e}'s account")).unwrap_or_else(|| format!("the account {account}"));
    w(out, format!("\n{opener} confirmed it."));
    if yes {
        w(out, "Connecting without asking, as --yes says.".to_string());
    } else {
        let question = if claim {
            format!("Move {name} to that account? Whoever has it now loses it. [y/N] ")
        } else {
            format!("Connect {name} to that account? [y/N] ")
        };
        if !ask(&question) {
            return Err(format!("Nothing was connected. If {who} isn't you, someone else saw the code: {again}"));
        }
    }

    let issued = relay.now_ms();
    let action = if claim { Action::Claim } else { Action::Register };
    let proof = sign(action, &account, &team, issued)?;
    let mut body = json!({ "secret": secret, "claim": claim, "install": runner.install, "runnerKey": runner.key_line, "issuedAt": issued, "proof": proof });
    if !runner.host.is_empty() {
        body["host"] = Value::from(runner.host);
    }
    let (status, answer) = relay.post("finish", &body).await?;
    match (status, answer.get("error").and_then(Value::as_str), answer.get("token").and_then(Value::as_str)) {
        (200, _, Some(token)) => Ok(Connected::Token { token: token.to_string(), account: holder }),
        (409, Some("in_team"), _) => Ok(Connected::AlreadyListed),
        (409, Some("elsewhere"), _) => Err(format!(
            "{name} is already in another of your teams, so it wasn't connected again. To move it to your own account, run `{cli} runner connect --claim`."
        )),
        (409, Some("registered"), _) => Err(format!(
            "Another account has {name}, so it wasn't connected. If it's yours, run `{cli} runner connect --claim` to take it back."
        )),
        (404, ..) => Err(expired),
        (403, ..) => Err(format!("The relay didn't accept this runner's signature. Check that this computer's clock is right, then run {command} again.")),
        _ => Err(format!("The relay couldn't connect {name} ({status}). {again}")),
    }
}

/// The code as the person types it, `XXXX-XXXX`, or None for anything the
/// relay shouldn't have sent.
pub(crate) fn shown_code(code: &str) -> Option<String> {
    let (a, b) = code.split_once('-')?;
    let ok = |half: &str| half.len() == 4 && half.chars().all(|c| CODE_ALPHABET.contains(c));
    (ok(a) && ok(b)).then(|| code.to_string())
}

/// The page to type the code on: the relay's, when it names one on a web app
/// host, or else this build's own. Never with the code in it.
fn connect_page(from_relay: Option<&str>) -> String {
    let plain = |url: &&str| {
        url.strip_prefix("https://").and_then(|rest| rest.split_once('/')).is_some_and(|(host, path)| {
            !host.is_empty() && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') && path == "connect"
        })
    };
    from_relay.filter(plain).map(str::to_string).unwrap_or_else(|| format!("https://{}/connect", farcooler_fence::app_host()))
}

/// What the person reads once the runner is in their account (`account` is
/// "alice@example.com's account" or "the account …"): what it can do
/// now, and how to add a browser, and why that is a second step.
pub(crate) fn connected_words(name: &str, account: &str) -> String {
    let host = farcooler_fence::app_host();
    format!(
        "Connected. {name} is in {account} now, and can send it notifications.\n\
         \n\
         To open {name} in a browser, go to https://{host} in that browser\n\
         and choose {name}. It shows one command to run here, which lets the browser in.\n\
         \n\
         You added {name} once; you don't connect it again for another browser. Connecting lets no browser in: \
         only a command run on {name} can, so someone who gets into your account still can't reach this computer."
    )
}

/// Which machine this is, as the web app's Account page shows it (ov-1719):
/// the host name and the short install id, so two runners with one name can
/// be told apart there. The id is the relay's, cut from the same hash.
pub(crate) fn machine_words(host: &str, install: &str) -> String {
    let id = short_install(install);
    if host.is_empty() { format!("On Account, this runner shows Install {id}.") } else { format!("On Account, this runner shows On {host} · Install {id}.") }
}

/// The install id a person compares (ov-1719): the first 8 hex digits of
/// `sha256("directory-runner:" + install)`, as the relay lists it
/// (services/relay `shortInstall`). Never the raw id, which carries the
/// install time.
pub(crate) fn short_install(install: &str) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(format!("directory-runner:{install}").as_bytes());
    digest.iter().take(4).map(|b| format!("{b:02x}")).collect()
}

/// What `/v1/runner/account` answered, as the words to stop on: `runner` is
/// the name the paired account lists this runner under, or null when it lists
/// none. None to go on and connect.
pub(crate) fn already_words(answer: &Value) -> Option<String> {
    let name = answer.get("runner").and_then(Value::as_str)?;
    let account = match answer.get("email").and_then(Value::as_str).filter(|e| !e.trim().is_empty()) {
        Some(email) => format!("{email}'s account"),
        None => format!("the account {}", answer.get("account").and_then(Value::as_str)?),
    };
    let (cli, host) = (crate::runner_install::cli_name(), farcooler_fence::app_host());
    Some(format!(
        "{name} is already in {account}, so there's nothing to connect.\n\
         \n\
         To open it in another browser, go to https://{host} in that browser\n\
         and choose {name}. It shows one command to run here.\n\
         \n\
         To connect it again anyway, run {cli} runner connect --again."
    ))
}

/// Ask the relay, with this runner's own pairing token, whether its account
/// already lists it. Any failure goes on to connect: a removed or unpaired
/// runner has no token that works, and the connect says what is wrong.
async fn already_connected(origin: &str, dir: &std::path::Path, key_line: &str) -> Option<String> {
    let pairing = farcooler_daemon::push::Pairing::load_in(dir)?;
    if join_relay::relay_origin(&pairing.relay).ok().as_deref() != Some(origin) {
        return None;
    }
    let (status, answer) = join_relay::post_as(origin, "/v1/runner/account", &pairing.token, &json!({ "runnerKey": key_line })).await.ok()?;
    if status != 200 {
        return None;
    }
    already_words(&answer)
}

/// Whether to ask the relay first if the runner is listed already: not when
/// the person asked to connect it again, or to move it here.
fn asks_first(again: bool, claim: bool) -> bool {
    !again && !claim
}

pub async fn connect(remote: Option<&str>, args: Args) -> Fallible {
    if remote.is_some() {
        return Err("Run this command in a terminal on the runner itself, without --runner.".into());
    }
    let origin = join_relay::relay_origin(&args.relay.unwrap_or_else(farcooler_daemon::push::default_relay))?;
    let name = args.name.filter(|n| !n.trim().is_empty()).unwrap_or_else(crate::join::computer_name);
    let dir = paths::ensure_runtime_dir()?;
    let install = paths::load_or_create_install_id_in(&dir)?;
    let key = RunnerKey::load_or_create_in(&dir)?;
    let key_line = key.public_line();
    let local = Peer { client_id: None, scope: Scope::HostAdmin };
    let sign = |action: Action, account: &str, team: &str, issued: u64| {
        key.sign(&local, action, account, team, &install, &origin, issued).map_err(|e| e.to_string())
    };
    let ask = |question: &str| {
        eprint!("{question}");
        let _ = std::io::stderr().flush();
        let answer = std::io::stdin().lock().lines().next().and_then(Result::ok);
        matches!(answer.as_deref().map(str::trim), Some("y" | "Y" | "yes" | "Yes"))
    };
    if asks_first(args.again, args.claim) && let Some(words) = already_connected(&origin, &dir, &key_line).await {
        println!("{words}");
        return Ok(());
    }
    let host = crate::join::host_name();
    let runner = Runner { install: &install, name: &name, key_line: &key_line, host: &host };
    let mut relay = Http { origin: origin.clone() };
    match connect_with(&mut relay, &runner, args.yes, args.claim, ask, sign, &mut std::io::stderr()).await? {
        Connected::Token { token, account } => {
            farcooler_daemon::push::Pairing { relay: origin, token }.save_in(&dir)?;
            println!("{}", connected_words(&name, &account));
            println!("\n{}", machine_words(&host, &install));
        }
        Connected::AlreadyListed => {
            println!("{name} is already in a team you're in, so it stays listed there. To open it in a browser, choose {name} there and run the command it shows here.");
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "runner_connect_tests.rs"]
mod tests;
