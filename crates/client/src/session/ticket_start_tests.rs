//! `Intent::StartOnTicket` against a scripted runner: what it sends, and in what order.
use super::*;
use crate::{session::teammate::tests::{Scripted, a_scripted_runner, every_capability, ok, refused}, work_view::Intent};
use farcooler_protocol::v1::Scope;

const TICKET: u128 = 7;
const PANE: u128 = 9;
const MADE: u128 = 3;

fn id(n: u128) -> bytes::Bytes { bytes::Bytes::copy_from_slice(Uuid::from_u128(n).as_bytes()) }

fn ticket(status: TaskStatus) -> pb::Task {
    pb::Task {
        id: id(TICKET), key: "wo-2".into(), title: "Fix flaky reconnect after sleep".into(), status: status as i32, resource_version: 4,
        repository_id: id(1), workspace_id: id(2), intent: "Why.".into(), labels: vec!["glacier".into()], ..Default::default()
    }
}
fn tree(n: u128, branch: &str) -> pb::Worktree {
    pb::Worktree { id: id(n), repository_id: id(1), branch: branch.into(), state: WorktreeState::Ready as i32, ..Default::default() }
}

/// What the runner holds, and the refusals it gives.
#[derive(Clone, Default)]
struct Has { task: pb::Task, trees: Vec<pb::Worktree>, terminals: Vec<pb::Terminal>, workflow: Option<bool>, branch_taken: bool, revised_once: bool }

async fn runner(has: Has) -> Scripted {
    let revised = std::sync::atomic::AtomicBool::new(false);
    a_scripted_runner(Scope::Control, every_capability(), Box::new(move |r| match (r.method.as_str(), &r.payload) {
        ("task.get", _) => {
            let version = if revised.load(std::sync::atomic::Ordering::SeqCst) { 5 } else { has.task.resource_version };
            ok(result::Value::TaskDetail(pb::TaskDetail { task: Some(pb::Task { resource_version: version, ..has.task.clone() }), ..Default::default() }))
        }
        ("terminal.list", _) => ok(result::Value::TerminalList(pb::TerminalList { items: has.terminals.clone(), ..Default::default() })),
        ("worktree.list", _) => ok(result::Value::WorktreeList(pb::WorktreeList { items: has.trees.clone() })),
        ("workspace.list", _) => ok(result::Value::WorkspaceList(pb::WorkspaceList { items: vec![pb::Workspace {
            id: id(2), repository_id: id(1), workflow_starts_agents: has.workflow, ..Default::default() }] })),
        ("worktree.create", Some(request::Payload::WorktreeCreate(asked))) => {
            if has.branch_taken && !asked.adopt_existing { return refused(ErrorCode::BranchExists, "") }
            ok(result::Value::Worktree(tree(MADE, &asked.branch)))
        }
        ("task.update", Some(request::Payload::TaskUpdate(asked))) => {
            if has.revised_once && !revised.swap(true, std::sync::atomic::Ordering::SeqCst) { return refused(ErrorCode::ResourceConflict, "") }
            assert_eq!(asked.expected_version, if has.revised_once { 5 } else { 4 });
            ok(result::Value::Task(has.task.clone()))
        }
        ("terminal.create", _) => ok(result::Value::Terminal(pb::Terminal { id: id(PANE), ..Default::default() })),
        ("task.set_status", _) => ok(result::Value::Task(has.task.clone())),
        other => panic!("unexpected {}", other.0),
    })).await
}

async fn start(runner: &Scripted, preset: Preset) -> Result<Option<Uuid>, SessionError> {
    runner.session().await.work_intent(Intent::StartOnTicket { ticket: Uuid::from_u128(TICKET), preset }).await
}

/// The writes sent, in order.
fn writes(runner: &Scripted) -> Vec<pb::Request> {
    runner.requests().into_iter().filter(|r| !r.method.ends_with(".list") && !r.method.ends_with(".get")).collect()
}
fn methods(writes: &[pb::Request]) -> Vec<&str> { writes.iter().map(|r| r.method.as_str()).collect() }

#[tokio::test]
async fn a_ticket_with_no_worktree_gets_one_named_for_it_then_its_agent_then_moves() {
    let runner = runner(Has { task: ticket(TaskStatus::Todo), ..Default::default() }).await;
    assert_eq!(start(&runner, Preset::Codex).await.unwrap(), Some(Uuid::from_u128(PANE)));
    let sent = writes(&runner);
    assert_eq!(methods(&sent), ["worktree.create", "task.update", "terminal.create", "task.set_status"]);
    let Some(request::Payload::WorktreeCreate(made)) = &sent[0].payload else { panic!() };
    assert_eq!((made.task_name.as_str(), made.branch.as_str()), ("wo-2-fix-flaky-reconnect-after-sleep", "wo-2-fix-flaky-reconnect-after-sleep"));
    assert_eq!(made.workspace_id, Some(id(2)));
    let Some(request::Payload::TaskUpdate(update)) = &sent[1].payload else { panic!() };
    assert_eq!((update.worktree_id.clone(), update.intent.as_str(), update.labels.len()), (Some(id(MADE)), "Why.", 1), "the rest of the ticket goes back as it was");
    let Some(request::Payload::TerminalCreate(opened)) = &sent[2].payload else { panic!() };
    assert_eq!((opened.task_key.as_deref(), opened.command_preset.as_str(), opened.title.as_str()), (Some("wo-2"), "codex", "wo-2 Codex"));
    assert_eq!(sent[2].target_resource_id, Some(id(MADE)));
    assert!(sent[2].required_capabilities.iter().any(|c| c == capability::TERMINAL_TASK));
    let Some(request::Payload::TaskSetStatus(moved)) = &sent[3].payload else { panic!() };
    assert_eq!(moved.status, TaskStatus::InProgress as i32);
}

#[tokio::test]
async fn a_ticket_with_a_worktree_uses_it_and_one_past_the_queue_stays_where_it_is() {
    let task = pb::Task { worktree_id: Some(id(4)), ..ticket(TaskStatus::InReview) };
    let runner = runner(Has { task, trees: vec![tree(4, "elsewhere")], ..Default::default() }).await;
    start(&runner, Preset::Claude).await.unwrap();
    let sent = writes(&runner);
    assert_eq!(methods(&sent), ["terminal.create"]);
    assert_eq!(sent[0].target_resource_id, Some(id(4)));
}

/// What an earlier start left behind is used again: its worktree, or a branch whose worktree is gone.
#[tokio::test]
async fn an_earlier_starts_worktree_or_branch_is_used_again() {
    let name = "wo-2-fix-flaky-reconnect-after-sleep";
    let left = runner(Has { task: ticket(TaskStatus::InProgress), trees: vec![tree(5, name)], ..Default::default() }).await;
    start(&left, Preset::Codex).await.unwrap();
    assert_eq!(methods(&writes(&left)), ["task.update", "terminal.create"]);
    let branch = runner(Has { task: ticket(TaskStatus::InProgress), branch_taken: true, ..Default::default() }).await;
    start(&branch, Preset::Codex).await.unwrap();
    assert_eq!(methods(&writes(&branch)), ["worktree.create", "worktree.create", "task.update", "terminal.create"]);
}

#[tokio::test]
async fn a_ticket_revised_meanwhile_is_read_again() {
    let runner = runner(Has { task: ticket(TaskStatus::InProgress), revised_once: true, ..Default::default() }).await;
    start(&runner, Preset::Codex).await.unwrap();
    assert_eq!(methods(&writes(&runner)), ["worktree.create", "task.update", "task.update", "terminal.create"]);
}

/// Pressed twice, or on two devices: the agent already there is the answer.
#[tokio::test]
async fn a_ticket_with_an_agent_running_answers_it() {
    let running = pb::Terminal { id: id(8), task_id: Some(id(TICKET)), role: pb::TerminalRole::Agent as i32, state: pb::TerminalState::Running as i32, ..Default::default() };
    let runner = runner(Has { task: ticket(TaskStatus::InProgress), terminals: vec![running], ..Default::default() }).await;
    assert_eq!(start(&runner, Preset::Codex).await.unwrap(), Some(Uuid::from_u128(8)));
    assert!(writes(&runner).is_empty());
}

#[tokio::test]
async fn a_board_with_a_workflow_and_a_shell_are_refused_before_anything_is_made() {
    let runner = runner(Has { task: ticket(TaskStatus::Todo), workflow: Some(true), ..Default::default() }).await;
    for (preset, word) in [(Preset::Codex, "engine_dispatch"), (Preset::Shell, "command_preset")] {
        match start(&runner, preset).await {
            Err(SessionError::Refused { what, .. }) => assert_eq!(what, word),
            other => panic!("{other:?}"),
        }
    }
    assert!(writes(&runner).is_empty());
    assert_eq!(work_view::failure("refused", "resource-conflict", "engine_dispatch"), work_view::WORKFLOW_STARTS);
}

/// ov-2114: a start the runner can't make says why, not only that it failed.
#[test]
fn a_runner_with_no_tmux_is_named_as_the_reason() {
    let said = |code: ErrorCode| work_view::failure("refused", farcooler_core::error::word(code), "");
    let vague = said(ErrorCode::OperationFailed);
    for code in [ErrorCode::TmuxUnavailable, ErrorCode::TmuxTimedOut] {
        assert!(said(code) != vague && said(code).contains("tmux"), "{}", said(code));
    }
}

#[test]
fn a_worktree_is_named_for_its_ticket() {
    let name = work_view::ticket_worktree;
    assert_eq!(name("wo-2", "Fix: the “flaky” reconnect"), "wo-2-fix-the-flaky-reconnect");
    assert_eq!(name("wo-2", "再接続を直す"), "wo-2");
    let long = name("wo-2", "Decide whether the pane keeps its width when the window is narrower than 1100 px");
    assert_eq!(long, "wo-2-decide-whether-the-pane-keeps-its-width-when-the-window");
    for made in [long, name("wo-2", &"x".repeat(90))] {
        assert!(made.len() <= 60, "{made}");
        farcooler_core::validate::worktree_name(&made).unwrap();
        farcooler_core::validate::branch_name(&made).unwrap();
    }
}
