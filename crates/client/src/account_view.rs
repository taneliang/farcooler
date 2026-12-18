//! What the web app's Account sheet says (ov-1549, R-112): the account's
//! devices, app installs and runners, as the relay's `account/web/overview`
//! lists them, and every word about removing one or signing out everywhere.
//! The page owns the DOM, the passkey and the calls; this owns the words and
//! which rows may be removed.
//!
//! Every name here came from another device or a runner, so the page sets
//! them as text, never as markup.

use serde_json::{Value, json};

const MINUTE: i64 = 60_000;

/// The whole sheet, from the relay's overview (`Value::Null` before it has
/// one, for the loading words), this browser's key fingerprint (so its own
/// row says so), and the time now in milliseconds.
pub fn view(overview: &Value, here: Option<&str>, now: i64) -> Value {
    let list = |key: &str| overview.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    // The relay lists a browser as `kind: "browser"`, a Mac app by its second
    // key and a phone app otherwise (account-web.ts). Removing an app device
    // while no browser is left would leave nothing to sign in with.
    let raw = list("devices");
    let web_left = raw.iter().any(|d| d.get("kind").and_then(Value::as_str) == Some("browser"));
    let last = raw.len() == 1;
    let devices: Vec<Value> = raw.iter().map(|d| device(d, here, now, web_left, last)).collect();
    let installs: Vec<Value> = list("installs").iter().map(|i| install(i, now)).collect();
    let runners: Vec<Value> = list("runners").iter().map(|r| runner(r, now)).collect();
    let email = overview.get("email").and_then(Value::as_str).filter(|e| !e.is_empty());
    json!({
        "title": "Account",
        "close": "Close",
        "loading": "Loading your devices and runners…",
        "loadFailed": "Far Cooler couldn’t load your devices and runners. Check your connection, then close this and open it again.",
        "signedInAs": email.map(|e| format!("Signed in as {e}")).unwrap_or_default(),
        "remove": "Remove",
        "cancel": "Cancel",
        "asking": "Touch your passkey and verify it’s you to remove it.",
        "sections": [
            section("Devices", "Browsers and apps that can open your runners.", "No devices yet.", devices),
            section("Notifications", "App installs that get this account’s notifications. Removing one stops them right away.", "No apps get notifications.", installs),
            section("Runners", "The computers your agents work on.", "No runners yet.", runners),
        ],
        "everywhere": {
            "title": "Sessions",
            "detail": "Ending every session signs your account out on every browser and app, this one included, and stops every app’s notifications. Your devices and runners stay; sign in again to keep using them.",
            "button": "End Every Session",
            "asking": "Touch your passkey and verify it’s you to end every session.",
            "done": "Every session on your account has ended.",
            "doneIncomplete": "Every session on your account has ended here. A few may take some minutes to end everywhere.",
        },
        "refusals": REFUSALS.iter().map(|w| (w.to_string(), Value::from(refusal(w)))).collect::<serde_json::Map<_, _>>(),
        "invitations": invitations(),
        "rename": rename(),
    })
}

/// The words for renaming a runner in place (ov-1719), for whoever may: its
/// team's admin, or its owner or admin. A name only tells runners apart for a
/// person; nothing dials by it.
fn rename() -> Value {
    json!({
        "open": "Rename",
        "label": "Runner name",
        "save": "Save",
        "cancel": "Cancel",
        "saving": "Renaming…",
        "done": "Renamed.",
        "refusals": {
            "name": "Enter a name of up to 80 characters.",
            "name_taken": "Another runner in this team already has that name. Choose another.",
            "not_admin": "Only an admin of this runner or its team can rename it.",
            "gone": "This runner is gone from your account.",
            "signed_out": refusal("signed_out"),
            "unreachable": refusal("unreachable"),
        },
    })
}

/// The words for a runner's invitations (ov-1588), shown on its row to
/// whoever may give one. An invitation grants nothing, so nothing here says
/// it gives access: the person gets on when their browser is added on the
/// runner itself.
fn invitations() -> Value {
    json!({
        "open": "Invite",
        "lead": "An invitation shows a teammate how to get on this runner. It doesn’t let them in by itself: they get on once their browser is added on the runner, from its own terminal.",
        "loading": "Loading invitations…",
        "loadFailed": "Far Cooler couldn’t load the invitations. Check your connection, then try again.",
        "none": "No one is invited yet.",
        "nobody": "Everyone else in this team owns this runner or is invited already.",
        "who": "Teammate",
        "level": "Invite As",
        "levels": { "member": "Member", "viewer": "Viewer" },
        "invitedAs": { "member": "Invited as a Member", "viewer": "Invited as a Viewer" },
        "unnamed": "A teammate",
        "send": "Send Invitation",
        "sent": "Invited. They’ll see how to get on this runner when they next open Far Cooler and choose Add a New Runner.",
        "takeBack": "Take Back",
        "takenBack": "Invitation taken back.",
        "failed": "Far Cooler couldn’t change the invitations. Check your connection, then try again.",
    })
}

/// The words the page may be refused with: the relay's, and the page's own
/// (`declined`, `no_passkey`, `unreachable`). `not_admin` is said by the
/// runner's own row, which names its team.
pub const REFUSALS: [&str; 9] = ["declined", "proof", "assertion", "unconfirmed", "challenge", "gone", "signed_out", "no_passkey", "unreachable"];

/// What a refused or failed change says, in plain words. Any word not known
/// here reads as the relay being out of reach: nothing changed either way.
pub fn refusal(word: &str) -> &'static str {
    match word {
        "declined" => "Far Cooler didn’t get your passkey, so nothing changed. Try again, and follow your browser’s prompt.",
        "proof" | "assertion" => {
            "Far Cooler couldn’t verify it was you, so nothing changed. Try again, and unlock your passkey with your fingerprint, face or PIN when your browser asks."
        }
        "unconfirmed" => {
            "This browser’s passkey isn’t one of your account’s devices any more, so it can’t make changes here. Sign out and back in to make a new one."
        }
        "challenge" => "That took too long, so nothing changed. Try again.",
        "gone" => "It was already gone.",
        "signed_out" => "You’re signed out. Sign in again to manage your account.",
        "no_passkey" => "This browser has no passkey for Far Cooler, so it can’t make changes here. Use a browser or device that already opens your runners.",
        _ => "Far Cooler couldn’t reach your account, so nothing changed. Check your connection and try again.",
    }
}

fn section(title: &str, lead: &str, empty: &str, rows: Vec<Value>) -> Value {
    json!({ "title": title, "lead": if rows.is_empty() { empty } else { lead }, "rows": rows })
}

fn text<'a>(value: &'a Value, key: &str, fallback: &'a str) -> &'a str {
    value.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty()).unwrap_or(fallback)
}

fn id(value: &Value) -> String {
    match value.get("id") {
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
        None => String::new(),
    }
}

/// "Seen 5 minutes ago". `never` when there is no time.
fn seen(at: Option<i64>, now: i64, never: &str) -> String {
    let Some(at) = at else { return never.into() };
    let minutes = (now - at).max(0) / MINUTE;
    let ago = |n: i64, unit: &str| format!("Seen {n} {unit}{} ago", if n == 1 { "" } else { "s" });
    match minutes {
        0 => "Seen just now".into(),
        1..60 => ago(minutes, "minute"),
        60..1440 => ago(minutes / 60, "hour"),
        _ => ago(minutes / 1440, "day"),
    }
}

fn at(value: &Value) -> Option<i64> {
    value.get("lastSeenAt").and_then(Value::as_f64).map(|ms| ms as i64)
}

/// One row: what the page shows and what Remove sends.
#[allow(clippy::too_many_arguments)]
fn row(action: &str, id: String, route: &str, field: &str, name: &str, detail: String, badge: Option<&str>, why: Option<String>, effect: &str) -> Value {
    json!({
        "action": action,
        "id": id,
        "route": route,
        "field": field,
        "name": name,
        "detail": detail,
        "badge": badge,
        "why": why,
        "confirm": format!("Remove “{name}”? {effect}"),
        "removed": format!("Removed “{name}”."),
    })
}

/// Removing this browser, or the account's only device, is allowed (ov-1561):
/// signing in is the whole of a device's standing (ov-1601), so the session
/// stays and a new passkey made under it is on the account at once. The
/// relay's test shows that way back in (account-web.test.ts, "the account's
/// last device"); the row says it before the touch.
fn device(d: &Value, here: Option<&str>, now: i64, web_left: bool, last: bool) -> Value {
    let mine = here.is_some_and(|h| d.get("fingerprint").and_then(Value::as_str) == Some(h));
    let kind = match d.get("kind").and_then(Value::as_str) {
        Some("browser") => "Browser",
        Some("mac") => "Mac app",
        Some("phone") => "Phone app",
        _ => "Device",
    };
    let badge = mine.then_some("This browser");
    let effect = match (mine, last) {
        (true, true) => {
            "It’s your account’s only device. This browser won’t open your runners any more. To use it again, sign out and back in here to make a new passkey, then add it to your runners as you would a new browser."
        }
        (true, false) => {
            "This browser won’t open your runners any more. To use it again, sign out and back in here to make a new passkey, then add it to your runners as you would a new browser."
        }
        (false, true) => {
            "It’s your account’s only device. It won’t open your runners any more, and any connection it has open now ends. To get back in, sign in on any browser to make a new passkey."
        }
        (false, false) => "It won’t open your runners any more, and any connection it has open now ends.",
    };
    // The key's fingerprint, first characters, as the runner's own list names
    // the same passkey (`ssh-keygen -lf`), so a stale one can be matched (ov-1911).
    let key = d.get("fingerprint").and_then(Value::as_str).and_then(|f| f.strip_prefix("SHA256:")).map(|f| format!(" · {}", f.chars().take(8).collect::<String>())).unwrap_or_default();
    let detail = format!("{kind} · {}{key}", seen(at(d), now, "Not seen yet"));
    let is_app = matches!(d.get("kind").and_then(Value::as_str), Some("mac" | "phone"));
    let why = (is_app && !web_left)
        .then(|| "No browser is on this account, so removing an app would leave nothing to sign in with. Add a browser first.".to_string());
    row("remove-device", id(d), "devices/remove", "device", text(d, "label", "A device"), detail, badge, why, effect)
}

fn install(i: &Value, now: i64) -> Value {
    let kind = match i.get("kind").and_then(Value::as_str) {
        Some("apple") => "iPhone, iPad or Mac app",
        Some("android") => "Android app",
        _ => "App",
    };
    let detail = format!("{kind} · {}", seen(at(i), now, "Not seen yet"));
    let effect = "It stops getting notifications from this account. If the app is still signed in, it starts again the next time it opens.";
    row("remove-install", id(i), "installs/remove", "install", text(i, "label", "An app"), detail, None, None, effect)
}

fn runner(r: &Value, now: i64) -> Value {
    let team = r.get("team").and_then(Value::as_str).filter(|t| !t.is_empty());
    let pairing = r.get("pairing").and_then(Value::as_bool) == Some(true);
    let kind = match (pairing, team) {
        (true, _) => "Older pairing".to_string(),
        (false, Some(team)) => format!("Runner in {team}"),
        (false, None) => "Runner".to_string(),
    };
    // Only a team's admin removes a runner; a Member is told so, and the
    // relay refuses them before any passkey is asked.
    let why = (r.get("removable").and_then(Value::as_bool) != Some(true))
        .then(|| format!("Only an admin of {} can remove this runner.", team.unwrap_or("its team")));
    let effect = if pairing {
        "Its token stops working, so it can’t send you notifications any more."
    } else {
        "It leaves your account and its token stops working. To use it again, you’ll add it again from its terminal."
    };
    let detail = format!("{kind} · {}", seen(at(r), now, "Not connected yet"));
    let (action, field) = if pairing { ("remove-pairing", "pairing") } else { ("remove-runner", "runner") };
    let name = text(r, "label", "A runner");
    let mut out = row(action, id(r), "runners/remove", field, name, detail, None, why, effect);
    // Which machine it is (ov-1719): its host name and the install id
    // `farcooler status` prints on it, so two rows can be told apart.
    out["machine"] = machine(r).map(Value::from).unwrap_or(Value::Null);
    out["shared"] = if !pairing && r.get("sharedName").and_then(Value::as_bool) == Some(true) {
        Value::from("Another runner has this name too. Check the host name and install id against `farcooler status` on each computer, then rename one.")
    } else {
        Value::Null
    };
    out["renamable"] = Value::from(!pairing && r.get("renamable").and_then(Value::as_bool) == Some(true));
    // Whoever may invite a teammate to it (ov-1588), as the relay says.
    let invites = !pairing && r.get("invites").and_then(Value::as_bool) == Some(true);
    out["invite"] = Value::from(invites);
    out["inviteTitle"] = if invites { Value::from(format!("Invitations to {name}")) } else { Value::Null };
    out
}

/// "On studio.local · Install 3f9a21c0", or as much of it as the relay
/// knows. None for a row with neither, such as an older pairing.
fn machine(r: &Value) -> Option<String> {
    let field = |key: &str| r.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    match (field("host"), field("installId")) {
        (Some(host), Some(install)) => Some(format!("On {host} · Install {install}")),
        (Some(host), None) => Some(format!("On {host}")),
        (None, Some(install)) => Some(format!("Install {install}")),
        (None, None) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_795_000_000_000;

    fn sample() -> Value {
        json!({
            "email": "kim@example.com",
            "devices": [
                { "id": "d-here", "label": "This Mac’s Safari", "kind": "browser", "fingerprint": "SHA256:here", "addedAt": 0, "lastSeenAt": NOW - 30_000 },
                { "id": "d-long", "label": "Kim’s extremely long-named Chromebook Pro on the third floor of the studio by the window", "kind": "phone", "fingerprint": "SHA256:other", "addedAt": 0, "lastSeenAt": null },
            ],
            "installs": [{ "id": "i-1", "label": "Kim’s iPhone", "kind": "apple", "lastSeenAt": NOW - 3 * 3_600_000 }],
            "runners": [
                { "id": "r-own", "label": "Studio", "team": null, "lastSeenAt": NOW - 10 * 86_400_000, "removable": true, "pairing": false, "host": "studio.local", "installId": "3f9a21c0", "renamable": true },
                { "id": "r-team", "label": "Build farm", "team": "Acme", "lastSeenAt": NOW - 120_000, "removable": false, "invites": true, "pairing": false },
                { "id": "p-1", "label": "Old Mac mini", "team": null, "lastSeenAt": null, "removable": true, "pairing": true },
            ],
        })
    }

    fn rows(view: &Value, section: usize) -> Vec<Value> {
        view["sections"][section]["rows"].as_array().unwrap().clone()
    }

    #[test]
    fn each_row_names_its_kind_and_when_it_was_last_seen() {
        let v = view(&sample(), Some("SHA256:here"), NOW);
        let devices = rows(&v, 0);
        assert_eq!(devices[0]["detail"], "Browser · Seen just now · here");
        assert_eq!(devices[0]["badge"], "This browser");
        assert_eq!(devices[1]["detail"], "Phone app · Not seen yet · other");
        assert_eq!(devices[1]["badge"], Value::Null);
        assert_eq!(rows(&v, 1)[0]["detail"], "iPhone, iPad or Mac app · Seen 3 hours ago");
        let runners = rows(&v, 2);
        assert_eq!(runners[0]["detail"], "Runner · Seen 10 days ago");
        assert_eq!(runners[1]["detail"], "Runner in Acme · Seen 2 minutes ago");
        assert_eq!(runners[2]["detail"], "Older pairing · Not connected yet");
        assert_eq!(runners[2]["action"], "remove-pairing");
        assert_eq!(runners[2]["field"], "pairing");
        assert_eq!(v["signedInAs"], "Signed in as kim@example.com");
    }

    #[test]
    fn an_app_device_stays_while_no_browser_is_left() {
        let mut overview = sample();
        let with_browser = rows(&view(&overview, None, NOW), 0);
        assert_eq!(with_browser[1]["why"], Value::Null);
        overview["devices"] = json!([
            { "id": "d-app", "label": "Kim’s iPhone", "kind": "phone", "fingerprint": "SHA256:a", "addedAt": 0, "lastSeenAt": null },
            { "id": "d-mac", "label": "Kim’s Mac", "kind": "mac", "fingerprint": "SHA256:b", "addedAt": 0, "lastSeenAt": null },
        ]);
        let rows = rows(&view(&overview, None, NOW), 0);
        assert!(rows[0]["why"].as_str().unwrap().starts_with("No browser is on this account"));
        assert!(rows[1]["why"].as_str().unwrap().starts_with("No browser is on this account"));
    }

    #[test]
    fn a_runner_row_says_which_machine_it_is_and_flags_a_shared_name() {
        let overview = json!({ "runners": [
            { "id": "a", "label": "studio", "host": "studio.local", "installId": "3f9a21c0", "sharedName": true, "renamable": true, "removable": true },
            { "id": "b", "label": "studio", "host": null, "installId": "77aa01bc", "sharedName": true, "renamable": false, "removable": true },
            { "id": "c", "label": "laptop", "sharedName": false, "removable": true },
            { "id": "p", "label": "Old", "pairing": true, "sharedName": true, "renamable": true },
        ]});
        let runners = rows(&view(&overview, None, NOW), 2);
        assert_eq!(runners[0]["machine"], "On studio.local · Install 3f9a21c0");
        assert_eq!(runners[1]["machine"], "Install 77aa01bc");
        assert_eq!(runners[2]["machine"], Value::Null);
        assert!(runners[0]["shared"].as_str().unwrap().starts_with("Another runner has this name too."));
        assert_eq!(runners[2]["shared"], Value::Null);
        assert_eq!(runners.iter().map(|r| r["renamable"].clone()).collect::<Vec<_>>(), [json!(true), json!(false), json!(false), json!(false)]);
        // An older pairing is never renamed or flagged here: it has no runner row.
        assert_eq!(runners[3]["shared"], Value::Null);
    }

    #[test]
    fn renaming_has_words_for_each_refusal() {
        let v = view(&Value::Null, None, NOW);
        assert_eq!(v["rename"]["open"], "Rename");
        for word in ["name", "name_taken", "not_admin", "gone", "signed_out", "unreachable"] {
            assert!(v["rename"]["refusals"][word].is_string(), "{word}");
        }
    }

    #[test]
    fn a_member_is_told_who_may_remove_a_teams_runner() {
        let runners = rows(&view(&sample(), None, NOW), 2);
        assert_eq!(runners[0]["why"], Value::Null);
        assert_eq!(runners[1]["why"], "Only an admin of Acme can remove this runner.");
    }

    #[test]
    fn a_runner_offers_invitations_only_where_the_relay_says_and_never_says_they_grant() {
        let v = view(&sample(), None, NOW);
        let runners = rows(&v, 2);
        assert_eq!(runners.iter().map(|r| r["invite"].clone()).collect::<Vec<_>>(), [json!(false), json!(true), json!(false)]);
        assert_eq!(runners[1]["inviteTitle"], "Invitations to Build farm");
        assert_eq!(runners[0]["inviteTitle"], Value::Null);
        // An older pairing is never offered, whatever the relay says.
        let paired = runner(&json!({ "id": "p", "label": "x", "pairing": true, "invites": true }), NOW);
        assert_eq!(paired["invite"], false);
        let words = &v["invitations"];
        assert!(words["lead"].as_str().unwrap().contains("doesn’t let them in by itself"));
        for (_, said) in words.as_object().unwrap() {
            let said = said.to_string();
            assert!(!said.contains("access") && !said.contains("grant"), "{said}");
        }
    }

    #[test]
    fn this_browsers_own_row_says_what_removing_it_costs() {
        let devices = rows(&view(&sample(), Some("SHA256:here"), NOW), 0);
        assert!(devices[0]["confirm"].as_str().unwrap().starts_with("Remove “This Mac’s Safari”? This browser won’t open"));
        assert!(devices[1]["confirm"].as_str().unwrap().contains("any connection it has open now ends"));
    }

    #[test]
    fn removing_this_browser_or_the_last_device_says_the_way_back_in() {
        let mut overview = sample();
        overview["devices"] = json!([overview["devices"][0].clone()]);
        let only = &rows(&view(&overview, Some("SHA256:here"), NOW), 0)[0];
        let said = only["confirm"].as_str().unwrap();
        assert!(said.contains("only device"), "{said}");
        assert!(said.contains("sign out and back in here to make a new passkey"), "{said}");
        assert_eq!(only["why"], Value::Null, "it can be removed");
        let other = &rows(&view(&overview, Some("SHA256:elsewhere"), NOW), 0)[0];
        assert!(other["confirm"].as_str().unwrap().contains("To get back in, sign in on any browser"));
        // With another device left, this browser's row still says how back.
        let two = rows(&view(&sample(), Some("SHA256:here"), NOW), 0);
        assert!(!two[0]["confirm"].as_str().unwrap().contains("only device"));
        assert!(two[0]["confirm"].as_str().unwrap().contains("sign out and back in here"));
        // And a change tried with the removed passkey says the same.
        assert!(refusal("unconfirmed").ends_with("Sign out and back in to make a new one."));
    }

    #[test]
    fn nothing_listed_says_so_and_a_missing_overview_still_has_its_words() {
        let v = view(&Value::Null, None, NOW);
        assert_eq!(v["sections"][0]["lead"], "No devices yet.");
        assert_eq!(v["signedInAs"], "");
        assert_eq!(v["loading"], "Loading your devices and runners…");
    }

    #[test]
    fn every_refusal_is_a_plain_sentence_and_an_unknown_word_reads_as_unreachable() {
        for word in REFUSALS {
            let said = refusal(word);
            assert!(said.ends_with('.') && said.chars().next().unwrap().is_uppercase(), "{word}");
            for wire in ["unconfirmed", "challenge", "not_admin", "proof", "internal"] {
                assert!(!said.contains(wire), "{word} says {wire}");
            }
        }
        assert_eq!(refusal("internal"), refusal("unreachable"));
    }

    #[test]
    fn bundled_view_is_the_shared_view() {
        let actual = view(&sample(), Some("SHA256:here"), NOW);
        if std::env::var_os("UPDATE_ACCOUNT_VIEW").is_some() {
            let pretty = serde_json::to_string_pretty(&actual).unwrap() + "\n";
            std::fs::write(concat!(env!("CARGO_MANIFEST_DIR"), "/src/testdata/account-view.json"), pretty).unwrap();
        }
        let fixture: Value = serde_json::from_str(include_str!("testdata/account-view.json")).unwrap();
        assert_eq!(actual, fixture);
    }
}
