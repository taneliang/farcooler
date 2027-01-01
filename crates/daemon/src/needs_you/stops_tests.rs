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
use super::stops::OWNERS_AFTER_MS;
use crate::service::Service;
use crate::watch::{Tapped, Watcher};

pub(crate) async fn orchestrator(svc: &Service, workspace: Uuid) -> Uuid {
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

pub(crate) fn later(ms: i64) -> SystemTime {
    SystemTime::now() + std::time::Duration::from_millis(u64::try_from(ms).unwrap())
}

pub(crate) async fn listed(svc: &Arc<Service>, watcher: &Arc<Watcher>, at: SystemTime) -> Vec<NeedsYouItem> {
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
    watcher.tell_news(workspace).await;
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

/// Held for two hours from when it began, whatever anyone did meanwhile, then the owner's with how long.
#[tokio::test]
async fn a_stop_reaches_the_owner_two_hours_after_it_began_and_says_how_long() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let task = stopped(&svc, workspace);
    let began = svc.store.questions_and_answers(task.id).unwrap().last().unwrap().at;
    let at = |ms: i64| SystemTime::UNIX_EPOCH + std::time::Duration::from_millis(u64::try_from(began + ms).unwrap());
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    svc.store.add_note(task.id, NoteKind::Finding, Actor::Manager, "Looking at it", json!({})).unwrap();

    assert_eq!(listed(&svc, &watcher, at(OWNERS_AFTER_MS - 1)).await, []);
    let items = listed(&svc, &watcher, at(OWNERS_AFTER_MS)).await;
    assert_eq!(items.len(), 1);
    assert!(items[0].question.starts_with("Waiting 2 hours. "), "{}", items[0].question);
    assert_eq!(items[0].task.as_ref().unwrap().key, task.key);
    assert_eq!(items[0].since.as_ref().unwrap().seconds, began / 1000, "it has waited since it began");
    let items = listed(&svc, &watcher, at(3 * 24 * 60 * 60 * 1000)).await;
    assert!(items[0].question.starts_with("Waiting 3 days. "), "{}", items[0].question);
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
    watcher.release_held_stops(now + OWNERS_AFTER_MS + 60_000);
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
    assert!(!items[0].question.starts_with("Waiting "));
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
    assert!(!items[0].question.starts_with("Waiting "));
    assert_eq!(items[0].task.as_ref().unwrap().key, task.key);
    assert_eq!(watcher.needs_you_count().await, Some(1));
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
    assert_eq!(listed(&svc, &watcher, later(OWNERS_AFTER_MS + 60_000)).await.len(), 1);
}

/// A run that took another ticket with it, stopped: its lead's card and its follower's.
fn stopped_together(svc: &Service, workspace: Uuid) -> (Task, Task) {
    let follower = run(svc, workspace, "follower", Definition::ticket());
    let lead = run(svc, workspace, "lead", Definition::ticket());
    let start = Command::Start { never_land: false, start_load: None, item: lead.key.clone(), policy_pin: "policy-1".into(),
        resource: "run-lead".into(), dependencies: Default::default(), initial_candidate: None, definition: Definition::coding(),
        models: Default::default(), tree: None, with: vec![follower.key.clone()] };
    apply(svc, workspace, "start-together", Grant::Controller, start);
    fail(svc, workspace, &lead);
    let card = |t: &Task| svc.store.get_task(t.id).unwrap();
    let (lead, follower) = (card(&lead), card(&follower));
    assert_eq!((lead.status, follower.status), (TaskStatus::NeedsDecision, TaskStatus::NeedsDecision));
    (lead, follower)
}

/// The cards the items are about.
fn about(items: &[NeedsYouItem]) -> Vec<String> {
    items.iter().map(|i| i.task.as_ref().unwrap().key.clone()).collect()
}

#[tokio::test]
async fn a_runs_stop_is_one_item_over_its_lead_and_followers() {
    for orchestrate in [true, false] {
        let (_dir, svc, workspace) = runner().await;
        if orchestrate {
            orchestrator(&svc, workspace).await;
        }
        let watcher = Watcher::new(svc.clone());
        let (lead, follower) = stopped_together(&svc, workspace);
        let at = later(OWNERS_AFTER_MS + 60_000);
        assert_eq!(about(&listed(&svc, &watcher, at).await), std::slice::from_ref(&lead.key), "orchestrated: {orchestrate}");
        watcher.tell_news(workspace).await;
        let told = [lead.id, follower.id].iter().flat_map(|id| svc.store.notes_for(*id, None).unwrap())
            .filter(|n| n.extra["message"]["to"] == "the orchestrator").count();
        assert_eq!(told, usize::from(orchestrate));
    }
}

#[tokio::test]
async fn a_question_on_any_card_of_the_run_is_its_one_item() {
    for on_lead in [true, false] {
        let (_dir, svc, workspace) = runner().await;
        orchestrator(&svc, workspace).await;
        let watcher = Watcher::new(svc.clone());
        let (lead, follower) = stopped_together(&svc, workspace);
        let card = if on_lead { &lead } else { &follower };
        pass_on(&svc, card.id);
        for at in [SystemTime::now(), later(OWNERS_AFTER_MS + 60_000)] {
            let items = listed(&svc, &watcher, at).await;
            assert_eq!(about(&items), std::slice::from_ref(&card.key), "on the lead: {on_lead}");
            assert!(items[0].question.starts_with("Drop the drill-in"), "{}", items[0].question);
        }
    }
}

/// Whether the list was said to have moved within a second.
async fn moved(events: &mut tokio::sync::broadcast::Receiver<pb::Event>) -> bool {
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    std::iter::from_fn(|| events.try_recv().ok()).any(|e| matches!(e.payload, Some(pb::event::Payload::NeedsYouChanged(_))))
}

#[tokio::test]
async fn an_overdue_stop_that_is_settled_is_announced_and_its_count_goes() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    watcher.with_timing(|t| t.count_notice_every = std::time::Duration::from_millis(1));
    let mut taps = watcher.tap_notices();
    let task = stopped(&svc, workspace);
    // As though its two hours had gone by.
    farcooler_store::testing::age_card_for_tests(&svc.store, task.id, OWNERS_AFTER_MS + 60_000);
    let now = || SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis() as i64;
    watcher.release_held_stops(now());
    let counts: Vec<u32> = quiet(&mut taps).await.into_iter().filter_map(|t| t.needs_you).collect();
    assert_eq!(counts, [1]);

    apply(&svc, workspace, "retry", Grant::Controller, Command::Retry { item: task.key.clone() });
    assert_eq!(listed(&svc, &watcher, SystemTime::now()).await, []);
    let mut events = watcher.subscribe();
    watcher.release_held_stops(now());
    assert!(moved(&mut events).await);
    let counts: Vec<u32> = quiet(&mut taps).await.into_iter().filter_map(|t| t.needs_you).collect();
    assert_eq!(counts, [0], "the badge goes");
    watcher.release_held_stops(now());
    assert!(!moved(&mut events).await, "nothing has changed since");
}

/// The engine asks its stop again over somebody else's question; the two hours still count from the first time.
#[tokio::test]
async fn asking_the_same_stop_again_doesnt_start_its_two_hours_over() {
    let (_dir, svc, workspace) = runner().await;
    orchestrator(&svc, workspace).await;
    let watcher = Watcher::new(svc.clone());
    let task = stopped(&svc, workspace);
    farcooler_store::testing::age_card_for_tests(&svc.store, task.id, OWNERS_AFTER_MS + 60_000);
    svc.store.add_note(task.id, NoteKind::Question, Actor::User, "What happened?", json!({})).unwrap();
    run(&svc, workspace, "another", Definition::coding());
    let stops = svc.store.questions_and_answers(task.id).unwrap().iter().filter(|n| n.actor == Actor::Runner).count();
    assert_eq!(stops, 2, "asked again");

    let items = listed(&svc, &watcher, SystemTime::now()).await;
    assert_eq!(items.len(), 1);
    assert!(items[0].question.starts_with("Waiting 2 hours. "), "{}", items[0].question);
}
