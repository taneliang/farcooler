//! What the browser's Add Runner, approval and Devices screens say (ov-1490,
//! R-112): the page names which sentence it needs and the runner data in it,
//! and draws what this answers.

use serde::Deserialize;

/// One sentence or label, with the data it is about.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "say", rename_all = "snake_case")]
pub enum Say {
    // Add Runner, and this browser's own code.
    AddRunner,
    GettingCommand,
    CommandExpired,
    CommandUnavailable,
    CopyCommand,
    CopyByHand,
    CodeExpired,
    OwnPasskey { fingerprint: String },
    /// The runner took this browser, and the account never heard of it.
    NotInAccount,
    AddedTitle { runner: String },
    AddedDetail,
    /// When the directory last heard from a runner; both are in milliseconds.
    LastHeard { at: Option<i64>, now: i64 },
    SetUp,
    SetUpRunner { name: String },

    // An admin's "access" for this person on a runner (ov-1588): an
    // invitation, which grants nothing until a device is enrolled there.
    Invitations,
    Invitation { by: Option<String>, name: String, level: String },
    Decline,
    DeclineRunner { name: String },

    // Devices.
    DevicesTitle { runner: Option<String> },
    DevicesDetail { runner: Option<String> },
    NoRunnerToList,
    ThisBrowserRow { label: String },
    RemoveButton { confirming: bool },
    RemoveLabel { confirming: bool, device: String },
    Removing { device: String, runner: String },
    /// What a removal did: the runners it left, why any other refused, and
    /// the ones this browser isn't connected to, which still let it in.
    Removed { device: String, done: Vec<String>, failed: Vec<String>, offline: Vec<String> },

    // The browsers' session keys, under Devices (ov-1899).
    SessionKeysDetail,
    /// Both times are in milliseconds.
    SessionKeyRow { label: String, runner: String, expires_at: i64, now: i64 },
    RevokeButton,
    RevokeLabel { device: String, runner: String },
    Revoked { device: String, runner: String },

    // Approving another browser.
    CodeRefused { word: String },
    NoCamera,
    ConnectFirst,
    Asking { name: String },
    NotConnected { runners: Vec<String> },
    ChooseRunner,
    Adding { runner: String },
    ReplyNotSent,
    CheckCode { failed: Vec<String> },

    // Connect a Runner (ov-1612): a runner `farcooler runner connect` named,
    // asking to join this account. Connecting lets no browser in.
    ConnectTitle { name: String },
    /// When and where the runner asked.
    ConnectOrigin { created_at: i64, now: i64, place: Option<String> },
    ConnectDoes { name: String },
    /// `wrong`, `limited` or anything else for an unreachable relay, with the
    /// command that makes a new code.
    ConnectRefused { word: String, command: String },
    ConnectAnswerTitle { name: String },
    ConnectAnswerDetail { name: String },
    ConnectAddBrowser { name: String },
    ConnectMalformed,
    ConnectedFrom { place: String },

    // The connect screen's runners (ov-1873): each with whether it answers.
    RunnersTitle,
    NotHereTitle,
    ConnectTo,
    ConnectToRunner { name: String },
    CantConnect { name: String },
    /// `yes`, `no`, `unlisted` (the account says it doesn't take this
    /// browser), `checking`, or anything else for a check that didn't work.
    RunnerAnswers { answer: String },
    OrAnotherRunner,

    // A link that names its runner (ov-1885).
    FindingRunner,
    WhichRunner,
    WhichRunnerDetail { count: usize, name: String },
    OpenRunner,
    /// `at` is what tells it from another of its name: its host, or its install.
    OpenRunnerAt { name: String, at: String },
}

fn named(runner: Option<String>) -> String {
    runner.unwrap_or_else(|| "this runner".into())
}

pub fn words(say: Say) -> String {
    match say {
        Say::AddRunner => "Add Runner".into(),
        Say::GettingCommand => "Getting your command…".into(),
        Say::CommandExpired => "That command expired, so here’s a new one. Copy it again.".into(),
        Say::CommandUnavailable => "Far Cooler couldn’t make a command just now. Reload the page to try again.".into(),
        Say::CopyCommand => "Copy Command".into(),
        Say::CopyByHand => "Select It and Copy".into(),
        Say::CodeExpired => "That code expired, so here’s a new one. Scan or copy it again.".into(),
        Say::OwnPasskey { fingerprint } => format!("This browser’s passkey: {fingerprint}"),
        Say::NotInAccount => "You can open this runner here, but Far Cooler couldn’t add it to your account. Run a new command on it to finish.".into(),
        Say::AddedTitle { runner } => format!("{runner} is added"),
        Say::AddedDetail => "Touch your passkey to open its terminals and workspaces.".into(),
        Say::LastHeard { at, now } => last_heard(at, now),
        Say::SetUp => "Set Up".into(),
        Say::SetUpRunner { name } => format!("Set Up {name}"),
        Say::Invitations => "Invitations".into(),
        Say::Invitation { by, name, level } => invitation(by, &name, &level),
        Say::Decline => "Decline".into(),
        Say::DeclineRunner { name } => format!("Decline the Invitation to {name}"),
        Say::DevicesTitle { runner } => format!("Devices on {}", named(runner)),
        Say::DevicesDetail { runner } => {
            format!("These can open {}. Remove one you’ve lost or no longer use: it stops opening it at once.", named(runner))
        }
        Say::NoRunnerToList => "Connect to a runner to see its devices.".into(),
        Say::ThisBrowserRow { label } => format!("{label} (this browser)"),
        Say::RemoveButton { confirming } => remove_button(confirming).into(),
        Say::RemoveLabel { confirming, device } => format!("{} {device}", remove_button(confirming)),
        Say::Removing { device, runner } => format!("Removing {device} from {runner}. Verify with your passkey."),
        Say::Removed { device, done, failed, offline } => removed(&device, &done, failed, &offline),
        Say::SessionKeysDetail => {
            "After you touch your passkey, that browser opens the runner without it for 7 days. Revoke a key and the browser asks for its passkey again.".into()
        }
        Say::SessionKeyRow { label, runner, expires_at, now } => format!("{label} on {runner}, {}", expires(expires_at, now)),
        Say::RevokeButton => "Revoke".into(),
        Say::RevokeLabel { device, runner } => format!("Revoke {device} on {runner}"),
        Say::Revoked { device, runner } => format!("{device} needs its passkey to open {runner} again."),
        Say::CodeRefused { word } => code_refused(&word).into(),
        Say::NoCamera => "This browser couldn’t use a camera. Paste the code instead.".into(),
        Say::ConnectFirst => "Connect to a runner first.".into(),
        Say::Asking { name } => format!("{name} wants to open your runners. Check that it shows this passkey:"),
        Say::NotConnected { runners } => format!("Not connected now: {}. To include one, open it first.", runners.join(", ")),
        Say::ChooseRunner => "Choose at least one runner.".into(),
        Say::Adding { runner } => format!("Adding it to {runner}. Verify with your passkey."),
        Say::ReplyNotSent => "The runners added it, but Far Cooler couldn’t send it the answer. Make a new code on the new device and approve it again.".into(),
        Say::ConnectTitle { name } => format!("Connect {name}?"),
        Say::ConnectOrigin { created_at, now, place } => connect_origin(created_at, now, place),
        Say::ConnectDoes { name } => format!(
            "{name} will be able to send notifications to your phone and this browser, and will show in your runners. \
             Only connect a runner you started connecting yourself, in the last few minutes."
        ),
        Say::ConnectRefused { word, command } => match word.as_str() {
            "wrong" => format!("That code didn’t work. It may have expired or been used. Run `{command}` again for a new one."),
            "limited" => "That’s too many tries for now. Check the code on the runner, then try again later.".into(),
            _ => "Far Cooler couldn’t reach the relay. Check your connection, then try again.".into(),
        },
        Say::ConnectAnswerTitle { name } => format!("Now answer y on {name}"),
        Say::ConnectAnswerDetail { name } => format!("{name}’s terminal asks whether to connect to your account. Type y there to finish."),
        Say::ConnectAddBrowser { name } => format!(
            "Connecting puts {name} in your account, but it doesn’t let any browser in. Only a command run on the runner itself can, \
             so someone who gets into your account still can’t reach it. To open it here, select Add This Browser and run the command it shows on the runner."
        ),
        Say::ConnectMalformed => "Type the 8 letters the runner shows, like WDJB-MJHT.".into(),
        Say::ConnectedFrom { place } => format!("Connected from {place}"),
        Say::RunnersTitle => "Your Runners".into(),
        Say::NotHereTitle => "Not Set Up in This Browser".into(),
        Say::ConnectTo => "Connect".into(),
        Say::ConnectToRunner { name } => format!("Connect to {name}"),
        Say::CantConnect { name } => format!("Can’t connect to {name}"),
        Say::RunnerAnswers { answer } => runner_answers(&answer).into(),
        Say::OrAnotherRunner => "Or connect to another of your runners below.".into(),
        Say::FindingRunner => "Finding the runner…".into(),
        Say::WhichRunner => "Which runner?".into(),
        Say::WhichRunnerDetail { count, name } => format!("{count} of your runners are called “{name}”. Choose the one this link is for."),
        Say::OpenRunner => "Open".into(),
        Say::OpenRunnerAt { name, at } if at.is_empty() => format!("Open {name}"),
        Say::OpenRunnerAt { name, at } => format!("Open {name}, {at}"),
        Say::CheckCode { failed } => {
            let check = "Check that the new device shows this code, then select They Match there. If it shows another, remove it above.";
            std::iter::once(check.to_string()).chain(failed).collect::<Vec<_>>().join(" ")
        }
    }
}

fn connect_origin(created_at: i64, now: i64, place: Option<String>) -> String {
    let minutes = (now - created_at).max(0) / 60_000;
    let when = match minutes {
        0 => "just now".to_string(),
        1 => "1 minute ago".to_string(),
        n => format!("{n} minutes ago"),
    };
    let from = place.filter(|p| !p.is_empty()).map(|p| format!(" from {p}")).unwrap_or_default();
    format!("Requested {when}{from}.")
}

fn remove_button(confirming: bool) -> &'static str {
    if confirming { "Confirm Remove" } else { "Remove" }
}

/// An invitation says who asked and the two ways on, and never that the person
/// has access, because they don't (ov-1588).
fn invitation(by: Option<String>, name: &str, level: &str) -> String {
    let who = by.filter(|b| !b.trim().is_empty()).unwrap_or_else(|| "An admin".into());
    let level = if level == "viewer" { "a Viewer" } else { "a Member" };
    format!(
        "{who} invited you to {name} as {level}. The invitation doesn’t let you in by itself. \
         To open {name}, sign in to it over SSH and run the command below in its terminal, \
         or send the command to someone who can sign in to {name} and ask them to run it there."
    )
}

fn last_heard(at: Option<i64>, now: i64) -> String {
    let Some(at) = at else { return "Not heard from yet".into() };
    let minutes = (now - at).div_euclid(60_000);
    if minutes < 5 {
        return "Online now".into();
    }
    let ago = |n: i64, unit: &str| format!("Last heard from {n} {unit}{} ago", if n == 1 { "" } else { "s" });
    match minutes / 60 {
        0 => ago(minutes, "minute"),
        hours @ 1..48 => ago(hours, "hour"),
        hours => ago(hours / 24, "day"),
    }
}

/// How long a session key has, rounded down, so it never promises more.
fn expires(at: i64, now: i64) -> String {
    let minutes = (at - now).max(0) / 60_000;
    let left = |n: i64, unit: &str| format!("expires in {n} {unit}{}", if n == 1 { "" } else { "s" });
    match minutes / 60 {
        0 if minutes == 0 => "expires in less than a minute".into(),
        0 => left(minutes, "minute"),
        hours @ 1..24 => left(hours, "hour"),
        hours => left(hours / 24, "day"),
    }
}

/// Whether a runner answered the connect screen's check (ov-1873).
fn runner_answers(answer: &str) -> &'static str {
    match answer {
        "yes" => "Answering",
        "no" => "Not answering",
        "unlisted" => "Doesn’t list this browser",
        "checking" => "Checking…",
        _ => "Couldn’t check",
    }
}

/// A removal is said only for the runners it really left. With none, nothing
/// claims the device lost anything, and no other runner is named.
fn removed(device: &str, done: &[String], failed: Vec<String>, offline: &[String]) -> String {
    let mut out = Vec::new();
    if !done.is_empty() {
        out.push(format!("{device} can no longer open {}.", done.join(", ")));
    }
    out.extend(failed);
    if !done.is_empty() && !offline.is_empty() {
        out.push(format!(
            "This browser isn’t connected to {}. If {device} was added there, connect and remove it too.",
            offline.join(", ")
        ));
    }
    out.join(" ")
}

/// Why a pasted or scanned code can't be approved, by the ceremony's word.
fn code_refused(word: &str) -> &'static str {
    match word {
        "wrong_account" => "That code is for another account. Sign in to this account on the new device, then use its new code.",
        "not_a_browser" => "That isn’t a new browser’s code. On the new device, open Far Cooler, sign in and choose Approve From Another Device.",
        "wrong_target" => "That’s this browser’s own code. Use the one on the new device.",
        "channel" => "That code is from a different Far Cooler release. Open the same one on both devices.",
        "version" => "That code is from a newer Far Cooler. Reload this page, then try again.",
        _ => "That code couldn’t be read. Copy all of it, or scan it again.",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(request: &str) -> String {
        words(serde_json::from_str(request).unwrap())
    }

    #[test]
    fn a_runners_age_is_said_in_the_largest_unit_that_fits() {
        const MIN: i64 = 60_000;
        let at = |ago: i64| words(Say::LastHeard { at: Some(10_000 * MIN - ago * MIN), now: 10_000 * MIN });
        assert_eq!(said(r#"{"say":"last_heard","at":null,"now":0}"#), "Not heard from yet");
        assert_eq!(at(4), "Online now");
        assert_eq!(at(5), "Last heard from 5 minutes ago");
        assert_eq!(at(60), "Last heard from 1 hour ago");
        assert_eq!(at(47 * 60), "Last heard from 47 hours ago");
        assert_eq!(at(48 * 60), "Last heard from 2 days ago");
    }

    #[test]
    fn a_session_key_says_whose_it_is_where_and_for_how_long() {
        const MIN: i64 = 60_000;
        let row = |left: i64| words(Say::SessionKeyRow { label: "Chrome on Mac".into(), runner: "studio".into(), expires_at: 5 * MIN + left, now: 5 * MIN });
        assert_eq!(row(-MIN), "Chrome on Mac on studio, expires in less than a minute");
        assert_eq!(row(MIN), "Chrome on Mac on studio, expires in 1 minute");
        assert_eq!(row(90 * MIN), "Chrome on Mac on studio, expires in 1 hour");
        assert_eq!(row(7 * 24 * 60 * MIN - 1), "Chrome on Mac on studio, expires in 6 days");
        assert_eq!(said(r#"{"say":"revoke_label","device":"Chrome on Mac","runner":"studio"}"#), "Revoke Chrome on Mac on studio");
        assert_eq!(said(r#"{"say":"revoked","device":"Chrome on Mac","runner":"studio"}"#), "Chrome on Mac needs its passkey to open studio again.");
    }

    #[test]
    fn a_runner_is_said_to_answer_only_when_it_did() {
        let of = |answer: &str| said(&format!(r#"{{"say":"runner_answers","answer":"{answer}"}}"#));
        assert_eq!(of("yes"), "Answering");
        assert_eq!(of("no"), "Not answering");
        assert_eq!(of("unlisted"), "Doesn’t list this browser");
        assert_eq!(of("checking"), "Checking…");
        assert_eq!(of("unchecked"), "Couldn’t check");
        assert_eq!(said(r#"{"say":"connect_to_runner","name":"carson"}"#), "Connect to carson");
    }

    #[test]
    fn a_link_two_runners_fit_asks_which() {
        assert_eq!(said(r#"{"say":"which_runner"}"#), "Which runner?");
        assert_eq!(
            said(r#"{"say":"which_runner_detail","count":2,"name":"studio"}"#),
            "2 of your runners are called “studio”. Choose the one this link is for."
        );
        assert_eq!(said(r#"{"say":"open_runner"}"#), "Open");
        assert_eq!(said(r#"{"say":"open_runner_at","name":"Studio","at":"attic.lan"}"#), "Open Studio, attic.lan");
        assert_eq!(said(r#"{"say":"open_runner_at","name":"Studio","at":""}"#), "Open Studio");
    }

    #[test]
    fn a_removal_claims_only_the_runners_it_left() {
        let list = |names: &[&str]| names.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        let say = |done: &[&str], failed: &[&str], offline: &[&str]| {
            words(Say::Removed { device: "iPhone".into(), done: list(done), failed: list(failed), offline: list(offline) })
        };
        assert_eq!(say(&["studio"], &[], &[]), "iPhone can no longer open studio.");
        assert_eq!(
            say(&["studio"], &["mini refused."], &["box"]),
            "iPhone can no longer open studio. mini refused. This browser isn’t connected to box. If iPhone was added there, connect and remove it too."
        );
        assert_eq!(say(&[], &["studio refused."], &["box"]), "studio refused.");
    }

    #[test]
    fn an_invitation_says_it_grants_nothing_and_the_two_ways_on() {
        assert_eq!(
            said(r#"{"say":"invitation","by":"alice@example.test","name":"Studio","level":"member"}"#),
            "alice@example.test invited you to Studio as a Member. The invitation doesn’t let you in by itself. \
             To open Studio, sign in to it over SSH and run the command below in its terminal, \
             or send the command to someone who can sign in to Studio and ask them to run it there."
        );
        assert!(said(r#"{"say":"invitation","by":null,"name":"Studio","level":"viewer"}"#).starts_with("An admin invited you to Studio as a Viewer."));
        assert_eq!(said(r#"{"say":"decline_runner","name":"Studio"}"#), "Decline the Invitation to Studio");
    }

    #[test]
    fn each_refused_code_says_what_to_do_instead() {
        assert!(said(r#"{"say":"code_refused","word":"wrong_account"}"#).starts_with("That code is for another account."));
        assert!(said(r#"{"say":"code_refused","word":"anything else"}"#).starts_with("That code couldn’t be read."));
        assert_eq!(said(r#"{"say":"devices_title","runner":null}"#), "Devices on this runner");
    }

    #[test]
    fn connect_says_when_and_where_the_runner_asked() {
        let origin = |ms: i64| words(Say::ConnectOrigin { created_at: 0, now: ms, place: Some("Berlin, DE".into()) });
        assert_eq!(origin(10_000), "Requested just now from Berlin, DE.");
        assert_eq!(origin(60_000), "Requested 1 minute ago from Berlin, DE.");
        assert_eq!(origin(120_000), "Requested 2 minutes ago from Berlin, DE.");
        assert_eq!(said(r#"{"say":"connect_origin","created_at":0,"now":0,"place":null}"#), "Requested just now.");
    }

    #[test]
    fn connect_says_what_it_lets_in_and_how_to_add_this_browser() {
        assert_eq!(
            said(r#"{"say":"connect_does","name":"studio"}"#),
            "studio will be able to send notifications to your phone and this browser, and will show in your runners. \
             Only connect a runner you started connecting yourself, in the last few minutes."
        );
        assert_eq!(
            said(r#"{"say":"connect_refused","word":"wrong","command":"farcooler-canary runner connect"}"#),
            "That code didn’t work. It may have expired or been used. Run `farcooler-canary runner connect` again for a new one."
        );
        assert!(said(r#"{"say":"connect_refused","word":"limited","command":"x"}"#).starts_with("That’s too many tries"));
        assert!(said(r#"{"say":"connect_refused","word":"offline","command":"x"}"#).starts_with("Far Cooler couldn’t reach the relay."));
        let add = said(r#"{"say":"connect_add_browser","name":"studio"}"#);
        assert!(add.contains("doesn’t let any browser in"));
        assert!(add.contains("Only a command run on the runner itself can"));
        assert!(add.contains("select Add This Browser and run the command it shows on the runner"));
        // A long name is said once.
        assert_eq!(add.split("studio").count(), 2);
        assert_eq!(said(r#"{"say":"connect_answer_title","name":"studio"}"#), "Now answer y on studio");
        assert_eq!(said(r#"{"say":"connected_from","place":"Berlin, DE"}"#), "Connected from Berlin, DE");
    }
}
