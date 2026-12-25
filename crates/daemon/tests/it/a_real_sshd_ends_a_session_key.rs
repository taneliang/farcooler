//! A browser's session key line (ov-1899), as the fence writes it, in front of
//! a real sshd and the daemon: it serves the browser's scope, and it stops
//! admitting anyone once it has expired or its line is gone.
//!
//! `expiry-time` is sshd's to enforce, so only sshd can say the line is right:
//! one it couldn't read would be refused whole, and one whose `Z` it took for
//! local time would last hours too long or too short.
//!
//! One that went unused too long is the daemon's to refuse (ov-2144): sshd
//! admits it once more, and the line is gone for the login after.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use farcooler_fence::{self as fence, Grant, Placement};
use farcooler_protocol::v1::{Scope, result};
use farcooler_transport::{Client, request};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use crate::real_sshd::{self, Runner, within};

const WEB: &str = "web-1";

/// A passkey's line for this build's app host. Nothing here signs with it.
fn passkey() -> String {
    use base64ct::{Base64, Encoding};
    let name = "sk-ecdsa-sha2-nistp256@openssh.com";
    let secret = p256::ecdsa::SigningKey::from_slice(&[7; 32]).unwrap();
    let mut blob = Vec::new();
    for field in [name.as_bytes(), b"nistp256", secret.verifying_key().to_sec1_point(false).as_bytes(), fence::app_host().as_bytes()] {
        blob.extend_from_slice(&(field.len() as u32).to_be_bytes());
        blob.extend_from_slice(field);
    }
    format!("{name} {} webauthn", Base64::encode_string(&blob))
}

/// A P-256 key OpenSSH made: the kind WebCrypto makes, in a file `ssh` reads.
fn browser_key(runner: &Runner) -> (PathBuf, String) {
    let path = runner.runtime.join("session-key");
    let made = std::process::Command::new("/usr/bin/ssh-keygen")
        .args(["-q", "-t", "ecdsa", "-b", "256", "-N", "", "-C", "browser", "-f"])
        .arg(&path)
        .status()
        .expect("run ssh-keygen");
    assert!(made.success());
    let line = std::fs::read_to_string(path.with_extension("pub")).unwrap();
    (path, line.trim().to_string())
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() as i64
}

/// When a session key enrolled `secs` ago ends.
fn enrolled_ago(secs: i64) -> i64 {
    now() - secs + fence::SESSION_KEY_LIFE_SECS
}

/// The browser's passkey line, and its session key's good until `expires_at`.
fn enroll(runner: &Runner, key: &str, scope: Scope, expires_at: Option<i64>) {
    let mut lines = vec![fence::render(&passkey(), "Chrome", WEB, scope, Grant::FarCooler).unwrap()];
    if let Some(at) = expires_at {
        lines.push(fence::render_session_key(key, "Chrome", WEB, scope, at).unwrap());
    }
    let keys = runner.runtime.join("ssh").join("authorized_keys");
    fence::write(&keys, fence::AUTHORIZED_KEYS, &lines, &[], Placement::Last).unwrap();
}

fn ssh(runner: &Runner, identity: &Path) -> Command {
    let mut ssh = Command::new("/usr/bin/ssh");
    ssh.args(["-T", "-F", "none", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR"])
        .arg("-i")
        .arg(identity)
        .args(["-p", &runner.port.to_string(), "127.0.0.1", "ignored"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    ssh
}

async fn connect(runner: &Runner, identity: &Path) -> (Child, Client<ChildStdout, ChildStdin>) {
    let mut child = ssh(runner, identity).spawn().expect("run ssh");
    let (stdout, stdin) = (child.stdout.take().unwrap(), child.stdin.take().unwrap());
    let client = within(runner, "the handshake", Client::over(stdout, stdin, "test-browser", "0.0.0")).await.expect("a session key's connection is served");
    (child, client)
}

async fn refused(runner: &Runner, identity: &Path) -> String {
    let out = within(runner, "the refused login", ssh(runner, identity).stdin(std::process::Stdio::null()).output()).await.expect("run ssh");
    assert!(!out.status.success(), "sshd admitted it");
    String::from_utf8_lossy(&out.stderr).into_owned()
}

#[tokio::test]
async fn a_session_key_is_served_until_it_expires_or_its_line_goes() {
    let runner = real_sshd::start_with(Some(&passkey()), WEB, Scope::Control).await;
    let (identity, key) = browser_key(&runner);

    // Good for days yet, and nobody has used it: the daemon serves nothing, and doesn't say hello, which is how the
    // browser knows to connect again for its passkey.
    enroll(&runner, &key, Scope::Read, Some(enrolled_ago(fence::SESSION_KEY_IDLE_SECS + 60)));
    let mut child = ssh(&runner, &identity).spawn().expect("run ssh");
    let (stdout, stdin) = (child.stdout.take().unwrap(), child.stdin.take().unwrap());
    let greeted = within(&runner, "the idle key's login", Client::over(stdout, stdin, "test-browser", "0.0.0")).await.is_ok();
    assert!(!greeted, "a session key unused too long got a hello");
    let keys = runner.runtime.join("ssh").join("authorized_keys");
    within(&runner, "the idle key's line to go", async {
        while std::fs::read_to_string(&keys).unwrap().contains("--session-key") {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }).await;
    let said = refused(&runner, &identity).await;
    assert!(said.contains("Permission denied"), "{said}");

    enroll(&runner, &key, Scope::Read, Some(enrolled_ago(3600)));
    let (_ssh, mut client) = connect(&runner, &identity).await;
    let host = client.call(request("host.get")).await.unwrap_or_else(|err| {
        panic!("host.get: {err:?}; sshd's log:\n{}", std::fs::read_to_string(&runner.log).unwrap_or_default())
    });
    let Some(result::Value::Host(_)) = host.value else { panic!("not a host: {host:?}") };
    let shutdown = client.call(request("daemon.shutdown")).await;
    assert!(shutdown.is_err(), "a `read` line's session key did more than read");

    // One second over.
    enroll(&runner, &key, Scope::Read, Some(now() - 1));
    let said = refused(&runner, &identity).await;
    assert!(said.contains("Permission denied"), "{said}");

    enroll(&runner, &key, Scope::Read, Some(enrolled_ago(3600)));
    connect(&runner, &identity).await;

    enroll(&runner, &key, Scope::Read, None);
    let said = refused(&runner, &identity).await;
    assert!(said.contains("Permission denied"), "{said}");
}

/// A phone's kept key (ov-2167): the same line with no end, until it is gone.
#[tokio::test]
async fn a_phones_kept_key_is_served_with_no_end_until_its_line_goes() {
    let runner = real_sshd::start_with(Some(&passkey()), WEB, Scope::Control).await;
    let (identity, key) = browser_key(&runner);
    let keys = runner.runtime.join("ssh").join("authorized_keys");
    enroll(&runner, &key, Scope::Read, Some(now() + 3600));
    let entries = fence::read(&keys, fence::AUTHORIZED_KEYS).unwrap();
    let ending = entries.iter().find(|e| fence::session_key(e).is_some()).expect("the line it was enrolled with");
    // Kept eight days ago: past any session key's end.
    let held = fence::Held { platform: fence::Platform::Ios, since: now() - 8 * 86_400, phone: [7; 16] };
    let kept = fence::hold_session_key(ending, Scope::Read, held).unwrap();
    assert!(!kept.contains("expiry-time"), "{kept}");
    fence::write(&keys, fence::AUTHORIZED_KEYS, &[fence::render(&passkey(), "Phone", WEB, Scope::Read, Grant::FarCooler).unwrap(), kept], &[], Placement::Last).unwrap();

    let (_ssh, mut client) = connect(&runner, &identity).await;
    client.call(request("host.get")).await.expect("a kept key is served");
    assert!(client.call(request("daemon.shutdown")).await.is_err(), "a `read` line's kept key did more than read");

    enroll(&runner, &key, Scope::Read, None);
    let said = refused(&runner, &identity).await;
    assert!(said.contains("Permission denied"), "{said}");
}
