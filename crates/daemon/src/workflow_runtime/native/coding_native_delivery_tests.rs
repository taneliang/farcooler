//! ov-1178: accepted settings must deliver through the CLI and the real native turn host.
use super::*;
use farcooler_protocol::v1::{self as pb, request, result};
use farcooler_store::models::{AcceptanceItem, Actor, TaskUpdate};
use super::super::scripted_agent::{Agent, step};
use crate::pane_runner::{ProcessState, fake::Event};
use serde_json::json;

/// The turn's limit where a test waits for what the turn does. Only nextest's own limit ends one that never does it.
const NOT_BY_TIME: Duration = Duration::from_secs(24 * 3600);

async fn commit(agent: &Agent, text: &str) {
    std::fs::write(agent.path("result.txt"), text).unwrap();
    agent.commit(Path::new("result.txt"), text).await;
}

#[tokio::test]
async fn deferred_claude_stop_delivers_direction_accepted_while_a_shell_runs() {
    let (dir, mut runtime, fake) = tests::native("pass").await;
    fake.agents().before("build", step(|agent| async move {
        commit(&agent, "original candidate").await;
        let (release, stopped) = (agent.shared("release"), agent.shared("stopped"));
        let shell = agent.spawn("/bin/sh -c while [ ! -f release ]; do sleep 0.05; done", Box::new(move |event, os| match event {
            Event::Timer if release.exists() => os.exit(0),
            _ => os.after(Duration::from_millis(50)),
        })).await;
        assert_eq!(agent.ask("Stop", &["followup"], json!({})).await, json!({}));
        agent.draws_prompt(1, "").await;
        std::fs::write(stopped, shell.to_string()).unwrap();
        let release = agent.shared("release");
        agent.until(|| release.exists()).await;
        let message = agent.at_prompt(0).await;
        assert!(message.contains("Use the new API"), "{message}");
        agent.hook("UserPromptSubmit", json!({ "prompt": message })).await;
        commit(&agent, "steered candidate").await;
        assert_eq!(agent.ask("Stop", &["followup"], json!({})).await, json!({}));
        agent.sleep(Duration::from_secs(30)).await;
        None
    }));
    let (_service_dir, svc, repo) = crate::test_support::fixture().await;
    runtime.store = svc.store.clone();
    let ws = svc.store.ensure_main_workspace(repo).unwrap();
    let task = svc.store.create_task(ws.id, "Build with late direction", Actor::User).unwrap();
    let workspace = ws.id.to_string();
    let definition = runtime.configured_definition().unwrap();
    super::super::tests::enqueue(&mut runtime, &workspace, &task.key, definition);
    runtime.pump(2).await.unwrap();
    let state = runtime.state(&workspace).unwrap().unwrap();
    let effect = runtime.store.workflow_outbox(&workspace).unwrap().into_iter().find(|s| s.active).unwrap().effect;
    let claim = runtime.store.workflow_claim_effect(&workspace, &effect.id, "deferred-stop", state.revision,
        state.epoch, 10, 100).unwrap().unwrap();
    let base = runtime.pin_base(&workspace, &effect).await.unwrap();
    assert!(runtime.store.workflow_admit_effect(&claim, 10).unwrap());
    let binding = Binding::new(&workspace, &effect, claim.resource_generation, state.items[&task.key].iteration, &base);

    let mut command = runtime.exec.coding_command(&binding).unwrap();
    command.timeout_ms = 20_000;
    let watcher = crate::watch::Watcher::new(svc.clone());
    let steer = async {
        assert!(super::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
            Duration::from_millis(20), || dir.path().join("stopped").exists()).await, "Stop was never acknowledged");
        let sending = watcher.message_send(pb::Request { method: "message.send".into(),
            payload: Some(request::Payload::MessageSend(pb::MessageSend {
                to: task.key.clone(), text: "Use the new API".into(), actor: "manager".into(),
                workspace_id: ws.id.as_bytes().to_vec().into(), ..Default::default()
            })), ..Default::default()
        }, crate::people::Person::Owner);
        // Its sender waits to hear it was delivered, so the shell ends meanwhile.
        let accepted = async {
            assert!(super::wait_until(tokio::time::Instant::now() + Duration::from_secs(10), Duration::from_millis(5),
                || !svc.store.pending_message_wakes().unwrap().is_empty()).await, "the message was never accepted");
            std::fs::write(dir.path().join("release"), "").unwrap();
        };
        let (sent, ()) = tokio::join!(sending, accepted);
        assert!(matches!(sent.unwrap(), result::Value::MessageSent(_)));
    };
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let (completion, ()) = tokio::join!(runtime.exec.run_native(&binding, &command, cancelled), steer);
    assert_eq!(completion.unwrap().code, Some(0), "{}", std::fs::read_to_string(runtime.process_log(&binding)).unwrap_or_default());
    assert_eq!(std::fs::read_to_string(runtime.tree(&binding).join("result.txt")).unwrap(), "steered candidate");
    assert!(svc.store.pending_message_wakes().unwrap().is_empty());
}

#[tokio::test]
async fn accepted_native_claude_delivers_message_and_acceptance_before_turn_ends() {
    let exe = std::env::current_exe().unwrap();
    let cli = farcooler_core::scratch::cargo_profile(&exe).unwrap().join("farcooler");
    assert!(cli.is_file(), "build the real hook CLI first: cargo build -p farcooler-cli --bin farcooler");
    let (dir, mut runtime, fake) = tests::native("pass").await;
    fake.agents().before("build", step(|agent| async move {
        // Hooks may report a subdirectory of the worktree, as a real builder does.
        let subdir = agent.path("subdir");
        std::fs::create_dir(&subdir).unwrap();
        let (finish, log) = (agent.shared("finish"), agent.shared("context.jsonl"));
        while !finish.exists() {
            for extra in [json!({ "cwd": subdir, "session_id": "foreign" }), json!({ "cwd": "/foreign" }),
                json!({ "cwd": subdir, "agent_id": "child" }),
                json!({ "cwd": subdir, "tool_name": "Bash", "tool_input": { "command": "true" } })] {
                let ours = extra.get("tool_name").is_some();
                if let Some(reply) = agent.pinned_hook("PreToolUse", extra).await {
                    assert!(ours, "context escaped validation: {reply}");
                    use std::io::Write;
                    writeln!(std::fs::File::options().create(true).append(true).open(&log).unwrap(), "{reply}").unwrap();
                }
            }
            agent.sleep(Duration::from_millis(50)).await;
        }
        std::fs::remove_dir(subdir).unwrap();
        commit(&agent, "candidate native PTY").await;
        agent.pinned_hook("Stop", json!({})).await;
        agent.sleep(NOT_BY_TIME).await;
        None
    }));
    runtime.exec.validate_native_host().unwrap();
    let (_service_dir, svc, repo) = crate::test_support::fixture().await;
    runtime.store = svc.store.clone(); // The native host and watcher share the runner's durable message queue.
    let ws = svc.store.ensure_main_workspace(repo).unwrap().id;
    let primary = svc.store.create_task(ws, "native primary", Actor::Manager).unwrap();
    let task = svc.store.create_task(ws, "native grouped ticket", Actor::Manager).unwrap();
    let watcher = crate::watch::Watcher::new(svc.clone());

    // Provision and admit a real build, then include a secondary ticket in this run's publication.
    let workspace = ws.to_string();
    let definition = runtime.configured_definition().unwrap();
    super::super::tests::enqueue(&mut runtime, &workspace, &primary.key, definition);
    runtime.pump(2).await.unwrap();
    let state = runtime.state(&workspace).unwrap().unwrap();
    let mut effect = runtime.store.workflow_outbox(&workspace).unwrap().into_iter().find(|s| s.active).unwrap().effect;
    let claim = runtime.store.workflow_claim_effect(&workspace, &effect.id, "native-delivery", state.revision,
        state.epoch, 10, 100).unwrap().unwrap();
    let base = runtime.pin_base(&workspace, &effect).await.unwrap();
    assert!(runtime.store.workflow_admit_effect(&claim, 10).unwrap());
    effect.with.push(task.key.clone());
    let binding = Binding::new(&workspace, &effect, claim.resource_generation, state.items[&primary.key].iteration, &base);

    // The validated command may use the channel's bare CLI name. Resolve it only inside this
    // scratch agent's PATH, to the binary built from this checkout, never an installed CLI.
    // A hook gives up on a reply after 400 ms, and what it was being told is then sent again (ov-2134). A slow Mac can
    // take that long, and this test counts one delivery of each, so here it waits a minute (ov-2100).
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    let hook_binary = crate::hook_install::binary_path();
    assert!(!Path::new(&hook_binary).is_absolute(), "unit harness should use the channel CLI name");
    let patient = bin.join(hook_binary);
    std::fs::write(&patient, format!("#!/bin/sh\nexec '{}' \"$@\" --deadline-ms 60000\n", cli.display())).unwrap();
    std::fs::set_permissions(&patient, std::fs::Permissions::from_mode(0o755)).unwrap();
    let CodingHarness::Native { settings: Some(settings), .. } = &runtime.coding.as_ref().unwrap().harness else { unreachable!() };
    let settings = settings.path.to_string_lossy().into_owned();
    let mut command = runtime.exec.coding_command(&binding).unwrap();
    // A 20 s limit ended this turn on a slow Mac between the two deliveries (ov-2100).
    command.timeout_ms = NOT_BY_TIME.as_millis() as u64;
    command.environment.insert("PATH".into(), format!("{}:/usr/bin:/bin", bin.display()));
    command.environment.insert("TEST_AGENT_SETTINGS".into(), settings);
    let (log, finish) = (dir.path().join("context.jsonl"), dir.path().join("finish"));
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let run = runtime.exec.run_native(&binding, &command, cancelled);
    tokio::pin!(run);
    let delivery = async {
        let started = dir.path().join("started");
        while !started.exists() { tokio::time::sleep(Duration::from_millis(20)).await; }
        // The notice of an acceptance change finds the run by its watch listing, which only real tmux serves: list the
        // fake's pane as `run_native` lists a real one. `real_pane_contract` proves that it does.
        let pane = runtime.exec.pane_runner(&binding).panes().await.unwrap().remove(0);
        let unserved = farcooler_tmux::TmuxServer::in_dir("never-started", terminal(&binding), dir.path());
        let _listed = crate::watch_view::publish_effect(&workspace, &binding.effect, unserved, pane);
        let sent = watcher.message_send(pb::Request { method: "message.send".into(),
            payload: Some(request::Payload::MessageSend(pb::MessageSend {
                to: task.key.clone(), text: "Rebase while this turn is active".into(), actor: "manager".into(),
                workspace_id: ws.as_bytes().to_vec().into(), ..Default::default()
            })), ..Default::default()
        }, crate::people::Person::Owner).await.unwrap();
        assert!(matches!(sent, result::Value::MessageSent(_)));
        for text in ["Rebase while this turn is active", "Acceptance changed on"] {
            if text.starts_with("Acceptance") {
                // Exercise native delivery from the watcher. The board update path is covered
                // by engine_message_reaches_a_scratch_agent_and_acceptance_revision_notifies_it.
                let revised = svc.store.update_task(task.id, task.resource_version, &TaskUpdate {
                    title: task.title.clone(),
                    intent: task.intent.clone(),
                    acceptance: vec![AcceptanceItem {
                        id: Uuid::now_v7(),
                        text: "New mid-turn requirement".into(),
                        met: false,
                    }],
                    constraints: task.constraints.clone(),
                    labels: task.labels.clone(),
                    worktree_id: task.worktree_id,
                }).unwrap();
                watcher.engine_acceptance_changed(&revised);
            }
            while !std::fs::read_to_string(&log).unwrap_or_default().contains(text) {
                let notes = notes(&svc, task.id);
                assert!(!notes.iter().any(|n| n.contains("Couldn't confirm") || n.contains("Not delivered")),
                    "CLI never delivered {text}: {notes:?}");
                watcher.pump_wakes().await;
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let received = std::fs::read_to_string(&log).unwrap_or_default();
            let replies: Vec<serde_json::Value> = received.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
            let field = if text.starts_with("Acceptance") { "additionalContext" } else { "permissionDecisionReason" };
            let contexts: Vec<_> = replies.iter().filter(|r|
                r["hookSpecificOutput"][field].as_str().is_some_and(|c| c.contains(text))).collect();
            assert_eq!(contexts.len(), 1, "CLI never delivered {text}: {received}");
            assert_eq!(contexts[0]["hookSpecificOutput"]["hookEventName"], "PreToolUse");
            if text.starts_with("Acceptance") {
                assert!(contexts[0]["hookSpecificOutput"].get("permissionDecision").is_none());
            } else {
                assert_eq!(contexts[0]["hookSpecificOutput"]["permissionDecision"], "deny");
            }
            // The agent can have it a moment before the runner has read the hook's receipt (ov-2134).
            while !svc.store.pending_message_wakes().unwrap().is_empty() { tokio::time::sleep(Duration::from_millis(5)).await; }
            assert!(!finish.exists(), "delivery must precede Stop");
            let pid: i32 = std::fs::read_to_string(&started).unwrap().parse().unwrap();
            assert_ne!(fake.agents().state(pid), ProcessState::Gone, "the native turn must still be running");
        }
        std::fs::write(&finish, "end the turn").unwrap();
    };
    tokio::select! {
        result = &mut run => panic!("native turn ended before both deliveries: {result:?}\n{}\n{}", std::fs::read_to_string(runtime.process_log(&binding)).unwrap_or_default(), std::fs::read_to_string(&log).unwrap_or_default()),
        _ = delivery => {}
    }
    assert_eq!(run.await.unwrap().code, Some(0));
    let settled: NativeSettlement = serde_json::from_slice(&std::fs::read(runtime.exec.native_path(&binding, "settled")).unwrap()).unwrap();
    let NativeSettlement::Launched { hooks, .. } = settled else { panic!("never launched") };
    assert!(hooks.iter().any(|h| h.event == "PreToolUse" && h.takes.iter().any(|t| t == "additional_context")));
    assert!(hooks.iter().any(|h| h.event == "Stop"));
}

fn notes(svc: &crate::service::Service, task: Uuid) -> Vec<String> {
    svc.store.notes_for(task, None).unwrap().into_iter().map(|n| n.body).collect()
}

/// A turn can end with no hook left to take what is queued for its agent. Neither a message nor a notice of changed
/// acceptance is dropped then: each is said on the ticket not to have arrived (ov-2100).
#[tokio::test]
async fn what_a_turns_end_leaves_undelivered_is_said_on_the_ticket() {
    let super::idle_tests::AtPrompt { dir, runtime, binding, mut command, svc, task, workspace, fake: _fake, _service_dir } =
        super::idle_tests::at_prompt(step(|agent| async move {
            std::fs::write(agent.shared("working"), "").unwrap();
            let queued = agent.shared("queued");
            agent.until(|| queued.exists()).await;
            Some(1)
        })).await;
    command.timeout_ms = NOT_BY_TIME.as_millis() as u64;
    let watcher = crate::watch::Watcher::new(svc.clone());
    let task = svc.store.tasks_with_key(None, &task).unwrap().remove(0);
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let queue = async {
        while !dir.path().join("working").exists() { tokio::time::sleep(Duration::from_millis(20)).await; }
        let pane = runtime.exec.pane_runner(&binding).panes().await.unwrap().remove(0);
        let unserved = farcooler_tmux::TmuxServer::in_dir("never-started", terminal(&binding), dir.path());
        let _listed = crate::watch_view::publish_effect(&workspace.to_string(), &binding.effect, unserved, pane);
        let id = terminal(&binding);
        crate::engine_steering::queue_message(id, || svc.store.send_manual_message(task.id, Actor::Manager,
            "Use the new API", Some(id), json!({}))).unwrap();
        watcher.engine_acceptance_changed(&task);
        assert_eq!(svc.store.pending_message_wakes().unwrap().len(), 2);
        std::fs::write(dir.path().join("queued"), "").unwrap();
    };
    let (ended, ()) = tokio::join!(runtime.exec.run_native(&binding, &command, cancelled), queue);
    assert_eq!(ended.unwrap().code, Some(1));
    assert!(svc.store.pending_message_wakes().unwrap().is_empty());
    let notes = notes(&svc, task.id);
    for text in ["Use the new API", "Acceptance changed on"] {
        assert!(notes.iter().any(|n| n.starts_with("Not delivered to the engine agent") && n.contains(text)
            && n.contains("send this direction again")), "{text}: {notes:?}");
    }
}

#[tokio::test]
async fn ov_1464_tool_hook_reply_timeout_does_not_end_the_build() {
    disconnected_hook_does_not_end_the_build(HookExit::Timeout).await;
}

#[tokio::test]
async fn ov_1464_killed_stop_hook_does_not_end_the_build() {
    disconnected_hook_does_not_end_the_build(HookExit::Killed).await;
}

#[tokio::test]
async fn ov_1464_non_gating_tool_hook_does_not_end_the_build() {
    disconnected_hook_does_not_end_the_build(HookExit::FireAndForget).await;
}

#[tokio::test]
async fn ov_1464_disconnected_duplicate_stop_preserves_the_continuation() {
    disconnected_hook_does_not_end_the_build(HookExit::DuplicateStop).await;
}

enum HookExit { Timeout, Killed, FireAndForget, DuplicateStop }

async fn disconnected_hook_does_not_end_the_build(exit: HookExit) {
    // What the ticket says in the end. The builds with no more hooks that take a message end with it unconfirmed.
    let exit_note = match exit {
        HookExit::Timeout => Some("Delivered to the engine agent, sent again"),
        HookExit::Killed | HookExit::FireAndForget => Some("Couldn't confirm the engine agent got the message"),
        HookExit::DuplicateStop => None,
    };
    let (dir, mut runtime, _fake) = tests::native_agent("hook-disconnect", "codex").await;
    let host = Uuid::now_v7();
    let repository = runtime.repository();
    let root = runtime.store.create_repository_root(host, dir.path().to_str().unwrap(), 0).unwrap();
    let repo = runtime.store.create_repository(host, root.id, "Native", repository.join(".git").to_str().unwrap(), "").unwrap();
    let board = runtime.store.ensure_main_workspace(repo.id).unwrap();
    let task = runtime.store.create_task(board.id, "Steer this", Actor::User).unwrap();
    let workspace = board.id.to_string();
    let definition = runtime.configured_definition().unwrap();
    super::super::tests::enqueue(&mut runtime, &workspace, &task.key, definition);
    runtime.pump(2).await.unwrap();
    let binding = super::super::coding_tests::admitted_in(&runtime, &workspace).await;
    let (_cancel, cancel) = tokio::sync::watch::channel(false);
    let run = runtime.execute_coding(&workspace, &binding, cancel);
    tokio::pin!(run);

    let id = terminal(&binding);
    let started = dir.path().join("started");
    tokio::select! {
        outcome = &mut run => panic!("the build ended before the disconnect: {outcome:?}"),
        ready = super::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
            Duration::from_millis(10), || started.exists()) => assert!(ready, "the build did not start"),
    }
    runtime.store.send_manual_message(task.id, Actor::Manager, "Use the new API", Some(id), serde_json::json!({})).unwrap();
    let socket = runtime.native_socket(&binding);
    let payload = serde_json::json!({"session_id": id, "cwd": runtime.tree(&binding), "tool_name": "Write"});
    if matches!(exit, HookExit::DuplicateStop) {
        let line = serde_json::json!({"agent": "codex", "event": "Stop", "takes": ["followup"],
            "payload": {"session_id": id, "cwd": runtime.tree(&binding), "turn_id": "same-turn"}});
        let frame = format!("{line}\n");
        let read_reply = || async {
            let mut stream = tokio::net::UnixStream::connect(&socket).await.unwrap();
            stream.write_all(frame.as_bytes()).await.unwrap();
            let mut reply = String::new();
            tokio::io::BufReader::new(stream).read_line(&mut reply).await.unwrap();
            assert!(reply.contains("Use the new API"), "missing Stop continuation: {reply}");
        };
        tokio::select! {
            outcome = &mut run => panic!("the build ended before the Stop continuation: {outcome:?}"),
            reply = tokio::time::timeout(Duration::from_secs(5), read_reply()) => reply.unwrap(),
        }
        // The turn isn't polled between enqueueing the replay and closing its socket.
        let mut duplicate = tokio::net::UnixStream::connect(&socket).await.unwrap();
        duplicate.write_all(frame.as_bytes()).await.unwrap();
        drop(duplicate);
        tokio::select! {
            outcome = &mut run => panic!("replaying to a disconnected duplicate ended the build: {outcome:?}"),
            reply = tokio::time::timeout(Duration::from_secs(5), read_reply()) => reply.unwrap(),
        }
        std::fs::write(dir.path().join("direction-ready"), "").unwrap();
    } else {
        let retried = matches!(exit, HookExit::Timeout);
        close_steering_hook(exit, &socket, payload.clone()).await;
        let finish = async {
            assert!(super::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
                Duration::from_millis(10), || runtime.store.pending_message_wakes().unwrap().iter()
                    .any(|w| w.claimed_at.is_some())).await, "the message must be offered, and kept");
            if retried {
                // The agent's next tool use, through the real CLI: it takes the message and says so (ov-2134).
                let printed = tool_hook(&socket, &payload, &["--gating", "--deadline-ms", "60000"]).await;
                let printed: serde_json::Value = serde_json::from_slice(&printed).expect("the message, sent again");
                let said = printed["hookSpecificOutput"]["permissionDecisionReason"].as_str().unwrap();
                assert!(said.contains("sent again") && said.contains("Use the new API"), "{said}");
                assert!(super::wait_until(tokio::time::Instant::now() + Duration::from_secs(10), Duration::from_millis(10),
                    || runtime.store.pending_message_wakes().unwrap().is_empty()).await, "its receipt was never read");
            }
            std::fs::write(dir.path().join("direction-ready"), "").unwrap();
        };
        tokio::select! {
            outcome = &mut run => panic!("the disconnected hook ended the build: {outcome:?}"),
            _ = finish => {}
        }
    }
    let outcome = run.await;
    let ended = match exit_note { Some(note) => runtime.store.notes_for(task.id, None).unwrap().iter().any(|n| n.body.starts_with(note)), None => true };
    assert!(ended, "the ticket must say in the end: {exit_note:?}");
    assert!(matches!(outcome, Ok(Outcome::Passed(_))), "the same build must commit and pass: {outcome:?}");
    assert!(runtime.store.pending_message_wakes().unwrap().is_empty());
}

/// Codex's PreToolUse hook, run by the real CLI with `args`: what it printed.
async fn tool_hook(socket: &Path, payload: &serde_json::Value, args: &[&str]) -> Vec<u8> {
    let exe = std::env::current_exe().unwrap();
    let cli = farcooler_core::scratch::cargo_profile(&exe).unwrap().join("farcooler");
    assert!(cli.is_file(), "build the real hook CLI first: cargo build -p farcooler-cli --bin farcooler");
    let mut hook = tokio::process::Command::new(cli).args(["hook", "--agent", "codex", "--event", "PreToolUse"]).args(args)
        .arg("--socket").arg(socket).env("FARCOOLER_NATIVE_HOOK_SOCKET", socket)
        .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped())
        .kill_on_drop(true).spawn().unwrap();
    hook.stdin.take().unwrap().write_all(payload.to_string().as_bytes()).await.unwrap();
    let output = tokio::time::timeout(Duration::from_secs(5), hook.wait_with_output()).await.unwrap().unwrap();
    assert!(output.status.success());
    output.stdout
}

async fn close_steering_hook(exit: HookExit, socket: &Path, payload: serde_json::Value) {
    // Leave the listener bound without polling the turn until the complete frame's
    // sender has gone away. The delivery note below proves the frame was accepted.
    match exit {
        HookExit::Timeout | HookExit::FireAndForget => {
            let called = tokio::time::Instant::now();
            let printed = tool_hook(socket, &payload, if matches!(exit, HookExit::Timeout) { &["--gating"] } else { &[] }).await;
            assert!(printed.is_empty(), "the hook must let Codex proceed");
            if matches!(exit, HookExit::Timeout) {
                assert!(called.elapsed() >= Duration::from_millis(400));
            }
        }
        HookExit::Killed => {
            let line = serde_json::json!({"agent": "codex", "event": "Stop", "takes": ["followup"], "payload": payload});
            // Use the same system interpreter as the native agent fixture.
            let mut hook = tokio::process::Command::new("/usr/bin/python3").arg("-c").arg(r#"
import socket, sys
with socket.socket(socket.AF_UNIX) as sock:
    sock.connect(sys.argv[1])
    sock.sendall((sys.argv[2] + '\n').encode())
    print('waiting for reply', flush=True)
    sock.recv(1)
"#).arg(socket).arg(line.to_string()).stdout(std::process::Stdio::piped()).kill_on_drop(true).spawn().unwrap();
            let mut stdout = tokio::io::BufReader::new(hook.stdout.take().unwrap());
            let mut ready = String::new();
            tokio::time::timeout(Duration::from_secs(5), stdout.read_line(&mut ready)).await.unwrap().unwrap();
            assert_eq!(ready.trim_end(), "waiting for reply");
            hook.start_kill().unwrap();
            use std::os::unix::process::ExitStatusExt;
            assert_eq!(hook.wait().await.unwrap().signal(), Some(libc::SIGKILL));
        }
        HookExit::DuplicateStop => unreachable!(),
    }
}

/// A build failed at a claude first-run prompt would meet it again on a relaunch, so it spends no attempt, is not
/// queued again, and stays in Needs You by the prompt's name until a retry (ov-1705).
#[tokio::test]
async fn a_build_stopped_at_a_first_run_prompt_fails_once_and_stays_listed() {
    use super::super::{coding_tests::admitted, tests::enqueue};

    let (_dir, mut runtime, _fake) = tests::native_agent("pass", "codex-engine").await;
    let mut definition = runtime.configured_definition().unwrap();
    definition.stages.iter_mut().find(|s| s.kind == StageKind::Build).unwrap().max_attempts = 2;
    let ticket = "ov-1705";
    enqueue(&mut runtime, "w", ticket, definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let screen = include_str!("../../../../core/captures/claude-trust-gate-2026-12.txt");
    let reason = crate::engine_stuck::first_run_report("claude", screen).expect("the trust prompt");
    assert!(runtime.observe("w", &binding.effect, Outcome::SafeFailureBecause(reason.clone()), false, 10).unwrap());
    let item = &runtime.state("w").unwrap().unwrap().items[ticket];
    assert_eq!((&item.phase, item.attempt, item.retries), (&Phase::Failed, 1, 0), "the prompt spent an attempt");
    assert_eq!(item.pending, None, "the build was queued again at the same prompt");
    let mut items = Vec::new();
    crate::engine_stuck::include_refusals(&runtime.store, &mut items);
    assert_eq!(items.iter().map(|i| (i.item.as_str(), i.question.as_str())).collect::<Vec<_>>(), [(ticket, reason.as_str())]);
}

