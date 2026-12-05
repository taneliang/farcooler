//! Browser and native renderers can show the same runner connection state.
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Connection {
    /// Connected. `path` is which way the bytes go, once the browser's
    /// connection says (ov-1536); absent from a client that can't tell.
    Up {
        #[serde(default)]
        path: Option<Path>,
    },
    /// The network under a live connection changed, and the browser is
    /// moving it to the new one (an ICE restart, ov-1653). The SSH session and
    /// every terminal are kept; nothing is asked of the person.
    Resuming,
    /// The connection could not be moved, and a new one is being made by
    /// itself (ov-1653): dialed and signed in with no click.
    Retrying,
    /// Waiting for Reconnect. `stuck` says what stopped the page doing it
    /// alone.
    Reconnecting {
        tunnel: Tunnel,
        #[serde(default)]
        stuck: Option<Stuck>,
    },
    Connecting,
    Failed,
}

/// Why a page that reconnects by itself (ov-1653) is asking for a click.
#[derive(Deserialize)]
#[serde(tag = "why", rename_all = "snake_case")]
pub enum Stuck {
    /// Signing in again needs the passkey, and the browser asks for one only
    /// after a click.
    Passkey,
    /// Reconnecting by itself has failed for `seconds`.
    GaveUp { seconds: u64 },
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tunnel {
    Dialing,
    Ready,
    Failed,
}

/// How a web session's connection reaches its runner.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Path {
    /// Browser to runner, with nothing between them.
    Direct,
    /// Through a TURN server, which sees only encrypted bytes.
    Relay,
}

#[derive(Serialize)]
pub struct Health {
    pub state: &'static str,
    pub title: Option<String>,
    pub detail: Option<String>,
    pub action: Option<&'static str>,
}

pub fn health(runner: &str, connection: Connection) -> Health {
    let retry = Some("Reconnect");
    let reconnecting = || Some(format!("Reconnecting to {runner}…"));
    let (state, title, detail, action) = match connection {
        Connection::Up { path } => {
            let state = match path {
                Some(Path::Direct) => "Connected directly",
                Some(Path::Relay) => "Connected through a relay",
                None => "Connected",
            };
            (state, None, None, None)
        }
        Connection::Resuming => (
            "Reconnecting",
            reconnecting(),
            Some("The network changed, so Far Cooler is moving the connection to the new one. The terminal stays as it is.".into()),
            None,
        ),
        Connection::Retrying => (
            "Reconnecting",
            reconnecting(),
            Some(format!(
                "The connection to {runner} dropped, so Far Cooler is reconnecting by itself. The terminal comes back as you left it."
            )),
            None,
        ),
        Connection::Reconnecting { tunnel, stuck } => {
            let detail = match (stuck, tunnel) {
                (Some(Stuck::Passkey), _) => format!(
                    "The connection to {runner} dropped and couldn’t be moved to this network, so Far Cooler needs to sign in again. Your browser asks for your passkey only after a click: select Reconnect, then touch your passkey."
                ),
                (Some(Stuck::GaveUp { seconds }), _) => format!(
                    "Far Cooler has tried to reconnect to {runner} by itself for {} without an answer. Check this device’s network connection, then select Reconnect.",
                    span(seconds)
                ),
                (None, Tunnel::Failed) => format!("Far Cooler couldn’t reach {runner} yet. Select Reconnect to try again, then touch your passkey."),
                (None, _) => "The connection dropped. Select Reconnect, then touch your passkey. The terminal comes back as you left it.".into(),
            };
            ("Disconnected", reconnecting(), Some(detail), retry)
        }
        Connection::Connecting => (
            "Connecting",
            reconnecting(),
            Some("Complete the passkey prompt to sign in.".into()),
            None,
        ),
        Connection::Failed => (
            "Unavailable",
            Some(format!("Couldn’t reconnect to {runner}")),
            None,
            retry,
        ),
    };
    Health {
        state,
        title,
        detail,
        action,
    }
}

/// A wait in words: "45 seconds", "1 minute", "3 minutes".
fn span(seconds: u64) -> String {
    match seconds {
        0..60 => format!("{seconds} seconds"),
        60..120 => "1 minute".into(),
        _ => format!("{} minutes", seconds / 60),
    }
}

pub fn runtime_health(host: &farcooler_protocol::v1::Host) -> String {
    use farcooler_protocol::v1::SelfHealth;
    match SelfHealth::try_from(host.self_health) {
        Ok(SelfHealth::Healthy) => "Runner healthy".into(),
        Ok(SelfHealth::Degraded) => "Runner degraded. Check tmux on this runner.".into(),
        _ => "Runner health unavailable".into(),
    }
}

pub fn attention(count: usize) -> Option<String> {
    match count {
        0 => None,
        1 => Some("1 item needs your attention".into()),
        n => Some(format!("{n} items need your attention")),
    }
}

/// The branch diff review surface uses the shared Changes RPCs, like native.
pub fn review_files(changes: &serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "title": "Review Changes",
        "pick": "Changed File",
        "empty": "There are no committed changes on this branch.",
        "files": changes["files"],
    })
}

pub fn review_patch(diff: &serde_json::Value) -> String {
    if diff["unsupported"].is_string() {
        return "This file cannot be shown as a text diff.".into();
    }
    let mut patch = String::new();
    if let Some(hunks) = diff["hunks"].as_array() {
        for hunk in hunks {
            patch.push_str(hunk["header"].as_str().unwrap_or_default());
            if !patch.ends_with('\n') {
                patch.push('\n');
            }
            if let Some(lines) = hunk["lines"].as_array() {
                for line in lines {
                    patch.push(match line["kind"].as_str() {
                        Some("added") => '+',
                        Some("removed") => '-',
                        _ => ' ',
                    });
                    patch.push_str(line["text"].as_str().unwrap_or_default());
                    patch.push('\n');
                }
            }
        }
    }
    if diff["truncated"] == true {
        patch.push_str("The runner shortened this diff.\n");
    }
    if patch.is_empty() {
        "No text changes.".into()
    } else {
        patch
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_drop_and_a_failed_reconnect_keep_recovery_within_the_client() {
        assert_eq!(health("build", Connection::Up { path: None }).state, "Connected");
        let lost = health(
            "build",
            Connection::Reconnecting {
                tunnel: Tunnel::Ready,
                stuck: None,
            },
        );
        assert_eq!(lost.state, "Disconnected");
        assert_eq!(lost.action, Some("Reconnect"));
        assert_eq!(health("build", Connection::Failed).state, "Unavailable");
        assert_eq!(health("build", Connection::Connecting).action, None);
    }

    /// ov-1653: moving a connection to a new network, and reconnecting by
    /// itself, ask nothing of the person; a click is asked for only when the
    /// page can't go on alone, and the words say why.
    #[test]
    fn reconnecting_by_itself_asks_for_a_click_only_when_stuck() {
        let say = |json: &str| health("build", serde_json::from_str(json).unwrap());
        for kind in ["resuming", "retrying"] {
            let h = say(&format!(r#"{{"kind":"{kind}"}}"#));
            assert_eq!((h.state, h.action), ("Reconnecting", None), "{kind}");
            assert_eq!(h.title.as_deref(), Some("Reconnecting to build…"));
        }
        let passkey = say(r#"{"kind":"reconnecting","tunnel":"ready","stuck":{"why":"passkey"}}"#);
        assert_eq!(passkey.action, Some("Reconnect"));
        assert!(passkey.detail.unwrap().contains("passkey only after a click"));
        let gave_up = say(r#"{"kind":"reconnecting","tunnel":"failed","stuck":{"why":"gave_up","seconds":60}}"#);
        assert_eq!(gave_up.action, Some("Reconnect"));
        assert!(gave_up.detail.unwrap().contains("by itself for 1 minute without an answer"));
        assert!(say(r#"{"kind":"reconnecting","tunnel":"failed","stuck":{"why":"gave_up","seconds":45}}"#).detail.unwrap().contains("45 seconds"));
        let plain = say(r#"{"kind":"reconnecting","tunnel":"dialing"}"#);
        assert!(plain.detail.unwrap().starts_with("The connection dropped."));
    }

    /// ov-1536: the line that says "Connected" says which way, in plain
    /// words, once the browser knows.
    #[test]
    fn a_connected_runner_says_which_path_it_is_on() {
        let up = |json: &str| health("build", serde_json::from_str(json).unwrap()).state;
        assert_eq!(up(r#"{"kind":"up"}"#), "Connected");
        assert_eq!(up(r#"{"kind":"up","path":"direct"}"#), "Connected directly");
        assert_eq!(up(r#"{"kind":"up","path":"relay"}"#), "Connected through a relay");
        assert_eq!(up(r#"{"kind":"up","path":null}"#), "Connected");
    }

    #[test]
    fn attention_has_an_accessible_label_only_while_work_is_waiting() {
        assert_eq!(attention(0), None);
        assert_eq!(attention(1).as_deref(), Some("1 item needs your attention"));
        assert_eq!(attention(2).as_deref(), Some("2 items need your attention"));
    }
}
