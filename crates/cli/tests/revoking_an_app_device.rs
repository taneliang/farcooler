//! Revoking an app-installed device, through the real command (ov-1581).
//!
//! `farcooler client apps --revoke` names the app devices, asks, sends one
//! `client.revoke` per device, and says what it did. The pure planning half is
//! unit-tested in `clients.rs`; this is the half nothing reached: the requests
//! that go out and the words the person reads.
//!
//! The runner is a stand-in on a private socket. A real daemon here would
//! rewrite an `authorized_keys`, and nothing in this suite may do that.
use std::sync::{Arc, Mutex};

use farcooler_protocol::v1::{self as pb, Request, Response, Scope, request, response, result};
use farcooler_transport::{Handler, HandshakeConfig, Peer, UnixListenerServer};

fn line(client_id: &str, label: &str, passkey: bool, shell_access: bool) -> pb::EnrolledClient {
    pb::EnrolledClient {
        client_id: client_id.into(),
        label: label.into(),
        passkey,
        shell_access,
        scope: Scope::Control as i32,
        ..Default::default()
    }
}

/// Answers `client.list` with a phone, a Mac (two lines) and a browser, and
/// records every `client.revoke` it is sent.
struct Runner {
    revoked: Arc<Mutex<Vec<(String, bool)>>>,
}

impl Handler for Runner {
    fn peer(&self) -> Peer {
        Peer { client_id: None, scope: Scope::HostAdmin }
    }
    async fn handle(&self, req: Request) -> Response {
        let value = match (req.method.as_str(), req.payload) {
            ("client.list", _) => result::Value::ClientList(pb::ClientList {
                items: vec![
                    line("phone-1", "Ada's iPhone", false, false),
                    line("mac-1", "Ada's MacBook", false, false),
                    line("mac-1", "Ada's MacBook", false, true),
                    line("browser-1", "Safari", true, false),
                ],
            }),
            ("client.revoke", Some(request::Payload::ClientRevoke(p))) => {
                self.revoked.lock().unwrap().push((p.client_id, p.with_added));
                result::Value::ClientList(pb::ClientList { items: vec![line("browser-1", "Safari", true, false)] })
            }
            (other, _) => panic!("the stand-in runner was asked for {other}"),
        };
        Response {
            request_id: req.request_id,
            outcome: Some(response::Outcome::Result(pb::Result { value: Some(value) })),
        }
    }
}

/// Runs `farcooler client apps --revoke --yes` against the stand-in and returns
/// what it printed and what the runner was asked to revoke.
async fn revoke_apps() -> (std::process::Output, Vec<(String, bool)>) {
    // Short, because a socket path must fit `SUN_LEN` and macOS's tmp does not.
    let dir = tempfile::Builder::new().prefix("rv").tempdir_in("/tmp").unwrap();
    let socket = dir.path().join("farcoolerd.sock");
    let revoked = Arc::new(Mutex::new(Vec::new()));
    let server = UnixListenerServer::bind(&socket).expect("bind");
    let handler = revoked.clone();
    tokio::spawn(async move {
        let _ = server
            .serve(move |_| {
                Some((HandshakeConfig { daemon_version: "test".into() }, Runner { revoked: handler.clone() }))
            })
            .await;
    });
    let output = tokio::process::Command::new(env!("CARGO_BIN_EXE_farcooler"))
        .env("FARCOOLER_HOME", dir.path())
        .args(["client", "apps", "--revoke", "--yes"])
        .output()
        .await
        .unwrap();
    let sent = revoked.lock().unwrap().clone();
    (output, sent)
}

#[tokio::test]
async fn revoking_app_devices_sends_one_revoke_each_and_says_so() {
    let (output, sent) = revoke_apps().await;
    let said = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{said}{}", String::from_utf8_lossy(&output.stderr));

    // One request per device, never per line: a Mac's two keys go with one.
    assert_eq!(sent, vec![("phone-1".to_string(), false), ("mac-1".to_string(), false)]);

    assert!(said.contains("This removes 2 app devices from this runner:"), "{said}");
    assert!(said.contains("1 web device stay."), "{said}");
    assert!(said.contains("revoked Ada's iPhone (phone-1)"), "{said}");
    assert!(said.contains("revoked Ada's MacBook (mac-1)"), "{said}");
    assert!(said.contains("Any shell those devices already had open stays open. Audit the runner."), "{said}");
    assert!(!said.contains("Safari ("), "the browser was revoked: {said}");
}
