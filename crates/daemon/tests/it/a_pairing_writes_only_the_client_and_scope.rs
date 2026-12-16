//! A paired device's line names its client and scope, and nothing a removed
//! transport once read (ov-1538: no `--node-key`).

use std::path::Path;

use farcooler_daemon::{enrollment, service::Service};
use farcooler_protocol::v1::{ClientEnroll, Scope};

const KEY: &str =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA phone";

/// A short scratch root: `Service::open_in` stands up a tmux server keyed off
/// this path, and a socket path has a 108-byte ceiling.
async fn open_service(root: &Path) -> Service {
    let home = root.join("home");
    std::fs::create_dir_all(&home).expect("a scratch home");
    farcooler_daemon::service::stub_agents_in_this_process();
    Service::open_in(root.to_path_buf()).await.expect("service").enrolling_into(home.join(".ssh").join("authorized_keys"))
}

#[tokio::test]
async fn a_pairing_writes_the_client_and_the_scope_and_nothing_else() {
    let dir = tempfile::tempdir().unwrap();
    let service = open_service(dir.path()).await;
    let asked = ClientEnroll {
        public_key: KEY.into(),
        label: "Phone".into(),
        client_id: "phone-1".into(),
        scope: Scope::Control as i32,
        ..Default::default()
    };
    enrollment::enroll(&service, &asked).await.expect("paired");

    let text = std::fs::read_to_string(service.authorized_keys()).unwrap();
    let line = text.lines().find(|l| l.contains("--client phone-1")).expect("the phone's line");
    // The forced command ends at the scope: no flag follows it.
    assert!(line.starts_with("restrict,command=\""), "{line}");
    assert!(line.contains(" --client phone-1 --scope control\" ssh-ed25519 "), "{line}");
    assert!(!line.contains("--node-key"), "{line}");
}
