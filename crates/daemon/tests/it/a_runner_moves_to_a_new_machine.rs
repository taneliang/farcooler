//! ov-1679: a runner's state moves to a new root and home, and the moved runner works.
//!
//! The old runner has a board with a card, a workspace charter, a published coding workflow, a managed worktree and
//! a run waiting on a person's review (ov-1700). It stops; its runtime directory and home are copied to new paths, as a move to another machine would; `runner
//! move` rewrites the copy. The moved runner then starts, reads its board and charter, resumes the waiting run in its
//! moved worktree once the review passes, and runs a new ticket through the engine to its landing repository at the
//! new path. The old runner's files are never written.
//!
//! The move refuses while the engine holds the copy, while a daemon holds its lock, and while a run is queued.
use std::{path::{Path, PathBuf}, sync::Arc};

use farcooler_daemon::landing_templates::{self as lt, Options};
use farcooler_daemon::runner_move::{MoveRequest, move_state};
use farcooler_daemon::{rpc::RpcFactory, service::Service, watch::Watcher,
    workflow_runtime::{CodingCi, CodingCommand, CodingConfig, CodingHarness, CodingLanding}};
use farcooler_protocol::{v1::{request, result, self as pb}, workflow_commands::{Action, Mutation, NamedTree}};
use farcooler_daemon_contracts::start_hold::{self, StartHold};
use farcooler_store::runner_move::Prefixes;
use farcooler_transport::{Client, HandshakeConfig, UnixListenerServer};
use uuid::Uuid;
use crate::common;

type Link = Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>;

async fn git(repo: &Path, args: &[&str]) -> String {
    let out = tokio::process::Command::new("git").current_dir(repo).args(["-c", "core.hooksPath=/dev/null"]).args(args).output().await.unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap().trim().into()
}

/// A checkout, a bare landing repository and a CI stand-in in `home`, and the coding configuration naming them.
async fn configured(home: &Path) -> CodingConfig {
    let repo = home.join("selected");
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "--quiet"]).await;
    git(&repo, &["-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "base"]).await;
    let base = git(&repo, &["rev-parse", "HEAD"]).await;
    git(&repo, &["update-ref", "refs/heads/workflow-target", &base]).await;
    let bare = home.join("landing.git");
    std::fs::create_dir(&bare).unwrap();
    git(&bare, &["init", "--bare", "--quiet"]).await;
    git(&repo, &["push", "--quiet", bare.to_str().unwrap(), "HEAD:refs/heads/main"]).await;
    let landing = CodingLanding { job: "landing-1679".into(), repository: bare.canonicalize().unwrap(), target: "refs/heads/main".into(),
        config_digest: farcooler_workflow::digest(&std::fs::read(bare.join("config")).unwrap()) };
    // CI that reports every commit green. It lives in the home, so the move has to carry its path too.
    let script = home.join("ci.py");
    std::fs::write(&script, "import json, os, pathlib\ncandidate = os.environ['FARCOOLER_CANDIDATE']\npathlib.Path(os.environ['FARCOOLER_RECEIPT']).write_text(json.dumps(dict(binding=os.environ['FARCOOLER_OPERATION_BINDING'], repository='offline/repository', run=dict(id=73, name='ci', head_sha=candidate, status='completed', conclusion='success', html_url='fixture://ci/73', created_at='2026-01-01T00:00:00Z', event='push'))))\n").unwrap();
    let green_ci = CodingCommand { argv: vec!["/usr/bin/env".into(), "python3".into(), script.canonicalize().unwrap().to_string_lossy().into_owned()],
        environment: [("PATH".to_string(), "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin".to_string())].into(), timeout_ms: 5000 };
    let build = CodingCommand { argv: vec!["/bin/sh".into(), "-c".into(), // It fails while `fail-the-build` is in the home, and the move carries that path with the rest.
            format!("test ! -e '{}' && git rev-parse --abbrev-ref HEAD > result.txt && git add result.txt && git commit -q -m build",
                home.canonicalize().unwrap().join("fail-the-build").display())],
        environment: ["PATH=/usr/bin:/bin", "GIT_AUTHOR_NAME=Build", "GIT_AUTHOR_EMAIL=b@localhost", "GIT_COMMITTER_NAME=Build", "GIT_COMMITTER_EMAIL=b@localhost"]
            .iter().map(|kv| { let (k, v) = kv.split_once('=').unwrap(); (k.to_string(), v.to_string()) }).collect(), timeout_ms: 20000 };
    CodingConfig { dependency_seed: None, security_reviews: vec![], repository: repo.canonicalize().unwrap(), base,
        landing_ref: "refs/heads/workflow-target".into(), landing: Some(landing), pull_request: None,
        harness: CodingHarness::Command(build), checks: vec![], reviewer: None,
        ci: CodingCi { repository: "offline/repository".into(), workflow: "ci".into(), event: "push".into(), command: green_ci, unrun: None } }
}

/// A runner in process, answering on `socket`.
struct Host { service: Arc<Service>, socket: PathBuf, stop: Arc<tokio::sync::Notify>, server: tokio::task::JoinHandle<()> }
impl Host {
    async fn start(service: Service, socket: PathBuf) -> Self {
        let service = Arc::new(service);
        service.start_workflows().unwrap();
        let watcher = Watcher::new(service.clone());
        let listener = UnixListenerServer::bind(&socket).unwrap();
        let stop = Arc::new(tokio::sync::Notify::new());
        let (svc, end, rpc_stop) = (service.clone(), stop.clone(), stop.clone());
        let server = tokio::spawn(async move {
            tokio::select! {
                result = listener.serve_with_pid(move |preamble, pid| Some((HandshakeConfig { daemon_version: "ov1679".into() },
                    RpcFactory::new(svc.clone(), watcher.clone(), rpc_stop.clone(), farcooler_daemon::sessions::peer_from_preamble(preamble.as_ref())?).with_socket_caller(pid)))) => result.unwrap(),
                _ = end.notified() => (),
            }
        });
        Self { service, socket, stop, server }
    }
    async fn connect(&self) -> Link { Client::connect(&self.socket, "ov1679", "1").await.unwrap() }
    async fn close(self) {
        self.stop.notify_one();
        self.server.await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(15), self.service.stop_workflows()).await.unwrap().unwrap();
        self.service.store.settle().unwrap(); // the daemon's last write, too
        farcooler_tmux::reap_server(self.service.tmux.socket());
    }
}

async fn call(link: &mut Link, workspace: Uuid, action: Action) -> serde_json::Value {
    let mut req = farcooler_transport::request(action.method());
    req.target_resource_id = Some(bytes::Bytes::copy_from_slice(workspace.as_bytes()));
    req.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand { schema: 1, json: serde_json::to_string(&action).unwrap() }));
    let response = common::call_fresh(link, req).await.unwrap_or_else(|error| panic!("{}: {error}", action.method()));
    let result::Value::WorkflowReply(reply) = response.value.unwrap() else { panic!("wrong result") };
    serde_json::from_str(&reply.json).unwrap()
}
fn at(got: &serde_json::Value, id: &str) -> Mutation {
    let sequence = got["state"]["source_sequences"].as_object().into_iter().flat_map(|m| m.values()).filter_map(|v| v.as_u64()).max().map_or(1, |m| m + 1);
    Mutation { id: id.into(), revision: got["state"]["revision"].as_u64().unwrap_or(0), epoch: got["state"]["epoch"].as_u64().unwrap_or(1), sequence }
}
fn ok(receipt: &serde_json::Value) { assert!(receipt.pointer("/receipt/result/Ok").is_some(), "{receipt}"); }

fn item(got: &serde_json::Value, key: &str) -> serde_json::Value { got["state"]["items"][key].clone() }

/// Moves `key` to Todo and starts it in its own worktree.
async fn start_a_ticket(link: &mut Link, ws: Uuid, key: &str) {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(90);
    assert!(common::wait_until(deadline, std::time::Duration::from_millis(50), async || item(&call(link, ws, Action::Get).await, key).is_object()).await,
        "the runner never tracked {key}");
    command(link, ws, key, "move", |_, mutation, item, run, pin| Action::Move { mutation, item, run, pin, to: "todo".into() }).await;
    command(link, ws, key, "start", |got, mutation, item, run, pin| Action::Start { never_land: false, mutation, item, run, pin,
        start_pin: got["configuration"]["pin"].as_str().unwrap().into(), models: Default::default(), with: vec![],
        worktree: Some(NamedTree { name: format!("{key}-result"), branch: format!("{key}-result"), adopt: false }) }).await;
}

/// Waits until `key` is waiting on the owner's review, and answers it as it then stands.
async fn awaits_review(link: &mut Link, ws: Uuid, key: &str) -> serde_json::Value {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(90);
    let waiting = common::wait_until(deadline, std::time::Duration::from_millis(100), async || {
        let it = item(&call(link, ws, Action::Get).await, key);
        assert!(it["phase"] != "Failed", "{key} failed: {}", it["failure"]);
        it["phase"] == "WaitingReview"
    }).await;
    let got = call(link, ws, Action::Get).await;
    assert!(waiting, "{key} never reached its review: {}", item(&got, key));
    got
}

/// Waits until `key` is in `phase`, and answers it.
async fn reaches(link: &mut Link, ws: Uuid, key: &str, phase: &str) -> serde_json::Value {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(90);
    let reached = common::wait_until(deadline, std::time::Duration::from_millis(100),
        async || item(&call(link, ws, Action::Get).await, key)["phase"] == phase).await;
    let it = item(&call(link, ws, Action::Get).await, key);
    assert!(reached, "{key} never reached {phase}: {it}");
    it
}

/// Sends `key` the command `build` makes from a read of the board, its run and its pin. A command is taken against one
/// revision of the whole board, and the engine goes on moving it between the read and the command: the ticket resumed
/// just before this one takes its next step. So a stale answer is read and sent again, as every client does (ov-2162).
async fn command(link: &mut Link, ws: Uuid, key: &str, id: &str,
    build: impl Fn(&serde_json::Value, Mutation, String, String, String) -> Action)
{
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
    for attempt in 0.. {
        let got = call(link, ws, Action::Get).await;
        let it = item(&got, key);
        let action = build(&got, at(&got, &format!("{key}-{id}-{attempt}")), key.into(), it["run"].as_str().unwrap().into(), it["pin"].as_str().unwrap().into());
        let receipt = call(link, ws, action).await;
        if receipt.pointer("/receipt/result/Err").and_then(|e| e.as_str()) != Some("Stale") || tokio::time::Instant::now() > deadline {
            return ok(&receipt);
        }
    }
}

/// Passes `key`'s review, queues it for landing and waits until it has landed.
async fn review_and_land(link: &mut Link, ws: Uuid, key: &str) {
    awaits_review(link, ws, key).await;
    command(link, ws, key, "review", |got, mutation, item, run, pin| Action::Review { mutation, item, run, pin,
        evidence: serde_json::from_value(got["state"]["items"][key]["last_evidence"].clone()).unwrap(), passed: true, reason: None }).await;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(90);
    let mut queued = false;
    let landed = common::wait_until(deadline, std::time::Duration::from_millis(100), async || {
        let got = call(link, ws, Action::Get).await;
        let it = item(&got, key);
        if got["state"]["archive"].get(key).is_some() || it["phase"] == "Done" { return true; }
        assert!(it["phase"] != "Failed", "{key} failed: {}", it["failure"]);
        if it["phase"] == "WaitingJoin" && !queued {
            command(link, ws, key, "queue", |_, mutation, item, run, pin| Action::Queue { mutation, item, run, pin }).await;
            queued = true;
        }
        false
    }).await;
    if !landed {
        let got = call(link, ws, Action::Get).await;
        panic!("{key} never landed: {}", item(&got, key));
    }
}

/// Runs `key` through the engine: to Todo, started in its own worktree, reviewed, queued for landing and landed.
async fn run_a_ticket(link: &mut Link, ws: Uuid, key: &str) {
    start_a_ticket(link, ws, key).await;
    review_and_land(link, ws, key).await;
}

/// A copy of `from` at `to`, as a move to another machine copies it: files, folders and links, never a socket.
fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let (source, target) = (entry.path(), to.join(entry.file_name()));
        let kind = entry.file_type().unwrap();
        if kind.is_dir() { copy_tree(&source, &target); }
        else if kind.is_symlink() { std::os::unix::fs::symlink(std::fs::read_link(&source).unwrap(), &target).unwrap(); }
        else if kind.is_file() {
            std::fs::copy(&source, &target).unwrap();
        }
    }
}

/// Every file under `dir` with its bytes, to show nothing there was written.
fn snapshot(dir: &Path) -> std::collections::BTreeMap<PathBuf, Vec<u8>> {
    let mut out = std::collections::BTreeMap::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(at) = stack.pop() {
        for entry in std::fs::read_dir(&at).unwrap() {
            let entry = entry.unwrap();
            let kind = entry.file_type().unwrap();
            if kind.is_dir() { stack.push(entry.path()); }
            else if kind.is_file() { out.insert(entry.path(), std::fs::read(entry.path()).unwrap()); }
        }
    }
    out
}

/// The files that differ between two snapshots.
fn changed(a: &std::collections::BTreeMap<PathBuf, Vec<u8>>, b: &std::collections::BTreeMap<PathBuf, Vec<u8>>) -> Vec<PathBuf> {
    a.keys().chain(b.keys()).filter(|k| a.get(*k) != b.get(*k)).cloned().collect::<std::collections::BTreeSet<_>>().into_iter().collect()
}

fn prefixes(old: &Path, new: &Path) -> Prefixes {
    let (old_root, new_root) = (old.join("root").canonicalize().unwrap(), new.join("root").canonicalize().unwrap());
    let (old_home, new_home) = (old.join("home").canonicalize().unwrap(), new.join("home").canonicalize().unwrap());
    Prefixes::new([
        (old_root.to_string_lossy().into_owned(), new_root.to_string_lossy().into_owned()),
        (old_home.to_string_lossy().into_owned(), new_home.to_string_lossy().into_owned()),
    ]).unwrap()
}

#[tokio::test]
async fn a_moved_runner_starts_reads_its_board_and_lands_a_ticket() {
    farcooler_daemon::service::stub_agents_in_this_process();
    // Its builds are tiny too: the disk a build may grow to and this machine's processes must not hold them (ov-2275).
    farcooler_daemon::workflow_runtime::room_for_builds_in_this_process();
    // Short: the engine binds sockets under the runtime root.
    let base = farcooler_core::scratch::short("ov1679");
    let top = base.path().canonicalize().unwrap();
    let (old, new) = (top.join("a"), top.join("b"));
    let (old_root, old_home) = (old.join("root"), old.join("home"));
    std::fs::create_dir_all(&old_root).unwrap();
    std::fs::create_dir_all(&old_home).unwrap();

    // The old runner: a board with a card, a charter, a published workflow and a managed worktree.
    let config = configured(&old_home).await;
    let service = Service::open_in(old_root.clone()).await.unwrap();
    service.add_root(&old_home).await.expect("root");
    let repo = service.register_repository(&old_home.join("selected")).await.expect("registered");
    let ws = service.store.ensure_main_workspace(repo.id).unwrap().id;
    let card = service.store.create_task(ws, "Kept across the move", farcooler_store::models::Actor::User).unwrap();
    let charter = farcooler_daemon::workspace_home::charter_path(service.root_dir(), ws);
    std::fs::create_dir_all(charter.parent().unwrap()).unwrap();
    std::fs::write(&charter, "# Charter\n\nShip the move.\n").unwrap();
    let side = service.create_worktree(repo.id, "side", "side", &config.base).await.expect("a worktree");
    let host = Host::start(service, top.join("a.sock")).await;
    let mut link = host.connect().await;
    let draft = lt::template("ticket-push", &config, &["true".to_string()], &[lt::Extra::Person("owner".into())], &Options::default()).unwrap();
    // No disk floor: these builds are one tiny commit, and the host's free space must not hold them (ov-1693).
    // The move carries it to the new runner with the rest of the workflow.
    let mut definition = draft.definition;
    definition.machine = Some(farcooler_workflow::machine::Machine { disk_floor_gib: Some(0), disk_margin_gib: Some(0), ..Default::default() });
    let got = call(&mut link, ws, Action::Get).await;
    ok(&call(&mut link, ws, Action::Publish { reason: None, notifications: None, mutation: at(&got, "publish"), expected_pin: None,
        definition, adapter: Some(Box::new(draft.adapter)) }).await);
    let old_pin = host.service.store.workflow_configuration(&ws.to_string()).unwrap().unwrap().pin;
    let first = host.service.store.create_task(ws, "Land before the move", farcooler_store::models::Actor::User).unwrap();
    host.service.track_tickets(None).await;
    run_a_ticket(&mut link, ws, &first.key).await;
    // And one left waiting on the owner's review, its work in a worktree under the old root.
    let waiting = host.service.store.create_task(ws, "Waits for review across the move", farcooler_store::models::Actor::User).unwrap();
    host.service.track_tickets(None).await;
    start_a_ticket(&mut link, ws, &waiting.key).await;
    let before_move = item(&awaits_review(&mut link, ws, &waiting.key).await, &waiting.key);
    let old_tree = before_move["tree"]["path"].as_str().unwrap().to_string();
    assert!(Path::new(&old_tree).starts_with(old_root.canonicalize().unwrap()), "{old_tree}");
    // One held at its review, and one whose build failed.
    let held = host.service.store.create_task(ws, "Held across the move", farcooler_store::models::Actor::User).unwrap();
    host.service.track_tickets(None).await;
    start_a_ticket(&mut link, ws, &held.key).await;
    awaits_review(&mut link, ws, &held.key).await;
    command(&mut link, ws, &held.key, "hold", |_, mutation, item, run, pin| Action::Hold { mutation, item, run, pin }).await;
    let held_before = reaches(&mut link, ws, &held.key, "Held").await;
    std::fs::write(old_home.join("fail-the-build"), "").unwrap();
    let failed = host.service.store.create_task(ws, "Failed before the move", farcooler_store::models::Actor::User).unwrap();
    host.service.track_tickets(None).await;
    start_a_ticket(&mut link, ws, &failed.key).await;
    let failed_before = reaches(&mut link, ws, &failed.key, "Failed").await;

    drop(link);
    host.close().await;

    // Stopped for good, and copied to the new machine's paths.
    let (new_root, new_home) = (new.join("root"), new.join("home"));
    copy_tree(&old_home, &new_home);
    copy_tree(&old_root, &new_root);
    // A stopped runner may still finish a candidate branch's clean-up it started; wait for its files to settle.
    let mut old_files = snapshot(&old);
    for _ in 0..40 {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        let now = snapshot(&old);
        if now == old_files { break; }
        old_files = now;
    }
    let p = prefixes(&old, &new);

    // Pointed at the old runner, it refuses: it only ever works on the copy.
    let refused = move_state(MoveRequest { root: old_root.clone(), prefixes: p.clone(), dry_run: true }).await.unwrap_err();
    assert!(refused.contains("under an old prefix"), "{refused}");

    // A daemon holding the copy, or its engine, stops the move.
    for lock in ["farcoolerd.lock", "workflow/writer.lock"] {
        let held = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(new_root.join(lock)).unwrap();
        rustix::fs::flock(&held, rustix::fs::FlockOperation::NonBlockingLockExclusive).unwrap();
        let refused = move_state(MoveRequest { root: new_root.clone(), prefixes: p.clone(), dry_run: true }).await.unwrap_err();
        assert!(refused.contains("A daemon holds") && refused.contains(lock.rsplit('/').next().unwrap()), "{refused}");
    }

    // So does a copy taken without the commits still in the log beside it (ov-2162).
    let log = new_root.join("farcooler.db-wal");
    assert_eq!(std::fs::metadata(&log).map_or(0, |m| m.len()), 0, "a runner that has stopped leaves everything in the one file");
    std::fs::write(&log, "commits").unwrap();
    let refused = move_state(MoveRequest { root: new_root.clone(), prefixes: p.clone(), dry_run: true }).await.unwrap_err();
    assert!(refused.contains("farcooler.db-wal"), "{refused}");
    std::fs::remove_file(&log).unwrap();

    // So does a queued run, in another copy.
    let queued = top.join("queued");
    copy_tree(&new_root, &queued);
    {
        let store = farcooler_store::Store::open(queued.join("farcooler.db")).unwrap();
        let receipt = store.workflow_apply(&farcooler_workflow::Input { landing_holds: Default::default(), busy_resources: Default::default(),
            schema: 1, id: "queued".into(), workspace: "elsewhere".into(), expected_revision: 0, epoch: 1, source: "controller".into(),
            source_sequence: 1, now_ms: 1, grant: farcooler_workflow::Grant::Controller,
            command: farcooler_workflow::Command::Enqueue { item: "ov-9".into(), definition: farcooler_workflow::Definition::coding(),
                policy_pin: "p".into(), resource: "r".into(), dependencies: Default::default(), initial_candidate: None } }).unwrap();
        assert!(receipt.result.is_ok());
    }
    let refused = move_state(MoveRequest { root: queued.clone(), prefixes: p.clone(), dry_run: true }).await.unwrap_err();
    assert!(refused.contains("running or queued") && refused.contains("ov-9"), "{refused}");

    // Nor does it move onto a runner that is marked retired (ov-1701).
    StartHold::Retired.set(&new_root).unwrap();
    let refused = move_state(MoveRequest { root: new_root.clone(), prefixes: p.clone(), dry_run: true }).await.unwrap_err();
    assert!(refused.contains("is marked retired"), "{refused}");
    StartHold::Retired.clear(&new_root).unwrap();

    // The copy was begun with `runner move --begin`: a dry run leaves the mark, and the move clears it.
    StartHold::Moving.set(&new_root).unwrap();

    // A dry run says everything it would do and writes nothing.
    let before = snapshot(&new);
    let dry = move_state(MoveRequest { root: new_root.clone(), prefixes: p.clone(), dry_run: true }).await.expect("a dry run");
    assert_eq!(changed(&snapshot(&new), &before), Vec::<PathBuf>::new(), "a dry run wrote to the copy");
    let new_home = new_home.canonicalize().unwrap();
    let new_root = new_root.canonicalize().unwrap();
    let after = |table: &str| dry.paths.changed.iter().filter(|c| c.table == table).map(|c| PathBuf::from(&c.after)).collect::<Vec<_>>();
    assert!(after("repositories").contains(&new_home.join("selected/.git")), "{:?}", dry.paths.changed);
    assert!(after("repository_roots").contains(&new_home), "{:?}", dry.paths.changed);
    let moved_side = PathBuf::from(p.map(&side.worktree_path).unwrap());
    assert!(moved_side.starts_with(&new_root));
    assert!(after("worktrees").contains(&moved_side), "{:?}", dry.paths.changed);
    assert!(dry.paths.changed.iter().all(|c| !p.is_old(&c.after)));
    assert_eq!(dry.workflows.len(), 1, "{:?}", dry.workflows);
    let workflow = &dry.workflows[0];
    assert_eq!(workflow.from_pin, old_pin);
    assert!(workflow.moved.iter().any(|(_, after)| Path::new(after) == new_home.join("selected")), "{:?}", workflow.moved);
    assert!(workflow.moved.iter().any(|(_, after)| Path::new(after) == new_home.join("landing.git")), "{:?}", workflow.moved);
    assert!(workflow.moved.iter().any(|(_, after)| Path::new(after) == new_home.join("ci.py")), "{:?}", workflow.moved);
    assert!(workflow.warnings.is_empty(), "{:?}", workflow.warnings);
    assert!(dry.repairs.iter().any(|r| r.worktrees.contains(&moved_side) && r.ok.is_none()), "{:?}", dry.repairs);
    let moved_tree = p.map(&old_tree).unwrap();
    assert!(dry.paths.runs.iter().any(|r| r.table == "workflow_states" && r.item == waiting.key && r.after == moved_tree), "{:?}", dry.paths.runs);
    // The landed run's record and the build-output clean-ups name worktrees too.
    assert!(dry.paths.runs.iter().any(|r| r.table == "workflow_states" && r.item == first.key), "{:?}", dry.paths.runs);
    assert!(dry.paths.runs.iter().any(|r| r.table == "engine_build_cleanup"), "{:?}", dry.paths.runs);
    assert!(dry.paths.runs.iter().all(|r| !p.is_old(&r.after)));
    let mut parked = dry.parked.iter().map(|r| r.item.as_str()).collect::<Vec<_>>();
    parked.sort();
    assert_eq!(parked, [waiting.key.as_str(), held.key.as_str()], "{:?}", dry.parked);

    // The move.
    assert_eq!(start_hold::held(&new_root).unwrap(), Some(StartHold::Moving));
    let done = move_state(MoveRequest { root: new_root.clone(), prefixes: p.clone(), dry_run: false }).await.expect("the move");
    assert_eq!(start_hold::held(&new_root).unwrap(), None, "a finished move lets the runner start");
    assert_eq!(done.paths.changed, dry.paths.changed, "the dry run said what the move did");
    assert_eq!(done.paths.runs, dry.paths.runs);
    assert_eq!(done.workflows[0].to_pin, workflow.to_pin);
    assert!(done.repairs.iter().all(|r| r.ok == Some(true)), "{:?}", done.repairs);
    assert_eq!(changed(&snapshot(&old), &old_files), Vec::<PathBuf>::new(), "the move wrote to the old runner's files");
    let listed = git(&new_home.join("selected"), &["worktree", "list", "--porcelain"]).await;
    assert!(listed.contains(&format!("worktree {}", moved_side.display())), "{listed}");
    assert_eq!(git(&moved_side, &["rev-parse", "--show-toplevel"]).await, moved_side.display().to_string());
    let again = move_state(MoveRequest { root: new_root.clone(), prefixes: p.clone(), dry_run: false }).await.expect("a second move");
    assert!(again.paths.changed.is_empty() && again.paths.runs.is_empty() && again.workflows.is_empty(),
        "a second run finds nothing left to move: {:?}", again.paths);

    // The moved runner starts, reads its board and charter, and runs a ticket through the engine.
    let service = Service::open_in(new_root.clone()).await.expect("the moved runner starts");
    assert_eq!(service.store.get_task(card.id).unwrap().title, "Kept across the move");
    let charter = farcooler_daemon::workspace_home::charter_path(&new_root, ws);
    assert_eq!(std::fs::read_to_string(&charter).unwrap(), "# Charter\n\nShip the move.\n");
    let ticket = service.store.create_task(ws, "Add a result file", farcooler_store::models::Actor::User).unwrap();
    let host = Host::start(service, top.join("b.sock")).await;
    // What the daemon does as it starts (`main.rs`): a card made while it was stopped is tracked.
    host.service.track_tickets(None).await;
    let mut link = host.connect().await;
    let got = call(&mut link, ws, Action::Get).await;
    assert_eq!(got["configuration"]["pin"], done.workflows[0].to_pin.as_str());
    let published = host.service.store.workflow_configuration(&ws.to_string()).unwrap().unwrap();
    let Some(farcooler_protocol::workflow_config::AdapterConfiguration::Coding(moved)) = published.adapter else { panic!("no coding adapter") };
    assert_eq!(moved.repository, new_home.join("selected"));
    // The run that was waiting is on the moved workflow, still waiting at the same review on the same work, in its
    // moved worktree: not restarted.
    let adopted = common::wait_until(tokio::time::Instant::now() + std::time::Duration::from_secs(30), std::time::Duration::from_millis(100),
        async || item(&call(&mut link, ws, Action::Get).await, &waiting.key)["policy_pin"] == done.workflows[0].to_pin.as_str()).await;
    let resumed = item(&call(&mut link, ws, Action::Get).await, &waiting.key);
    assert!(adopted, "the waiting run never moved onto the moved workflow: {resumed}");
    assert_eq!(resumed["phase"], "WaitingReview", "{resumed}");
    for kept in ["run", "stage", "candidate"] { assert_eq!(resumed[kept], before_move[kept], "{kept}: {resumed}"); }
    assert_eq!(resumed["tree"]["path"], moved_tree.as_str());
    review_and_land(&mut link, ws, &waiting.key).await;
    let bare = new_home.join("landing.git");
    assert_eq!(git(&bare, &["show", "refs/heads/main:result.txt"]).await, format!("{}-result", waiting.key));
    assert_eq!(changed(&snapshot(&old), &old_files), Vec::<PathBuf>::new(), "the resumed run wrote to the old runner's files");
    // A held run resumed, and a failed one retried, move onto the moved workflow where they were: neither restarts,
    // and each works in its moved worktree. The failed build passes once the new home's marker is gone.
    std::fs::remove_file(new_home.join("fail-the-build")).unwrap();
    command(&mut link, ws, &held.key, "resume", |_, mutation, item, run, pin| Action::ResumeTicket { mutation, item, run, pin }).await;
    command(&mut link, ws, &failed.key, "retry", |_, mutation, item, run, pin| Action::Retry { mutation, item, run, pin }).await;
    for (key, before) in [(&held.key, &held_before), (&failed.key, &failed_before)] {
        let after = item(&awaits_review(&mut link, ws, key).await, key);
        assert_eq!(after["policy_pin"], done.workflows[0].to_pin.as_str(), "{after}");
        assert_eq!(after["tree"]["path"], p.map(before["tree"]["path"].as_str().unwrap()).unwrap().as_str());
        assert_eq!(after["history"], before["history"], "restarted: {after}");
    }
    run_a_ticket(&mut link, ws, &ticket.key).await;
    assert_eq!(git(&bare, &["show", "refs/heads/main:result.txt"]).await, format!("{}-result", ticket.key));
    assert_eq!(git(&old_home.join("landing.git"), &["show", "refs/heads/main:result.txt"]).await, format!("{}-result", first.key),
        "the old runner's landing repository has only what landed before the move");
    drop(link);
    host.close().await;
    assert_eq!(changed(&snapshot(&old), &old_files), Vec::<PathBuf>::new(), "the moved runner wrote to the old runner's files");
}
