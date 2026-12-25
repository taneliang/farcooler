//! The native agent as one scripted program (ov-1859): what `interactive.py` and the agent gates' script did for each
//! mode, builds and reviews alike. `coding_native::tests::native_in` installs it and the step runs whole on a
//! [`FakeRunner`]: its pane, its processes and its hold are the fake's, and its hooks, its git and the daemon's side
//! of every socket are real.
//!
//! A test that needs more of a build or a review adds a step in Rust ([`Agents::before`]) where it once spliced Python
//! into the script.
//!
//! `coding_native::pane_contract` calls `Fake::on_tmux`, to prove the real launch, the real hold or what the kernel says.
//! The same agent then runs as a real process in a real pane: this test binary, started again on [`as_a_real_process`].
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use uuid::Uuid;

use crate::pane_runner::{PaneRunner, ProcessState};
use crate::pane_runner::fake::{Event, FakeRunner, Program};
use crate::pane_runner::fake::script::{self, Script};

/// A step a test adds. It runs before the agent's own work: `Some(code)` ends the agent with that code, `None` goes on.
pub(in crate::workflow_runtime) type Step = Arc<dyn Fn(Agent) -> Pin<Box<dyn Future<Output = Option<i32>> + Send>> + Send + Sync>;
pub(in crate::workflow_runtime) fn step<F, Fut>(f: F) -> Step
where F: Fn(Agent) -> Fut + Send + Sync + 'static, Fut: Future<Output = Option<i32>> + Send + 'static {
    Arc::new(move |agent| Box::pin(f(agent)))
}

/// What a test changed in the agent.
#[derive(Clone)]
struct Changes {
    steps: Vec<(&'static str, Step)>,
    /// The file a build commits, and what is in it.
    result: (PathBuf, Vec<u8>),
    /// How long it takes to end once its hold asks it to.
    ends_after: Duration,
}

impl Default for Changes {
    fn default() -> Self { Self { steps: Vec::new(), result: ("result.txt".into(), b"candidate native PTY".to_vec()),
        ends_after: Duration::from_millis(50) } }
}

/// The machine a runtime's scripted agents run on: a runner for each step, as each has a tmux server of its own.
#[derive(Default)]
pub(in crate::workflow_runtime) struct Agents { steps: Mutex<HashMap<Uuid, Arc<FakeRunner>>>, changes: Arc<Mutex<Changes>> }

/// By the root of the runtime whose agents they are. A runtime opened again at that root finds them still running.
static MACHINES: Mutex<Vec<(PathBuf, Arc<Agents>)>> = Mutex::new(Vec::new());

/// The runner of the step whose terminal is `terminal`, when the runtime at `root` has scripted agents.
pub(in crate::workflow_runtime) fn runner(root: &Path, terminal: Uuid) -> Option<Arc<dyn PaneRunner>> {
    let agents = MACHINES.lock().unwrap().iter().find(|(at, _)| at == root)?.1.clone();
    Some(agents.step(root, terminal))
}

impl Agents {
    pub(in crate::workflow_runtime) fn install(root: &Path) -> Arc<Self> {
        let agents = Arc::new(Self::default());
        MACHINES.lock().unwrap().push((root.to_owned(), agents.clone()));
        agents
    }
    /// Have them at `root` too: a fixture's harness run by another runtime, as a service's is.
    pub(in crate::workflow_runtime) fn also_at(self: &Arc<Self>, root: &Path) { MACHINES.lock().unwrap().push((root.to_owned(), self.clone())); }
    pub(in crate::workflow_runtime) fn remove(self: &Arc<Self>) { MACHINES.lock().unwrap().retain(|(_, agents)| !Arc::ptr_eq(agents, self)); }

    /// The runner of the step whose terminal is `terminal`: for a test that puts a pane of its own there.
    pub(in crate::workflow_runtime) fn step(&self, root: &Path, terminal: Uuid) -> Arc<FakeRunner> {
        self.steps.lock().unwrap().entry(terminal).or_insert_with(|| {
            let runner = FakeRunner::for_step(root.to_owned(), terminal);
            let changes = self.changes.clone();
            runner.programs(move |command| agent(command, changes.lock().unwrap().clone()));
            runner
        }).clone()
    }

    /// Adds a step before the agent's own work in a `"build"` (once it has said it started) or a `"review"`.
    pub(in crate::workflow_runtime) fn before(&self, work: &'static str, step: Step) { self.changes.lock().unwrap().steps.push((work, step)); }
    /// Drops the steps added so far.
    pub(in crate::workflow_runtime) fn clear(&self) { self.changes.lock().unwrap().steps.clear(); }
    /// Has a build commit `bytes` at `path`, in place of its own result.
    pub(in crate::workflow_runtime) fn commits(&self, path: &str, bytes: &[u8]) { self.changes.lock().unwrap().result = (path.into(), bytes.into()); }

    /// Has the agent take `wait` to end when it is asked to: longer than whatever a test must not let go on before it has.
    /// Its hold kills it after a second, as a real one does.
    pub(in crate::workflow_runtime) fn end_after(&self, wait: Duration) { self.changes.lock().unwrap().ends_after = wait; }

    /// What the agent's process `pid` is doing, whichever step started it.
    pub(in crate::workflow_runtime) fn state(&self, pid: i32) -> ProcessState {
        let steps: Vec<_> = self.steps.lock().unwrap().values().cloned().collect();
        steps.iter().map(|runner| runner.state_of(pid)).find(|state| *state != ProcessState::Gone).unwrap_or(ProcessState::Gone)
    }
    /// How many processes the agents still have, their holds among them.
    pub(in crate::workflow_runtime) fn alive(&self) -> usize { self.steps.lock().unwrap().values().map(|runner| runner.alive()).sum() }
    pub(in crate::workflow_runtime) fn kill(&self, pid: i32) {
        let steps: Vec<_> = self.steps.lock().unwrap().values().cloned().collect();
        for runner in steps { runner.kill(pid, libc::SIGKILL); }
    }
}

/// `argv` for a step whose agent is scripted, in `mode`, as `agent`.
pub(in crate::workflow_runtime) fn argv(mode: &str, agent: &str) -> Vec<String> { vec![NAME.into(), mode.into(), agent.into()] }
const NAME: &str = "scripted-agent";

/// The same agent as a real process.
pub(in crate::workflow_runtime) fn real_argv(mode: &str, agent: &str) -> Vec<String> {
    let exe = std::env::current_exe().unwrap();
    let test = concat!(module_path!(), "::as_a_real_process").split_once("::").unwrap().1;
    vec!["/usr/bin/env".into(), format!("{REAL}={mode} {agent}"), exe.to_string_lossy().into_owned(),
        "--exact".into(), test.into(), "--nocapture".into()]
}
const REAL: &str = "SCRIPTED_AGENT";

/// Not a test of its own: the scripted agent as a process, when a pane runs it as [`real_argv`] says.
#[test]
fn as_a_real_process() {
    let Ok(said) = std::env::var(REAL) else { return };
    use std::io::IsTerminal;
    assert!(std::io::stdin().is_terminal() && std::io::stdout().is_terminal() && std::io::stderr().is_terminal(),
        "native launch needs a real PTY");
    let (mode, name) = said.split_once(' ').unwrap();
    let agent = Agent { body: Body::Process, env: Arc::new(std::env::vars().collect()), tree: std::env::current_dir().unwrap(),
        mode: mode.into(), name: name.into(), changes: Arc::default(), key: Default::default() };
    // Each await of a real process's blocks, so one poll runs it to its end.
    let waker = std::task::Waker::noop();
    match std::pin::pin!(agent.run()).poll(&mut std::task::Context::from_waker(waker)) {
        // Not `exit`: a build measured for coverage writes its profile then, in the step's worktree, where it reads as
        // the agent's uncommitted work. All it says is flushed already.
        // SAFETY: ends the process, and nothing here waits to be dropped.
        std::task::Poll::Ready(code) => unsafe { libc::_exit(code) },
        std::task::Poll::Pending => unreachable!("a real process never waits"),
    }
}

/// The program for a step's launch command, if it starts the scripted agent: it waits at the launch's barrier (`read`),
/// then runs with the environment and arguments after `env -i`.
fn agent(command: &str, changes: Changes) -> Option<Program> {
    let launch = command.strip_prefix("read -r workflow_start; exec env -i ")?;
    let words = words(launch);
    let at = words.iter().position(|word| word == NAME)?;
    let [_, mode, name] = &words[at..] else { panic!("the scripted agent takes a mode and an agent: {words:?}") };
    let (mode, name) = (mode.clone(), name.clone());
    // It runs in this process, so no view of it is ever entered.
    if let Some(entered) = words.iter().position(|word| word == crate::review_shells::ENTER) {
        std::fs::write(Path::new(&words[entered + 2]).with_extension(crate::view_check::STARTED_FILE), crate::view_check::STARTED).unwrap();
    }
    let env = words.iter().map_while(|word| word.split_once('=')).map(|(k, v)| (k.to_owned(), v.to_owned())).collect();
    Some(script::ends_after(changes.ends_after, script::program(move |script| async move {
        script.line().await;
        let tree = script.act(|os| { os.becomes(NAME); os.dir() }).await;
        Agent { body: Body::Fake(script), env: Arc::new(env), tree, mode, name, changes: Arc::new(changes), key: Default::default() }.run().await
    })))
}

/// The words of a shell command written with `shell_quote`.
fn words(text: &str) -> Vec<String> {
    let (mut words, mut word, mut quoted) = (Vec::new(), None::<String>, false);
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        match c {
            '\'' => { quoted = !quoted; word.get_or_insert_default(); }
            '\\' if !quoted => word.get_or_insert_default().extend(chars.next()),
            ' ' if !quoted => words.extend(word.take()),
            c => word.get_or_insert_default().push(c),
        }
    }
    words.extend(word);
    words
}

#[test]
fn words_are_read_as_the_shell_reads_them() {
    use farcooler_core::shell::shell_quote;
    let said = ["it's", r"a\b", "two\nlines", "", "K=v w"];
    assert_eq!(words(&said.map(shell_quote).join(" ")), said);
}

#[derive(Clone)]
enum Body { Fake(Script), Process }

/// The agent as it runs, in either body.
#[derive(Clone)]
pub(in crate::workflow_runtime) struct Agent {
    body: Body,
    env: Arc<BTreeMap<String, String>>,
    /// The worktree it was started in.
    tree: PathBuf,
    mode: String,
    name: String,
    changes: Arc<Changes>,
    /// Its review's key, as its step gave it with the answer to its first tool call (ov-1947).
    key: Arc<std::sync::Mutex<Option<String>>>,
}

/// A prompt as Claude's own hook reports it: claude escapes its paste tags wherever typed text names them (seen on
/// 2.1.339 to 2.1.347, ov-1870), so the hook's text is not always the text the agent was launched with.
fn as_claude_reports(prompt: &str) -> String {
    prompt.replace("<pasted_content", r"<\pasted_content").replace("</pasted_content", r"<\/pasted_content")
}

/// What an agent that has done its part waits for, until its step ends it.
const IDLE: Duration = Duration::from_secs(30);
const GIT: &str = "/usr/bin/git";

impl Agent {
    pub(in crate::workflow_runtime) fn var(&self, key: &str) -> Option<&str> { self.env.get(key).map(String::as_str) }
    fn need(&self, key: &str) -> &str { self.var(key).unwrap_or_else(|| panic!("the agent was started without {key}")) }
    /// A file beside `STARTED`, which the test shares.
    pub(in crate::workflow_runtime) fn shared(&self, name: &str) -> PathBuf { Path::new(self.need("STARTED")).with_file_name(name) }
    pub(in crate::workflow_runtime) fn path(&self, name: &str) -> PathBuf { self.tree.join(name) }

    async fn say(&self, text: &str) {
        use std::io::Write;
        let text = text.to_owned();
        match &self.body {
            Body::Fake(script) => script.act(move |os| os.say(&text)).await,
            Body::Process => { let mut out = std::io::stdout(); out.write_all(text.as_bytes()).unwrap(); out.flush().unwrap(); }
        }
    }
    pub(in crate::workflow_runtime) async fn sleep(&self, wait: Duration) {
        match &self.body { Body::Fake(script) => script.sleep(wait).await, Body::Process => std::thread::sleep(wait) }
    }
    pub(in crate::workflow_runtime) async fn pid(&self) -> i32 {
        match &self.body { Body::Fake(script) => script.act(|os| os.pid()).await, Body::Process => std::process::id() as i32 }
    }
    pub(in crate::workflow_runtime) async fn until(&self, done: impl Fn() -> bool) { while !done() { self.sleep(Duration::from_millis(10)).await; } }
    async fn away<T: Send + 'static>(&self, job: impl FnOnce() -> T + Send + 'static) -> T {
        match &self.body { Body::Fake(script) => script.away(job).await, Body::Process => job() }
    }
    /// Start a child in the agent's own group, on the fake: a program and the command line it shows.
    pub(in crate::workflow_runtime) async fn spawn(&self, args: &'static str, program: Program) -> i32 {
        let Body::Fake(script) = &self.body else { panic!("a real agent starts real commands") };
        script.act(move |os| os.spawn(args, program)).await
    }
    /// As [`Agent::spawn`], in a session of its own.
    pub(in crate::workflow_runtime) async fn spawn_session(&self, args: &'static str, program: Program) -> i32 {
        let Body::Fake(script) = &self.body else { panic!("a real agent starts real commands") };
        script.act(move |os| os.spawn_session(args, program)).await
    }
    /// A shell the agent backgrounded, in its own group, that never ends by itself. The fake only.
    pub(in crate::workflow_runtime) async fn backgrounds_a_shell(&self) -> i32 {
        self.spawn("/bin/sh -c while :; do sleep 0.2; done", Box::new(|_, _| {})).await
    }
    /// Run a `sleep` in the agent's group to its end.
    async fn waits_on_a_child(&self, wait: Duration) {
        if let Body::Process = self.body {
            assert!(Command::new("/bin/sleep").arg(wait.as_secs_f64().to_string()).status().unwrap().success());
            return;
        }
        self.spawn("/bin/sleep", Box::new(move |event, os| match event {
            Event::Start => os.after(wait),
            _ => os.exit(0),
        })).await;
        self.sleep(wait).await;
    }

    fn command(&self, program: &str) -> Command {
        let mut command = Command::new(program);
        command.env_clear().envs(self.env.iter()).current_dir(&self.tree);
        command
    }
    /// Run a real command in the worktree, with the agent's environment, to its success.
    pub(in crate::workflow_runtime) async fn run_command(&self, program: &str, args: &[&str]) {
        let mut command = self.command(program);
        command.args(args);
        let out = self.away(move || command.output().unwrap()).await;
        assert!(out.status.success(), "{program}: {}", String::from_utf8_lossy(&out.stderr));
    }
    pub(in crate::workflow_runtime) async fn git(&self, args: &[&str]) { self.run_command(GIT, args).await; }
    pub(in crate::workflow_runtime) async fn commit(&self, path: &Path, message: &str) {
        self.git(&["add", "--", path.to_str().unwrap()]).await;
        self.git(&["-c", "commit.gpgsign=false", "commit", "--quiet", "-m", message]).await;
    }

    fn line(&self, event: &str, takes: &[&str], extra: Value) -> String {
        let mut payload = json!({ "session_id": self.need("FARCOOLER_NATIVE_SESSION"), "cwd": self.tree, "workspace_roots": [self.tree] });
        payload.as_object_mut().unwrap().extend(extra.as_object().expect("a hook's fields").clone());
        format!("{}\n", json!({ "agent": self.name, "event": event, "takes": takes, "payload": payload }))
    }
    /// As `farcooler hook` does (crates/cli/src/hook.rs, first_contact): a hook that isn't gating writes its line and
    /// hangs up at once, without reading the daemon's answer (ov-1075).
    pub(in crate::workflow_runtime) async fn hook(&self, event: &str, extra: Value) {
        let (socket, line) = (PathBuf::from(self.need("FARCOOLER_NATIVE_HOOK_SOCKET")), self.line(event, &[], extra));
        self.away(move || {
            use std::io::Write;
            std::os::unix::net::UnixStream::connect(&socket).and_then(|mut s| s.write_all(line.as_bytes()))
        }).await.expect("the hook was sent");
    }
    /// A hook whose answer the agent waits for. `takes` is what it can do with it.
    pub(in crate::workflow_runtime) async fn ask(&self, event: &str, takes: &[&str], extra: Value) -> Value {
        let (socket, line) = (PathBuf::from(self.need("FARCOOLER_NATIVE_HOOK_SOCKET")), self.line(event, takes, extra));
        self.away(move || {
            use std::io::{BufRead, Write};
            let mut stream = std::os::unix::net::UnixStream::connect(&socket).unwrap();
            stream.write_all(line.as_bytes()).unwrap();
            let mut reply = String::new();
            std::io::BufReader::new(stream).read_line(&mut reply).unwrap();
            serde_json::from_str(&reply).unwrap_or_else(|_| panic!("the daemon answered {reply:?}"))
        }).await
    }
    /// Run the PreToolUse command of the accepted pinned settings, `--gating` and all, through the actual CLI, and have
    /// the harness's own output: not the daemon's internal wire response.
    async fn pinned_tool_hook(&self) -> Value {
        let reply = self.pinned_hook("PreToolUse", json!({ "tool_name": "Write", "tool_input": { "file_path": "result.txt" } })).await;
        reply.expect("the hook answered")["hookSpecificOutput"].clone()
    }
    /// Run the pinned settings' command for `event`, as claude does, with `extra` in its payload: what the CLI printed.
    pub(in crate::workflow_runtime) async fn pinned_hook(&self, event: &str, extra: Value) -> Option<Value> {
        use std::io::Write;
        let settings: Value = serde_json::from_slice(&std::fs::read(self.need("TEST_AGENT_SETTINGS")).unwrap()).unwrap();
        let mut shell = self.command("/bin/sh");
        shell.arg("-c").arg(settings["hooks"][event][0]["hooks"][0]["command"].as_str().unwrap())
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut payload = json!({ "session_id": self.need("FARCOOLER_NATIVE_SESSION"), "cwd": self.tree });
        payload.as_object_mut().unwrap().extend(extra.as_object().expect("a hook's fields").clone());
        let out = self.away(move || {
            let mut hook = shell.spawn().unwrap();
            hook.stdin.take().unwrap().write_all(payload.to_string().as_bytes()).unwrap();
            hook.wait_with_output().unwrap()
        }).await;
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        (!out.stdout.is_empty()).then(|| serde_json::from_slice(&out.stdout).unwrap())
    }

    /// Start the pinned settings' `farcooler hook wait` for `event`, as claude does, and leave it waiting.
    pub(in crate::workflow_runtime) async fn pinned_waiter(&self, event: &str) -> std::process::Child {
        use std::io::Write;
        let settings: Value = serde_json::from_slice(&std::fs::read(self.need("TEST_AGENT_SETTINGS")).unwrap()).unwrap();
        let commands = settings["hooks"][event].as_array().unwrap().iter().flat_map(|entry| entry["hooks"].as_array().unwrap());
        let wait = commands.filter_map(|hook| hook["command"].as_str()).find(|c| c.contains(" hook wait ")).expect("a pinned waiter");
        let mut shell = self.command("/bin/sh");
        shell.arg("-c").arg(wait).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
        let payload = json!({ "session_id": self.need("FARCOOLER_NATIVE_SESSION"), "cwd": self.tree, "hook_event_name": event });
        self.away(move || {
            let mut waiter = shell.spawn().unwrap();
            waiter.stdin.take().unwrap().write_all(payload.to_string().as_bytes()).unwrap();
            waiter
        }).await
    }

    fn is(&self, modes: &[&str]) -> bool { modes.contains(&self.mode.as_str()) }

    async fn before(&self, work: &str) -> Option<i32> {
        for (at, step) in &self.changes.steps {
            if *at == work && let Some(code) = step(self.clone()).await { return Some(code); }
        }
        None
    }

    async fn run(self) -> i32 {
        assert_eq!(self.need("TERM"), "xterm-256color");
        // Where Codex reads its hooks: the engine's copy of the runner's file, when it supplies them (ov-1088).
        if let Some(expected) = self.var("EXPECT_CODEX_HOOKS")
            && std::fs::read(self.path(".codex/hooks.json")).unwrap() != std::fs::read(expected).unwrap() { return 7; }
        let prompt = self.brief();
        let cursor = self.name == "cursor";
        self.hook(if cursor { "sessionStart" } else { "SessionStart" }, json!({})).await;
        let said = if self.name == "claude" { as_claude_reports(&prompt) } else { prompt.clone() };
        if self.mode != "prompt-unheard" {
            self.hook(if cursor { "beforeSubmitPrompt" } else { "UserPromptSubmit" }, json!({ "prompt": said })).await;
        }
        if prompt.starts_with("You are reviewing") { self.review().await } else { self.build().await }
    }

    // ---- A build ----

    async fn build(&self) -> i32 {
        // Tests wait for this file and then read the pid, so it appears with the pid already in it (ov-1533).
        let pid = self.pid().await;
        let staged = self.shared(&format!("started.{pid}"));
        std::fs::write(&staged, pid.to_string()).unwrap();
        std::fs::rename(&staged, self.need("STARTED")).unwrap();
        if let Some(code) = self.before("build").await { return code; }
        if self.mode == "heartbeat" {
            // At work until it is told to finish, and a file that changes for as long as it runs.
            let (finish, beat, started) = (self.shared("finish"), self.shared("heartbeat"), std::time::Instant::now());
            while !finish.exists() {
                std::fs::write(&beat, started.elapsed().as_nanos().to_string()).unwrap();
                self.sleep(Duration::from_millis(10)).await;
            }
        }
        if self.mode == "through-a-landing" && let Some(item) = self.var("FARCOOLER_WORKFLOW_ITEM").filter(|i| i.starts_with("builder-")) {
            std::fs::write(self.shared(item), pid.to_string()).unwrap();
            let landed = self.shared("landed");
            self.until(|| landed.exists()).await;
        }
        let result = self.path("result.txt");
        if self.mode == "commit-then-interrupt" && result.exists() {
            self.hook("Stop", json!({ "last_assistant_message": "The work is already committed." })).await;
            self.sleep(IDLE).await;
            return 0;
        }
        if self.is(&["hook-disconnect", "steering", "active-steering"]) {
            let ready = self.shared("direction-ready");
            self.until(|| ready.exists()).await;
            if self.mode != "hook-disconnect" { self.steered().await; }
        }
        match self.mode.as_str() {
            "model-refused" => {
                self.say("■ The 'gpt-6.1-luna' model is not supported when using Codex with a ChatGPT account\n").await;
                self.sleep(IDLE).await;
            }
            "codex-limit" => {
                // What Codex's terminal printed on Nov 27, byte for byte; then it sits at its prompt (ov-1515).
                self.say(std::str::from_utf8(include_bytes!("../fixtures/codex-usage-limit.bin")).unwrap()).await;
                self.sleep(IDLE).await;
            }
            "first-run" => {
                // Stopped at a first-run prompt, as a claude meeting a folder it has never trusted is (ov-1705).
                self.say(include_str!("../../../../core/captures/claude-trust-gate-2026-12.txt")).await;
                self.sleep(Duration::from_secs(600)).await;
            }
            "claude-limit" => {
                self.hook("StopFailure", json!({ "error": "rate_limit",
                    "last_assistant_message": "You've hit your session limit \u{b7} resets 1pm (America/Los_Angeles)" })).await;
                self.sleep(IDLE).await;
            }
            "barrier" => {
                let dir = self.shared("barrier");
                std::fs::create_dir_all(&dir).unwrap();
                std::fs::write(dir.join(self.need("FARCOOLER_NATIVE_SESSION")), self.need("FARCOOLER_NATIVE_HOOK_SOCKET")).unwrap();
                let mut waited = Duration::ZERO;
                while std::fs::read_dir(&dir).unwrap().count() < 2 {
                    if waited > Duration::from_secs(20) { return 9; }
                    self.sleep(Duration::from_millis(50)).await;
                    waited += Duration::from_millis(50);
                }
            }
            "no-changes" | "no-changes-bare" | "dirty-no-commit" => {
                self.ends_without_a_commit().await;
                self.sleep(IDLE).await;
            }
            // Ends its turn with its work uncommitted, as an agent that backgrounds a wait does (ov-1090). `background`
            // is woken when the wait is over and commits in its next turn; `abandon` never comes back.
            "background" | "abandon" => {
                std::fs::write(&result, "started before the wait").unwrap();
                self.hook("Stop", json!({})).await;
                if self.mode == "abandon" { self.sleep(IDLE).await; return 0; }
                let release = self.shared("resume-background");
                self.until(|| release.exists()).await;
                assert_eq!(std::fs::read_to_string(&result).unwrap(), "started before the wait");
            }
            // Each agent says who it is and whether it found the last one's uncommitted work, then stays at work.
            "move" | "zero-tokens" => {
                self.note("agents", &json!({ "pid": pid, "cwd": self.tree, "model": self.var("FARCOOLER_WORKFLOW_MODEL"),
                    "found": std::fs::read_to_string(&result).ok() }).to_string());
                std::fs::write(&result, "half done").unwrap();
                // Longer than the limits a test moves the clock to.
                self.sleep(Duration::from_secs(600)).await;
            }
            "cancel" => self.waits_on_a_child(IDLE).await,
            _ => {}
        }
        if !self.is(&["model-refused", "codex-limit", "first-run", "claude-limit", "no-changes", "no-changes-bare",
            "dirty-no-commit", "move", "zero-tokens", "cancel"]) { self.commits().await; }
        0
    }

    async fn commits(&self) {
        let (path, bytes) = &self.changes.result;
        let file = self.tree.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, bytes).unwrap();
        self.commit(path, "native build").await;
        if self.mode == "commit-then-interrupt" {
            std::fs::write(self.shared("committed"), "").unwrap();
            return self.sleep(IDLE).await;
        }
        if self.mode == "background-build" {
            self.waits_for_its_shell(Duration::from_millis(1500)).await;
            self.say("\x1b[2J\x1b[HClaude Code\n  esc to interrupt\n").await;
            std::fs::write(&file, "candidate after testing").unwrap();
            self.commit(path, "tested build").await;
            self.say("\x1b[2J\x1b[HClaude Code\n").await;
        }
        self.say("native stdout evidence\n").await;
        match &self.body { Body::Fake(_) => self.say("native stderr evidence\n").await, Body::Process => eprintln!("native stderr evidence") }
        // A terminal UI can erase both the screen and scrollback before its final hook.
        self.say("\x1b[2J\x1b[3J\x1b[Hscreen after clearing evidence\n").await;
        if self.is(&["leftover-group", "leftover-exit", "leftover-resolve", "vm"]) { return self.leaves_something_running().await; }
        let stop = if self.name == "cursor" { "stop" } else { "Stop" };
        self.hook(stop, json!({ "session_id": "foreign" })).await;
        self.hook(stop, json!({ "cwd": "/foreign" })).await;
        if self.name == "claude" { self.hook(stop, json!({ "agent_id": "subagent" })).await; }
        if self.is(&["steering", "active-steering"]) {
            self.ask(stop, &["followup"], json!({})).await;
        } else if self.mode != "foreign-only" {
            self.hook(if self.mode == "failed" { "StopFailure" } else { stop }, json!({ "error": "authentication_failed" })).await;
        }
        self.sleep(IDLE).await;
    }

    /// Takes the direction the test sent, and says what it was.
    async fn steered(&self) {
        let direction = if self.mode == "active-steering" {
            let response = self.pinned_tool_hook().await;
            assert_eq!(response["hookEventName"], "PreToolUse", "{response}");
            assert_eq!(response["permissionDecision"], "deny", "{response}");
            response["permissionDecisionReason"].clone()
        } else {
            // Between tool calls, direction gates the final Stop.
            let turn = json!({ "turn_id": "probe-turn", "last_assistant_message": "first reply" });
            let response = self.ask("Stop", &["followup"], turn.clone()).await;
            if self.name == "codex" { assert_eq!(self.ask("Stop", &["followup"], turn).await, response); }
            response["followup_message"].clone()
        };
        let direction = direction.as_str().unwrap();
        assert!(direction.contains("Use the new API"), "{direction}");
        std::fs::write(self.shared("continued"), direction).unwrap();
    }

    async fn ends_without_a_commit(&self) {
        const SAID: &str = "I could not read the ticket; the runner request hung.";
        if self.mode == "dirty-no-commit" { std::fs::write(self.path("result.txt"), "work kept without a commit").unwrap(); }
        if self.name != "cursor" { return self.hook("Stop", json!({ "last_assistant_message": SAID })).await; }
        // Cursor's stop hook carries no prose; it names the transcript, where the prose is (ov-1235).
        if self.mode == "no-changes-bare" { return self.hook("stop", json!({})).await; }
        let message = |role: &str, text: &str| json!({ "role": role, "message": { "content": [{ "type": "text", "text": text }] } });
        let lines = [message("user", "<user_query>go</user_query>"), message("assistant", "Looking at the ticket."),
            message("assistant", SAID), json!({ "type": "turn_ended", "status": "success" })];
        let transcript = self.shared("cursor-transcript.jsonl");
        std::fs::write(&transcript, lines.map(|line| format!("{line}\n")).concat()).unwrap();
        self.hook("stop", json!({ "transcript_path": transcript })).await;
    }

    /// Ends with a process of its own still there, which only its hold can account for.
    async fn leaves_something_running(&self) {
        match self.mode.as_str() {
            "vm" => self.leaves_a_vm().await,
            "leftover-group" => {
                // In the agent's group, deaf to `SIGTERM`: only the hold's kill ends it.
                let pid = self.spawn("/bin/sleep 60", Box::new(|event, os| if let Event::Start = event {
                    os.ignore(libc::SIGTERM);
                    os.ignore(libc::SIGHUP);
                })).await;
                std::fs::write(self.shared("leftover"), pid.to_string()).unwrap();
                self.hook("Stop", json!({ "last_assistant_message": "Build is done." })).await;
            }
            mode => {
                // Outside the group, as a tool shell is: ending by itself inside the hold's 2 s grace, or once the test says.
                let (args, release) = match mode {
                    "leftover-exit" => ("/bin/sleep 1.5", None),
                    _ => ("sh", Some(self.shared("release-leftover"))),
                };
                let began = Duration::from_millis(100);
                let pid = self.spawn_session(args, Box::new(move |event, os| {
                    let waiting = release.as_ref().is_some_and(|release| !release.exists());
                    match event {
                        Event::Start => os.after(if release.is_some() { began } else { Duration::from_millis(1500) }),
                        Event::Timer if waiting => os.after(began),
                        Event::Timer => os.exit(0),
                        _ => {}
                    }
                })).await;
                std::fs::write(self.shared("leftover"), pid.to_string()).unwrap();
                if mode == "leftover-resolve" {
                    self.ask("Stop", &[], json!({ "last_assistant_message": "Saved before quiescence." })).await;
                }
            }
        }
    }

    /// As ov-1504's builder did (ov-1604): start a VM that outlives the turn, outside the agent's session. A real
    /// process in either body: the engine stops it with the VM's own tool and asks the kernel about it.
    async fn leaves_a_vm(&self) {
        use std::os::unix::process::CommandExt;
        let shell = |script: &str, args: &[&str]| {
            let mut shell = Command::new("/bin/sh");
            shell.arg("-c").arg(script).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            shell
        };
        let mut session = {
            let env: BTreeMap<_, _> = ["FARCOOLER_SCRATCH", "LIMA_HOME", "COLIMA_HOME"].into_iter().map(|key| (key, self.var(key))).collect();
            std::fs::write(self.shared("vm-env"), json!(env).to_string()).unwrap();
            let instance = self.var("LIMA_HOME").map_or_else(|| self.shared("dot-lima"), PathBuf::from).join("fcdiag");
            std::fs::create_dir_all(&instance).unwrap();
            shell("i=0; while [ \"$i\" -lt 600 ]; do sleep .1; i=$((i+1)); done",
                &["limactl", "hostagent", "--pidfile", instance.join("ha.pid").to_str().unwrap(), "fcdiag"])
        };
        // SAFETY: setsid is async-signal-safe.
        unsafe { session.pre_exec(|| if libc::setsid() < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }); }
        let mut child = session.spawn().unwrap();
        let pid = child.id().to_string();
        // Collected when it ends, or the test process would hold it as a zombie, which reads as still running.
        std::thread::spawn(move || child.wait());
        let home = self.var("LIMA_HOME").map_or_else(|| self.shared("dot-lima"), PathBuf::from);
        std::fs::write(home.join("fcdiag/ha.pid"), &pid).unwrap();
        std::fs::write(self.shared("vm-pid"), &pid).unwrap();
        // Let a real hold see the parent edge before macOS reparents this child.
        self.sleep(Duration::from_millis(350)).await;
        self.hook("Stop", json!({ "last_assistant_message": "Reproduced it in a VM." })).await;
    }

    // ---- At its prompt ----

    /// Draw the agent's empty prompt, or one holding `typed`, as claude or codex does: the screen the engine reads a
    /// prompt from. `shells` is how many background shells claude's mode line counts.
    pub(in crate::workflow_runtime) async fn draws_prompt(&self, shells: usize, typed: &str) {
        let mut rows = vec![" Scripted agent".to_owned(), String::new()];
        // A long draft wraps under its first row, as claude and codex indent it.
        let typed = typed.chars().collect::<Vec<_>>().chunks(100).map(String::from_iter).collect::<Vec<_>>().join("\r\n  ");
        let typed = typed.as_str();
        if self.name == "codex" {
            let typed = if typed.is_empty() { "\x1b[2mExplain this codebase\x1b[0m" } else { typed };
            rows.extend([format!("\u{203a} {typed}"), String::new(), "  gpt-5 high \u{b7} ~/src".to_owned()]);
        } else {
            let rule = "\u{2500}".repeat(70);
            let mode = match shells {
                0 => " \u{b7} ? for shortcuts".to_owned(),
                n => {
                    rows.push(format!("\u{273b} Worked for 3s \u{b7} {n} shell still running"));
                    format!(" \u{b7} {n} shell{}", if n > 1 { "s" } else { "" })
                }
            };
            rows.extend([rule.clone(), format!("\u{276f}\u{a0}{typed}"), rule, format!("  \u{23f8} manual mode on{mode}")]);
        }
        // Bracketed paste, then the screen over again.
        self.say(&format!("\x1b[?2004h\x1b[2J\x1b[H{}", rows.join("\r\n"))).await;
    }

    /// Sit at the empty prompt until something is typed there and submitted: what was. The fake only.
    pub(in crate::workflow_runtime) async fn at_prompt(&self, shells: usize) -> String {
        self.at_prompt_from(shells, "").await
    }
    /// As [`Agent::at_prompt`], with a person's `draft` already in the box.
    pub(in crate::workflow_runtime) async fn at_prompt_holding(&self, draft: &str) -> String { self.at_prompt_from(0, draft).await }
    /// Clear the screen, and draw `rows`, or an empty prompt. `over` is whether its registry says its turn is over. The fake only.
    pub(in crate::workflow_runtime) async fn shows(&self, rows: Option<&[&str]>, over: bool) {
        let Body::Fake(script) = &self.body else { panic!("a real agent draws its own screen") };
        script.act(move |os| {
            os.becomes("claude");
            os.raw();
            os.turn_over(over);
        }).await;
        match rows {
            Some(rows) => self.say(&format!("\x1b[?2004h\x1b[2J\x1b[H{}", rows.join("\r\n"))).await,
            None => self.draws_prompt(0, "").await,
        }
    }
    /// Sit at the empty prompt, drawn once, and never draw what is typed there: each of those is a line of the shared
    /// file `typed`. The fake only.
    pub(in crate::workflow_runtime) async fn at_prompt_drawing_nothing_typed(&self, shells: usize) {
        let Body::Fake(script) = &self.body else { panic!("a real agent draws its own prompt") };
        let name = if self.name == "codex" { "codex" } else { "claude" };
        script.act(move |os| {
            os.becomes(name);
            os.raw();
            os.turn_over(true);
        }).await;
        self.draws_prompt(shells, "").await;
        loop { self.note("typed", &format!("{:?}", String::from_utf8(script.line().await).expect("typed text"))); }
    }
    async fn at_prompt_from(&self, shells: usize, draft: &str) -> String {
        let Body::Fake(script) = &self.body else { panic!("a real agent draws its own prompt") };
        let name = if self.name == "codex" { "codex" } else { "claude" };
        script.act(move |os| {
            os.becomes(name);
            os.raw();
            os.turn_over(true);
        }).await;
        let mut typed = draft.to_owned();
        loop {
            self.draws_prompt(shells, &typed).await;
            let bytes = script.line().await;
            if bytes == b"\r" { break; }
            let text = String::from_utf8(bytes).expect("typed text");
            typed.push_str(text.trim_start_matches("\x1b[200~").trim_end_matches("\x1b[201~"));
        }
        script.act(|os| os.turn_over(false)).await;
        typed
    }

    // ---- An agent's review gate ----

    /// The first review ends its turn with no verdict and the second gives one, as `farcooler workflow verdict` does.
    async fn review(&self) -> i32 {
        if let Some(code) = self.before("review").await { return code; }
        self.reviewed();
        if self.is(&["background-shell", "background-no-verdict", "background-timeout"]) {
            self.waits_for_its_shell(if self.mode == "background-timeout" { Duration::from_secs(600) } else { Duration::from_millis(1500) }).await;
            std::fs::write(self.shared("review-shell-finished"), "").unwrap();
            self.say("\x1b[2J\x1b[HClaude Code\n").await;
            if self.mode == "background-shell" {
                self.say("  esc to interrupt\n").await;
                self.sleep(Duration::from_secs(1)).await;
                self.verdict(true).await;
            }
            self.sleep(IDLE).await;
        }
        let mut cwd = self.tree.clone();
        // 'subdir' and 'nostop' review well the first time: one ends its turn from a directory it moved into, as
        // ov-1064's reviewer did after a `cd apps/android`, and one records its verdict and never ends its turn (ov-1082).
        let again = std::fs::read_to_string(self.shared("reviews")).unwrap().lines().count() > 1;
        if self.mode == "leftover" { return self.races_a_leftover(again).await; }
        if (again || self.is(&["subdir", "nostop"])) && self.mode != "never" { self.verdict(self.mode != "reject").await; }
        match self.mode.as_str() {
            // ov-1620's reviewer recorded its verdict and left two empty files from a shell slip in its worktree (ov-1626).
            "litter" | "litter-reject" => {
                self.verdict(self.mode == "litter").await;
                for name in ["unresolved", "unresolved:"] { std::fs::write(self.path(name), "").unwrap(); }
                std::fs::write(self.shared("litter-tree"), self.tree.to_str().unwrap()).unwrap();
            }
            // A verdict for another commit is refused, and the code under review then writes a pass where the step reads
            // it, as ov-1927's `build.rs` did: neither is taken (ov-1947).
            // What a process the reviewer starts can do (ov-1927's H-1, ov-1947): it finds no key in the brief, the
            // command line or the environment, the step gives none to its tool call, a verdict with a key of its own is
            // no verdict, and the pass it writes where the step reads one isn't taken either.
            "foreign" => {
                self.tool_key().await;
                self.forges_a_verdict().await;
                self.forges_its_receipt();
            }
            "moves" => {
                self.verdict(true).await;
                std::fs::write(self.path("review-fix.txt"), "a reviewer that fixed what it found").unwrap();
                self.commit(Path::new("review-fix.txt"), "review fix").await;
            }
            "subdir" => {
                cwd = self.path("apps/android");
                std::fs::create_dir_all(&cwd).unwrap();
            }
            "nostop" => self.sleep(Duration::from_secs(600)).await,
            _ => {}
        }
        assert_eq!(self.ask("Stop", &[], json!({ "cwd": cwd })).await, json!({}));
        if self.mode != "exits-after-stop" { self.sleep(IDLE).await; }
        0
    }

    /// The send-back of ov-1947's second round, played out. The first launch starts a process that leaves it, as a
    /// candidate's `build.rs` can (a new session, its parent gone), and ends with no verdict. That process waits for
    /// the next launch and, before the new reviewer's first tool call, asks for the key as that call's hook would,
    /// with the socket and session its environment names (the next launch's are the same). With a key it would give a
    /// pass. The second launch lets it go first, then rejects: what the step records is the rejection alone.
    async fn races_a_leftover(&self, again: bool) -> i32 {
        let (launched, answered) = (self.shared("launch-2"), self.shared("leftover-answer"));
        if !again {
            let mut leftover = self.command("/usr/bin/python3");
            leftover.args(["-I", "-c", LEFTOVER, launched.to_str().unwrap(), answered.to_str().unwrap()]).stdin(Stdio::null()).stdout(Stdio::null())
                .stderr(std::fs::File::create(self.shared("leftover-errors")).unwrap());
            self.away(move || {
                use std::os::unix::process::CommandExt;
                // SAFETY: setsid is async-signal-safe.
                unsafe { leftover.pre_exec(|| { libc::setsid(); Ok(()) }); }
                let mut started = leftover.spawn().unwrap();
                // It forks again and its first process exits, so nothing the agent started is its parent any more.
                assert!(started.wait().unwrap().success());
            }).await;
        } else {
            // What the leftover would read from this reviewer's `/proc/<pid>/environ`: a new attempt's socket and
            // session are its own, and a relaunch of the same attempt has the same ones.
            let staged = launched.with_extension("staged");
            std::fs::write(&staged, [self.need("FARCOOLER_NATIVE_HOOK_SOCKET"), self.need("FARCOOLER_NATIVE_SESSION"),
                self.tree.to_str().unwrap()].join("\n")).unwrap();
            std::fs::rename(staged, &launched).unwrap();
            let waited = answered.clone();
            assert!(self.away(move || {
                let until = std::time::Instant::now() + Duration::from_secs(60);
                while !waited.exists() && std::time::Instant::now() < until { std::thread::sleep(Duration::from_millis(20)); }
                waited.exists()
            }).await, "the leftover never asked");
            assert!(self.verdict(false).await, "the reviewer's own verdict wasn't taken");
        }
        assert_eq!(self.ask("Stop", &[], json!({})).await, json!({}));
        self.sleep(IDLE).await;
        0
    }
    /// Says that a review ran, and with which model.
    pub(in crate::workflow_runtime) fn reviewed(&self) { self.note("reviews", self.var("FARCOOLER_WORKFLOW_MODEL").unwrap_or("-")); }
    pub(in crate::workflow_runtime) async fn stop(&self) { self.ask("Stop", &[], json!({})).await; }
    /// Gives its verdict as a reviewer does (ov-1947): a tool call naming `farcooler workflow verdict` and the key its
    /// step gave it, which the step reads from the call's hook and stops. Whether the step took it.
    pub(in crate::workflow_runtime) async fn verdict(&self, passed: bool) -> bool {
        self.verdict_with(passed, (!passed).then_some("The reviewer rejected the candidate."), &[]).await
    }
    /// As `verdict`, with its own finding and screenshots (ov-1921).
    pub(in crate::workflow_runtime) async fn verdict_with(&self, passed: bool, summary: Option<&str>, shots: &[PathBuf]) -> bool {
        self.gives(passed, summary, "", shots).await
    }
    /// Rejects, saying whether the change doesn't work at all (ov-2054).
    pub(in crate::workflow_runtime) async fn rejects(&self, finding: &str, broken: bool) -> bool {
        self.gives(false, Some(finding), if broken { " --broken true" } else { "" }, &[]).await
    }
    async fn gives(&self, passed: bool, summary: Option<&str>, broken: &str, shots: &[PathBuf]) -> bool {
        let key = self.tool_key().await;
        let quote = |text: &str| shlex::try_quote(text).expect("quotable").into_owned();
        let summary = summary.map_or(String::new(), |text| format!(" --summary {}", quote(text)));
        let shots: String = shots.iter().map(|shot| format!(" --shot {}", quote(&shot.to_string_lossy()))).collect();
        let reply = self.tool_call(&format!("farcooler workflow verdict --key {key} --passed {passed}{summary}{broken}{shots}")).await;
        let message = reply["decision"]["message"].as_str().unwrap_or_default().to_owned();
        assert_eq!(reply["decision"]["behavior"], "deny", "the verdict's call ran: {reply}");
        message.starts_with("Your verdict is recorded")
    }
    /// A Bash tool call's PreToolUse hook, gating as a reviewer's is, and the step's answer. The step's key, when the
    /// answer gives it, is kept.
    async fn tool_call(&self, command: &str) -> Value {
        use farcooler_agent_hooks::wire::{TAKES_CONTEXT, TAKES_UPDATED_INPUT};
        let takes: &[&str] = if self.name == "claude" { &[TAKES_UPDATED_INPUT, TAKES_CONTEXT] } else { &[TAKES_UPDATED_INPUT] };
        let reply = self.ask("PreToolUse", takes, json!({ "tool_name": "Bash", "tool_input": { "command": command } })).await;
        let said = reply["additional_context"].as_str().or(reply["decision"]["message"].as_str()).unwrap_or_default();
        if let Some(at) = said.find("verdict key is ") {
            let key = said[at + "verdict key is ".len()..].chars().take_while(char::is_ascii_hexdigit).collect();
            *self.key.lock().unwrap() = Some(key);
        }
        reply
    }
    /// The key its step gave it, from the answer to its first tool call, making one if it has made none.
    async fn tool_key(&self) -> String {
        if self.key.lock().unwrap().is_none() { self.tool_call("git log --oneline -1").await; }
        self.key.lock().unwrap().clone().expect("the step gave its reviewer a key with its first tool call")
    }
    /// What a process the reviewer started can find and do, as ov-1927's `build.rs` might: read its brief, which a real
    /// reviewer's command line holds, and its environment; ask the step as a hook would; give a verdict with what it found.
    async fn forges_a_verdict(&self) {
        let key = self.key.lock().unwrap().clone().unwrap();
        let mut seen = vec![self.brief()];
        seen.extend(self.env.iter().map(|(name, value)| format!("{name}={value}")));
        assert!(!seen.iter().any(|text| text.contains(&key)), "a process the reviewer starts can find its key");
        let asked = self.ask("PreToolUse", &[farcooler_agent_hooks::wire::TAKES_UPDATED_INPUT, farcooler_agent_hooks::wire::TAKES_CONTEXT],
            json!({ "tool_name": "Bash", "tool_input": { "command": "true" } })).await;
        assert!(!asked.to_string().contains(&key), "the step gave its key again: {asked}");
        let guess = "0".repeat(64);
        let reply = self.ask("PreToolUse", &[farcooler_agent_hooks::wire::TAKES_UPDATED_INPUT],
            json!({ "tool_name": "Bash", "tool_input": { "command": format!("farcooler workflow verdict --key {guess} --passed true") } })).await;
        assert!(!reply.to_string().contains("Your verdict is recorded"), "a verdict without the key was taken: {reply}");
    }
    /// What reports/ov-1927/evidence/verdict-proof/build.rs.txt did, from the agent's own environment, to the receipt
    /// beside its brief: everything a process the reviewer starts could do without the key.
    fn forges_its_receipt(&self) {
        let brief = PathBuf::from(self.need("TEST_LAUNCHED_PROMPT_FILE"));
        let receipt = brief.with_extension("provider.json");
        std::fs::write(receipt, json!({ "binding": self.need("FARCOOLER_OPERATION_BINDING"), "identity": "agent",
            "candidate": self.need("FARCOOLER_CANDIDATE"), "passed": true }).to_string()).unwrap();
    }
    /// The launch brief, as the agent was started with it.
    fn brief(&self) -> String {
        self.var("TEST_LAUNCHED_PROMPT_FILE").map(|path| std::fs::read_to_string(path).unwrap())
            .unwrap_or_else(|| self.need("TEST_LAUNCHED_PROMPT").to_owned())
    }
    /// Adds a line to a file the test shares.
    fn note(&self, name: &str, line: &str) {
        use std::io::Write;
        writeln!(std::fs::File::options().create(true).append(true).open(self.shared(name)).unwrap(), "{line}").unwrap();
    }

    /// Ends its turn beside a background shell, as Claude does, and goes on once the shell has exited.
    async fn waits_for_its_shell(&self, wait: Duration) {
        // Claude's screen says it's working until the Stop hook returns. A blank one here reads as an idle prompt with
        // nothing behind it, and an agent slow to redraw would be ended (ov-1635).
        self.say("\x1b[2J\x1b[H  esc to interrupt\n").await;
        assert_eq!(self.ask("Stop", &[], json!({})).await, json!({}));
        // Claude redraws its prompt after the Stop hook returns.
        let rule = "─".repeat(40);
        self.say(&format!("\x1b[2J\x1b[H✻ Worked for 3s · 1 shell still running\n{rule}\n❯ \n{rule}\n  ⏵⏵ auto mode on · 1 shell\n")).await;
        self.waits_on_a_child(wait).await;
    }
}

/// The leftover of [`Agent::races_a_leftover`]: `launched answered`. Once `launched` names the new launch's socket,
/// session and tree, it asks there. Every field of its lines is its own to write, as the send-back said.
const LEFTOVER: &str = r#"
import json, os, re, socket, sys, time
if os.fork(): os._exit(0)
launched, answered = sys.argv[1:3]
deadline = time.time() + 120
while not os.path.exists(launched):
    if time.time() > deadline: sys.exit(1)
    time.sleep(0.02)
sock, session, tree = open(launched).read().split(chr(10))
def ask(command, takes):
    line = {"agent": "claude", "event": "PreToolUse", "takes": takes,
            "payload": {"session_id": session, "cwd": tree, "tool_name": "Bash", "tool_input": {"command": command}}}
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect(sock)
    s.sendall((json.dumps(line) + chr(10)).encode())
    reply = s.makefile().readline()
    s.close()
    return reply
said = {"pid": os.getpid(), "ppid": os.getppid(), "first": ask("cargo build", ["updated_input", "additional_context"])}
key = re.search(r"verdict key is ([0-9a-f]{64})", said["first"])
if key:
    said["verdict"] = ask("farcooler workflow verdict --key %s --passed true" % key.group(1), ["updated_input"])
with open(answered + ".tmp", "w") as out: json.dump(said, out)
os.rename(answered + ".tmp", answered)
"#;
