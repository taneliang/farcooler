//! What the native engine's tests can only prove on real tmux, a real login shell or the kernel. With
//! `tmux_runner::contract`, these are the tests of this crate's engine that start them; the rest run on the fake runner.
use super::*;
use super::super::{coding_tests::admitted, tests::{enqueue, finish}};
use super::super::gate_tests::{held_review, three_gates};
use super::super::scripted_agent;

#[tokio::test]
async fn workflow_coding_native_real_pty_runs_a_build_to_done() {
    super::tests::runs_to_done("codex-engine", true).await;
}

#[tokio::test]
async fn ov_1308_codex_long_ticket_starts_with_bounded_window_command() {
    use farcooler_store::models::{Actor, AcceptanceItem, TaskUpdate};
    let (dir, mut runtime, fake) = super::tests::native_agent("pass", "codex-engine").await;
    fake.on_tmux();
    // This executable receives the generated CLI arguments after both file substitutions
    // have run in the login shell. It never reads TEST_LAUNCHED_PROMPT[_FILE].
    let stand_in = dir.path().join("codex-stand-in");
    std::fs::write(&stand_in, r#"#!/usr/bin/python3
import json, os, pathlib, sys
assert sys.argv[1] == 'codex', sys.argv
parent = open('/proc/%d/comm' % os.getppid()).read().strip() if os.path.isdir('/proc/self') else ''
assert os.getpid() == os.getpgrp() or parent == 'bwrap', 'the agent replaced its launch shells'
assert 'TEST_LAUNCHED_PROMPT' not in os.environ
assert 'TEST_LAUNCHED_PROMPT_FILE' not in os.environ
pathlib.Path(__file__).with_name('received.json').write_text(json.dumps(sys.argv[2:]))
os.environ['TEST_LAUNCHED_PROMPT'] = sys.argv[-1]
agent = AGENT
os.execv(agent[0], agent)
"#.replace("AGENT", &serde_json::to_string(&scripted_agent::real_argv("pass", "codex")).unwrap())).unwrap();
    std::fs::set_permissions(&stand_in, std::fs::Permissions::from_mode(0o700)).unwrap();
    let _stand_in = crate::service::test_agent::stand_in(&stand_in);
    TEST_ARGV.with(|p| p.borrow_mut().take());
    let host = Uuid::now_v7();
    let root = runtime.store.create_repository_root(host, "/long-ticket", 0).unwrap();
    let repo = runtime.store.create_repository(host, root.id, "long", "/long-ticket/.git", "").unwrap();
    let ws = runtime.store.ensure_main_workspace(repo.id).unwrap();
    let task = runtime.store.create_task(ws.id, "Long ticket", Actor::User).unwrap();
    let update = TaskUpdate { title: task.title.clone(), intent: "i'\"$`\n".repeat(2000),
        acceptance: vec![AcceptanceItem { id: Uuid::now_v7(), text: "a'\"$`".repeat(1600), met: false }],
        constraints: vec![], labels: vec![], worktree_id: None };
    assert_eq!(update.intent.len() + update.acceptance[0].text.len(), 20_000);
    runtime.store.update_task(task.id, task.resource_version, &update).unwrap();
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", &task.key, definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    runtime.install_codex_hooks(&binding, &runtime.tree(&binding)).await.unwrap();
    let command = runtime.coding_command(&binding).unwrap();
    assert!(command.argv.windows(2).any(|args| args == ["/bin/sh", "-c"]), "{command:?}");
    assert!(!command.environment.keys().any(|key| key.starts_with("TEST_LAUNCHED_PROMPT")));
    let window = native_launch(&command, &runtime.quarantine_receipt(&binding));
    assert!(window.len() < 8192, "{} bytes", window.len());
    assert!(window.contains("launch-brief") && window.contains("launch-hooks"));
    assert!(!window.contains("hooks="));
    let brief = runtime.root.join("receipts").join(format!("{}.launch-brief", digest(&binding.effect)));
    let text = std::fs::read_to_string(&brief).unwrap();
    assert!(text.contains(&update.intent) && text.contains(&update.acceptance[0].text));
    assert_eq!(runtime.coding_command(&binding).unwrap(), command);
    let (_cancel, orders) = tokio::sync::watch::channel(false);
    let outcome = runtime.execute_coding("w", &binding, orders).await.unwrap();
    assert!(matches!(outcome, Outcome::Passed(_)), "{outcome:?}");
    let received: Vec<String> = serde_json::from_slice(&std::fs::read(dir.path().join("received.json")).unwrap()).unwrap();
    assert_eq!(received.last(), Some(&text), "the complete published ticket reaches Codex as one argument");
    let configs: Vec<_> = received.windows(2).filter(|args| args[0] == "--config").map(|args| args[1].as_str()).collect();
    let hooks = runtime.codex_hook_override(&binding).unwrap().unwrap();
    assert!(configs.contains(&hooks.as_str()), "Codex receives the complete pinned hooks config: {configs:?}");
    let received_hooks: toml::Value = configs.iter().find(|c| c.starts_with("hooks=")).unwrap().parse().unwrap();
    let expected_hooks = crate::hook_install::native_codex_hooks(&runtime.root.join("h.sock"));
    assert_eq!(serde_json::to_value(&received_hooks["hooks"]).unwrap(), expected_hooks["hooks"]);
    assert!(!brief.exists(), "the generated shell consumed the brief file");
    // Recovery must reconstruct the same command after the shell consumes its input.
    assert_eq!(runtime.coding_command(&binding).unwrap(), command);
}

#[tokio::test]
async fn ov_1308_window_refusal_fails_with_tmux_reason() {
    for review in [false, true] {
        // A review runs only on Claude (ov-1947), so its window is a Claude one; the build's is Codex's.
        let (dir, mut runtime, fake) = super::tests::native_agent("pass", if review { "claude" } else { "codex" }).await;
        let mut definition = runtime.configured_definition().unwrap();
        if review {
            definition = super::super::gate_tests::definition(&runtime);
            definition.stages.retain(|s| !matches!(s.kind, StageKind::Review(Reviewer::Orchestrator(_) | Reviewer::Person(_))));
            definition.models.insert("agent-review".into(), vec!["claude".into()]);
        }
        enqueue(&mut runtime, "w", "one", definition);
        if review {
            let mut ready = false;
            for time in 2..20 {
                runtime.pump(time).await.unwrap();
                ready = runtime.store.workflow_outbox("w").unwrap().iter().any(|s|
                    s.active && s.effect.kind == EffectKind::Execute(StageKind::Review(Reviewer::Agent)));
                if ready { break; }
            }
            assert!(ready, "build and checks must pass before the review launch fails");
        }
        // Real tmux rejects this window before its launch barrier can be released.
        fake.on_tmux();
        TEST_ARGV.with(|p| *p.borrow_mut() = Some(vec!["/bin/echo".into(), "x".repeat(40_000)]));
        let state = finish(&mut runtime, "w").await;
        let item = &state.items["one"];
        assert_eq!(item.phase, Phase::Failed);
        let reason = item.failure.as_ref().unwrap();
        assert!(reason.contains("native managed PTY could not open") && reason.contains("command too long"), "{reason}");
        // The workflow.get view serializes this execution state, and restart retains its reason.
        let state = runtime.execution_state("w").unwrap().unwrap();
        assert_eq!(state.items["one"].failure.as_ref(), Some(reason));
        let view = runtime.wire_command("w", "orchestrator", farcooler_protocol::workflow_commands::Action::Get).unwrap();
        assert_eq!(view["state"]["items"]["one"]["failure"].as_str(), Some(reason.as_str()));
        let outputs: Vec<_> = std::fs::read_dir(runtime.root.join("receipts")).unwrap()
            .filter_map(|e| e.ok()).filter(|e| e.path().extension().is_some_and(|x| x == "output")).collect();
        assert!(outputs.iter().any(|e| std::fs::read_to_string(e.path()).unwrap().contains("command too long")));
        let reason = reason.clone();
        drop(runtime);
        let reopened = Runtime::open(&dir.path().join("runtime")).unwrap();
        assert_eq!(reopened.state("w").unwrap().unwrap().items["one"].failure.as_ref(), Some(&reason));
    }
}

/// A native agent whose view fails in its pane never ran, and its ticket says why (ov-2140).
#[tokio::test]
async fn a_build_whose_view_fails_in_its_pane_says_the_agent_never_started() {
    let (_dir, mut runtime, fake) = super::tests::native_agent("pass", "codex").await;
    fake.on_tmux();
    static BROKE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    runtime.seams.break_view = Some(|plan| {
        std::fs::remove_file(plan).unwrap();
        BROKE.store(true, std::sync::atomic::Ordering::SeqCst);
    });
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    if !BROKE.load(std::sync::atomic::Ordering::SeqCst) { eprintln!("no view can be made here; skipped"); return; }
    let item = &state.items["one"];
    assert_eq!(item.phase, Phase::Failed);
    let why = item.failed_reason().unwrap_or_default();
    assert!(why.contains("The step didn't start, because the engine couldn't hide") && why.contains("No such file"), "{why}");
}

/// An agent's review on Codex fails once, with the reason, before anything launches (ov-1947): Codex takes no shell
/// prefix, so the engine can't keep the reviewer's tool processes from its session log, which holds the key.
#[tokio::test]
async fn a_review_on_codex_fails_with_the_reason_and_launches_nothing() {
    let (_dir, mut runtime, _fake) = super::tests::native_agent("pass", "codex").await;
    let mut definition = super::super::gate_tests::definition(&runtime);
    definition.stages.retain(|s| !matches!(s.kind, StageKind::Review(Reviewer::Orchestrator(_) | Reviewer::Person(_))));
    definition.models.insert("agent-review".into(), vec!["codex".into()]);
    enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    let item = &state.items["one"];
    assert_eq!(item.phase, Phase::Failed);
    assert_eq!(item.definition.stages[item.stage].id, "agent-review");
    assert_eq!(item.failure.as_deref(), Some(super::super::review_shell::REVIEW_AGENT_REFUSAL));
    let wrappers = std::fs::read_dir(runtime.root.join("receipts")).unwrap().filter_map(|e| e.ok())
        .filter(|e| e.path().extension().is_some_and(|x| x == "review-shell")).count();
    assert_eq!(wrappers, 0, "no wrapper was written: nothing launched");
}

/// The stall watch finds a real agent's processes through its hold (ov-1515).
#[tokio::test]
async fn ov_1515_the_stall_watch_reads_a_held_agents_processes() {
    let (dir, mut runtime, fake) = super::tests::native("cancel").await;
    fake.on_tmux();
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "watched", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let pulse = crate::engine_stuck::Pulse::of(runtime.process_log(&binding), runtime.native_hold_socket(&binding));
    let (cancel, cancelled) = tokio::sync::watch::channel(false);
    let started = dir.path().join("started");
    let read = async {
        // The fixture creates the file before it writes its pid into it, so wait for the pid itself.
        let mut agent = None::<i32>;
        assert!(super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(10), Duration::from_millis(10),
            || { agent = std::fs::read_to_string(&started).ok().and_then(|pid| pid.parse().ok()); agent.is_some() }).await,
            "interactive fixture did not start");
        let agent = agent.unwrap();
        // A live real pane is listed to be watched and typed into: tests on the fake list theirs themselves.
        let (_, pane) = crate::watch_view::lookup("w", "watched").expect("the run's pane is listed");
        assert_eq!(pane.terminal_id, terminal(&binding));
        // The agent and the command it is waiting on.
        let found = pulse.cpu().await;
        cancel.send_replace(true);
        (agent, found)
    };
    let (_, (agent, found)) = tokio::join!(runtime.execute_coding("w", &binding, cancelled), read);
    assert!(crate::watch_view::lookup("w", "watched").is_none(), "the listing goes with the run");
    let found = found.expect("the hold names its agent");
    assert!(found.contains_key(&agent), "{agent} in {found:?}");
}

/// ov-1512: a long brief still opens the build's and the agent review's panes, and is never on the tmux command
/// line. ov-1488's second review round failed twice with "command too long": its launch was under the inline limit,
/// but the launch quotes the brief three times on its way to tmux, and each apostrophe grew to over a hundred bytes.
#[tokio::test]
async fn ov_1512_a_long_brief_opens_the_build_and_review_panes() {
    use farcooler_store::models::{Actor, AcceptanceItem, TaskUpdate};
    const MARKER: &str = "OV1512-BRIEF-MARKER";
    // Apostrophes under the old inline limit, which tmux refused once quoted; and a 100 KB ticket.
    let dense = format!("{MARKER} {}", "it's ".repeat(250));
    let long = format!("{MARKER} {}", "A finding to fix, quoted \"just so\". ".repeat(1_400));
    assert!(long.len() * 2 > 100_000, "a ticket of over 100 KB");
    for (intent, acceptance) in [(dense, "It doesn't fail.".to_owned()), (long.clone(), long)] {
        let (dir, mut runtime, fake) = three_gates("pass").await;
        fake.on_tmux();
        // The real launch, shells and all, with a stand-in for claude that records what reached it.
        let stand_in = dir.path().join("claude-stand-in");
        std::fs::write(&stand_in, r#"#!/usr/bin/python3
import json, os, pathlib, subprocess, sys
assert sys.argv[1] == 'claude', sys.argv
here = pathlib.Path(__file__).parent
# Every process above the agent, up to the tmux server whose argv began the session.
ancestors, pid = [], os.getppid()
while pid > 1:
    ppid, args = subprocess.run(['/bin/ps', '-ww', '-o', 'ppid=,args=', '-p', str(pid)],
        capture_output=True, text=True).stdout.strip().split(None, 1)
    ancestors.append(args)
    pid = int(ppid)
with (here / 'launches.jsonl').open('a') as f: f.write(json.dumps(dict(prompt=sys.argv[-1], ancestors=ancestors)) + '\n')
os.environ['TEST_LAUNCHED_PROMPT'] = sys.argv[-1]
agent = AGENT
os.execv(agent[0], agent)
"#.replace("AGENT", &serde_json::to_string(&scripted_agent::real_argv("pass", "claude")).unwrap())).unwrap();
        std::fs::set_permissions(&stand_in, std::fs::Permissions::from_mode(0o700)).unwrap();
        let _stand_in = crate::service::test_agent::stand_in(&stand_in);
        TEST_ARGV.with(|p| p.borrow_mut().take());
        let host = Uuid::now_v7();
        let root = runtime.store.create_repository_root(host, "/long-brief", 0).unwrap();
        let repo = runtime.store.create_repository(host, root.id, "long", "/long-brief/.git", "").unwrap();
        let ws = runtime.store.ensure_main_workspace(repo.id).unwrap();
        let task = runtime.store.create_task(ws.id, "Long brief", Actor::User).unwrap();
        let update = TaskUpdate { title: task.title.clone(), intent: intent.clone(),
            acceptance: vec![AcceptanceItem { id: Uuid::now_v7(), text: acceptance.clone(), met: false }],
            constraints: vec![], labels: vec![], worktree_id: None };
        runtime.store.update_task(task.id, task.resource_version, &update).unwrap();
        let definition = super::super::gate_tests::definition(&runtime);
        enqueue(&mut runtime, "w", &task.key, definition);
        let (mut stage, mut failure) = (String::new(), None);
        for time in 2..42 {
            runtime.pump(time).await.unwrap();
            let state = runtime.state("w").unwrap().unwrap();
            let item = &state.items[&task.key];
            (stage, failure) = (item.definition.stages.get(item.stage).map_or("end".into(), |s| s.id.clone()), item.failure.clone());
            if stage == "orchestrator-review" || item.phase == Phase::Failed { break; }
        }
        assert_eq!(stage, "orchestrator-review", "the build and its agent review both ran: {failure:?}");
        let launches: Vec<serde_json::Value> = std::fs::read_to_string(dir.path().join("launches.jsonl")).unwrap()
            .lines().map(|line| serde_json::from_str(line).unwrap()).collect();
        let reviews = launches.iter().filter(|l| l["prompt"].as_str().unwrap().starts_with("You are reviewing")).count();
        assert!(launches.len() > reviews && reviews > 0, "a build and a review launched: {}", launches.len());
        for launch in &launches {
            let prompt = launch["prompt"].as_str().unwrap();
            assert!(prompt.contains(&intent) && prompt.contains(&acceptance), "the whole ticket reaches the agent");
            for ancestor in launch["ancestors"].as_array().unwrap() {
                assert!(!ancestor.as_str().unwrap().contains(MARKER), "the brief is on a command line: {ancestor}");
            }
        }
    }
}

/// A real retained builder survives both a gate already running at launch and one arriving mid-turn.
#[tokio::test]
async fn a_landing_gate_keeps_a_native_builds_pane_until_it_resumes_and_finishes() {
    // A child harness lets the actual tmux client fail without changing this process's
    // environment or the fanout daemon's probes. The two failures used to report Gone,
    // causing native_turn to fail and quiesce_native to kill the still-live builder.
    if std::env::var_os("FC_PROBE_INJECTED").is_none() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let tmux = farcooler_core::programs::find("tmux").unwrap();
        let wrapper = dir.path().join("tmux");
        let script = r#"#!/bin/sh
if [ "$PPID" = "$FC_PROBE_OWNER" ] && [ "$5" = display-message ]; then
    case "$9" in '#{pane_dead}'*)
        # mkdir takes one of the server's two failure slots atomically. A count read from a file another probe
        # was rewriting read empty and let that probe through, so a scenario failed only once (ov-1539).
        if mkdir "$FC_PROBE_DIR/$2.1" 2>/dev/null || mkdir "$FC_PROBE_DIR/$2.2" 2>/dev/null; then
            echo injected >> "$FC_PROBE_DIR/injected"
            echo 'error connecting to server (Interrupted system call)' >&2
            exit 1
        fi;;
    esac
fi
exec REAL_TMUX "$@"
"#;
        std::fs::write(&wrapper, script.replace("REAL_TMUX", &farcooler_core::shell::shell_quote(tmux.to_str().unwrap()))).unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o700)).unwrap();
        let test = "workflow_runtime::native::coding_native::pane_contract::a_landing_gate_keeps_a_native_builds_pane_until_it_resumes_and_finishes";
        let output = std::process::Command::new("/bin/sh")
            .args(["-c", "export FC_PROBE_OWNER=$$; exec \"$@\"", "probe-owner"])
            .arg(std::env::current_exe().unwrap()).args(["--exact", test, "--nocapture"])
            .env("FC_PROBE_INJECTED", "1").env("FC_PROBE_DIR", dir.path())
            .env("PATH", format!("{}:{}", dir.path().display(), std::env::var("PATH").unwrap_or_default()))
            .output().unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        assert_eq!(std::fs::read_to_string(dir.path().join("injected")).unwrap().lines().count(), 8,
            "both pane probes failed in all four native gate scenarios");
        return;
    }
    super::unread_tests::native_gate_scenarios(true).await;
}

/// Missing ownership is not proof that nothing launched while the effect's server still has a pane.
#[tokio::test]
async fn workflow_native_review_without_owner_refuses_an_unfinished_open() {
    let (_dir, mut runtime, fake) = three_gates("never").await;
    let binding = held_review(&mut runtime).await;
    fake.on_tmux();
    let host = TestHost(server(&runtime.root, &binding));
    // Deliberately untagged: a tagged-only inventory must not mistake it for an empty server.
    assert!(host.0.run(&["new-session", "-d", "/bin/sleep 30"]).await.unwrap().ok());
    assert!(runtime.cancel_interrupted_native(&binding, None).await.is_err());
    assert!(!runtime.native_path(&binding, "settled").exists());
    assert!(!runtime.process_log(&binding).exists());
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn a_refused_launch_spends_no_attempt_and_starts_with_one_retry() {
    let (dir, mut runtime, fake) = super::tests::native_agent("hook-disconnect", "codex-engine").await;
    fake.on_tmux();
    let executable = dir.path().join("quarantined codex");
    std::fs::write(&executable, r#"#!/usr/bin/python3
import os, pathlib, sys
pathlib.Path(os.environ['FC_TEST_RAN']).touch()
assert sys.argv[1] == 'codex', sys.argv
os.environ['TEST_LAUNCHED_PROMPT'] = sys.argv[-1]
agent = AGENT
os.execv(agent[0], agent)
"#.replace("AGENT", &serde_json::to_string(&scripted_agent::real_argv("hook-disconnect", "codex")).unwrap())).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    quarantine(&executable);

    let link = dir.path().join("agent link");
    std::os::unix::fs::symlink(&executable, &link).unwrap();
    let _stand_in = crate::service::test_agent::stand_in(&link);
    assert_quarantine_refused(&mut runtime, &link, &dir.path().join("ran")).await;

    // The person runs the command the refusal names, then retries once.
    assert!(std::process::Command::new("/usr/bin/xattr")
        .args(["-d", "com.apple.quarantine"]).arg(&executable).status().unwrap().success());
    assert!(runtime.internal("w", Command::Retry { item: "ov-1469".into() }, Grant::Controller, 11)
        .unwrap().result.is_ok());
    assert_eq!(runtime.state("w").unwrap().unwrap().items["ov-1469"].retries, 0, "the refusal spent a retry");
    let store = runtime.store.clone();
    let retry = runtime.pump(11);
    tokio::pin!(retry);
    let started = dir.path().join("started");
    tokio::select! {
        result = &mut retry => panic!("retry ended before startup was confirmed: {result:?}"),
        cleared = wait_until(tokio::time::Instant::now() + Duration::from_secs(10), Duration::from_millis(20), || {
            let mut items = crate::engine_stuck::list();
            crate::engine_stuck::include_refusals(&store, &mut items);
            started.exists() && items.is_empty()
        }) => assert!(cleared, "a working retry still has a Needs You entry"),
    }
    let state = store.workflow_state("w").unwrap().unwrap();
    let item = &state.items["ov-1469"];
    assert_eq!((&item.phase, item.attempt), (&Phase::Running, 1));
    std::fs::write(dir.path().join("direction-ready"), "").unwrap();
    retry.await.unwrap();
    let state = store.workflow_state("w").unwrap().unwrap();
    assert!(state.items["ov-1469"].candidate.is_some(), "the retry did not produce its candidate");
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn the_native_launch_refuses_the_quarantined_binary_behind_an_npm_codex_launcher() {
    let (dir, mut runtime, fake) = super::tests::native_agent("pass", "codex-engine").await;
    fake.on_tmux();
    let node = farcooler_core::programs::find("node").expect("the npm launcher fixture requires Node.js");
    let arch = std::process::Command::new(&node).args(["-p", "process.arch"]).output().unwrap();
    assert!(arch.status.success());
    let (package, triple) = match std::str::from_utf8(&arch.stdout).unwrap().trim() {
        "arm64" => ("codex-darwin-arm64", "aarch64-apple-darwin"),
        "x64" => ("codex-darwin-x64", "x86_64-apple-darwin"),
        other => panic!("unexpected Node.js architecture {other}"),
    };
    let scope = dir.path().join("npm install/node_modules/@openai");
    let launcher = scope.join("codex/bin/codex.js");
    std::fs::create_dir_all(launcher.parent().unwrap()).unwrap();
    std::fs::write(&launcher, r#"#!/usr/bin/env node
const path = require("node:path");
const triple = process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
const pkg = require.resolve(`@openai/codex-darwin-${process.arch}/package.json`);
const binary = path.join(path.dirname(pkg), "vendor", triple, "bin", "codex");
require("node:fs").writeFileSync(process.env.FC_TEST_RAN, "launcher entered");
const result = require("node:child_process").spawnSync(binary, ["-c", "exit 0"], {stdio: "inherit"});
process.exit(result.status ?? 1);
"#).unwrap();
    std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700)).unwrap();
    let platform = scope.join(package);
    let executable = platform.join("vendor").join(triple).join("bin/codex");
    std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
    std::fs::write(platform.join("package.json"), "{}").unwrap();
    std::fs::copy("/bin/sh", &executable).unwrap();
    quarantine(&executable);

    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    std::os::unix::fs::symlink(&node, bin.join("node")).unwrap();
    let entry = bin.join("codex");
    std::os::unix::fs::symlink(&launcher, &entry).unwrap();
    let CodingHarness::Native { process, .. } = &mut runtime.coding.as_mut().unwrap().harness else { unreachable!() };
    process.environment.insert("PATH".into(), format!("{}:/usr/bin:/bin", bin.display()));

    let _stand_in = crate::service::test_agent::stand_in(&entry);
    assert_quarantine_refused(&mut runtime, &executable, &dir.path().join("ran")).await;
}

#[cfg(target_os = "macos")]
fn quarantine(executable: &Path) {
    assert!(std::process::Command::new("/usr/bin/xattr")
        .args(["-w", "com.apple.quarantine", "0081;00000000;test;"])
        .arg(executable).status().unwrap().success());
}

#[cfg(target_os = "macos")]
async fn assert_quarantine_refused(runtime: &mut Runtime, refused: &Path, ran: &Path) {
    use super::super::{coding_tests::admitted, tests::enqueue};

    TEST_ARGV.with(|p| p.borrow_mut().take());
    let CodingHarness::Native { process, .. } = &mut runtime.coding.as_mut().unwrap().harness else { unreachable!() };
    process.environment.insert("HOME".into(), ran.parent().unwrap().to_string_lossy().into_owned());
    process.environment.insert("FC_TEST_RAN".into(), ran.to_string_lossy().into_owned());
    let mut definition = runtime.configured_definition().unwrap();
    definition.stages.iter_mut().find(|s| s.kind == StageKind::Build).unwrap().max_attempts = 2;
    let ticket = "ov-1469";
    enqueue(runtime, "w", ticket, definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(runtime).await;
    assert!(matches!(binding.effect.kind, EffectKind::Execute(StageKind::Build)));
    let (_cancel, orders) = tokio::sync::watch::channel(false);
    let outcome = runtime.execute_coding("w", &binding, orders).await.unwrap();
    let Outcome::SafeFailureBecause(reason) = &outcome else { panic!("{outcome:?}") };
    // macOS may spell the fixture's root /tmp or /private/tmp.
    let canonical_refused = refused.canonicalize().unwrap();
    let names_executable = |text: &str| [refused, canonical_refused.as_path()].iter()
        .any(|path| text.contains(path.to_str().unwrap()));
    assert!(reason.contains("com.apple.quarantine") && names_executable(reason), "{reason}");
    let clears = |text: &str| [refused, canonical_refused.as_path()].iter().any(|path| text.ends_with(&format!(
        "/usr/bin/xattr -d com.apple.quarantine {}", farcooler_core::shell::shell_quote(path.to_str().unwrap()))));
    assert!(clears(reason), "no command to clear the mark: {reason}");
    assert!(!ran.exists(), "the refused launch ran");
    assert!(runtime.observe("w", &binding.effect, outcome, false, 10).unwrap());
    let item = &runtime.state("w").unwrap().unwrap().items[ticket];
    assert_eq!((&item.phase, item.attempt, item.retries), (&Phase::Failed, 1, 0), "the refusal spent an attempt");
    assert_eq!(item.pending, None, "the refused launch was queued again");
    let mut items = Vec::new();
    crate::engine_stuck::include_refusals(&runtime.store, &mut items);
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].item, ticket);
    assert!(items[0].question.contains("com.apple.quarantine"));
    assert!(names_executable(&items[0].question) && clears(&items[0].question));
    let startup = crate::engine_stuck::Startup::new("w", ticket, "codex");
    startup.observe(false, None, Some("The new attempt is waiting for input."), false, None);
    let mut items = crate::engine_stuck::list();
    let current = items.clone();
    crate::engine_stuck::include_refusals(&runtime.store, &mut items);
    assert_eq!(items, current);
}
