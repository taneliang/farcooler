//! ov-1583: a Claude builder that ends its turn and sits at its prompt while only background shells run is between
//! turns. The ov-1580 builder committed, ended its turn beside a wait loop it had backgrounded, and showed Stalled for
//! 35 minutes; a message to it stayed queued, since its screen read as working.
use super::*;
use farcooler_protocol::v1::{self as pb, request, result};
use farcooler_store::models::Actor;

/// The stand-in Claude (`stand_in.pl`) at its prompt in `shells` mode: two background shells counted on its mode line,
/// its session registry `shell`. `agent` runs first in the pane and execs into it; a submitted message execs
/// `agent` again with the message as its argument.
struct AtPrompt { dir: tempfile::TempDir, runtime: Runtime, binding: Binding, command: CodingCommand,
    svc: std::sync::Arc<crate::service::Service>, _service_dir: crate::test_support::ScratchDir, task: String, workspace: Uuid }

async fn at_prompt(agent: &str) -> AtPrompt { at_prompt_of("claude", "shells", agent).await }

/// `name` is the stand-in's agent and `mode` what its screen shows.
async fn at_prompt_of(name: &str, mode: &str, agent: &str) -> AtPrompt {
    let (dir, mut runtime, fake) = tests::native_agent("pass", name).await;
    // Its agent is the stand-in, found at its prompt by reading the real process table on its real terminal.
    fake.on_tmux();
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

    let program = dir.path().join(name);
    std::fs::copy(farcooler_core::programs::find("perl").unwrap(), &program).unwrap();
    let stand_in = include_str!("../watch/answer_wake/stand_in.pl").replace(
        r#"logit("SUBMIT " . logged($sent));"#,
        r#"exec('/usr/bin/python3', $ENV{IDLE_AGENT}, $sent) or die $!;"#);
    std::fs::write(dir.path().join("composer.pl"), stand_in).unwrap();
    let script = dir.path().join("agent.py");
    std::fs::write(&script, format!(r#"import json, os, pathlib, socket, subprocess, sys, time
root = pathlib.Path(os.environ['STARTED']).parent
def hook(event, **extra):
    with socket.socket(socket.AF_UNIX) as s:
        s.connect(os.environ['FARCOOLER_NATIVE_HOOK_SOCKET'])
        takes = ['followup'] if event == 'Stop' else []
        payload = dict(session_id=os.environ['FARCOOLER_NATIVE_SESSION'], cwd=os.getcwd(), **extra)
        s.sendall((json.dumps(dict(agent='{name}', event=event, takes=takes, payload=payload))+'\n').encode())
        assert json.loads(s.makefile().readline()) == {{}}
def commit(text):
    pathlib.Path('result.txt').write_text(text)
    subprocess.check_call(['/usr/bin/git', 'add', '--', 'result.txt'])
    subprocess.check_call(['/usr/bin/git', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', text])
def at_prompt():
    # A wait loop the agent backgrounded, left in the agent's own process group, that never ends by itself.
    shell = subprocess.Popen(['/bin/sh', '-c', 'while :; do sleep 0.2; done'])
    (root / 'shell').write_text(str(shell.pid))
    hook('Stop')
    pathlib.Path(os.environ['STARTED']).touch()
    os.execv(root / '{name}', [str(root / '{name}'), str(root / 'composer.pl'), '{name}', str(root / 'control'), str(root / 'composer.log')])
{agent}
"#)).unwrap();
    std::fs::write(dir.path().join("control"), mode).unwrap();
    let config = dir.path().join("config");
    std::fs::create_dir(&config).unwrap();
    TEST_ARGV.with(|p| *p.borrow_mut() = Some(vec!["/usr/bin/python3".into(), script.to_string_lossy().into_owned()]));
    let mut command = runtime.exec.coding_command(&binding).unwrap();
    command.timeout_ms = 20_000;
    command.environment.insert("CLAUDE_CONFIG_DIR".into(), config.to_string_lossy().into_owned());
    command.environment.insert("IDLE_AGENT".into(), script.to_string_lossy().into_owned());
    AtPrompt { dir, runtime, binding, command, svc, _service_dir: service_dir, task: task.key, workspace: ws.id }
}

fn alive(pid: i32) -> bool { unsafe { libc::kill(pid, 0) == 0 } }

/// A build that committed and ended its turn with only background shells left is finished: the engine ends the
/// shells and the step completes, well inside its time limit.
#[tokio::test]
async fn a_committed_claude_build_at_its_prompt_beside_shells_finishes_and_its_shells_end() {
    let AtPrompt { dir, runtime, binding, command, _service_dir, .. } = at_prompt(r#"
prompt_file = os.environ.get('TEST_LAUNCHED_PROMPT_FILE')
hook('UserPromptSubmit', prompt=pathlib.Path(prompt_file).read_text() if prompt_file else os.environ['TEST_LAUNCHED_PROMPT'])
commit('candidate beside a shell')
at_prompt()
"#).await;
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let started = tokio::time::Instant::now();
    let completion = runtime.exec.run_native(&binding, &command, cancelled).await.unwrap();
    let log = std::fs::read_to_string(runtime.process_log(&binding)).unwrap_or_default();
    assert_eq!(completion.code, Some(0), "the build should have finished at its prompt: {log}");
    assert!(started.elapsed() < Duration::from_secs(15), "it waited for its turn limit: {:?}", started.elapsed());
    let shell: i32 = std::fs::read_to_string(dir.path().join("shell")).unwrap().trim().parse().unwrap();
    assert!(!alive(shell), "the background shell (PID {shell}) outlived the build");
}

/// ov-1770: while a committed build waits at its prompt beside a shell, its tree is read every few seconds, not on every
/// 250 ms look. Each read is a `git status --untracked-files=all` and a `rev-list`, fsynced to the step's receipt; on
/// carson one such build ran them four times a second.
#[tokio::test]
async fn a_committed_claude_build_beside_shells_reads_its_tree_every_few_seconds() {
    let AtPrompt { dir: _dir, runtime, binding, command, _service_dir, .. } = at_prompt(r#"
prompt_file = os.environ.get('TEST_LAUNCHED_PROMPT_FILE')
hook('UserPromptSubmit', prompt=pathlib.Path(prompt_file).read_text() if prompt_file else os.environ['TEST_LAUNCHED_PROMPT'])
commit('candidate beside a shell')
at_prompt()
"#).await;
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let started = tokio::time::Instant::now();
    let completion = runtime.exec.run_native(&binding, &command, cancelled).await.unwrap();
    let waited = started.elapsed();
    assert_eq!(completion.code, Some(0));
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
    let AtPrompt { dir, mut runtime, binding, command, svc, _service_dir, task, workspace } = at_prompt(r#"
if len(sys.argv) > 1:
    assert 'Use the new API' in sys.argv[1], sys.argv[1]
    hook('UserPromptSubmit', prompt=sys.argv[1])
    commit('steered candidate')
    hook('Stop')
    time.sleep(30)
prompt_file = os.environ.get('TEST_LAUNCHED_PROMPT_FILE')
hook('UserPromptSubmit', prompt=pathlib.Path(prompt_file).read_text() if prompt_file else os.environ['TEST_LAUNCHED_PROMPT'])
# Nothing committed yet: the engine keeps the build for its next turn (ov-1090).
pathlib.Path('result.txt').write_text('started before the wait')
at_prompt()
"#).await;
    let waiting = std::sync::Arc::new(tokio::sync::Notify::new());
    runtime.native_unfinished_waiting = Some(waiting.clone());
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
    let shell: i32 = std::fs::read_to_string(dir.path().join("shell")).unwrap().trim().parse().unwrap();
    assert!(!alive(shell), "the background shell (PID {shell}) outlived the build");
}

/// What the agent does with a typed message, then its first turn: nothing committed, then `IDLE`.
const STEERED_FROM_IDLE: &str = r#"
if len(sys.argv) > 1:
    assert 'Use the new API' in sys.argv[1], sys.argv[1]
    hook('UserPromptSubmit', prompt=sys.argv[1])
    commit('steered candidate')
    hook('Stop')
    time.sleep(30)
prompt_file = os.environ.get('TEST_LAUNCHED_PROMPT_FILE')
hook('UserPromptSubmit', prompt=pathlib.Path(prompt_file).read_text() if prompt_file else os.environ['TEST_LAUNCHED_PROMPT'])
pathlib.Path('result.txt').write_text('started, not committed')
IDLE
"#;

/// A builder that finished a turn and sits at an empty prompt, nothing running beside it, gets a message typed
/// (ov-1729). Three on carson waited over 30 minutes: Claude on Linux writes its registry's `procStart` as clock
/// ticks, which read as a stale file, so the prompt was never proven idle. The stand-in writes it as Claude does.
/// And one whose `Stop` was never heard gets it too.
#[tokio::test]
async fn a_message_to_an_idle_claude_build_is_typed_whether_or_not_its_stop_was_heard() {
    for stop_heard in [true, false] {
        let idle = if stop_heard { "hook('Stop')\n" } else { "" };
        let idle = format!("{idle}os.execv(root / 'claude', [str(root / 'claude'), str(root / 'composer.pl'), 'claude', \
            str(root / 'control'), str(root / 'composer.log')])");
        let AtPrompt { dir, runtime, binding, mut command, svc, _service_dir, task, workspace } =
            at_prompt(&STEERED_FROM_IDLE.replace("IDLE", &idle)).await;
        std::fs::write(dir.path().join("control"), "idle").unwrap();
        command.timeout_ms = 60_000;
        let watcher = crate::watch::Watcher::new(svc.clone());
        let (_cancel, cancelled) = tokio::sync::watch::channel(false);
        let steer = async {
            let log = dir.path().join("composer.log");
            tokio::time::timeout(Duration::from_secs(15), async {
                while !std::fs::read_to_string(&log).unwrap_or_default().contains("MODE idle") {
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

/// What a builder that ends its turn with the work left for a person does, then what it does once told: `then` runs on
/// the message, which is kept in `told` beside the stand-in.
fn leaves_it_for_a_person(then: &str) -> String {
    format!(r#"
if len(sys.argv) > 1:
    with open(root / 'told', 'a') as f: f.write(sys.argv[1] + '\n')
    hook('UserPromptSubmit', prompt=sys.argv[1])
{then}
else:
    hook('SessionStart')
    prompt_file = os.environ.get('TEST_LAUNCHED_PROMPT_FILE')
    hook('UserPromptSubmit', prompt=pathlib.Path(prompt_file).read_text() if prompt_file else os.environ['TEST_LAUNCHED_PROMPT'])
    pathlib.Path('result.txt').write_text('still to do: test and commit')
at_prompt()
"#)
}

/// ov-1730: an idle builder with an unfinished step is told to finish it, and the step ends when it does.
#[tokio::test]
async fn an_idle_builder_with_an_unfinished_step_is_told_to_finish_it_and_does() {
    for (name, mode, stop_heard) in [("claude", "shells", true), ("claude", "idle", true), ("claude", "idle", false),
        ("codex", "idle", true)] {
        let mut agent = leaves_it_for_a_person("    commit('finished when told')");
        // A `Stop` lost on the way (ov-1729): the first turn ends at the prompt with none heard.
        if !stop_heard {
            agent = agent.replace("at_prompt()", "if len(sys.argv) > 1: at_prompt()\nos.execv(root / 'claude', \
                [str(root / 'claude'), str(root / 'composer.pl'), 'claude', str(root / 'control'), str(root / 'composer.log')])");
        }
        let AtPrompt { dir, mut runtime, binding, command, _service_dir, .. } = at_prompt_of(name, mode, &agent).await;
        super::super::native_messages::NUDGE_AFTER_FOR.set(Duration::from_secs(1));
        // The long quiet wait, as in a real build: only being told can finish this one inside its time limit.
        runtime.native_unfinished_waiting = Some(Default::default());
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
    let AtPrompt { dir, mut runtime, binding, command, _service_dir, .. } =
        at_prompt(&leaves_it_for_a_person("    (root / 'again').touch()")).await;
    super::super::native_messages::NUDGE_AFTER_FOR.set(Duration::from_secs(1));
    runtime.native_unfinished_waiting = Some(Default::default());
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
