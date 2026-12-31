//! ov-2171: from Needs you to the landed ticket. A run waits at the owner's gate on a real commit; the item is read,
//! drawn and pressed as the app and the web do it (`needs_you` → `glacier_shell::needs` → the press's note), each
//! from its own enrolled device, and nothing else decides the gate:
//!
//! - Send back sends the run to be built again, on what the person replied;
//! - Accept is refused while the branch has a newer commit than the one shown;
//! - Accept on the commit shown before that is refused with a sentence, and the item stays;
//! - Accept on the new commit approves it, and that commit is what lands.
use std::{path::{Path, PathBuf}, sync::Arc, time::{Duration, Instant}};

use farcooler_client::{answer_refusal, glacier_shell, session::{Session, SessionError, task_note_append}};
use farcooler_daemon::{landing_templates::{self as lt, Options}, rpc::RpcFactory, service::Service, watch::Watcher,
    workflow_runtime::{CodingCi, CodingCommand, CodingConfig, CodingHarness, CodingLanding}};
use farcooler_protocol::{v1::{self as pb, Scope, request, result}, workflow_commands::{Action, Mutation, NamedTree}};
use farcooler_store::models::{Actor, NoteKind, TaskStatus};
use farcooler_transport::{Client, HandshakeConfig, Peer, UnixListenerServer};
use serde_json::{Value, json};
use uuid::Uuid;

fn git(repo: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git").current_dir(repo).args(["-c", "core.hooksPath=/dev/null", "-c", "user.name=Test",
        "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
    assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap().trim().into()
}

/// A repository, the bare one it lands in, and stand-ins for the builder and CI. Each build adds a line, so a run sent
/// back has another commit.
fn configured(dir: &Path) -> (PathBuf, CodingConfig) {
    let (repo, bare) = (dir.join("selected"), dir.join("private-remote.git"));
    for made in [&repo, &bare] { std::fs::create_dir(made).unwrap(); }
    git(&repo, &["init", "--quiet"]);
    git(&repo, &["commit", "--quiet", "--allow-empty", "-m", "base"]);
    let base = git(&repo, &["rev-parse", "HEAD"]);
    git(&repo, &["update-ref", "refs/heads/workflow-target", &base]);
    git(&bare, &["init", "--bare", "--quiet"]);
    for made in [&repo, &bare] { for key in ["maintenance.auto", "receive.autogc"] { git(made, &["config", key, "false"]); } }
    git(&repo, &["push", "--quiet", bare.to_str().unwrap(), "HEAD:refs/heads/main"]);
    let ci = dir.join("ci.py");
    std::fs::write(&ci, "import json, os, pathlib\npathlib.Path(os.environ['FARCOOLER_RECEIPT']).write_text(json.dumps(dict(binding=os.environ['FARCOOLER_OPERATION_BINDING'], repository='offline/repository', run=dict(id=73, name='ci', head_sha=os.environ['FARCOOLER_CANDIDATE'], status='completed', conclusion='success', html_url='fixture://ci/73', created_at='2026-01-01T00:00:00Z', event='push'))))\n").unwrap();
    let env = |pairs: &[(&str, &str)]| pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    let config = CodingConfig { dependency_seed: None, security_reviews: vec![], repository: repo.canonicalize().unwrap(), base,
        landing_ref: "refs/heads/workflow-target".into(), pull_request: None, checks: vec![], reviewer: None,
        landing: Some(CodingLanding { job: "landing-2171".into(), repository: bare.canonicalize().unwrap(), target: "refs/heads/main".into(),
            config_digest: farcooler_workflow::digest(&std::fs::read(bare.join("config")).unwrap()) }),
        harness: CodingHarness::Command(CodingCommand { argv: ["/bin/sh", "-c", "echo built >> result.txt && git add result.txt && git commit -q -m build"].map(String::from).into(),
            environment: env(&[("PATH", "/usr/bin:/bin"), ("GIT_AUTHOR_NAME", "Build"), ("GIT_AUTHOR_EMAIL", "b@localhost"), ("GIT_COMMITTER_NAME", "Build"), ("GIT_COMMITTER_EMAIL", "b@localhost")]),
            timeout_ms: 20_000 }),
        ci: CodingCi { repository: "offline/repository".into(), workflow: "ci".into(), event: "push".into(), unrun: None,
            command: CodingCommand { argv: vec!["/usr/bin/python3".into(), ci.to_str().unwrap().into()], environment: env(&[("PATH", "/usr/bin:/bin")]), timeout_ms: 5000 } } };
    (bare, config)
}

/// `read` until it answers, or until what it says of its wait has stayed the same for a minute: a slow machine that still
/// moves is waited for.
async fn until<T>(what: &str, mut read: impl AsyncFnMut() -> Result<T, String>) -> T {
    let (mut said, mut since) = (String::new(), Instant::now());
    loop {
        match read().await {
            Ok(found) => return found,
            Err(now) if now != said => (said, since) = (now, Instant::now()),
            Err(last) => assert!(since.elapsed() < Duration::from_secs(60), "never saw {what}; for a minute: {last}"),
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

struct Runner { service: Arc<Service>, socket: PathBuf, server: tokio::task::JoinHandle<()> }

/// The runner's own service and engine, served to `device`, the owner's, at Control as an enrolled app or browser is.
async fn serve(dir: &Path, device: &'static str) -> (Runner, Uuid) {
    farcooler_daemon::service::stub_agents_in_this_process();
    // These builds are one tiny commit: how full or busy this machine is must not hold them (ov-1693, ov-2275).
    farcooler_daemon::workflow_runtime::room_for_builds_in_this_process();
    let service = Arc::new(Service::open_in(dir.join("state")).await.unwrap());
    service.add_root(dir).await.unwrap();
    let repo = service.register_repository(&dir.join("selected")).await.unwrap();
    let workspace = service.store.ensure_main_workspace(repo.id).unwrap().id;
    service.store.bind_owner_device(device, None).unwrap();
    service.start_workflows().unwrap();
    let socket = dir.join("d.sock");
    let (listener, svc, watcher) = (UnixListenerServer::bind(&socket).unwrap(), service.clone(), Watcher::new(service.clone()));
    let server = tokio::spawn(async move {
        listener.serve(move |_| Some((HandshakeConfig { daemon_version: "ov2171".into() },
            RpcFactory::new(svc.clone(), watcher.clone(), Arc::new(tokio::sync::Notify::new()),
                Peer { client_id: Some(device.into()), scope: Scope::Control })))).await.unwrap();
    });
    (Runner { service, socket, server }, workspace)
}

type Link = Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>;
async fn engine(link: &mut Link, workspace: Uuid, action: &Action) -> Value {
    let mut req = farcooler_transport::request(action.method());
    req.target_resource_id = Some(bytes::Bytes::copy_from_slice(workspace.as_bytes()));
    req.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand { schema: 1, json: serde_json::to_string(action).unwrap() }));
    let reply = link.call(req).await.unwrap_or_else(|error| panic!("{}: {error}", action.method()));
    let Some(result::Value::WorkflowReply(reply)) = reply.value else { panic!("wrong result") };
    serde_json::from_str(&reply.json).unwrap()
}
/// One command, built from the state it is read at, again while the board moves under it.
async fn command(link: &mut Link, workspace: Uuid, build: impl Fn(&Value, Mutation) -> Action) {
    until("the engine take a command", async || {
        let got = engine(link, workspace, &Action::Get).await;
        let sequence = got["state"]["source_sequences"].as_object().into_iter().flat_map(|m| m.values()).filter_map(Value::as_u64).max().unwrap_or(0) + 1;
        let at = Mutation { id: Uuid::now_v7().to_string(), revision: got["state"]["revision"].as_u64().unwrap_or(0),
            epoch: got["state"]["epoch"].as_u64().unwrap_or(1), sequence };
        let reply = engine(link, workspace, &build(&got, at)).await;
        if reply.pointer("/receipt/result/Ok").is_some() { return Ok(()); }
        assert_eq!(reply.pointer("/receipt/result/Err"), Some(&json!("Stale")), "{reply}");
        Err("Stale".into())
    }).await
}

/// The ticket's item as Needs you draws it, if it is listed: the shared projection both clients render.
async fn item(session: &Session, ticket: Uuid) -> Option<Value> {
    let drawn = glacier_shell::needs(&session.needs_you().await.unwrap());
    drawn["changes"]["need"]["put"].as_array().unwrap().iter().find(|n| n["task"] == ticket.to_string()).cloned()
}
fn button(item: &Value, title: &str) -> Value {
    item["answers"].as_array().unwrap().iter().find(|a| a["title"] == title).unwrap_or_else(|| panic!("no {title}: {item}")).clone()
}
/// Press an answer, as `answer_decision` sends a `decide` press.
async fn press(session: &Session, answer: &Value) -> Result<Value, SessionError> {
    assert_eq!(answer["press"]["how"], "decide", "{answer}");
    let task = answer["press"]["task"].as_str().unwrap().parse().unwrap();
    session.task_note(task_note_append(task, pb::TaskNoteKind::Answer, answer["press"]["body"].as_str().unwrap())).await
}

async fn lands_from_needs_you(device: &'static str) {
    let dir = farcooler_core::scratch::short("ov2171");
    let (bare, config) = configured(dir.path());
    let (runner, workspace) = serve(dir.path(), device).await;
    let mut link: Link = Client::connect(&runner.socket, "ov2171", "1").await.unwrap();
    let session = Session::connect_local(&runner.socket).await.unwrap();
    let store = &runner.service.store;
    let ticket = store.create_task(workspace, "Add a result file", Actor::User).unwrap();

    // A workflow whose last step before landing is the owner's own word, published as the runner publishes one.
    let bundle = lt::template("ticket-push", &config, &["true".to_string()], &[lt::Extra::Person("owner".into())], &Options::default()).unwrap();
    let receipt = store.workflow_wire_write(&workspace.to_string(), "publish", "publish", farcooler_store::workflow_publication::Write::Publish {
        expected_pin: None, definition: &bundle.definition, adapter: Some(&bundle.adapter), notifications: None,
        revision: store.workflow_state(&workspace.to_string()).unwrap().map_or(0, |s| s.revision) }).unwrap();
    assert!(receipt.result.is_ok(), "{receipt:?}");
    runner.service.track_tickets(None).await;
    let key = ticket.key.clone();
    command(&mut link, workspace, |got, mutation| {
        let item = &got["state"]["items"][&key];
        Action::Start { never_land: false, mutation, item: key.clone(), run: item["run"].as_str().unwrap().into(), pin: item["pin"].as_str().unwrap().into(),
            start_pin: got["configuration"]["pin"].as_str().unwrap().into(), models: Default::default(), with: vec![],
            worktree: Some(NamedTree { name: "result-file".into(), branch: "result-file".into(), adopt: false }) }
    }).await;

    let candidate = || store.workflow_state(&workspace.to_string()).unwrap().unwrap().items[&key].candidate.clone().unwrap();
    let waits = async |beyond: &str| until("the item in Needs you", async || {
        let state = store.workflow_state(&workspace.to_string()).unwrap().unwrap();
        match item(&session, ticket.id).await {
            Some(item) if candidate() != beyond => Ok(item),
            other => {
                let run = &state.items[&key];
                Err(format!("{other:?}, {:?} {:?}, step {} ({:?}) waiting for {:?} after {:?}", run.phase, run.failed_reason(), run.stage, run.start_wait(), run.pending, run.last_evidence))
            }
        }
    }).await;
    let first = waits("").await;
    let built = candidate();
    assert!(first["title"].as_str().unwrap().contains(&built[..12]), "the item names the commit it asks about: {first}");

    // Words are a reply, whatever they say: the run and its item stay.
    session.task_note(task_note_append(ticket.id, pb::TaskNoteKind::Answer, "Say why in the file, please.")).await.unwrap();
    assert!(item(&session, ticket.id).await.is_some(), "a reply left the run waiting and took its item away");

    // Someone commits on the ticket's branch: Accept would land the run's commit without it, so it is refused, as the
    // review offers no Approve then.
    let tree = PathBuf::from(store.workflow_state(&workspace.to_string()).unwrap().unwrap().items[&key].tree.clone().unwrap().path);
    git(&tree, &["commit", "--quiet", "--allow-empty", "-m", "by hand"]);
    let refused = press(&session, &button(&first, "Accept")).await.expect_err("the branch has a newer commit");
    assert!(matches!(&refused, SessionError::Refused { what, .. } if what == "gate_branch_moved"), "{refused:?}");
    assert!(item(&session, ticket.id).await.is_some());

    press(&session, &button(&first, "Send back")).await.expect("Send back sends it back");
    let second = waits(&built).await;
    let rebuilt = candidate();
    let said = store.notes_for(ticket.id, None).unwrap();
    assert!(said.iter().any(|n| n.kind == NoteKind::Finding && n.body.contains("Say why in the file, please.")), "the reply is why: {said:#?}");

    // The first screen's Accept, still showing on another device: refused with a sentence, and nothing moves.
    let refused = press(&session, &button(&first, "Accept")).await.expect_err("the commit it was for is not the one waiting");
    let SessionError::Refused { what, .. } = &refused else { panic!("{refused:?}") };
    assert_eq!(what, "gate_newer_commit");
    let sentence = answer_refusal::sentence(&answer_refusal::Failure { word: "refused".into(), what: Some(what.clone()), ..Default::default() });
    assert!(sentence.starts_with("There's a newer commit"), "{sentence}");
    assert!(item(&session, ticket.id).await.is_some(), "an answer that did nothing left the item");
    assert_eq!(store.get_task(ticket.id).unwrap().status, TaskStatus::NeedsDecision);

    press(&session, &button(&second, "Accept")).await.expect("Accept approves it");
    let left = item(&session, ticket.id).await;
    // Approved, it waits to be queued: a card in review, as one approved on the review page is, asking nothing.
    assert!(left.as_ref().is_none_or(|i| i["answers"] == serde_json::json!([])), "the gate is passed, so nothing asks the owner: {left:#?}");
    let phase = |wanted: &'static str| { let key = key.clone(); async move |link: &mut Link| {
        until(wanted, async || {
            let got = engine(link, workspace, &Action::Get).await;
            let at = &got["state"]["items"][&key];
            if at["phase"] == wanted || (wanted == "Done" && at.is_null()) { Ok(()) } else { Err(format!("{} {}", at["phase"], at["reason"])) }
        }).await
    } };
    phase("WaitingJoin")(&mut link).await;
    command(&mut link, workspace, |got, mutation| {
        let item = &got["state"]["items"][&key];
        Action::Queue { mutation, item: key.clone(), run: item["run"].as_str().unwrap().into(), pin: item["pin"].as_str().unwrap().into() }
    }).await;
    phase("Done")(&mut link).await;
    until("the ticket done", async || match store.get_task(ticket.id).unwrap().status { TaskStatus::Done => Ok(()), other => Err(format!("{other:?}")) }).await;
    // Landing copies the accepted commit onto main, so it is the same work and not the same commit.
    let selected = dir.path().join("selected");
    let work = |repo: &Path, at: &str| git(repo, &["rev-parse", &format!("{at}^{{tree}}")]);
    assert_eq!(work(&bare, "refs/heads/main"), work(&selected, &rebuilt), "what landed is what was accepted");

    drop((link, session));
    runner.server.abort();
    let _ = runner.server.await;
    runner.service.stop_workflows().await.unwrap();
    farcooler_tmux::reap_server(runner.service.tmux.socket());
}

#[tokio::test]
async fn a_ticket_lands_from_the_apps_needs_you() { lands_from_needs_you("iphone").await }

#[tokio::test]
async fn a_ticket_lands_from_the_webs_needs_you() { lands_from_needs_you("browser").await }
