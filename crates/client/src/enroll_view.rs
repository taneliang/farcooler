//! What the browser's runner, approval and Devices screens say (ov-1490,
//! ov-1907, R-112): the page names which sentence it needs and the runner data in it,
//! and draws what this answers.

use serde::Deserialize;

/// One sentence or label, with the data it is about.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "say", rename_all = "snake_case")]
pub enum Say {
    // The two doors (ov-1907): a runner is added once, a runner lets a
    // browser in, and this browser's own code.
    AddNewRunner,
    AddNewLead,
    CheckingRunners,
    OpenHere,
    OpenHereRunner { name: String },
    LetInTitle { name: String },
    LetInLead { name: String },
    /// An admin's invitation to someone else's runner (ov-1588).
    InvitedLead { name: String, by: Option<String> },
    FromTerminal { name: String },
    FromBrowser { name: String },
    /// The step that runs the command: on the runner `name`, or on a computer
    /// that isn't in the account yet.
    RunCommand { name: Option<String> },
    WaitingFor { name: Option<String> },
    /// The command ran on `ran`, not the runner chosen; `listed` says whether
    /// `ran` is in the account already.
    OtherTitle { ran: String, chosen: String },
    OtherDetail { ran: String, chosen: String, listed: bool },
    GoBackTo { name: String },
    TakeInstead { name: String, listed: bool },
    GettingCommand,
    CommandExpired,
    CommandUnavailable,
    CopyCommand,
    CopyByHand,
    CodeExpired,
    OwnPasskey { fingerprint: String },
    /// The runner took this browser, and the account never heard of it.
    NotInAccount,

    // A browser with no passkey here, on an account that has one (ov-2037).
    // The page can't ask whether the password manager holds it.
    /// `replaces`: the account has a passkey the page can't name, which a new
    /// one made here could take the place of.
    PasskeyHereOrElsewhere { replaces: bool },
    UsePasskeyElsewhere,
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
    /// When a device last opened a connection to a runner (ov-1911); `at` is 0
    /// for none noted, both in milliseconds.
    DeviceUsed { at: i64, now: i64 },
    RemoveButton { confirming: bool },
    RemoveLabel { confirming: bool, device: String },
    Removing { device: String, runner: String },
    /// What a removal did: the runners it left, why any other refused, and
    /// the ones this browser isn't connected to, which still let it in.
    Removed { device: String, done: Vec<String>, failed: Vec<String>, offline: Vec<String> },

    // The browsers' session keys, under Devices (ov-1899).
    SessionKeysDetail,
    /// Both times are in milliseconds.
    SessionKeyRow { label: String, runner: String, created_at: i64, last_used_at: i64, expires_at: i64, now: i64 },
    RevokeButton,
    RevokeLabel { device: String, runner: String },
    Revoked { device: String, runner: String },

    // Phones whose keys last until they are revoked, under Devices (ov-2167).
    PhonesDetail,
    /// `opens` names each runner it has a key on, once for each key: a phone
    /// has one on each. `last_used_at` is its latest on any, in milliseconds.
    PhoneRow { label: String, opens: Vec<String>, last_used_at: i64, now: i64 },
    PhoneRevokeLabel { label: String },
    /// What Revoke did: the runners it left, why any other refused, and the
    /// ones this browser isn't connected to, which may still let it in.
    PhoneRevoked { label: String, done: Vec<String>, failed: Vec<String>, offline: Vec<String> },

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
    /// The device just approved has opened a runner (ov-2037).
    DeviceAdded { device: String, runner: String, failed: Vec<String> },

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
    /// A code whose runner the account already lists (ov-1907).
    AlreadyTitle { name: String },
    AlreadyDetail { name: String },
    AlreadyHint { name: String },
    ConnectMalformed,
    ConnectedFrom { place: String },

    // The connect screen's runners (ov-1873): each with whether it answers.
    RunnersTitle,
    NotHereTitle,
    ConnectTo,
    ConnectToRunner { name: String },
    // Reopening to the last runner (ov-1930): the plain Connect screen's line, and the page for one that is gone or refuses.
    TouchToSignIn,
    LastRunner,
    ChooseInstead,
    AddAgain,
    RunnerGone { name: String },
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
        Say::AddNewRunner => "Add a New Runner".into(),
        Say::AddNewLead => "For a computer that isn’t in your account yet. You do this once for each computer.".into(),
        Say::CheckingRunners => "Checking your runners…".into(),
        Say::OpenHere => "Open in This Browser".into(),
        Say::OpenHereRunner { name } => format!("Open {name} in This Browser"),
        Say::LetInTitle { name } => format!("Let This Browser Into {name}"),
        Say::LetInLead { name } => format!("{name} is already in your account, so there’s nothing to add or connect again. It only has to let this browser in, once."),
        Say::InvitedLead { name, by } => format!(
            "{} invited you to {name}. The invitation doesn’t let you in by itself: {name} has to let this browser in, once. \
             If you can’t sign in to {name}, send the command to someone who can and ask them to run it there.",
            by.filter(|b| !b.trim().is_empty()).unwrap_or_else(|| "An admin".into())
        ),
        Say::FromTerminal { name } => format!("From {name}’s Terminal"),
        Say::FromBrowser { name } => format!("From a Browser That Opens {name}"),
        Say::RunCommand { name: Some(name) } => format!("In a terminal on {name}, run this command. It lets this browser in and changes nothing else."),
        Say::RunCommand { name: None } => "In a terminal on that computer, run this command. It adds the computer to your account and lets this browser in, both at once.".into(),
        Say::WaitingFor { name } => format!("Waiting for {}. A code appears here to check.", name.as_deref().unwrap_or("the computer")),
        Say::OtherTitle { ran, chosen } => format!("This is {ran}, not {chosen}"),
        Say::OtherDetail { ran, chosen, listed } => {
            let holds = if listed { "which is already in your account" } else { "which isn’t in your account yet" };
            format!("You chose {chosen}, but the command ran on {ran}, {holds}. To open {chosen}, run the command on {chosen}.")
        }
        Say::GoBackTo { name } => format!("Go Back to {name}"),
        Say::TakeInstead { name, listed: false } => format!("Add {name} Instead"),
        Say::TakeInstead { name, listed: true } => format!("Open {name} Instead"),
        Say::GettingCommand => "Getting your command…".into(),
        Say::CommandExpired => "That command expired, so here’s a new one. Copy it again.".into(),
        Say::CommandUnavailable => "Far Cooler couldn’t make a command just now. Reload the page to try again.".into(),
        Say::CopyCommand => "Copy Command".into(),
        Say::CopyByHand => "Select It and Copy".into(),
        Say::CodeExpired => "That code expired, so here’s a new one. Scan or copy it again.".into(),
        Say::OwnPasskey { fingerprint } => format!("This browser’s passkey: {fingerprint}"),
        Say::NotInAccount => "Far Cooler couldn’t tell your runner that the codes matched, so it hasn’t let this browser in. Here’s a new command.".into(),
        Say::PasskeyHereOrElsewhere { replaces } => {
            let ask = "Far Cooler can’t tell whether this browser already has your passkey from another device. If it might, choose Use a Passkey From Another Device. If not, make one here.";
            let cost = " If this browser’s password manager does hold one, a new passkey replaces it there, and your other browsers that use it stop connecting to your runners until you add them again.";
            format!("{ask}{}", if replaces { cost } else { "" })
        }
        Say::UsePasskeyElsewhere => "Use a Passkey From Another Device".into(),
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
        Say::DeviceUsed { at, now } => device_used(at, now),
        Say::ThisBrowserRow { label } => format!("{label} (this browser)"),
        Say::RemoveButton { confirming } => remove_button(confirming).into(),
        Say::RemoveLabel { confirming, device } => format!("{} {device}", remove_button(confirming)),
        Say::Removing { device, runner } => format!("Removing {device} from {runner}. Verify with your passkey."),
        Say::Removed { device, done, failed, offline } => removed(&device, &done, failed, &offline),
        Say::SessionKeysDetail => {
            "After you touch your passkey, that browser opens the runner without it for 7 days. Revoke a key and the browser asks for its passkey again.".into()
        }
        Say::SessionKeyRow { label, runner, created_at, last_used_at, expires_at, now } => {
            format!("{label} on {runner}. Created {}, last used {}, {}", ago(created_at, now), ago(last_used_at, now), expires(expires_at, now))
        }
        Say::RevokeButton => "Revoke".into(),
        Say::RevokeLabel { device, runner } => format!("Revoke {device} on {runner}"),
        Say::Revoked { device, runner } => format!("{device} needs its passkey to open {runner} again."),
        Say::PhonesDetail => {
            "Each keeps a key in its own secure hardware, and opens these runners without its passkey until you revoke it. Lost one? Revoke it here.".into()
        }
        Say::PhoneRow { label, opens, last_used_at, now } => {
            let mut runners: Vec<(String, usize)> = Vec::new();
            for runner in opens {
                match runners.iter_mut().find(|(name, _)| *name == runner) {
                    Some((_, keys)) => *keys += 1,
                    None => runners.push((runner, 1)),
                }
            }
            let named: Vec<String> = runners.into_iter().map(|(name, keys)| if keys == 1 { name } else { format!("{name} ({keys} keys)") }).collect();
            format!("{label}. Opens {}. Last used {}", named.join(", "), ago(last_used_at, now))
        }
        Say::PhoneRevokeLabel { label } => format!("Revoke {label}"),
        Say::PhoneRevoked { label, done, failed, offline } => phone_revoked(&label, &done, failed, &offline),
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
             so someone who gets into your account still can’t reach it. To open it here, select Let This Browser In and run the command it shows on the runner."
        ),
        Say::AlreadyTitle { name } => format!("{name} Is Already in Your Account"),
        Say::AlreadyDetail { name } => format!("You don’t need to connect it again. Connecting doesn’t let a browser in, so it wouldn’t help this one open {name}."),
        Say::AlreadyHint { name } => format!("Connect again only if {name} stopped sending notifications. To leave it as it is, press Control-C in {name}’s terminal."),
        Say::ConnectMalformed => "Type the 8 letters the runner shows, like WDJB-MJHT.".into(),
        Say::ConnectedFrom { place } => format!("Connected from {place}"),
        Say::RunnersTitle => "Your Runners".into(),
        Say::NotHereTitle => "Not Set Up in This Browser".into(),
        Say::ConnectTo => "Connect".into(),
        Say::ConnectToRunner { name } => format!("Connect to {name}"),
        Say::TouchToSignIn => "You’ll touch your passkey to sign in.".into(),
        Say::LastRunner => "The runner you used last".into(),
        Say::ChooseInstead => "Choose a runner to open instead.".into(),
        Say::AddAgain => "Add Again".into(),
        Say::RunnerGone { name } => format!("{name} is no longer available to this browser"),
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
        Say::DeviceAdded { device, runner, failed } => {
            std::iter::once(format!("{device} was added, and it opens {runner} now.")).chain(failed).collect::<Vec<_>>().join(" ")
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
         Choose Open in This Browser for the command that {name} has to run."
    )
}

/// Said beside a device on a runner's list, so a passkey that never signs in
/// there can be told from one that does. A runner notes it from the day it
/// had this build, so "none noted" is not "never".
fn device_used(at: i64, now: i64) -> String {
    if at <= 0 {
        return "No use noted yet".into();
    }
    let minutes = (now - at).div_euclid(60_000);
    let ago = |n: i64, unit: &str| format!("Last used {n} {unit}{} ago", if n == 1 { "" } else { "s" });
    match minutes {
        ..2 => "Last used just now".into(),
        2..120 => ago(minutes, "minute"),
        _ => match minutes / 60 {
            hours @ ..48 => ago(hours, "hour"),
            hours => ago(hours / 24, "day"),
        },
    }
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

/// How long since `at` (ms; 0 is none noted), for a session key's row (ov-1944).
fn ago(at: i64, now: i64) -> String {
    if at <= 0 {
        return "never".into();
    }
    let minutes = (now - at).max(0) / 60_000;
    let unit = |n: i64, unit: &str| format!("{n} {unit}{} ago", if n == 1 { "" } else { "s" });
    match minutes {
        0..2 => "just now".into(),
        2..120 => unit(minutes, "minute"),
        _ => match minutes / 60 {
            hours @ ..48 => unit(hours, "hour"),
            hours => unit(hours / 24, "day"),
        },
    }
}

/// One session key to be named among the others listed with it (ov-2037).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyToName {
    pub fingerprint: String,
    /// The browser's own name for itself, as it enrolled the key.
    pub label: String,
    /// The name its device was approved under. A synced passkey is one device
    /// in several browsers, so this can be another browser's.
    pub device: String,
    pub runner: String,
    /// Milliseconds; 0 from a runner that doesn't say.
    pub created_at: i64,
    pub here: bool,
}

/// What to call each of `keys`, in their order, so that no two on one runner
/// read the same: the browser's name, the name it was approved under when that
/// is another, then "this browser", or the day it was added when another key
/// shares the name, or the end of the key's fingerprint when the day is shared
/// too. `utc_offset_minutes` puts the days in the person's own time zone.
pub fn session_key_names(keys: &[KeyToName], now: i64, utc_offset_minutes: i64) -> Vec<String> {
    let day = |at: i64| (at + utc_offset_minutes * 60_000).div_euclid(24 * 60 * 60_000);
    let added = |key: &KeyToName| match day(now) - day(key.created_at) {
        _ if key.created_at <= 0 => None,
        ..=0 => Some("added today".to_string()),
        1 => Some("added yesterday".to_string()),
        days => Some(format!("added {days} days ago")),
    };
    let mut parts: Vec<Vec<String>> = keys
        .iter()
        .map(|key| {
            let approved = (!key.device.is_empty() && key.device != key.label).then(|| format!("approved as {}", key.device));
            approved.into_iter().chain(key.here.then(|| "this browser".to_string())).collect()
        })
        .collect();
    // Which of `keys` another on the same runner shares its words so far with.
    let shared = |parts: &[Vec<String>], but_for: &str| -> Vec<bool> {
        let said = |at: usize| (&keys[at].runner, &keys[at].label, parts[at].iter().filter(|p| *p != but_for).collect::<Vec<_>>());
        (0..keys.len()).map(|at| (0..keys.len()).any(|other| other != at && said(other) == said(at))).collect()
    };
    // Beside this browser's own row, a twin still says when it was added.
    for (at, twin) in shared(&parts, "this browser").into_iter().enumerate() {
        if twin && !keys[at].here {
            parts[at].extend(added(&keys[at]));
        }
    }
    for (at, twin) in shared(&parts, "").into_iter().enumerate() {
        if twin {
            let tail: Vec<char> = keys[at].fingerprint.chars().collect();
            parts[at].push(format!("key ending {}", tail[tail.len().saturating_sub(6)..].iter().collect::<String>()));
        }
    }
    keys.iter().zip(parts).map(|(key, parts)| if parts.is_empty() { key.label.clone() } else { format!("{} ({})", key.label, parts.join(", ")) }).collect()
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

fn phone_revoked(label: &str, done: &[String], failed: Vec<String>, offline: &[String]) -> String {
    let mut out = Vec::new();
    if !done.is_empty() {
        out.push(format!("{label} needs its passkey to open {} again.", done.join(", ")));
    }
    out.extend(failed);
    if !offline.is_empty() {
        out.push(format!("This browser isn’t connected to {}. {label} may still open it: connect, then revoke it there too.", offline.join(", ")));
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
        let row = |left: i64| {
            words(Say::SessionKeyRow { label: "Chrome on Mac".into(), runner: "studio".into(), created_at: 5 * MIN, last_used_at: 0, expires_at: 5 * MIN + left, now: 5 * MIN })
        };
        assert_eq!(row(-MIN), "Chrome on Mac on studio. Created just now, last used never, expires in less than a minute");
        assert_eq!(row(MIN), "Chrome on Mac on studio. Created just now, last used never, expires in 1 minute");
        assert_eq!(row(90 * MIN), "Chrome on Mac on studio. Created just now, last used never, expires in 1 hour");
        assert_eq!(row(7 * 24 * 60 * MIN - 1), "Chrome on Mac on studio. Created just now, last used never, expires in 6 days");
        let aged = words(Say::SessionKeyRow { label: "Safari".into(), runner: "studio".into(), created_at: 10_000 * MIN - 50 * 60 * MIN, last_used_at: 10_000 * MIN - 90 * MIN, expires_at: 10_000 * MIN + 60 * MIN, now: 10_000 * MIN });
        assert_eq!(aged, "Safari on studio. Created 2 days ago, last used 90 minutes ago, expires in 1 hour");
        assert_eq!(said(r#"{"say":"revoke_label","device":"Chrome on Mac","runner":"studio"}"#), "Revoke Chrome on Mac on studio");
        assert_eq!(said(r#"{"say":"revoked","device":"Chrome on Mac","runner":"studio"}"#), "Chrome on Mac needs its passkey to open studio again.");
    }

    /// ov-2167: a phone is one row wherever it has keys, and a lost one is
    /// said to be still let in by the runners Revoke couldn't reach.
    #[test]
    fn a_phone_says_what_it_opens_and_what_revoking_it_left() {
        const HOUR: i64 = 60 * 60_000;
        let row = |opens: &[&str], last_used_at| words(Say::PhoneRow { label: "iPhone app".into(), opens: opens.iter().map(ToString::to_string).collect(), last_used_at, now: 100 * HOUR });
        assert_eq!(row(&["studio", "mini"], 97 * HOUR), "iPhone app. Opens studio, mini. Last used 3 hours ago");
        assert_eq!(row(&["studio", "mini", "studio"], 0), "iPhone app. Opens studio (2 keys), mini. Last used never");
        assert_eq!(said(r#"{"say":"phone_revoke_label","label":"iPhone app"}"#), "Revoke iPhone app");
        assert_eq!(said(r#"{"say":"phone_revoked","label":"iPhone app","done":["studio","mini"],"failed":[],"offline":[]}"#), "iPhone app needs its passkey to open studio, mini again.");
        assert_eq!(
            said(r#"{"say":"phone_revoked","label":"iPhone app","done":[],"failed":["No."],"offline":["attic"]}"#),
            "No. This browser isn’t connected to attic. iPhone app may still open it: connect, then revoke it there too."
        );
    }

    #[test]
    fn no_two_session_keys_on_a_runner_read_the_same() {
        const HOUR: i64 = 60 * 60_000;
        // 01:00 UTC on day 10.
        let now = (10 * 24 + 1) * HOUR;
        let key = |fingerprint: &str, label: &str, device: &str, ago: i64, here: bool| KeyToName {
            fingerprint: fingerprint.into(),
            label: label.into(),
            device: device.into(),
            runner: "studio".into(),
            created_at: now - ago * HOUR,
            here,
        };
        let named = |keys: &[KeyToName], offset: i64| session_key_names(keys, now, offset);
        // The laptop, and the tablet its passkey is synced to.
        assert_eq!(
            named(&[key("SHA256:aaaaaa1", "Chrome on Linux", "Chrome on Linux", 0, true), key("SHA256:bbbbbb2", "Chrome on Linux", "Chrome on Linux", 0, false)], 0),
            ["Chrome on Linux (this browser)", "Chrome on Linux (added today)"]
        );
        // A name nothing shares stands alone, and one approved under another name says it.
        assert_eq!(
            named(&[key("SHA256:a", "Chrome on Android", "Chrome on Android", 0, false), key("SHA256:b", "Safari on iPhone", "Safari on Mac", 0, false)], 0),
            ["Chrome on Android", "Safari on iPhone (approved as Safari on Mac)"]
        );
        // The day is the person's own: two hours ago was yesterday in UTC, and today at UTC+8.
        let two = [key("SHA256:aaaaaa1", "Edge on Mac", "Edge on Mac", 2, false), key("SHA256:bbbbbb2", "Edge on Mac", "Edge on Mac", 72, false)];
        assert_eq!(named(&two, 0), ["Edge on Mac (added yesterday)", "Edge on Mac (added 3 days ago)"]);
        assert_eq!(named(&two, 8 * 60), ["Edge on Mac (added today)", "Edge on Mac (added 3 days ago)"]);
        // The same day, or a runner that doesn't say when: the key's own end.
        let same = [key("SHA256:aaaaaa1", "Edge on Mac", "Edge on Mac", 0, false), key("SHA256:bbbbbb2", "Edge on Mac", "Edge on Mac", 0, false)];
        assert_eq!(named(&same, 0), ["Edge on Mac (added today, key ending aaaaa1)", "Edge on Mac (added today, key ending bbbbb2)"]);
        let silent: Vec<KeyToName> = same.iter().cloned().map(|k| KeyToName { created_at: 0, ..k }).collect();
        assert_eq!(named(&silent, 0), ["Edge on Mac (key ending aaaaa1)", "Edge on Mac (key ending bbbbb2)"]);
        // The row names its runner, so one browser's keys on two runners need nothing more.
        let elsewhere = KeyToName { runner: "mini".into(), ..same[1].clone() };
        assert_eq!(named(&[same[0].clone(), elsewhere], 0), ["Edge on Mac", "Edge on Mac"]);
    }

    #[test]
    fn a_new_browser_is_told_what_the_page_cannot_know() {
        let plain = said(r#"{"say":"passkey_here_or_elsewhere","replaces":false}"#);
        assert!(plain.contains("can’t tell whether this browser already has your passkey"));
        assert!(plain.contains(&said(r#"{"say":"use_passkey_elsewhere"}"#)), "the button it names is the one shown");
        assert!(!plain.contains("replaces"));
        assert!(said(r#"{"say":"passkey_here_or_elsewhere","replaces":true}"#).contains("a new passkey replaces it there"));
        assert_eq!(said(r#"{"say":"device_added","device":"Chrome on Android","runner":"studio","failed":[]}"#), "Chrome on Android was added, and it opens studio now.");
    }

    #[test]
    fn a_device_says_when_it_was_last_used_on_a_runner() {
        const MIN: i64 = 60_000;
        let at = |ago: i64| words(Say::DeviceUsed { at: 10_000 * MIN - ago * MIN, now: 10_000 * MIN });
        assert_eq!(words(Say::DeviceUsed { at: 0, now: 10_000 * MIN }), "No use noted yet");
        assert_eq!(at(1), "Last used just now");
        assert_eq!(at(90), "Last used 90 minutes ago");
        assert_eq!(at(3 * 60), "Last used 3 hours ago");
        assert_eq!(at(50 * 60), "Last used 2 days ago");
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
        assert_eq!(said(r#"{"say":"runner_gone","name":"carson"}"#), "carson is no longer available to this browser");
        assert_eq!(said(r#"{"say":"touch_to_sign_in"}"#), "You’ll touch your passkey to sign in.");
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
    fn the_two_doors_name_the_runner() {
        assert_eq!(said(r#"{"say":"let_in_title","name":"carson"}"#), "Let This Browser Into carson");
        assert_eq!(said(r#"{"say":"other_title","ran":"studio","chosen":"carson"}"#), "This is studio, not carson");
        assert_eq!(
            said(r#"{"say":"other_detail","ran":"studio","chosen":"carson","listed":false}"#),
            "You chose carson, but the command ran on studio, which isn’t in your account yet. To open carson, run the command on carson."
        );
        assert!(said(r#"{"say":"other_detail","ran":"studio","chosen":"carson","listed":true}"#).contains("which is already in your account"));
        assert_eq!(said(r#"{"say":"take_instead","name":"studio","listed":false}"#), "Add studio Instead");
        assert_eq!(said(r#"{"say":"take_instead","name":"studio","listed":true}"#), "Open studio Instead");
        assert_eq!(said(r#"{"say":"run_command","name":"carson"}"#), "In a terminal on carson, run this command. It lets this browser in and changes nothing else.");
        assert_eq!(said(r#"{"say":"waiting_for","name":null}"#), "Waiting for the computer. A code appears here to check.");
        assert!(said(r#"{"say":"invited_lead","name":"carson","by":null}"#).starts_with("An admin invited you to carson."));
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
             Choose Open in This Browser for the command that Studio has to run."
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
        assert!(add.contains("select Let This Browser In and run the command it shows on the runner"));
        // A long name is said once.
        assert_eq!(add.split("studio").count(), 2);
        assert_eq!(said(r#"{"say":"connect_answer_title","name":"studio"}"#), "Now answer y on studio");
        assert_eq!(said(r#"{"say":"connected_from","place":"Berlin, DE"}"#), "Connected from Berlin, DE");
    }
}
