//! ov-2244: a stop the orchestrator handles doesn't reach the owner first. Real engine commands stop the runs, and
//! the orchestrator is a real pane.

use std::sync::Arc;
use std::time::SystemTime;

use farcooler_protocol::v1::{self as pb, NeedsYouItem, NeedsYouKind};
use farcooler_store::models::{Actor, NoteKind, Task, TaskStatus};
use farcooler_workflow::{Command, Definition, Grant, Outcome};
use serde_json::json;
use uuid::Uuid;

use super::run_tests::{apply, run, runner};
use super::stops::{ACT_WITHIN_MS, NOBODY_ACTED};
use crate::service::Service;
use crate::watch::{Tapped, Watcher};

async fn orchestrator(svc: &Service, workspace: Uuid) -> Uuid {
    svc.start_orchestrator(workspace, "claude", false, None).await.expect("an orchestrator").id
}

/// Fail the step in flight, and every retry it has, so the run stops.
fn fail(svc: &Service, workspace: Uuid, task: &Task) {
    while svc.store.get_task(task.id).unwrap().status != TaskStatus::NeedsDecision {
        let state = svc.store.workflow_state(&workspace.to_string()).unwrap().unwrap();
        let item = &state.items[&task.key];
        let effect = item.pending.clone().expect("a stage is in flight");
        let claim = svc.store.workflow_claim_effect(&state.workspace, &effect, "fixture", state.revision, state.epoch, 1000, 2000)
            .unwrap().unwrap();
        assert!(svc.store.workflow_admit_effect(&claim, 1001).unwrap());
        let command = Command::Observe { item: task.key.clone(), effect: effect.clone(), run: item.run.clone(), fence: item.fence,
            outcome: Outcome::SafeFailureBecause("tests failed".into()) };
        let grant = Grant::Operation { effect, run: item.run.clone(), fence: item.fence };
        apply(svc, workspace, &format!("fail-{}-{}", task.key, state.revision), grant, command);
    }
}

pub(crate) fn stopped(svc: &Service, workspace: Uuid) -> Task {
    let task = run(svc, workspace, "drill-in", Definition::coding());
    fail(svc, workspace, &task);
    svc.store.get_task(task.id).unwrap()
}

fn later(ms: i64) -> SystemTime {
    SystemTime::now() + std::time::Duration::from_millis(u64::try_from(ms).unwrap())
}

async fn listed(svc: &Arc<Service>, watcher: &Arc<Watcher>, at: SystemTime) -> Vec<NeedsYouItem> {
    super::assemble(&super::gather(svc, watcher).await.unwrap(), at)
}

/// The orchestrator's own question, as `task ask` writes it.
fn pass_on(svc: &Service, task: Uuid) {
    svc.store.add_note(task, NoteKind::Question, Actor::Manager, "Drop the drill-in, or give it another day?",
        json!({ "decider": "owner", "options": ["Drop it", "Another day"] })).unwrap();
}

async fn quiet(taps: &mut tokio::sync::mpsc::UnboundedReceiver<Tapped>) -> Vec<Tapped> {
    let mut seen = Vec::new();
    while let Ok(Some(next)) = tokio::time::timeout(std::time::Duration::from_secs(1), taps.recv()).await {
        seen.push(next);
    }
    seen
}

#[tokio::test]
async fn an_engine_stop_is_the_orchestrators_and_neither_listed_counted_nor_noticed() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    watcher.with_timing(|t| t.count_notice_every = std::time::Duration::from_millis(1));
    let mut taps = watcher.tap_notices();
    let task = stopped(&svc, workspace);

    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    assert_eq!(watcher.needs_you_count().await, Some(0));
    for sent in quiet(&mut taps).await {
        assert!(sent.event.is_none() && sent.web.is_none() && sent.needs_you.unwrap_or(0) == 0, "{sent:?}");
    }
    // It went to the orchestrator.
    let told = svc.store.notes_for(task.id, None).unwrap().into_iter()
        .filter(|n| n.actor == Actor::Runner && n.extra["message"]["to"] == "the orchestrator").count();
    assert_eq!(told, 1);
}

#[tokio::test]
async fn a_stop_passed_on_reaches_the_owner_in_the_orchestrators_words_and_goes_when_answered() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    watcher.with_timing(|t| t.count_notice_every = std::time::Duration::from_millis(1));
    let mut taps = watcher.tap_notices();
    let task = stopped(&svc, workspace);
    pass_on(&svc, task.id);
    // The engine asks its stops again on the next command; not over the orchestrator's question.
    let other = run(&svc, workspace, "another", Definition::coding());
    assert_eq!(svc.store.get_task(other.id).unwrap().status, TaskStatus::InProgress);

    let items = listed(&svc, &watcher, SystemTime::now()).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind(), NeedsYouKind::Decision);
    assert!(items[0].question.starts_with("Drop the drill-in, or give it another day?"), "{}", items[0].question);
    assert_eq!(watcher.needs_you_count().await, Some(1));

    // What the notice says of it: the ticket, and what is asked in plain words.
    let said = watcher.web_lines().await;
    assert_eq!(said, [(format!("{} needs your decision", task.key), items[0].question.clone())]);

    watcher.announce_needs_you();
    let counts: Vec<u32> = quiet(&mut taps).await.into_iter().filter_map(|t| t.needs_you).collect();
    assert_eq!(counts, [1]);
    svc.store.add_note(task.id, NoteKind::Answer, Actor::User, "Another day", json!({})).unwrap();
    watcher.announce_needs_you();
    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    let counts: Vec<u32> = quiet(&mut taps).await.into_iter().filter_map(|t| t.needs_you).collect();
    assert_eq!(counts, [0], "the badge goes");
}

/// An uncertain run also has a block read from the run itself, which would outrank the orchestrator's question.
#[tokio::test]
async fn an_uncertain_stop_is_one_item_held_or_passed_on() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let task = run(&svc, workspace, "lost", Definition::coding());
    let state = svc.store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    let item = &state.items[&task.key];
    let effect = item.pending.clone().expect("a stage is in flight");
    let claim = svc.store.workflow_claim_effect(&state.workspace, &effect, "fixture", state.revision, state.epoch, 1000, 2000)
        .unwrap().unwrap();
    assert!(svc.store.workflow_admit_effect(&claim, 1001).unwrap());
    let command = Command::Observe { item: task.key.clone(), effect: effect.clone(), run: item.run.clone(), fence: item.fence,
        outcome: Outcome::Uncertain };
    let grant = Grant::Operation { effect, run: item.run.clone(), fence: item.fence };
    apply(&svc, workspace, "lost", grant, command);
    assert_eq!(svc.store.get_task(task.id).unwrap().status, TaskStatus::NeedsDecision);

    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    pass_on(&svc, task.id);
    let items = listed(&svc, &watcher, SystemTime::now()).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind(), NeedsYouKind::Decision);
    assert_eq!(items[0].also, Vec::<i32>::new());
    assert!(items[0].question.starts_with("Drop the drill-in"), "{}", items[0].question);
}

#[tokio::test]
async fn a_stop_nobody_acts_on_for_an_hour_reaches_the_owner_and_says_so() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let task = stopped(&svc, workspace);

    assert_eq!(listed(&svc, &watcher, later(ACT_WITHIN_MS - 60_000)).await, []);
    let items = listed(&svc, &watcher, later(ACT_WITHIN_MS + 60_000)).await;
    assert_eq!(items.len(), 1);
    assert!(items[0].question.starts_with(NOBODY_ACTED), "{}", items[0].question);
    assert_eq!(items[0].task.as_ref().unwrap().key, task.key);

    // The orchestrator acting starts the hour again.
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    let note = svc.store.add_note(task.id, NoteKind::Finding, Actor::Manager, "Looking at it", json!({})).unwrap();
    let notes = svc.store.questions_and_answers(task.id).unwrap();
    assert!(note.at > notes.last().unwrap().at);
    let inputs = super::gather(&svc, &watcher).await.unwrap();
    assert_eq!(inputs.acted[&task.id], note.at);
}

#[tokio::test]
async fn the_list_is_told_when_a_stop_comes_due() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    stopped(&svc, workspace);
    // Past what stopping it announced.
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    let mut events = watcher.subscribe();
    let moved = |events: &mut tokio::sync::broadcast::Receiver<pb::Event>| {
        std::iter::from_fn(|| events.try_recv().ok())
            .any(|e| matches!(e.payload, Some(pb::event::Payload::NeedsYouChanged(_))))
    };
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis() as i64;
    watcher.release_held_stops(now);
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    assert!(!moved(&mut events));
    watcher.release_held_stops(now + ACT_WITHIN_MS + 60_000);
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    assert!(moved(&mut events));
}

#[tokio::test]
async fn a_persons_gate_reaches_the_owner_at_once() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    run(&svc, workspace, "gated", Definition::tracker("owner"));
    let items = listed(&svc, &watcher, SystemTime::now()).await;
    assert_eq!(items.len(), 1);
    assert!(!items[0].question.starts_with(NOBODY_ACTED));
}

#[tokio::test]
async fn an_agents_question_and_a_permission_reach_the_owner_at_once() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let task = svc.store.create_task(workspace, "asked", Actor::Manager).unwrap();
    svc.store.add_note(task.id, NoteKind::Question, Actor::Agent { terminal: Uuid::new_v4() }, "Which library?", json!({})).unwrap();
    svc.store.set_task_status(task.id, TaskStatus::NeedsDecision, Actor::Manager).unwrap();
    let mut inputs = super::gather(&svc, &watcher).await.unwrap();
    // A permission, and a sign-in, on the same runner.
    let pane = inputs.terminals[0].id;
    inputs.permissions.insert(pane, ("chat-1".into(), Vec::new(), SystemTime::now()));
    use crate::claude_login_renewal::{LoginNeed, Why};
    inputs.logins = vec![LoginNeed { handle: "ann".into(), name: "Ann".into(), since_ms: 1, why: Why::Stopped }];
    inputs.viewer = Some(crate::people::Person::Owner);
    let kinds: Vec<NeedsYouKind> = super::assemble(&inputs, SystemTime::now()).iter().map(|i| i.kind()).collect();
    for kind in [NeedsYouKind::Ask, NeedsYouKind::ClaudeLogin, NeedsYouKind::Decision] {
        assert!(kinds.contains(&kind), "{kinds:?}");
    }
}

#[tokio::test]
async fn with_no_orchestrator_a_stop_is_the_owners_at_once() {
    let (_dir, svc, workspace) = runner().await;
    let watcher = Watcher::new(svc.clone());
    let task = stopped(&svc, workspace);
    let items = listed(&svc, &watcher, SystemTime::now()).await;
    assert_eq!(items.len(), 1);
    assert!(!items[0].question.starts_with(NOBODY_ACTED));
    assert_eq!(items[0].task.as_ref().unwrap().key, task.key);
    assert_eq!(watcher.needs_you_count().await, Some(1));
}

/// A board request as `task ask` sends it.
async fn call(svc: &Arc<Service>, watcher: &Arc<Watcher>, method: &str, payload: pb::request::Payload) -> pb::result::Value {
    let peer = farcooler_transport::Peer { client_id: None, scope: pb::Scope::Control };
    let req = pb::Request { method: method.into(), payload: Some(payload), ..Default::default() };
    let caller = (Some(std::process::id() as i32), &std::sync::OnceLock::new());
    crate::rpc_board::dispatch(svc, watcher, &peer, caller, req).await.unwrap_or_else(|e| panic!("{method}: {e:?}"))
}

/// `task ask`: the question, then the move to needs decision, each as the CLI sends it.
async fn ask(svc: &Arc<Service>, watcher: &Arc<Watcher>, task: Uuid, body: &str) {
    let id: bytes::Bytes = task.as_bytes().to_vec().into();
    let note = pb::TaskNoteAppend { task_id: id.clone(), kind: pb::TaskNoteKind::Question as i32, body: body.into(),
        extra_json: json!({ "decider": "owner", "options": ["Drop it", "Keep it"] }).to_string(), actor: "manager".into(),
        ..Default::default() };
    call(svc, watcher, "task.note", pb::request::Payload::TaskNoteAppend(note)).await;
    let to = pb::TaskSetStatus { task_id: id, status: pb::TaskStatus::NeedsDecision as i32, actor: "manager".into() };
    call(svc, watcher, "task.set_status", pb::request::Payload::TaskSetStatus(to)).await;
}

/// `task ask` on a run's stopped card, which the engine owns and nobody may move.
#[tokio::test]
async fn task_ask_passes_a_runs_stop_on() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let task = stopped(&svc, workspace);
    assert!(svc.store.task_is_engine_owned(task.id).unwrap());
    ask(&svc, &watcher, task.id, "Drop the drill-in, or keep it?").await;
    let items = listed(&svc, &watcher, SystemTime::now()).await;
    assert_eq!(items.len(), 1);
    assert!(items[0].question.starts_with("Drop the drill-in, or keep it?"), "{}", items[0].question);
}

/// A landing group has no card: its stop is held as a card's is, told on a member's card, and passed on by asking on
/// a card that names it.
#[tokio::test]
async fn a_stopped_landing_is_the_orchestrators_first() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_uncertain};
    const LOST: &str = "The push lost its session without a receipt.";
    let (_dir, svc, workspace) = runner().await;
    let pane = orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let members = seed_landing_groups(&svc.store, workspace, 1);
    seed_landing_uncertain(&svc.store, workspace, "group-000", LOST, crate::watch::now_millis());
    watcher.tell_landings_changed(workspace);
    watcher.tell_landings_changed(workspace);

    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    assert_eq!(watcher.needs_you_count().await, Some(0));
    let told: Vec<String> = svc.store.notes_for(members[0].id, None).unwrap().into_iter()
        .filter(|n| n.extra["message"]["to"] == "the orchestrator").map(|n| n.body).collect();
    assert_eq!(told.len(), 1);
    assert!(told[0].contains("group-000") && told[0].contains(LOST), "{told:?}");

    let items = listed(&svc, &watcher, later(ACT_WITHIN_MS + 60_000)).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].question, format!("{NOBODY_ACTED}{LOST}"));

    // Passed on: the owner has the orchestrator's words, and only those, however long it takes.
    let card = svc.store.create_task(workspace, "A landing stopped", Actor::Manager).unwrap();
    ask(&svc, &watcher, card.id, "The landing group-000 may or may not have pushed. Push again?").await;
    let items = listed(&svc, &watcher, later(ACT_WITHIN_MS + 60_000)).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind(), NeedsYouKind::Decision);
    assert!(items[0].question.starts_with("The landing group-000"), "{}", items[0].question);

    // With no orchestrator it is the owner's at once.
    svc.store.add_note(card.id, NoteKind::Answer, Actor::User, "Keep it", json!({})).unwrap();
    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    svc.stop_terminal(pane).await.expect("stopped");
    let items = listed(&svc, &watcher, SystemTime::now()).await;
    assert_eq!(items.iter().map(|i| i.question.as_str()).collect::<Vec<_>>(), [LOST]);
}

/// Read the panes while this test's tmux server is stopped, as a stalled one reads.
async fn stall_tmux(svc: &Service) {
    let said = std::process::Command::new("tmux").args(["-L", svc.tmux.socket(), "display-message", "-p", "#{pid}"]).output().expect("tmux");
    let server: i32 = String::from_utf8_lossy(&said.stdout).trim().parse().expect("the server's pid");
    let signal = |sig| assert_eq!(unsafe { libc::kill(server, sig) }, 0);
    signal(libc::SIGSTOP);
    svc.backstop_reconcile().await;
    signal(libc::SIGCONT);
    assert!(!svc.inventory_snapshot().inventory_healthy);
}

/// A tmux that stops answering is no finding that the orchestrator ended: its stops stay its own.
#[tokio::test]
async fn a_tmux_that_cant_be_read_keeps_the_stop_with_the_orchestrator() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    stopped(&svc, workspace);
    assert!(listed(&svc, &watcher, SystemTime::now()).await.is_empty());

    stall_tmux(&svc).await;
    assert!(listed(&svc, &watcher, SystemTime::now()).await.is_empty(), "not the owner's");
    // The hour still hands it over.
    assert_eq!(listed(&svc, &watcher, later(ACT_WITHIN_MS + 60_000)).await.len(), 1);
}
