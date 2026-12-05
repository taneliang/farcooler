//! Lines written while the tunnel existed, which ended their forced command
//! with `--node-key <43 characters>` (deleted in ov-1538).
//!
//! sshd still runs such a line and the daemon ignores the flag, so the device
//! logs in either way. The daemon rebuilds each one without it once, at
//! start, so the file stops carrying a key nothing reads.

use super::{Entry, Grant, Rejected, key_a_line, key_a_options, passkey, split_options, usable_client_id};

/// One of our Key A lines as it was written with a node key, rebuilt without
/// it; `Ok(None)` for every other line, which is left exactly as it is.
///
/// Only a line whose options are byte for byte what this build writes plus
/// ` --node-key K`, with `K` 43 characters of unpadded base64url, is ours to
/// rewrite: anything else could be someone's hand edit. Rebuilt from the
/// decoded key through `key_a_line`, never spliced, as `with_scope` is: the
/// key material, the comment, the client id and the scope come back as they
/// were.
pub fn without_node_key(entry: &Entry) -> Result<Option<String>, Rejected> {
    if entry.shell_access || !usable_client_id(&entry.client_id) {
        return Ok(None);
    }
    // A scope word this build can't read parses as `Unspecified`, which
    // `key_a_options` would spell `host_admin`: leave the line alone.
    if matches!(entry.scope, farcooler_protocol::v1::Scope::Unspecified) {
        return Ok(None);
    }
    let Some((options, rest)) = split_options(&entry.line) else { return Ok(None) };
    let current = key_a_options(&entry.client_id, entry.scope);
    let Some(open) = current.strip_suffix('"') else { return Ok(None) };
    let Some(node) = options.strip_prefix(open).and_then(|o| o.strip_prefix(" --node-key ")).and_then(|o| o.strip_suffix('"')) else {
        return Ok(None);
    };
    if node.len() != 43 || !node.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Ok(None);
    }
    let parsed = ssh_key::PublicKey::from_openssh(rest).map_err(|e| {
        tracing::debug!(error = %e, "a line in the fence did not parse back as a key");
        Rejected::Unparseable
    })?;
    if !passkey::admits(&parsed, Grant::FarCooler) {
        return Err(Rejected::Algorithm);
    }
    let key = ssh_key::PublicKey::new(parsed.key_data().clone(), parsed.comment().to_string());
    let body = key.to_openssh().map_err(|e| {
        tracing::debug!(error = %e, "a parsed key could not be re-encoded");
        Rejected::Unparseable
    })?;
    let line = key_a_line(&body, &entry.client_id, entry.scope);
    debug_assert!(!line.contains(['\r', '\n']));
    Ok(Some(line))
}

#[cfg(test)]
mod tests {
    use farcooler_protocol::v1::Scope;

    use super::*;
    use crate::{BEGIN, END, parse, render};

    const KEY: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIi";
    const NODE: &str = "3q2-7wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

    fn read(line: &str) -> Entry {
        parse(&format!("{BEGIN}\n{line}\n{END}\n")).unwrap().remove(0)
    }

    /// A line as the tunnel's builds wrote it: today's line with the flag at
    /// the end of the forced command.
    fn with_flag(line: &str, node: &str) -> String {
        let (options, rest) = split_options(line).unwrap();
        format!("{} --node-key {node}\" {rest}", options.strip_suffix('"').unwrap())
    }

    #[test]
    fn a_line_with_a_node_key_comes_back_as_todays_line() {
        for scope in [Scope::Read, Scope::Control, Scope::HostAdmin] {
            let today = render(KEY, "Bob's iPhone", "phone-b", scope, Grant::FarCooler).unwrap();
            let old = read(&with_flag(&today, NODE));
            assert_eq!(old.client_id, "phone-b");
            assert_eq!(without_node_key(&old).unwrap().as_deref(), Some(today.as_str()));
        }
    }

    #[test]
    fn a_line_without_one_is_left_alone() {
        let today = render(KEY, "Bob's iPhone", "phone-b", Scope::Read, Grant::FarCooler).unwrap();
        assert_eq!(without_node_key(&read(&today)).unwrap(), None);
        let plain = render(KEY, "Mac", "mac-b", Scope::HostAdmin, Grant::Shell).unwrap();
        assert_eq!(without_node_key(&read(&plain)).unwrap(), None);
        let foreign = read("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIi someone");
        assert_eq!(without_node_key(&foreign).unwrap(), None);
    }

    /// Anything but the exact spelling is somebody's edit, and stays.
    #[test]
    fn a_line_that_only_looks_like_one_is_left_alone() {
        let today = render(KEY, "Bob's iPhone", "phone-b", Scope::Read, Grant::FarCooler).unwrap();
        for node in ["short", "3q2-7wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "3q2-7wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA --x"] {
            assert_eq!(without_node_key(&read(&with_flag(&today, node))).unwrap(), None, "{node}");
        }
        let extra = with_flag(&today, NODE).replacen("restrict,", "restrict,no-pty,", 1);
        assert_eq!(without_node_key(&read(&extra)).unwrap(), None);
        let future = with_flag(&today, NODE).replace("--scope read", "--scope fleet_admin");
        assert_eq!(without_node_key(&read(&future)).unwrap(), None);
    }
}
