//! ov-468: a composed message claude can't take safely yet is held and
//! answered Queued, then typed when it can (`compose::held`); and a claude
//! whose turn has ended while background agents run takes one at once, as
//! its next turn. Through `compose_into` and the stand-in's real screen.

use farcooler_core::session_log::projector::{NoticeKind, QueuedState, Row, RowKind};

use super::compose_tests::{hook_on_submit, idle_claude};
use super::*;
use crate::clock::TestClock;

#[path = "compose_clock.rs"]
pub(super) mod compose_clock;
use compose_clock::{on_clock, retry, run_until, until};

/// The session every claude stand-in names in its registry.
const SESSION: &str = "stand-in";

/// How often the daemon retries a held message, spelled out so a change to it
/// fails here.
const RETRY: Duration = Duration::from_millis(500);

/// Wait for the stand-in to log `line`.
pub(super) async fn logs(si: &StandIn, line: &str) {
    until(|| format!("logged {line}: {}", si.log()), || si.log().contains(line)).await;
}

/// Retry `terminal`'s held messages `n` times, enough to have typed one the
/// gate would let through.
async fn retries(b: &Board, clock: &TestClock, terminal: Uuid, n: usize) {
    for _ in 0..n {
        retry(b, clock, terminal, RETRY).await;
    }
}

/// Retry until nothing is held for `terminal`.
async fn nothing_held(b: &Board, clock: &TestClock, terminal: Uuid) {
    run_until(clock, RETRY, || "rid of the held message".into(), || !b.svc.store.holds_compose(terminal).unwrap()).await;
}

/// A projector open on `terminal`, so its rows can be read.
fn rows_open(b: &Board, terminal: Uuid) {
    let transcript = b.dir.path().join(format!("{terminal}.jsonl"));
    std::fs::write(&transcript, "").unwrap();
    crate::session_projectors::global().open(terminal, transcript);
}

fn rows(terminal: Uuid) -> Vec<Row> {
    crate::session_projectors::global().page(terminal, None, 100).unwrap_or_default()
}

/// The held rows' texts and states, retracted ones left out.
fn held_rows(terminal: Uuid) -> Vec<(String, QueuedState)> {
    rows(terminal)
        .into_iter()
        .filter(|r| r.id.starts_with("held:") && !r.retracted)
        .filter_map(|r| match r.kind {
            RowKind::Queued(q) => Some((q.text, q.state)),
            _ => None,
        })
        .collect()
}

fn not_sent(terminal: Uuid) -> Vec<String> {
    rows(terminal)
        .into_iter()
        .filter_map(|r| match r.kind {
            RowKind::Notice(n) if n.kind == NoticeKind::NotSent => Some(n.text),
            _ => None,
        })
        .collect()
}

/// A working claude with a call in flight, when an Enter could land on a
/// dialog.
async fn working_with_a_call(b: &Board) -> (Terminal, StandIn) {
    let (agent, si) = idle_claude(b).await;
    si.show("working").await;
    b.screen_with(agent.id, "esc to interrupt").await;
    b.doing(agent.id, AgentActivity::Working).await;
    b.svc.hooks().asks().mark_tool_starting(SESSION, Some("toolu_1"));
    (agent, si)
}

/// claude 2.1.296 with its turn over and two background agents running
/// (`captures/claude-2.1.296-background-agents-main-idle-120x40-e.txt`): the
/// fleet reads it working, its registry says busy, and a background agent
/// has a call in flight, all of which once held the send as mid-turn and
/// refused it as `busy`. Its box takes the message as a turn of its own, so
/// it goes in at once, Sent.
#[tokio::test]
async fn a_claude_waiting_on_background_agents_takes_a_message_as_its_next_turn() {
    let b = board().await;
    on_clock(&b);
    let (agent, si) = idle_claude(&b).await;
    si.show("background").await;
    let screen = b.screen_with(agent.id, "↓ to manage").await;
    assert_eq!(b.svc.registry().classify("claude", &screen), AgentActivity::Working, "the fleet still says it");
    b.doing(agent.id, AgentActivity::Working).await;
    b.svc.hooks().asks().mark_call(SESSION, Some("toolu_bg"), Some("agent-bg"));
    let _hook = hook_on_submit(&b, &si);
    let turn = b.watcher.compose_into(agent.id, "what did they find", &[]).await;
    assert_eq!(turn.expect("sent"), Turn::Between);
    assert_eq!(si.submitted(), ["what did they find"], "{}", si.log());
    assert!(!si.log().contains("QUEUED"), "{}", si.log());
}

/// claude 2.1.309 with its turn over and background shells running, no
/// agent (`captures/claude-2.1.309-shells-*-59x41-e.txt`): its registry says
/// `shell`, and once the box holds the message the mode line keeps only
/// `· 2 shells`, with no `↓ to manage` and no agent rows. The owner's
/// message, curly apostrophes and all, goes in at once, Sent. Before ov-795
/// the read-back before the Enter saw no background work, took the
/// registry's `shell` for a turn, and left it as `paste_left`.
#[tokio::test]
async fn a_claude_beside_background_shells_takes_a_message_as_its_next_turn() {
    let b = board().await;
    on_clock(&b);
    let (agent, si) = idle_claude(&b).await;
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let _hook = hook_on_submit(&b, &si);
    let text = "Btw to make things go faster, if there are multiple trains waiting to land, if it’s safe you can merge \
                them into the same train. Otherwise you’ll have a million trains queueing unnecessarily. Please update \
                the manager skill also with such best practices";
    let turn = b.watcher.compose_into(agent.id, text, &[]).await;
    assert_eq!(turn.expect("sent"), Turn::Between, "{}", si.log());
    assert_eq!(si.submitted(), [text], "{}", si.log());
}

/// Beside the same shells, a box that holds more than the message still
/// refuses: someone typing straight into the terminal after the paste,
/// which leaves no input mark, puts more in the box before the Enter. The
/// count says only that shells run, never what the box holds.
#[tokio::test]
async fn a_box_holding_more_than_the_message_beside_background_shells_still_refuses() {
    let b = board().await;
    on_clock(&b);
    let (agent, si) = idle_claude(&b).await;
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let (svc, id) = (b.svc.clone(), agent.id);
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || {
        // Off the test's runtime, which this hook blocks.
        std::thread::scope(|s| {
            s.spawn(|| {
                let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
                rt.block_on(async {
                    let unmarked = crate::runtime::Runtime { marks: None, ..svc.runtime() };
                    unmarked.send_bytes_hex(id, &" and mine".bytes().map(|c| format!("{c:02x}")).collect::<String>()).await.unwrap();
                    let shown = async {
                        while !svc.screen(id).await.is_ok_and(|(screen, _, _)| screen.contains("find and mine")) {
                            compose_clock::pause().await;
                        }
                    };
                    tokio::time::timeout(Duration::from_secs(30), shown).await.expect("the typing shows");
                });
            });
        });
    }));
    let sink = Sink::default();
    let refused = {
        let _logging = tracing::subscriber::set_default(tracing_subscriber::fmt().with_writer(sink.clone()).with_ansi(false).finish());
        b.watcher.compose_into(agent.id, "what did they find", &[]).await
    };
    assert!(matches!(refused, Err(DomainError::Conflict { what: "paste_left" })), "{refused:?}");
    assert!(si.submitted().is_empty(), "{}", si.log());
    // Which check left it, and the box's shape, never its text (ov-795).
    let logged = String::from_utf8(sink.0.lock().unwrap().clone()).unwrap();
    assert!(logged.contains("a paste was left in the box") && logged.contains("not_shown"), "{logged}");
    assert!(logged.contains("background=Shells") && logged.contains("held=\"holds\""), "{logged}");
    assert!(!logged.contains("find"), "the text is never logged: {logged}");
}

/// The same `busy` beside shells alone, seen at the gate: a turn, so the
/// message is held for its end, never typed into it.
#[tokio::test]
async fn a_busy_registry_beside_background_shells_holds_the_message() {
    let b = board().await;
    let clock = on_clock(&b);
    let (agent, si) = idle_claude(&b).await;
    si.show("shells-busy").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    b.doing(agent.id, AgentActivity::Working).await;
    b.svc.hooks().asks().mark_tool_starting(SESSION, Some("toolu_main"));
    assert_eq!(b.watcher.compose_into(agent.id, "after this", &[]).await.expect("held"), Turn::During);
    retries(&b, &clock, agent.id, 4).await;
    nothing_typed(&si);
    assert!(b.svc.store.holds_compose(agent.id).unwrap());
}

/// A log sink for one test's subscriber.
#[derive(Clone, Default)]
struct Sink(Arc<std::sync::Mutex<Vec<u8>>>);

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

/// A turn running beside background agents
/// (`captures/claude-2.1.296-working-beside-background-agents-120x40-e.txt`)
/// is a turn: the registry's busy is the turn's, and a call in flight holds
/// the send. Nothing is typed into the running turn.
#[tokio::test]
async fn a_turn_running_beside_background_agents_is_mid_turn() {
    let b = board().await;
    let clock = on_clock(&b);
    let (agent, si) = idle_claude(&b).await;
    si.show("working-background").await;
    b.screen_with(agent.id, "◯ general-purpose").await;
    b.doing(agent.id, AgentActivity::Working).await;
    b.svc.hooks().asks().mark_tool_starting(SESSION, Some("toolu_main"));
    assert_eq!(b.watcher.compose_into(agent.id, "after this", &[]).await.expect("held"), Turn::During);
    retries(&b, &clock, agent.id, 4).await;
    nothing_typed(&si);
    assert!(b.svc.store.holds_compose(agent.id).unwrap());
}

/// Both sends are answered Queued at once with nothing typed and shown as
/// Queued on the pane's rows; once the call ends each goes into claude's
/// queue, in the order sent, and its held row is taken back.
#[tokio::test]
async fn sends_claude_cant_take_yet_are_held_shown_and_queued_in_order() {
    let b = board().await;
    let clock = on_clock(&b);
    let (agent, si) = working_with_a_call(&b).await;
    rows_open(&b, agent.id);
    let _hook = hook_on_submit(&b, &si);
    assert_eq!(b.watcher.compose_into(agent.id, "first", &[]).await.expect("held"), Turn::During);
    assert_eq!(b.watcher.compose_into(agent.id, "second", &[]).await.expect("held"), Turn::During);
    assert_eq!(held_rows(agent.id), [("first".into(), QueuedState::Waiting), ("second".into(), QueuedState::Waiting)]);
    retries(&b, &clock, agent.id, 4).await;
    nothing_typed(&si);
    b.svc.hooks().asks().tool_ended(SESSION, Some("toolu_1"));
    nothing_held(&b, &clock, agent.id).await;
    logs(&si, "QUEUED second").await;
    let log = si.log();
    assert!(log.find("QUEUED first").unwrap() < log.find("QUEUED second").unwrap(), "{log}");
    assert!(held_rows(agent.id).is_empty(), "{:?}", rows(agent.id));
    si.show("idle").await;
    si.submits(2).await;
    assert_eq!(si.submitted(), ["first", "second"], "{}", si.log());
}

/// The gate said hold, and before the send is held a second send finds the
/// call over: it waits its turn behind the first, never typed ahead of it.
#[tokio::test]
async fn a_send_racing_one_being_held_goes_after_it() {
    let b = board().await;
    let clock = on_clock(&b);
    let (agent, si) = working_with_a_call(&b).await;
    let _hook = hook_on_submit(&b, &si);
    let (said, heard) = tokio::sync::oneshot::channel();
    let (go, wait) = tokio::sync::oneshot::channel();
    b.watcher.composed_held.lock().unwrap().pause_before_hold = Some((said, wait));
    let watcher = b.watcher.clone();
    let first = tokio::spawn(async move { watcher.compose_into(agent.id, "first", &[]).await });
    heard.await.unwrap();
    b.svc.hooks().asks().tool_ended(SESSION, Some("toolu_1"));
    let watcher = b.watcher.clone();
    let second = tokio::spawn(async move { watcher.compose_into(agent.id, "second", &[]).await });
    // The second is at the pane's slot, which the first holds, or has gone
    // ahead without it.
    until(|| "a second send".into(), || b.watcher.compose_slot_wanted(agent.id) || second.is_finished()).await;
    go.send(()).unwrap();
    assert_eq!(first.await.unwrap().expect("held"), Turn::During);
    second.await.unwrap().expect("queued");
    nothing_held(&b, &clock, agent.id).await;
    logs(&si, "QUEUED first").await;
    logs(&si, "QUEUED second").await;
    let log = si.log();
    assert!(log.find("QUEUED first").unwrap() < log.find("QUEUED second").unwrap(), "{log}");
}

/// A command mid-turn waits for the turn to end: held, then run.
#[tokio::test]
async fn a_command_mid_turn_is_held_until_the_turn_ends() {
    let b = board().await;
    let (agent, si) = idle_claude(&b).await;
    a_command_is_held_until_the_turn_ends(&b, &agent, &si).await;
}

/// The same with a stand-in slow to write its registry, as one is on a loaded
/// runner: every retry while the mode changes meets a registry being
/// written. Written in place, a retry read it torn, found no live claude,
/// and gave the command up as unconfirmable (ov-640: CI run 39108505933 saw
/// the stand-in go idle, working, idle, working, idle and never log it).
#[tokio::test]
async fn a_command_is_held_through_a_registry_being_written() {
    let b = board().await;
    let agent = b.agent("Agent 2", "claude").await;
    let si = b.stand_in_with(&agent, "claude", "claude", "STAND_IN_SLOW_REGISTRY=0.3").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    super::compose_tests::hooked(&b);
    a_command_is_held_until_the_turn_ends(&b, &agent, &si).await;
}

/// A retry during an in-place write sees a torn file, not a missing claude
/// (ov-645). Drive the retry while the file is empty, then finish the write
/// before another retry, the test's clock standing still throughout.
#[tokio::test]
async fn a_command_is_held_through_a_registry_written_in_place() {
    let b = board().await;
    on_clock(&b);
    let (agent, si) = idle_claude(&b).await;
    si.show("working").await;
    b.screen_with(agent.id, "esc to interrupt").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let _hook = hook_on_submit(&b, &si);
    assert_eq!(b.watcher.compose_into(agent.id, "/init", &[]).await.expect("held"), Turn::During);
    let file = registry_of(&si);
    let whole = std::fs::read(&file).unwrap();
    std::fs::write(&file, "").unwrap();
    assert!(b.watcher.tell_held_once_for_test(agent.id).await);
    assert!(b.svc.store.holds_compose(agent.id).unwrap());
    nothing_typed(&si);
    std::fs::write(&file, whole).unwrap();
    si.show("idle").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    assert!(!b.watcher.tell_held_once_for_test(agent.id).await);
    assert!(si.log().contains("COMMAND /init"), "{}", si.log());
}

/// A retry whose process read misses its deadline (a loaded runner's slow
/// `ps`) is not the agent gone: the command stays held, and is typed on the
/// next try that reads (ov-1576). Given up at the first miss, it was never
/// typed: the stand-in logged only its modes, as CI run 46180652734 saw.
#[tokio::test]
async fn a_command_is_held_through_a_process_read_that_misses_its_deadline() {
    let b = board().await;
    on_clock(&b);
    let (agent, si) = idle_claude(&b).await;
    rows_open(&b, agent.id);
    si.show("working").await;
    b.screen_with(agent.id, "esc to interrupt").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let _hook = hook_on_submit(&b, &si);
    assert_eq!(b.watcher.compose_into(agent.id, "/init", &[]).await.expect("held"), Turn::During);
    si.show("idle").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    let pid_file = si.control.with_extension("ps-pid");
    let told = tokio::time::timeout(
        Duration::from_secs(10),
        super::STALLED_PS.scope(("args=", pid_file), b.watcher.tell_held_once_for_test(agent.id)),
    )
    .await
    .expect("a try returns while ps is stalled");
    assert!(told, "given up at the first miss: {:?}", not_sent(agent.id));
    assert!(b.svc.store.holds_compose(agent.id).unwrap());
    nothing_typed(&si);
    assert!(!b.watcher.tell_held_once_for_test(agent.id).await);
    assert!(si.log().contains("COMMAND /init"), "{}", si.log());
}

/// A process read that keeps missing its deadline is never given up: past
/// `torn_cap`, which gives a torn registry up, the message stays held,
/// nothing typed, and the pane says nothing was lost; the first try that
/// reads types it (ov-1540).
#[tokio::test]
async fn a_process_read_that_keeps_missing_keeps_the_message_held() {
    let b = board().await;
    let clock = on_clock(&b);
    // The teller stays out of it: the test makes each try itself.
    b.watcher.with_timing(|t| t.held_retry = Duration::from_secs(3600));
    let (agent, si) = idle_claude(&b).await;
    rows_open(&b, agent.id);
    si.show("working").await;
    b.screen_with(agent.id, "esc to interrupt").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let _hook = hook_on_submit(&b, &si);
    assert_eq!(b.watcher.compose_into(agent.id, "/init", &[]).await.expect("held"), Turn::During);
    si.show("idle").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    let pid_file = si.control.with_extension("ps-pid");
    // The second miss is past the cap a torn registry is given up at.
    let stalled = async {
        for _ in 0..2 {
            assert!(b.watcher.tell_held_once_for_test(agent.id).await, "given up: {:?}", not_sent(agent.id));
            clock.advance(Duration::from_secs(11));
        }
    };
    tokio::time::timeout(Duration::from_secs(30), super::STALLED_PS.scope(("args=", pid_file), stalled))
        .await
        .expect("each try returns while ps is stalled");
    assert!(b.svc.store.holds_compose(agent.id).unwrap());
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
    nothing_typed(&si);
    assert!(!b.watcher.tell_held_once_for_test(agent.id).await);
    assert!(si.log().contains("COMMAND /init"), "{}", si.log());
}

/// The registry file of the one claude stand-in `si` is.
fn registry_of(si: &StandIn) -> PathBuf {
    let sessions = si.control.parent().unwrap().join("config").join("sessions");
    std::fs::read_dir(sessions).unwrap().next().unwrap().unwrap().path()
}

/// The daemon's board with its teller retrying every millisecond of a test
/// clock, so a torn registry's cap can be met to the millisecond.
fn retrying_each_ms(b: &Board) -> TestClock {
    let clock = on_clock(b);
    b.watcher.with_timing(|t| t.held_retry = Duration::from_millis(1));
    clock
}

/// A registry that stays torn is held only for `torn_cap` (10 s), then given
/// up as unconfirmable, so a format the runner doesn't know can't hold a
/// message for the 4 hours: still held a millisecond short of the cap, gone
/// at it, never typed.
#[tokio::test]
async fn a_registry_that_stays_torn_is_given_up_after_its_cap() {
    let b = board().await;
    let clock = retrying_each_ms(&b);
    let ms = Duration::from_millis;
    let (agent, si) = idle_claude(&b).await;
    rows_open(&b, agent.id);
    std::fs::write(registry_of(&si), "{\"pid\":").unwrap();
    assert_eq!(b.watcher.compose_into(agent.id, "stuck", &[]).await.expect("held"), Turn::During);
    retry(&b, &clock, agent.id, ms(1)).await;
    retry(&b, &clock, agent.id, ms(9_999)).await;
    assert!(b.svc.store.holds_compose(agent.id).unwrap(), "given up before the cap");
    retry(&b, &clock, agent.id, ms(1)).await;
    assert!(!b.svc.store.holds_compose(agent.id).unwrap(), "held past the cap");
    assert_eq!(held_rows(agent.id), [("stuck".into(), QueuedState::Withdrawn)]);
    assert_eq!(not_sent(agent.id), ["Not sent: “stuck”. The runner couldn’t type it."]);
    nothing_typed(&si);
}

/// The cap counts one run of torn reads. After a message was given up at
/// the cap, a later message held through a fresh tear gets its own full cap,
/// not the old run's already-spent clock (the ov-645 review's regression).
#[tokio::test]
async fn a_given_up_run_does_not_shorten_the_next() {
    let b = board().await;
    let clock = retrying_each_ms(&b);
    let ms = Duration::from_millis;
    let (agent, si) = idle_claude(&b).await;
    let _hook = hook_on_submit(&b, &si);
    let file = registry_of(&si);
    let whole = std::fs::read_to_string(&file).unwrap();
    std::fs::write(&file, "{\"pid\":").unwrap();
    assert_eq!(b.watcher.compose_into(agent.id, "first", &[]).await.expect("held"), Turn::During);
    retry(&b, &clock, agent.id, ms(1)).await;
    retry(&b, &clock, agent.id, ms(10_000)).await;
    assert!(!b.svc.store.holds_compose(agent.id).unwrap(), "held past the cap");
    std::fs::write(&file, &whole).unwrap();
    assert_eq!(b.watcher.compose_into(agent.id, "direct", &[]).await.expect("sent"), Turn::Between);
    std::fs::write(&file, "{\"pid\":").unwrap();
    assert_eq!(b.watcher.compose_into(agent.id, "second", &[]).await.expect("held"), Turn::During);
    retry(&b, &clock, agent.id, ms(1)).await;
    retry(&b, &clock, agent.id, ms(9_999)).await;
    assert!(b.svc.store.holds_compose(agent.id).unwrap(), "given up short of a cap of its own");
}

/// A try that reads the registry whole ends the run: tears split by a
/// healthy read don't add up to the cap (6 s torn either side of it is 12 s
/// of tearing but never 10 s in a row).
#[tokio::test]
async fn a_whole_read_between_tears_restarts_the_cap() {
    let b = board().await;
    let clock = retrying_each_ms(&b);
    let ms = Duration::from_millis;
    let (agent, si) = idle_claude(&b).await;
    si.show("working").await;
    b.screen_with(agent.id, "esc to interrupt").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let file = registry_of(&si);
    let whole = std::fs::read_to_string(&file).unwrap();
    assert_eq!(b.watcher.compose_into(agent.id, "/init", &[]).await.expect("held"), Turn::During);
    for (registry, by) in [("{\"pid\":", 1), ("{\"pid\":", 6_000), (whole.as_str(), 1), ("{\"pid\":", 1), ("{\"pid\":", 6_000)] {
        std::fs::write(&file, registry).unwrap();
        retry(&b, &clock, agent.id, ms(by)).await;
    }
    assert!(b.svc.store.holds_compose(agent.id).unwrap(), "the cap ran across a whole read");
}

/// A registry that tears after the gate, before the last look ahead of the
/// Enter, leaves the text in the box: no Enter on a turn that can't be ruled
/// out (`still_between`).
#[tokio::test]
async fn a_registry_torn_at_the_last_check_gets_no_enter() {
    let b = board().await;
    let (agent, si) = idle_claude(&b).await;
    si.show("torn-on-paste").await;
    let sent = b.watcher.compose_into(agent.id, "one\ntwo", &[]).await;
    assert!(matches!(sent, Err(DomainError::Conflict { what: "paste_left" })), "{sent:?}");
    assert!(si.log().contains("PASTE ") && !si.log().contains("ENTER"), "{}", si.log());
}

/// A torn read that heals before the cap costs nothing, and a file that is
/// gone is no claude at once: refused, not held.
#[tokio::test]
async fn a_torn_registry_that_heals_is_typed_and_a_missing_one_is_refused() {
    let b = board().await;
    let clock = on_clock(&b);
    let (agent, si) = idle_claude(&b).await;
    let _hook = hook_on_submit(&b, &si);
    let file = registry_of(&si);
    let whole = std::fs::read_to_string(&file).unwrap();
    std::fs::write(&file, &whole[..whole.len() / 2]).unwrap();
    assert_eq!(b.watcher.compose_into(agent.id, "patient", &[]).await.expect("held"), Turn::During);
    retries(&b, &clock, agent.id, 4).await;
    nothing_typed(&si);
    std::fs::write(&file, whole).unwrap();
    nothing_held(&b, &clock, agent.id).await;
    si.submits(1).await;
    assert_eq!(si.submitted(), ["patient"], "{}", si.log());
    std::fs::remove_file(&file).unwrap();
    let gone = b.watcher.compose_into(agent.id, "nobody", &[]).await;
    assert!(matches!(gone, Err(DomainError::Conflict { what: "unconfirmable" })), "{gone:?}");
}

async fn a_command_is_held_until_the_turn_ends(b: &Board, agent: &Terminal, si: &StandIn) {
    let clock = on_clock(b);
    rows_open(b, agent.id);
    si.show("working").await;
    b.screen_with(agent.id, "esc to interrupt").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let _hook = hook_on_submit(b, si);
    assert_eq!(b.watcher.compose_into(agent.id, "/init", &[]).await.expect("held"), Turn::During);
    retries(b, &clock, agent.id, 4).await;
    nothing_typed(si);
    // Retried while the stand-in changes its mode and its registry.
    tokio::join!(si.show("idle"), retries(b, &clock, agent.id, 3));
    b.doing(agent.id, AgentActivity::Idle).await;
    // Until it's typed; a hold the gate gave up ends the wait at once, and
    // the panic says so, with its words (ov-1576, run 46180652734).
    let typed_or_gone = || si.log().contains("COMMAND /init") || !b.svc.store.holds_compose(agent.id).unwrap();
    run_until(&clock, RETRY, || format!("typed: {}", si.log()), typed_or_gone).await;
    logs_or_not_sent(b, agent, si).await;
}

/// The command reached the stand-in, or say what became of it.
async fn logs_or_not_sent(b: &Board, agent: &Terminal, si: &StandIn) {
    let held = b.svc.store.holds_compose(agent.id).unwrap();
    if !held && !not_sent(agent.id).is_empty() {
        panic!("never typed; not sent: {:?}\n{}", not_sent(agent.id), si.log());
    }
    logs(si, "COMMAND /init").await;
}

/// A draft left in the box, or someone typing, keeps a held message held:
/// never typed over the draft, never dropped, and sent once the box is clear.
#[tokio::test]
async fn a_held_message_waits_out_a_draft() {
    let b = board().await;
    let clock = on_clock(&b);
    let (agent, si) = working_with_a_call(&b).await;
    let _hook = hook_on_submit(&b, &si);
    assert_eq!(b.watcher.compose_into(agent.id, "kept", &[]).await.expect("held"), Turn::During);
    // The draft is on the screen before the call ends, so from the first
    // retry the call no longer holds it, only the draft does. Ended first,
    // a retry could find the box empty before the draft was drawn and type
    // into it (a slow CI runner did).
    //
    // And no retry may straddle the two: one that read the box before the
    // draft was drawn, and asked about the call only after it ended, found
    // neither and typed over the draft (main's CI, run 38673266000; ov-547).
    // The pane's slot is held across the call's end, which waits out a try
    // in flight; every try after it reads the draft.
    si.show("draft:half a thought").await;
    b.screen_with(agent.id, "half a thought").await;
    let slot = b.watcher.compose_slot_for_test(agent.id).await;
    b.svc.hooks().asks().tool_ended(SESSION, Some("toolu_1"));
    drop(slot);
    retries(&b, &clock, agent.id, 4).await;
    nothing_typed(&si);
    assert!(b.svc.store.holds_compose(agent.id).unwrap(), "dropped over a draft");
    // A new one isn't queued behind the draft, which could wait there for
    // hours: whoever sends it is asked what to do with the draft (ov-2235).
    assert_eq!(super::tell_tests::refused_with(b.watcher.compose_into(agent.id, "next", &[]).await), "draft");
    // The person clears it, the turn still running: it goes into claude's
    // queue.
    si.show("working-cleared").await;
    nothing_held(&b, &clock, agent.id).await;
    logs(&si, "QUEUED kept").await;
}

/// A message held past `GIVE_UP_MS` is given up: Withdrawn on the pane's
/// rows, with a notice saying so, and gone from the line.
#[tokio::test]
async fn a_message_held_too_long_says_it_wasnt_sent() {
    let b = board().await;
    let clock = on_clock(&b);
    let (agent, si) = working_with_a_call(&b).await;
    rows_open(&b, agent.id);
    assert_eq!(b.watcher.compose_into(agent.id, "too late", &[]).await.expect("held"), Turn::During);
    farcooler_store::testing::backdate_compose_holds(&b.svc.store, 4 * 60 * 60 * 1_000);
    nothing_held(&b, &clock, agent.id).await;
    assert_eq!(held_rows(agent.id), [("too late".into(), QueuedState::Withdrawn)]);
    assert_eq!(not_sent(agent.id), ["Not sent: “too late”. Claude didn’t take it within 4 hours."]);
    nothing_typed(&si);
}

/// Held messages are kept in the store: a daemon started afresh finds them
/// and tells them, in order; one a restart caught mid-typing is never typed
/// again, and the pane says it may not have arrived.
#[tokio::test]
async fn held_messages_survive_a_restart() {
    let b = board().await;
    let clock = on_clock(&b);
    let (agent, si) = idle_claude(&b).await;
    rows_open(&b, agent.id);
    let _hook = hook_on_submit(&b, &si);
    // As a daemon before this one left them: rows, and no teller.
    b.svc.store.hold_compose(agent.id, "typed before", &[], &[]).unwrap();
    farcooler_store::testing::claim_compose_holds(&b.svc.store);
    b.svc.store.hold_compose(agent.id, "one", &[], &[]).unwrap();
    b.svc.store.hold_compose(agent.id, "two", &[], &[]).unwrap();
    b.watcher.spawn_pumps();
    nothing_held(&b, &clock, agent.id).await;
    si.submits(2).await;
    assert_eq!(si.submitted(), ["one", "two"], "{}", si.log());
    assert_eq!(
        not_sent(agent.id),
        ["“typed before” may not have reached Claude: the runner restarted as it was typed. Check the terminal before sending it again."]
    );
}

#[path = "compose_pending_tests.rs"]
mod compose_pending_tests;

/// Someone else typing there as a message arrives (ov-2235): it's held,
/// says who, and goes by itself once they stop.
#[tokio::test]
async fn a_message_waits_for_another_person_typing_and_says_who() {
    use crate::watch::answer_wake::route::{Delivered, Delivery};
    let b = board().await;
    let clock = on_clock(&b);
    let (agent, si) = idle_claude(&b).await;
    rows_open(&b, agent.id);
    let _hook = hook_on_submit(&b, &si);
    crate::runtime::mark_input(b.svc.root_dir(), agent.id);
    let sent = b.watcher.deliver(agent.id, Delivery { behind: Some("nia".into()), ..Delivery::prompt("what is next?") }).await;
    assert!(matches!(sent, Ok(Delivered::Queued)), "{sent:?}");
    assert_eq!(held_rows(agent.id), [("what is next?".to_string(), QueuedState::Waiting)]);
    assert_eq!(not_sent(agent.id), ["nia is typing there. Your message goes once they’re done and the box is empty."]);
    retries(&b, &clock, agent.id, 2).await;
    assert!(si.submitted().is_empty(), "typed over them: {}", si.log());
    std::fs::remove_file(crate::runtime::input_mark(b.svc.root_dir(), agent.id)).unwrap();
    nothing_held(&b, &clock, agent.id).await;
    assert_eq!(si.submitted(), ["what is next?"], "{}", si.log());
}

const STOPPED: &str = "“first” is still waiting: Claude’s message box has words in it that nobody sent. Send a message here to choose what to do with them.";

/// The person a message was held behind stops, their words left in the box
/// (ov-2235): the pane says so, the next message is refused for them rather
/// than queued, and put aside at the sender's word, both go in order.
#[tokio::test]
async fn a_draft_left_by_the_typist_stops_the_line_until_its_put_aside() {
    use crate::watch::answer_wake::over::Over;
    let b = board().await;
    let clock = on_clock(&b);
    let agent = b.agent("Agent 2", "claude").await;
    let si = b.stand_in_with(&agent, "claude", "claude", "STAND_IN_DRAFT=1").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    super::compose_tests::hooked(&b);
    rows_open(&b, agent.id);
    let _hook = hook_on_submit(&b, &si);
    si.show("draft:half a thought").await;
    b.screen_with(agent.id, "half a thought").await;
    let held = b.watcher.compose_behind(agent.id, "first", &[], &[], Some(&[]), "nia").await.expect("claude's are held");
    assert_eq!(held.unwrap(), Turn::During);
    retries(&b, &clock, agent.id, 4).await;
    assert_eq!(not_sent(agent.id), ["nia is typing there. Your message goes once they’re done and the box is empty.", STOPPED]);
    assert_eq!(super::tell_tests::refused_with(b.watcher.compose_into(agent.id, "second", &[]).await), "draft");
    assert_eq!(held_rows(agent.id), [("first".to_string(), QueuedState::Waiting)], "queued behind the draft");

    let over = Over::Words(b.watcher.their_draft(agent.id).await.expect("read"));
    assert_eq!(over, Over::Words("half a thought".into()));
    let sent = b.watcher.compose_marked_into(agent.id, "second", &[], &[], Some(&[]), Some(&over)).await;
    assert_eq!(sent.expect("behind the first"), Turn::During);
    nothing_held(&b, &clock, agent.id).await;
    si.submits(2).await;
    assert_eq!(si.submitted(), ["first", "second"], "{}", si.log());
    let aside: Vec<String> = b.svc.store.words_put_aside(0).unwrap().into_iter().map(|a| a.text).collect();
    assert_eq!(aside, ["half a thought"]);
}

/// A draft typed while a message is held mid-turn stops the line the same
/// way. Sent first at the person's word, it goes after the message held
/// before it and ahead of their new one.
#[tokio::test]
async fn a_draft_typed_as_a_message_is_held_mid_turn_is_the_persons_to_send() {
    use crate::watch::answer_wake::over::Over;
    let b = board().await;
    let clock = on_clock(&b);
    let agent = b.agent("Agent 2", "claude").await;
    let si = b.stand_in_with(&agent, "claude", "claude", "STAND_IN_DRAFT=1").await;
    super::compose_tests::hooked(&b);
    rows_open(&b, agent.id);
    let _hook = hook_on_submit(&b, &si);
    si.show("working").await;
    b.screen_with(agent.id, "esc to interrupt").await;
    b.doing(agent.id, AgentActivity::Working).await;
    b.svc.hooks().asks().mark_tool_starting(SESSION, Some("toolu_1"));
    assert_eq!(b.watcher.compose_into(agent.id, "first", &[]).await.expect("held for the call"), Turn::During);
    // Free of the draft, the next is queued behind it as ever.
    assert_eq!(b.watcher.compose_into(agent.id, "also", &[]).await.expect("behind it"), Turn::During);
    si.show("draft:half a thought").await;
    b.screen_with(agent.id, "half a thought").await;
    retries(&b, &clock, agent.id, 4).await;
    assert_eq!(not_sent(agent.id), [STOPPED]);
    assert_eq!(super::tell_tests::refused_with(b.watcher.compose_into(agent.id, "second", &[]).await), "draft");

    let over = Over::Words("half a thought".into());
    let sent = b.watcher.compose_marked_into(agent.id, "half a thought", &[], &[], Some(&[]), Some(&over)).await;
    assert_eq!(sent.expect("behind them"), Turn::During);
    assert_eq!(b.watcher.compose_into(agent.id, "second", &[]).await.expect("behind it"), Turn::During);
    b.svc.hooks().asks().tool_ended(SESSION, Some("toolu_1"));
    b.doing(agent.id, AgentActivity::Idle).await;
    nothing_held(&b, &clock, agent.id).await;
    si.submits(4).await;
    assert_eq!(si.submitted(), ["first", "also", "half a thought", "second"], "{}", si.log());
}

/// A draft that can't be read goes into claude's stash, which claude brings
/// back after each message: it's put aside again for every one in the line,
/// and is in the box after the last.
#[tokio::test]
async fn a_stashed_draft_stops_no_message_of_the_line() {
    use crate::watch::answer_wake::over::Over;
    let b = board().await;
    let clock = on_clock(&b);
    let agent = b.agent("Agent 2", "claude").await;
    let si = b.stand_in_with(&agent, "claude", "claude", "STAND_IN_DRAFT=1 STAND_IN_CURSOR_BACK=4").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    super::compose_tests::hooked(&b);
    let _hook = hook_on_submit(&b, &si);
    si.show("draft:half a thought").await;
    b.screen_with(agent.id, "half a thought").await;
    let held = b.watcher.compose_behind(agent.id, "first", &[], &[], Some(&[]), "nia").await.expect("claude's are held");
    assert_eq!(held.unwrap(), Turn::During);
    retries(&b, &clock, agent.id, 2).await;
    let sent = b.watcher.compose_marked_into(agent.id, "second", &[], &[], Some(&[]), Some(&Over::Stash)).await;
    assert_eq!(sent.expect("behind the first"), Turn::During);
    nothing_held(&b, &clock, agent.id).await;
    si.submits(2).await;
    assert_eq!(si.submitted(), ["first", "second"], "{}", si.log());
    assert_eq!(si.log().matches("STASH").count(), 2, "{}", si.log());
    b.screen_with(agent.id, "half a thought").await;
}
