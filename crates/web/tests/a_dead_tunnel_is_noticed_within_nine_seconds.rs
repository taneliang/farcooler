//! The browser notices a tunnel that died without a word (ov-772, plan-763
//! slice 9) by the rule every other client uses: `Liveness::TUNNEL`.
//!
//! A tunnel that dies sends nothing — no reset, no end of stream — so the page
//! sees a connection that is open and silent. Here that is a valve between the
//! page's SSH and an in-process runner: shut, it swallows every write and
//! delivers nothing, as the real tunnel does after a runner restart or another
//! device's revocation drops its relay state.
//!
//! **No test here depends on how fast the machine is.** The watch reads and
//! sleeps on a `ManualClock` that only the test moves, one second at a time;
//! tokio's own clock is paused, which makes "let everything settle" a step that
//! costs no wall time and cannot be too short.
//!
//! Each test goes red without the code it names:
//! - `Watch::step` counting (a probe that does not count, or a reset that does
//!   not reset): the unit tests and the end-to-end one;
//! - `Link::tap` (the page never hears the runner): the healthy-link test sees
//!   a loss on a link that is answering every probe;
//! - `Runner::start_watched`'s probe: the quiet-link test sees no probe sent;
//! - `Pane`'s `link.lost()` arm: the pane test never sees `ended`.

mod support;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use farcooler_ceremony::Liveness;
use farcooler_web::liveness::{Link, Step, Watch};
use farcooler_web::ssh;
use farcooler_web::wire::Runner;
use support::{BROWSER_KEY, Ed25519InMemory, HOST_KEY, ManualClock, Seen, TERMINAL, Tunnel, Valve, key, line};

// ---- the rule, on its own ----

#[test]
fn a_silent_link_is_probed_at_each_interval_and_dead_on_the_one_past_the_allowance() {
    let l = Liveness::TUNNEL;
    let every = l.probe_after.as_millis() as u64;
    let mut watch = Watch::new(l, 1_000);
    assert_eq!(watch.step(1_000), Step::Wait(every));
    assert_eq!(watch.step(1_000 + every - 1), Step::Wait(1));
    let mut at = 1_000;
    for n in 1..=l.unanswered {
        at += every;
        assert_eq!(watch.step(at), Step::Probe, "probe {n} of {}", l.unanswered);
        assert_eq!(watch.step(at), Step::Wait(every), "a probe is counted once");
    }
    at += every;
    assert_eq!(watch.step(at), Step::Dead);
    assert_eq!(at - 1_000, l.noticed_within().as_millis() as u64);
}

#[test]
fn anything_heard_resets_the_clock_and_the_count() {
    let l = Liveness::TUNNEL;
    let every = l.probe_after.as_millis() as u64;
    let mut watch = Watch::new(l, 0);
    assert_eq!(watch.step(every), Step::Probe);
    assert_eq!(watch.step(2 * every), Step::Probe);
    watch.heard(2 * every + 500);
    // The allowance starts over from the byte, not from the link's opening.
    assert_eq!(watch.step(3 * every), Step::Wait(500));
    assert_eq!(watch.step(3 * every + 500), Step::Probe);
    assert_eq!(watch.step(4 * every + 500), Step::Probe);
    assert_eq!(watch.step(5 * every + 500), Step::Dead);
}

/// A timer that fires late, as a hidden tab's does, sends one probe and waits
/// a whole interval for its answer; it does not count the minutes it missed as
/// unanswered probes.
#[test]
fn a_late_look_sends_one_probe_and_gives_it_a_full_interval() {
    let l = Liveness::TUNNEL;
    let every = l.probe_after.as_millis() as u64;
    let mut watch = Watch::new(l, 0);
    assert_eq!(watch.step(120_000), Step::Probe);
    assert_eq!(watch.step(120_000), Step::Wait(every), "no second probe in the same look");
    watch.heard(120_000 + 100);
    assert_eq!(watch.step(120_000 + 100 + every - 1), Step::Wait(1), "an answer starts the count over");
}

/// The browser has no figure of its own: whatever `Liveness` says is what the
/// watch does, so a change to the tunnel's setting moves every client.
#[test]
fn the_watch_follows_the_numbers_it_is_given() {
    let quick = Liveness { probe_after: Duration::from_millis(500), unanswered: 1 };
    let mut watch = Watch::new(quick, 0);
    assert_eq!(watch.step(500), Step::Probe);
    assert_eq!(watch.step(1_000), Step::Dead);
    assert_eq!(quick.noticed_within(), Duration::from_millis(1_000));
}

/// Acceptance 1's twelve seconds is met by the tunnel's own setting with room
/// for the page to draw the word.
#[test]
fn the_tunnels_setting_leaves_the_page_inside_twelve_seconds() {
    assert!(Liveness::TUNNEL.noticed_within() <= Duration::from_secs(12));
}

struct Rig {
    runner: Runner,
    clock: Arc<ManualClock>,
    tunnel: Arc<Tunnel>,
    seen: Arc<Seen>,
    lost: Arc<AtomicUsize>,
}

impl Rig {
    async fn up() -> Rig {
        Rig::up_with_link().await.0
    }

    async fn up_with_link() -> (Rig, Arc<Link>) {
        let (browser_side, runner_side) = tokio::io::duplex(1 << 16);
        let seen = Arc::new(Seen::default());
        support::serve(runner_side, HOST_KEY, Some(key(BROWSER_KEY).public_key().clone()), seen.clone());
        let tunnel = Arc::new(Tunnel::default());
        let clock = Arc::new(ManualClock::default());
        let link = Link::new(clock.clone(), Liveness::TUNNEL);
        let stream = link.tap(Valve { inner: browser_side, tunnel: tunnel.clone() });
        let mut signer = Ed25519InMemory(key(BROWSER_KEY));
        let conn = ssh::connect(stream, &support::fingerprint(HOST_KEY), "owner", &line(BROWSER_KEY), &mut signer)
            .await
            .expect("connects");
        let lost = Arc::new(AtomicUsize::new(0));
        let counted = lost.clone();
        let runner = Runner::start_watched(conn, link.clone(), None, move || {
            counted.fetch_add(1, Ordering::SeqCst);
        })
        .await
        .expect("starts");
        let rig = Rig { runner, clock, tunnel, seen, lost };
        rig.settle().await;
        (rig, link)
    }

    /// Let every task run until all are waiting. Tokio's clock is paused, so
    /// this takes no wall time, and it ends only when nothing can move.
    async fn settle(&self) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    /// One second of the page's clock.
    async fn second(&self) {
        self.clock.advance(1_000);
        self.settle().await;
    }

    fn kill(&self) {
        self.tunnel.dead.store(true, Ordering::SeqCst);
    }

    fn probes_sent_into_the_dark(&self) -> usize {
        self.tunnel.lost_writes.load(Ordering::SeqCst)
    }
}

async fn local<F: std::future::Future>(f: F) -> F::Output {
    tokio::task::LocalSet::new().run_until(f).await
}

/// ov-772 acceptance 1, the half the page can see: a tunnel that goes silent
/// is given up on at nine seconds from the last byte, having probed at three
/// and six, and not a second earlier.
#[tokio::test(start_paused = true)]
async fn a_tunnel_that_dies_is_given_up_on_at_the_ninth_second_after_two_probes() {
    local(async {
        let rig = Rig::up().await;
        rig.kill();
        let before = rig.probes_sent_into_the_dark();

        for _ in 0..2 {
            rig.second().await;
        }
        assert_eq!(rig.probes_sent_into_the_dark(), before, "nothing is due before three seconds");
        rig.second().await;
        let first = rig.probes_sent_into_the_dark();
        assert!(first > before, "the first probe goes at three seconds");
        for _ in 0..3 {
            rig.second().await;
        }
        let second = rig.probes_sent_into_the_dark();
        assert!(second > first, "the second goes at six");
        for _ in 0..2 {
            rig.second().await;
        }
        assert_eq!(rig.lost.load(Ordering::SeqCst), 0, "eight seconds is inside the allowance");
        assert!(!rig.runner.lost());
        rig.second().await;
        assert_eq!(rig.lost.load(Ordering::SeqCst), 1, "the ninth second ends it, once");
        assert!(rig.runner.lost());
        let told = rig.probes_sent_into_the_dark();
        assert_eq!(told, second + 1, "the verdict is not another probe: it writes only its `link.ending` notice");

        for _ in 0..30 {
            rig.second().await;
        }
        assert_eq!(rig.lost.load(Ordering::SeqCst), 1, "told once");
        assert_eq!(rig.probes_sent_into_the_dark(), told, "and nothing after it");
    })
    .await;
}

/// The cost side: a healthy idle link is probed every three seconds, every
/// probe is answered by the runner, and the answers keep it alive. If the page
/// did not count what it hears, it would call this link dead at nine.
#[tokio::test(start_paused = true)]
async fn a_healthy_idle_link_is_probed_and_stays_up() {
    local(async {
        let rig = Rig::up().await;
        for _ in 0..60 {
            rig.second().await;
        }
        assert_eq!(rig.lost.load(Ordering::SeqCst), 0);
        assert!(!rig.runner.lost());
        let probes = rig.seen.probes.load(Ordering::SeqCst);
        assert!((18..=21).contains(&probes), "sixty seconds is twenty probes, saw {probes}");
    })
    .await;
}

/// ov-1653: while the page restarts ICE under a link, silence does not end it,
/// however long the restart takes; the page's own deadline decides. Let go,
/// the rule is back: a link still silent ends within one interval, not
/// another nine seconds.
#[tokio::test(start_paused = true)]
async fn a_held_link_outlives_its_silence_until_it_is_let_go() {
    local(async {
        let rig = Rig::up().await;
        rig.runner.hold(true);
        rig.kill();
        for _ in 0..30 {
            rig.second().await;
        }
        assert_eq!(rig.lost.load(Ordering::SeqCst), 0, "held through thirty silent seconds");
        assert!(!rig.runner.lost());
        assert!(rig.probes_sent_into_the_dark() > 0, "and it still probed");
        rig.runner.hold(false);
        for _ in 0..Liveness::TUNNEL.probe_after.as_secs() {
            rig.second().await;
        }
        assert!(rig.runner.lost(), "let go, a silent link ends at the next look");
        assert_eq!(rig.runner.ended().map(|e| e.cause), Some("silence"));
        assert_eq!(rig.lost.load(Ordering::SeqCst), 1);
    })
    .await;
}

/// A terminal that is open when the tunnel dies is told it ended, which is
/// what the page turns into "Reconnecting". A stream over a dead tunnel never
/// ends by itself.
#[tokio::test(start_paused = true)]
async fn an_open_pane_ends_when_the_link_is_given_up_on() {
    local(async {
        let rig = Rig::up().await;
        let ended = Arc::new(AtomicBool::new(false));
        let flag = ended.clone();
        let _pane = rig.runner.attach(TERMINAL, |_| {}, move || flag.store(true, Ordering::SeqCst)).await.unwrap();
        rig.settle().await;
        assert!(!ended.load(Ordering::SeqCst));
        rig.kill();
        for _ in 0..8 {
            rig.second().await;
        }
        assert!(!ended.load(Ordering::SeqCst), "still inside the allowance");
        rig.second().await;
        assert!(ended.load(Ordering::SeqCst));
    })
    .await;
}

/// Back from a background tab or a network change, the page asks at once
/// rather than waiting out the interval: silence for the probe's own deadline
/// is the verdict (`Session::probe`, 2.5 s).
#[tokio::test(start_paused = true)]
async fn checking_a_dead_link_says_so_without_waiting_for_the_interval() {
    local(async {
        let rig = Rig::up().await;
        assert!(rig.runner.check().await, "a link that answers says so");
        assert_eq!(rig.lost.load(Ordering::SeqCst), 0);

        rig.kill();
        // The page's clock has not moved: the interval has not come round.
        assert!(!rig.runner.check().await);
        rig.settle().await;
        assert!(rig.runner.lost());
        assert_eq!(rig.lost.load(Ordering::SeqCst), 1, "a check that fails tells the page, once");
        assert!(!rig.runner.check().await, "and a lost link stays lost");
    })
    .await;
}

/// ov-1513: a check on a silent link asks twice, on the page's longer
/// allowance, and only then gives up, saying it was the probe and how long the
/// link had been quiet. The quiet-link rule holds off while it decides: the
/// page's clock runs far past the nine seconds here.
#[tokio::test(start_paused = true)]
async fn a_check_retries_once_before_it_ends_the_link_and_says_why() {
    local(async {
        let rig = Rig::up().await;
        rig.kill();
        let probes = rig.probes_sent_into_the_dark();
        let started = tokio::time::Instant::now();
        let clock = rig.clock.clone();
        let ticking = async {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                clock.advance(1_000);
            }
        };
        let answered = tokio::select! {
            answered = rig.runner.check() => answered,
            _ = ticking => unreachable!(),
        };
        assert!(!answered);
        let allowance = farcooler_client::deadlines::WEB_PROBE;
        assert!(started.elapsed() >= 2 * allowance, "gave up after {:?}, before the second try ran out", started.elapsed());
        assert!(rig.probes_sent_into_the_dark() >= probes + 2, "two probes at least");
        let ended = rig.runner.ended().expect("ended");
        assert_eq!(ended.cause, "probe-timeout");
        assert!(ended.idle_ms >= 13_000, "{ended:?}");
        rig.settle().await;
        assert_eq!(rig.lost.load(Ordering::SeqCst), 1);
    })
    .await;
}

/// ov-1513: one unanswered probe is not the end. The second is asked, and an
/// answer to it keeps the link; two unanswered is the verdict, and there is no
/// third.
#[tokio::test(start_paused = true)]
async fn a_link_that_answers_the_second_try_is_kept() {
    local(async {
        let rig = Rig::up().await;
        rig.seen.swallow_probes.store(1, Ordering::SeqCst);
        assert!(rig.runner.check().await, "the second try was answered");
        assert_eq!(rig.seen.probes.load(Ordering::SeqCst), 2);
        assert!(rig.runner.ended().is_none());

        rig.seen.swallow_probes.store(2, Ordering::SeqCst);
        assert!(!rig.runner.check().await);
        assert_eq!(rig.seen.probes.load(Ordering::SeqCst), 4, "two tries, not three");
        assert_eq!(rig.runner.ended().map(|e| e.cause), Some("probe-timeout"));
        rig.settle().await;
        assert_eq!(*rig.seen.endings.lock().await, vec![("probe-timeout".to_string(), 0)], "and the runner is told");
    })
    .await;
}

/// ov-1513: a link that delivered anything while the tries waited is not
/// silent, whatever became of the probes.
#[tokio::test(start_paused = true)]
async fn a_link_that_delivered_bytes_during_the_check_is_kept() {
    local(async {
        let (rig, link) = Rig::up_with_link().await;
        rig.kill();
        let (answered, ()) = tokio::join!(rig.runner.check(), async {
            tokio::time::sleep(Duration::from_secs(3)).await;
            link.heard();
        });
        assert!(answered);
        assert!(rig.runner.ended().is_none());
    })
    .await;
}

/// ov-1513: the silence rule says it was the silence rule, with the idle time,
/// and the runner is told when it can still hear.
#[tokio::test(start_paused = true)]
async fn the_silence_rule_logs_its_cause_and_idle_time() {
    local(async {
        let rig = Rig::up().await;
        rig.kill();
        for _ in 0..9 {
            rig.second().await;
        }
        assert_eq!(rig.runner.ended().map(|e| (e.cause, e.idle_ms)), Some(("silence", 9_000)));
    })
    .await;
}

/// ov-1513: signing out tells the runner, which can't see it for itself.
#[tokio::test(start_paused = true)]
async fn signing_out_tells_the_runner_with_the_idle_time() {
    local(async {
        let rig = Rig::up().await;
        rig.clock.advance(1_234);
        assert_eq!(rig.runner.signing_out(), 1_234);
        rig.settle().await;
        assert_eq!(*rig.seen.endings.lock().await, vec![("sign-out".to_string(), 1_234)]);
    })
    .await;
}

/// ov-1623: a page that lets a link go says why (it is leaving, or it opened
/// another in its place), and a link it opens says why it was opened and how
/// the last one ended. Words the runner wouldn't know are never sent.
#[tokio::test(start_paused = true)]
async fn a_page_says_why_it_opened_and_let_go_of_a_link() {
    local(async {
        let rig = Rig::up().await;
        rig.runner.opening("reconnect", "probe-timeout");
        rig.runner.opening("page-reload", "");
        rig.runner.opening("not-a-word", "");
        rig.runner.opening("connect", "not-a-word");
        rig.clock.advance(250);
        assert_eq!(rig.runner.ending("page-leave"), 250);
        assert_eq!(rig.runner.ending("replaced"), 250);
        assert_eq!(rig.runner.ending("anything else"), 250);
        rig.settle().await;
        let words = |v: &[(&str, &str)]| v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
        assert_eq!(
            *rig.seen.openings.lock().await,
            words(&[("reconnect", "probe-timeout"), ("page-reload", ""), ("connect", "")])
        );
        assert_eq!(
            *rig.seen.endings.lock().await,
            vec![("page-leave".to_string(), 250), ("replaced".to_string(), 250)]
        );
    })
    .await;
}

/// ov-1513: and a connection that closes is a closed socket, not silence or a
/// probe's fault.
#[tokio::test(start_paused = true)]
async fn a_closed_connection_is_a_socket_close() {
    let clock = Arc::new(ManualClock::default());
    let link = Link::new(clock.clone(), Liveness::TUNNEL);
    clock.advance(700);
    link.run(|| {}, || true).await;
    assert_eq!(link.ended().map(|e| (e.cause, e.idle_ms)), Some(("socket-close", 700)));
}

/// A clock whose timers never fire, as a hidden web view's may not: only
/// `now_ms` moves.
#[derive(Default)]
struct NoTimers(std::sync::atomic::AtomicU64);

impl farcooler_web::liveness::Clock for NoTimers {
    fn now_ms(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
    fn sleep(&self, _: u64) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
        Box::pin(std::future::pending())
    }
}

/// ov-2239: the app looks once a second on its own clock, so a dead path is
/// given up nine seconds after its last byte even where no timer fires. The
/// runner's end waits for ICE's consent check, some 30 s, so the app is the
/// end that notices first. Goes red without `Link::look`.
#[tokio::test(start_paused = true)]
async fn a_path_is_given_up_within_ten_seconds_by_the_apps_looks_alone() {
    let clock = Arc::new(NoTimers::default());
    let link = Link::new(clock.clone(), Liveness::TUNNEL);
    let probes = Arc::new(AtomicUsize::new(0));
    let watching = tokio::spawn({
        let (link, probes) = (link.clone(), probes.clone());
        async move {
            link.run(
                move || {
                    probes.fetch_add(1, Ordering::SeqCst);
                },
                || false,
            )
            .await
        }
    });
    for second in 1..=10 {
        tokio::time::sleep(Duration::from_millis(1)).await;
        clock.0.store(second * 1_000, Ordering::SeqCst);
        link.look();
        tokio::time::sleep(Duration::from_millis(1)).await;
        if link.is_lost() {
            break;
        }
    }
    assert_eq!(link.ended().map(|e| (e.cause, e.idle_ms)), Some(("silence", 9_000)));
    assert_eq!(probes.load(Ordering::SeqCst), 2);
    watching.await.expect("the watch ended with the link");
}

/// A runner the page let go of is not a loss: reconnecting drops the old one
/// and must not be told the old one died.
#[tokio::test(start_paused = true)]
async fn a_runner_the_page_dropped_is_never_reported_lost() {
    local(async {
        let rig = Rig::up().await;
        let Rig { runner, clock, tunnel, lost, .. } = rig;
        tunnel.dead.store(true, Ordering::SeqCst);
        drop(runner);
        for _ in 0..30 {
            clock.advance(1_000);
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(lost.load(Ordering::SeqCst), 0);
    })
    .await;
}

/// ov-772 acceptance 2's runner half: after the tunnel dies and is given up
/// on, a fresh connection attaches the same terminal, gets the runner's replay
/// (which carries the pane's scrollback) and types into it. Nothing of the old
/// connection is needed, and none of it can answer for the new one.
#[tokio::test(start_paused = true)]
async fn a_new_connection_attaches_the_same_terminal_and_types_after_a_loss() {
    local(async {
        let old = Rig::up().await;
        let _pane = old.runner.attach(TERMINAL, |_| {}, || {}).await.unwrap();
        old.kill();
        for _ in 0..9 {
            old.second().await;
        }
        assert!(old.runner.lost());
        drop(_pane);
        let Rig { runner, .. } = old;
        drop(runner);

        let fresh = Rig::up().await;
        let (shown_tx, mut shown) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
        let pane = fresh
            .runner
            .attach(TERMINAL, move |bytes| { let _ = shown_tx.send(bytes.to_vec()); }, || {})
            .await
            .unwrap();
        assert_eq!(shown.recv().await.unwrap(), b"replay$ ", "the runner replays the pane on attach");
        pane.write(b"ls").await.unwrap();
        let mut echoed = Vec::new();
        while echoed.len() < 2 {
            echoed.extend(shown.recv().await.unwrap());
        }
        assert_eq!(echoed, b"ls");
        assert!(!fresh.runner.lost());
    })
    .await;
}

/// The same late look end to end: a healthy link whose page clock jumps two
/// minutes in one step (a tab coming back) answers its probe and stays up.
#[tokio::test(start_paused = true)]
async fn a_healthy_link_is_not_called_dead_after_a_two_minute_jump_of_the_clock() {
    local(async {
        let rig = Rig::up().await;
        rig.clock.advance(120_000);
        rig.settle().await;
        for _ in 0..4 {
            rig.second().await;
        }
        assert_eq!(rig.lost.load(Ordering::SeqCst), 0);
        assert!(!rig.runner.lost());
        assert!(rig.seen.probes.load(Ordering::SeqCst) >= 1);
    })
    .await;
}
