//! The runner's relayed paths, against a local TURN server (ov-1535, second
//! acceptance item, the TURN half).
//!
//! The runner is forced onto relayed candidates (`Config::relay_only`), so the
//! only way the channel opens is through its own TURN allocation:
//!
//! - over UDP;
//! - over TCP, with the TURN server offering no UDP listener at all, so the
//!   runner's one way to the server is a TCP stream (the shim);
//! - over TLS, likewise with no UDP listener, checked against the test's own
//!   certificate authority.
//!
//! Each test also measures keystroke echo through the path (100 echoes against
//! a TCP echo server standing in for sshd and its pty).
//!
//! `#[ignore]`d: they need the test TURN server, `crates/turnsrv`. Run them
//! with `scripts/rtc-paths.sh`, which builds it and sets
//! `FARCOOLER_RTC_TURNSRV`. Run without that variable they fail; they do not
//! skip.

use crate::common;

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::net::SocketAddr;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use common::{Browser, Rig};
use webrtc::peer_connection::RTCIceServer;

/// The test TURN server's names, configured as a self-hosted relay would.
fn local_turn() -> farcooler_rtc::ice::Hosts {
    farcooler_rtc::ice::Hosts::parse("127.0.0.1,localhost")
}

struct Turn {
    child: Child,
    addrs: HashMap<String, SocketAddr>,
    _dir: tempfile::TempDir,
}

impl Drop for Turn {
    fn drop(&mut self) {
        let _ = self.child.kill();
    }
}

fn start_turn(udp: bool, tcp: bool, tls: bool) -> Turn {
    let bin = std::env::var("FARCOOLER_RTC_TURNSRV").expect("FARCOOLER_RTC_TURNSRV names the test TURN server; run scripts/rtc-paths.sh");
    let dir = tempfile::tempdir().unwrap();
    let mut cmd = Command::new(bin);
    if udp {
        cmd.args(["-udp", "127.0.0.1:0"]);
    }
    if tcp {
        cmd.args(["-tcp", "127.0.0.1:0"]);
    }
    if tls {
        make_cert(dir.path());
        cmd.args(["-tls", "127.0.0.1:0"]).arg("-cert").arg(dir.path().join("cert.pem")).arg("-key").arg(dir.path().join("key.pem"));
    }
    let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().expect("start the test TURN server");
    let mut addrs = HashMap::new();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    for line in lines.by_ref() {
        let line = line.unwrap();
        if line == "ready" {
            break;
        }
        let (kind, addr) = line.split_once(' ').unwrap();
        addrs.insert(kind.to_string(), addr.parse().unwrap());
    }
    Turn { child, addrs, _dir: dir }
}

/// A certificate authority (`ca.pem`, what the runner is told to trust) and
/// a leaf for `localhost` signed by it (`cert.pem`, what the server shows).
/// rustls refuses a self-signed CA certificate as a server's own.
fn make_cert(dir: &Path) {
    let run = |args: &[&str]| {
        let ok = Command::new("openssl").current_dir(dir).args(args).stderr(Stdio::null()).stdout(Stdio::null()).status().expect("openssl").success();
        assert!(ok, "openssl {args:?} failed");
    };
    run(&["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=rtc test ca", "-keyout", "ca.key", "-out", "ca.pem"]);
    run(&["req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=localhost", "-keyout", "key.pem", "-out", "leaf.csr"]);
    std::fs::write(dir.join("leaf.ext"), "subjectAltName=DNS:localhost\nbasicConstraints=CA:FALSE\n").unwrap();
    run(&["x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "1", "-extfile", "leaf.ext", "-out", "cert.pem"]);
}

fn trust(cert: &Path) -> std::sync::Arc<rustls::ClientConfig> {
    use rustls::pki_types::CertificateDer;
    use rustls::pki_types::pem::PemObject;
    let mut roots = rustls::RootCertStore::empty();
    for c in CertificateDer::pem_file_iter(cert).unwrap() {
        roots.add(c.unwrap()).unwrap();
    }
    farcooler_rtc::turn_tcp::with_roots(roots)
}

/// Connect a host-only browser to a relay-only runner whose TURN server is
/// `url`, then echo through it. Returns the path and the echo median.
async fn relayed(url: String, tls: Option<std::sync::Arc<rustls::ClientConfig>>, browser_relayed: bool) -> (farcooler_rtc::door::Path, Duration, Duration) {
    let echo = common::echo_server().await;
    let mut rig = Rig::new(echo, |c| {
        c.relay_only = true;
        c.ice_hosts = local_turn();
        if let Some(t) = tls {
            c.tls = t;
        }
    });
    let browser_ice = if browser_relayed {
        // The browser's own TURN is UDP; browsers do TCP and TLS themselves.
        vec![RTCIceServer { urls: vec![url.replace("turns:localhost", "turn:127.0.0.1").replace("?transport=tcp", "?transport=udp")], username: "rtc".into(), credential: "rtc".into() }]
    } else {
        vec![]
    };
    let mut browser = Browser::new(browser_ice, browser_relayed).await;
    rig.ice_servers("s", std::slice::from_ref(&url), "rtc", "rtc").await;
    let opened = browser.connect(&rig, "s", Duration::from_secs(20)).await.unwrap_or_else(|e| panic!("no channel through {url}: {e}"));
    let path = rig.path("s").await;
    let _ = browser.echoes(10).await;
    let median = common::median(browser.echoes(100).await);
    eprintln!("{url}: open in {} ms, {path:?}, echo median {:.2} ms", opened.as_millis(), median.as_secs_f64() * 1000.0);
    (path, opened, median)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the test TURN server: scripts/rtc-paths.sh"]
async fn the_runner_relays_through_turn_over_udp() {
    let turn = start_turn(true, false, false);
    let (path, _, echo) = relayed(format!("turn:{}?transport=udp", turn.addrs["udp"]), None, false).await;
    assert_eq!((path.kind.as_str(), path.wire.as_str()), ("relay", "udp"));
    assert!(echo < Duration::from_millis(40), "echo through a loopback TURN took {echo:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the test TURN server: scripts/rtc-paths.sh"]
async fn the_runner_relays_through_turn_over_tcp_with_no_udp_to_the_server() {
    let turn = start_turn(false, true, false);
    assert!(!turn.addrs.contains_key("udp"));
    let (path, _, echo) = relayed(format!("turn:{}?transport=tcp", turn.addrs["tcp"]), None, false).await;
    assert_eq!((path.kind.as_str(), path.wire.as_str()), ("relay", "tcp"));
    assert!(echo < Duration::from_millis(40), "echo through TURN over TCP took {echo:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the test TURN server: scripts/rtc-paths.sh"]
async fn the_runner_relays_through_turn_over_tls_with_no_udp_to_the_server() {
    let turn = start_turn(false, false, true);
    let port = turn.addrs["tls"].port();
    let tls = trust(&turn._dir.path().join("ca.pem"));
    let (path, _, echo) = relayed(format!("turns:localhost:{port}?transport=tcp"), Some(tls), false).await;
    assert_eq!((path.kind.as_str(), path.wire.as_str()), ("relay", "tls"));
    assert!(echo < Duration::from_millis(40), "echo through TURN over TLS took {echo:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the test TURN server: scripts/rtc-paths.sh"]
async fn a_tls_server_the_runner_does_not_trust_gives_no_path() {
    let turn = start_turn(false, false, true);
    let port = turn.addrs["tls"].port();
    let echo = common::echo_server().await;
    let rig = Rig::new(echo, |c| {
        c.relay_only = true;
        // On the allowlist, so the only thing refusing it is the certificate.
        c.ice_hosts = local_turn();
        c.open_timeout = Duration::from_secs(5);
    });
    let mut browser = Browser::new(vec![], false).await;
    rig.ice_servers("s", &[format!("turns:localhost:{port}?transport=tcp")], "rtc", "rtc").await;
    let r = browser.connect(&rig, "s", Duration::from_secs(10)).await;
    assert!(r.is_err(), "a channel opened through a TURN server with a certificate nobody trusts");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the test TURN server: scripts/rtc-paths.sh"]
async fn both_sides_relayed_over_udp() {
    let turn = start_turn(true, false, false);
    let (path, _, echo) = relayed(format!("turn:{}?transport=udp", turn.addrs["udp"]), None, true).await;
    assert_eq!(path.kind, "relay");
    assert!(echo < Duration::from_millis(40), "echo with both sides relayed took {echo:?}");
}

/// sshd standing in as a firehose: on each connection it writes as fast as
/// the socket takes it, and counts what the socket took.
async fn firehose(written: std::sync::Arc<std::sync::atomic::AtomicU64>) -> SocketAddr {
    use tokio::io::AsyncWriteExt;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = listener.accept().await {
            let written = written.clone();
            tokio::spawn(async move {
                let chunk = vec![b'x'; 64 * 1024];
                while s.write_all(&chunk).await.is_ok() {
                    written.fetch_add(chunk.len() as u64, std::sync::atomic::Ordering::Relaxed);
                }
            });
        }
    });
    addr
}

/// A peer that stops acknowledging (a dead network, a suspended tab) must
/// not make the runner hold sshd's output: past the send buffer the splice
/// stops reading sshd, and TCP pushes back on it. The TURN server is frozen
/// with SIGSTOP, so the runner's packets vanish without an error to end the
/// session early.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the test TURN server: scripts/rtc-paths.sh"]
async fn a_stalled_peer_does_not_make_the_runner_buffer_sshds_output() {
    use std::sync::atomic::Ordering;
    let turn = start_turn(true, false, false);
    let written = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    let sshd = firehose(written.clone()).await;
    let rig = Rig::new(sshd, |c| {
        c.relay_only = true;
        c.ice_hosts = local_turn();
    });
    let mut browser = Browser::new(vec![], false).await;
    rig.ice_servers("s", &[format!("turn:{}?transport=udp", turn.addrs["udp"])], "rtc", "rtc").await;
    browser.connect(&rig, "s", Duration::from_secs(20)).await.expect("the channel opens");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(written.load(Ordering::Relaxed) > 0, "the firehose never wrote, so the stall below would prove nothing");

    let pid = turn.child.id().to_string();
    assert!(Command::new("kill").args(["-STOP", &pid]).status().unwrap().success());
    tokio::time::sleep(Duration::from_millis(500)).await;
    let at_stall = written.load(Ordering::Relaxed);
    tokio::time::sleep(Duration::from_secs(3)).await;
    let after = written.load(Ordering::Relaxed) - at_stall;
    let _ = Command::new("kill").args(["-CONT", &pid]).status();
    eprintln!("sshd wrote {after} bytes in the 3 s after the peer stalled");
    assert!(after < 16 * 1024 * 1024, "the runner kept taking sshd's output from a stalled peer: {after} bytes in 3 s");
}

/// A relayed session held after its ICE failed (ov-1653), moved by the page's
/// restart. The restart gathers afresh on new sockets, and the runner's relay
/// over TCP is allocated again through a new shim, with the restart's own
/// credentials: the same data channel carries bytes after.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the test TURN server: scripts/rtc-paths.sh"]
async fn a_relayed_session_held_after_its_path_failed_is_moved_by_a_restart() {
    let turn = start_turn(false, true, false);
    let url = format!("turn:{}?transport=tcp", turn.addrs["tcp"]);
    let echo = common::echo_server().await;
    let mut rig = Rig::new(echo, |c| {
        common::quick(Duration::from_secs(60))(c);
        // Long enough for a first relayed connect, which waits on a TURN
        // allocation and on the browser nominating a relayed pair.
        c.ice_timeouts = Some((Duration::from_secs(1), Duration::from_secs(5)));
        c.relay_only = true;
        c.ice_hosts = local_turn();
    });
    let mut browser = Browser::new(vec![], false).await;
    rig.ice_servers("s1", std::slice::from_ref(&url), "rtc", "rtc").await;
    browser.connect(&rig, "s1", Duration::from_secs(20)).await.expect("a relayed channel opens");
    assert_eq!(rig.path("s1").await.kind, "relay");
    assert_eq!(browser.echoes(2).await.len(), 2);

    common::go_quiet(&browser).await;
    common::until("the door holds the session", Duration::from_secs(10), || rig.door.held() == 1).await;
    rig.ice_servers("s2", std::slice::from_ref(&url), "rtc", "rtc").await;
    let trickle = common::wake(&rig, &browser, "s2", "s1").await.expect("the restart is answered");
    common::until("the held session has a path again", Duration::from_secs(15), || rig.door.held() == 0).await;
    assert_eq!(browser.echoes(3).await.len(), 3, "the same channel carries bytes after the restart");
    let moved = rig.path("s1").await;
    assert_eq!((moved.kind.as_str(), moved.wire.as_str()), ("relay", "tcp"), "{moved:?}");
    trickle.abort();
}
