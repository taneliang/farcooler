//! ov-2171: a person's answer to a run that waits on them is the engine's action, or it is refused and the card stays.
//! Through `task.note` dispatch, as Needs you sends it: each option of a wait line runs its own command, for the
//! person the line names and nobody else, on the commit and the stop its button was drawn for.
use super::*;
use super::admission_tests::{alices_pane_as, factory, snapshot};
use super::member_tests::alices_phone;
use std::sync::Arc;
use crate::{rpc::RpcFactory, service::Service};
use farcooler_protocol::v1::{self as pb, Scope, request, response};
use farcooler_store::{member_roles::Role, models::{Actor, NoteKind, Task, TaskNote, TaskStatus, TerminalRole}, wait_line};
use farcooler_transport::{Handler as _, Peer};
use farcooler_workflow::{Command, Definition, Evidence, Grant, Input, Outcome, Reviewer, StageKind};

const FIRST: &str = "1111111111111111111111111111111111111111";
const SECOND: &str = "2222222222222222222222222222222222222222";

/// A card on a board, its run driven by hand to where it stops, and the engine that takes the answers. The engine is
/// never pumped, so what a run does next is only what an answer did to it.
struct Stopped { _dir: crate::test_support::ScratchDir, svc: Arc<Service>, repo: Uuid, workspace: Uuid, card: Task, runtime: Runtime, steps: std::cell::Cell<u32> }

impl Stopped {
    async fn new(definition: Definition) -> Self {
        let (dir, svc, repo) = crate::test_support::fixture().await;
        let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
        for (handle, name) in [("alice", "Alice"), ("bob", "Bob")] { svc.store.set_member(handle, name, &[]).unwrap(); }
        let card = svc.store.create_task(workspace, "Add a result file", Actor::User).unwrap();
        let runtime = Runtime::open_service(&svc.root_dir().join("workflow"), svc.store.clone()).unwrap();
        let b = Self { _dir: dir, svc, repo, workspace, card, runtime, steps: Default::default() };
        let initial_candidate = definition.source.starts_with("tracker").then(|| definition.pin());
        b.apply(Grant::Controller, Command::Enqueue { item: b.card.key.clone(), policy_pin: definition.pin(), resource: "own".into(),
            dependencies: Default::default(), initial_candidate, definition });
        b
    }
    /// A run whose review `person` gives, waiting for it on `FIRST`.
    async fn at_review(person: &str) -> Self {
        let mut definition = Definition::coding();
        definition.stages[3].kind = StageKind::Review(Reviewer::Person(person.into()));
        let b = Self::new(definition).await;
        b.builds(FIRST);
        b
    }
    /// A run built on `FIRST` whose check failed for good.
    async fn failed() -> Self {
        let b = Self::new(Definition::coding()).await;
        for _ in 0..2 { b.passes(FIRST); }
        while b.item().phase != Phase::Failed { b.observe(Outcome::SafeFailure); }
        b
    }
    /// A run its reviewer sent back until it asks for a re-scope, saying `last` in the last round.
    async fn at_its_limit(last: Option<&str>) -> Self {
        let b = Self::at_review("owner").await;
        while b.item().phase != Phase::Failed {
            if b.item().phase != Phase::WaitingReview { b.builds(FIRST); }
            let item = b.item();
            b.apply(Grant::Decision { principal: "owner".into() }, Command::Review { item: b.card.key.clone(), run: item.run.clone(),
                evidence: item.last_evidence.clone().unwrap(), passed: false,
                reason: if item.iteration < item.definition.max_reworks { Some("Say what changed.".into()) } else { last.map(Into::into) } });
        }
        assert!(b.item().rescope_due(), "{:?}", b.item());
        b
    }
    async fn uncertain() -> Self {
        let b = Self::new(Definition::coding()).await;
        b.observe(Outcome::Uncertain);
        b
    }
    async fn at_approval(principal: &str) -> Self { Self::new(Definition::tracker(principal)).await }
    /// A run built on `FIRST` and reviewed, whose landing waits for the owner's approval.
    async fn at_landing_approval() -> Self {
        let mut definition = Definition::coding();
        definition.stages[4].progression = farcooler_workflow::Progression::AwaitApproval { principal: "owner".into() };
        let b = Self::new(definition).await;
        while b.item().phase != Phase::WaitingApproval { b.passes(FIRST); }
        b
    }
    /// The runner stops and starts again on the same board.
    fn restart(self) -> Self {
        let Self { _dir, svc, repo, workspace, card, runtime, steps } = self;
        drop(runtime);
        let runtime = Runtime::open_service(&svc.root_dir().join("workflow"), svc.store.clone()).unwrap();
        Self { _dir, svc, repo, workspace, card, runtime, steps }
    }
    /// Make the card's question the one a release before ov-2171 wrote: the shorter key, and no commit.
    fn asked_by_an_earlier_release(&self) {
        let asked = self.notes(NoteKind::Question).pop().unwrap();
        let item = self.item();
        let mut extra = asked.extra.clone();
        extra["stop"] = format!("{}:{}:{}:{}:{}:{:?}", item.run, item.stage, item.iteration, item.attempt, item.retries, item.phase).into();
        extra.as_object_mut().unwrap().remove("commit");
        let db = rusqlite::Connection::open(self.svc.root_dir().join("farcooler.db")).unwrap();
        // Notes are append-only, and this one was written before the test began.
        let guards: Vec<(String, String)> = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name='task_notes'").unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|row| row.unwrap()).collect();
        for (name, _) in &guards { db.execute_batch(&format!("DROP TRIGGER {name}")).unwrap(); }
        assert_eq!(db.execute("UPDATE task_notes SET extra=?2 WHERE id=?1", rusqlite::params![asked.id.as_bytes().as_slice(), extra.to_string()]).unwrap(), 1);
        for (_, sql) in &guards { db.execute_batch(sql).unwrap(); }
    }
    /// Give the run `commit` to decide about and a tree whose branch is past it.
    fn branch_moved_past(&self, commit: &str) {
        let tree = self.svc.root_dir().join("moved-tree");
        std::fs::create_dir(&tree).unwrap();
        for args in [&["init", "--quiet"][..], &["-c", "user.name=T", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null",
            "commit", "--quiet", "--allow-empty", "-m", "newer"][..]] {
            assert!(std::process::Command::new("git").current_dir(&tree).args(args).status().unwrap().success());
        }
        let mut state = self.state();
        let item = state.items.get_mut(&self.card.key).unwrap();
        item.candidate = Some(commit.into());
        item.tree = Some(farcooler_workflow::RunTree { name: "t".into(), branch: "t".into(), path: tree.to_str().unwrap().into(), base: SECOND.into(), adopted: false });
        self.svc.store.workflow_state_for_tests(&state).unwrap();
        self.svc.store.workflow_ask_waiting_again(&self.workspace.to_string()).unwrap();
    }

    fn state(&self) -> State { self.svc.store.workflow_state(&self.workspace.to_string()).unwrap().unwrap() }
    fn item(&self) -> farcooler_workflow::Item { self.state().items[&self.card.key].clone() }
    fn apply(&self, grant: Grant, command: Command) {
        let state = self.svc.store.workflow_state(&self.workspace.to_string()).unwrap();
        let step = self.steps.replace(self.steps.get() + 1);
        let receipt = self.svc.store.workflow_apply(&Input { schema: 1, id: format!("by-hand-{step}"), workspace: self.workspace.to_string(),
            expected_revision: state.as_ref().map_or(0, |s| s.revision), epoch: 1, source: "controller".into(), source_sequence: u64::from(step) + 1,
            now_ms: 1000 + i64::from(step), grant, command, landing_holds: Default::default(), busy_resources: Default::default() }).unwrap();
        assert!(receipt.result.is_ok(), "{receipt:?}");
    }
    /// The step in flight ends as `outcome`, as the runtime would record it.
    fn observe(&self, outcome: Outcome) {
        let (state, item) = (self.state(), self.item());
        let effect = item.pending.clone().expect("a step in flight");
        let claim = self.svc.store.workflow_claim_effect(&state.workspace, &effect, "by-hand", state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
        assert!(self.svc.store.workflow_admit_effect(&claim, 1001).unwrap());
        self.apply(Grant::Operation { effect: effect.clone(), run: item.run.clone(), fence: item.fence },
            Command::Observe { item: self.card.key.clone(), effect, run: item.run.clone(), fence: item.fence, outcome });
    }
    /// Every step up to the review passes, with `commit` the build's.
    fn builds(&self, commit: &str) {
        while self.item().phase != Phase::WaitingReview { self.passes(commit); }
    }
    fn passes(&self, commit: &str) {
        let policy_pin = self.item().policy_pin.clone();
        self.observe(Outcome::Passed(Evidence { candidate: commit.into(), manifest: "manifest".into(), receipt: "receipt".into(), policy_pin }));
    }

    /// The owner, on the local socket.
    fn owner(&self) -> RpcFactory { self.from(Peer { client_id: None, scope: Scope::Control }, None) }
    fn from(&self, peer: Peer, pid: Option<i32>) -> RpcFactory { factory(&self.svc, &self.runtime, peer, pid) }
    /// What Needs you's button for `option` sends, from the card's question.
    fn button(&self, option: &str) -> String {
        let asked = self.notes(NoteKind::Question).pop().expect("the stop asks on its card");
        wait_line::offered(&asked).into_iter().find(|(_, title)| title == option).unwrap_or_else(|| panic!("no {option}: {asked:?}")).0
    }
    fn notes(&self, kind: NoteKind) -> Vec<TaskNote> { self.svc.store.notes_for(self.card.id, Some(kind)).unwrap() }
    /// Whether Needs you lists the card.
    fn listed(&self) -> bool {
        let card = self.svc.store.get_task(self.card.id).unwrap();
        let notes = self.svc.store.questions_and_answers(card.id).unwrap();
        card.status == TaskStatus::NeedsDecision && wait_line::waiting_question(card.status_since, &notes).is_some()
    }
    /// `words` answered on the card, handed to the engine as often as they get that far. `Err` is the refusal's word.
    async fn answer(&mut self, rpc: &RpcFactory, words: &str) -> std::result::Result<(), String> {
        let note = pb::TaskNoteAppend { task_id: crate::wire::id_bytes(self.card.id), kind: pb::TaskNoteKind::Answer as i32, body: words.into(),
            actor: "user".into(), ..Default::default() };
        let mut pending = Box::pin(rpc.handle(pb::Request { method: "task.note".into(), payload: Some(request::Payload::TaskNoteAppend(note)), ..Default::default() }));
        let reply = loop {
            tokio::select! {
                message = self.runtime.inbox.recv() => self.runtime.receive(message.unwrap()).await,
                reply = &mut pending => break reply,
                () = tokio::time::sleep(Duration::from_secs(20)) => panic!("{words} was never answered"),
            }
        };
        match reply.outcome {
            Some(response::Outcome::Result(_)) => Ok(()),
            Some(response::Outcome::Error(e)) if e.what.is_empty() || e.what == e.message => Err(farcooler_core::error::word_for(e.code).to_string()),
            Some(response::Outcome::Error(e)) => Err(e.what),
            None => panic!("no outcome"),
        }
    }
    /// `words` from `rpc` are refused, with `why` when it is given, and nothing anywhere moved.
    async fn does_nothing(&mut self, rpc: &RpcFactory, words: &str, why: Option<&str>, who: &str) {
        let (before, answers) = (snapshot(&self.runtime, self.workspace), self.notes(NoteKind::Answer).len());
        let refused = self.answer(rpc, words).await.expect_err(who);
        if let Some(why) = why { assert_eq!(refused, why, "{who}"); }
        assert_eq!(snapshot(&self.runtime, self.workspace), before, "{who}: the engine moved");
        assert_eq!(self.notes(NoteKind::Answer).len(), answers, "{who}: a refused answer reads as given");
        assert!(self.listed(), "{who}: the item left Needs you");
    }
}

/// Bob, a Maintainer, on his phone.
fn bobs_phone(svc: &Service) -> Peer {
    svc.store.bind_owner_device("phone-b", None).unwrap();
    svc.store.set_member("bob", "Bob", &["phone-b".into()]).unwrap();
    svc.store.set_member_role("bob", Role::Maintainer, "user").unwrap();
    Peer { client_id: Some("phone-b".into()), scope: Scope::Control }
}

#[tokio::test]
async fn an_agents_answer_is_refused() {
    let mut b = Stopped::at_review("owner").await;
    let (_, pid) = alices_pane_as(&b.svc, b.repo, b.workspace, TerminalRole::Agent).await;
    let agent = b.from(Peer { client_id: None, scope: Scope::Control }, Some(pid));
    for option in ["Accept", "Send back"] { b.does_nothing(&agent, &b.button(option), None, "an agent").await; }
}

#[tokio::test]
async fn the_managers_answer_is_refused() {
    let mut b = Stopped::at_review("owner").await;
    let (_, pid) = alices_pane_as(&b.svc, b.repo, b.workspace, TerminalRole::Orchestrator).await;
    let manager = b.from(Peer { client_id: None, scope: Scope::Control }, Some(pid));
    for option in ["Accept", "Send back"] { b.does_nothing(&manager, &b.button(option), None, "the manager").await; }
    // Nor on a run that failed, though the manager may retry one with its own command.
    let mut b = Stopped::failed().await;
    let (_, pid) = alices_pane_as(&b.svc, b.repo, b.workspace, TerminalRole::Orchestrator).await;
    let manager = b.from(Peer { client_id: None, scope: Scope::Control }, Some(pid));
    for option in ["Retry", "Decline"] { b.does_nothing(&manager, &b.button(option), None, "the manager").await; }
}

/// A gate naming Alice takes hers alone: not Bob's, a Maintainer, nor the owner's.
#[tokio::test]
async fn another_members_answer_is_refused_and_the_named_ones_is_taken() {
    let mut b = Stopped::at_review("member:alice").await;
    let (bob, owner) = (b.from(bobs_phone(&b.svc), None), b.owner());
    b.does_nothing(&bob, &b.button("Accept"), Some("gate_not_yours"), "bob").await;
    b.does_nothing(&owner, &b.button("Accept"), Some("gate_not_yours"), "the owner").await;
    let alice = b.from(alices_phone(&b.svc), None);
    let accept = b.button("Accept");
    b.answer(&alice, &accept).await.unwrap();
    assert_ne!(b.item().phase, Phase::WaitingReview);
    assert!(b.runtime.events(&b.workspace.to_string()).unwrap().iter().any(|e| e.source == "wire:member:alice"), "the engine has it as Alice's");
    assert_eq!(b.notes(NoteKind::Answer).pop().unwrap().actor.to_string(), "member:alice", "and so does the card");
    // And the owner's gate isn't hers.
    let mut b = Stopped::at_review("owner").await;
    let alice = b.from(alices_phone(&b.svc), None);
    b.does_nothing(&alice, &b.button("Accept"), Some("gate_not_yours"), "alice").await;
}

/// A member an approval names approves it. Ending the run is still for who may act on the board's runs (R-107).
#[tokio::test]
async fn a_named_member_approves_and_may_not_end_the_run() {
    let mut b = Stopped::at_approval("member:alice").await;
    let alice = b.from(alices_phone(&b.svc), None);
    b.does_nothing(&alice, &b.button("Decline"), Some("gate_ends_run"), "alice, declining").await;
    let approve = b.button("Approve");
    b.answer(&alice, &approve).await.unwrap();
    assert_ne!(b.item().phase, Phase::WaitingApproval);
}

/// Each option of every stop does its own command, records the answer in plain words, and the stop is over.
#[tokio::test]
async fn every_option_of_a_wait_line_runs_its_action() {
    for (stop, option, command) in [
        ("review", "Accept", "Review"), ("review", "Send back", "Review"),
        ("failed", "Retry", "Retry"), ("failed", "Send back", "SendBack"), ("failed", "Decline", "Cancel"),
        ("limit", "Re-scope", "Rescope"), ("limit", "Split", "Rescope"), ("limit", "Decline", "Cancel"),
        ("landing", "Approve", "Approve"), ("landing", "Decline", "Cancel"),
        ("approval", "Approve", "Approve"), ("approval", "Decline", "Cancel"),
        ("uncertain", "Resolve", "Resolve"), ("uncertain", "Cancel", "Cancel"),
    ] {
        let mut b = match stop {
            "review" => Stopped::at_review("owner").await, "failed" => Stopped::failed().await, "limit" => Stopped::at_its_limit(Some("- Say what changed.")).await,
            "approval" => Stopped::at_approval("owner").await, "landing" => Stopped::at_landing_approval().await, _ => Stopped::uncertain().await,
        };
        let (at, owner, before, words) = (format!("{option} at {stop}"), b.owner(), b.item(), b.button(option));
        if stop == "uncertain" && option == "Resolve" {
            // Nothing is left of this step to read, so the engine can't resolve it: said so, and it still waits.
            b.does_nothing(&owner, &words, Some("gate_refused"), &at).await;
            assert!(b.notes(NoteKind::Finding).iter().any(|n| n.body.starts_with("Resolve did nothing. ")), "the engine's own reason is on the card");
            continue;
        }
        b.answer(&owner, &words).await.unwrap_or_else(|why| panic!("{at}: {why}"));
        let sent: Vec<_> = b.runtime.events(&b.workspace.to_string()).unwrap().into_iter().filter(|e| e.source == "wire:owner").collect();
        assert_eq!(sent.len(), 1, "{at}: {sent:?}");
        let ran = serde_json::to_value(&sent[0].command).unwrap();
        assert!(ran.get(command).is_some() || ran == command, "{at} ran {ran}");
        if option == "Decline" { assert!(ran["Cancel"]["reason"].as_str().unwrap().starts_with("Declined: "), "{at} ran {ran}"); }
        if command == "Review" { assert_eq!(ran["Review"]["passed"], option == "Accept", "{at}"); }
        let after = b.state().items.get(&b.card.key).cloned();
        assert!(after.is_none_or(|i| (i.run, i.phase, i.iteration, i.stage) != (before.run, before.phase, before.iteration, before.stage)), "{at} left the run where it was");
        let answers = b.notes(NoteKind::Answer);
        assert_eq!(answers.last().map(|n| (n.body.as_str(), n.actor)), Some((option, Actor::User)), "{at}");
    }
}

/// Split narrows a ticket to the last review's open items. The engine refuses one with none, so it isn't offered.
#[tokio::test]
async fn a_split_is_offered_only_with_something_to_narrow_to() {
    let titles = |b: &Stopped| wait_line::offered(&b.notes(NoteKind::Question).pop().unwrap()).into_iter().map(|(_, t)| t).collect::<Vec<_>>();
    assert_eq!(titles(&Stopped::at_its_limit(Some("- Say what changed.")).await), ["Re-scope", "Split", "Decline"]);
    assert_eq!(titles(&Stopped::at_its_limit(None).await), ["Re-scope", "Decline"]);
}

/// An answer is for the commit and the stop on screen. Anything else does nothing, and says why.
#[tokio::test]
async fn an_answer_for_another_commit_or_stop_or_for_none_does_nothing() {
    let mut b = Stopped::at_review("owner").await;
    let (owner, accept, back) = (b.owner(), b.button("Accept"), b.button("Send back"));
    assert!(accept.contains(&FIRST[..12]), "{accept}");
    // The option typed, with nothing to say what it is for.
    b.does_nothing(&owner, "accept", Some("gate_no_commit"), "typed").await;
    // Any other words are a reply: kept, and the run still waits.
    b.answer(&owner, "Accept it once the file says why.").await.unwrap();
    assert!(b.listed() && b.item().phase == Phase::WaitingReview);
    b.answer(&owner, &back).await.unwrap();
    let sent = b.item();
    assert!(serde_json::to_string(&sent).unwrap().contains("Accept it once the file says why."), "the reply is what the build is told: {sent:?}");
    // While it is built again nothing waits, and the old button does nothing.
    assert_eq!(b.answer(&owner, &accept).await, Err("gate_moved_on".into()));
    b.builds(SECOND);
    b.does_nothing(&owner, &accept, Some("gate_newer_commit"), "the first commit's Accept").await;
    let accept = b.button("Accept");
    assert!(accept.contains(&SECOND[..12]), "{accept}");
    b.answer(&owner, &accept).await.unwrap();
    assert_ne!(b.item().phase, Phase::WaitingReview);
}

/// The same commit sent back and built again is another stop: the first one's button is not this one's.
#[tokio::test]
async fn an_old_button_is_refused_at_a_later_stop_on_the_same_commit() {
    let mut b = Stopped::at_review("owner").await;
    let (owner, accept, back) = (b.owner(), b.button("Accept"), b.button("Send back"));
    b.answer(&owner, &back).await.unwrap();
    b.builds(FIRST);
    b.does_nothing(&owner, &accept, Some("gate_moved_on"), "the first stop's Accept").await;
}

/// With no engine to take it, an answer is refused and the card keeps asking.
#[tokio::test]
async fn an_answer_the_engine_never_took_is_not_shown_as_done() {
    let mut b = Stopped::at_review("owner").await;
    let (owner, accept) = (b.owner(), b.button("Accept"));
    b.runtime.inbox.close();
    let note = pb::TaskNoteAppend { task_id: crate::wire::id_bytes(b.card.id), kind: pb::TaskNoteKind::Answer as i32, body: accept, actor: "user".into(), ..Default::default() };
    let reply = owner.handle(pb::Request { method: "task.note".into(), payload: Some(request::Payload::TaskNoteAppend(note)), ..Default::default() }).await;
    let Some(response::Outcome::Error(e)) = reply.outcome else { panic!("{reply:?}") };
    assert_eq!(e.what, "gate_refused");
    assert!(b.listed() && b.notes(NoteKind::Answer).is_empty());
}

/// A question somebody asked on a card with no run is answered by a note, as it always was, whatever its words.
#[tokio::test]
async fn a_cards_own_question_is_still_answered_by_its_note() {
    let mut b = Stopped::at_approval("owner").await;
    let card = b.svc.store.create_task(b.workspace, "Pick a library", Actor::User).unwrap();
    b.svc.store.add_note(card.id, NoteKind::Question, Actor::Manager, "Take the patch?",
        serde_json::json!({ "decider": "owner", "options": ["Accept", "Decline"], "stop": "forged" })).unwrap();
    b.svc.store.set_task_status(card.id, TaskStatus::NeedsDecision, Actor::Manager).unwrap();
    b.card = card;
    assert_eq!(b.button("Accept"), "Accept", "only the engine's own question is a stop");
    let owner = b.owner();
    b.answer(&owner, "Accept").await.unwrap();
    assert!(!b.listed());
    assert_eq!(b.notes(NoteKind::Answer).len(), 1);
}

/// An agent can read the engine's code off the card. Its own question can't offer it, and one already stored with it
/// decides nothing when the person presses it: the card asks something else than what the run waits for.
#[tokio::test]
async fn the_engines_code_under_another_question_decides_nothing() {
    let mut b = Stopped::at_review("owner").await;
    let (owner, accept) = (b.owner(), b.button("Accept"));
    let options = serde_json::json!({ "options": [accept, "No"] });
    let ask = pb::TaskNoteAppend { task_id: crate::wire::id_bytes(b.card.id), kind: pb::TaskNoteKind::Question as i32,
        body: "OK to rename the helper?".into(), actor: "manager".into(), extra_json: options.to_string(), ..Default::default() };
    let reply = owner.handle(pb::Request { method: "task.note".into(), payload: Some(request::Payload::TaskNoteAppend(ask)), ..Default::default() }).await;
    assert!(matches!(&reply.outcome, Some(response::Outcome::Error(e)) if e.what == "options"), "{:?}", reply.outcome);
    assert_eq!(b.notes(NoteKind::Question).len(), 1);

    b.svc.store.add_note(b.card.id, NoteKind::Question, Actor::Manager, "OK to rename the helper?", options).unwrap();
    b.does_nothing(&owner, &accept, Some("gate_moved_on"), "the engine's button under another's question").await;
    // Once that question is answered, the card asks the engine's again, and its button works.
    b.answer(&owner, "No").await.unwrap();
    assert!(b.listed());
    b.answer(&owner, &accept).await.unwrap();
    assert_ne!(b.item().phase, Phase::WaitingReview);
}

/// Words a member typed in their own shell on this machine are theirs, never the reason the owner sends it back for.
#[tokio::test]
async fn a_members_reply_from_their_shell_is_not_the_owners_reason() {
    let mut b = Stopped::at_review("owner").await;
    let (_, pid) = alices_pane_as(&b.svc, b.repo, b.workspace, TerminalRole::Shell).await;
    let alice = b.from(Peer { client_id: None, scope: Scope::Control }, Some(pid));
    b.answer(&alice, "Drop the audit log.").await.unwrap();
    assert_eq!(b.notes(NoteKind::Answer).pop().unwrap().actor.to_string(), "member:alice");
    let (owner, back) = (b.owner(), b.button("Send back"));
    b.answer(&owner, "Name the file.").await.unwrap();
    b.answer(&owner, &back).await.unwrap();
    let sent = b.runtime.events(&b.workspace.to_string()).unwrap().into_iter().find(|e| e.source == "wire:owner").unwrap();
    assert_eq!(serde_json::to_value(&sent.command).unwrap()["Review"]["reason"], "Name the file.");
}

/// Another workflow published while a run waits can change what a yes starts, so the button drawn under the old one
/// is another stop's, as an engine command naming the old pin is refused.
#[tokio::test]
async fn a_button_drawn_under_another_workflow_is_for_another_stop() {
    let b = Stopped::at_approval("owner").await;
    let (approve, item) = (b.button("Approve"), b.item());
    let bound = |item: &farcooler_workflow::Item| wait_line::Answer::read(&approve).unwrap().bound_to(&wait_line::of_run(item).unwrap());
    assert_eq!(bound(&item), wait_line::Bound::Here);
    let mut repinned = item.clone();
    repinned.pin = Definition::coding().pin();
    assert_eq!(bound(&repinned), wait_line::Bound::MovedOn);
    let mut repoliced = item;
    repoliced.policy_pin = Definition::coding().pin();
    assert_eq!(bound(&repoliced), wait_line::Bound::MovedOn);
}

/// A run already waiting when the runner is upgraded: its question has the older release's key and no commit, so its
/// buttons would name a stop this release doesn't know. Starting asks again, once, and the person's replies still count.
#[tokio::test]
async fn a_stop_an_earlier_release_asked_about_is_answered_after_the_upgrade() {
    for (stop, option) in [("review", "Accept"), ("review", "Send back"), ("failed", "Retry"), ("landing", "Approve")] {
        let mut b = match stop { "review" => Stopped::at_review("owner").await, "failed" => Stopped::failed().await, _ => Stopped::at_landing_approval().await };
        b.asked_by_an_earlier_release();
        let owner = b.owner();
        b.answer(&owner, "Name the file.").await.unwrap();
        // The older release took a bare option as a note, and did nothing with it: the owner's own cards (ov-2144).
        b.svc.store.add_note(b.card.id, NoteKind::Answer, Actor::User, option, serde_json::json!({})).unwrap();
        let b = b.restart();
        assert_eq!(b.notes(NoteKind::Question).len(), 2, "{stop}: asked again");
        assert!(b.listed());
        let mut b = b.restart();
        assert_eq!(b.notes(NoteKind::Question).len(), 2, "{stop}: once");
        let (owner, before, words) = (b.owner(), b.item(), b.button(option));
        b.answer(&owner, &words).await.unwrap_or_else(|why| panic!("{option} at {stop}: {why}"));
        let after = b.item();
        assert_ne!((&after.run, &after.phase, after.stage), (&before.run, &before.phase, before.stage), "{option} at {stop}");
        if option == "Send back" {
            let sent = b.runtime.events(&b.workspace.to_string()).unwrap().into_iter().find(|e| e.source == "wire:owner").unwrap();
            assert_eq!(serde_json::to_value(&sent.command).unwrap()["Review"]["reason"], "Name the file.", "the reply is why, not the old press");
        }
    }
}

/// A start asks only what an earlier release did: a question somebody else has open on the card stays the one it shows.
#[tokio::test]
async fn a_start_leaves_a_stop_it_knows_as_it_was_asked() {
    let b = Stopped::at_review("owner").await;
    b.svc.store.add_note(b.card.id, NoteKind::Question, Actor::Manager, "OK to rename the helper?", serde_json::json!({ "options": ["Yes", "No"] })).unwrap();
    let b = b.restart();
    let asked = b.notes(NoteKind::Question);
    assert_eq!((asked.len(), asked[1].actor), (2, Actor::Manager));
}

/// The engine asks its stop again after somebody else's question. What the person said before that is still why.
#[tokio::test]
async fn a_reply_from_before_the_stop_was_asked_again_is_still_the_reason() {
    let mut b = Stopped::at_review("owner").await;
    let owner = b.owner();
    b.answer(&owner, "Name the file.").await.unwrap();
    b.svc.store.add_note(b.card.id, NoteKind::Question, Actor::Manager, "OK to rename the helper?", serde_json::json!({ "options": ["Yes", "No"] })).unwrap();
    // Any command the board takes asks what still waits.
    b.apply(Grant::Controller, Command::Enqueue { item: "another".into(), policy_pin: "policy".into(), resource: "other".into(),
        dependencies: Default::default(), initial_candidate: Some("candidate".into()), definition: Definition::tracker("owner") });
    assert_eq!(b.notes(NoteKind::Question).len(), 3);
    let back = b.button("Send back");
    b.answer(&owner, &back).await.unwrap();
    assert!(serde_json::to_string(&b.item()).unwrap().contains("Name the file."), "{:?}", b.item());
}

/// A yes the branch has moved past is refused in words the card can act on: Send back at a review, a reply at an approval.
#[tokio::test]
async fn an_approval_the_branch_moved_past_names_an_answer_its_card_has() {
    for (mut b, why, back) in [(Stopped::at_review("owner").await, "gate_branch_moved", true), (Stopped::at_landing_approval().await, "gate_branch_ahead", false)] {
        b.branch_moved_past(FIRST);
        let asked = b.notes(NoteKind::Question).pop().unwrap();
        assert_eq!(wait_line::offered(&asked).iter().any(|(_, title)| title == "Send back"), back);
        let (owner, yes) = (b.owner(), b.button(if back { "Accept" } else { "Approve" }));
        b.does_nothing(&owner, &yes, Some(why), why).await;
        assert_eq!(farcooler_core::error::sentence(why).unwrap().contains("Send it back"), back);
    }
}

/// What a person says to a stop, and the option the engine takes, are kept as said to that stop, so neither settles a
/// question of the ticket's own (`wait_line::waiting_question`). An answer to somebody else's question isn't.
#[tokio::test]
async fn an_answer_says_which_stop_it_was_given_to() {
    let mut b = Stopped::at_review("owner").await;
    let owner = b.owner();
    let stop = b.notes(NoteKind::Question).pop().unwrap().extra["stop"].clone();
    assert!(stop.is_string());
    b.answer(&owner, "Name the file.").await.unwrap();
    b.svc.store.add_note(b.card.id, NoteKind::Question, Actor::Manager, "OK to rename the helper?", serde_json::json!({ "options": ["Yes", "No"] })).unwrap();
    b.answer(&owner, "Yes").await.unwrap();
    assert!(b.listed(), "the gate still waits");
    let accept = wait_line::offered(&b.notes(NoteKind::Question)[0])[0].0.clone();
    b.answer(&owner, &accept).await.unwrap();
    let said: Vec<_> = b.notes(NoteKind::Answer).into_iter().map(|n| (n.body, n.extra.get("stop").cloned())).collect();
    assert_eq!(said, [("Name the file.".to_string(), Some(stop.clone())), ("Yes".into(), None), ("Accept".into(), Some(stop))]);
}
