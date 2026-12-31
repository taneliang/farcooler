//! ov-1583: a Claude builder that ends its turn and sits at its prompt while only background shells run is between
//! turns. The ov-1580 builder committed, ended its turn beside a wait loop it had backgrounded, and showed Stalled for
//! 35 minutes; a message to it stayed queued, since its screen read as working.
use super::*;
use farcooler_protocol::v1::{self as pb, request, result};
use farcooler_store::models::Actor;

use super::super::scripted_agent::{Agent, Step, step};
use serde_json::json;

/// The scripted agent sits at its empty prompt once its step has done what it says: a claude with background shells
/// counted on its mode line, or with nothing beside it.
pub(super) struct AtPrompt { pub(super) dir: tempfile::TempDir, pub(super) runtime: Runtime, pub(super) binding: Binding,
    pub(super) command: CodingCommand, pub(super) fake: tests::Fake, pub(super) svc: std::sync::Arc<crate::service::Service>,
    pub(super) _service_dir: crate::test_support::ScratchDir, pub(super) task: String, pub(super) workspace: Uuid }

pub(super) async fn at_prompt(build: Step) -> AtPrompt { at_prompt_of("claude", build).await }

/// `name` is the agent, and `build` the whole of its build.
async fn at_prompt_of(name: &str, build: Step) -> AtPrompt { at_prompt_in("pass", name, build).await }

/// In the scripted agent's `mode`.
async fn at_prompt_in(mode: &str, name: &str, build: Step) -> AtPrompt { at_prompt_for("build", mode, name, build).await }

/// Its `work` is the "build", or the "review" of the scripted agent's own.
async fn at_prompt_for(work: &'static str, mode: &str, name: &str, does: Step) -> AtPrompt {
    let (dir, mut runtime, fake) = tests::native_agent(mode, name).await;
    fake.agents().before(work, does);
    let (service_dir, svc, repo) = crate::test_support::fixture().await;
    runtime.store = svc.store.clone();
    let ws = svc.store.ensure_main_workspace(repo).unwrap();
    let task = svc.store.create_task(ws.id, "Build beside a background shell", Actor::User).unwrap();
    let workspace = ws.id.to_string();
    let review = work == "review";
    let definition = if review { super::super::gate_tests::definition(&runtime) } else { runtime.configured_definition().unwrap() };
    super::super::tests::enqueue(&mut runtime, &workspace, &task.key, definition);
    runtime.pump(2).await.unwrap();
    for time in 3..20 {
        let item = &runtime.state(&workspace).unwrap().unwrap().items[&task.key];
        if !review || item.definition.stages[item.stage].id == "agent-review" { break; }
        runtime.pump(time).await.unwrap();
    }
    let state = runtime.state(&workspace).unwrap().unwrap();
    let effect = runtime.store.workflow_outbox(&workspace).unwrap().into_iter().find(|s| s.active).unwrap().effect;
    let claim = runtime.store.workflow_claim_effect(&workspace, &effect.id, "idle-beside-shells", state.revision,
        state.epoch, 10, 100).unwrap().unwrap();
    let base = runtime.pin_base(&workspace, &effect).await.unwrap();
    assert!(runtime.store.workflow_admit_effect(&claim, 10).unwrap());
    let binding = Binding::new(&workspace, &effect, claim.resource_generation, state.items[&task.key].iteration, &base);
    let mut command = runtime.exec.coding_command(&binding).unwrap();
    command.timeout_ms = 20_000;
    AtPrompt { dir, runtime, binding, command, fake, svc, _service_dir: service_dir, task: task.key, workspace: ws.id }
}

async fn commit(agent: &Agent, text: &str) {
    std::fs::write(agent.path("result.txt"), text).unwrap();
    agent.commit(Path::new("result.txt"), text).await;
}

/// A `Stop` whose hook can't carry a follow-up, so what the agent is told is typed at its prompt.
async fn stop(agent: &Agent) { assert_eq!(agent.ask("Stop", &[], json!({})).await, json!({})); }

/// End the turn at the prompt, beside a wait loop it backgrounded when `shells`, and take what is typed there.
async fn ends_turn(agent: &Agent, shells: bool, heard: bool) -> String {
    if shells { std::fs::write(agent.shared("shell"), agent.backgrounds_a_shell().await.to_string()).unwrap(); }
    if heard { stop(agent).await; }
    agent.at_prompt(if shells { 2 } else { 0 }).await
}

/// The turn a typed message starts, to its commit.
async fn takes(agent: &Agent, message: &str, commits: &str) {
    agent.hook("UserPromptSubmit", json!({ "prompt": message })).await;
    commit(agent, commits).await;
    stop(agent).await;
}

fn shell_of(dir: &tempfile::TempDir) -> i32 {
    std::fs::read_to_string(dir.path().join("shell")).unwrap().parse().unwrap()
}

/// Commits, then ends its turn beside a shell and stays there.
fn commits_beside_a_shell() -> Step {
    step(|agent| async move {
        commit(&agent, "candidate beside a shell").await;
        ends_turn(&agent, true, true).await;
        None
    })
}

/// A build that committed and ended its turn with only background shells left is finished: the engine ends the
/// shells and the step completes, well inside its time limit.
#[tokio::test]
async fn a_committed_claude_build_at_its_prompt_beside_shells_finishes_and_its_shells_end() {
    let AtPrompt { dir, runtime, binding, command, fake, _service_dir, .. } = at_prompt(commits_beside_a_shell()).await;
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let started = tokio::time::Instant::now();
    let completion = runtime.exec.run_native(&binding, &command, cancelled).await.unwrap();
    let log = std::fs::read_to_string(runtime.process_log(&binding)).unwrap_or_default();
    assert_eq!(completion.code, Some(0), "the build should have finished at its prompt: {log}");
    assert!(started.elapsed() < Duration::from_secs(15), "it waited for its turn limit: {:?}", started.elapsed());
    let shell = shell_of(&dir);
    assert!(fake.gone(shell), "the background shell (PID {shell}) outlived the build");
}

/// ov-1770: while a committed build waits at its prompt beside a shell, its tree is read every few seconds, not on every
/// 250 ms look. Each read is a `git status --untracked-files=all` and a `rev-list`, fsynced to the step's receipt; on
/// carson one such build ran them four times a second.
#[tokio::test]
async fn a_committed_claude_build_beside_shells_reads_its_tree_every_few_seconds() {
    let AtPrompt { dir: _dir, runtime, binding, command, fake: _fake, _service_dir, .. } = at_prompt(commits_beside_a_shell()).await;
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let started = tokio::time::Instant::now();
    let completion = runtime.exec.run_native(&binding, &command, cancelled).await.unwrap();
    let waited = started.elapsed();
    assert_eq!(completion.code, Some(0), "{}", std::fs::read_to_string(runtime.process_log(&binding)).unwrap_or_default());
    let receipts = runtime.process_log(&binding).parent().unwrap().to_path_buf();
    let git = std::fs::read_to_string(receipts.join(format!("{}.git.jsonl", binding.effect.id))).unwrap_or_default();
    let reads = git.lines().filter(|line| line.contains(r#""status","--porcelain""#)).count();
    // Once as the turn ends, once every 5 s while it waits, and about once more as it settles. A look every 250 ms
    // read it four times a second on an idle host, and as often as each read finished (about a second) on a busy one.
    let allowed = 2 + waited.as_secs() as usize / 5;
    eprintln!("the tree was read {reads} times in {waited:?}");
    assert!(reads <= allowed, "the tree was read {reads} times in {waited:?}, more than {allowed}");
}

/// A message to a build sitting at its prompt beside a running shell is typed in and submitted at once, not kept
/// queued for a turn's end that has already happened.
#[tokio::test]
async fn a_message_to_a_claude_build_at_its_prompt_beside_shells_is_submitted_at_once() {
    let AtPrompt { dir, mut runtime, binding, command, fake, svc, _service_dir, task, workspace } = at_prompt(step(|agent| async move {
        // Nothing committed yet: the engine keeps the build for its next turn (ov-1090).
        std::fs::write(agent.path("result.txt"), "started before the wait").unwrap();
        let message = ends_turn(&agent, true, true).await;
        assert!(message.contains("Use the new API"), "{message}");
        takes(&agent, &message, "steered candidate").await;
        agent.sleep(Duration::from_secs(30)).await;
        None
    })).await;
    let waiting = std::sync::Arc::new(tokio::sync::Notify::new());
    runtime.seams.native_unfinished_waiting = Some(waiting.clone());
    let watcher = crate::watch::Watcher::new(svc.clone());
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let steer = async {
        // The engine read the build as at its prompt, with its work uncommitted. Send while the turn runs: the
        // message is admitted by the live run.
        tokio::time::timeout(std::time::Duration::from_secs(15), waiting.notified()).await
            .expect("the engine never read the build as at its prompt");
        let sent = watcher.message_send(pb::Request { method: "message.send".into(),
            payload: Some(request::Payload::MessageSend(pb::MessageSend {
                to: task.clone(), text: "Use the new API".into(), actor: "manager".into(),
                workspace_id: workspace.as_bytes().to_vec().into(), ..Default::default()
            })), ..Default::default()
        }, crate::people::Person::Owner).await.unwrap();
        assert!(matches!(sent, result::Value::MessageSent(_)));
    };
    let (completion, ()) = tokio::join!(runtime.exec.run_native(&binding, &command, cancelled), steer);
    let log = std::fs::read_to_string(runtime.process_log(&binding)).unwrap_or_default();
    assert_eq!(completion.unwrap().code, Some(0), "{log}");
    assert_eq!(std::fs::read_to_string(runtime.tree(&binding).join("result.txt")).unwrap(), "steered candidate",
        "the message was never submitted at the prompt");
    assert!(svc.store.pending_message_wakes().unwrap().is_empty());
    let shell = shell_of(&dir);
    assert!(fake.gone(shell), "the background shell (PID {shell}) outlived the build");
}

/// A builder that finished a turn and sits at an empty prompt, nothing running beside it, gets a message typed
/// (ov-1729). Three on carson waited over 30 minutes: Claude on Linux writes its registry's `procStart` as clock
/// ticks, which read as a stale file, so the prompt was never proven idle (`claude_registry` tests that).
/// And one whose `Stop` was never heard gets it too.
#[tokio::test]
async fn a_message_to_an_idle_claude_build_is_typed_whether_or_not_its_stop_was_heard() {
    for stop_heard in [true, false] {
        let AtPrompt { dir: _dir, runtime, binding, mut command, svc, _service_dir, task, workspace, fake: _fake } =
            at_prompt(step(move |agent| async move {
                std::fs::write(agent.path("result.txt"), "started, not committed").unwrap();
                let message = ends_turn(&agent, false, stop_heard).await;
                assert!(message.contains("Use the new API"), "{message}");
                takes(&agent, &message, "steered candidate").await;
                agent.sleep(Duration::from_secs(30)).await;
                None
            })).await;
        command.timeout_ms = 60_000;
        let watcher = crate::watch::Watcher::new(svc.clone());
        let (_cancel, cancelled) = tokio::sync::watch::channel(false);
        let steer = async {
            tokio::time::timeout(Duration::from_secs(15), async {
                while !std::fs::read_to_string(runtime.process_log(&binding)).unwrap_or_default().contains("? for shortcuts") {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }).await.expect("the builder never drew its empty prompt");
            watcher.message_send(pb::Request { method: "message.send".into(),
                payload: Some(request::Payload::MessageSend(pb::MessageSend {
                    to: task.clone(), text: "Use the new API".into(), actor: "manager".into(),
                    workspace_id: workspace.as_bytes().to_vec().into(), ..Default::default()
                })), ..Default::default()
            }, crate::people::Person::Owner).await.unwrap();
            let sent = tokio::time::Instant::now();
            while !svc.store.pending_message_wakes().unwrap().is_empty() {
                assert!(sent.elapsed() < Duration::from_secs(20), "stop heard {stop_heard}: the message stayed queued");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        let (completion, ()) = tokio::join!(runtime.exec.run_native(&binding, &command, cancelled), steer);
        let log = std::fs::read_to_string(runtime.process_log(&binding)).unwrap_or_default();
        assert_eq!(completion.unwrap().code, Some(0), "stop heard {stop_heard}: {log}");
        assert_eq!(std::fs::read_to_string(runtime.tree(&binding).join("result.txt")).unwrap(), "steered candidate",
            "stop heard {stop_heard}: the message was never submitted at the prompt");
    }
}

/// A builder that ends its turns with the work left for a person. Once told, it keeps what it was told in `told`,
/// and commits when `commits`.
fn leaves_it_for_a_person(shells: bool, stop_heard: bool, commits: bool) -> Step {
    step(move |agent| async move {
        std::fs::write(agent.path("result.txt"), "still to do: test and commit").unwrap();
        // A `Stop` lost on the way (ov-1729): the first turn ends at the prompt with none heard.
        let mut message = ends_turn(&agent, shells, stop_heard).await;
        loop {
            use std::io::Write;
            let told = agent.shared("told");
            writeln!(std::fs::File::options().create(true).append(true).open(told).unwrap(), "{message}").unwrap();
            agent.hook("UserPromptSubmit", json!({ "prompt": message })).await;
            if commits { commit(&agent, "finished when told").await; } else { std::fs::write(agent.shared("again"), "").unwrap(); }
            message = ends_turn(&agent, shells, true).await;
        }
    })
}

/// ov-1730: an idle builder with an unfinished step is told to finish it, and the step ends when it does.
#[tokio::test]
async fn an_idle_builder_with_an_unfinished_step_is_told_to_finish_it_and_does() {
    for (name, mode, stop_heard) in [("claude", "shells", true), ("claude", "idle", true), ("claude", "idle", false),
        ("codex", "idle", true)] {
        let AtPrompt { dir, mut runtime, binding, command, fake: _fake, _service_dir, .. } =
            at_prompt_of(name, leaves_it_for_a_person(mode == "shells", stop_heard, true)).await;
        super::super::native_messages::NUDGE_AFTER_FOR.set(Duration::from_secs(1));
        // The long quiet wait, as in a real build: only being told can finish this one inside its time limit.
        runtime.seams.native_unfinished_waiting = Some(Default::default());
        let (_cancel, cancelled) = tokio::sync::watch::channel(false);
        let completion = runtime.exec.run_native(&binding, &command, cancelled).await.unwrap();
        let log = std::fs::read_to_string(runtime.process_log(&binding)).unwrap_or_default();
        assert_eq!(completion.code, Some(0), "{name} {mode} {stop_heard}: {log}");
        let told = std::fs::read_to_string(dir.path().join("told")).unwrap_or_default();
        assert_eq!(told, format!("{}\n", super::super::native_messages::FINISH_STEP), "{name} {mode} {stop_heard}");
        assert_eq!(std::fs::read_to_string(runtime.tree(&binding).join("result.txt")).unwrap(), "finished when told");
    }
}

/// One that goes idle again, still unfinished, is not told a second time.
#[tokio::test]
async fn an_idle_builder_is_told_to_finish_only_once() {
    let AtPrompt { dir, mut runtime, binding, command, fake: _fake, _service_dir, .. } =
        at_prompt(leaves_it_for_a_person(true, true, false)).await;
    super::super::native_messages::NUDGE_AFTER_FOR.set(Duration::from_secs(1));
    runtime.seams.native_unfinished_waiting = Some(Default::default());
    let (cancel, cancelled) = tokio::sync::watch::channel(false);
    let watch = async {
        let again = super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(15),
            Duration::from_millis(20), || dir.path().join("again").exists()).await;
        // Several times as long as it took to be told the first time.
        tokio::time::sleep(Duration::from_secs(5)).await;
        cancel.send_replace(true);
        again
    };
    let (completion, again) = tokio::join!(runtime.exec.run_native(&binding, &command, cancelled), watch);
    completion.unwrap();
    assert!(again, "the builder was never told");
    assert_eq!(std::fs::read_to_string(dir.path().join("told")).unwrap().lines().count(), 1);
}

impl AtPrompt {
    /// Send `text` to the build's agent as its orchestrator, and have what its sender is told.
    async fn message(&self, watcher: &crate::watch::Watcher, text: &str) -> (pb::MessageDelivery, String) {
        let sent = watcher.message_send(pb::Request { method: "message.send".into(),
            payload: Some(request::Payload::MessageSend(pb::MessageSend {
                to: self.task.clone(), text: text.into(), actor: "manager".into(),
                workspace_id: self.workspace.as_bytes().to_vec().into(), ..Default::default()
            })), ..Default::default()
        }, crate::people::Person::Owner).await.unwrap();
        let result::Value::MessageSent(sent) = sent else { panic!("not a sent message") };
        (sent.delivery(), sent.detail)
    }
    /// Once the agent has drawn a prompt holding `text`.
    async fn drew(&self, text: &str) {
        let log = self.runtime.process_log(&self.binding);
        assert!(super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(20), Duration::from_millis(20),
            || std::fs::read_to_string(&log).unwrap_or_default().contains(text)).await, "the agent never drew {text:?}");
    }
}

/// Leaves its work uncommitted, sits at its prompt, and commits as the message typed there says.
fn waits_for_direction(stop_heard: bool) -> Step {
    step(move |agent| async move {
        std::fs::write(agent.path("result.txt"), "started, not committed").unwrap();
        let message = ends_turn(&agent, false, stop_heard).await;
        assert!(message.contains("Use the new API"), "{message}");
        takes(&agent, &message, "steered candidate").await;
        agent.sleep(Duration::from_secs(30)).await;
        None
    })
}

/// ov-1749: an agent idle at its prompt with its real `farcooler hook wait` running is typed a message, and its sender
/// hears it was delivered. It is too once the runner's `current` CLI moved to another release while the agent ran, and
/// the one its waiter was started from is gone. The waiter's mailbox isn't how an engine agent is told, so nothing is
/// left there to arrive twice.
#[tokio::test]
async fn a_message_reaches_an_idle_agent_beside_its_real_hook_wait_also_after_an_update() {
    use farcooler_agent_hooks::mailbox::{Mailbox, pid_alive};
    let cli = farcooler_core::scratch::cargo_profile(&std::env::current_exe().unwrap()).unwrap().join("farcooler");
    assert!(cli.is_file(), "build the real hook CLI first: cargo build -p farcooler-cli --bin farcooler");
    for updated in [false, true] {
        let waiting: std::sync::Arc<std::sync::Mutex<Option<std::process::Child>>> = Default::default();
        let waiter = waiting.clone();
        let mut at = at_prompt(step(move |agent| {
            let waiter = waiter.clone();
            async move {
                std::fs::write(agent.path("result.txt"), "started, not committed").unwrap();
                *waiter.lock().unwrap() = Some(agent.pinned_waiter("Stop").await);
                // Its work is uncommitted, so its Stop is answered with a request to commit (ov-2213). Claude takes
                // that as another turn and ends it too, until it isn't asked again.
                while agent.pinned_hook("Stop", json!({})).await.is_some() {}
                let message = agent.at_prompt(0).await;
                assert!(message.contains("Use the new API"), "{message}");
                takes(&agent, &message, "steered candidate").await;
                agent.sleep(Duration::from_secs(30)).await;
                None
            }
        })).await;
        // The long quiet wait, so the unfinished step doesn't end before the message is sent.
        at.runtime.seams.native_unfinished_waiting = Some(Default::default());
        // The standalone runner's layout: hooks run `current`, a link an update points at the next release.
        let (releases, current) = (at.dir.path().join("releases"), at.dir.path().join("current"));
        for release in ["6710-old", "6752-new"] {
            std::fs::create_dir_all(releases.join(release)).unwrap();
            std::os::unix::fs::symlink(&cli, releases.join(release).join(crate::hook_install::binary_path())).unwrap();
        }
        std::os::unix::fs::symlink(releases.join("6710-old"), &current).unwrap();
        let CodingHarness::Native { settings: Some(settings), .. } = &at.runtime.coding.as_ref().unwrap().harness else { unreachable!() };
        let settings = settings.path.to_string_lossy().into_owned();
        at.command.environment.insert("TEST_AGENT_SETTINGS".into(), settings);
        at.command.environment.insert("PATH".into(), format!("{}:/usr/bin:/bin", current.display()));
        let mailbox = Mailbox::of_session(&at.runtime.root.join("mailbox"), &terminal(&at.binding).to_string()).unwrap();
        let watcher = crate::watch::Watcher::new(at.svc.clone());
        let (_cancel, cancelled) = tokio::sync::watch::channel(false);
        let steer = async {
            at.drew("? for shortcuts").await;
            // Not the screen alone: until the engine has read the turn's end, the agent is rightly "queued" for.
            let id = terminal(&at.binding);
            assert!(super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(20), Duration::from_millis(20),
                || crate::engine_steering::reach_now(id) == Some(crate::engine_steering::Reach::AtPrompt)).await,
                "the engine never read the agent as at its prompt");
            assert!(super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(20), Duration::from_millis(20),
                || mailbox.waiter(&pid_alive).is_some()).await, "the real waiter never took the mailbox");
            if updated {
                std::fs::remove_file(&current).unwrap();
                std::os::unix::fs::symlink(releases.join("6752-new"), &current).unwrap();
                std::fs::remove_dir_all(releases.join("6710-old")).unwrap();
            }
            let asked = tokio::time::Instant::now();
            let told = at.message(&watcher, "Use the new API").await;
            assert!(asked.elapsed() < Duration::from_secs(60));
            assert!(mailbox.waiter(&pid_alive).is_some(), "the waiter was still waiting when the message was typed");
            assert_eq!(std::fs::read_dir(mailbox.dir().join("new")).unwrap().count(), 0, "nothing is left to arrive twice");
            told
        };
        let (completion, told) = tokio::join!(at.runtime.exec.run_native(&at.binding, &at.command, cancelled), steer);
        let log = std::fs::read_to_string(at.runtime.process_log(&at.binding)).unwrap_or_default();
        // The waiter leaves with its mailbox.
        std::fs::remove_dir_all(mailbox.dir()).unwrap();
        let mut waiter = waiting.lock().unwrap().take().expect("a waiter");
        tokio::task::spawn_blocking(move || waiter.wait().unwrap()).await.unwrap();
        assert_eq!(told, (pb::MessageDelivery::Delivered, String::new()), "updated {updated}: {log}");
        assert_eq!(completion.unwrap().code, Some(0), "updated {updated}: {log}");
        assert_eq!(std::fs::read_to_string(at.runtime.tree(&at.binding).join("result.txt")).unwrap(), "steered candidate");
        assert!(at.svc.store.pending_message_wakes().unwrap().is_empty());
    }
}

/// ov-1749: a codex build that ended its turn unfinished has no hook to come that could hand it a message, and a claude
/// whose first prompt was never heard was never looked at. Both are typed it.
#[tokio::test]
async fn a_message_is_typed_to_an_idle_codex_and_to_a_claude_whose_brief_was_never_heard() {
    for (mode, name, stop_heard, prompt) in [("pass", "codex", true, "Explain this codebase"),
        ("prompt-unheard", "claude", true, "? for shortcuts"), ("prompt-unheard", "claude", false, "? for shortcuts")] {
        let at = at_prompt_in(mode, name, waits_for_direction(stop_heard)).await;
        let watcher = crate::watch::Watcher::new(at.svc.clone());
        let (_cancel, cancelled) = tokio::sync::watch::channel(false);
        let steer = async {
            at.drew(prompt).await;
            // The sender may be told "queued" before the agent is known to be idle. It's typed all the same.
            let told = at.message(&watcher, "Use the new API").await;
            assert!(matches!(told.0, pb::MessageDelivery::Delivered | pb::MessageDelivery::Queued), "{mode} {name}: {told:?}");
        };
        let (completion, ()) = tokio::join!(at.runtime.exec.run_native(&at.binding, &at.command, cancelled), steer);
        let log = std::fs::read_to_string(at.runtime.process_log(&at.binding)).unwrap_or_default();
        assert_eq!(completion.unwrap().code, Some(0), "{mode} {name}: {log}");
        assert_eq!(std::fs::read_to_string(at.runtime.tree(&at.binding).join("result.txt")).unwrap(), "steered candidate", "{mode} {name}");
    }
}

/// ov-1749: a message that can't be typed says why, not "queued", and is kept.
#[tokio::test]
async fn a_message_held_by_a_draft_says_so_and_stays_queued() {
    let at = at_prompt(step(|agent| async move {
        std::fs::write(agent.path("result.txt"), "started, not committed").unwrap();
        stop(&agent).await;
        // A prompt with a person's draft in it.
        agent.at_prompt_holding("half a thought").await;
        None
    })).await;
    let watcher = crate::watch::Watcher::new(at.svc.clone());
    let (cancel, cancelled) = tokio::sync::watch::channel(false);
    let steer = async {
        at.drew("half a thought").await;
        let told = at.message(&watcher, "Use the new API").await;
        let kept = at.svc.store.pending_message_wakes().unwrap().len();
        cancel.send_replace(true);
        (told, kept)
    };
    let (completion, (told, kept)) = tokio::join!(at.runtime.exec.run_native(&at.binding, &at.command, cancelled), steer);
    completion.unwrap();
    assert_eq!(told, (pb::MessageDelivery::Waiting, "there's a draft in its box".into()));
    assert_eq!(kept, 1);
}

/// ov-2134: a Codex build that has committed ends its turn at a Stop whose message it may not have got. The step isn't
/// settled without it: the message is typed at the prompt, with the same id, and the build goes on from it.
#[tokio::test]
async fn a_message_unconfirmed_at_a_committed_codex_builds_stop_is_typed_at_its_prompt() {
    let at = at_prompt_of("codex", step(|agent| async move {
        commit(&agent, "before the direction").await;
        std::fs::write(agent.shared("committed"), "").unwrap();
        let queued = agent.shared("queued");
        agent.until(|| queued.exists()).await;
        // Reads the reply, and hangs up without saying so.
        let lost = agent.ask("Stop", &["followup", "receipt"], json!({})).await;
        let message = agent.at_prompt(0).await;
        let id = lost["followup_message"].as_str().unwrap().split_once(", message ").unwrap().1[..8].to_owned();
        assert!(message.contains(&format!("message {id}, sent again")) && message.contains("Use the new API"), "{message}");
        takes(&agent, &message, "steered candidate").await;
        agent.sleep(Duration::from_secs(30)).await;
        None
    })).await;
    let task = at.svc.store.tasks_with_key(None, &at.task).unwrap().remove(0);
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let queue = async {
        let committed = at.dir.path().join("committed");
        assert!(super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(15), Duration::from_millis(20),
            || committed.exists()).await, "the build never committed");
        let id = terminal(&at.binding);
        crate::engine_steering::queue_message(id, || at.svc.store.send_manual_message(task.id, Actor::Manager,
            "Use the new API", Some(id), json!({}))).unwrap();
        std::fs::write(at.dir.path().join("queued"), "").unwrap();
    };
    let (completion, ()) = tokio::join!(at.runtime.exec.run_native(&at.binding, &at.command, cancelled), queue);
    let log = std::fs::read_to_string(at.runtime.process_log(&at.binding)).unwrap_or_default();
    assert_eq!(completion.unwrap().code, Some(0), "{log}");
    assert_eq!(std::fs::read_to_string(at.runtime.tree(&at.binding).join("result.txt")).unwrap(), "steered candidate");
    let notes = at.svc.store.notes_for(task.id, None).unwrap();
    assert!(notes.iter().any(|n| n.body.starts_with("Delivered to the engine agent, sent again")), "{notes:?}");
}

/// ov-2134: an agent ends its turn at a Stop that doesn't say it has the message it's handed, and the message is then
/// typed at a prompt that never draws it. A step whose work was done has finished all the same: the ticket says the message
/// couldn't be confirmed, and it's typed once. One whose work wasn't done fails, saying why, as before.
#[tokio::test]
async fn a_finished_codex_step_stays_finished_when_a_message_typed_after_it_is_not_confirmed() {
    unconfirmed_after("codex", &[("build", true, 0), ("build", false, 0)]).await;
}
/// As for codex, and beside background shells, which only claude's prompt counts, and in a review, which only claude runs.
#[tokio::test]
async fn a_finished_claude_step_stays_finished_when_a_message_typed_after_it_is_not_confirmed() {
    unconfirmed_after("claude", &[("build", true, 0), ("build", true, 2), ("build", false, 0), ("review", true, 0)]).await;
}
async fn unconfirmed_after(name: &'static str, cases: &[(&'static str, bool, usize)]) {
    for &(work, done, shells) in cases {
        let case = format!("{name} {work}, done: {done}, shells: {shells}");
        // Only the typed message, not the quiet after a verdict, may end the review.
        VERDICT_QUIET_FOR.set(Duration::from_secs(120));
        let at = at_prompt_for(work, "pass", name, step(move |agent| async move {
            if work == "review" { assert!(agent.verdict(true).await); }
            else if done { commit(&agent, "finished before the direction").await; }
            else { std::fs::write(agent.path("result.txt"), "not committed").unwrap(); }
            std::fs::write(agent.shared("worked"), "").unwrap();
            let queued = agent.shared("queued");
            agent.until(|| queued.exists()).await;
            if shells > 0 { agent.backgrounds_a_shell().await; }
            // Hangs up without saying it has the message.
            agent.ask("Stop", &["followup", "receipt"], json!({})).await;
            agent.at_prompt_drawing_nothing_typed(shells).await;
            None
        })).await;
        let task = at.svc.store.tasks_with_key(None, &at.task).unwrap().remove(0);
        let (_cancel, cancelled) = tokio::sync::watch::channel(false);
        let queue = async {
            let worked = at.dir.path().join("worked");
            assert!(super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(15), Duration::from_millis(20),
                || worked.exists()).await, "{case}: the agent never did its work");
            let id = terminal(&at.binding);
            crate::engine_steering::queue_message(id, || at.svc.store.send_manual_message(task.id, Actor::Manager,
                "Use the new API", Some(id), json!({}))).unwrap();
            std::fs::write(at.dir.path().join("queued"), "").unwrap();
        };
        let (completion, ()) = tokio::join!(at.runtime.exec.run_native(&at.binding, &at.command, cancelled), queue);
        let log = std::fs::read_to_string(at.runtime.process_log(&at.binding)).unwrap_or_default();
        assert_eq!(completion.unwrap().code, Some(if done { 0 } else { 1 }), "{case}: {log}");
        let typed = std::fs::read_to_string(at.dir.path().join("typed")).unwrap_or_default();
        assert!(typed.lines().count() == 1 && typed.contains("Use the new API"), "{case}: {typed}");
        let notes: Vec<_> = at.svc.store.notes_for(task.id, None).unwrap().into_iter().map(|n| n.body).collect();
        assert_eq!(notes.iter().filter(|n| n.starts_with("Couldn't confirm the engine agent got the message: Use the new API.")).count(),
            1, "{case}: {notes:?}");
        assert!(at.svc.store.pending_message_wakes().unwrap().is_empty(), "{case}");
    }
}

/// ov-1749: after a heard Stop, only a claude seen working is "queued" for. A question on its screen, or a prompt its
/// registry doesn't say is between turns (the ov-1729 failure behind Dec 8), says what is in the way. A notification
/// of either isn't work.
#[tokio::test]
async fn after_its_stop_only_a_claude_seen_working_is_queued_for() {
    use crate::watch::answer_wake::Held;
    const QUESTION: &[&str] = &[" Scripted agent", " Do you want to proceed?", " \u{276f} 1. Yes", "   2. No", " Esc to cancel · Tab to amend"];
    const WORKING: &[&str] = &[" Scripted agent", "  esc to interrupt"];
    let waiting = |held: Held| (pb::MessageDelivery::Waiting, held.now().to_owned());
    for (rows, over, drawn, expected) in [
        (Some(QUESTION), true, "Do you want to proceed?", waiting(Held::Prompt)),
        (None, false, "? for shortcuts", waiting(Held::TurnUnproven)),
        (Some(WORKING), false, "esc to interrupt", (pb::MessageDelivery::Queued, String::new())),
    ] {
        let at = at_prompt(step(move |agent| async move {
            std::fs::write(agent.path("result.txt"), "started, not committed").unwrap();
            stop(&agent).await;
            agent.shows(rows, over).await;
            // While the sender waits to hear.
            agent.sleep(Duration::from_millis(2500)).await;
            agent.hook("Notification", json!({ "notification_type": "idle_prompt" })).await;
            agent.sleep(Duration::from_secs(30)).await;
            None
        })).await;
        let watcher = crate::watch::Watcher::new(at.svc.clone());
        let (cancel, cancelled) = tokio::sync::watch::channel(false);
        let steer = async {
            at.drew(drawn).await;
            // Past the redraw a Stop is given.
            tokio::time::sleep(Duration::from_millis(1500)).await;
            let told = at.message(&watcher, "Use the new API").await;
            let kept = at.svc.store.pending_message_wakes().unwrap().len();
            cancel.send_replace(true);
            (told, kept)
        };
        let (completion, (told, kept)) = tokio::join!(at.runtime.exec.run_native(&at.binding, &at.command, cancelled), steer);
        completion.unwrap();
        assert_eq!((told, kept), (expected, 1), "{drawn}");
    }
}
