//! `terminal.create` for a task, through the daemon's own handler: see
//! `rpc.rs`, where this module is declared.

use farcooler_protocol::v1::{Request, Scope, TerminalCreate, response};
use farcooler_transport::Handler;

use super::*;
use crate::service::test_agent;
use farcooler_store::models;

async fn a_handler() -> (crate::test_support::ScratchDir, Arc<Service>, RpcFactory, models::Worktree) {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    crate::reconcile::repository(&svc, repo).await.unwrap();
    let ws = svc.store.list_worktrees_for_repository(repo).unwrap().into_iter().next().expect("the main checkout");
    let factory = RpcFactory::new(
        svc.clone(),
        crate::watch::Watcher::new(svc.clone()),
        Arc::new(tokio::sync::Notify::new()),
        Peer { client_id: None, scope: Scope::HostAdmin },
    );
    (dir, svc, factory, ws)
}

fn create(ws: Uuid, preset: &str, key: Option<&str>, join: bool) -> Request {
    Request {
        method: "terminal.create".into(),
        target_resource_id: Some(crate::wire::id_bytes(ws)),
        required_capabilities: vec![farcooler_protocol::capability::TERMINAL_TASK.into()],
        payload: Some(request::Payload::TerminalCreate(TerminalCreate {
            title: "worker".into(),
            command_preset: preset.into(),
            join_active_group: join,
            prompt: None,
            task_key: key.map(str::to_string),
            agent: None,
        })),
        ..Default::default()
    }
}

async fn terminal(factory: &RpcFactory, req: Request) -> farcooler_protocol::v1::Terminal {
    match factory.handle(req).await.outcome {
        Some(response::Outcome::Result(r)) => match r.value {
            Some(result::Value::Terminal(t)) => t,
            other => panic!("not a terminal: {other:?}"),
        },
        other => panic!("refused: {other:?}"),
    }
}

/// `#{window_id} #{pane_start_command}` for every pane on the fixture's server.
async fn panes(svc: &Service) -> Vec<String> {
    let out = svc
        .tmux
        .run(&["list-panes", "-a", "-F", "#{window_id} #{pane_start_command}"])
        .await
        .expect("tmux answered");
    out.stdout.lines().map(str::to_string).collect()
}

#[tokio::test]
async fn a_terminal_for_a_task_on_its_own_board_exports_the_key() {
    let (_dir, svc, factory, ws) = a_handler().await;
    let main = svc.store.ensure_main_workspace(ws.repository_id).unwrap();
    let task = svc.store.create_task(main.id, "the work", models::Actor::User).unwrap();

    let made = terminal(&factory, create(ws.id, "claude", Some(&task.key), false)).await;
    assert_eq!(made.task_id.as_deref(), Some(task.id.as_bytes().as_slice()), "the terminal says which task");
    let started = svc.store.notes_for(task.id, Some(models::NoteKind::Worker)).unwrap();
    assert_eq!(started.iter().map(|n| n.body.as_str()).collect::<Vec<_>>(), ["Claude Code started."], "and the task which agent");
    assert_eq!(started[0].actor, models::Actor::Runner);

    let panes = panes(&svc).await;
    assert!(panes.iter().all(|p| p.contains(test_agent::MARKER)), "the stub: {panes:?}");
    assert!(
        panes.iter().any(|c| c.contains(&format!("FARCOOLER_TASK={}", task.key))),
        "the pane names its task: {panes:?}"
    );
}

/// `join_active_group` makes the pane by splitting the focused one: the
/// other of the two first launches, and the one `prefix %` takes.
#[tokio::test]
async fn a_terminal_split_into_the_layout_for_a_task_exports_the_key() {
    let (_dir, svc, factory, ws) = a_handler().await;
    let main = svc.store.ensure_main_workspace(ws.repository_id).unwrap();
    let task = svc.store.create_task(main.id, "the work", models::Actor::User).unwrap();
    // A layout to join: one ordinary pane first.
    terminal(&factory, create(ws.id, "shell", None, false)).await;

    terminal(&factory, create(ws.id, "claude", Some(&task.key), true)).await;

    let panes = panes(&svc).await;
    assert_eq!(panes.len(), 2, "{panes:?}");
    let window = |line: &str| line.split_whitespace().next().unwrap_or_default().to_string();
    assert_eq!(window(&panes[0]), window(&panes[1]), "a split, in the same window: {panes:?}");
    assert!(
        panes.iter().any(|c| c.contains(&format!("FARCOOLER_TASK={}", task.key))
            && c.contains(test_agent::MARKER)),
        "the split pane names its task, and runs the stub: {panes:?}"
    );
    assert_eq!(svc.store.notes_for(task.id, Some(models::NoteKind::Worker)).unwrap().len(), 1, "a split is recorded too");
}

/// A CLI from before ov-2003 sends `agent` from `agent dispatch`. It's refused before anything is
/// made, in a word that CLI prints a `workflow start` line for, rather than opened without its role.
#[tokio::test]
async fn a_terminal_asked_for_as_an_agent_is_refused_and_nothing_is_made() {
    let (_dir, svc, factory, ws) = a_handler().await;
    let main = svc.store.ensure_main_workspace(ws.repository_id).unwrap();
    let task = svc.store.create_task(main.id, "the work", models::Actor::User).unwrap();
    // A layout it could have split into.
    terminal(&factory, create(ws.id, "shell", None, false)).await;
    let before = (panes(&svc).await, svc.store.list_terminals_for_worktree(ws.id).unwrap().len());

    let mut req = create(ws.id, "claude", Some(&task.key), true);
    let Some(request::Payload::TerminalCreate(p)) = &mut req.payload else { unreachable!() };
    p.agent = Some(Default::default());

    let Some(response::Outcome::Error(e)) = factory.handle(req).await.outcome else { panic!("opened") };
    assert_eq!(e.what, "engine_dispatch");
    let said = farcooler_core::error::sentence(&e.what).expect("a sentence");
    assert!(said.contains("`farcooler workflow start`") && !said.contains('\n'), "{said}");
    assert_eq!((panes(&svc).await, svc.store.list_terminals_for_worktree(ws.id).unwrap().len()), before);
    assert!(svc.store.agents(main.id, true).unwrap().is_empty(), "no agent record");
}

/// A client is told that a board's workflow starts its agents, so it offers no start that `terminal.create` would
/// refuse (ov-2033, `by_hand`).
#[tokio::test]
async fn a_workspace_says_whether_its_workflow_starts_its_agents() {
    let (_dir, svc, _factory, ws) = a_handler().await;
    let main = svc.store.ensure_main_workspace(ws.repository_id).unwrap();
    let says = || crate::workspace_ops::list(&svc, None, Scope::Control).unwrap().items[0].workflow_starts_agents;
    assert_eq!(says(), Some(false));
    crate::test_support::publish_for_test(&svc, main.id);
    assert_eq!(says(), Some(true));
}
