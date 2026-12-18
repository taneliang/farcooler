//! [`names_client`]: whether an `authorized_keys` file names a device (ov-980), and [`granted_to`]: the most
//! its lines grant it (ov-1950), in their own file: `lib.rs` is at its size ceiling.

use farcooler_protocol::v1::Scope;

use super::{SHELL_COMMENT, scope_from_word, usable_client_id};

/// Whether any line of `text`, an `authorized_keys` file read whole, names
/// `client_id` as a line of ours does (ov-980): `--client <id>` in a forced
/// command, or a plain line's `farcooler-shell-<name>.<id>` comment. Read
/// loosely on purpose, past options a person added and outside the markers,
/// so a device whose line was edited by hand is still known: the daemon asks
/// only whether a device id has any line at all, and sshd, not this, decides
/// what the line grants.
pub fn names_client(text: &str, client_id: &str) -> bool {
    if !usable_client_id(client_id) {
        return false;
    }
    let forced = format!("--client {client_id}");
    text.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with('#')).any(|line| {
        let in_command = line.match_indices(&forced).any(|(at, _)| {
            line[at + forced.len()..].chars().next().is_none_or(|c| c.is_whitespace() || c == '"' || c == '\'')
        });
        in_command || is_shell_line_of(line, client_id)
    })
}

/// The most any line of `text` naming `client_id` lets that device ask this
/// daemon for (ov-1950), or `None` when no line names it.
///
/// A forced command grants its first `--scope` word, the one the daemon's
/// `--stdio` reads, and host_admin with none, as the daemon reads a command
/// with none; a word the daemon doesn't have grants nothing (`Unspecified`),
/// since the daemon refuses it. A plain line grants host_admin: a device on
/// it writes its own command line. Lines are read as loosely as
/// [`names_client`] reads them, so the device this names is the device this
/// caps, and the highest of its lines wins, as sshd would let it log in on
/// any of them.
pub fn granted_to(text: &str, client_id: &str) -> Option<Scope> {
    if !usable_client_id(client_id) {
        return None;
    }
    let forced = format!("--client {client_id}");
    let rank = |s: Scope| match s {
        Scope::Unspecified => 0,
        Scope::Read => 1,
        Scope::Control => 2,
        Scope::HostAdmin => 3,
    };
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(|line| {
            let in_command = line.match_indices(&forced).any(|(at, _)| {
                line[at + forced.len()..].chars().next().is_none_or(|c| c.is_whitespace() || c == '"' || c == '\'')
            });
            if in_command {
                let mut words = line.split_whitespace();
                let scope = match words.by_ref().find(|w| *w == "--scope") {
                    None => Scope::HostAdmin,
                    Some(_) => words
                        .next()
                        .map(|w| w.trim_end_matches(['"', '\'']))
                        .and_then(scope_from_word)
                        .unwrap_or(Scope::Unspecified),
                };
                Some(scope)
            } else if is_shell_line_of(line, client_id) {
                Some(Scope::HostAdmin)
            } else {
                None
            }
        })
        .max_by_key(|s| rank(*s))
}

/// Whether `line` is a plain line of ours for `client_id`, by its comment.
fn is_shell_line_of(line: &str, client_id: &str) -> bool {
    line.split_whitespace().any(|field| field.starts_with(SHELL_COMMENT) && field.split_once('.').is_some_and(|(_, id)| id == client_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ov-980: a device is named by its forced command or its plain line's
    /// comment, edited options and all; a longer id, a label, or a commented
    /// line names nobody.
    #[test]
    fn a_line_names_its_client_however_it_was_edited() {
        let key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
        let a = format!(r#"environment="HOME=/h",restrict,command="~/.local/bin/farcoolerd --stdio --scope control --client phone-7" {key} Phone"#);
        let b = format!(r#"environment="HOME=/h" {key} farcooler-shell-Mac-abcd1234.mac-1"#);
        let text = format!("# farcooler begin\n{a}\n{b}\n# --client gone-1\n# farcooler end\n");
        assert!(names_client(&text, "phone-7"), "a forced command");
        assert!(names_client(&text, "mac-1"), "a plain line's comment");
        for nobody in ["phone", "phone-77", "mac", "Mac-abcd1234", "gone-1", "made-up-1", ""] {
            assert!(!names_client(&text, nobody), "{nobody:?}");
        }
    }

    /// ov-1950: what a device's lines grant it, and nothing to a device with
    /// none; the highest of several lines; host_admin for a forced command
    /// with no scope and for a plain line; nothing for a word the daemon
    /// doesn't have.
    #[test]
    fn a_device_is_granted_what_its_lines_say() {
        let key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
        let line = |cmd: &str| format!(r#"restrict,command="~/.local/bin/farcoolerd --stdio {cmd}" {key} x"#);
        let text = [
            line("--client phone-7 --scope read"),
            line("--scope control --client pad-2"),
            line("--client pad-2 --scope read"),
            line("--client old-1"),
            line("--client typo-1 --scope admin"),
            format!("{key} farcooler-shell-Mac-abcd1234.mac-1"),
            line("--client phone-77 --scope host_admin"),
            format!("# {}", line("--client gone-1 --scope host_admin")),
        ]
        .join("\n");
        assert_eq!(granted_to(&text, "phone-7"), Some(Scope::Read), "not phone-77's line");
        assert_eq!(granted_to(&text, "pad-2"), Some(Scope::Control), "the highest of its lines");
        assert_eq!(granted_to(&text, "old-1"), Some(Scope::HostAdmin), "no scope, as the daemon reads one");
        assert_eq!(granted_to(&text, "typo-1"), Some(Scope::Unspecified), "a word the daemon refuses");
        assert_eq!(granted_to(&text, "mac-1"), Some(Scope::HostAdmin), "a plain line");
        assert_eq!(granted_to(&text, "gone-1"), None, "a commented line");
        assert_eq!(granted_to(&text, "made-up-1"), None);
    }
}
