//! ov-808: what a compose does when the read-back before its between-turns
//! Enter finds claude's registry `busy` or its spinner drawn
//! (`compose::enter_between`, `compose::pending`). Background agents a tall
//! box hides are no turn, and the message is sent; a turn begun since the
//! gate takes it under the fence when the hooks give one; with no fence the
//! send is answered Queued at once and its Enter waits out the turn off the
//! typing lock, going in only after two reads between turns, and given up,
//! unentered, when Stop is pressed or the wait runs out.
//!
//! The waits run on a test clock (`compose_clock`), at the daemon's timing.
//!
//! The stand-in logs `ENTER fenced` for an Enter pressed while the fence is
//! held (`Watcher::mark_fence_in`), and `ENTER` for one without.

use super::compose_clock::{on_clock, run_until, until, wait_tick};
use super::*;
use crate::clock::{Clock, TestClock};
use crate::watch::answer_wake::compose::held::{Teller, naps};
use crate::watch::answer_wake::compose::{ResumeRead, fail_resume_reads};
use crate::watch::answer_wake::interrupt::Key;

/// The daemon's own timing, spelled out so a change to it fails here: between
/// two reads while a waiting message is young, then once it has slowed, then
/// once parked; how long it waits in the box; and a retry of a held one.
const POLL: Duration = Duration::from_millis(100);
const SLOW: Duration = Duration::from_secs(1);
const PARKED: Duration = Duration::from_secs(10);
const KEPT: Duration = Duration::from_secs(4 * 60 * 60);
const RETRY: Duration = Duration::from_millis(500);

/// `b` on a test clock, with every fenced Enter said to `si`.
fn turns(b: &Board, si: &StandIn) -> TestClock {
    b.watcher.mark_fence_in(PathBuf::from(format!("{}.fence", si.control.display())));
    on_clock(b)
}

/// A log sink this thread's tasks write to until the guard is dropped.
fn logging() -> (Sink, tracing::subscriber::DefaultGuard) {
    let sink = Sink::default();
    let guard = tracing::subscriber::set_default(tracing_subscriber::fmt().with_writer(sink.clone()).with_ansi(false).finish());
    (sink, guard)
}

fn logged(sink: &Sink) -> String {
    String::from_utf8(sink.0.lock().unwrap().clone()).unwrap()
}

/// Wait for `sink` to hold `needle`.
async fn logs_line(sink: &Sink, needle: &str) -> String {
    until(|| format!("logged {needle}: {}", logged(sink)), || logged(sink).contains(needle)).await;
    logged(sink)
}

/// The stand-in's Enters: `ENTER` lines, fenced or not.
fn enters(si: &StandIn) -> Vec<String> {
    si.log().lines().filter(|l| l.starts_with("ENTER")).map(str::to_string).collect()
}

/// A claude stand-in its hooks were heard from, but no turn boundary yet:
/// no witness can be had (`HookAsks::quiet_mid_turn`), as for the owner's
/// orchestrator, which has none ever (ov-711); Stop is still pressable.
async fn unfenceable_claude(b: &Board) -> (Terminal, StandIn) {
    let agent = b.agent("Agent 2", "claude").await;
    let si = b.stand_in(&agent, "claude", "claude").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    b.svc.hooks().asks().heard(SESSION, false);
    (agent, si)
}

/// `compose_into`, which must answer at once, not wait out the turn: on a
/// test clock the turn's wait would never end.
async fn compose_promptly(b: &Board, agent: &Terminal, text: &str) -> Result<Turn> {
    let sent = b.watcher.compose_into(agent.id, text, &[]);
    tokio::time::timeout(Duration::from_secs(30), sent).await.expect("the send waited out the turn")
}

/// A message about as long as the owner's two on build 3989 (ov-808, 303 and
/// 276 characters), with a curly apostrophe as theirs have.
const OWNER: &str = "I think these glass round texts here are actually kinda weird. Aren’t these usually pills, i.e. not a \
                     round rect but the swipe to dismiss thing? Also could you check whether the image away to dismiss \
                     works, since it seemed off when I tried it on the phone earlier today and I would like it fixed soon \
                     please, before the next train goes.";

/// The owner's case, logged twice on build 3989 as `check=registry_busy
/// main=Idle background=Shells held=holds`: claude between turns beside
/// background agents and shells, on a pane short enough that once the
/// message is in its box claude drops the agent rows, leaving only `· 2
/// shells` (measured on 2.1.309 at 59x23,
/// `captures/claude-2.1.309-agents-shells-*-59x23-e.txt`). Its registry says
/// `busy` for the agents throughout. The gate saw the agents, so the
/// read-back before the Enter keeps them, and the message is Sent as its
/// next turn, by the plain Enter. Before ov-808 that `busy` beside what read
/// as shells alone was taken for a turn begun, and the message was left.
#[tokio::test]
async fn a_message_beside_agents_its_box_hides_is_sent() {
    let b = board().await;
    let (agent, si) = idle_claude(&b).await;
    turns(&b, &si);
    si.show("agents-shells").await;
    let screen = b.screen_with(agent.id, "◯ general-purpose").await;
    assert_eq!(b.svc.registry().background_work("claude", &screen), farcooler_core::activity::Background::Agents);
    b.doing(agent.id, AgentActivity::Working).await;
    b.svc.hooks().asks().mark_call(SESSION, Some("toolu_bg"), Some("agent-bg"));
    let _hook = hook_on_submit(&b, &si);
    let (svc, id) = (b.svc.clone(), agent.id);
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || {
        // The screen the read-back takes, as the log had it: Idle, the
        // agent rows gone, the shells' count left, the registry busy.
        std::thread::scope(|s| {
            s.spawn(|| {
                let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
                let (screen, _, _) = rt.block_on(svc.screen(id)).unwrap();
                let registry = svc.registry();
                assert_eq!(registry.classify_main("claude", &screen), AgentActivity::Idle);
                assert_eq!(registry.background_work("claude", &screen), farcooler_core::activity::Background::Shells);
                assert!(!screen.contains("◯"), "{screen}");
            });
        });
    }));
    let (sink, _logging) = logging();
    let turn = b.watcher.compose_into(agent.id, OWNER, &[]).await;
    assert!(matches!(turn, Ok(Turn::Between)), "{turn:?}\n{}\n{}", logged(&sink), si.log());
    assert_eq!(si.submitted(), [OWNER], "{}", si.log());
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
    assert!(!logged(&sink).contains("a paste was left in the box"), "{}", logged(&sink));
}

/// A turn claude began between the paste and the Enter, its registry `busy`
/// beside shells alone, its spinner not drawn: the session's hooks are
/// quiet, so the message goes in under the fence, as a mid-turn send does.
#[tokio::test]
async fn a_turn_begun_beside_background_shells_takes_the_message_under_the_fence() {
    let b = board().await;
    let (agent, si) = idle_claude(&b).await;
    turns(&b, &si);
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let _hook = hook_on_submit(&b, &si);
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("shells-busy")));
    let turn = b.watcher.compose_into(agent.id, "what did they find", &[]).await;
    assert!(turn.is_ok(), "{turn:?}\n{}", si.log());
    assert_eq!(si.submitted(), ["what did they find"], "{}", si.log());
    assert_eq!(enters(&si), ["ENTER fenced"], "{}", si.log());
}

/// The same with the turn's spinner drawn by the read-back: claude queues
/// the message, under the fence, and it's answered Queued.
#[tokio::test]
async fn a_turn_drawn_before_the_enter_queues_the_message_under_the_fence() {
    let b = board().await;
    let (agent, si) = idle_claude(&b).await;
    turns(&b, &si);
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    b.doing(agent.id, AgentActivity::Working).await;
    let _hook = hook_on_submit(&b, &si);
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("working")));
    let turn = b.watcher.compose_into(agent.id, "what did they find", &[]).await;
    assert_eq!(turn.expect("queued"), Turn::During, "{}", si.log());
    assert!(si.log().contains("QUEUED what did they find"), "{}", si.log());
    assert_eq!(enters(&si), ["ENTER fenced"], "{}", si.log());
}

/// The spinner drawn and no fence to be had: answered Queued at once, no
/// Enter while the turn runs, and once the wait is out the message is left,
/// logged `not_idle` with the gate's kind, and the pane's rows say so.
#[tokio::test]
async fn a_turn_drawn_with_no_fence_gets_no_enter_and_is_left() {
    let b = board().await;
    let (agent, si) = unfenceable_claude(&b).await;
    let clock = turns(&b, &si);
    rows_open(&b, agent.id);
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("working")));
    let (sink, _logging) = logging();
    assert_eq!(compose_promptly(&b, &agent, "what did they find").await.expect("queued"), Turn::During);
    wait_tick(&b, &clock, agent.id, POLL).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    wait_tick(&b, &clock, agent.id, KEPT).await;
    let said = logs_line(&sink, "a paste was left in the box").await;
    assert!(said.contains("check=\"not_idle\"") && said.contains("gate=Shells"), "{said}");
    waits_over(&b).await;
    assert!(not_sent(agent.id).iter().any(|n| n.contains("Claude stayed busy, so the runner is taking it back out of Claude’s box")), "{:?}", not_sent(agent.id));
}

/// A turn begun with no fence to be had, its registry `busy` beside shells:
/// answered Queued at once; no Enter while the turn runs; once the registry
/// says it's over, read so twice 300 ms apart, the plain Enter, and claude
/// takes it.
#[tokio::test]
async fn a_turn_that_ends_within_the_wait_takes_the_message_between_turns() {
    let b = board().await;
    let (agent, si) = unfenceable_claude(&b).await;
    let clock = turns(&b, &si);
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("shells-busy")));
    assert_eq!(compose_promptly(&b, &agent, "what did they find").await.expect("queued"), Turn::During);
    for _ in 0..8 {
        wait_tick(&b, &clock, agent.id, POLL).await;
    }
    assert!(enters(&si).is_empty(), "no Enter while the turn ran: {}", si.log());
    si.show("shells").await;
    for _ in 0..3 {
        wait_tick(&b, &clock, agent.id, POLL).await;
    }
    assert!(enters(&si).is_empty(), "entered before two reads 300 ms apart: {}", si.log());
    wait_tick(&b, &clock, agent.id, POLL).await;
    super::logs(&si, "SUBMIT what did they find").await;
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
}

/// A registry `busy` beside shells still there when the 4 hours are out:
/// waited for until then, then left, `registry_busy` logged, never the text.
#[tokio::test]
async fn a_turn_still_running_past_the_wait_leaves_the_paste() {
    let b = board().await;
    let (agent, si) = unfenceable_claude(&b).await;
    let clock = turns(&b, &si);
    rows_open(&b, agent.id);
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("shells-busy")));
    let (sink, _logging) = logging();
    assert_eq!(compose_promptly(&b, &agent, "what did they find").await.expect("queued"), Turn::During);
    wait_tick(&b, &clock, agent.id, KEPT - SLOW).await;
    assert_eq!(b.svc.store.compose_waits().unwrap().len(), 1, "left before the wait was out");
    wait_tick(&b, &clock, agent.id, PARKED).await;
    let said = logs_line(&sink, "a paste was left in the box").await;
    assert!(said.contains("registry_busy") && said.contains("background=Shells"), "{said}");
    assert!(!said.contains("find"), "the text is never logged: {said}");
    assert!(enters(&si).is_empty(), "{}", si.log());
    waits_over(&b).await;
    let rows = not_sent(agent.id);
    assert!(rows.iter().any(|n| n == "Not sent: “what did they find”. Claude stayed busy, so the runner is taking it back out of Claude’s box."), "{rows:?}");
}

/// A `◯ ` in the message itself is no agent row: beside shells alone, a turn
/// begun before the Enter is still a turn by the registry's `busy`, waited
/// out and left, never sent between turns. Only rows under the mode line,
/// or the gate's, say agents run (ov-795 re-review, ov-808).
#[tokio::test]
async fn an_agent_glyph_in_the_message_is_no_background_agent() {
    let b = board().await;
    let (agent, si) = unfenceable_claude(&b).await;
    let clock = turns(&b, &si);
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("shells-busy")));
    let (sink, _logging) = logging();
    let turn = compose_promptly(&b, &agent, "◯ general-purpose  Sleeper 1 is it done").await;
    assert_eq!(turn.expect("queued"), Turn::During);
    wait_tick(&b, &clock, agent.id, POLL).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    wait_tick(&b, &clock, agent.id, KEPT).await;
    let said = logs_line(&sink, "a paste was left in the box").await;
    assert!(said.contains("registry_busy") && said.contains("background=Shells"), "{said}");
    assert!(enters(&si).is_empty(), "{}", si.log());
}

/// Review S2: beside agents the gate saw, the registry can't say a turn
/// runs, only the screen can. One frame that reads between turns mid-turn is
/// no turn's end: the plain Enter needs two reads `idle_twice` apart with
/// nothing else between. No Enter.
#[tokio::test]
async fn one_stray_idle_frame_mid_turn_gets_no_enter() {
    let b = board().await;
    let (agent, si) = unfenceable_claude(&b).await;
    let clock = turns(&b, &si);
    b.watcher.with_timing(|t| t.idle_twice = SLOW);
    si.show("agents-shells").await;
    b.screen_with(agent.id, "◯ general-purpose").await;
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("working-background")));
    let (sink, _logging) = logging();
    assert_eq!(compose_promptly(&b, &agent, "what did they find").await.expect("queued"), Turn::During);
    wait_tick(&b, &clock, agent.id, POLL).await;
    si.show("agents-shells").await;
    wait_tick(&b, &clock, agent.id, POLL).await;
    si.show("working-background").await;
    wait_tick(&b, &clock, agent.id, SLOW).await;
    // Idle again, a second after the stray frame: a first read, not a second.
    si.show("agents-shells").await;
    wait_tick(&b, &clock, agent.id, POLL).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    si.show("working-background").await;
    wait_tick(&b, &clock, agent.id, POLL).await;
    wait_tick(&b, &clock, agent.id, KEPT).await;
    let said = logs_line(&sink, "a paste was left in the box").await;
    assert!(said.contains("check=\"not_idle\"") && said.contains("gate=Agents"), "{said}");
    assert!(enters(&si).is_empty(), "{}", si.log());
}

/// Review S1: Stop pressed while a message waits out the turn acts at once,
/// never behind the wait, as the wait holds the box only for each try; and
/// the wait then gives the message up, with no Enter, since the person
/// stopped the turn it waited on.
#[tokio::test]
async fn stop_during_the_wait_acts_at_once_and_the_wait_gives_up_unentered() {
    let b = board().await;
    let (agent, si) = unfenceable_claude(&b).await;
    let clock = turns(&b, &si);
    rows_open(&b, agent.id);
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("working")));
    let (sink, _logging) = logging();
    assert_eq!(compose_promptly(&b, &agent, "what did they find").await.expect("queued"), Turn::During);
    wait_tick(&b, &clock, agent.id, POLL).await;
    // The clock stands still: a Stop behind the wait would never be pressed.
    b.watcher.press(agent.id, Key::Interrupt).await.expect("stopped");
    assert!(si.log().lines().any(|l| l == "ESC"), "{}", si.log());
    wait_tick(&b, &clock, agent.id, POLL).await;
    let said = logs_line(&sink, "check=\"stopped\"").await;
    assert!(said.contains("a paste was left in the box"), "{said}");
    assert!(enters(&si).is_empty(), "{}", si.log());
    waits_over(&b).await;
    let rows = not_sent(agent.id);
    assert!(rows.iter().any(|n| n == "Not sent: “what did they find”. You stopped Claude, so the runner is taking it back out of Claude’s box."), "{rows:?}");
}

/// Type `keys` into `agent`'s pane straight, as someone at the terminal
/// would, leaving no input mark.
async fn typed_unmarked(b: &Board, agent: &Terminal, keys: &str) {
    let unmarked = crate::runtime::Runtime { marks: None, ..b.svc.runtime() };
    unmarked.send_bytes_hex(agent.id, &keys.bytes().map(|c| format!("{c:02x}")).collect::<String>()).await.unwrap();
}

/// A message waiting out a turn beside shells, with no fence to be had, on a
/// test clock: answered Queued, and the pane's rows open.
async fn waiting(b: &Board) -> (TestClock, Terminal, StandIn) {
    waiting_on(b, "shells-busy").await
}

/// Review F3, ov-816: typing in the box in Far Cooler's terminal while the
/// message waits gives it up, unentered, and the rows say someone typed,
/// never that it didn't land.
#[tokio::test]
async fn typing_in_the_box_during_the_wait_gives_it_up_as_typed() {
    let b = board().await;
    let (sink, _logging) = logging();
    let (clock, agent, si) = waiting(&b).await;
    b.watcher.with_timing(|t| t.compose_confirm = crate::watch::Timing::SHORT);
    typed_marked(&b, &agent, "20616e64206d696e65").await;
    run_until(&clock, POLL, || "given up".into(), || b.svc.store.compose_waits().unwrap().is_empty()).await;
    let said = logs_line(&sink, "a paste was left in the box").await;
    assert!(said.contains("check=\"not_shown\""), "{said}");
    assert!(enters(&si).is_empty(), "{}", si.log());
    let want = "Someone typed in Claude’s terminal while “what did they find” waited, so the runner didn’t send it. Check the terminal.";
    assert_eq!(not_sent(agent.id), [want]);
}

/// ov-816: a key typed in Far Cooler's terminal that leaves the box as it
/// was (a dialog's answer, drawn and gone between two slow reads) doesn't
/// end the wait, but no Enter goes until nobody has typed for 3 s, as a
/// send's gate waits.
#[tokio::test]
async fn a_key_that_leaves_the_box_holds_the_enter_until_nobody_types() {
    let b = board().await;
    let (clock, agent, si) = waiting(&b).await;
    let ms = Duration::from_millis(1);
    // A try every millisecond, and one read between turns enough.
    b.watcher.with_timing(|t| (t.wait_slows_after, t.wait_poll, t.idle_twice) = (Duration::ZERO, ms, Duration::ZERO));
    wait_tick(&b, &clock, agent.id, POLL).await;
    // The key's mark, stamped on the test's own clock.
    let keyed = clock.unix_millis() + 60_000;
    let mark = crate::runtime::input_mark(b.svc.root_dir(), agent.id);
    std::fs::create_dir_all(mark.parent().unwrap()).unwrap();
    std::fs::write(&mark, keyed.to_string()).unwrap();
    wait_tick(&b, &clock, agent.id, ms).await;
    si.show("shells").await;
    let until_quiet = Duration::from_millis(u64::try_from(keyed + 2_999 - clock.unix_millis()).unwrap());
    wait_tick(&b, &clock, agent.id, until_quiet).await;
    assert!(enters(&si).is_empty(), "entered within 3 s of a key: {}", si.log());
    assert_eq!(b.svc.store.compose_waits().unwrap().len(), 1);
    wait_tick(&b, &clock, agent.id, ms).await;
    super::logs(&si, "SUBMIT what did they find").await;
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
    waits_over(&b).await;
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
}

/// Review F3: the box changed straight in the terminal while the message
/// waits (no input mark): given up, unentered, as the box changing.
#[tokio::test]
async fn the_box_changing_during_the_wait_gives_it_up_as_changed() {
    let b = board().await;
    let (sink, _logging) = logging();
    let (clock, agent, si) = waiting(&b).await;
    b.watcher.with_timing(|t| t.compose_confirm = crate::watch::Timing::SHORT);
    typed_unmarked(&b, &agent, " and mine").await;
    b.screen_with(agent.id, "find and mine").await;
    wait_tick(&b, &clock, agent.id, POLL).await;
    let said = logs_line(&sink, "a paste was left in the box").await;
    assert!(said.contains("check=\"not_shown\""), "{said}");
    waits_over(&b).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    let rows = not_sent(agent.id);
    let want = "Claude’s box changed while “what did they find” waited, so the runner didn’t send it. Check the terminal.";
    assert!(rows.iter().any(|n| n == want), "{rows:?}");
}

/// Review F3: Send Now while the message waits is refused, as it is for any
/// box holding text (`interrupt::pressable`), so it can't give the wait up
/// or send it; the wait goes on and enters it once the turn ends.
#[tokio::test]
async fn send_now_during_the_wait_is_refused_and_the_wait_goes_on() {
    let b = board().await;
    let (clock, agent, si) = waiting(&b).await;
    let refused = b.watcher.press(agent.id, Key::SendNow).await;
    assert!(matches!(refused, Err(DomainError::Conflict { what: "draft" })), "{refused:?}");
    assert!(!si.log().contains("SENDNOW"), "{}", si.log());
    si.show("shells").await;
    run_until(&clock, POLL, || format!("sent: {}", si.log()), || si.log().contains("SUBMIT what did they find")).await;
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
}

/// Review F2: a second send while the first waits in the box is held behind
/// it and answered Queued, never refused as a draft; once the turn ends the
/// first is entered, then the second is typed and entered, in order. While
/// the first waits, the second's teller never tries it (ov-827): each try
/// took the box for the gate's slow reads, every `held_retry`, and on a
/// loaded Linux runner the first's wait, which never waits for the box, never
/// read the turn's end twice, so neither was ever entered. Counted, not
/// timed: the tries are zero however slow the runner.
#[tokio::test]
async fn a_second_send_during_the_wait_is_held_behind_it() {
    let b = board().await;
    let (clock, agent, si) = waiting(&b).await;
    let second = b.watcher.compose_into(agent.id, "and the second", &[]).await;
    assert_eq!(second.expect("held"), Turn::During);
    assert!(b.svc.store.holds_compose(agent.id).unwrap());
    let teller = Teller(agent.id);
    until(|| "the teller asleep".into(), || naps(teller) > 0).await;
    // Several of the teller's retries pass, the wait reading at each.
    let (tries, read) = (crate::watch::answer_wake::compose::held::told_tries(agent.id), super::compose::tries(agent.id));
    for _ in 0..5 {
        let napped = naps(teller);
        wait_tick(&b, &clock, agent.id, RETRY).await;
        until(|| "a retry".into(), || naps(teller) > napped).await;
    }
    assert!(super::compose::tries(agent.id) >= read + 5, "the wait stopped reading");
    assert_eq!(crate::watch::answer_wake::compose::held::told_tries(agent.id), tries, "the held message was tried while the first waited for its Enter");
    si.show("shells").await;
    run_until(&clock, RETRY, || format!("both sent: {}", si.log()), || si.log().contains("SUBMIT and the second")).await;
    assert_eq!(si.submitted(), ["what did they find", "and the second"], "{}", si.log());
}

// ---- ov-816: waits long enough for the owner's orchestrator's turns ----

/// A message waiting out a turn `mode` claude began after its paste, with
/// no fence to be had, for 10 s, on the clock the daemon runs on: answered
/// Queued, and the pane's rows open. For the tests that wait in real time
/// (`compose_bad_read_tests`).
async fn waiting_through(b: &Board, mode: &'static str) -> (Terminal, StandIn) {
    let (agent, si) = unfenceable_claude(b).await;
    b.watcher.mark_fence_in(PathBuf::from(format!("{}.fence", si.control.display())));
    b.watcher.with_timing(|t| {
        (t.told_spacing, t.held_retry, t.left_kept) = (crate::watch::Timing::SHORT, Duration::from_millis(100), Duration::from_secs(10));
    });
    wait_for_turn(b, &agent, &si, mode).await;
    (agent, si)
}

/// `waiting_through` on a test clock, at the daemon's own timing.
async fn waiting_on(b: &Board, mode: &'static str) -> (TestClock, Terminal, StandIn) {
    let (agent, si) = unfenceable_claude(b).await;
    let clock = turns(b, &si);
    wait_for_turn(b, &agent, &si, mode).await;
    (clock, agent, si)
}

/// Send a message into `agent`, whose turn `mode` begins after the paste.
async fn wait_for_turn(b: &Board, agent: &Terminal, si: &StandIn, mode: &'static str) {
    drop(hook_on_submit(b, si));
    rows_open(b, agent.id);
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook(mode)));
    assert_eq!(compose_promptly(b, agent, "what did they find").await.expect("queued"), Turn::During);
}

/// Wait for every wait to have ended: its row in the store goes only then
/// (`pending::Settle`).
async fn waits_over(b: &Board) {
    until(|| "over".into(), || b.svc.store.compose_waits().unwrap().is_empty()).await;
}

/// The rows a wait shows, waiting still (`held:pending:<token>`): in the
/// box, which a view says as "Waiting to send" (ov-827).
fn waiting_rows(terminal: Uuid) -> Vec<String> {
    held_rows(terminal).into_iter().filter(|(_, state)| *state == QueuedState::InBox).map(|(text, _)| text).collect()
}

/// A key someone types in Far Cooler's terminal, input-marked as the Mac's
/// and the phone's keys are (`Runtime::send_bytes_hex`).
async fn typed_marked(b: &Board, agent: &Terminal, hex: &str) {
    b.svc.runtime().send_bytes_hex(agent.id, hex).await.unwrap();
}

/// The stand-in's process, as the gate proves it (`START <pid>`).
fn stand_in_pid(si: &StandIn) -> i32 {
    si.log().lines().find_map(|l| l.strip_prefix("START ")).and_then(|pid| pid.trim().parse().ok()).expect("started")
}

/// Prerequisite 1: a permission dialog drawn while the message waits is
/// waited out, not given up on, and the key that answers it (marked, as
/// the phone's is) is no typing in the box. Neither Enter goes while it's
/// up: the one Enter is the plain one, after the turn ends.
#[tokio::test]
async fn a_dialog_during_the_wait_is_waited_out_and_its_answer_is_no_typing() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "working").await;
    for (mode, key) in [("menu", Some("31")), ("working", None)] {
        si.show(mode).await;
        for _ in 0..3 {
            wait_tick(&b, &clock, agent.id, POLL).await;
        }
        if let Some(key) = key {
            typed_marked(&b, &agent, key).await;
            super::logs(&si, "ANSWERED 1").await;
            wait_tick(&b, &clock, agent.id, POLL).await;
        }
    }
    assert!(enters(&si).is_empty(), "no Enter while the dialog or the turn ran: {}", si.log());
    assert_eq!(waiting_rows(agent.id), ["what did they find"]);
    si.show("shells").await;
    run_until(&clock, SLOW, || format!("sent: {}", si.log()), || si.log().contains("SUBMIT what did they find")).await;
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
    let log = si.log();
    assert!(log.find("ENTER").unwrap() > log.rfind("MODE shells").unwrap(), "{log}");
    waits_over(&b).await;
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
}

/// Prerequisite 1, at the first try: a dialog drawn between the paste and
/// the Enter, in a claude whose hooks would give a fence, is waited out and
/// answered Queued, never refused, and the fenced Enter never tried on it.
#[tokio::test]
async fn a_dialog_drawn_before_the_enter_is_waited_out() {
    let b = board().await;
    let (agent, si) = idle_claude(&b).await;
    let clock = turns(&b, &si);
    si.show("shells").await;
    b.screen_with(agent.id, "2 shells · ↓ to manage").await;
    let _hook = hook_on_submit(&b, &si);
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("menu")));
    assert_eq!(compose_promptly(&b, &agent, "what did they find").await.expect("queued"), Turn::During);
    for _ in 0..5 {
        wait_tick(&b, &clock, agent.id, POLL).await;
    }
    assert!(enters(&si).is_empty(), "{}", si.log());
    si.show("shells").await;
    run_until(&clock, POLL, || format!("sent: {}", si.log()), || si.log().contains("SUBMIT what did they find")).await;
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
}

/// A dialog still up when the 4 hours run out: the rows say Claude was still
/// asking, never that it stayed busy or that the message is in its box.
#[tokio::test]
async fn a_dialog_up_past_the_wait_is_said_so() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "working").await;
    si.show("menu").await;
    wait_tick(&b, &clock, agent.id, POLL).await;
    wait_tick(&b, &clock, agent.id, KEPT).await;
    waits_over(&b).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    let want = "Not sent: “what did they find”. Claude was still asking you something, so the runner didn’t send it. Check the terminal.";
    assert_eq!(not_sent(agent.id), [want]);
}

/// Prerequisite 2: a wait reads claude's process environment never (the
/// config directory is the gate's), and past `wait_slows_after` reads the
/// pane every `wait_poll`, not every `PASTE_POLL`.
#[tokio::test]
async fn a_long_wait_reads_claudes_process_once_and_slows() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
    b.watcher.with_timing(|t| t.wait_slows_after = Duration::from_millis(300));
    let pid = stand_in_pid(&si);
    let (env, tries) = (super::mid_turn::env_reads(pid), super::compose::tries(agent.id));
    let read = || super::compose::tries(agent.id) - tries;
    for _ in 0..3 {
        wait_tick(&b, &clock, agent.id, POLL).await;
    }
    assert_eq!(read(), 3);
    // Slowed: nothing short of a second wakes it.
    let ms = Duration::from_millis;
    assert!(!clock.sleeping(ms(999)), "still reading every `PASTE_POLL`");
    wait_tick(&b, &clock, agent.id, SLOW).await;
    wait_tick(&b, &clock, agent.id, SLOW).await;
    assert_eq!(read(), 5);
    assert_eq!(super::mid_turn::env_reads(pid) - env, 0, "the wait read claude's environment");
    assert!(enters(&si).is_empty(), "{}", si.log());
}

/// The gate saw background agents; a turn ran, and once it's over the
/// screen reads between turns beside shells alone, a tall box hiding the
/// agent rows, the registry `busy`: for the agents, or for a turn their
/// end began (ov-808 re-review, 3c). Read every millisecond of the test's
/// clock, one read between turns enough, the turn over `after` the send was
/// queued: the next read is a millisecond later.
async fn agents_hidden_after_a_turn(b: &Board, after: Duration) -> (TestClock, Terminal, StandIn) {
    let (agent, si) = unfenceable_claude(b).await;
    let clock = turns(b, &si);
    b.watcher.with_timing(|t| (t.wait_slows_after, t.wait_poll, t.idle_twice) = (Duration::ZERO, Duration::from_millis(1), Duration::ZERO));
    rows_open(b, agent.id);
    si.show("agents-shells").await;
    b.screen_with(agent.id, "◯ general-purpose").await;
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("working-background")));
    assert_eq!(compose_promptly(b, &agent, "what did they find").await.expect("queued"), Turn::During);
    wait_tick(b, &clock, agent.id, after).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    si.show("agents-shells").await;
    (clock, agent, si)
}

/// Prerequisite 3, while the gate's agents are fresh (30 s): `busy` beside
/// them is theirs, and the message is entered between turns.
#[tokio::test]
async fn the_gates_agents_are_trusted_while_fresh() {
    let b = board().await;
    let (clock, agent, si) = agents_hidden_after_a_turn(&b, Duration::from_millis(29_998)).await;
    wait_tick(&b, &clock, agent.id, Duration::from_millis(1)).await;
    super::logs(&si, "SUBMIT what did they find").await;
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
}

/// Prerequisite 3, past `carry_agents_for`: the gate's agents count for
/// nothing, only rows on the screen do, so a `busy` beside shells alone is
/// a turn and the message waits, never entered, until the wait runs out.
#[tokio::test]
async fn the_gates_agents_are_not_trusted_past_their_time() {
    let b = board().await;
    let (sink, _logging) = logging();
    let (clock, agent, si) = agents_hidden_after_a_turn(&b, Duration::from_millis(29_999)).await;
    wait_tick(&b, &clock, agent.id, Duration::from_millis(1)).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    wait_tick(&b, &clock, agent.id, KEPT).await;
    let said = logs_line(&sink, "a paste was left in the box").await;
    // Its take-back is tried first (ov-827 review, S4), which a stand-in
    // drawing no cursor can't have.
    waits_over(&b).await;
    assert!(said.contains("check=\"registry_busy\"") && said.contains("gate=Agents") && said.contains("background=Shells"), "{said}");
    assert!(enters(&si).is_empty(), "{}", si.log());
    // The gate saw agents and the screen is idle: the agents outlasted the
    // wait, not claude's turn (ov-816 review, N3).
    assert_eq!(not_sent(agent.id), ["Not sent: “what did they find”. Claude’s background agents were still running, so the runner is taking it back out of Claude’s box."]);
}

/// Prerequisite 4: the box cleared straight in tmux mid-turn is said at
/// once, not when the turn ends, and in words of its own.
#[tokio::test]
async fn a_box_cleared_mid_turn_is_said_at_once() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "working").await;
    // The transcript is read for `compose_confirm` first, in case it was sent
    // by hand.
    b.watcher.with_timing(|t| t.compose_confirm = crate::watch::Timing::SHORT);
    si.show("working-cleared").await;
    // One read, the turn still running.
    wait_tick(&b, &clock, agent.id, POLL).await;
    waits_over(&b).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    let want = "Claude’s box was cleared while “what did they find” waited, so the runner didn’t send it.";
    assert_eq!(not_sent(agent.id), [want]);
    assert!(waiting_rows(agent.id).is_empty());
}

/// Prerequisite 4: the message submitted while it waits, from the Mac (a
/// marked Return) or straight in tmux (no input mark), is no "not sent":
/// claude queues it, the box empties mid-turn, the transcript says why, its
/// Queued row goes to claude's own, and the runner presses nothing.
#[tokio::test]
async fn a_message_submitted_by_hand_during_the_wait_is_not_said_unsent() {
    for marked in [true, false] {
        let b = board().await;
        let (clock, agent, si) = waiting_on(&b, "working").await;
        if marked {
            typed_marked(&b, &agent, "0d").await;
        } else {
            typed_unmarked(&b, &agent, "\r").await;
        }
        super::logs(&si, "QUEUED what did they find").await;
        run_until(&clock, POLL, || "over".into(), || b.svc.store.compose_waits().unwrap().is_empty()).await;
        assert_eq!(enters(&si), ["ENTER"], "only the one typed, marked {marked}: {}", si.log());
        assert!(not_sent(agent.id).is_empty(), "marked {marked}: {:?}", not_sent(agent.id));
        assert!(waiting_rows(agent.id).is_empty());
    }
}

/// Stop every wait, as a runner stopping does, and wait until each is gone:
/// a resume skips one still there.
async fn stopped(b: &Board, clock: &TestClock) {
    b.watcher.stop_waits_for_tests();
    until(|| "rid of the stopped waits".into(), || b.watcher.waits_running() == 0).await;
    assert!(!clock.sleeping(Duration::from_secs(24 * 60 * 60)), "something still sleeps");
}

/// No wait has a task: nothing is left to press an Enter.
async fn none_wait(b: &Board) {
    until(|| "rid of every wait".into(), || b.watcher.waits_running() == 0).await;
}

/// Prerequisite 4, N3: a runner stopped mid-wait keeps the wait in the
/// store, and the next start picks it up: still Queued, and entered once
/// the turn ends.
#[tokio::test]
async fn a_wait_cut_short_by_a_restart_is_picked_up_again() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
    stopped(&b, &clock).await;
    assert_eq!(b.svc.store.compose_waits().unwrap().len(), 1, "kept across the stop");
    si.show("shells").await;
    clock.advance(SLOW);
    assert!(enters(&si).is_empty(), "nothing waits while the runner is down: {}", si.log());
    b.watcher.spawn_pumps();
    run_until(&clock, POLL, || format!("sent: {}", si.log()), || si.log().contains("SUBMIT what did they find")).await;
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
    waits_over(&b).await;
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
    assert!(waiting_rows(agent.id).is_empty());
}

/// Prerequisite 4, N3: sent by hand while the runner was down, the message
/// is never entered again, and never said unsent.
#[tokio::test]
async fn a_message_sent_while_the_runner_was_down_is_not_entered_again() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "working").await;
    stopped(&b, &clock).await;
    typed_unmarked(&b, &agent, "\r").await;
    super::logs(&si, "QUEUED what did they find").await;
    b.watcher.spawn_pumps();
    waits_over(&b).await;
    si.show("shells").await;
    none_wait(&b).await;
    assert_eq!(enters(&si), ["ENTER"], "only the one typed: {}", si.log());
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
    assert!(waiting_rows(agent.id).is_empty());
}

/// The card's acceptance (ov-816), every wait the daemon's own: a message
/// sent to a claude no hook is heard from (the owner's orchestrator,
/// ov-711), whose turn began after the paste and runs five minutes, raising a
/// permission dialog partway that's answered from the phone, is sent when the
/// turn ends: the plain Enter, once, after the turn, never into the dialog.
#[tokio::test]
async fn a_message_sent_during_a_five_minute_turn_with_a_dialog_is_sent_when_it_ends() {
    let b = board().await;
    let clock = on_clock(&b);
    let agent = b.agent("Orchestrator", "claude").await;
    let si = b.stand_in(&agent, "claude", "claude").await;
    b.doing(agent.id, AgentActivity::Idle).await;
    b.watcher.mark_fence_in(PathBuf::from(format!("{}.fence", si.control.display())));
    rows_open(&b, agent.id);
    let shower = si.clone();
    *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || shower.show_in_hook("working")));
    assert_eq!(compose_promptly(&b, &agent, "what did they find").await.expect("queued"), Turn::During);
    let minute = Duration::from_secs(60);
    wait_tick(&b, &clock, agent.id, 2 * minute).await;
    si.show("menu").await;
    wait_tick(&b, &clock, agent.id, minute).await;
    typed_marked(&b, &agent, "31").await;
    super::logs(&si, "ANSWERED 1").await;
    wait_tick(&b, &clock, agent.id, SLOW).await;
    si.show("working").await;
    wait_tick(&b, &clock, agent.id, 2 * minute).await;
    assert!(enters(&si).is_empty(), "no Enter during the turn: {}", si.log());
    assert_eq!(waiting_rows(agent.id), ["what did they find"]);
    si.show("idle").await;
    run_until(&clock, SLOW, || format!("sent: {}", si.log()), || si.log().contains("SUBMIT what did they find")).await;
    let log = si.log();
    assert_eq!(enters(&si), ["ENTER"], "{log}");
    assert!(log.find("ENTER").unwrap() > log.rfind("MODE idle").unwrap(), "{log}");
    waits_over(&b).await;
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
    assert!(waiting_rows(agent.id).is_empty());
}

// ---- ov-816 fix round 1 ----

/// Review S1: a permission dialog answered No (`2`), or Esc, from Far
/// Cooler's terminal ends claude's turn as the person stopping it (claude
/// 2.1.309 records `[Request interrupted by user for tool use]`): the wait
/// gives the message up, as after Stop, and never sends it once the
/// person has been quiet for 3 s.
#[tokio::test]
async fn a_dialog_refused_gives_the_wait_up() {
    for key in ["32", "1b"] {
        let b = board().await;
        let (clock, agent, si) = waiting_on(&b, "working").await;
        si.show("menu").await;
        wait_tick(&b, &clock, agent.id, POLL).await;
        typed_marked(&b, &agent, key).await;
        super::logs(&si, "MODE idle\n").await;
        run_until(&clock, SLOW, || "over".into(), || b.svc.store.compose_waits().unwrap().is_empty()).await;
        assert!(enters(&si).is_empty(), "{key}: {}", si.log());
        assert_eq!(not_sent(agent.id), ["Not sent: “what did they find”. Claude’s turn was stopped, so the runner is taking it back out of Claude’s box."], "{key}");
    }
}

/// Each kept wait's record, `field` set to `value`.
fn kept_with(b: &Board, field: &str, value: i64) {
    farcooler_store::testing::rewrite_compose_waits(&b.svc.store, |wait| {
        let mut kept: serde_json::Value = serde_json::from_str(wait).unwrap();
        kept[field] = value.into();
        kept.to_string()
    });
}

/// Review S2: a wait picked up after a restart against another claude in
/// the pane (here, a kept pid that isn't the pane's claude's) is given up,
/// unentered, and the rows say Claude restarted.
#[tokio::test]
async fn a_wait_resumed_against_another_claude_is_given_up() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
    stopped(&b, &clock).await;
    kept_with(&b, "pid", i64::from(stand_in_pid(&si)) + 1);
    si.show("shells").await;
    b.watcher.spawn_pumps();
    waits_over(&b).await;
    none_wait(&b).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    assert_eq!(not_sent(agent.id), ["Claude restarted while “what did they find” waited, so the runner didn’t send it. Check the terminal."]);
}

/// Review S2, N2: a wait whose whole 4 hours ran out while the runner was
/// down is given up at once when it's picked up, unentered, and the rows
/// say the runner was stopped, not that Claude stayed busy.
#[tokio::test]
async fn a_wait_whose_time_ran_out_while_the_runner_was_down_is_given_up() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
    stopped(&b, &clock).await;
    kept_with(&b, "queued_at", clock.unix_millis() - 4 * 60 * 60 * 1_000);
    si.show("shells").await;
    b.watcher.spawn_pumps();
    waits_over(&b).await;
    none_wait(&b).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    assert_eq!(not_sent(agent.id), ["Not sent: “what did they find”. The runner was stopped while it waited. Check the terminal."]);
}

/// ov-1540, after a restart: claude's process or its environment reading
/// unreadable is tried again every `RETRY`, and the wait goes on once read.
#[tokio::test]
async fn a_resumed_wait_tries_an_unreadable_claude_again() {
    for read in [ResumeRead::Process, ResumeRead::Environment] {
        let b = board().await;
        let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
        stopped(&b, &clock).await;
        fail_resume_reads(agent.id, read, 2);
        si.show("shells").await;
        b.watcher.spawn_pumps();
        for _ in 0..2 {
            until(|| format!("{read:?}: a retry booked"), || clock.sleeping(RETRY)).await;
            clock.advance(RETRY);
        }
        run_until(&clock, POLL, || format!("{read:?}: sent: {}", si.log()), || si.log().contains("SUBMIT what did they find")).await;
        waits_over(&b).await;
        assert_eq!(enters(&si), ["ENTER"], "{read:?}: {}", si.log());
        assert!(not_sent(agent.id).is_empty(), "{read:?}: {:?}", not_sent(agent.id));
    }
}

/// The same with the wait's time running out between two tries: given up,
/// unentered, as a claude the runner couldn't read.
#[tokio::test]
async fn a_resumed_wait_stops_trying_an_unreadable_claude_when_its_time_is_out() {
    for read in [ResumeRead::Process, ResumeRead::Environment] {
        let b = board().await;
        let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
        stopped(&b, &clock).await;
        kept_with(&b, "queued_at", clock.unix_millis() - (4 * 60 * 60 * 1_000 - 500));
        fail_resume_reads(agent.id, read, 2);
        b.watcher.spawn_pumps();
        until(|| format!("{read:?}: a retry booked"), || clock.sleeping(RETRY)).await;
        assert_eq!(b.svc.store.compose_waits().unwrap().len(), 1, "{read:?}: given up early: {:?}", not_sent(agent.id));
        clock.advance(RETRY);
        waits_over(&b).await;
        assert!(enters(&si).is_empty(), "{read:?}: {}", si.log());
        let want = "Not sent: “what did they find”. The runner couldn’t read the agent pane’s processes as it typed, so part of it may be in Claude’s box until the runner can take it out.";
        assert_eq!(not_sent(agent.id), [want], "{read:?}");
    }
}

/// ov-823: claude quit to a shell while its message waits. The box is gone
/// from the screen, and that is said as claude gone, not as a box someone
/// changed. The clock moves only once the process has left.
#[tokio::test]
async fn claude_gone_from_the_pane_is_not_a_box_that_changed() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
    b.watcher.with_timing(|t| t.compose_confirm = crate::watch::Timing::SHORT);
    let pid = stand_in_pid(&si);
    std::fs::write(&si.control, "quit").unwrap();
    super::logs(&si, "MODE quit").await;
    // SAFETY: signal 0 sends nothing; it asks whether the process is there.
    until(|| "claude gone".into(), || unsafe { libc::kill(pid, 0) } != 0).await;
    wait_tick(&b, &clock, agent.id, POLL).await;
    waits_over(&b).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    assert_eq!(not_sent(agent.id), ["Not sent: “what did they find”. Claude isn’t running in this pane anymore."]);
}

/// Stop and Bring Here hold the box while they act. A try that finds it held
/// reads nothing, so a read between turns before it and one after are not the
/// two the Enter needs.
#[tokio::test]
async fn a_try_that_finds_the_box_held_starts_the_two_reads_again() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
    b.watcher.with_timing(|t| t.idle_twice = SLOW);
    si.show("shells").await;
    wait_tick(&b, &clock, agent.id, POLL).await;
    let held = b.watcher.try_typing(agent.id).expect("the box is free between tries");
    wait_tick(&b, &clock, agent.id, SLOW).await;
    drop(held);
    wait_tick(&b, &clock, agent.id, POLL).await;
    assert_eq!(b.svc.store.compose_waits().unwrap().len(), 1, "entered on one read since the box was held: {}", si.log());
    assert!(enters(&si).is_empty(), "{}", si.log());
    run_until(&clock, POLL, || format!("sent: {}", si.log()), || si.log().contains("SUBMIT what did they find")).await;
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
}

/// Review S2: a picked-up wait's deadline counts from when the message was
/// queued, not from the restart: all but a second of its 4 hours spent
/// before, the turn still running, it's given up a second later.
#[tokio::test]
async fn a_resumed_wait_keeps_the_deadline_it_was_queued_with() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
    stopped(&b, &clock).await;
    let ms = Duration::from_millis(1);
    b.watcher.with_timing(|t| t.parked_poll = ms);
    kept_with(&b, "queued_at", clock.unix_millis() - (4 * 60 * 60 - 1) * 1_000);
    b.watcher.spawn_pumps();
    wait_tick(&b, &clock, agent.id, Duration::from_millis(999)).await;
    assert_eq!(b.svc.store.compose_waits().unwrap().len(), 1, "given up early: {:?}", not_sent(agent.id));
    wait_tick(&b, &clock, agent.id, ms).await;
    waits_over(&b).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    assert_eq!(not_sent(agent.id), ["Not sent: “what did they find”. Claude stayed busy, so the runner is taking it back out of Claude’s box."]);
}

#[path = "compose_bad_read_tests.rs"]
mod compose_bad_read_tests;

#[path = "compose_parked_tests.rs"]
mod compose_parked_tests;

#[path = "kept_words_tests.rs"]
mod kept_words_tests;

#[path = "wait_box_tests.rs"]
mod wait_box_tests;

/// The Enter of a wait that ends in tmux refusing the key: said in its own
/// words, never as sent.
#[tokio::test]
async fn an_enter_tmux_refuses_is_said_so() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "working").await;
    crate::watch::answer_wake::compose::fail_enter(agent.id);
    si.show("shells").await;
    run_until(&clock, POLL, || "over".into(), || b.svc.store.compose_waits().unwrap().is_empty()).await;
    assert_eq!(not_sent(agent.id), ["Not sent: “what did they find”. The runner couldn’t press Return, so it’s taking it back out of Claude’s box."]);
}
