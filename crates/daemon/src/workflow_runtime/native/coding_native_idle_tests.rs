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
struct AtPrompt { dir: tempfile::TempDir, runtime: Runtime, binding: Binding, command: CodingCommand, fake: tests::Fake,
    svc: std::sync::Arc<crate::service::Service>, _service_dir: crate::test_support::ScratchDir, task: String, workspace: Uuid }

async fn at_prompt(build: Step) -> AtPrompt { at_prompt_of("claude", build).await }

/// `name` is the agent, and `build` the whole of its build.
async fn at_prompt_of(name: &str, build: Step) -> AtPrompt {
    let (dir, mut runtime, fake) = tests::native_agent("pass", name).await;
    fake.agents().before("build", build);
    let (service_dir, svc, repo) = crate::test_support::fixture().await;
    runtime.store = svc.store.clone();
    let ws = svc.store.ensure_main_workspace(repo).unwrap();
    let task = svc.store.create_task(ws.id, "Build beside a background shell", Actor::User).unwrap();
    let workspace = ws.id.to_string();
    let definition = runtime.configured_definition().unwrap();
    super::super::tests::enqueue(&mut runtime, &workspace, &task.key, definition);
    runtime.pump(2).await.unwrap();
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

async fn stop(agent: &Agent) { assert_eq!(agent.ask("Stop", &["followup"], json!({})).await, json!({})); }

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
