//! ov-1950: a preamble naming a device is taken only from that device's
//! relay under root's sshd, as its own command line names it.

use std::collections::HashMap;

use farcooler_transport::SessionPreamble;

use super::{Procs, proves};

/// A process table a test writes: pid to (executable, arguments, parent,
/// name, uid).
#[derive(Default)]
pub(crate) struct Table(HashMap<i32, (String, String, i32, String, u32)>);

/// The pid of the relay in [`Table::relay`].
pub(crate) const RELAY: i32 = 500;

const USER: u32 = 501;

impl Table {
    pub(crate) fn with(mut self, pid: i32, exe: &str, args: &str, parent: i32, uid: u32) -> Self {
        let name = std::path::Path::new(exe).file_name().unwrap().to_string_lossy().into_owned();
        self.0.insert(pid, (exe.into(), args.into(), parent, name, uid));
        self
    }

    /// A real session: `farcoolerd --stdio <args>` run by the user's
    /// `sshd-session` under root's `[priv]` monitor under root's listener.
    pub(crate) fn relay(args: &str) -> Self {
        Self::default()
            .with(100, "/usr/sbin/sshd", "sshd: /usr/sbin/sshd -D", 1, 0)
            .with(300, "/usr/lib/openssh/sshd-session", "sshd-session: me [priv]", 100, 0)
            .with(400, "/usr/lib/openssh/sshd-session", "sshd-session: me@notty", 300, USER)
            .with(RELAY, "/home/me/.local/bin/farcoolerd-canary", &format!("/home/me/.local/bin/farcoolerd-canary --stdio {args}"), 400, USER)
    }
}

impl Procs for Table {
    fn command(&self, pid: i32) -> Option<(String, String)> {
        self.0.get(&pid).map(|p| (p.0.clone(), p.1.clone()))
    }
    fn parent(&self, pid: i32) -> Option<i32> {
        self.0.get(&pid).map(|p| p.2)
    }
    fn name(&self, pid: i32) -> Option<String> {
        self.0.get(&pid).map(|p| p.3.clone())
    }
    fn uid(&self, pid: i32) -> Option<u32> {
        self.0.get(&pid).map(|p| p.4)
    }
}

fn said(scope: &str, client: &str) -> SessionPreamble {
    SessionPreamble { scope: scope.into(), client: Some(client.into()), session_key: None }
}

#[test]
fn a_devices_relay_under_roots_sshd_proves_it() {
    let table = Table::relay("--client phone-7 --scope read");
    assert!(proves(&said("read", "phone-7"), Some(RELAY), &table, false));

    // Through the account's shell, which didn't exec it.
    let table = Table::relay("--client phone-7 --scope read")
        .with(450, "/bin/zsh", "zsh -c ~/.local/bin/farcoolerd-canary --stdio --client phone-7 --scope read", 400, USER)
        .with(RELAY, "/home/me/.local/bin/farcoolerd-canary", "farcoolerd-canary --stdio --client phone-7 --scope read", 450, USER);
    assert!(proves(&said("read", "phone-7"), Some(RELAY), &table, false), "through one shell");

    // A forced command with no scope is host_admin, as the relay sends it.
    let table = Table::relay("--client mac-1");
    assert!(proves(&said("host_admin", "mac-1"), Some(RELAY), &table, false));
}

/// The review's path: a pane writes another device's name, at host_admin.
#[test]
fn another_device_claimed_from_a_pane_is_refused() {
    let pane = Table::relay("--client phone-7 --scope read")
        .with(900, "/usr/bin/tmux", "tmux new-session -d", 1, USER)
        .with(910, "/bin/bash", "-bash", 900, USER)
        .with(920, "/usr/bin/python3", "python3 -c socket…", 910, USER);
    assert!(!proves(&said("host_admin", "phone-o"), Some(920), &pane, false), "a script in a pane");

    // The relay itself, run from the pane (`tmux new -d`, `script`): no sshd.
    let pane = pane.with(930, "/home/me/.local/bin/farcoolerd-canary", "farcoolerd-canary --stdio --client phone-o --scope host_admin", 910, USER);
    assert!(!proves(&said("host_admin", "phone-o"), Some(930), &pane, false), "the relay from a pane");
    let pane = pane.with(940, "/usr/bin/script", "script -q /dev/null", 910, USER).with(
        950,
        "/home/me/.local/bin/farcoolerd-canary",
        "farcoolerd-canary --stdio --client phone-o --scope host_admin",
        940,
        USER,
    );
    assert!(!proves(&said("host_admin", "phone-o"), Some(950), &pane, false), "under `script`");
}

/// A real relay writes what its command line says; anything else is refused,
/// so the device and scope are sshd's, not the connection's.
#[test]
fn a_relay_proves_only_its_own_command_line() {
    let table = Table::relay("--client phone-7 --scope read");
    assert!(!proves(&said("read", "phone-o"), Some(RELAY), &table, false), "another device");
    assert!(!proves(&said("host_admin", "phone-7"), Some(RELAY), &table, false), "a higher scope");
    assert!(!proves(&said("control", "phone-7"), Some(RELAY), &table, false), "another scope");
    assert!(!proves(&said("read", "phone-7"), None, &table, false), "a caller the kernel wouldn't name");
    assert!(!proves(&said("read", "phone-7"), Some(404), &table, false), "a caller gone");
}

/// The sshd above it must be root's: a copy named sshd isn't, nor is a
/// relay two shells down, nor a program that isn't the relay.
#[test]
fn only_roots_sshd_and_the_relay_itself_stand() {
    let copy = Table::default()
        .with(900, "/usr/bin/tmux", "tmux", 1, USER)
        // tmp-exempt: a fake process table's path for a user's copy of sshd; nothing is written
        .with(910, "/tmp/x/sshd", "sshd", 900, USER)
        .with(RELAY, "/home/me/.local/bin/farcoolerd", "farcoolerd --stdio --client phone-o --scope host_admin", 910, USER);
    assert!(!proves(&said("host_admin", "phone-o"), Some(RELAY), &copy, false), "a user's copy named sshd");
    assert!(proves(&said("host_admin", "phone-o"), Some(RELAY), &copy, true), "a test daemon takes a user's sshd");

    let two_shells = Table::relay("--client phone-7 --scope read")
        .with(450, "/bin/sh", "sh -c x", 400, USER)
        .with(460, "/bin/bash", "bash", 450, USER)
        .with(RELAY, "/home/me/.local/bin/farcoolerd", "farcoolerd --stdio --client phone-7 --scope read", 460, USER);
    assert!(!proves(&said("read", "phone-7"), Some(RELAY), &two_shells, false), "two shells down");

    let not_the_relay = Table::relay("--client phone-7 --scope read").with(
        RELAY,
        "/usr/bin/python3",
        "python3 --stdio --client phone-7 --scope read",
        400,
        USER,
    );
    assert!(!proves(&said("read", "phone-7"), Some(RELAY), &not_the_relay, false), "another program");
    let not_stdio = Table::relay("--client phone-7 --scope read").with(
        RELAY,
        "/home/me/.local/bin/farcoolerd",
        "farcoolerd --client phone-7 --scope read",
        400,
        USER,
    );
    assert!(!proves(&said("read", "phone-7"), Some(RELAY), &not_stdio, false), "not --stdio");
}

/// A session key (ov-1899) is the relay's own too: a preamble carries the one
/// on its command line, or none when it has none.
#[test]
fn a_session_key_is_proved_by_the_relays_command_line() {
    let with_key = |key: Option<&str>| SessionPreamble { session_key: key.map(str::to_string), ..said("read", "phone-7") };
    let table = Table::relay("--client phone-7 --scope read --session-key k-1");
    assert!(proves(&with_key(Some("k-1")), Some(RELAY), &table, false));
    assert!(!proves(&with_key(Some("k-2")), Some(RELAY), &table, false), "another key");
    assert!(!proves(&with_key(None), Some(RELAY), &table, false), "the key dropped");

    let table = Table::relay("--client phone-7 --scope read");
    assert!(!proves(&with_key(Some("k-1")), Some(RELAY), &table, false), "a key the relay wasn't given");

    // An empty word reads as `?`, as the relay sends it.
    let table = Table::relay("--client phone-7 --scope read --session-key");
    assert!(proves(&with_key(Some("?")), Some(RELAY), &table, false), "an empty key");
}
