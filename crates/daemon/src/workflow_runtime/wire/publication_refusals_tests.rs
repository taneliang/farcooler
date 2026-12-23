//! ov-1703: every way `workspace set-workflow` is refused says why and what to do, a test per kind. On Dec 6 a changed
//! landing remote was refused with only "resource not found", and the orchestrator bisected to learn what it meant.
use super::*;
use super::admission_tests::{alices_pane, factory, held, mutation, ok, receipt, request, sent, snapshot};
use super::publication_refusals::{HIDDEN_VALUE, SLOW_GIT, refusal};
use crate::{rpc::RpcFactory, service::Service};
use farcooler_protocol::{v1::{self as pb, ErrorCode, Scope, request, response}, workflow_commands::Action,
    workflow_config::{AdapterConfiguration, CodingLanding, LaunchFile}};
use farcooler_store::{models::TerminalRole, workflow_publication::{Configuration, Write}};
use farcooler_transport::{Handler, Peer};
use std::sync::Arc;

struct Board { _coding: tempfile::TempDir, _dir: crate::test_support::ScratchDir, _short: farcooler_core::scratch::Scratch, svc: Arc<Service>, runtime: Runtime,
    ws: Uuid, repo: Uuid, owner: RpcFactory, orchestrator: RpcFactory, definition: Definition, config: CodingConfig, sequence: u64 }

/// A workspace whose repository is a real one, landing on an https remote, with nothing published yet.
async fn board() -> Board {
    let (coding, configured) = super::coding_tests::configured(false, "pass").await;
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let mut config = configured.coding.clone().unwrap();
    let git = std::path::PathBuf::from(svc.store.get_repository(repo).unwrap().canonical_git_dir).canonicalize().unwrap();
    config.repository = git.parent().unwrap().to_path_buf();
    config.base = adapters::git(&config.repository, &["rev-parse", "HEAD"]).await.unwrap();
    adapters::git(&config.repository, &["update-ref", &config.landing_ref, &config.base]).await.unwrap();
    config.landing = Some(CodingLanding { job: "land".into(), repository: "https://example.com/o/r.git".into(),
        target: "refs/heads/main".into(), config_digest: String::new() });
    let definition = config.definition().unwrap();
    let ws = svc.store.ensure_main_workspace(repo).unwrap().id;
    let (_, pid) = alices_pane(&svc, repo, ws, true).await;
    let short = farcooler_core::scratch::short("p");
    let runtime = Runtime::open_service(&short.path().join("r"), svc.store.clone()).unwrap();
    let peer = Peer { client_id: None, scope: Scope::Control };
    let (owner, orchestrator) = (factory(&svc, &runtime, peer.clone(), None), factory(&svc, &runtime, peer, Some(pid)));
    Board { _coding: coding, _dir: dir, _short: short, svc, runtime, ws, repo, owner, orchestrator, definition, config, sequence: 1 }
}

#[derive(Clone, Copy)]
enum By { Owner, Orchestrator }

impl Board {
    fn published(&self) -> Option<Configuration> { self.runtime.store.workflow_configuration(&self.ws.to_string()).unwrap() }
    /// A publication over the published workflow, at the board's own revision, with the command's id and a reason.
    fn publication(&mut self, id: &str, definition: Definition, config: Option<CodingConfig>) -> Action {
        self.sequence += 1;
        let revision = self.runtime.state(&self.ws.to_string()).unwrap().map_or(0, |s| s.revision);
        Action::Publish { reason: Some("Try it".into()), notifications: None, mutation: mutation(id, revision, self.sequence),
            expected_pin: self.published().map(|c| c.pin), definition, adapter: config.map(|c| Box::new(AdapterConfiguration::Coding(c))) }
    }
    /// The configuration with `change` made, and its own definition, which pins it.
    fn changed(&self, change: impl FnOnce(&mut CodingConfig)) -> (Definition, CodingConfig) {
        let mut config = self.config.clone();
        change(&mut config);
        let mut definition = self.definition.clone();
        for stage in &mut definition.stages { stage.operation.arguments[0] = config.pin(); }
        (definition, config)
    }
    async fn publish_base(&mut self) {
        let base = self.publication("base", self.definition.clone(), Some(self.config.clone()));
        ok(&sent(&mut self.runtime, &self.owner, self.ws, &base).await.0);
    }
    /// `action` is refused with `code`, writes nothing, and its sentence holds every one of `says`.
    async fn refuses(&mut self, by: By, action: &Action, code: ErrorCode, says: &[&str]) {
        let before = snapshot(&self.runtime, self.ws);
        let rpc = match by { By::Owner => &self.owner, By::Orchestrator => &self.orchestrator };
        let (reply, _) = sent(&mut self.runtime, rpc, self.ws, action).await;
        says_why(&reply, code, says);
        let said = message(&reply);
        assert!(!said.contains(self.config.repository.to_str().unwrap()) && !said.contains("example.com"), "leaks a path or a remote: {said}");
        assert_eq!(snapshot(&self.runtime, self.ws), before, "a refused publication wrote: {said}");
    }
    /// The owner publishes `definition` and `config`, and the file is at fault.
    async fn file_refused(&mut self, id: &str, (definition, config): (Definition, CodingConfig), says: &[&str]) {
        let action = self.publication(id, definition, Some(config));
        self.refuses(By::Owner, &action, ErrorCode::InvalidArgument, says).await;
    }
    /// The orchestrator publishes what only a person may.
    async fn needs_a_person(&mut self, id: &str, (definition, config): (Definition, CodingConfig), what: &str) {
        let action = self.publication(id, definition, Some(config));
        let says = [what, "needs a person", "farcooler workspace workflow-draft"];
        self.refuses(By::Orchestrator, &action, ErrorCode::ScopeDenied, &says).await;
        // The CLI asks for the preview first, so that is the refusal it shows.
        let preview = Action::PreviewPublication { publication: Box::new(action) };
        self.refuses(By::Orchestrator, &preview, ErrorCode::ScopeDenied, &says).await;
    }
}

fn message(reply: &pb::Response) -> String {
    match &reply.outcome { Some(response::Outcome::Error(e)) => e.message.clone(), other => panic!("admitted: {other:?}") }
}
fn says_why(reply: &pb::Response, code: ErrorCode, says: &[&str]) {
    let said = message(reply);
    let Some(response::Outcome::Error(e)) = &reply.outcome else { unreachable!() };
    assert_eq!(e.code, code as i32, "{said}");
    for part in says { assert!(said.contains(part), "{part:?} isn't in {said:?}"); }
}

#[tokio::test]
async fn a_change_only_a_person_may_make_is_named_and_sent_to_a_draft() {
    let mut b = board().await;
    let first = (b.definition.clone(), b.config.clone());
    b.needs_a_person("first", first, "the workspace's first workflow that runs commands").await;
    b.publish_base().await;

    // Dec 6's: an https remote, valid in itself.
    let moved = b.changed(|c| c.landing.as_mut().unwrap().repository = "https://example.com/o/other.git".into());
    b.needs_a_person("remote", moved, "This changes the landing remote, which").await;
    let target = b.changed(|c| c.landing.as_mut().unwrap().target = "refs/heads/next".into());
    b.needs_a_person("target", target, "This changes the landing settings, which").await;
    let both = b.changed(|c| { c.landing = None; c.checks[0].timeout_ms += 1; });
    b.needs_a_person("both", both, "This changes the landing remote and the check commands or their environment, which").await;

    let mut unguarded = b.definition.clone();
    let check = unguarded.stages.iter().position(|s| s.kind == StageKind::Check).unwrap();
    unguarded.stages[check].kind = StageKind::Run;
    let id = unguarded.stages[check].id.clone();
    let config = b.config.clone();
    b.needs_a_person("step", (unguarded, config.clone()), &format!("what step {id:?} runs")).await;
    let mut environment = b.definition.clone();
    environment.stages[check].operation.environment.insert("TOKEN".into(), "secret".into());
    b.needs_a_person("environment", (environment, config), &format!("the environment of step {id:?}")).await;
}

#[tokio::test]
async fn an_orchestrators_publication_says_what_the_command_lacks() {
    let mut b = board().await;
    b.publish_base().await;
    let pin = b.published().unwrap().pin;
    let same = (b.definition.clone(), Some(b.config.clone()));

    let mut bare = b.publication("bare", same.0.clone(), same.1.clone());
    if let Action::Publish { reason, .. } = &mut bare { *reason = None; }
    b.refuses(By::Orchestrator, &bare, ErrorCode::InvalidArgument, &["needs a reason", "--reason"]).await;

    let mut unknown = b.publication("unknown", same.0.clone(), same.1.clone());
    if let Action::Publish { expected_pin, .. } = &mut unknown { *expected_pin = Some("wf1:none".into()); }
    b.refuses(By::Orchestrator, &unknown, ErrorCode::InvalidArgument, &["--expected-pin names a workflow this runner doesn't have", "farcooler workflow get"]).await;

    // Without the pin, everything reads as changed; the missing pin is what is wrong.
    let mut unpinned = b.publication("unpinned", same.0.clone(), same.1.clone());
    if let Action::Publish { expected_pin, .. } = &mut unpinned { *expected_pin = None; }
    b.refuses(By::Orchestrator, &unpinned, ErrorCode::InvalidArgument, &["already has a workflow", &format!("--expected-pin {pin}")]).await;

    let revision = b.runtime.state(&b.ws.to_string()).unwrap().map_or(0, |s| s.revision);
    let reserve = Action::PublicationGrant { mutation: mutation("reserve", revision, 90), enabled: false };
    ok(&sent(&mut b.runtime, &b.owner, b.ws, &reserve).await.0);
    let reserved = b.publication("reserved", same.0, same.1);
    b.refuses(By::Orchestrator, &reserved, ErrorCode::ScopeDenied, &["The owner reserved publishing", "workflow-draft"]).await;
}

#[tokio::test]
async fn a_caller_who_sets_no_workflow_is_told_who_does() {
    let mut b = board().await;
    let publish = b.publication("stray", b.definition.clone(), Some(b.config.clone()));
    let peer = Peer { client_id: None, scope: Scope::Control };
    let (_, builder) = super::admission_tests::alices_pane_as(&b.svc, b.repo, b.ws, TerminalRole::Agent).await;
    let other = b.svc.store.create_workspace(b.repo, "Other", "oth").unwrap().id;
    let member = super::member_tests::alices_phone(&b.svc);
    for (who, peer, pid, ws) in [("a builder", peer.clone(), Some(builder), b.ws), ("a builder elsewhere", peer, Some(builder), other),
        ("a member's phone", member, None, b.ws)] {
        let rpc = factory(&b.svc, &b.runtime, peer, pid);
        let (reply, reached) = sent(&mut b.runtime, &rpc, ws, &publish).await;
        assert!(!reached, "{who}");
        says_why(&reply, ErrorCode::ScopeDenied, &["Only the owner or this workspace's own orchestrator", "workflow-draft"]);
    }
    let unknown = super::publication_refusals::not_a_publisher(farcooler_core::DomainError::ScopeDenied { needed: "known caller" });
    assert!(unknown.to_string().contains("couldn't tell which terminal") && unknown.to_string().contains("not detached"), "{unknown}");
}

#[tokio::test]
async fn a_landing_that_isnt_valid_says_what_one_is() {
    let mut b = board().await;
    let landing = |b: &Board, repository: &str, digest: &str| b.changed(|c| {
        let landing = c.landing.as_mut().unwrap();
        (landing.repository, landing.config_digest) = (repository.into(), digest.into());
    });
    let file = landing(&b, "file:///srv/landing.git", "");
    b.file_refused("file", file, &["landing: repository must be an ssh:// or https:// URL", "a file:// URL isn't accepted", "Correct it"]).await;
    let token = landing(&b, "https://user:token@example.com/o/r.git", "");
    b.file_refused("token", token, &["landing: repository must be a plain ssh:// or https:// URL", "no sign-in", "Correct it"]).await;
    let digest = landing(&b, "https://example.com/o/r.git", "wf1:digest");
    b.file_refused("digest", digest, &["landing: config_digest must be empty", "Correct it"]).await;
    let gone = landing(&b, "/nowhere/landing.git", "");
    b.file_refused("gone", gone, &["landing: runner could not read", "Correct it"]).await;
}

/// The likeliest one for an owner: the adapter is edited, and the steps still pin the one before.
#[tokio::test]
async fn steps_that_pin_the_adapter_before_the_change_are_given_the_new_pin() {
    let mut b = board().await;
    b.publish_base().await;
    let (_, moved) = b.changed(|c| c.landing.as_mut().unwrap().repository = "https://example.com/o/other.git".into());
    let pin = moved.pin();
    let stale = (b.definition.clone(), moved);
    b.file_refused("stale-pin", stale, &["must match the adapter pin", &pin, "Put the value given here", "workflow-draft"]).await;
}

/// A group's lock follows the landing too: refused with its value here, and filled in by the draft it is sent to.
#[test]
fn a_group_that_locks_the_landing_before_the_change_is_given_the_new_lock() {
    use farcooler_daemon_contracts::coding_pins::landing_resource;
    let (definition, config) = super::coding_tests::main_workflow_draft();
    assert!(!definition.groups.is_empty());
    let mut moved = config.clone();
    moved.landing.as_mut().unwrap().repository = "https://example.com/o/other.git".into();
    let mut edited = definition.clone();
    let steps = edited.stages.iter_mut().chain(edited.groups.values_mut().flat_map(|g| &mut g.steps));
    for stage in steps { stage.operation.arguments[0] = moved.pin(); }
    let said = refusal(moved.validate_pinned_definition(&edited).unwrap_err()).to_string();
    let lock = landing_resource(&moved).unwrap();
    assert!(said.contains("exclusive must hold the adapter landing target") && said.contains(&lock) && said.contains("workflow-draft"), "{said}");

    let mut drafted = definition;
    crate::workflow_drafts::refresh_operation_pins(&mut drafted, Some(&AdapterConfiguration::Coding(config)), &moved);
    moved.validate_pinned_definition(&drafted).expect("the draft it names can be filed");
}

#[tokio::test]
async fn a_file_that_doesnt_fit_the_runner_says_which_part() {
    let mut b = board().await;
    let hidden = b.changed(|c| { c.checks[0].environment.insert("TOKEN".into(), "(hidden)".into()); });
    b.file_refused("hidden", hidden, &["holds `(hidden)`", "farcooler workflow bundle"]).await;

    let mut stranger = (b.definition.clone(), b.config.clone());
    stranger.0.stages[1].progression = Progression::AwaitApproval { principal: "member:nobody".into() };
    b.file_refused("stranger", stranger, &["AwaitApproval.principal names a decider who isn't on this runner", "role:maintainer"]).await;

    let elsewhere = tempfile::tempdir().unwrap();
    let elsewhere = elsewhere.path().canonicalize().unwrap();
    std::fs::create_dir(elsewhere.join(".git")).unwrap();
    let foreign = b.changed(|c| c.repository = elsewhere.clone());
    b.file_refused("foreign", foreign, &["`repository` isn't the one this workspace belongs to", "Name the runner's checkout"]).await;

    let command = b.changed(|c| c.checks[0].argv[0] = "/nowhere/check".into());
    b.file_refused("command", command, &["checks[0]: runner could not read", "Correct it"]).await;

    let script = std::path::PathBuf::from(&b.config.checks[0].argv[0]);
    let pinned = b.changed(|c| c.harness = CodingHarness::Native { preset: "claude".into(), project_hooks: None, codex_hooks: None, plugin_dir: None,
        settings: Some(LaunchFile { path: script, digest: "wf1:before".into() }), prompt: "build".into(),
        process: CodingCommand { argv: vec![], environment: Default::default(), timeout_ms: 5000 } });
    b.file_refused("changed", pinned, &["harness.Native.settings", "digest does not match", "farcooler workspace re-pin"]).await;

    let mut invalid = (b.definition.clone(), b.config.clone());
    invalid.0.stages[1].id = invalid.0.stages[0].id.clone();
    b.file_refused("invalid", invalid, &["The workflow file isn't valid", "Correct it"]).await;
}

#[tokio::test]
async fn a_base_or_branch_the_repository_lacks_is_named() {
    let mut b = board().await;
    let absent = b.changed(|c| c.base = "0123456789".repeat(4));
    b.file_refused("base", absent, &["base isn't a commit", "Fetch in that repository"]).await;
    let mut branch = b.changed(|c| c.landing_ref = "refs/heads/nowhere".into());
    for stage in branch.0.stages.iter_mut().filter(|s| s.kind == StageKind::Land) { stage.operation.arguments[1] = "refs/heads/nowhere".into(); }
    b.file_refused("branch", branch, &["landing_ref isn't a branch", "Fetch in that repository"]).await;

    // A commit the landing branch doesn't hold.
    let tree = adapters::git(&b.config.repository, &["rev-parse", "HEAD^{tree}"]).await.unwrap();
    let apart = adapters::git(&b.config.repository, &["-c", "user.name=t", "-c", "user.email=t@example.com", "commit-tree", &tree, "-m", "apart"]).await.unwrap();
    let apart = b.changed(|c| c.base = apart);
    b.file_refused("apart", apart, &["landing_ref doesn't contain base", "with the base on the branch"]).await;
}

#[tokio::test]
async fn a_definition_with_no_adapter_says_when_it_needs_one() {
    let mut b = board().await;
    let coding = b.publication("coding", b.definition.clone(), None);
    b.refuses(By::Owner, &coding, ErrorCode::InvalidArgument, &["the file has no `adapter`", "farcooler workflow bundle"]).await;
    let mut tracker = Definition::tracker("owner");
    tracker.stages[0].operation.arguments.push("more".into());
    let tracker = b.publication("tracker", tracker, None);
    b.refuses(By::Owner, &tracker, ErrorCode::InvalidArgument, &["A tracker step's `operation` was changed", "Put the step's operation back"]).await;
    let mut empty = Definition::tracker("owner");
    empty.stages.clear();
    let empty = b.publication("empty", empty, None);
    b.refuses(By::Owner, &empty, ErrorCode::InvalidArgument, &["The workflow file isn't valid", "Correct it"]).await;
}

#[tokio::test]
async fn an_out_of_date_publication_says_what_to_send_instead() {
    let mut b = board().await;
    let early = b.publication("early", b.definition.clone(), Some(b.config.clone()));
    let preview = |action: &Action| Action::PreviewPublication { publication: Box::new(action.clone()) };
    let mut pinned = early.clone();
    if let Action::Publish { expected_pin, .. } = &mut pinned { *expected_pin = Some("wf1:none".into()); }
    b.refuses(By::Owner, &preview(&pinned), ErrorCode::InvalidArgument, &["no published workflow", "Leave out --expected-pin"]).await;
    b.publish_base().await;
    let pin = b.published().unwrap().pin;
    b.refuses(By::Owner, &preview(&early), ErrorCode::InvalidArgument, &["already has a workflow", &format!("--expected-pin {pin}")]).await;
    b.refuses(By::Owner, &preview(&pinned), ErrorCode::InvalidArgument, &["Another workflow was published since", &format!("--expected-pin {pin}")]).await;
    let mut behind = b.publication("behind", b.definition.clone(), Some(b.config.clone()));
    if let Action::Publish { mutation, .. } = &mut behind { mutation.revision += 7; }
    b.refuses(By::Owner, &preview(&behind), ErrorCode::InvalidArgument, &["The board changed", "--revision 0 --epoch 1"]).await;

    // Sent without a preview, or overtaken since it: the receipt says so, and a retry is answered the same.
    for action in [&early, &behind, &behind] {
        let reply = receipt(&sent(&mut b.runtime, &b.owner, b.ws, action).await.0);
        assert_eq!(reply["receipt"]["result"]["Err"], "Stale");
        let said = reply["receipt"]["reason"].as_str().unwrap();
        assert!(said.contains("changed after this command was prepared") && said.contains("new --command-id"), "{said}");
    }
}

#[tokio::test]
async fn a_command_that_cant_be_taken_says_what_to_change() {
    let mut b = board().await;
    b.publish_base().await;
    let reused = b.publication("base", b.definition.clone(), Some(b.config.clone()));
    b.refuses(By::Owner, &reused, ErrorCode::InvalidArgument, &["--command-id was already used", "new --command-id"]).await;
    let named = b.publication("two words", b.definition.clone(), Some(b.config.clone()));
    b.refuses(By::Owner, &named, ErrorCode::InvalidArgument, &["--command-id must be 1 to 100", "another one"]).await;
    let mut reason = b.publication("reason", b.definition.clone(), Some(b.config.clone()));
    if let Action::Publish { reason, .. } = &mut reason { *reason = Some("\u{7}".into()); }
    b.refuses(By::Owner, &reason, ErrorCode::InvalidArgument, &["--reason must be", "Change it"]).await;

    for (json, why) in [("{".to_string(), "invalid JSON"), (r#"{"action":"Publish","later":1}"#.into(), "invalid action"),
        (" ".repeat(farcooler_protocol::workflow_commands::MAX_BYTES + 1), "oversized"), (r#"{"action":"Get"}"#.into(), "another command")] {
        let mut req = request(b.ws, &named);
        req.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand { schema: 1, json }));
        says_why(&b.owner.handle(req).await, ErrorCode::InvalidArgument, &["couldn't read this workflow command", why, "60 KiB", "update Far Cooler"]);
    }
}

#[tokio::test]
async fn authority_lost_while_the_command_waits_says_so() {
    let mut b = board().await;
    b.publish_base().await;
    let (store, ws) = (b.svc.store.clone(), b.ws.to_string());
    let action = b.publication("late", b.definition.clone(), Some(b.config.clone()));
    let reply = held(&mut b.runtime, &b.orchestrator, b.ws, action, true, || {
        store.workflow_wire_write_by(&ws, "revoke", "revoke", None, Write::PublicationGrant { enabled: false, revision: 0 }).unwrap();
    }).await;
    says_why(&reply, ErrorCode::ScopeDenied, &["changed while this command waited", "Run set-workflow again"]);
}

/// The engine stopping, before it took the command and after.
#[tokio::test]
async fn a_stopped_engine_says_whether_it_may_have_published() {
    let mut b = board().await;
    let action = b.publication("stopped", b.definition.clone(), Some(b.config.clone()));
    {
        let pending = b.owner.handle(request(b.ws, &action));
        tokio::pin!(pending);
        let message = tokio::select! { m = b.runtime.inbox.recv() => m.unwrap(), r = &mut pending => panic!("{r:?}") };
        drop(message);
        says_why(&pending.await, ErrorCode::InvalidArgument, &["stopped before it answered", "Send the same command again"]);
    }
    b.runtime.inbox.close();
    says_why(&b.owner.handle(request(b.ws, &action)).await, ErrorCode::InvalidArgument, &["isn't taking commands", "try again"]);
}

/// The runner's own failures, which no file or command causes.
#[test]
fn a_failure_of_the_runners_own_says_to_try_again() {
    let disk = refusal(Error::Io(std::io::Error::other("/private/disk")));
    assert!(disk.to_string().contains("couldn't read or save") && disk.to_string().contains("Try again") && !disk.to_string().contains("/private"), "{disk}");
    let slow = refusal(Error::Refused(SLOW_GIT)).to_string();
    assert!(slow.contains("more than 5 seconds") && slow.contains("try again"), "{slow}");
    // A rule with no words of its own is still said, never "not found".
    let other = refusal(Error::Refused("unknown native agent")).to_string();
    assert!(other.contains("unknown native agent") && other.contains("Correct it"), "{other}");
    assert!(!refusal(Error::Refused(HIDDEN_VALUE)).to_string().contains(HIDDEN_VALUE), "worded for a person");
}
