//! What an orchestrator says is kept for its workspace's chat row as the
//! watcher announces it (ov-2245). Another pane's words aren't.

use farcooler_core::session_log::TurnEvent;
use farcooler_protocol::v1::AgentActivity;

use super::{Observed, Watcher};

#[tokio::test]
async fn an_announced_orchestrators_words_are_its_workspaces() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    crate::reconcile::repository(&svc, repo).await.unwrap();
    let worktree = svc.store.list_worktrees_for_repository(repo).unwrap().remove(0);
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let orchestrator = svc.start_orchestrator(workspace, "claude", false, None).await.expect("an orchestrator");
    let agent = svc.create_terminal(worktree.id, "Agent 2", "claude").await.expect("an agent");
    let watcher = Watcher::new(svc.clone());

    let saying = |text: &str| {
        let mut observed = Observed::begin(AgentActivity::Working, 0);
        observed.saw_events(&[TurnEvent::Said { text: text.to_string(), conclusion: true }]);
        observed
    };
    watcher.announce(agent.id, saying("An agent's own."), None).await;
    assert_eq!(svc.store.chat_words(workspace).unwrap(), None);
    watcher.announce(orchestrator.id, saying("The plan is ready."), None).await;
    let (line, at) = svc.store.chat_words(workspace).unwrap().expect("kept");
    assert_eq!(line, "The plan is ready.");
    // Said again, its time stands; new words move it.
    watcher.announce(orchestrator.id, saying("The plan is ready."), None).await;
    assert_eq!(svc.store.chat_words(workspace).unwrap(), Some(("The plan is ready.".into(), at)));
    watcher.announce(orchestrator.id, saying("Landing it."), None).await;
    assert!(svc.store.chat_words(workspace).unwrap().unwrap().1 > at);
}
