//! The engine's news (ov-2258, `watch::orchestrator_news`) through the real pump, on the ways in that type nothing: a
//! claude's mailbox and `codex queue`. Neither claims a message before its agent has it.

use farcooler_agent_hooks::mailbox::{Mailbox, pid_alive};
use farcooler_workflow::{Definition, Phase, State};

use super::codex_turn_tests::running_rollout;
use super::deliver_tests::queue_stand_in;
use super::*;
use crate::needs_you::run_tests::run;

const START: i64 = 1_000_000_000_000;
const MINUTE: i64 = 60_000;
const SESSION: &str = "7ecba53c-31c6-4c8e-9704-b2d582039d04";

/// `b`'s engine with two runs on it, the first failed.
fn first_failed(b: &Board) -> (State, String, String) {
    let workspace = b.task.workspace_id;
    // What committing the runs scheduled stays out of these looks.
    b.watcher.news_coming.lock().unwrap().insert(workspace);
    let [first, second] = ["first", "second"].map(|title| run(&b.svc, workspace, title, Definition::coding()).key);
    let mut state = b.svc.store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    fail(&mut state, &first);
    (state, first, second)
}

fn fail(state: &mut State, key: &str) {
    let run = state.items.get_mut(key).unwrap();
    (run.phase, run.failure) = (Phase::Failed, Some("tests failed".into()));
}

/// Look at `minute`, and again as often as a look asks for: a pass of the pump may be running.
async fn look(b: &Board, state: &State, minute: i64) {
    for _ in 0..750 {
        let next = b.watcher.tell_standing(b.task.workspace_id, state, None, START + minute * MINUTE).unwrap();
        if next != Some(Duration::from_secs(1)) { return; }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the look never ended");
}

/// A claude orchestrator's mailbox, this process its live waiter.
async fn orchestrators_mailbox(b: &Board) -> Mailbox {
    let pane = b.orchestrator().await;
    let pane = b.svc.store.get_terminal(pane.id).unwrap();
    b.svc.store.set_pane_mode(pane.id, pane.resource_version, PaneMode::Terminal, Some(SESSION.into()), false).unwrap();
    let mailbox = Mailbox::of_session(&crate::claude_mailbox::root_of(b.svc.root_dir()), SESSION).unwrap();
    assert!(mailbox.claim_waiter(std::process::id(), &pid_alive));
    mailbox
}

#[tokio::test]
async fn news_a_mailbox_handed_over_is_not_told_again() {
    let b = board().await;
    let mailbox = orchestrators_mailbox(&b).await;
    let (state, first, _) = first_failed(&b);
    let mut told = Vec::new();
    for minute in 0..10 {
        look(&b, &state, minute).await;
        b.pump().await;
        told.extend(mailbox.take_oldest().unwrap());
        b.pump().await;
    }
    assert!(told.len() == 1 && told[0].contains(&format!("{first} failed")), "{told:?}");
    assert!(b.messages().is_empty(), "{:?}", b.messages());
}

#[tokio::test]
async fn news_codex_queued_is_not_told_again() {
    let b = board().await;
    let pane = b.svc.start_orchestrator(b.task.workspace_id, "codex", false, None).await.expect("an orchestrator");
    let (rollout, _end) = running_rollout(&b);
    let si = b.stand_in_with(&pane, "codex", "codex", &format!("STAND_IN_HOLD='{}'", rollout.display())).await;
    b.doing(pane.id, AgentActivity::Working).await;
    let log = queue_stand_in(&b, &pane, 0, "", true);
    let (state, first, _) = first_failed(&b);
    for minute in 0..10 {
        look(&b, &state, minute).await;
        b.pump().await;
    }
    let ran = std::fs::read_to_string(&log).unwrap_or_default();
    assert!(ran.matches("queue --thread").count() == 1 && ran.contains(&format!("{first} failed")), "{ran}\n{}", si.log());
}

#[tokio::test]
async fn news_in_a_mailbox_is_taken_back_when_it_settles_or_changes() {
    let b = board().await;
    let mailbox = orchestrators_mailbox(&b).await;
    let (mut state, first, second) = first_failed(&b);
    look(&b, &state, 0).await;
    b.pump().await;
    // More comes while the first message waits there: one message says both.
    fail(&mut state, &second);
    look(&b, &state, 1).await;
    b.pump().await;
    let both = mailbox.take_oldest().unwrap().expect("dropped again");
    assert!(both.contains(&format!("{first} failed")) && both.contains(&format!("{second} failed")), "{both}");
    assert_eq!(mailbox.take_oldest().unwrap(), None, "the one it replaced is gone");
    b.pump().await;

    // Another attempt fails, and is settled before the waiter takes it.
    state.items.get_mut(&first).unwrap().fence += 1;
    look(&b, &state, 2).await;
    b.pump().await;
    assert_eq!(b.messages().len(), 1);
    state.items.get_mut(&first).unwrap().phase = Phase::Running;
    look(&b, &state, 3).await;
    b.pump().await;
    assert_eq!(mailbox.take_oldest().unwrap(), None, "settled news");
    assert!(b.messages().is_empty(), "{:?}", b.messages());
}

/// The waiter has the message, and the pump hasn't seen so yet, when its news settles.
#[tokio::test]
async fn news_taken_before_it_could_be_withdrawn_was_told() {
    let b = board().await;
    let mailbox = orchestrators_mailbox(&b).await;
    let (mut state, first, _) = first_failed(&b);
    look(&b, &state, 0).await;
    b.pump().await;
    assert!(mailbox.take_oldest().unwrap().is_some());
    state.items.get_mut(&first).unwrap().phase = Phase::Running;
    look(&b, &state, 1).await;
    assert!(b.messages().is_empty(), "settled: {:?}", b.messages());
    fail(&mut state, &first);
    look(&b, &state, 2).await;
    b.pump().await;
    assert_eq!(mailbox.take_oldest().unwrap(), None, "the same stop, told already");
}

/// The orchestrator ends before it has the message, and the run is settled before the next one starts.
#[tokio::test]
async fn news_settled_while_no_orchestrator_runs_is_not_told_to_the_next_one() {
    let b = board().await;
    let pane = b.orchestrator().await;
    let (mut state, first, second) = first_failed(&b);
    fail(&mut state, &second);
    let commit = |state: &State| b.svc.store.workflow_state_for_tests(state).unwrap();
    commit(&state);
    b.watcher.tell_news(b.task.workspace_id).await;
    assert_eq!(b.messages().len(), 1);
    b.svc.stop_terminal(pane.id).await.unwrap();
    assert!(!crate::needs_you::stops::orchestrated(&b.svc, b.task.workspace_id), "nobody seated");

    // One of the two is settled: the message keeps the other.
    state.items.get_mut(&first).unwrap().phase = Phase::Running;
    commit(&state);
    b.watcher.tell_news(b.task.workspace_id).await;
    let waiting: Vec<String> = b.messages().into_iter().map(|w| w.body).collect();
    assert!(waiting.len() == 1 && !waiting[0].contains(&first) && waiting[0].contains(&second), "{waiting:?}");

    state.items.get_mut(&second).unwrap().phase = Phase::Running;
    commit(&state);
    b.watcher.tell_news(b.task.workspace_id).await;
    let mailbox = orchestrators_mailbox(&b).await;
    b.pump().await;
    assert_eq!(mailbox.take_oldest().unwrap(), None, "settled news");

    // With nobody seated and nothing waiting, nothing new is queued.
    let pane = b.svc.live_orchestrator(b.task.workspace_id).unwrap().unwrap();
    b.svc.stop_terminal(pane.id).await.unwrap();
    fail(&mut state, &first);
    commit(&state);
    b.watcher.tell_news(b.task.workspace_id).await;
    assert!(b.messages().is_empty(), "{:?}", b.messages());
}
