//! A disk that holds one commit and one read for 30 seconds, and what everyone else is told meanwhile (ov-2162).
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use farcooler_protocol::v1::{self as pb, Scope, request, result};
use farcooler_protocol::workflow_commands::Action;
use farcooler_transport::{Client, HandshakeConfig, Peer, UnixListenerServer};
use super::*;

const HELD: Duration = Duration::from_secs(30);
const PROMPT: Duration = Duration::from_secs(1);

fn json(reply: pb::Result) -> serde_json::Value {
    let Some(result::Value::WorkflowReply(reply)) = reply.value else { panic!("no workflow reply") };
    serde_json::from_str(&reply.json).unwrap()
}

/// Lets the disk go when the test ends, whichever way: a thread still held keeps the test's runtime from ending.
struct LetGo(Arc<AtomicBool>);
impl Drop for LetGo { fn drop(&mut self) { self.0.store(false, Ordering::SeqCst); } }

/// Two workers, as the runner's connections have, over the runner's own socket. For `HELD` a write holds the store
/// as a commit does while it syncs, more requests than there are workers wait to write behind it, and a new read of
/// the workflow gets nothing off the disk.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_disk_held_for_thirty_seconds_holds_up_no_other_request() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let board = svc.store.ensure_main_workspace(repo).unwrap().id;
    // A ticket held for disk space, as they are when the disk is busy: the plan and Needs You ask the store more of it.
    let _held_build = super::super::builder_resources::tests::hold_a_build_for_disk(&board.to_string(), Some(svc.store.clone())).await;
    let engine = tempfile::tempdir().unwrap();
    let mut runtime = Runtime::create(&engine.path().join("runtime")).await.unwrap();
    runtime.exec.store = svc.store.clone();
    let (slow, reads) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicUsize::new(0)));
    let _let_go = LetGo(slow.clone());
    runtime.exec.seams.slow_read = Some({
        let (slow, reads) = (slow.clone(), reads.clone());
        Arc::new(move || {
            reads.fetch_add(1, Ordering::SeqCst);
            while slow.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_millis(5)); }
        })
    });
    let handle = runtime.command_handle(&runtime.controller()).unwrap();
    let sockets = farcooler_core::scratch::short("fc-2162-");
    let socket = sockets.path().join("s.sock");
    let server = UnixListenerServer::bind(&socket).unwrap();
    let serving = tokio::spawn({
        let (svc, watcher) = (svc.clone(), crate::watch::Watcher::new(svc.clone()));
        async move {
            server.serve(move |_| Some((HandshakeConfig { daemon_version: "t".into() },
                crate::rpc::RpcFactory::new(svc.clone(), watcher.clone(), Arc::new(tokio::sync::Notify::new()),
                    Peer { client_id: None, scope: Scope::Control })
                    .with_workflow_fixture(handle.clone()).on_threads()))).await
        }
    });
    let get = || { let mut get = super::admission_tests::request(board, &Action::Get); get.accepts.push("workflow_summary_v1".into()); get };

    let asks = || [get(), farcooler_transport::request("daemon.version"), farcooler_transport::request("worktree.list"),
        pb::Request { payload: Some(request::Payload::TaskList(pb::TaskListRequest {
            repository_id: crate::wire::id_bytes(repo), workspace_id: Some(crate::wire::id_bytes(board)), ..Default::default()
        })), ..farcooler_transport::request("task.list") },
        pb::Request { payload: Some(request::Payload::PlanGet(pb::PlanGetRequest {
            workspace_id: crate::wire::id_bytes(board), ..Default::default()
        })), ..farcooler_transport::request("plan.get") },
        pb::Request { payload: Some(request::Payload::PlanSections(pb::PlanSectionsRequest {
            workspace_id: crate::wire::id_bytes(board), ..Default::default()
        })), ..farcooler_transport::request("plan.sections") },
        farcooler_transport::request("needs_you.list")];

    // Each is asked once first: a board's first look by anyone keeps when that was, which is a write.
    let mut client = Client::connect(&socket, "phone", "0").await.unwrap();
    for ask in asks().into_iter().skip(1) { client.call(ask).await.unwrap(); }
    let known = json(client.call(get()).await.unwrap());
    assert!(known.get("age_ms").is_none(), "a new read has no age: {known}");
    assert_eq!(reads.load(Ordering::SeqCst), 1);

    slow.store(true, Ordering::SeqCst);
    let (held, holding) = tokio::sync::oneshot::channel();
    let store = svc.store.clone();
    let writer = std::thread::spawn(move || store.hold_a_write_for_tests(|| { held.send(()).unwrap(); std::thread::sleep(HELD); }));
    holding.await.unwrap();
    let since = Instant::now();
    // Each on a connection of its own, as the manager's commands are.
    let writes: Vec<_> = (0..6).map(|n| {
        let socket = socket.clone();
        tokio::spawn(async move {
            let mut client = Client::connect(&socket, "manager", "0").await.unwrap();
            let mut create = farcooler_transport::request("task.create");
            create.target_resource_id = Some(crate::wire::id_bytes(board));
            create.payload = Some(request::Payload::TaskCreate(pb::TaskCreate {
                repository_id: crate::wire::id_bytes(repo), workspace_id: Some(crate::wire::id_bytes(board)),
                title: format!("asked during the hold {n}"), ..Default::default()
            }));
            client.call(create).await.map(|_| ())
        })
    }).collect();

    let mut last_age = 0;
    while since.elapsed() < HELD - Duration::from_secs(2) {
        for ask in asks() {
            // A new connection each time, so accepting one is on the clock too.
            let (method, asked) = (ask.method.clone(), Instant::now());
            let mut client = Client::connect(&socket, "phone", "0").await.unwrap();
            let reply = client.call(ask).await.unwrap_or_else(|e| panic!("{method}: {e:?}"));
            assert!(asked.elapsed() < PROMPT, "{method} took {:?}, {:?} into the hold", asked.elapsed(), since.elapsed());
            if method == "needs_you.list" {
                let Some(result::Value::NeedsYouList(list)) = &reply.value else { panic!("no list") };
                assert!(list.items.iter().any(|i| i.question.starts_with("Waiting for disk space")), "{list:?}");
            }
            if method == "workflow.get" {
                let reply = json(reply);
                let age = reply["age_ms"].as_u64().unwrap_or_else(|| panic!("an earlier read says its age: {reply}"));
                assert!(age > last_age, "{age} after {last_age}");
                assert!(reply["as_of_ms"].as_i64().is_some());
                last_age = age;
            }
        }
        assert!(writes.iter().all(|w| !w.is_finished()), "the writes do wait");
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    assert!(last_age > 20_000, "it was asked right through the hold: {last_age}");
    assert_eq!(reads.load(Ordering::SeqCst), 2, "every ask of the hold shared one read");

    writer.join().unwrap();
    slow.store(false, Ordering::SeqCst);
    for write in writes { write.await.unwrap().unwrap(); }
    let until = Instant::now() + Duration::from_secs(10);
    while json(client.call(get()).await.unwrap()).get("age_ms").is_some() {
        assert!(Instant::now() < until, "the new read never came");
    }
    serving.abort();
}

/// The runner has read every board at its start, and nobody has asked for one yet. Then the disk stops answering, and
/// each client asks in the words it really sends: the apps' and the web's pages, the CLI's views, and none at all.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_first_ask_after_a_start_waits_for_no_disk_in_any_view() {
    use farcooler_protocol::accepts;
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    // Published, and nothing has run on it: it has no state yet.
    let board = svc.store.ensure_main_workspace(repo).unwrap().id;
    crate::test_support::publish_for_test(&svc, board);
    assert!(svc.store.workflow_workspaces().unwrap().is_empty());
    let engine = tempfile::tempdir().unwrap();
    let mut runtime = Runtime::create(&engine.path().join("runtime")).await.unwrap();
    runtime.exec.store = svc.store.clone();
    let slow = Arc::new(AtomicBool::new(false));
    let _let_go = LetGo(slow.clone());
    runtime.exec.seams.slow_read = Some({
        let slow = slow.clone();
        Arc::new(move || while slow.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_millis(5)); })
    });
    let handle = runtime.command_handle(&runtime.controller()).unwrap();
    handle.know_every_board(&svc).await;
    slow.store(true, Ordering::SeqCst);

    let factory = crate::rpc::RpcFactory::new(svc.clone(), crate::watch::Watcher::new(svc.clone()),
        Arc::new(tokio::sync::Notify::new()), Peer { client_id: None, scope: Scope::Control })
        .with_workflow_fixture(handle).on_threads();
    for wants in [&[accepts::WORKFLOW_PAGES][..], &[accepts::WORKFLOW_PLAN], &[accepts::WORKFLOW_FULL], &["workflow_summary_v1"],
        &["workflow_repin_v1"], &["workflow_full_v1", "workflow_repin_v1"], &[]]
    {
        let mut get = super::admission_tests::request(board, &Action::Get);
        get.accepts.extend(wants.iter().map(|w| w.to_string()));
        let answer = tokio::time::timeout(PROMPT, farcooler_transport::Handler::handle(&factory, get)).await
            .unwrap_or_else(|_| panic!("{wants:?} waited for the disk"));
        assert!(matches!(answer.outcome, Some(pb::response::Outcome::Result(_))), "{wants:?}: {answer:?}");
    }
}
