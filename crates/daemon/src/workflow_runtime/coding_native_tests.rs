use super::*;
use super::super::{coding_tests::{configured, admitted}, tests::{enqueue, finish}};
pub(crate) struct Fake;
impl Drop for Fake { fn drop(&mut self) { TEST_ARGV.with(|p| *p.borrow_mut() = None); } }
pub(crate) async fn native(mode: &str) -> (tempfile::TempDir, Runtime, Fake) { native_agent(mode, "claude").await }
/// `agent` is `claude`, `codex` or `cursor`, each with its hooks pinned as before ov-1088 (Codex's and Cursor's
/// committed in the repository), or `codex-engine`: Codex with the runner's own hooks file, outside the repository,
/// which the engine copies into the worktree (ov-1088). That agent checks it finds the copy before it starts.
pub(crate) async fn native_agent(mode: &str, agent: &str) -> (tempfile::TempDir, Runtime, Fake) {
    let (dir, runtime) = configured(false, "pass").await;
    native_in(dir, runtime, mode, agent).await
}
pub(in crate::workflow_runtime) async fn native_in(dir: tempfile::TempDir, mut runtime: Runtime, mode: &str, agent: &str)
    -> (tempfile::TempDir, Runtime, Fake)
{
    assert!(farcooler_core::programs::find("tmux").is_some(), "native ownership proof requires real tmux");
    let socket = runtime.root.join("h.sock");
    let engine = agent == "codex-engine";
    let agent = if engine { "codex" } else { agent };
    let hooks = if agent == "claude" { dir.path().join("native-settings.json") }
        else if engine { dir.path().join("engine-codex-hooks.json") }
        else { runtime.repository().join(if agent == "codex" { ".codex/hooks.json" } else { ".cursor/hooks.json" }) };
    std::fs::create_dir_all(hooks.parent().unwrap()).unwrap();
    let text = match agent {
        "claude" => serde_json::to_string(&crate::hook_install::claude_settings(&socket)).unwrap(),
        "codex" => serde_json::to_string_pretty(&crate::hook_install::native_codex_hooks(&socket)).unwrap(),
        _ => crate::hook_install::merge_cursor("{}", &socket),
    };
    std::fs::write(&hooks, text).unwrap();
    if agent != "claude" && !engine {
        let repo = runtime.repository();
        adapters::git(&repo, &["add", "--", hooks.to_str().unwrap()]).await.unwrap();
        adapters::git(&repo, &["-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false",
            "commit", "--quiet", "-m", "existing project hooks"]).await.unwrap();
        let base = adapters::git(&repo, &["rev-parse", "HEAD"]).await.unwrap();
        adapters::git(&repo, &["update-ref", runtime.landing_ref(), &base]).await.unwrap();
        runtime.coding.as_mut().unwrap().base = base;
    }
    let script = dir.path().join("interactive.py");
    std::fs::write(&script, r#"import json, os, pathlib, socket, subprocess, sys, time
assert all(os.isatty(fd) for fd in (0,1,2)), 'native launch needs a real PTY'
assert os.environ['TERM'] == 'xterm-256color'
mode = sys.argv[1]
agent = sys.argv[2]
session = os.environ['FARCOOLER_NATIVE_SESSION']
# Where Codex reads its hooks: the engine's copy of the runner's file, when it supplies them (ov-1088).
if 'EXPECT_CODEX_HOOKS' in os.environ and pathlib.Path('.codex/hooks.json').read_bytes() != pathlib.Path(os.environ['EXPECT_CODEX_HOOKS']).read_bytes():
    sys.exit(7)
# As `farcooler hook` does (crates/cli/src/hook.rs, first_contact): a hook that isn't gating writes its
# line and hangs up at once, without reading the daemon's answer (ov-1075).
def hook(event, sid=session, cwd=os.getcwd(), **extra):
    with socket.socket(socket.AF_UNIX) as s:
        if mode == 'active-steering' and event == 'PreToolUse' and agent in ('claude', 'codex'):
            # Run the command from the accepted pinned settings, including --gating, through the
            # actual CLI. Assert the harness's output shape, not the daemon's internal wire response.
            settings = json.loads(pathlib.Path(os.environ['TEST_AGENT_SETTINGS']).read_text())
            command = settings['hooks']['PreToolUse'][0]['hooks'][0]['command']
            payload = dict(session_id=sid, cwd=cwd, **extra)
            reply = subprocess.run(command, shell=True, input=json.dumps(payload), text=True, capture_output=True, check=True)
            return json.loads(reply.stdout)['hookSpecificOutput']
        s.connect(os.environ['FARCOOLER_NATIVE_HOOK_SOCKET'])
        takes = ['followup'] if mode in ('steering', 'active-steering') and event == 'Stop' and sid == session and cwd == os.getcwd() and 'agent_id' not in extra else []
        s.sendall((json.dumps(dict(agent=agent, event=event, takes=takes, payload=dict(session_id=sid,cwd=cwd,workspace_roots=[cwd],**extra)))+'\n').encode())
        if takes or (mode == 'leftover-resolve' and event == 'Stop'):
            return json.loads(s.makefile().readline())
hook('sessionStart' if agent == 'cursor' else 'SessionStart')
prompt = pathlib.Path(os.environ['TEST_LAUNCHED_PROMPT_FILE']).read_text() if 'TEST_LAUNCHED_PROMPT_FILE' in os.environ else os.environ['TEST_LAUNCHED_PROMPT']
hook('beforeSubmitPrompt' if agent == 'cursor' else 'UserPromptSubmit', prompt=prompt)
# Tests wait for this file to exist and then read the pid, so it appears with the pid already in it. Writing it in
# place created it empty first, and a read in that gap failed on a slow machine (ov-1533).
staged = pathlib.Path(os.environ['STARTED'] + '.' + str(os.getpid()))
staged.write_text(str(os.getpid()))
os.replace(staged, os.environ['STARTED'])
if mode == 'commit-then-interrupt' and pathlib.Path('result.txt').exists():
    hook('Stop', last_assistant_message='The work is already committed.')
    time.sleep(30)
if mode == 'hook-disconnect':
    ready = pathlib.Path(os.environ['STARTED']).with_name('direction-ready')
    while not ready.exists():
        time.sleep(0.01)
if mode in ('steering', 'active-steering'):
    ready = pathlib.Path(os.environ['STARTED']).with_name('direction-ready')
    for _ in range(500):
        if ready.exists(): break
        time.sleep(0.01)
    if mode == 'active-steering' and agent in ('claude', 'codex'):
        response = hook('PreToolUse', tool_name='Write', tool_input={'file_path':'result.txt'})
        assert response['hookEventName'] == 'PreToolUse', response
        assert response['permissionDecision'] == 'deny', response
        direction = response['permissionDecisionReason']
    else:
        # Between tool calls, direction gates the final Stop.
        response = hook('Stop', turn_id='probe-turn', last_assistant_message='first reply')
        if agent == 'codex':
            duplicate = hook('Stop', turn_id='probe-turn', last_assistant_message='first reply')
            assert duplicate == response, (duplicate, response)
        direction = response['followup_message']
    assert 'Use the new API' in direction, response
    pathlib.Path(os.environ['STARTED']).with_name('continued').write_text(direction)
if mode == 'model-refused':
    print("■ The 'gpt-6.1-luna' model is not supported when using Codex with a ChatGPT account", flush=True)
    time.sleep(30)
if mode == 'codex-limit':
    # What Codex's terminal printed on Nov 27, byte for byte; then it sits at its prompt (ov-1515).
    os.write(1, pathlib.Path(os.environ['LIMIT_BYTES']).read_bytes())
    time.sleep(30)
if mode == 'first-run':
    # Stopped at a first-run prompt, as a claude meeting a folder it has never trusted is (ov-1705).
    os.write(1, pathlib.Path(os.environ['FIRST_RUN_SCREEN']).read_bytes())
    time.sleep(600)
if mode == 'claude-limit':
    hook('StopFailure', error='rate_limit', last_assistant_message="You've hit your session limit \u00b7 resets 1pm (America/Los_Angeles)")
    time.sleep(30)
if mode == 'barrier':
    d = pathlib.Path(os.environ['STARTED']).parent / 'barrier'
    d.mkdir(exist_ok=True)
    (d / session).write_text(os.environ['FARCOOLER_NATIVE_HOOK_SOCKET'])
    t = time.time()
    while len(list(d.iterdir())) < 2:
        if time.time() - t > 20: sys.exit(9)
        time.sleep(0.05)
if mode in ('no-changes', 'no-changes-bare', 'dirty-no-commit'):
    if mode == 'dirty-no-commit':
        pathlib.Path('result.txt').write_text('work kept without a commit')
    if agent == 'cursor':
        # Cursor's stop hook carries no prose; it names the transcript, where the prose is (ov-1235).
        extra = {}
        if mode != 'no-changes-bare':
            t = pathlib.Path(os.environ['STARTED']).parent / 'cursor-transcript.jsonl'
            t.write_text(json.dumps(dict(role='user', message=dict(content=[dict(type='text', text='<user_query>go</user_query>')]))) + '\n'
                + json.dumps(dict(role='assistant', message=dict(content=[dict(type='text', text='Looking at the ticket.')]))) + '\n'
                + json.dumps(dict(role='assistant', message=dict(content=[dict(type='text', text='I could not read the ticket; the runner request hung.')]))) + '\n'
                + json.dumps(dict(type='turn_ended', status='success')) + '\n')
            extra = dict(transcript_path=str(t))
        hook('stop', **extra)
    else:
        hook('Stop', last_assistant_message='I could not read the ticket; the runner request hung.')
    time.sleep(30)
if mode in ('background', 'abandon'):
    # Ends its turn with its work uncommitted, as an agent that backgrounds a wait does (ov-1090). `background` is
    # woken when the wait is over and commits in its next turn; `abandon` never comes back.
    pathlib.Path('result.txt').write_text('started before the wait')
    hook('Stop')
    if mode == 'abandon':
        time.sleep(30)
    else:
        release = pathlib.Path(os.environ['STARTED']).with_name('resume-background')
        while not release.exists():
            time.sleep(0.01)
        assert pathlib.Path('result.txt').read_text() == 'started before the wait'
if mode in ('move', 'zero-tokens'):
    # Each agent says who it is and whether it found the last one's uncommitted work, then stays at work.
    work = pathlib.Path('result.txt')
    with open(pathlib.Path(os.environ['STARTED']).with_name('agents'), 'a') as f:
        f.write(json.dumps(dict(pid=os.getpid(), cwd=os.getcwd(), model=os.environ.get('FARCOOLER_WORKFLOW_MODEL'),
            found=work.read_text() if work.exists() else None)) + '\n')
    work.write_text('half done')
    time.sleep(30)
if mode == 'cancel':
    subprocess.run(['/bin/sleep','30'])
else:
    pathlib.Path('result.txt').write_text('candidate native PTY')
    subprocess.check_call(['/usr/bin/git','add','--','result.txt'])
    subprocess.check_call(['/usr/bin/git','-c','commit.gpgsign=false','commit','--quiet','-m','native build'])
    if mode == 'commit-then-interrupt':
        pathlib.Path(os.environ['STARTED']).with_name('committed').touch()
        time.sleep(30)
    print('native stdout evidence', flush=True)
    print('native stderr evidence', file=sys.stderr, flush=True)
    # A terminal UI can erase both the screen and scrollback before its final hook.
    print('\x1b[2J\x1b[3J\x1b[Hscreen after clearing evidence', flush=True)
    if mode == 'leftover-group':
        child = subprocess.Popen(['/bin/sh', '-c', "trap '' TERM; echo ready; exec /bin/sleep 60"], stdout=subprocess.PIPE)
        assert child.stdout.readline() == b'ready\n'
        pathlib.Path(os.environ['STARTED']).with_name('leftover').write_text(str(child.pid))
        hook('Stop', last_assistant_message='Build is done.')
        sys.exit(0)
    if mode in ('leftover-exit', 'leftover-resolve'):
        release = pathlib.Path(os.environ['STARTED']).with_name('release-leftover')
        argv = ['/bin/sleep', '3'] if mode == 'leftover-exit' else [
            '/bin/sh', '-c', 'i=0; while [ "$i" -lt 300 ] && [ ! -e "$1" ]; do sleep .1; i=$((i+1)); done', 'leftover', str(release)]
        job = subprocess.Popen(argv, start_new_session=True,
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        pathlib.Path(os.environ['STARTED']).with_name('leftover').write_text(str(job.pid))
        # Let the hold see the parent edge before macOS reparents this child.
        time.sleep(0.35)
        if mode == 'leftover-resolve':
            hook('Stop', last_assistant_message='Saved before quiescence.')
        sys.exit(0)
    if mode == 'vm':
        # As ov-1504's builder did (ov-1604): start a VM that outlives the turn, outside the agent's session.
        root = pathlib.Path(os.environ['STARTED']).parent
        (root / 'vm-env').write_text(json.dumps({k: os.environ.get(k) for k in ('FARCOOLER_SCRATCH', 'LIMA_HOME', 'COLIMA_HOME')}))
        instance = pathlib.Path(os.environ.get('LIMA_HOME') or str(root / 'dot-lima')) / 'fcdiag'
        instance.mkdir(parents=True)
        agent_vm = subprocess.Popen(['/bin/sh', '-c', 'i=0; while [ "$i" -lt 600 ]; do sleep .1; i=$((i+1)); done',
            'limactl', 'hostagent', '--pidfile', str(instance / 'ha.pid'), 'fcdiag'],
            start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        (instance / 'ha.pid').write_text(str(agent_vm.pid))
        (root / 'vm-pid').write_text(str(agent_vm.pid))
        time.sleep(0.35)
        hook('Stop', last_assistant_message='Reproduced it in a VM.')
        sys.exit(0)
    stop = 'stop' if agent == 'cursor' else 'Stop'
    hook(stop, sid='foreign')
    hook(stop, cwd='/foreign')
    if agent == 'claude': hook(stop, agent_id='subagent')
    if mode != 'foreign-only': hook('StopFailure' if mode == 'failed' else stop, error='authentication_failed')
    time.sleep(30)
"#).unwrap();
    let CodingHarness::Command(mut process) = runtime.coding.as_ref().unwrap().harness.clone() else { unreachable!() };
    process.argv.clear();
    process.timeout_ms = match mode {
        "foreign-only" => 300,
        "hook-disconnect" | "commit-then-interrupt" => 15_000,
        // The barrier waits up to 20 seconds for the other build, and the turn must outlast that wait and the
        // commit after it. With 5 seconds against a 4-second wait, a second launch a few seconds late on a loaded
        // runner ran the first build past its limit (ov-1577, run 45875465012).
        "background" | "move" | "barrier" => 30_000,
        "zero-tokens" | "first-run" => 600_000,
        // The agent writes what the test reads (`vm-env`, `vm-pid`) after its commit and before its Stop, so only
        // its Stop or exit may end the turn. At 5 seconds a slow Mac ended it first, and the build settled with
        // neither file written (ov-1863). The test's own 60-second bound catches a hang.
        "vm" => 600_000,
        _ => 5000,
    };
    if mode == "active-steering" && matches!(agent, "claude" | "codex") {
        let exe = std::env::current_exe().unwrap();
        let profile = farcooler_core::scratch::cargo_profile(&exe).unwrap();
        assert!(profile.join("farcooler").is_file(), "build the hook CLI with cargo build -p farcooler-cli before this test");
        let bin = dir.path().join("hook-bin"); std::fs::create_dir(&bin).unwrap();
        std::os::unix::fs::symlink(profile.join("farcooler"), bin.join(farcooler_protocol::CHANNEL.cli_binary_name())).unwrap();
        process.environment.insert("PATH".into(), format!("{}:{}:/usr/bin:/bin", bin.display(), profile.display()));
        process.environment.insert("TEST_AGENT_SETTINGS".into(), hooks.to_string_lossy().into_owned());
    }
    if mode == "first-run" {
        let capture = concat!(env!("CARGO_MANIFEST_DIR"), "/../core/captures/claude-trust-gate-2026-12.txt");
        process.environment.insert("FIRST_RUN_SCREEN".into(), capture.into());
    }
    if mode == "codex-limit" {
        let capture = concat!(env!("CARGO_MANIFEST_DIR"), "/src/workflow_runtime/fixtures/codex-usage-limit.bin");
        process.environment.insert("LIMIT_BYTES".into(), capture.into());
    }
    if engine { process.environment.insert("EXPECT_CODEX_HOOKS".into(), hooks.to_string_lossy().into_owned()); }
    TEST_ARGV.with(|p| *p.borrow_mut() = Some(vec!["/usr/bin/python3".into(), script.to_string_lossy().into_owned(), mode.into(), agent.into()]));
    let root = runtime.root.clone();
    let config = runtime.coding.as_mut().unwrap();
    let file = LaunchFile { path: hooks.canonicalize().unwrap(), digest: digest(&std::fs::read(hooks).unwrap()) };
    config.harness = CodingHarness::Native { preset: agent.into(), settings: (agent == "claude").then(|| file.clone()),
        project_hooks: (agent != "claude" && !engine).then(|| file.clone()), codex_hooks: engine.then_some(file),
        plugin_dir: None, prompt: "implement the selected task".into(), process };
    // Persist private trusted config before enqueue, then exercise the public reopen path.
    std::fs::write(root.join("coding.json"), serde_json::to_vec(config).unwrap()).unwrap();
    drop(runtime);
    (dir, Runtime::open(&root).unwrap(), Fake)
}
#[test]
fn workflow_native_startup_refusal_requires_the_codex_error_line() {
    let line = "■ The 'gpt-6.1-luna' model is not supported when using Codex with a ChatGPT account";
    assert!(startup_refusal(Agent::Codex, &line.replace("using Codex", "using\nCodex")).is_some());
    assert!(startup_refusal(Agent::Claude, line).is_none());
    assert!(startup_refusal(Agent::Codex, &format!("quoted: {line}")).is_none());
    assert!(startup_refusal(Agent::Codex, "Ready. All checks passed.").is_none());
}

#[tokio::test]
async fn ov_1308_codex_long_ticket_starts_with_bounded_window_command() {
    use farcooler_store::models::{Actor, AcceptanceItem, TaskUpdate};
    let (dir, mut runtime, _fake) = native_agent("pass", "codex-engine").await;
    // This executable receives the generated CLI arguments after both file substitutions
    // have run in the login shell. It never reads TEST_LAUNCHED_PROMPT[_FILE].
    let stand_in = dir.path().join("codex-stand-in");
    std::fs::write(&stand_in, r#"#!/usr/bin/python3
import json, os, pathlib, sys
assert sys.argv[1] == 'codex', sys.argv
assert os.getpid() == os.getpgrp(), 'the agent replaced its launch shells'
assert 'TEST_LAUNCHED_PROMPT' not in os.environ
assert 'TEST_LAUNCHED_PROMPT_FILE' not in os.environ
pathlib.Path(__file__).with_name('received.json').write_text(json.dumps(sys.argv[2:]))
os.environ['TEST_LAUNCHED_PROMPT'] = sys.argv[-1]
os.execv('/usr/bin/python3', ['/usr/bin/python3', str(pathlib.Path(__file__).with_name('interactive.py')), 'pass', 'codex'])
"#).unwrap();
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
        let (dir, mut runtime, _fake) = native_agent("pass", "codex").await;
        let mut definition = runtime.configured_definition().unwrap();
        if review {
            definition = super::super::gate_tests::definition(&runtime);
            definition.stages.retain(|s| !matches!(s.kind, StageKind::Review(Reviewer::Orchestrator(_) | Reviewer::Person(_))));
            definition.models.insert("agent-review".into(), vec!["codex".into()]);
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

#[tokio::test]
async fn ov_1548_zero_tokens_ends_two_native_panes_and_fails_the_build() {
    let (dir, mut runtime, _fake) = native("zero-tokens").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let started = dir.path().join("started");
    let mut first_tree = None;
    for attempt in 1..=2 {
        let binding = admitted(&runtime).await;
        assert_eq!(binding.effect.kind, EffectKind::Execute(StageKind::Build));
        let tree = runtime.tree(&binding);
        assert_eq!(first_tree.get_or_insert_with(|| tree.clone()), &tree);
        let (_cancel, cancel) = tokio::sync::watch::channel(false);
        let expire = async {
            tokio::time::timeout(Duration::from_secs(10), async {
                while !started.exists() { tokio::time::sleep(Duration::from_millis(10)).await; }
            }).await.expect("the fake builder launched");
            let pid: i32 = std::fs::read_to_string(&started).unwrap().parse().unwrap();
            tokio::time::pause();
            tokio::time::advance(Duration::from_secs(170)).await;
            assert_eq!(unsafe { libc::kill(pid, 0) }, 0, "the builder gets three minutes");
            tokio::time::advance(Duration::from_secs(10)).await;
            tokio::time::resume();
            pid
        };
        let (outcome, pid) = tokio::join!(
            tokio::time::timeout(Duration::from_secs(190), runtime.execute_coding("w", &binding, cancel)), expire);
        let outcome = outcome.unwrap().unwrap();
        assert_eq!(outcome, Outcome::BuildStartupTimeout);
        assert_ne!(unsafe { libc::kill(pid, 0) }, 0, "settlement proves the process exited");
        assert_eq!(server(&runtime.root, &binding).pane_life("%0", terminal(&binding)).await.unwrap(),
            farcooler_tmux::PaneLife::Gone);
        let recovered = runtime.reconcile_coding(&binding).await.unwrap();
        assert_eq!(recovered, outcome, "the same timeout survives recovery");
        assert!(runtime.observe("w", &binding.effect, outcome, false, 2 + attempt).unwrap());
        std::fs::remove_file(&started).unwrap();
    }
    let state = runtime.state("w").unwrap().unwrap();
    let item = &state.items["one"];
    assert_eq!(item.phase, Phase::Failed);
    assert!(item.failure.as_deref().unwrap().contains("no tokens within 3 minutes on either launch"));
    assert_eq!(item.retries, 0);
    assert!(runtime.store.workflow_outbox("w").unwrap().iter().all(|entry| !entry.active));
    assert_eq!(std::fs::read_to_string(dir.path().join("agents")).unwrap().lines().count(), 2);
}

/// A build that makes no progress because its pane is stopped at a first-run prompt fails by the prompt's name, read
/// off the pane, not as a build that produced no tokens (ov-1705).
#[tokio::test]
async fn a_build_stopped_at_a_first_run_prompt_fails_by_the_prompts_name() {
    let (dir, mut runtime, _fake) = native("first-run").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let started = dir.path().join("started");
    let screen = include_str!("../../../core/captures/claude-trust-gate-2026-12.txt");
    let (_cancel, cancel) = tokio::sync::watch::channel(false);
    let expire = async {
        tokio::time::timeout(Duration::from_secs(10), async {
            while !started.exists() { tokio::time::sleep(Duration::from_millis(10)).await; }
        }).await.expect("the fake builder launched");
        // The prompt is on the pane before the deadline passes.
        let host = server(&runtime.root, &binding);
        tokio::time::timeout(Duration::from_secs(10), async {
            while !host.capture_screen("%0").await.unwrap_or_default().contains("Quick safety check") {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }).await.expect("the prompt was drawn");
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(181)).await;
        tokio::time::resume();
    };
    let (outcome, ()) = tokio::join!(
        tokio::time::timeout(Duration::from_secs(190), runtime.execute_coding("w", &binding, cancel)), expire);
    let reason = crate::engine_stuck::first_run_report("claude", screen).expect("the trust prompt");
    assert_eq!(outcome.unwrap().unwrap(), Outcome::SafeFailureBecause(reason));
}

/// The step's private tmux server goes with its run: a caller that drops the run, as a cancelled one does, leaves no
/// pane and no agent behind.
#[tokio::test]
async fn a_dropped_native_run_takes_its_server_with_it() {
    let (dir, mut runtime, _fake) = native("cancel").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let started = dir.path().join("started");
    let (_cancel, cancel) = tokio::sync::watch::channel(false);
    tokio::select! {
        outcome = runtime.execute_coding("w", &binding, cancel) => panic!("the build ended by itself: {outcome:?}"),
        () = async { while !started.exists() { tokio::time::sleep(Duration::from_millis(10)).await; } } => {}
    }
    let pid: i32 = std::fs::read_to_string(&started).unwrap().parse().unwrap();
    let host = server(&runtime.root, &binding);
    for _ in 0..500 {
        if host.list_tagged_panes().await.map_or(true, |panes| panes.is_empty()) && unsafe { libc::kill(pid, 0) } != 0 { return; }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the dropped run's pane or agent is still there");
}

#[tokio::test(start_paused = true)]
async fn ov_1548_a_token_record_disarms_the_startup_deadline() {
    let clock = super::super::native_control::ActiveClock::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("transcript.jsonl");
    let mut startup = BuildStartup { transcript: Some(path.clone()), ..Default::default() };
    tokio::time::advance(FIRST_TOKENS_WITHIN - Duration::from_secs(1)).await;
    assert!(!startup.expired(Agent::Codex, &clock));
    tokio::time::advance(Duration::from_secs(1)).await;
    assert!(startup.expired(Agent::Codex, &clock));
    std::fs::write(path, concat!(
        r#"{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"output_tokens":1}}}}"#,
        "\n",
    )).unwrap();
    assert!(!startup.expired(Agent::Codex, &clock));
    tokio::time::advance(FIRST_TOKENS_WITHIN).await;
    assert!(!startup.expired(Agent::Codex, &clock));
}

#[tokio::test]
async fn ov_1548_orchestrator_can_hold_and_resume_a_live_builder() {
    use farcooler_protocol::workflow_commands::{Action, Mutation};
    let (dir, mut runtime, _fake) = native("cancel").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let owner = dir.path().join("started");
    let (cancel, cancelled) = tokio::sync::watch::channel(false);
    let control = |name: &str, sequence: u64| {
        let state = runtime.state("w").unwrap().unwrap();
        let item = &state.items["one"];
        let mutation = Mutation { id: format!("{name}-{sequence}"), revision: state.revision, epoch: state.epoch, sequence };
        (mutation, "one".to_owned(), item.run.clone(), item.pin.clone())
    };
    let hold = async {
        tokio::time::timeout(Duration::from_secs(10), async {
            while !owner.exists() { tokio::time::sleep(Duration::from_millis(10)).await; }
        }).await.expect("the fake builder launched");
        let pid: i32 = std::fs::read_to_string(&owner).unwrap().parse().unwrap();
        let (mutation, item, run, pin) = control("hold", 1);
        let held = runtime.wire_command("w", "orchestrator", Action::Hold { mutation, item, run, pin }).unwrap();
        assert!(held.pointer("/receipt/result/Ok").is_some(), "{held}");
        assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Cancelling);
        let (mutation, item, run, pin) = control("resume", 2);
        let early = runtime.wire_command("w", "orchestrator", Action::ResumeTicket { mutation, item, run, pin }).unwrap();
        assert!(early["receipt"]["reason"].as_str().unwrap().contains("still stopping"));
        cancel.send_replace(true);
        pid
    };
    let (_, pid) = tokio::join!(runtime.execute_coding("w", &binding, cancelled), hold);
    runtime.pump(3).await.unwrap();
    let held = runtime.state("w").unwrap().unwrap();
    assert_eq!(held.items["one"].phase, Phase::Held);
    assert_ne!(unsafe { libc::kill(pid, 0) }, 0);
    runtime.pump(4).await.unwrap();
    assert!(runtime.store.workflow_outbox("w").unwrap().iter().all(|entry| !entry.active));
    let root = runtime.root.clone();
    drop(runtime);
    let runtime = Runtime::open(&root).unwrap();
    let state = runtime.state("w").unwrap().unwrap();
    assert_eq!(state.items["one"].phase, Phase::Held);
    let action = Action::ResumeTicket { mutation: Mutation { id: "resume-held".into(), revision: state.revision,
        epoch: state.epoch, sequence: 3 }, item: "one".into(), run: state.items["one"].run.clone(), pin: state.items["one"].pin.clone() };
    let reply = runtime.wire_command("w", "orchestrator", action).unwrap();
    assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    let resumed = admitted(&runtime).await;
    assert_eq!(resumed.effect.kind, EffectKind::Execute(StageKind::Build));
    assert_ne!(binding.effect.id, resumed.effect.id);
    assert_eq!(runtime.tree(&binding), runtime.tree(&resumed));
}

#[tokio::test]
async fn workflow_native_startup_model_refusal_fails_promptly_with_reason() {
    let (_dir, mut runtime, _fake) = native_agent("model-refused", "codex").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    tokio::time::timeout(Duration::from_secs(4), finish(&mut runtime, "w")).await
        .expect("a startup refusal must release its slot before the turn deadline");
    let item = &runtime.state("w").unwrap().unwrap().items["one"];
    assert_eq!(item.phase, Phase::Failed);
    assert!(item.failure.as_ref().unwrap().contains("not supported when using Codex"));
}

#[tokio::test]
async fn ov_1515_an_agent_at_its_limit_fails_the_step_at_once_saying_until_when() {
    for (mode, agent, said) in [
        ("codex-limit", "codex", "usage limit until Dec 1st, 2026 1:23 AM (Codex)"),
        ("claude-limit", "claude", "usage limit until 1pm (America/Los_Angeles) (Claude)"),
    ] {
        let (_dir, mut runtime, _fake) = native_agent(mode, agent).await;
        // Two attempts: neither is spent launching against the same limit again.
        let mut definition = runtime.configured_definition().unwrap();
        definition.stages.iter_mut().for_each(|s| s.max_attempts = 2);
        enqueue(&mut runtime, "w", "one", definition);
        runtime.pump(2).await.unwrap();
        // Well inside the step's own time limit.
        let state = tokio::time::timeout(Duration::from_secs(4), finish(&mut runtime, "w")).await
            .unwrap_or_else(|_| panic!("{mode}: a limit must end the step at once"));
        let item = &state.items["one"];
        assert_eq!((&item.phase, item.attempt), (&Phase::Failed, 1), "{mode}: {item:?}");
        assert_eq!(item.failure.as_deref(), Some(said), "{mode}");
        // Needs You reads it back from the store, as one item for the provider.
        let mut stuck = Vec::new();
        crate::engine_stuck::include_limits(&runtime.store, &mut stuck);
        let [listed] = &stuck[..] else { panic!("{mode}: {stuck:?}") };
        assert!(listed.question.contains("It stopped one."), "{mode}: {}", listed.question);
        assert!(listed.question.contains(said.split(" (").next().unwrap()), "{mode}: {}", listed.question);
    }
}

#[tokio::test]
async fn ov_1515_moving_a_running_ticket_stops_its_agent_and_starts_the_new_model_in_the_same_tree() {
    use farcooler_workflow::Command;
    let (dir, mut runtime, _fake) = native("move").await;
    let mut definition = runtime.configured_definition().unwrap();
    let build = definition.stages.iter().find(|s| s.kind == StageKind::Build).unwrap().id.clone();
    definition.models.insert(build, vec!["claude".into(), "claude:sonnet".into()]);
    enqueue(&mut runtime, "w", "one", definition);
    let controller = runtime.controller();
    let handle = runtime.command_handle(&controller).unwrap();
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move { runtime.run(shutdown).await.unwrap(); runtime });
    let log = dir.path().join("agents");
    let agents = || std::fs::read_to_string(&log).unwrap_or_default().lines()
        .map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap()).collect::<Vec<_>>();
    let until = |n: usize| async move {
        super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(20), Duration::from_millis(20),
            || agents().len() >= n).await
    };
    assert!(until(1).await, "the first build never started");
    let state = handle.state("w").await.unwrap().unwrap();
    let request = super::super::Request { id: "move".into(), workspace: "w".into(), expected_revision: state.revision,
        sequence: state.source_sequences.get("controller").copied().unwrap_or(0) + 1,
        command: Command::SetModel { item: "one".into(), model: "claude:sonnet".into(), step: None } };
    let receipt = handle.submit(&controller, request, 20).await.unwrap();
    assert!(receipt.result.is_ok(), "{receipt:?}");
    let second = until(2).await;
    let state = handle.state("w").await.unwrap().unwrap();
    assert!(second, "the new model's build never started: {:?}", state.items["one"]);
    let seen = agents();
    assert_eq!((seen[0]["model"].as_str(), seen[1]["model"].as_str()), (Some("claude"), Some("claude:sonnet")));
    assert_eq!(seen[0]["cwd"], seen[1]["cwd"], "the same worktree");
    assert_eq!(seen[1]["found"], "half done", "with the first agent's uncommitted work in it");
    let first = seen[0]["pid"].as_i64().unwrap() as i32;
    assert_ne!(unsafe { libc::kill(first, 0) }, 0, "the old agent has ended");
    assert_eq!(state.items["one"].models.values().next().unwrap(), "claude:sonnet");
    stop.send(true).unwrap();
    task.await.unwrap();
}

#[tokio::test]
async fn workflow_execution_native_turn_stays_present_during_verification() {
    let (_dir, mut runtime, _fake) = native("pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let mut running = Vec::new();
    let mut futures = Vec::new();
    runtime.launch_ready(&["w".into()], 3, &mut running, &mut futures, &mut 0).await.unwrap();
    let binding = &running[0].binding;
    let command = runtime.coding_command(binding).unwrap();
    let activity = runtime.activities.lock().unwrap().get(&("w".into(), binding.effect.id.clone())).unwrap().clone();
    // Run just the native turn, pausing the adapter before its ProcessFact and candidate checks.
    super::super::execution::ACTIVITY.scope(activity, async {
        assert_eq!(runtime.run_native(binding, &command, running[0].cancel.subscribe()).await.unwrap().code, Some(0));
        assert_eq!(runtime.execution_state("w").unwrap().unwrap().items["one"].phase, Phase::Running);
    }).await;
    drop(futures);
}

#[tokio::test]
async fn workflow_native_session_lost_without_receipt_leaves_running_in_one_scan() {
    let (dir, mut runtime, _fake) = native("cancel").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap(); // Provision; the next effect launches the agent.
    let mut running = Vec::new();
    let mut futures = Vec::new();
    runtime.launch_ready(&["w".into()], 3, &mut running, &mut futures, &mut 0).await.unwrap();
    let started = dir.path().join("started");
    tokio::select! {
        _ = super::super::next_finished(&mut futures) => panic!("agent ended before it started"),
        _ = async {
            tokio::time::timeout(Duration::from_secs(3), async {
                while !started.exists() { tokio::time::sleep(Duration::from_millis(10)).await; }
            }).await.unwrap();
        } => {}
    }
    assert_eq!(runtime.execution_state("w").unwrap().unwrap().items["one"].phase, Phase::Running);
    let pid: i32 = std::fs::read_to_string(started).unwrap().parse().unwrap();
    unsafe { libc::kill(pid, libc::SIGKILL); }
    let (index, _) = tokio::time::timeout(Duration::from_secs(2), super::super::next_finished(&mut futures))
        .await.expect("a dead session must not wait for the five-second turn deadline");
    let lost = runtime.execution_state("w").unwrap().unwrap();
    assert_eq!(lost.items["one"].phase, Phase::Uncertain);
    assert!(lost.items["one"].execution.as_ref().unwrap().text.contains("lost without a receipt"));
    let job = running.remove(index); futures.remove(index);
    runtime.activities.lock().unwrap().remove(&(job.workspace.clone(), job.effect.id.clone()));
    runtime.observe("w", &job.effect, Outcome::Uncertain, false, 4).unwrap();
    let item = &runtime.execution_state("w").unwrap().unwrap().items["one"];
    assert_eq!(item.phase, Phase::Uncertain);
    assert!(item.execution.is_none(), "settled uncertainty must not invent a new session-loss observation");
}

#[tokio::test]
async fn native_claude_configuration_refuses_missing_or_non_gating_context_hooks() {
    for gating in [None, Some(false)] {
        let (dir, runtime, _fake) = native("pass").await;
        runtime.exec.validate_native_host().unwrap();
        let mut config = runtime.coding.clone().unwrap();
        let CodingHarness::Native { settings: Some(file), .. } = &mut config.harness else { unreachable!() };
        let mut broken: serde_json::Value = serde_json::from_slice(&std::fs::read(&file.path).unwrap()).unwrap();
        match gating {
            None => { broken["hooks"].as_object_mut().unwrap().remove("PreToolUse"); }
            Some(_) => {
                let command = broken["hooks"]["PreToolUse"][0]["hooks"][0]["command"].as_str().unwrap();
                broken["hooks"]["PreToolUse"][0]["hooks"][0]["command"] = command.replace(" --gating", "").into();
            }
        }
        let bytes = serde_json::to_vec(&broken).unwrap();
        std::fs::write(&file.path, &bytes).unwrap();
        file.digest = digest(&bytes);
        let error = runtime.exec.validate_native_configuration(&config).expect_err("missing context hook");
        assert!(error.to_string().contains("synchronous gating PreToolUse"), "{error}");
        let root = runtime.root.clone();
        std::fs::write(root.join("coding.json"), serde_json::to_vec(&config).unwrap()).unwrap();
        drop(runtime); // Release the writer lock so reopen reaches hook validation.
        assert!(matches!(Runtime::open(&root), Err(Error::Refused(reason))
            if reason.contains("synchronous gating PreToolUse")), "reopened {gating:?} hook");
        assert!(!dir.path().join("started").exists(), "a refused configuration never launches");
    }
}
#[tokio::test]
async fn workflow_coding_native_real_pty_normalized_hooks_and_quiescence() {
    let _ = tracing_subscriber::fmt().with_max_level(tracing::Level::WARN).try_init();
    for agent in ["claude", "codex", "cursor", "codex-engine"] {
        eprintln!("native fixture agent: {agent}");
        let (dir, mut runtime, _fake) = native_agent("pass", agent).await;
        let definition = runtime.configured_definition().unwrap();
        enqueue(&mut runtime, "w", "one", definition);
        assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Done, "{agent}");
        if agent == "codex-engine" {
            // Codex ran with the hooks, and they stayed the worktree's: what landed holds no hooks file.
            let landed = adapters::git(&runtime.repository(), &["ls-tree", "-r", "--name-only", runtime.landing_ref()]).await.unwrap();
            assert!(landed.contains("result.txt") && !landed.contains(".codex"), "{landed}");
        }
        let pid: i32 = std::fs::read_to_string(dir.path().join("started")).unwrap().parse().unwrap();
        assert_ne!(unsafe { libc::kill(pid, 0) }, 0, "native TUI must be reaped before candidate success");
        let left: Vec<_> = std::fs::read_dir(&runtime.root).unwrap().map(|e| e.unwrap().file_name())
            .filter(|n| n.to_string_lossy().ends_with(".sock")).collect();
        assert!(left.is_empty(), "{agent}: {left:?}");
    }
}
#[tokio::test]
async fn ov_1217_long_ticket_build_and_review_settle_from_native_hooks() {
    use farcooler_store::models::{Actor, AcceptanceItem, TaskUpdate};
    let (_dir, mut runtime, _fake) = super::super::gate_tests::three_gates("subdir").await;
    let host = Uuid::now_v7();
    let root = runtime.store.create_repository_root(host, "/long-brief", 0).unwrap();
    let repo = runtime.store.create_repository(host, root.id, "brief", "/long-brief/.git", "").unwrap();
    let workspace = runtime.store.ensure_main_workspace(repo.id).unwrap();
    let task = runtime.store.create_task(workspace.id, "Long native ticket", Actor::User).unwrap();
    // The prompt itself exceeds the old limit; quotes, newlines and non-ASCII text also grow on the wire.
    let intent = format!("{}{}", "x".repeat(70_000), "\"\\\n修复".repeat(500));
    let acceptance = "Keep every acceptance line intact.";
    runtime.store.update_task(task.id, task.resource_version, &TaskUpdate {
        title: task.title.clone(), intent: intent.clone(),
        acceptance: vec![AcceptanceItem { id: Uuid::now_v7(), text: acceptance.into(), met: false }],
        constraints: vec!["Keep native hook ownership checks.".into()], labels: vec![], worktree_id: None,
    }).unwrap();
    let mut definition = super::super::gate_tests::definition(&runtime);
    definition.stages.retain(|s| !matches!(s.kind, StageKind::Review(Reviewer::Orchestrator(_) | Reviewer::Person(_))));
    enqueue(&mut runtime, "w", &task.key, definition);
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items[&task.key].phase, Phase::Done, "{state:?}");
    let mut settled = Vec::new();
    for entry in std::fs::read_dir(runtime.root.join("receipts")).unwrap() {
        let path = entry.unwrap().path();
        if !path.to_string_lossy().ends_with(".native-settled.json") { continue; }
        let NativeSettlement::Launched { owner, hooks, completed, .. } = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
            else { panic!("the native step never launched") };
        assert_eq!(completed, Some(true));
        let prompt = hooks.iter().find(|h| h.event == "UserPromptSubmit").unwrap()
            .payload["prompt"].as_str().unwrap();
        assert!(prompt.len() > 65_536);
        assert!(prompt.contains(&task.title) && prompt.contains(&intent) && prompt.contains(acceptance));
        assert!(prompt.contains("Keep native hook ownership checks."));
        // A review's receipt can also settle it after quiet: require the actual Stop to have been read.
        assert!(hooks.iter().any(|h| h.event == "Stop"));
        settled.push(owner.binding.effect.kind);
    }
    assert_eq!(settled.len(), 2);
    assert!(settled.contains(&EffectKind::Execute(StageKind::Build)));
    assert!(settled.contains(&EffectKind::Execute(StageKind::Review(Reviewer::Agent))));
}
#[tokio::test]
async fn workflow_native_builds_overlap_each_on_its_own_hook_socket() {
    let (dir, mut runtime, _fake) = native("barrier").await;
    let definition = runtime.configured_definition().unwrap();
    super::super::concurrency_tests::enqueue_item(&mut runtime, "w", "one", definition.clone());
    super::super::concurrency_tests::enqueue_item(&mut runtime, "w", "two", definition);
    // Each build waits (up to 20 seconds) for the other to start, so only an overlap passes.
    for time in 2..5 { runtime.pump(time).await.unwrap(); }
    let state = runtime.state("w").unwrap().unwrap();
    for id in ["one", "two"] {
        assert!(state.items[id].stage >= 2 && state.items[id].phase == Phase::Running, "{id}: {state:?}");
    }
    let sockets: BTreeSet<String> = std::fs::read_dir(dir.path().join("barrier")).unwrap()
        .map(|e| std::fs::read_to_string(e.unwrap().path()).unwrap()).collect();
    assert_eq!(sockets.len(), 2, "{sockets:?}");
    for socket in &sockets {
        assert!(socket.len() <= 103 && !socket.ends_with("/h.sock"), "{socket}");
        assert!(!Path::new(socket).exists(), "{socket} outlived its build");
    }
}
/// A build that backgrounds a wait ends its turn with its work uncommitted, and is woken when the wait is over
/// (ov-1090): it is kept for that next turn, and what it commits then is the candidate.
#[tokio::test]
async fn workflow_native_build_that_ends_its_turn_uncommitted_is_kept_for_its_next_turn() {
    let (dir, mut runtime, _fake) = native("background").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    let waiting = std::sync::Arc::new(tokio::sync::Notify::new());
    runtime.native_unfinished_waiting = Some(waiting.clone());
    let run = finish(&mut runtime, "w");
    tokio::pin!(run);
    let state = tokio::select! {
        state = &mut run => state,
        _ = waiting.notified() => {
            // The engine saw the first Stop and found the uncommitted work.
            std::fs::write(dir.path().join("resume-background"), "").unwrap();
            run.await
        }
    };
    assert_eq!((&state.items["one"].phase, state.items["one"].attempt), (&Phase::Done, 1), "{state:?}");
}
/// One that never comes back fails its step with what it left, which stays in its tree: never Uncertain, where
/// no command reached ov-1076 and ov-1084.
#[tokio::test]
async fn workflow_native_build_that_never_commits_fails_with_its_work_kept_never_uncertain() {
    let (_dir, mut runtime, _fake) = native("abandon").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    let item = &state.items["one"];
    assert_eq!(item.phase, Phase::Failed, "{state:?}");
    assert_eq!(item.failure.as_deref(), Some("The build ended without changes: it made no new commit.\n\n\
        The build ended its turn with changes it hadn't committed: result.txt. \
        They're still in its worktree, and the build carries on from them."));
    assert_eq!(std::fs::read_to_string(runtime.item_tree("w", "one").join("result.txt")).unwrap(), "started before the wait");
}
#[tokio::test]
async fn workflow_coding_native_foreign_subagent_hooks_and_failures_never_pass() {
    for mode in ["foreign-only", "failed"] {
        let (_dir, mut runtime, _fake) = native(mode).await;
        let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
        assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Failed, "{mode}");
    }
}
#[tokio::test]
async fn workflow_native_failed_build_keeps_output_even_after_terminal_clears() {
    let (_dir, mut runtime, _fake) = native("failed").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Failed);
    let reply = runtime.wire_command("w", "owner", farcooler_protocol::workflow_commands::Action::Get).unwrap();
    let logs = reply["process_logs"].as_array().unwrap();
    let log = logs.iter().find(|log| log["stage"] == serde_json::json!({"Execute":"Build"})).unwrap();
    let output = std::fs::read_to_string(log["log_path"].as_str().unwrap()).unwrap();
    for evidence in ["native stdout evidence", "native stderr evidence"] {
        assert!(output.contains(evidence), "missing {evidence}: {output:?}");
        assert!(log["tail"].as_str().unwrap().contains(evidence));
    }
}
#[tokio::test]
async fn workflow_coding_native_settlement_survives_crash_without_launching_again() {
    let (dir, mut runtime, _fake) = native("pass").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let (_hold, cancelled) = tokio::sync::watch::channel(false);
    runtime.execute_coding("w", &binding, cancelled).await.unwrap();
    let before = std::fs::read(dir.path().join("started")).unwrap();
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.pump(200).await.unwrap();
    assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Done);
    assert_eq!(std::fs::read(dir.path().join("started")).unwrap(), before);
}
#[tokio::test]
async fn workflow_native_steering_continues_the_same_codex_and_claude_session_before_settlement() {
    for (agent, mode) in [("claude", "steering"), ("codex", "steering"), ("claude", "active-steering"), ("codex", "active-steering")] {
        let (dir, runtime, _fake) = native_agent(mode, agent).await;
        steered(dir, runtime, agent, mode).await;
    }
}

/// A build step of `agent` in `mode` takes the manager's direction before it settles, and changes no workflow state.
async fn steered(dir: tempfile::TempDir, mut runtime: Runtime, agent: &str, mode: &str) {
    use farcooler_store::models::Actor;
    let host = Uuid::now_v7();
    let repository = runtime.repository();
    let root = runtime.store.create_repository_root(host, dir.path().to_str().unwrap(), 0).unwrap();
    let repo = runtime.store.create_repository(host, root.id, "Native", repository.join(".git").to_str().unwrap(), "").unwrap();
    let board = runtime.store.ensure_main_workspace(repo.id).unwrap();
    let task = runtime.store.create_task(board.id, "Steer this", Actor::User).unwrap();
    let workspace = board.id.to_string();
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, &workspace, &task.key, definition);
    runtime.pump(2).await.unwrap();
    let state = runtime.state(&workspace).unwrap().unwrap();
    let effect = runtime.store.workflow_outbox(&workspace).unwrap().into_iter().find(|s| s.active).unwrap().effect;
    let claim = runtime.store.workflow_claim_effect(&workspace, &effect.id, "steering", state.revision, state.epoch, 10, 100).unwrap().unwrap();
    let base = runtime.pin_base(&workspace, &effect).await.unwrap();
    assert!(runtime.store.workflow_admit_effect(&claim, 10).unwrap());
    let binding = Binding::new(&workspace, &effect, claim.resource_generation, 0, &base);
    let (_cancel, cancel) = tokio::sync::watch::channel(false);
    let steer = async {
        for _ in 0..500 {
            if dir.path().join("started").exists() { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        if !dir.path().join("started").exists() { return false; }
        let id = crate::engine_steering::find(board.id, &task.key).expect("the running step is listed");
        assert_eq!(id, terminal(&binding));
        runtime.store.send_manual_message(task.id, Actor::Manager, "Use the new API", Some(id), serde_json::json!({})).unwrap();
        std::fs::write(dir.path().join("direction-ready"), "").unwrap();
        true
    };
    let (outcome, started) = tokio::join!(runtime.execute_coding(&workspace, &binding, cancel), steer);
    assert!(started, "{agent} {mode}: the agent never started; the build ended {outcome:?}");
    assert!(matches!(outcome, Ok(Outcome::Passed(_))), "{agent} {mode}: {outcome:?}");
    assert!(std::fs::read_to_string(dir.path().join("continued")).unwrap().contains("Use the new API"));
    assert!(runtime.store.pending_message_wakes().unwrap().is_empty());
    assert_eq!(runtime.state(&workspace).unwrap().unwrap(), state, "steering changes no workflow state");
    assert!(crate::engine_steering::find(board.id, &task.key).is_none(), "unlisted after settlement");
}

/// The app's runner runs as the daemon link in `~/.local/bin`, so the hooks it pins run the CLI link beside it, which a
/// move points at the standalone runner's CLI (ov-1647). A build step under a runner whose own CLI is elsewhere (the
/// standalone runner's `current/`) accepts those hooks, and its gating PreToolUse, run through the link by the pinned
/// command itself, reaches the step and comes back with the manager's direction.
#[tokio::test]
async fn ov_1647_a_step_under_the_standalone_runner_hears_hooks_through_the_cli_link() {
    let exe = std::env::current_exe().unwrap();
    let built = farcooler_core::scratch::cargo_profile(&exe).unwrap().join("farcooler");
    let installs = tempfile::tempdir().unwrap();
    let (applications, home) = (installs.path().join("Applications"), installs.path().join("home"));
    let standalone = farcooler_daemon_contracts::standalone_macos::install_root(&home).join("current/farcooler-canary");
    let bin = home.join(".local/bin");
    for dir in [standalone.parent().unwrap(), &bin, &applications] { std::fs::create_dir_all(dir).unwrap(); }
    std::os::unix::fs::symlink(&built, &standalone).unwrap();
    let channel = farcooler_protocol::CHANNEL;
    let link = bin.join(channel.cli_binary_name());
    std::os::unix::fs::symlink(&standalone, &link).unwrap();
    std::fs::write(bin.join(channel.daemon_binary_name()), "").unwrap();

    // Pinned by the app's writer, as the app's runner launched through the daemon link writes them.
    crate::hook_install::LAUNCHED_AS.set(Some(bin.join(channel.daemon_binary_name())));
    let (dir, runtime, _fake) = native_agent("active-steering", "claude").await;
    crate::hook_install::LAUNCHED_AS.set(None);
    let CodingHarness::Native { settings: Some(settings), .. } = &runtime.coding.as_ref().unwrap().harness else { unreachable!() };
    let pinned = std::fs::read_to_string(&settings.path).unwrap();
    assert!(pinned.contains(&format!("{} hook --agent claude --event PreToolUse", crate::service::shell_quote(&link.display().to_string()))));
    assert_ne!(crate::hook_install::binary_path(), link.display().to_string(), "the runner's own CLI is elsewhere");

    crate::hook_install::INSTALLS_UNDER.set(Some((applications, home)));
    steered(dir, runtime, "claude", "active-steering").await;
    crate::hook_install::INSTALLS_UNDER.set(None);
}

/// A Linux runner update leaves the published workflow runnable (ov-1702): the hooks pinned by the runner in one
/// release still steer a step once the next release serves, with no re-pin.
#[tokio::test]
async fn ov_1702_a_step_runs_after_a_linux_runner_update_without_a_re_pin() {
    let exe = std::env::current_exe().unwrap();
    let built = farcooler_core::scratch::cargo_profile(&exe).unwrap().join("farcooler");
    let installs = tempfile::tempdir().unwrap();
    let (applications, home) = (installs.path().join("Applications"), installs.path().join("home"));
    std::fs::create_dir_all(&home).unwrap();
    let home = home.canonicalize().unwrap();
    let root = farcooler_daemon_contracts::standalone_macos::install_root(&home);
    // Each release as the updater lays it out, `current` moved to it, and the daemon's path as Linux resolves it.
    let update_to = |release: &str| {
        let dir = root.join("releases").join(release);
        std::fs::create_dir_all(&dir).unwrap();
        // A release holds its own files: a link out of `releases/` is not one of this runner's CLIs.
        let cli = dir.join("farcooler-canary");
        std::fs::hard_link(&built, &cli).or_else(|_| std::fs::copy(&built, &cli).map(drop)).unwrap();
        std::fs::write(dir.join("farcoolerd-canary"), "").unwrap();
        let _ = std::fs::remove_file(root.join("current"));
        std::os::unix::fs::symlink(std::path::Path::new("releases").join(release), root.join("current")).unwrap();
        dir.join("farcoolerd-canary")
    };
    crate::hook_install::INSTALLS_UNDER.set(Some((applications, home.clone())));

    crate::hook_install::LAUNCHED_AS.set(Some(update_to("10-old")));
    let (dir, runtime, _fake) = native_agent("active-steering", "claude").await;
    crate::hook_install::LAUNCHED_AS.set(Some(update_to("11-new")));
    let CodingHarness::Native { settings: Some(settings), .. } = &runtime.coding.as_ref().unwrap().harness else { unreachable!() };
    let pinned = std::fs::read_to_string(&settings.path).unwrap();
    let current = root.join("current/farcooler-canary").display().to_string();
    assert!(pinned.contains(&format!("{} hook --agent claude --event PreToolUse", crate::service::shell_quote(&current))), "{pinned}");

    steered(dir, runtime, "claude", "active-steering").await;
    crate::hook_install::LAUNCHED_AS.set(None);
    crate::hook_install::INSTALLS_UNDER.set(None);
}

#[tokio::test]
async fn workflow_native_stop_reaps_a_paused_agent_without_cancelling_its_run() {
    let (dir, mut runtime, _fake) = native("cancel").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let state = runtime.state("w").unwrap().unwrap();
    let (_cancel, cancel) = tokio::sync::watch::channel(false);
    let stop = async {
        for _ in 0..500 {
            if dir.path().join("started").exists() { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(dir.path().join("started").exists());
        let id = terminal(&binding);
        crate::engine_steering::control(id, crate::engine_steering::Control::Pause).await.unwrap();
        assert_eq!(crate::engine_steering::row(id).unwrap().doing_now, "Paused");
        crate::engine_steering::control(id, crate::engine_steering::Control::Stop).await.unwrap();
        let pid: i32 = std::fs::read_to_string(dir.path().join("started")).unwrap().parse().unwrap();
        assert_ne!(unsafe { libc::kill(pid, 0) }, 0, "Stop acknowledges only after process quiescence");
    };
    let (outcome, ()) = tokio::join!(runtime.execute_coding("w", &binding, cancel), stop);
    assert_eq!(outcome.unwrap(), Outcome::SafeFailure);
    assert_eq!(runtime.state("w").unwrap().unwrap(), state, "Stop leaves settlement to the engine");
}

/// The stall watch finds a real agent's processes through its hold (ov-1515).
#[tokio::test]
async fn ov_1515_the_stall_watch_reads_a_held_agents_processes() {
    let (dir, mut runtime, _fake) = native("cancel").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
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
        // The agent and the command it is waiting on.
        let found = pulse.cpu().await;
        cancel.send_replace(true);
        (agent, found)
    };
    let (_, (agent, found)) = tokio::join!(runtime.execute_coding("w", &binding, cancelled), read);
    let found = found.expect("the hold names its agent");
    assert!(found.contains_key(&agent), "{agent} in {found:?}");
}

#[tokio::test]
async fn workflow_coding_native_owned_cancel_reaps_terminal_and_descendant() {
    let (dir, mut runtime, _fake) = native("cancel").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let (cancel, cancelled) = tokio::sync::watch::channel(false);
    let started = dir.path().join("started");
    let signal = async {
        for _ in 0..500 {
            if started.exists() { cancel.send_replace(true); return; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("interactive fixture did not start");
    };
    let (result, ()) = tokio::join!(runtime.execute_coding("w", &binding, cancelled), signal);
    assert_eq!(result.unwrap(), Outcome::SafeFailure);
    let pid: i32 = std::fs::read_to_string(started).unwrap().parse().unwrap();
    assert_ne!(unsafe { libc::kill(pid, 0) }, 0);
}

/// ov-1774, live: a Build launched by the engine runs the real claude on the runner's own login, with a build folder
/// on the main disk that no session has worked in. Since ov-1768 that folder went to claude as `--add-dir`, and every
/// session stopped at "Adding a new directory: … Is this a directory you created or one you trust?". Now claude gets
/// no `--add-dir`, reaches its first turn, writes the folder through `CARGO_TARGET_DIR` and commits.
///
/// A real worktree's repository is one the owner trusts; this test's is new. So claude runs on a scratch
/// `CLAUDE_CONFIG_DIR` holding a copy of the login (`OV1774_CLAUDE_CREDENTIALS`) that trusts this test's repository
/// and nothing else: the folder-trust prompt doesn't stand in front of the one under test, and the build folder is
/// as new to it as a real one. Nothing here answers a prompt or touches ~/.claude.
#[tokio::test]
#[ignore = "requires FARCOOLER_LIVE_AGENTS=1, OV1774_CLAUDE_CREDENTIALS, a built farcooler CLI and farcoolerd"]
async fn native_claude_build_reaches_its_turn_with_a_new_build_folder() {
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(std::env::var("FARCOOLER_LIVE_AGENTS").as_deref(), Ok("1"));
    let claude = farcooler_core::programs::find("claude").expect("claude on PATH");
    let credentials = std::env::var_os("OV1774_CLAUDE_CREDENTIALS").expect("path to a Claude .credentials.json");
    let (dir, mut runtime, fake) = native_agent("pass", "claude").await;
    drop(fake);
    // A build folder in no trusted folder, new this run: what claude asked about when it was an `--add-dir`.
    let base = std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join(".cache/farcooler-builds-probe");
    runtime.build_base = Some(base.clone());
    eprintln!("Native Claude probe in {}", dir.path().display());
    let exe = std::env::current_exe().unwrap();
    let profile = farcooler_core::scratch::cargo_profile(&exe).unwrap();
    assert!(profile.join("farcooler").is_file(), "build the hook CLI with cargo build -p farcooler-cli");
    let bin = dir.path().join("hook-bin");
    std::fs::create_dir(&bin).unwrap();
    std::os::unix::fs::symlink(profile.join("farcooler"), bin.join(farcooler_protocol::CHANNEL.cli_binary_name())).unwrap();
    // The production command's arguments, recorded, then the real claude with them.
    let launch = dir.path().join("launch-claude");
    std::fs::write(&launch, format!("#!/usr/bin/python3\nimport json, os, pathlib, sys\nassert sys.argv[1] == 'claude', sys.argv\n\
        pathlib.Path(__file__).with_name('received.json').write_text(json.dumps(sys.argv[2:]))\n\
        os.execv({0}, [{0}] + sys.argv[2:])\n", serde_json::to_string(&claude).unwrap())).unwrap();
    std::fs::set_permissions(&launch, std::fs::Permissions::from_mode(0o700)).unwrap();
    let _launch = crate::service::test_agent::stand_in(&launch);
    let config = runtime.coding.as_mut().unwrap();
    let CodingHarness::Native { preset, prompt, process, .. } = &mut config.harness else { unreachable!() };
    *preset = "claude:sonnet".into();
    *prompt = concat!(
        "This is a disposable repository for a launch probe. Do exactly this and nothing else: ",
        "run mkdir -p \"$CARGO_TARGET_DIR\" && printf built > \"$CARGO_TARGET_DIR/probe\"; ",
        "write the word after into result.txt; run git add result.txt && git commit -qm probe; then end your turn. ",
        "Do not access credentials, other projects, or external tools."
    ).into();
    process.timeout_ms = 300_000;
    let config_dir = dir.path().join("claude-config");
    std::fs::create_dir(&config_dir).unwrap();
    std::fs::set_permissions(&config_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::copy(&credentials, config_dir.join(".credentials.json")).unwrap();
    std::fs::set_permissions(config_dir.join(".credentials.json"), std::fs::Permissions::from_mode(0o600)).unwrap();
    std::fs::write(config_dir.join("settings.json"), serde_json::json!({ "permissions": {
        "allow": ["Bash", "Write", "Edit", "Read"] } }).to_string()).unwrap();
    // The folders this scratch login trusts: this test's repository and worktree, never the build folder.
    let trust = |folders: &[std::path::PathBuf]| {
        let projects: serde_json::Map<_, _> = folders.iter()
            .map(|p| (p.to_string_lossy().into_owned(), serde_json::json!({ "hasTrustDialogAccepted": true }))).collect();
        std::fs::write(config_dir.join(".claude.json"), serde_json::json!({ "hasCompletedOnboarding": true, "theme": "dark",
            "projects": projects }).to_string()).unwrap();
    };
    process.environment.insert("CLAUDE_CONFIG_DIR".into(), config_dir.to_string_lossy().into_owned());
    let path = std::env::var("PATH").unwrap_or_default();
    process.environment.insert("PATH".into(), format!("{}:{path}", bin.display()));

    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let build = runtime.step_build_dir(&binding).unwrap();
    let tree = runtime.tree(&binding);
    trust(&[runtime.repository(), tree.clone(), dir.path().to_path_buf()]);
    assert!(!build.starts_with(dir.path()) && !build.starts_with(runtime.repository()), "the build folder is in no trusted folder");
    let (_cancel, orders) = tokio::sync::watch::channel(false);
    let outcome = runtime.execute_coding("w", &binding, orders).await.unwrap();
    let log = std::fs::read_to_string(runtime.process_log(&binding)).unwrap_or_default();
    eprintln!("outcome: {outcome:?}\nlog:\n{log}");
    let received: Vec<String> = serde_json::from_slice(&std::fs::read(dir.path().join("received.json")).expect("the launch ran")).unwrap();
    eprintln!("claude received: {received:?}");
    assert!(!received.iter().any(|a| a == "--add-dir"), "{received:?}");
    assert!(!log.contains("Adding a new directory") && !log.contains("one you trust"), "claude asked:\n{log}");
    assert!(crate::engine_stuck::list().is_empty(), "{:?}", crate::engine_stuck::list());
    assert!(matches!(outcome, Outcome::Passed(_)), "{outcome:?}\n{log}");
    assert_eq!(std::fs::read_to_string(build.join("target/probe")).unwrap(), "built", "claude wrote its build folder");
    assert_eq!(std::fs::read_to_string(tree.join("result.txt")).unwrap().trim(), "after");
    eprintln!("ov-1774 native Claude reached its turn and wrote {}", build.display());
    let _ = std::fs::remove_dir_all(&build);
}
