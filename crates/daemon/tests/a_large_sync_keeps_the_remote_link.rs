//! ov-1162: a board read must not turn a working remote runner into a reconnect loop.
use std::time::{Duration, Instant};
use farcooler_daemon::service::Service;
use farcooler_protocol::{v1::{self as pb, request, result, Scope}, workflow_commands::Action};
use farcooler_store::models::Actor;
use farcooler_transport::{ClientError, request as rpc};
use farcooler_workflow::{Archived, Command, Definition, Grant, Grouping, Input, Phase, Progression, RunRecord, State, step};
use uuid::Uuid;

mod common;

/// A real daemon and its real stdio relay, with no sshd/account files involved.
/// The 750 KiB state is larger than the reported 695 KB workflow reply. A board
/// with 1,200 descriptions independently crosses the 1 MiB envelope ceiling.
#[tokio::test]
async fn a_large_first_sync_does_not_disconnect_the_control_session() {
    exercise(750 * 1024, 0).await;
}

/// Clearing the archive alone cannot fit this older app's Plan read.
#[tokio::test]
async fn released_app_plan_loads_when_live_items_exceed_the_frame() {
    exercise(1200 * 1024, 0).await;
}

#[tokio::test]
async fn released_app_plan_loads_when_workflow_metadata_exceeds_the_frame() {
    exercise(8 * 1024, 1200 * 1024).await;
}

#[tokio::test]
async fn engine_and_plan_read_every_live_run_when_the_snapshot_exceeds_the_frame() {
    let dir = tempfile::Builder::new().prefix("fc1417").tempdir_in("/tmp").unwrap();
    let service = Service::open_in(dir.path().to_path_buf()).await.unwrap();
    let root = service.store.create_repository_root(service.host_id, "/fixture", 0).unwrap();
    let repo = service.store.create_repository(service.host_id, root.id, "fixture", "/fixture/.git", "").unwrap();
    let workspace = service.store.ensure_main_workspace(repo.id).unwrap().id;
    let state = large_state(workspace, 1200 * 1024);
    assert!(serde_json::to_vec(&state.items).unwrap().len() > farcooler_protocol::MAX_CONTROL_ENVELOPE_BYTES);
    seed_state(&service, &state);
    let (last_item, last_run) = state.items.last_key_value().unwrap();
    let receipts = dir.path().join("workflow/receipts");
    std::fs::create_dir_all(&receipts).unwrap();
    let stop = farcooler_workflow::digest(&(workspace.to_string(), last_item));
    std::fs::write(receipts.join(format!("{stop}.tree-stop.json")),
        serde_json::json!({"run": last_run.run, "text": "The tree changed."}).to_string()).unwrap();
    drop(service);
    let _daemon = common::listening_daemon(dir.path()).await;
    let session = farcooler_client::session::Session::connect_local(&dir.path().join("farcoolerd.sock")).await.unwrap();

    let engine = session.workflow_snapshot(workspace, farcooler_client::workflow_presentation::Style::Apple).await;
    let plan = session.plan_with_workflow(workspace).await.unwrap();
    let runs = plan["workflow"]["runs"].as_array().unwrap();
    let actual: std::collections::BTreeSet<_> = runs.iter().map(|run| run["item"].as_str().unwrap()).collect();
    let engine = engine.expect("Engine should assemble the paged snapshot");
    assert_eq!(engine.state.items, state.items);
    assert_eq!((runs.len(), actual.len()), (state.items.len(), state.items.len()),
        "Plan must show every live run once");
    assert!(state.items.keys().all(|item| actual.contains(item.as_str())));
    let last = runs.iter().find(|run| run["item"].as_str() == Some(last_item)).unwrap();
    assert_eq!(last["page"]["reason"], "The tree changed.");
}

fn seed_state(service: &Service, state: &State) {
    let json = serde_json::to_string(state).unwrap();
    farcooler_store::testing::exec_for_tests(&service.store, &format!(
        "INSERT INTO workflow_states(workspace, revision, epoch, state) VALUES('{}', {}, 1, '{}')",
        state.workspace, state.revision, json.replace('\'', "''")));
}

#[tokio::test]
async fn plan_keeps_a_live_run_with_more_than_a_frame_of_restart_history() {
    let dir = tempfile::Builder::new().prefix("fc1417").tempdir_in("/tmp").unwrap();
    let service = Service::open_in(dir.path().to_path_buf()).await.unwrap();
    let root = service.store.create_repository_root(service.host_id, "/fixture", 0).unwrap();
    let repo = service.store.create_repository(service.host_id, root.id, "fixture", "/fixture/.git", "").unwrap();
    let workspace = service.store.ensure_main_workspace(repo.id).unwrap().id;
    let mut state = large_state(workspace, 0);
    state.archive.clear();
    let item = state.items.get_mut("seed").unwrap();
    item.history = (0..1500).map(|n| RunRecord {
        phase: Phase::Failed,
        run: format!("prior-{n}"),
        stop_run: None,
        pin: item.pin.clone(),
        fence: n,
        candidate: None,
        tree: None,
        models: Default::default(),
        reason: Some("The build did not pass. ".repeat(32)),
        rework_history: Vec::new(),
        sent_back: Vec::new(),
        back_edges: Default::default(),
    }).collect();
    assert!(serde_json::to_vec(&item.history).unwrap().len() > farcooler_protocol::MAX_CONTROL_ENVELOPE_BYTES);
    let current_run = item.run.clone();
    seed_state(&service, &state);
    drop(service);
    let _daemon = common::listening_daemon(dir.path()).await;
    let socket = dir.path().join("farcoolerd.sock");
    let session = farcooler_client::session::Session::connect_local(&socket).await.unwrap();

    let paged = session.plan_with_workflow(workspace).await;
    let mut legacy = farcooler_transport::Client::connect(&socket, "released-plan", "1").await.unwrap();
    let mut get = farcooler_client::plan_json::workflow_request(workspace);
    get.accepts.clear();
    let board = session.plan(workspace).await.unwrap();
    let unmarked = farcooler_client::plan_json::with_workflow(&board, workspace, Some(async {
        Ok(legacy.call(get).await?.value.unwrap())
    })).await;
    let visible_runs = |plan: serde_json::Value| {
        plan["workflow"]["runs"].as_array().unwrap().iter()
            .map(|run| (run["item"].clone(), run["run"].clone(), run["phase"].clone()))
            .collect::<Vec<_>>()
    };
    let expected = vec![(
        serde_json::json!("seed"),
        serde_json::Value::String(current_run),
        serde_json::json!("WaitingApproval"),
    )];
    assert_eq!(
        (
            paged.map(visible_runs).map_err(|e| e.to_string()),
            unmarked.map(visible_runs).map_err(|e| e.to_string()),
        ),
        (Ok(expected.clone()), Ok(expected)),
    );
}

async fn exercise(item_bytes: usize, metadata_bytes: usize) {
    let dir = tempfile::Builder::new().prefix("fc1162").tempdir_in("/tmp").unwrap();
    let service = Service::open_in(dir.path().to_path_buf()).await.unwrap();
    let root = service.store.create_repository_root(service.host_id, "/fixture", 0).unwrap();
    let repo = service.store.create_repository(service.host_id, root.id, "fixture", "/fixture/.git", "").unwrap();
    let workspace = service.store.ensure_main_workspace(repo.id).unwrap().id;
    let mut state = large_state(workspace, item_bytes);
    let cap = farcooler_protocol::MAX_CONTROL_ENVELOPE_BYTES;
    if item_bytes > cap {
        let mut tracker = state.items["seed"].clone();
        tracker.definition = Definition::ticket();
        tracker.pin = tracker.definition.pin();
        for n in 0..50 {
            let id = format!("tracker-{n}");
            tracker.run = id.clone();
            tracker.resource = id.clone();
            state.items.insert(id, tracker.clone());
        }
    }
    state.source_sequences.insert("wire:owner".into(), 42);
    if metadata_bytes > 0 {
        state.source_sequences.extend((0..metadata_bytes / 100)
            .map(|n| (format!("old-source-{n}-{}", "x".repeat(100)), 1)));
        state.seen.extend(state.source_sequences.keys().cloned());
    }
    assert_eq!(serde_json::to_vec(&state.items).unwrap().len() > cap, item_bytes > cap);
    assert_eq!(serde_json::to_vec(&state.source_sequences).unwrap().len() > cap, metadata_bytes > cap);
    let mut without_archive = state.clone();
    without_archive.archive.clear();
    let workflow_oversized = serde_json::to_vec(&without_archive).unwrap().len() > cap;
    assert_eq!(workflow_oversized, item_bytes > cap || metadata_bytes > cap);
    // Fixture-only seed, before the daemon opens the database. The state is a
    // collection of approval-waiting runs, with repeated definitions as on the
    // reported runner; nothing can launch an effect or touch a real repository.
    seed_state(&service, &state);
    for i in 0..1200 {
        let task = service.store.create_task(workspace, &format!("ticket {i}"), Actor::User).unwrap();
        farcooler_store::testing::exec_for_tests(&service.store, &format!(
            "UPDATE tasks SET intent = '{}' WHERE id = X'{}'", "x".repeat(1024),
            task.id.simple()));
    }
    drop(service);
    let _daemon = common::listening_daemon(dir.path()).await;
    let began = Instant::now();
    let (_relay, mut client) = tokio::time::timeout(Duration::from_secs(5),
        common::spawn_with(dir.path(), &["--scope", "control"])).await.expect("stdio hello within five seconds");
    assert_eq!(client.server_hello().granted_scope, Scope::Control as i32);
    let mut plan = rpc("plan.get");
    plan.payload = Some(request::Payload::PlanGet(pb::PlanGetRequest {
        workspace_id: workspace.as_bytes().to_vec().into(), ..Default::default()
    }));
    let result::Value::Plan(plan) = client.call(plan).await.unwrap().value.unwrap() else {
        panic!("wrong legacy Plan reply");
    };
    let mut get = rpc("workflow.get");
    get.target_resource_id = Some(workspace.as_bytes().to_vec().into());
    get.required_capabilities.push(farcooler_protocol::capability::WORKFLOW_COMMANDS.into());
    get.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand {
        schema: 1, json: serde_json::to_string(&Action::Get).unwrap(),
    }));
    let read_workflow = async {
        let reply = client.call(get.clone()).await?.value.unwrap();
        let result::Value::WorkflowReply(workflow) = &reply else { panic!("wrong reply") };
        let value: serde_json::Value = serde_json::from_str(&workflow.json).unwrap();
        if workflow_oversized {
            let view: State = serde_json::from_value(value["state"].clone()).unwrap();
            assert_eq!(view.revision, state.revision);
            assert!(view.archive.is_empty());
            assert_eq!(view.source_sequences.get("wire:owner"), Some(&42));
            let omitted = value["items_omitted"].as_u64().unwrap_or_default() as usize;
            assert_eq!(view.items.len() + omitted, state.items.len());
            if metadata_bytes > cap {
                assert!(view.seen.is_empty());
                assert_eq!(view.source_sequences.len(), 1);
                assert_eq!(view.items, state.items);
            } else {
                assert!(view.items.len() < state.items.len());
            }
        } else {
            let view: State = serde_json::from_value(value["state"].clone()).unwrap();
            assert_eq!(view.items, state.items, "complete live workflow state");
            assert_eq!(view.source_sequences, state.source_sequences);
            assert_eq!(view.archive.len() + value["archive_omitted"].as_u64().unwrap() as usize, state.archive.len());
            assert!(value["publication_history"].is_array());
        }
        Ok(reply)
    };
    let legacy = tokio::time::timeout(
        Duration::from_secs(5), farcooler_client::plan_json::with_workflow(&plan, workspace, Some(read_workflow)),
    ).await.unwrap().expect("released app Plan load");
    assert!(!legacy["workflow"]["runs"].as_array().unwrap().is_empty());
    get.accepts.push(farcooler_protocol::accepts::WORKFLOW_PLAN.into());
    let result::Value::WorkflowReply(reply) = client.call(get).await.expect("marked Plan workflow read").value.unwrap() else {
        panic!("wrong Plan workflow reply");
    };
    let value: serde_json::Value = serde_json::from_str(&reply.json).unwrap();
    let plan_state: State = serde_json::from_value(value["state"].clone()).unwrap();
    assert_eq!(plan_state.revision, state.revision);
    assert!(!plan_state.items.is_empty());
    assert!(plan_state.archive.is_empty());
    assert!(plan_state.grouping.is_none());
    assert!(value["context"]["binding"].is_string());

    let mut board = rpc("task.list");
    board.payload = Some(request::Payload::TaskList(pb::TaskListRequest {
        repository_id: repo.id.as_bytes().to_vec().into(), workspace_id: Some(workspace.as_bytes().to_vec().into()),
        ..Default::default()
    }));
    oversized(tokio::time::timeout(Duration::from_secs(5), client.call(board)).await.unwrap());
    // Same link after both reads, not a replacement connection that hides a drop.
    for method in ["worktree.list", "terminal.list", "host.get", "workspace.list", "daemon.version"] {
        tokio::time::timeout(Duration::from_secs(5).saturating_sub(began.elapsed()), client.call(rpc(method)))
            .await.expect("first sync exceeded five seconds")
            .unwrap_or_else(|e| panic!("{method} after first sync: {e}"));
    }
    eprintln!("stdio control connected and answering after large sync: {:?}", began.elapsed());
    assert!(began.elapsed() < Duration::from_secs(5));
    let log = std::fs::read_to_string(dir.path().join("logs/farcoolerd.log")).unwrap();
    let warnings: Vec<_> = log.lines().filter(|line| line.contains("response exceeds frame cap")).collect();
    assert_eq!(warnings.len(), 1);
    for warning in warnings { eprintln!("{warning}"); }
}

fn oversized(answer: Result<pb::Result, ClientError>) {
    match answer {
        Err(ClientError::Daemon { code, retryable, what, .. }) => {
            assert_eq!(code, pb::ErrorCode::OperationFailed as i32);
            assert!(!retryable);
            assert_eq!(what, "response_too_large");
        }
        Ok(_) => panic!("oversized sync succeeded with an incomplete reply"),
        Err(error) => panic!("oversized sync must refuse only its read, keeping the link: {error}"),
    }
}

fn large_state(workspace: Uuid, bytes: usize) -> State {
    let mut definition = Definition::coding();
    definition.stages[0].progression = Progression::AwaitApproval { principal: "owner".into() };
    let empty = State::empty(workspace.to_string(), 1);
    let input = Input { schema: 1, id: "seed".into(), workspace: workspace.to_string(), expected_revision: 0,
        epoch: 1, source: "controller".into(), source_sequence: 1, now_ms: 1, grant: Grant::Controller,
        landing_holds: Default::default(), busy_resources: Default::default(), command: Command::Enqueue { item: "seed".into(), definition,
            policy_pin: "policy".into(), resource: "seed".into(), dependencies: Default::default(), initial_candidate: None } };
    let mut state = step(&empty, &input).unwrap().state;
    let template = state.items["seed"].clone();
    state.grouping = Some(Grouping { definition: template.definition.clone(), policy_pin: "policy".into() });
    state.archive.insert("finished".into(), Archived {
        start_load: None, closed: None, phase: Phase::Done, candidate: None, group: None, last_run: None, history: vec![],
    });
    let mut encoded = serde_json::to_vec(&state).unwrap().len();
    while encoded < bytes {
        let name = format!("item-{}", state.items.len());
        let mut item = template.clone();
        item.run = name.clone();
        item.resource = name.clone();
        encoded += serde_json::to_vec(&name).unwrap().len() + serde_json::to_vec(&item).unwrap().len() + 2;
        state.items.insert(name, item);
    }
    assert!(serde_json::to_vec(&state).unwrap().len() >= bytes);
    state
}
