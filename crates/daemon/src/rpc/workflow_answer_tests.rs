//! `workflow.answer` over the wire: the answer is typed into the running engine agent's own pane (ov-1580, ov-1858).
use std::sync::Arc;
use std::time::{Duration, Instant};

use farcooler_protocol::v1::{request, response, result, Request, Scope, WorkflowCommand};
use farcooler_tmux::TmuxServer;
use farcooler_transport::{Handler, Peer};
use uuid::Uuid;

use crate::rpc::RpcFactory;

/// The private server of one engine agent, ended with the test.
struct Server(TmuxServer);
impl Drop for Server {
    fn drop(&mut self) { farcooler_tmux::reap_server(self.0.socket()); }
}

#[tokio::test]
async fn an_answer_is_typed_into_the_items_running_agent() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let dir = farcooler_core::scratch::dir("workflow-answer");
    let (question, got) = (dir.join("question"), dir.join("got"));
    std::fs::write(&question, crate::engine_question::tests::TALL).unwrap();
    let terminal = Uuid::now_v7();
    let server = Server(TmuxServer::in_dir(&format!("test-{}", terminal.simple()), terminal, &dir));
    // It draws its question once the pane has the size the question was captured at, and keeps the keys it is sent:
    // two arrows and Enter.
    let script = format!("stty raw -echo; while [ ! -e '{0}/drawn' ]; do sleep 0.05; done; sed 's/$/\\r/' '{1}'; head -c 7 > '{2}'; sleep 600",
        dir.display(), question.display(), got.display());
    std::fs::write(dir.join("agent.sh"), script).unwrap();
    let window = server.0.create_terminal_window(terminal, terminal, "agent", "/", &format!("sh '{}/agent.sh'", dir.display()))
        .await.unwrap();
    server.0.resize_window(&window.window_id, 100, 40).await.unwrap();
    std::fs::write(dir.join("drawn"), "").unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    while !server.0.capture_screen(&window.pane_id).await.unwrap_or_default().contains("Enter to select") {
        assert!(Instant::now() < deadline, "the question never showed");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let pane = server.0.list_tagged_panes().await.unwrap().remove(0);
    let _listed = crate::watch_view::publish(&workspace.to_string(), "ov-asks", server.0.clone(), pane);

    let rpc = RpcFactory::new(svc.clone(), crate::watch::Watcher::new(svc.clone()), Arc::new(tokio::sync::Notify::new()),
        Peer { client_id: None, scope: Scope::HostAdmin });
    let ask = |item: &str| Request { method: "workflow.answer".into(), target_resource_id: Some(crate::wire::id_bytes(workspace)),
        payload: Some(request::Payload::WorkflowCommand(WorkflowCommand { schema: 1,
            json: serde_json::json!({ "item": item, "answer": "3" }).to_string() })), ..Default::default() };

    let nobody = rpc.handle(ask("ov-idle")).await;
    assert!(matches!(nobody.outcome, Some(response::Outcome::Error(_))), "an item with no agent running: {nobody:?}");
    let reply = rpc.handle(ask("ov-asks")).await;
    let Some(response::Outcome::Result(said)) = &reply.outcome else { panic!("{reply:?}") };
    let Some(result::Value::WorkflowReply(said)) = &said.value else { panic!("{reply:?}") };
    assert_eq!(serde_json::from_str::<serde_json::Value>(&said.json).unwrap(),
        serde_json::json!({ "item": "ov-asks", "answered": "Leave it for now" }));
    let keys = loop {
        let keys = std::fs::read(&got).unwrap_or_default();
        if keys.len() >= 7 || Instant::now() > deadline { break keys; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert_eq!(keys, b"\x1b[B\x1b[B\r");
}
