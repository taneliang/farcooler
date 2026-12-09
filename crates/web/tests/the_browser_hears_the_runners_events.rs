//! The browser's subscription to the runner's events, and the probe that
//! costs next to nothing while nothing happens (ov-1762).
//!
//! The fake runner pushes events ahead of an answer, as the daemon's broadcast
//! interleaves with calls on the control channel. As in the dead-tunnel tests,
//! time is a `ManualClock` only the test moves and tokio's is paused.

mod support;

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use bytes::Bytes;
use farcooler_ceremony::Liveness;
use farcooler_protocol::v1::{Empty, TaskChanged, event::Payload};
use farcooler_web::liveness::Link;
use farcooler_web::ssh;
use farcooler_web::wire::Runner;
use serde_json::{Value, json};
use support::{BROWSER_KEY, Ed25519InMemory, HOST_KEY, ManualClock, Seen, Tunnel, Valve, key, line};
use uuid::Uuid;

struct Rig {
    runner: Runner,
    clock: Arc<ManualClock>,
    tunnel: Arc<Tunnel>,
    seen: Arc<Seen>,
}

async fn up(pings: bool) -> Rig {
    let (browser_side, runner_side) = tokio::io::duplex(1 << 16);
    let seen = Arc::new(Seen::default());
    seen.pings_offered.store(pings, Ordering::SeqCst);
    support::serve(runner_side, HOST_KEY, Some(key(BROWSER_KEY).public_key().clone()), seen.clone());
    let tunnel = Arc::new(Tunnel::default());
    let clock = Arc::new(ManualClock::default());
    let link = Link::new(clock.clone(), Liveness::TUNNEL);
    let stream = link.tap(Valve { inner: browser_side, tunnel: tunnel.clone() });
    let mut signer = Ed25519InMemory(key(BROWSER_KEY));
    let conn = ssh::connect(stream, &support::fingerprint(HOST_KEY), "owner", &line(BROWSER_KEY), &mut signer)
        .await
        .expect("connects");
    let runner = Runner::start_watched(conn, link, None, || {}).await.expect("starts");
    settle().await;
    Rig { runner, clock, tunnel, seen }
}

/// Let every task run until all are waiting: tokio's clock is paused.
async fn settle() {
    tokio::time::sleep(Duration::from_millis(1)).await;
}

async fn seconds(rig: &Rig, n: u64) {
    for _ in 0..n {
        rig.clock.advance(1_000);
        settle().await;
    }
}

type Heard = Rc<RefCell<Vec<Value>>>;

fn subscribe(runner: &Runner) -> Heard {
    let heard = Heard::default();
    let into = heard.clone();
    runner.subscribe(Some(Rc::new(move |news: &Value| into.borrow_mut().push(news.clone()))));
    heard
}

#[tokio::test(flavor = "current_thread", start_paused = true)]
async fn every_event_the_connection_receives_reaches_the_subscriber_decoded() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let rig = up(true).await;
            let heard = subscribe(&rig.runner);
            let board = Uuid::from_u128(7);
            *rig.seen.pushing.lock().await = vec![
                Payload::NeedsYouChanged(Empty {}),
                Payload::TaskChanged(TaskChanged {
                    workspace_id: Some(Bytes::copy_from_slice(board.as_bytes())),
                    actor: "user".into(),
                    ..Default::default()
                }),
                Payload::FleetChanged(Empty {}),
                Payload::EventsMissed(Empty {}),
            ];
            rig.runner.needs_you().await.expect("answers");
            settle().await;
            let heard = heard.borrow();
            let kinds: Vec<&str> = heard.iter().map(|news| news["kind"].as_str().unwrap()).collect();
            assert_eq!(kinds, ["needs_you_changed", "task_changed", "fleet_changed", "events_missed"]);
            assert_eq!(heard[1]["workspace"], json!(board.to_string()));
        })
        .await;
}

#[tokio::test(flavor = "current_thread", start_paused = true)]
async fn a_lost_stream_is_said_once_and_to_a_late_subscriber() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let rig = up(true).await;
            let heard = subscribe(&rig.runner);
            rig.tunnel.dead.store(true, Ordering::SeqCst);
            seconds(&rig, 20).await;
            assert!(rig.runner.lost());
            assert_eq!(*heard.borrow(), [json!({ "kind": "lost" })]);
            assert_eq!(*subscribe(&rig.runner).borrow(), [json!({ "kind": "lost" })]);
        })
        .await;
}

#[tokio::test(flavor = "current_thread", start_paused = true)]
async fn a_quiet_link_is_pinged_where_the_runner_can_be() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let rig = up(true).await;
            seconds(&rig, 30).await;
            assert!(rig.seen.pings.load(Ordering::SeqCst) >= 5);
            assert_eq!(rig.seen.probes.load(Ordering::SeqCst), 0, "no daemon.version, with its capability list");
            assert!(rig.runner.check().await);
            assert_eq!(rig.seen.probes.load(Ordering::SeqCst), 0);
            assert!(!rig.runner.lost());
        })
        .await;
}

#[tokio::test(flavor = "current_thread", start_paused = true)]
async fn a_runner_without_link_ping_is_asked_its_version_as_before() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let rig = up(false).await;
            seconds(&rig, 30).await;
            assert!(rig.seen.probes.load(Ordering::SeqCst) >= 5);
            assert_eq!(rig.seen.pings.load(Ordering::SeqCst), 0);
            assert!(!rig.runner.lost());
        })
        .await;
}
