//! The local web client's link (ov-1471): no SSH of its own, one opened byte
//! stream per channel, as `farcooler web` gives one WebSocket per channel and
//! splices each to the daemon's socket.
//!
//! The opener here runs each channel through the in-process fake runner (an
//! exec of `--stdio` turned into a plain stream), standing in for the bridge,
//! so the session on top is exercised exactly as the page's is:
//!
//! - The control session and a pane's stream are two channels the link
//!   opened, each named by this crate's hello, and the pane's input still goes
//!   on the control channel. Make `local_link` reuse one stream and the
//!   attach shares the control channel.
//! - The first connection the page dialed is the control session's, so a
//!   reconnect's dial is the one that decides whether the core answers. Drop
//!   `first` in `local_link` and the opener is called twice.
//! - Bytes on every channel count as heard, as every SSH channel's do.

mod support;

use std::cell::Cell;
use std::rc::Rc;
use std::sync::Arc;

use farcooler_web::liveness::{Clock, Link};
use farcooler_web::local::local_link;
use farcooler_web::ssh;
use farcooler_web::wire::Runner;
use support::{BROWSER_KEY, Ed25519InMemory, HOST_KEY, ManualClock, Seen, TERMINAL, fingerprint, key, line};

#[tokio::test]
async fn a_local_core_opens_a_channel_per_session_and_counts_every_byte() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let (browser_side, runner_side) = tokio::io::duplex(1 << 16);
            let seen = Arc::new(Seen::default());
            support::serve(runner_side, HOST_KEY, None, seen.clone());
            let mut signer = Ed25519InMemory(key(BROWSER_KEY));
            let ssh = Rc::new(
                ssh::connect(browser_side, &fingerprint(HOST_KEY), "owner", &line(BROWSER_KEY), &mut signer).await.expect("connects"),
            );
            let channel = |ssh: Rc<ssh::Connection>| async move {
                let channel = ssh.channel_open_session().await.map_err(|e| e.to_string())?;
                channel.exec(true, "farcoolerd --stdio").await.map_err(|e| e.to_string())?;
                Ok::<_, String>(channel.into_stream())
            };

            let first = channel(ssh.clone()).await.unwrap();
            let opened = Rc::new(Cell::new(0));
            let (count, dialer) = (opened.clone(), ssh.clone());
            let clock: Arc<dyn Clock> = Arc::new(ManualClock::default());
            let link = Link::new(clock, farcooler_ceremony::Liveness::TUNNEL);
            let local = local_link(
                Some(first),
                move || {
                    count.set(count.get() + 1);
                    channel(dialer.clone())
                },
                link.clone(),
            );
            let runner = Runner::start_local(local, link.clone(), None, || {}).await.expect("the control session starts");
            assert_eq!(opened.get(), 0, "the control session used the connection the page dialed");
            let heard_at_hello = link.heard_count();
            assert!(heard_at_hello > 0, "the control channel's bytes count as heard");

            let terminals = runner.terminals().await.expect("terminal.list");
            assert_eq!(terminals[0].id, TERMINAL.to_string());

            let (shown_tx, mut shown) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
            let pane = runner
                .attach(TERMINAL, move |bytes| { let _ = shown_tx.send(bytes.to_vec()); }, || {})
                .await
                .expect("terminal.attach");
            assert_eq!(shown.recv().await.unwrap(), b"replay$ ");
            assert_eq!(opened.get(), 1, "the pane's stream is a channel of its own");

            pane.write(b"hi").await.expect("terminal.write");
            let mut echoed = Vec::new();
            while echoed.len() < 2 {
                echoed.extend(shown.recv().await.unwrap());
            }
            assert_eq!(echoed, b"hi");
            assert_eq!(*seen.hellos.lock().await, ["farcooler-web", "farcooler-web"]);
            let requests = seen.requests.lock().await.clone();
            let control = requests.iter().find(|(_, m)| m == "terminal.list").unwrap().0;
            let stream = requests.iter().find(|(_, m)| m == "terminal.attach").unwrap().0;
            assert_ne!(control, stream, "a pane's bytes have a channel of their own");
            assert!(requests.iter().filter(|(_, m)| m == "terminal.write").all(|(c, _)| *c == control));
            assert!(link.heard_count() > heard_at_hello, "the pane's channel counts as heard too");
        })
        .await;
}
