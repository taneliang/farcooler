//! The watchdog on a fake clock: an `Instant` moved by hand and Unix
//! milliseconds passed in, never the time it runs at.

use super::*;

const T0_MS: i64 = 1_764_150_000_000;

fn secs(s: u64) -> Duration {
    Duration::from_secs(s)
}

#[test]
fn pending_calls_are_reported_once_with_their_method_and_elapsed_time() {
    let now = Instant::now();
    let mut calls = HashMap::from([(1, Call { method: "workflow.get", started: now, reported: false })]);
    assert!(overdue(&mut calls, now + secs(9)).is_empty());
    assert_eq!(overdue(&mut calls, now + secs(12)), [("workflow.get", secs(12))]);
    assert!(overdue(&mut calls, now + secs(13)).is_empty());
}

/// A freeze is said once when it passes `STALLED_AFTER`, and again when the
/// heartbeat comes back: its whole length, its end, and the longest request
/// seen in it. Goes red with the watchdog logging only the first.
#[test]
fn a_freeze_is_recorded_with_its_length_its_end_and_its_worst_request() {
    let t0 = Instant::now();
    let mut watch = Watch::new(t0);
    let at = |s: u64| (t0 + secs(s), T0_MS + s as i64 * 1000);
    let (now, ms) = at(1);
    assert_eq!(watch.look(now, ms, 1, None), None, "beating");
    for s in 2..11 {
        let (now, ms) = at(s);
        assert_eq!(watch.look(now, ms, 1, Some(("worktree.list", secs(s)))), None, "under {STALLED_AFTER:?}");
    }
    let (now, ms) = at(11);
    assert_eq!(watch.look(now, ms, 1, Some(("worktree.list", secs(11)))), Some(Seen::Stalled(secs(10))));
    for s in 12..37 {
        let (now, ms) = at(s);
        assert_eq!(watch.look(now, ms, 1, Some(("plan.get", secs(s - 5)))), None, "said once while it lasts");
    }
    let (now, ms) = at(37);
    let ended = watch.look(now, ms, 2, Some(("terminal.list", secs(4))));
    assert_eq!(ended, Some(Seen::Ended(Freeze { ended_ms: T0_MS + 37_000, length: secs(36), worst: Some(("plan.get", secs(31))) })));
    let (now, ms) = at(38);
    assert_eq!(watch.look(now, ms, 3, None), None, "beating again");
}

/// A pause shorter than `STALLED_AFTER` is no freeze, and its end says
/// nothing.
#[test]
fn a_short_pause_is_not_a_freeze() {
    let t0 = Instant::now();
    let mut watch = Watch::new(t0);
    assert_eq!(watch.look(t0 + secs(9), T0_MS, 0, None), None);
    assert_eq!(watch.look(t0 + secs(10) - Duration::from_millis(1), T0_MS, 0, None), None);
    assert_eq!(watch.look(t0 + secs(10), T0_MS, 1, None), None);
}

/// The worst request leaves out a follow, which a client asks the runner to
/// hold, and counts one that finished during the freeze.
#[test]
fn the_worst_request_leaves_out_a_held_follow_and_counts_a_late_finish() {
    let now = Instant::now() + secs(60);
    let calls = HashMap::from([
        (1, Call { method: "agent.rows_follow", started: now - secs(24), reported: false }),
        (2, Call { method: "terminal.list", started: now - secs(12), reported: false }),
    ]);
    assert_eq!(slowest(&calls, vec![], now), Some(("terminal.list", secs(12))));
    assert_eq!(slowest(&calls, vec![("worktree.list", secs(15))], now), Some(("worktree.list", secs(15))));
    assert_eq!(slowest(&HashMap::new(), vec![], now), None);
}

/// The health check reports the freezes of the last hour, and nothing once
/// the last is an hour old. Goes red with `recent` keeping none.
#[test]
fn the_health_check_reports_freezes_in_the_last_hour() {
    let mut freezes = Freezes::default();
    assert_eq!(freezes.recent(T0_MS), None, "no freeze, nothing to say");
    freezes.note(Freeze { ended_ms: T0_MS, length: secs(14), worst: Some(("worktree.list", secs(22))) });
    freezes.note(Freeze { ended_ms: T0_MS + 600_000, length: secs(41), worst: Some(("plan.get", secs(18))) });
    freezes.note(Freeze { ended_ms: T0_MS + 1_200_000, length: secs(11), worst: None });

    let now = T0_MS + 1_500_000;
    let recent = freezes.recent(now).unwrap();
    assert_eq!(recent, Recent { count: 3, longest: secs(41), last_ended_ms: T0_MS + 1_200_000, worst: Some(("worktree.list", secs(22))) });
    assert_eq!(
        recent.sentence(now),
        "The runner froze 3 times in the last hour, the longest for 41 s; the last ended 5 minutes ago. Requests \
         waited until each freeze ended. The slowest request was worktree.list, at 22 s."
    );

    let first_gone = T0_MS + REPORTED_FOR.as_millis() as i64;
    assert_eq!(freezes.recent(first_gone).map(|r| (r.count, r.longest)), Some((2, secs(41))), "the first is an hour old");
    let all_gone = T0_MS + 1_200_000 + REPORTED_FOR.as_millis() as i64;
    assert_eq!(freezes.recent(all_gone), None);
}

#[test]
fn one_freeze_reads_as_once() {
    let mut freezes = Freezes::default();
    freezes.note(Freeze { ended_ms: T0_MS, length: secs(10), worst: None });
    assert_eq!(
        freezes.recent(T0_MS + 30_000).unwrap().sentence(T0_MS + 30_000),
        "The runner froze once in the last hour, the longest for 10 s; the last ended less than a minute ago. \
         Requests waited until each freeze ended."
    );
}

/// A pause over `PAUSED_AFTER` is said as it is seen and as it ends (ov-2239),
/// and so is one the watchdog slept through with the rest of the process.
#[test]
fn a_pause_over_two_seconds_is_said_and_a_shorter_one_is_not() {
    let t0 = Instant::now();
    let mut watch = Watch::after(t0, PAUSED_AFTER);
    let ms = Duration::from_millis;
    assert_eq!(watch.look(t0 + ms(1900), T0_MS, 0, None), None);
    assert_eq!(watch.look(t0 + ms(2100), T0_MS, 0, None), Some(Seen::Stalled(ms(2100))));
    assert_eq!(
        watch.look(t0 + ms(8000), T0_MS, 1, None),
        Some(Seen::Ended(Freeze { ended_ms: T0_MS, length: ms(8000), worst: None }))
    );
    assert_eq!(watch.look(t0 + ms(8250), T0_MS, 2, None), None);
    assert!(matches!(watch.look(t0 + ms(16_250), T0_MS, 3, None), Some(Seen::Ended(f)) if f.length == ms(8000)));
}

/// What held a pause is one line a person can read: the request, the busy
/// threads and the pressure.
#[test]
fn what_held_a_pause_names_the_request_and_the_pressure() {
    let held = held_by(Some(("plan.get", secs(3))));
    assert!(held.starts_with("plan.get at 3000 ms; threads: "), "{held}");
    assert!(held.contains("; pressure: "), "{held}");
}

/// A pause the watchdog slept through is only ever seen as it ends, and that
/// line says what held it (ov-2239).
#[test]
fn a_pause_the_watchdog_slept_through_says_what_held_it() {
    let sink = Sink::default();
    let subscriber = tracing_subscriber::fmt().with_writer(sink.clone()).with_ansi(false).finish();
    let t0 = Instant::now();
    let mut watch = Watch::after(t0, PAUSED_AFTER);
    tracing::subscriber::with_default(subscriber, || {
        tracing::callsite::rebuild_interest_cache();
        pause("requests", &mut watch, t0 + secs(8), 1, None);
    });
    let logged = String::from_utf8(sink.0.lock().unwrap().clone()).unwrap();
    assert!(logged.contains("the runner resumed after a pause"), "{logged}");
    assert!(logged.contains("length_ms=8000") && logged.contains("held_by=no request; threads: "), "{logged}");
    assert!(logged.contains("; pressure: "), "{logged}");
}

#[derive(Clone, Default)]
struct Sink(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Sink {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Sink {
    type Writer = Sink;
    fn make_writer(&'a self) -> Sink {
        self.clone()
    }
}
