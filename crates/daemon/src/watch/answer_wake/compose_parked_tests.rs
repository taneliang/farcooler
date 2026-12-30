//! ov-827: a message whose turn outlasts the wait's often-read window is not
//! left in claude's box for good. It parks, and is sent at the turn's end
//! under every rule a waiting message keeps (`compose::pending`, "Parked"):
//! two reads between turns, never into a dialog, never into a box that
//! changed. The watcher's sight of the turn ending wakes it; a restart keeps
//! it. Its row says it's waiting to send throughout.
//!
//! The waits run on a test clock (`compose_clock`), at the daemon's timing:
//! ten minutes of often reads, then a read every 10 s, for 4 hours.

use super::*;

/// How long a waiting message reads the pane often before it parks.
const READ_OFTEN: Duration = Duration::from_secs(10 * 60);

/// The words a message given up because its box changed ends with.
const CHANGED: &str = "Claude’s box changed while “what did they find” waited, so the runner didn’t send it. Check the terminal.";

/// A message waiting out a turn `mode` claude began after its paste, with no
/// fence to be had, parked once `READ_OFTEN` is out: answered Queued, the
/// pane's rows open, and the log said it parked.
async fn parked_through(b: &Board, mode: &'static str) -> (TestClock, Terminal, StandIn, Sink, tracing::subscriber::DefaultGuard) {
    parked_with(b, mode, "", PARKED).await
}

/// `parked_through`, its stand-in run with `env` (`STAND_IN_DRAFT=1` draws
/// claude's cursor, which a take-back's clear needs), reading the pane every
/// `poll` once parked unless the watcher wakes it.
async fn parked_with(
    b: &Board,
    mode: &'static str,
    env: &str,
    poll: Duration,
) -> (TestClock, Terminal, StandIn, Sink, tracing::subscriber::DefaultGuard) {
    let agent = b.agent("Agent 2", "claude").await;
    let si = b.stand_in_with(&agent, "claude", "claude", env).await;
    b.doing(agent.id, AgentActivity::Idle).await;
    b.svc.hooks().asks().heard(SESSION, false);
    let clock = turns(b, &si);
    b.watcher.with_timing(|t| (t.parked_poll, t.compose_confirm) = (poll, crate::watch::Timing::SHORT));
    let (sink, guard) = logging();
    wait_for_turn(b, &agent, &si, mode).await;
    wait_tick(b, &clock, agent.id, READ_OFTEN).await;
    logs_line(&sink, "a waiting message parked in the box until the turn ends").await;
    (clock, agent, si, sink, guard)
}

/// Run the parked message's reads until it has sent what it holds.
async fn sent(clock: &TestClock, si: &StandIn) {
    run_until(clock, PARKED, || format!("sent: {}", si.log()), || si.log().contains("SUBMIT what did they find")).await;
}

/// Acceptance 1: a turn that runs on well past the often-read window (the
/// owner's fifteen minutes against the ten) leaves the message parked, never
/// given up and never entered, its row waiting to send; once the turn ends,
/// the plain Enter goes, once, after the turn, and nothing says it wasn't
/// sent. Before ov-827 it was given up at the window's end and left in the
/// box for good.
#[tokio::test]
async fn a_message_whose_turn_outlasts_the_wait_is_sent_when_it_ends() {
    let b = board().await;
    let (clock, agent, si, sink, _logging) = parked_through(&b, "working").await;
    wait_tick(&b, &clock, agent.id, Duration::from_secs(5 * 60)).await;
    assert!(enters(&si).is_empty(), "no Enter during the turn: {}", si.log());
    assert!(not_sent(agent.id).is_empty(), "given up mid-turn: {:?}\n{}", not_sent(agent.id), logged(&sink));
    assert_eq!(waiting_rows(agent.id), ["what did they find"], "its row waits to send");
    assert_eq!(b.svc.store.compose_waits().unwrap().len(), 1, "kept for a restart");
    si.show("shells").await;
    sent(&clock, &si).await;
    let log = si.log();
    assert_eq!(enters(&si), ["ENTER"], "{log}");
    assert!(log.find("ENTER").unwrap() > log.rfind("MODE shells").unwrap(), "{log}");
    waits_over(&b).await;
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
    assert!(waiting_rows(agent.id).is_empty());
}

/// Parked with an hour between its own reads, the message reads the pane
/// when the watcher sees the pane's activity move: the turn's end, read by
/// the watcher's own sample, sends it without the hour passing.
#[tokio::test]
async fn a_parked_message_is_woken_by_the_watcher_seeing_the_turn_end() {
    let b = board().await;
    let (clock, agent, si, _sink, _logging) = parked_with(&b, "working", "", Duration::from_secs(60 * 60)).await;
    // The watcher reads the turn running, then over.
    b.watcher.sample().await;
    si.show("shells").await;
    // A second at a time, never the hour: only a wake reads the pane.
    for _ in 0..400 {
        b.watcher.sample().await;
        if !si.submitted().is_empty() {
            break;
        }
        if clock.sleeping(SLOW) {
            clock.advance(SLOW);
        }
        compose_clock::pause().await;
    }
    assert_eq!(si.submitted(), ["what did they find"], "never woken: {}", si.log());
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
    waits_over(&b).await;
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
}

/// Acceptance 3: the turn ends with claude's box holding something else (a
/// person edited it straight in tmux, no input mark): nothing is sent, and
/// the row says the box changed.
#[tokio::test]
async fn a_box_edited_while_parked_gets_no_enter_and_says_so() {
    let b = board().await;
    let (clock, agent, si, _sink, _logging) = parked_through(&b, "working").await;
    si.show("draft:what did they find out").await;
    wait_tick(&b, &clock, agent.id, PARKED).await;
    waits_over(&b).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    assert!(si.submitted().is_empty(), "{}", si.log());
    assert_eq!(not_sent(agent.id), [CHANGED]);
    assert!(waiting_rows(agent.id).is_empty());
}

/// Acceptance 3, cleared: the box emptied while the turn runs, the message
/// parked: nothing is sent when the turn ends, and the row says it was
/// cleared.
#[tokio::test]
async fn a_box_cleared_while_parked_gets_no_enter_and_says_so() {
    let b = board().await;
    let (clock, agent, si, _sink, _logging) = parked_through(&b, "working").await;
    si.show("working-cleared").await;
    wait_tick(&b, &clock, agent.id, PARKED).await;
    waits_over(&b).await;
    si.show("shells").await;
    none_wait(&b).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    assert!(si.submitted().is_empty(), "{}", si.log());
    assert_eq!(not_sent(agent.id), ["Claude’s box was cleared while “what did they find” waited, so the runner didn’t send it."]);
}

/// Acceptance 4: the turn ends with a permission dialog drawn, before
/// claude's registry says one is up (it still says idle): no Enter while it
/// is, the parked message reading it the while; answered from the phone (a
/// marked key, the box unchanged), and the turn over, the plain Enter goes,
/// after the dialog.
#[tokio::test]
async fn a_dialog_up_at_the_turns_end_gets_no_enter_until_it_goes() {
    let b = board().await;
    let (clock, agent, si, _sink, _logging) = parked_through(&b, "working").await;
    si.show("menu-lagging").await;
    for _ in 0..3 {
        wait_tick(&b, &clock, agent.id, PARKED).await;
    }
    assert!(enters(&si).is_empty(), "an Enter on the dialog: {}", si.log());
    assert_eq!(waiting_rows(agent.id), ["what did they find"]);
    typed_marked(&b, &agent, "31").await;
    super::super::logs(&si, "ANSWERED 1").await;
    si.show("shells").await;
    sent(&clock, &si).await;
    let log = si.log();
    assert_eq!(enters(&si), ["ENTER"], "{log}");
    assert!(log.find("ENTER").unwrap() > log.rfind("MODE shells").unwrap(), "{log}");
    waits_over(&b).await;
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
}

/// A runner restarted while the message is parked, past what used to be its
/// whole wait: the next start picks it up, still waiting to send, and it's
/// sent once the turn ends, not given up as the runner having been down.
#[tokio::test]
async fn a_parked_message_is_sent_after_a_runner_restart() {
    let b = board().await;
    let (clock, agent, si, _sink, _logging) = parked_through(&b, "working").await;
    stopped(&b, &clock).await;
    assert_eq!(b.svc.store.compose_waits().unwrap().len(), 1, "kept across the stop");
    // Queued well before the restart: past `turn_begun_wait`, inside `left_kept`.
    kept_with(&b, "queued_at", clock.unix_millis() - 20 * 60 * 1_000);
    b.watcher.spawn_pumps();
    wait_tick(&b, &clock, agent.id, PARKED).await;
    assert!(not_sent(agent.id).is_empty(), "given up at the restart: {:?}", not_sent(agent.id));
    assert_eq!(waiting_rows(agent.id), ["what did they find"]);
    si.show("shells").await;
    sent(&clock, &si).await;
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
    waits_over(&b).await;
    assert!(not_sent(agent.id).is_empty(), "{:?}", not_sent(agent.id));
}

/// Past `left_kept`, the message is given up, unentered, and taken back out
/// of the box (Bring Here's clear) while the box holds exactly it, the row
/// saying so: never left there for good (ov-827 review, S4). A box the
/// take-back can't read as exactly the message (a claude that draws no
/// cursor, which Bring Here's read needs) is not cleared, and the row says
/// Claude stayed busy; a tick takes it out later (`leftover`, ov-2235).
#[tokio::test]
async fn a_message_parked_past_its_limit_is_taken_back_out_or_given_up() {
    let taken = "Not sent: “what did they find”. Claude stayed busy too long, so the runner took it back out of Claude’s box. Send it again when you’re ready.";
    let left = "Not sent: “what did they find”. Claude stayed busy, so the runner is taking it back out of Claude’s box.";
    for (env, cleared, want) in [("STAND_IN_DRAFT=1", true, taken), ("", false, left)] {
        let b = board().await;
        let (clock, agent, si, _sink, _logging) = parked_with(&b, "working", env, PARKED).await;
        // A second short of the 4 hours, still waiting.
        wait_tick(&b, &clock, agent.id, KEPT - READ_OFTEN - SLOW).await;
        assert_eq!(b.svc.store.compose_waits().unwrap().len(), 1, "given up early: {:?}", not_sent(agent.id));
        wait_tick(&b, &clock, agent.id, PARKED).await;
        waits_over(&b).await;
        assert!(enters(&si).is_empty(), "{}", si.log());
        assert_eq!(si.log().contains("CLEARROW"), cleared, "{}", si.log());
        assert_eq!(not_sent(agent.id), [want]);
    }
}

/// Review S2: a bad read while parked is followed by the next read at
/// `wait_poll`, not a parked poll later, so two bad reads in a row don't
/// outlast `torn_cap` and end a wait meant to last hours.
#[tokio::test]
async fn two_bad_reads_while_parked_do_not_end_the_wait() {
    let b = board().await;
    let (clock, agent, si, _sink, _logging) = parked_through(&b, "working").await;
    crate::watch::answer_wake::compose::fail_reads(agent.id, 2);
    wait_tick(&b, &clock, agent.id, PARKED).await;
    // The next read a second on, and the good one a second after.
    wait_tick(&b, &clock, agent.id, SLOW).await;
    wait_tick(&b, &clock, agent.id, SLOW).await;
    assert!(not_sent(agent.id).is_empty(), "given up on two bad reads: {:?}", not_sent(agent.id));
    si.show("shells").await;
    sent(&clock, &si).await;
    assert_eq!(enters(&si), ["ENTER"], "{}", si.log());
}

/// Review S3: claude moved to another conversation while the message waited
/// (a /clear or /resume; here its registry names another session), the box
/// holding the text again: nothing is sent into it, and the row says why.
#[tokio::test]
async fn a_message_whose_conversation_changed_is_not_sent() {
    let b = board().await;
    let (clock, agent, si, _sink, _logging) = parked_through(&b, "working").await;
    std::fs::write(format!("{}.session", si.control.display()), "another-conversation").unwrap();
    si.show("shells").await;
    wait_tick(&b, &clock, agent.id, PARKED).await;
    waits_over(&b).await;
    assert!(enters(&si).is_empty(), "{}", si.log());
    assert_eq!(not_sent(agent.id), ["Claude moved to another conversation while “what did they find” waited, so the runner didn’t send it. Check the terminal."]);
}
