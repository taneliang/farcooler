//! Two tabs on one SSH login (ov-1898), as the SharedWorker gives them: the
//! worker logs in once, and each tab runs a session of its own on channels the
//! worker opened. One tab going takes only its own channels.

mod support;

use std::rc::Rc;
use std::sync::Arc;

use farcooler_web::handshake::{self, HANDSHAKE};
use farcooler_web::liveness::{Clock, Link};
use farcooler_web::local::local_link;
use farcooler_web::session_key::{self, Login, Sign};
use farcooler_web::ssh::{Connection, SignError};
use farcooler_web::wire::Runner;
use farcooler_web::share;
use p256::ecdsa::signature::Signer as _;
use p256::ecdsa::{Signature, SigningKey};
use support::{BROWSER_KEY, Ed25519InMemory, HOST_KEY, ManualClock, Seen, TERMINAL, fingerprint, key, line};

/// One channel as the worker hands it to a tab: a plain stream.
async fn open(login: Rc<Connection>) -> Result<tokio::io::DuplexStream, String> {
    let channel = share::channel(&login).await.map_err(|e| e.to_string())?;
    let (tab, worker) = tokio::io::duplex(1 << 16);
    tokio::task::spawn_local(share::carry(channel, worker));
    Ok(tab)
}

async fn tab(login: &Rc<Connection>) -> Runner {
    let clock: Arc<dyn Clock> = Arc::new(ManualClock::default());
    let link = Link::new(clock, farcooler_ceremony::Liveness::TUNNEL);
    let more = login.clone();
    let local = local_link(Some(open(login.clone()).await.expect("a channel")), move || open(more.clone()), link.clone());
    Runner::start_local(local, link, None, || {}).await.expect("the tab's session starts")
}

#[tokio::test]
async fn two_tabs_work_on_one_login_and_one_leaving_leaves_the_other() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let (browser_side, runner_side) = tokio::io::duplex(1 << 16);
            let seen = Arc::new(Seen::default());
            support::serve(runner_side, HOST_KEY, Some(key(BROWSER_KEY).public_key().clone()), seen.clone());
            let clock: Arc<dyn Clock> = Arc::new(ManualClock::default());
            let signer = Ed25519InMemory(key(BROWSER_KEY));
            let login = handshake::log_in(clock, HANDSHAKE, browser_side, &fingerprint(HOST_KEY), "owner", None, &line(BROWSER_KEY), signer)
                .await
                .expect("the worker logs in");
            let login = Rc::new(login);

            let (a, b) = (tab(&login).await, tab(&login).await);
            assert_eq!(a.terminals().await.expect("terminal.list")[0].id, TERMINAL.to_string());
            drop(a);
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;

            let (shown_tx, mut shown) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
            let pane = b.attach(TERMINAL, move |bytes| { let _ = shown_tx.send(bytes.to_vec()); }, || {}).await.expect("terminal.attach");
            assert_eq!(shown.recv().await.unwrap(), b"replay$ ");
            pane.write(b"hi").await.expect("terminal.write");
            let mut echoed = Vec::new();
            while echoed.len() < 2 {
                echoed.extend(shown.recv().await.unwrap());
            }
            assert_eq!(echoed, b"hi");
            assert_eq!(*seen.hellos.lock().await, ["farcooler-web"; 3], "a hello for each tab, and one for the pane");
        })
        .await;
}

/// WebCrypto's half of a session key (ov-1899).
struct SoftKey(SigningKey);

impl Sign for SoftKey {
    fn sign(&mut self, data: Vec<u8>) -> std::pin::Pin<Box<dyn Future<Output = Result<Vec<u8>, SignError>> + Send>> {
        let signature: Signature = self.0.sign(&data);
        Box::pin(async move { Ok(signature.to_bytes().to_vec()) })
    }
}

/// The runner admits only the session key, so it is what signed.
#[tokio::test]
async fn a_session_key_signs_the_shared_login() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let secret = SigningKey::from_slice(&[7; 32]).unwrap();
            let session_line = session_key::public_line(secret.verifying_key().to_sec1_point(false).as_bytes()).unwrap();
            let (browser_side, runner_side) = tokio::io::duplex(1 << 16);
            let admitted = russh::keys::PublicKey::from_openssh(&session_line).unwrap();
            support::serve(runner_side, HOST_KEY, Some(admitted), Arc::new(Seen::default()));
            let clock: Arc<dyn Clock> = Arc::new(ManualClock::default());
            let session = Login { line: session_line, signer: Box::new(SoftKey(secret)) };
            let signer = Ed25519InMemory(key(BROWSER_KEY));
            let login = handshake::log_in(clock, HANDSHAKE, browser_side, &fingerprint(HOST_KEY), "owner", Some(session), &line(BROWSER_KEY), signer)
                .await
                .expect("the worker logs in with the session key");
            assert_eq!(tab(&Rc::new(login)).await.terminals().await.expect("terminal.list")[0].id, TERMINAL.to_string());
        })
        .await;
}

#[tokio::test]
async fn the_shared_login_pins_the_host_key_too() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let (browser_side, runner_side) = tokio::io::duplex(1 << 16);
            support::serve(runner_side, HOST_KEY, None, Arc::new(Seen::default()));
            let clock: Arc<dyn Clock> = Arc::new(ManualClock::default());
            let signer = Ed25519InMemory(key(BROWSER_KEY));
            let refused = handshake::log_in(clock, HANDSHAKE, browser_side, "SHA256:another", "owner", None, &line(BROWSER_KEY), signer).await;
            assert_eq!(refused.err().map(|e| e.word()), Some("host_key_changed"));
        })
        .await;
}

#[tokio::test]
async fn the_room_left_on_a_login_is_counted_and_given_back() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let (browser_side, runner_side) = tokio::io::duplex(1 << 16);
            let seen = Arc::new(Seen::default());
            seen.max_sessions.store(4, std::sync::atomic::Ordering::SeqCst);
            support::serve(runner_side, HOST_KEY, Some(key(BROWSER_KEY).public_key().clone()), seen.clone());
            let clock: Arc<dyn Clock> = Arc::new(ManualClock::default());
            let signer = Ed25519InMemory(key(BROWSER_KEY));
            let login = handshake::log_in(clock, HANDSHAKE, browser_side, &fingerprint(HOST_KEY), "owner", None, &line(BROWSER_KEY), signer)
                .await
                .expect("the worker logs in");
            let login = Rc::new(login);

            let a = tab(&login).await;
            assert_eq!(share::room(&login, 9).await, 3, "one of four is the tab's");
            assert_eq!(share::room(&login, 2).await, 2, "no more than was asked for");
            // Counting kept none: three more fit, and a fourth is refused.
            let (_b, _c, _d) = (tab(&login).await, tab(&login).await, tab(&login).await);
            assert_eq!(share::room(&login, 9).await, 0);
            assert!(share::channel(&login).await.is_err());
            assert_eq!(a.terminals().await.expect("terminal.list")[0].id, TERMINAL.to_string());
        })
        .await;
}
