//! Approving and removing devices from this browser, and the runners the
//! account has that this browser doesn't open (ov-1490).
//!
//! Every rule is Rust's: what may be approved is `farcooler-ceremony`'s and the
//! runner's own (`client.enroll` refuses a browser's approval of anything but
//! another browser at Control or below), and the page only draws what these
//! answer.

use std::collections::BTreeSet;

use farcooler_ceremony::{self as ceremony, CeremonyError, Offer, RunnerEntry};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::enroll::Granted;

/// What another browser's code says, for the person to check before they
/// approve it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Asking {
    /// The id a runner lists it under once it is approved (`enroll_args`).
    pub client_id: String,
    pub name: String,
    /// Its passkey's fingerprint, as the new browser shows it.
    pub fingerprint: String,
}

/// The code a new browser shows, if this account may approve it: a browser's,
/// for this account and channel, and not this browser's own.
pub fn asking(code: &str, account: &str, own_key_line: &str) -> Result<(Offer, Asking), CeremonyError> {
    let offer = ceremony::accept_browser_offer(code, account)?;
    let fingerprint = ceremony::fingerprint(&offer.key_a).unwrap_or_default();
    if ceremony::fingerprint(own_key_line).as_deref() == Some(fingerprint.as_str()) {
        return Err(CeremonyError::WrongTarget);
    }
    let asking = Asking { client_id: ceremony::client_id(&offer.key_a).unwrap_or_default(), name: offer.name.clone(), fingerprint };
    Ok((offer, asking))
}

/// What `client.enroll` is asked for `offer`: another browser, at Control.
pub fn enroll_args(offer: &Offer) -> Value {
    json!({
        "publicKey": offer.key_a,
        "label": offer.name,
        "clientId": ceremony::client_id(&offer.key_a).unwrap_or_default(),
        "scope": "control",
    })
}

/// The sealed reply that grants `runners` to the browser `offer` names, and
/// the code both screens show. A reply granting nothing is refused: it would
/// enroll the new browser on no runner at all.
pub fn seal(offer: &Offer, runners: Vec<RunnerEntry>) -> Result<(String, String), CeremonyError> {
    if runners.is_empty() {
        return Err(CeremonyError::NoTunnel);
    }
    ceremony::seal_reply(offer, &ceremony::manifest(offer, runners))
}

/// One runner of the account's directory, as `directory/teams/runners` lists it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    id: String,
    name: String,
    #[serde(default)]
    last_seen_at: Option<f64>,
    /// Where `farcooler runner connect` was run from (ov-1612), or none.
    #[serde(default)]
    connected_from: Option<String>,
    /// The relay's key for the grant that names it (ov-1719), or none.
    #[serde(default)]
    grant_key: Option<String>,
    #[serde(default)]
    access: Vec<Access>,
}

#[derive(Debug, Deserialize)]
struct Access {
    user: String,
}

#[derive(Debug, Deserialize)]
struct Team {
    #[serde(default)]
    runners: Vec<Listed>,
}

/// A runner the account has that this browser can't open yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unenrolled {
    pub name: String,
    pub last_seen_at: Option<i64>,
    /// Where the runner was connected from, so the page can say so: a
    /// connect the person doesn't recognize is theirs to remove.
    pub connected_from: Option<String>,
    /// The relay's grant key, so the page can tell whether the command ran on
    /// this runner or another (ov-1907).
    pub grant_key: Option<String>,
    /// The id of a grant this browser holds for it and can't dial.
    pub grant_id: Option<String>,
}

/// The relay's `grantKey` of a grant id (services/relay
/// `directory/runners.ts`, `grantKeyOf` in the web app).
fn grant_key(id: &str) -> String {
    Sha256::digest(format!("runner-grant:{id}").as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// The runners `account` may reach, from each team's list, that this browser
/// holds no usable grant for.
///
/// A grant and a directory runner are matched by the grant key the runner
/// has, and else by name, since an old row has no key. Each grant accounts for
/// one directory runner at most: two unkeyed runners called "studio" and one
/// grant leave one "studio" listed. A renamed runner is still matched by its
/// key. A runner is listed
/// when in doubt, never hidden. A grant the browser can't dial (`why`) still
/// takes its runner's place here, and is listed from the grant itself.
pub fn unenrolled(teams: &str, account: &str, grants: &[Granted]) -> Result<Vec<Unenrolled>, serde_json::Error> {
    let teams: Vec<Team> = serde_json::from_str(teams)?;
    let mut seen = BTreeSet::new();
    let mut listed: Vec<Listed> = teams
        .into_iter()
        .flat_map(|t| t.runners)
        .filter(|r| r.access.iter().any(|a| a.user == account) && seen.insert(r.id.clone()))
        .collect();
    let mut out: Vec<Unenrolled> = Vec::new();
    for grant in grants {
        let key = grant_key(&grant.id);
        let found = listed
            .iter()
            .position(|r| r.grant_key.as_deref() == Some(key.as_str()))
            .or_else(|| listed.iter().position(|r| r.grant_key.is_none() && r.name.trim() == grant.label.trim()))
            .map(|at| listed.remove(at));
        if !grant.why.is_empty() {
            let (name, last_seen_at, connected_from, grant_key) = found.map_or_else(
                || (grant.label.clone(), None, None, None),
                |r| (r.name, r.last_seen_at.map(|at| at as i64), r.connected_from, r.grant_key),
            );
            out.push(Unenrolled { name, last_seen_at, connected_from, grant_key, grant_id: Some(grant.id.clone()) });
        }
    }
    out.extend(listed.into_iter().map(|r| Unenrolled {
        name: r.name,
        last_seen_at: r.last_seen_at.map(|at| at as i64),
        connected_from: r.connected_from,
        grant_key: r.grant_key,
        grant_id: None,
    }));
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

/// One device that may log in to a runner, as the Devices list shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRow {
    pub client_id: String,
    pub label: String,
    /// This browser's own row, which Sign Out takes away, not Remove.
    pub here: bool,
    /// Whether it is a browser's passkey, not a computer's key (ov-2206).
    pub passkey: bool,
    /// When it last opened a connection to this runner, in ms; 0 for never seen (ov-1911).
    pub last_used_at: i64,
}

#[derive(Deserialize)]
struct Clients {
    clients: Vec<Client>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Client {
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    label: String,
    #[serde(default)]
    foreign: bool,
    #[serde(default)]
    passkey: bool,
    #[serde(default)]
    session_keys: Vec<SessionKey>,
    #[serde(default)]
    last_used_at: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionKey {
    fingerprint: String,
    #[serde(default)]
    label: String,
    expires_at: i64,
    #[serde(default)]
    created_at: i64,
    #[serde(default)]
    last_used_at: i64,
    #[serde(default)]
    held_by: String,
    #[serde(default)]
    phone: String,
}

/// The devices in `client.list`'s answer, one row each (a Mac has two lines
/// under one id). Keys Far Cooler didn't write aren't devices it can remove,
/// so they aren't listed here.
pub fn devices(list: &str, own_key_line: &str) -> Result<Vec<DeviceRow>, serde_json::Error> {
    let list: Clients = serde_json::from_str(list)?;
    let own = ceremony::client_id(own_key_line).unwrap_or_default();
    let mut seen = BTreeSet::new();
    Ok(list
        .clients
        .into_iter()
        .filter(|c| !c.foreign && !c.client_id.is_empty() && seen.insert(c.client_id.clone()))
        .map(|c| DeviceRow { here: c.client_id == own, label: shown(&c.label), passkey: c.passkey, last_used_at: c.last_used_at, client_id: c.client_id })
        .collect())
}

/// The browser session keys in `client.list`'s answer (ov-1899), in its order.
pub fn session_keys(list: &str) -> Result<Vec<crate::session_key::Row>, serde_json::Error> {
    let list: Clients = serde_json::from_str(list)?;
    Ok(list
        .clients
        .into_iter()
        .flat_map(|c| {
            let (client_id, device) = (c.client_id, shown(&c.label));
            c.session_keys.into_iter().map(move |k| crate::session_key::Row { client_id: client_id.clone(), fingerprint: k.fingerprint, label: shown(&k.label), device: device.clone(), expires_at: k.expires_at, created_at: k.created_at, last_used_at: k.last_used_at, held_by: k.held_by, phone: k.phone })
        })
        .collect())
}

/// The name a line's comment was made from: `farcooler-<name>-<fingerprint>`.
fn shown(label: &str) -> String {
    let inner = label.strip_prefix("farcooler-").and_then(|rest| rest.rsplit_once('-')).map_or(label, |(name, _)| name);
    inner.replace('-', " ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grant(label: &str, why: &str) -> Granted {
        Granted { id: label.into(), label: label.into(), user: "u".into(), host_key: String::new(), token: String::new(), why: why.into(), cause: String::new() }
    }

    fn teams(runners: &[(&str, &str, &str)]) -> String {
        let runners: Vec<_> = runners.iter().map(|(id, name, user)| json!({"id": id, "name": name, "lastSeenAt": 5.0, "access": [{"user": user}]})).collect();
        json!([{ "runners": runners }]).to_string()
    }

    #[test]
    fn an_account_runner_with_no_grant_here_is_listed_never_hidden() {
        let listed = teams(&[("1", "studio", "me"), ("2", "studio", "me"), ("3", "build box", "me"), ("4", "theirs", "someone")]);
        let names = |grants: &[Granted]| unenrolled(&listed, "me", grants).unwrap().into_iter().map(|r| r.name).collect::<Vec<_>>();
        assert_eq!(names(&[]), ["build box", "studio", "studio"], "another person's runner isn't the account's");
        // One grant accounts for one of two runners of that name.
        assert_eq!(names(&[grant("studio", "")]), ["build box", "studio"]);
        // A grant the browser can't dial is still not enrolled.
        assert_eq!(names(&[grant("studio", ""), grant("studio", "pending"), grant("build box", "")]), ["studio"]);
        // One the directory never heard of, from a grant alone.
        assert_eq!(unenrolled("[]", "me", &[grant("laptop", "address_only")]).unwrap().len(), 1);
    }

    #[test]
    fn a_connected_runner_says_where_it_connected_from() {
        let listed = json!([{ "runners": [
            {"id": "1", "name": "studio", "connectedFrom": "Berlin, DE", "access": [{"user": "me"}]},
            {"id": "2", "name": "build box", "connectedFrom": null, "access": [{"user": "me"}]},
        ]}])
        .to_string();
        let rows = unenrolled(&listed, "me", &[]).unwrap();
        assert_eq!(rows.iter().map(|r| (r.name.as_str(), r.connected_from.as_deref())).collect::<Vec<_>>(), [("build box", None), ("studio", Some("Berlin, DE"))]);
        assert_eq!(serde_json::to_value(&rows[1]).unwrap()["connectedFrom"], "Berlin, DE");
    }

    #[test]
    fn a_session_key_is_listed_by_its_browsers_name_under_its_device() {
        let list = json!({"clients": [
            {"clientId": "farcooler-1", "label": "farcooler-iPhone-abc"},
            {"clientId": "web-1", "label": "farcooler-Chrome-abc", "sessionKeys": [
                {"fingerprint": "SHA256:a", "expiresAt": 7, "label": "farcooler-Chrome-on-Mac-abc123"},
                {"fingerprint": "SHA256:b", "expiresAt": 9, "label": "farcooler-Safari-on-iPhone-abc123", "heldBy": "ios", "phone": "a1"},
            ]},
        ]})
        .to_string();
        let rows = session_keys(&list).unwrap();
        assert_eq!(rows.iter().map(|r| (r.client_id.as_str(), r.fingerprint.as_str(), r.label.as_str(), r.device.as_str(), r.expires_at)).collect::<Vec<_>>(), [
            ("web-1", "SHA256:a", "Chrome on Mac", "Chrome", 7),
            ("web-1", "SHA256:b", "Safari on iPhone", "Chrome", 9),
        ]);
        assert_eq!(rows.iter().map(|r| (r.held_by.as_str(), r.phone.as_str())).collect::<Vec<_>>(), [("", ""), ("ios", "a1")]);
    }

    #[test]
    fn a_device_is_one_row_with_its_name_and_this_browser_marked() {
        const KEY: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFJhEUXBcOjzsos5aFyw6hfDrERWHei9akIudYJGG2gR browser";
        let own = ceremony::client_id(KEY).unwrap();
        let list = json!({"clients": [
            {"clientId": own, "label": "farcooler-Chrome-on-Mac-abc123"},
            {"clientId": "farcooler-1", "label": "farcooler-iPhone-abc"},
            {"clientId": "farcooler-1", "label": "farcooler-iPhone-def"},
            {"clientId": "", "label": "mine", "foreign": true},
        ]})
        .to_string();
        let rows = devices(&list, KEY).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].label.as_str(), rows[0].here), ("Chrome on Mac", true));
        assert_eq!((rows[1].label.as_str(), rows[1].here), ("iPhone", false));
    }
}
