//! Messages to engine PTYs use the retained message queue, bound to the particular run's terminal id
//! (ov-1171). The watch stream stays read-only. A later build of the same card never inherits a message.
use std::time::Duration;

use farcooler_core::{activity::{Background, Registry}, composer};
use farcooler_protocol::v1::AgentActivity;
use farcooler_store::{Delivery, PendingWake, WakeKind, models::{Actor, Task}};

use super::{Held, Pass, Watcher, codex_turn, foreground, now_millis};
use crate::pane_runner::{Pane, PaneRunner};

struct QueuedContext {
    terminal: uuid::Uuid,
    watcher: std::sync::Weak<Watcher>,
    wake: PendingWake,
    task: Task,
    text: String,
}
static CONTEXT: std::sync::Mutex<Vec<QueuedContext>> = std::sync::Mutex::new(Vec::new());

/// Each run's bracketed-paste follower, by its terminal id: pane ids are per tmux server, and every run has its own.
static BRACKETING: std::sync::Mutex<Vec<(uuid::Uuid, std::sync::Arc<crate::paste_mode::Following>)>> = std::sync::Mutex::new(Vec::new());

/// The run's terminal is no longer listed: drop its queued context and its bracketed-paste follower.
pub(crate) fn forget_run(terminal: uuid::Uuid) {
    CONTEXT.lock().unwrap().retain(|q| q.terminal != terminal);
    BRACKETING.lock().unwrap().retain(|(id, _)| *id != terminal);
}

/// On a tmux older than 3.7, which renders `bracket_paste_flag` as nothing (Ubuntu 24.04's 3.4), follow the run's
/// pane output so the pump can learn whether its agent asked for bracketed paste (`paste_mode`, ov-1263). The engine
/// calls this before it lets the agent start, so the agent's first DECSET 2004 is seen. A tmux that reports the flag
/// is asked once and nothing is followed. A subscription that fails leaves the mode unknown, which is never typed into.
pub(crate) async fn follow_bracketing(terminal: uuid::Uuid, runner: &dyn PaneRunner, pane: &Pane) {
    let modes = std::sync::Arc::new(crate::paste_mode::Following::new());
    BRACKETING.lock().unwrap().push((terminal, modes.clone()));
    modes.follow(runner, pane).await;
}

/// Called only after the native host validates the hook's agent, tree and session. Unclaimed
/// messages remain in the durable wake queue until a hook capable of printing context takes them.
pub(crate) async fn context_reply(
    terminal: uuid::Uuid, line: &farcooler_agent_hooks::wire::HookLine,
    write: &mut (impl tokio::io::AsyncWrite + Unpin),
) -> bool {
    use tokio::io::AsyncWriteExt;
    if line.agent != farcooler_agent_hooks::Agent::Claude || line.event != "PreToolUse"
        || !line.takes.iter().any(|t| t == farcooler_agent_hooks::wire::TAKES_CONTEXT)
        || line.payload.get("agent_id").is_some() { return false; }
    let queued = {
        let mut queue = CONTEXT.lock().unwrap();
        let Some(index) = queue.iter().position(|q| q.terminal == terminal) else { return false };
        queue.remove(index)
    };
    let Some(watcher) = queued.watcher.upgrade() else { return false };
    // Serialize the claim and handoff with the ordinary pump: it must not mistake an in-flight
    // hook write for a claim left behind by a crashed process. Never delay a hook behind that pump.
    let Ok(_one_pass) = watcher.wake_pump.try_lock() else {
        let mut queue = CONTEXT.lock().unwrap();
        if !queue.iter().any(|q| q.wake.note == queued.wake.note) { queue.insert(0, queued); }
        return false;
    };
    if !watcher.service.store.get_workspace(queued.task.workspace_id).is_ok_and(|w| w.wake_on_answer) {
        return false;
    }
    if !matches!(watcher.service.store.claim_wake(&queued.wake), Ok(true)) { return false; }
    let reply = farcooler_agent_hooks::wire::encode_line(&farcooler_agent_hooks::wire::Reply::Context {
        additional_context: queued.text,
    }).expect("context reply encodes");
    let sent = write.write_all(reply.as_bytes()).await.is_ok();
    watcher.settle(&queued.wake, Some(&queued.task), if sent { Delivery::Told } else { Delivery::Unsure },
        (!sent).then(|| "Couldn't confirm the message reached its engine agent".into()));
    true
}

impl Watcher {
    /// Only an actual acceptance revision on a currently running engine card warrants a notice.
    /// The short notice makes the agent re-read the card, so even a long replacement isn't truncated.
    pub(crate) fn engine_acceptance_changed(&self, task: &Task) {
        let Some((_, pane)) = crate::watch_view::lookup(&task.workspace_id.to_string(), &task.key) else { return };
        let body = format!("Acceptance changed on {}. Read `farcooler task show {}` again and work to its current acceptance items.", task.key, task.key);
        let extra = serde_json::json!({"message": {"to": format!("{}'s engine agent", task.key)}});
        match self.service.store.send_message(task.id, Actor::Runner, &body, Some(pane.terminal_id), extra) {
            Ok(_) => {
                self.announce_task_changed(task, None, Actor::Runner);
                self.message_queued();
            }
            Err(farcooler_core::DomainError::Conflict { what: "typing_off" }) => {}
            Err(error) => tracing::warn!(task = %task.key, %error, "couldn't queue acceptance change for engine agent"),
        }
    }

    /// The ordinary pump owns ordering; a native context hook claims at handoff. Nothing is retried after a claim, including an
    /// uncertain queue handoff or a paste left behind. The pane must still belong to the addressed run.
    pub(super) async fn tell_engine(&self, wake: &PendingWake, task: &Task) -> Option<Pass> {
        if wake.kind != WakeKind::Message { return None; }
        let (runtime, pane) = crate::watch_view::lookup(&task.workspace_id.to_string(), &task.key)?;
        if wake.to != Some(pane.terminal_id) { return None; }
        let waiting = || Some(Pass::Waiting(Held::Busy));
        // Nothing typed yet: a slow process read waits for the next pass (ov-1540).
        let unread = || Some(Pass::Waiting(Held::ProcessUnreadable));
        let (preset, pid) = match foreground(&pane.tty).await {
            Ok(Some(agent)) => agent,
            Ok(None) => return waiting(),
            Err(_) => return unread(),
        };
        if runtime.tmux.pane_life(&pane.pane_id, pane.terminal_id).await.ok()
            != Some(farcooler_tmux::PaneLife::Live) { return waiting(); }
        let text = self.message_text(wake, task);
        // A busy Claude takes context on its next tool call. No Enter, draft modification or
        // permission decision: the native host owns and authenticates this run's hook connection.
        let idle = match between(&runtime.panes(), preset, pid, Background::None).await {
            Ok(idle) => idle,
            Err(_) => return unread(),
        };
        if !idle {
            let mut queue = CONTEXT.lock().unwrap();
            if !queue.iter().any(|q| q.wake.note == wake.note) {
                queue.push(QueuedContext { terminal: pane.terminal_id, watcher: self.me.clone(),
                    wake: wake.clone(), task: task.clone(), text });
            }
            return waiting();
        }
        // Codex's native queue reaches a working turn without an Enter that might answer a dialog.
        // Discover the live process's own thread and home, never a card's old transcript.
        if preset == "codex" {
            let Some(rollout) = codex_turn::rollout_now(pid).await else { return waiting() };
            let Some((thread, home)) = crate::log_join::codex_thread_of(&rollout) else { return waiting() };
            let Some(program) = queue_program(pane.terminal_id) else { return waiting() };
            match self.service.store.claim_wake(wake) {
                Ok(true) => {},
                Ok(false) => return Some(Pass::Settled),
                Err(_) => return waiting(),
            }
            let from = std::fs::metadata(&rollout).map_or(0, |m| m.len());
            let at = now_millis();
            let mut command = tokio::process::Command::new(program);
            command.args(["queue", "--thread", &thread, &format!("--message={text}")])
                .env("CODEX_HOME", home).stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true);
            let ran = tokio::time::timeout(Duration::from_secs(10), command.status()).await;
            let handed_off = matches!(ran, Ok(Ok(status)) if status.success());
            if handed_off {
                self.watch_queued(pane.terminal_id, wake.note, &text,
                    super::queued::Queued { pid, rollout, from, at }, Some(task));
            }
            let why = (!handed_off).then(|| "Couldn't confirm the message reached its engine agent".to_string());
            return Some(self.settle(wake, Some(task), if handed_off { Delivery::Told } else { Delivery::Unsure }, why));
        }
        let runner = runtime.panes();
        let on = Pane { id: pane.pane_id.clone(), window: pane.window_id.clone(), terminal: pane.terminal_id, hold: None };
        let prompt = match IdlePrompt::read(&runner, &on, &pane.tty, (preset, pid)).await {
            Ok(prompt) => prompt,
            Err(Held::ProcessUnreadable) => return unread(),
            Err(_) => return waiting(),
        };
        match self.service.store.claim_wake(wake) {
            Ok(true) => {},
            Ok(false) => return Some(Pass::Settled),
            Err(_) => return waiting(),
        }
        match prompt.submit(&text).await {
            Ok(true) => Some(self.settle(wake, Some(task), Delivery::Told, None)),
            Ok(false) => Some(self.settle(wake, Some(task), Delivery::NotTold, Some("Paste left in the engine agent's composer; not sent".into()))),
            Err(_) => Some(self.refuse_unreadable(wake, task)),
        }
    }
}

/// A verified empty composer of the live agent in this private pane.
pub(crate) struct IdlePrompt<'a> {
    runner: &'a dyn PaneRunner,
    pane: &'a Pane,
    tty: &'a str,
    agent: (&'static str, i32),
    rules: Registry,
}

impl<'a> IdlePrompt<'a> {
    /// `preset`'s agent at its empty prompt, or what is in the way. `pane`'s terminal is the run's, which its
    /// bracketed-paste follower is kept by.
    pub(crate) async fn of(preset: &str, runner: &'a dyn PaneRunner, pane: &'a Pane, tty: &'a str)
        -> Result<Self, Held> {
        let agent = in_front_on(runner, tty).await?.filter(|(front, _)| *front == preset).ok_or(Held::NotAnAgent)?;
        Self::read(runner, pane, tty, agent).await
    }

    async fn read(runner: &'a dyn PaneRunner, pane: &'a Pane, tty: &'a str, agent: (&'static str, i32))
        -> Result<Self, Held> {
        let rules = Registry::built_in();
        let screen = runner.screen(pane).await.map_err(|_| Held::ProcessUnreadable)?;
        let Some(background) = at_prompt(&rules, agent.0, &screen) else {
            return Err(match rules.classify_main(agent.0, &screen) {
                AgentActivity::Blocked => Held::Prompt,
                // Idle here is a main loop beside background agents.
                AgentActivity::Working | AgentActivity::Idle => Held::Busy,
                _ => Held::Unfamiliar,
            });
        };
        if !between(runner, agent.0, agent.1, background).await? { return Err(Held::TurnUnproven); }
        match composer::read(agent.0, &screen) {
            composer::Composer::Empty => {}
            composer::Composer::Unrecognized => return Err(Held::Unfamiliar),
            _ => return Err(Held::Draft),
        }
        match bracketed(runner, pane).await {
            Some(true) => Ok(Self { runner, pane, tty, agent, rules }),
            Some(false) => Err(Held::Unfamiliar),
            None => Err(Held::Unproven),
        }
    }

    pub(crate) async fn submit(self, text: &str) -> Result<bool, Held> {
        let (preset, pid) = self.agent;
        let pasted = self.runner.send_text(self.pane, &format!("\x1b[200~{text}\x1b[201~")).await;
        let expected = if preset == "cursor" {
            composer::drawn::Expected::default().then_cursor_paste(text)
        } else {
            composer::drawn::Expected::default().then_paste(text)
        };
        if pasted.is_ok() {
            for _ in 0..50 {
                tokio::time::sleep(Duration::from_millis(20)).await;
                let Ok(screen) = self.runner.screen(self.pane).await else { break };
                if expected.shown_by(&composer::read(preset, &screen)) {
                    if let Some(background) = at_prompt(&self.rules, preset, &screen)
                        && between(self.runner, preset, pid, background).await?
                        && in_front_on(self.runner, self.tty).await? == Some(self.agent) {
                        return Ok(self.runner.send_bytes(self.pane, b"\r").await.is_ok());
                    }
                    break;
                }
            }
        }
        Ok(false)
    }
}

/// The agent in front on the pane's terminal, and its pid: `foreground`, or in a test, what a fake runner has there.
async fn in_front_on(_runner: &dyn PaneRunner, tty: &str) -> Result<Option<(&'static str, i32)>, Held> {
    #[cfg(test)]
    if let Some(processes) = _runner.in_foreground(tty) {
        let program = |args: &str| args.split(' ').next().unwrap_or_default().to_owned();
        let listing: String = processes.iter()
            .map(|p| format!("{} {} S+ {}\n", p.pid, p.parent, program(&p.args))).collect();
        return Ok(super::in_front(&listing).and_then(|(pid, _)| {
            let args = &processes.iter().find(|p| p.pid == pid)?.args;
            Some((super::agent_of_process(&program(args), args)?, pid))
        }));
    }
    foreground(tty).await
}

/// Whether the engine pane's program asked for bracketed paste: tmux's own flag, or, on a tmux older than 3.7 which
/// renders that flag as nothing (Ubuntu 24.04's 3.4), what following the pane's output has seen (ov-1263).
async fn bracketed(runner: &dyn PaneRunner, pane: &Pane) -> Option<bool> {
    #[cfg(test)]
    let tmux_may_say = !crate::paste_mode::forced_old_tmux();
    #[cfg(not(test))]
    let tmux_may_say = true;
    if tmux_may_say {
        match runner.bracketed_paste(pane).await {
            Ok(Some(on)) => return Some(on),
            Ok(None) => {}
            Err(_) => return None,
        }
    }
    let modes = BRACKETING.lock().unwrap().iter().find(|(id, _)| *id == pane.terminal).map(|(_, m)| m.clone())?;
    let record = modes.record(&pane.id)?;
    let pid = runner.pid(pane).await.ok()?;
    record.bracketed(pid)
}

/// The agent's main loop at its prompt on `screen`, beside nothing but background shells, and the background work it
/// shows. A builder that ended its turn beside a shell it backgrounded takes a message as its next turn (ov-1583), as
/// the fleet's agents do (ov-795); background agents are work its turn still waits on.
fn at_prompt(rules: &Registry, preset: &str, screen: &str) -> Option<Background> {
    let background = rules.background_work(preset, screen);
    (rules.classify_main(preset, screen) == AgentActivity::Idle && background != Background::Agents).then_some(background)
}

// Claude's spinner can disappear before its turn does. Its live session registry wins over the screen: beside the
// `background` the screen shows, as `registry_turn::said_beside` reads it (`shell` is between turns beside shells).
async fn between(_runner: &dyn PaneRunner, preset: &str, pid: i32, background: Background) -> Result<bool, Held> {
    if preset != "claude" { return Ok(true); }
    #[cfg(test)]
    if let Some(over) = _runner.turn_over(pid) { return Ok(over); }
    Ok(super::registry_turn::said_beside_of(pid, background).await? == super::registry_turn::Said::Idle)
}

#[cfg(not(test))]
fn queue_program(_terminal: uuid::Uuid) -> Option<std::path::PathBuf> {
    farcooler_core::programs::find("codex")
}
#[cfg(test)]
static QUEUES: std::sync::Mutex<Vec<(uuid::Uuid, std::path::PathBuf)>> = std::sync::Mutex::new(Vec::new());
#[cfg(test)]
fn queue_program(terminal: uuid::Uuid) -> Option<std::path::PathBuf> {
    QUEUES.lock().unwrap().iter().find(|(id, _)| *id == terminal).map(|(_, p)| p.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use farcooler_protocol::v1::{self as pb, request, result};
    use crate::watch::answer_wake::tests::tmux_bracketing::{needs_a_fanout, tmux_tells_bracketing};
    use farcooler_tmux::TmuxServer;
    use uuid::Uuid;

    /// On a tmux older than 3.7, which can't say whether a pane asked for bracketed paste, the engine knows from what
    /// the pane's program wrote, followed from before the agent starts (ov-1263). Each run's follower is its own.
    #[tokio::test]
    async fn below_tmux_3_7_bracketed_paste_is_what_the_followed_program_asked_for() {
        use crate::pane_runner::fake::{Event, FakeRunner, Os};
        use crate::pane_runner::{Open, PaneRunner};
        let runner = FakeRunner::new();
        runner.as_tmux_below_3_7();
        // Asks for bracketed paste, or turns it off, when told to.
        runner.program("agent", || Box::new(|event, os: &mut Os<'_>| match event {
            Event::Start => os.read(),
            Event::Input(line) => {
                os.say(if line.starts_with(b"on") { "\x1b[?2004h" } else { "\x1b[?2004l" });
                os.read();
            }
            _ => {}
        }));
        let dir = farcooler_core::scratch::dir("engine-bracketing");
        let open = |terminal| Open { worktree: terminal, terminal, title: "engine", dir: &dir, command: "agent", held: false };
        let (on, off) = (Uuid::now_v7(), Uuid::now_v7());
        let (on_pane, off_pane) = (runner.open(open(on)).await.unwrap(), runner.open(open(off)).await.unwrap());
        assert_eq!(runner.bracketed_paste(&on_pane).await.unwrap(), None, "the fake is a tmux that can't say");
        follow_bracketing(on, &runner, &on_pane).await;
        follow_bracketing(off, &runner, &off_pane).await;
        runner.send_text(&on_pane, "on\r").await.unwrap();
        runner.send_text(&off_pane, "off\r").await.unwrap();
        let mut seen = (None, None);
        for _ in 0..500 {
            seen = (bracketed(&runner, &on_pane).await, bracketed(&runner, &off_pane).await);
            if seen == (Some(true), Some(false)) { break; }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        forget_run(on);
        forget_run(off);
        assert_eq!(seen, (Some(true), Some(false)));
    }

    /// `follow_bracketing` on a real tmux, which below 3.7 needs a built `farcoolerd`.
    async fn follow_on_tmux(terminal: Uuid, runner: &dyn PaneRunner, on: &Pane) {
        if !tmux_tells_bracketing() { needs_a_fanout(); }
        follow_bracketing(terminal, runner, on).await;
    }

    struct Scratch(TmuxServer);
    impl Drop for Scratch {
        fn drop(&mut self) { farcooler_tmux::reap_server(self.0.socket()); }
    }

    /// A real, private engine-style server, not a terminal registered in Service. The scratch
    /// agent draws Claude's composer and records submitted text, without starting a paid agent.
    async fn scratch(dir: &std::path::Path, agent: &str) -> (Scratch, farcooler_core::inventory::TaggedPane) {
        let program = dir.join(agent);
        std::fs::copy(farcooler_core::programs::find("perl").unwrap(), &program).unwrap();
        // Optional native hook endpoint: the same working TUI keeps drawing while its tool hooks
        // receive context. No paid agent, and no terminal keys needed to read a message.
        let script = include_str!("stand_in.pl").replace("while (1) {", r#"while (1) {
    if (-S 'engine-hook.sock') {
        require IO::Socket::UNIX;
        require JSON::PP;
        my $s = IO::Socket::UNIX->new(Type => Socket::SOCK_STREAM(), Peer => 'engine-hook.sock') or die;
        print $s JSON::PP::encode_json({agent=>'claude',event=>'PreToolUse',takes=>['additional_context'],payload=>{}}) . "\n";
        my $reply = <$s>;
        close $s;
        my $out = JSON::PP::decode_json($reply);
        logit('CONTEXT ' . $out->{additional_context}) if $out->{additional_context};
    }
"#);
        std::fs::write(dir.join("agent.pl"), script).unwrap();
        let mode = if agent == "codex" { "working" } else { "idle" };
        std::fs::write(dir.join("control"), mode).unwrap();
        let rollout = dir.join(".codex/sessions/2026/11/14/rollout-engine.jsonl");
        std::fs::create_dir_all(rollout.parent().unwrap()).unwrap();
        std::fs::write(&rollout, "{\"type\":\"session_meta\",\"payload\":{\"id\":\"01a117d0-fd5c-7fe3-8f0f-5f2afdf7906d\",\"source\":\"cli\"}}\n").unwrap();
        let tmux = TmuxServer::in_dir(&format!("engine-message-{}", Uuid::now_v7()), Uuid::now_v7(), dir);
        std::fs::create_dir_all(dir.join("config")).unwrap();
        let command = format!("exec env STAND_IN_HOLD={} CLAUDE_CONFIG_DIR={} {} {} {agent} {} {}",
            crate::service::shell_quote(&rollout.to_string_lossy()),
            crate::service::shell_quote(&dir.join("config").to_string_lossy()),
            crate::service::shell_quote(&program.to_string_lossy()),
            crate::service::shell_quote(&dir.join("agent.pl").to_string_lossy()),
            crate::service::shell_quote(&dir.join("control").to_string_lossy()),
            crate::service::shell_quote(&dir.join("log").to_string_lossy()));
        let terminal = Uuid::now_v7();
        tmux.create_terminal_window(terminal, terminal, "scratch engine", &dir.to_string_lossy(), &command).await.unwrap();
        let pane = tmux.list_tagged_panes().await.unwrap().remove(0);
        for _ in 0..300 {
            if std::fs::read_to_string(dir.join("log")).unwrap_or_default().contains(&format!("MODE {mode}")) {
                return (Scratch(tmux), pane);
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("scratch agent never drew its box");
    }

    /// What the engine does before it lets its agent start: follow the pane for bracketed paste, which a tmux older
    /// than 3.7 can't report (ov-1263). The scratch agent is already running, so it then sets bracketing again, as
    /// `settle_stand_in` has a stand-in do, and the follower sees it.
    async fn bracketing_followed(dir: &std::path::Path, workspace: &str, item: &str) {
        let (runtime, pane) = crate::watch_view::lookup(workspace, item).unwrap();
        let runner = runtime.panes();
        let on = Pane { id: pane.pane_id.clone(), window: pane.window_id.clone(), terminal: pane.terminal_id, hold: None };
        follow_on_tmux(pane.terminal_id, &runner, &on).await;
        for mode in ["working", "idle"] {
            let shown = || std::fs::read_to_string(dir.join("log")).unwrap_or_default().matches(&format!("MODE {mode}\n")).count();
            let before = shown();
            std::fs::write(dir.join("control"), mode).unwrap();
            for _ in 0..300 {
                if shown() > before { break; }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            assert!(shown() > before, "scratch agent never redrew as {mode}");
        }
    }

    /// What a native turn asks before it types into its agent (`native_messages`): the preset's agent, in front on its
    /// tty and idle at an empty prompt that takes bracketed paste, is found, and takes a message there. Another
    /// preset's is not found.
    #[tokio::test]
    async fn an_idle_agent_in_front_on_its_tty_is_found_and_takes_a_message() {
        let dir = tempfile::tempdir().unwrap();
        let (server, pane) = scratch(dir.path(), "claude").await;
        let runner = crate::runtime::panes_on(server.0.clone());
        let on = Pane { id: pane.pane_id.clone(), window: pane.window_id.clone(), terminal: pane.terminal_id, hold: None };
        // As the engine does before its agent starts, for a tmux that can't report bracketed paste; the agent then
        // draws its prompt again, asking for it.
        follow_on_tmux(pane.terminal_id, &runner, &on).await;
        for mode in ["working", "idle"] {
            std::fs::write(dir.path().join("control"), mode).unwrap();
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        assert!(IdlePrompt::of("codex", &runner, &on, &pane.tty).await.is_err(), "claude is in front, not codex");
        let mut prompt = None;
        for _ in 0..300 {
            prompt = IdlePrompt::of("claude", &runner, &on, &pane.tty).await.ok();
            if prompt.is_some() { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let prompt = prompt.expect("the idle claude in front on its tty is found");
        assert!(prompt.submit("found through of").await.unwrap());
        let submitted = || std::fs::read_to_string(dir.path().join("log")).unwrap_or_default()
            .lines().any(|l| l.starts_with("SUBMIT ") && l.contains("found through of"));
        for _ in 0..300 {
            if submitted() { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        forget_run(pane.terminal_id);
        assert!(submitted(), "{}", std::fs::read_to_string(dir.path().join("log")).unwrap_or_default());
    }

    async fn send(watcher: &Watcher, task: &Task, text: &str) -> pb::MessageSent {
        let answer = watcher.message_send(pb::Request {
            method: "message.send".into(),
            payload: Some(request::Payload::MessageSend(pb::MessageSend {
                to: task.key.clone(), text: text.into(), actor: "manager".into(),
                workspace_id: task.workspace_id.as_bytes().to_vec().into(), ..Default::default()
            })), ..Default::default()
        }, crate::people::Person::Owner).await.unwrap();
        let result::Value::MessageSent(sent) = answer else { panic!("not a sent message") };
        sent
    }

    async fn delivered(watcher: &Watcher, dir: &std::path::Path, text: &str) {
        for _ in 0..300 {
            watcher.pump_wakes().await;
            if std::fs::read_to_string(dir.join("log")).unwrap_or_default()
                .lines().any(|l| l.starts_with("SUBMIT ") && l.contains(text)) { return; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("message never submitted: {}", std::fs::read_to_string(dir.join("log")).unwrap_or_default());
    }

    #[tokio::test]
    async fn working_claude_receives_message_and_acceptance_through_native_hooks() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
        let (dir, svc, repo) = crate::test_support::fixture().await;
        let ws = svc.store.ensure_main_workspace(repo).unwrap().id;
        let task = svc.store.create_task(ws, "working engine", Actor::Manager).unwrap();
        let watcher = Watcher::new(svc.clone());
        let (server, pane) = scratch(dir.path(), "claude").await;
        let _listed = crate::watch_view::publish(&ws.to_string(), &task.key, server.0.clone(), pane.clone());
        std::fs::write(dir.path().join("control"), "working").unwrap();
        for _ in 0..300 {
            if std::fs::read_to_string(dir.path().join("log")).unwrap().contains("MODE working") { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        send(&watcher, &task, "Rebase while you work").await;
        watcher.pump_wakes().await;
        assert_eq!(svc.store.pending_message_wakes().unwrap().len(), 1, "held until a hook takes it");
        // Older hooks cannot print context; subagents must not consume the main agent's queue.
        let mut hook: farcooler_agent_hooks::wire::HookLine = serde_json::from_value(serde_json::json!({
            "agent": "claude", "event": "PreToolUse", "payload": {}, "takes": []
        })).unwrap();
        let mut output = Vec::new();
        assert!(!context_reply(pane.terminal_id, &hook, &mut output).await);
        hook.takes.push("additional_context".into());
        hook.payload = serde_json::json!({"agent_id": "child"});
        assert!(!context_reply(pane.terminal_id, &hook, &mut output).await);
        hook.payload = serde_json::json!({});
        assert!(!context_reply(Uuid::now_v7(), &hook, &mut output).await);
        let pumping = watcher.wake_pump.lock().await;
        assert!(!context_reply(pane.terminal_id, &hook, &mut output).await, "a busy pump leaves context queued");
        drop(pumping);
        assert!(output.is_empty());
        let listener = tokio::net::UnixListener::bind(dir.path().join("engine-hook.sock")).unwrap();
        let host = tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let mut stream = tokio::io::BufReader::new(stream);
                let mut raw = String::new();
                stream.read_line(&mut raw).await.unwrap();
                let line = serde_json::from_str(&raw).unwrap();
                if !context_reply(pane.terminal_id, &line, stream.get_mut()).await {
                    stream.get_mut().write_all(b"{}\n").await.unwrap();
                }
            }
        });
        for text in ["Rebase while you work", "Acceptance changed on"] {
            if text.starts_with("Acceptance") {
                crate::task_ops::update(&svc, &watcher, &pb::TaskUpdate {
                    task_id: task.id.as_bytes().to_vec().into(), expected_version: task.resource_version,
                    title: task.title.clone(), intent: task.intent.clone(), actor: "manager".into(),
                    acceptance: vec![pb::TaskAcceptanceItem { text: "Changed mid-turn".into(), ..Default::default() }],
                    ..Default::default()
                }).unwrap();
            }
            for _ in 0..300 {
                watcher.pump_wakes().await;
                if std::fs::read_to_string(dir.path().join("log")).unwrap().lines()
                    .any(|line| line.starts_with("CONTEXT ") && line.contains(text)) { break; }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
            assert_eq!(log.lines().filter(|l| l.starts_with("CONTEXT ") && l.contains(text)).count(), 1, "{log}");
            assert_eq!(std::fs::read_to_string(dir.path().join("control")).unwrap(), "working");
            assert!(!log.contains("PASTE") && !log.contains("ENTER") && !log.contains("ANSWERED"), "{log}");
            assert!(svc.store.pending_message_wakes().unwrap().is_empty());
        }
        std::fs::remove_file(dir.path().join("engine-hook.sock")).unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        send(&watcher, &task, "Uncertain hook handoff").await;
        watcher.pump_wakes().await;
        let (mut write, read) = tokio::io::duplex(64);
        drop(read);
        assert!(context_reply(pane.terminal_id, &hook, &mut write).await);
        assert!(svc.store.pending_message_wakes().unwrap().is_empty());
        assert!(svc.store.notes_for(task.id, None).unwrap().iter().any(|n| n.body.contains("Couldn't confirm")));
        assert!(!context_reply(pane.terminal_id, &hook, &mut Vec::new()).await, "an uncertain handoff is never retried");
        send(&watcher, &task, "Only this run").await;
        watcher.pump_wakes().await;
        drop(_listed);
        let mut output = Vec::new();
        assert!(!context_reply(pane.terminal_id, &hook, &mut output).await, "ending a run removes its context queue");
        let replacement = farcooler_core::inventory::TaggedPane { terminal_id: Uuid::now_v7(), ..pane };
        let _next = crate::watch_view::publish(&ws.to_string(), &task.key, server.0.clone(), replacement);
        watcher.pump_wakes().await;
        assert!(svc.store.pending_message_wakes().unwrap().is_empty());
        assert!(!std::fs::read_to_string(dir.path().join("log")).unwrap().contains("Only this run"));
        host.abort();
        let _ = host.await;
    }

    #[tokio::test]
    async fn engine_message_reaches_a_scratch_agent_and_acceptance_revision_notifies_it() {
        for grouped in [false, true] {
            let (dir, svc, repo) = crate::test_support::fixture().await;
            let ws = svc.store.ensure_main_workspace(repo).unwrap().id;
            let primary = svc.store.create_task(ws, "primary ticket", Actor::Manager).unwrap();
            let task = svc.store.create_task(ws, "engine message", Actor::Manager).unwrap();
            let effect: farcooler_workflow::Effect = serde_json::from_value(serde_json::json!({
                "id": "e", "item": if grouped { &primary.key } else { &task.key }, "run": "r",
                "epoch": 0, "fence": 1, "resource": "tree", "definition_pin": "d", "policy_pin": "p",
                "candidate": null, "kind": { "Execute": "Build" },
                "with": if grouped { vec![task.key.clone()] } else { vec![] },
                "operation": { "adapter_version": "a", "arguments": [], "environment": {} }, "created_ms": 0
            })).unwrap();
            let watcher = Watcher::new(svc.clone());
            let (server, pane) = scratch(dir.path(), "claude").await;
            assert!(svc.store.get_terminal(pane.terminal_id).is_err(), "engine PTY isn't a legacy terminal");
            let listed = crate::watch_view::publish_effect(&ws.to_string(), &effect, server.0.clone(), pane.clone());
            bracketing_followed(dir.path(), &ws.to_string(), &effect.item).await;
            for key in std::iter::once(&effect.item).chain(&effect.with) {
                assert_eq!(crate::watch_view::lookup(&ws.to_string(), key).unwrap().1.terminal_id, pane.terminal_id);
            }
            send(&watcher, &task, "Rebase before finishing").await;
            delivered(&watcher, dir.path(), "[from the orchestrator] Rebase before finishing").await;
            let update = pb::TaskUpdate {
                task_id: task.id.as_bytes().to_vec().into(), expected_version: task.resource_version,
                title: task.title.clone(), intent: task.intent.clone(), actor: "manager".into(),
                acceptance: vec![pb::TaskAcceptanceItem { text: "New requirement".into(), ..Default::default() }],
                ..Default::default()
            };
            let revised = crate::task_ops::update(&svc, &watcher, &update).unwrap();
            delivered(&watcher, dir.path(), &format!("[Far Cooler] Acceptance changed on {}.", task.key)).await;
            assert!(svc.store.pending_message_wakes().unwrap().is_empty());
            let before = svc.store.notes_for(task.id, None).unwrap().len();
            let unchanged = pb::TaskUpdate { expected_version: revised.resource_version,
                acceptance: revised.acceptance.clone(), ..update.clone() };
            crate::task_ops::update(&svc, &watcher, &unchanged).unwrap();
            assert_eq!(svc.store.notes_for(task.id, None).unwrap().len(), before, "no notice for unchanged acceptance");
            assert!(crate::task_ops::update(&svc, &watcher, &update).is_err(), "stale write fails");
            assert_eq!(svc.store.notes_for(task.id, None).unwrap().len(), before, "no notice for rejected update");
            // A queued message cannot jump to a replacement run of this ticket.
            drop(listed);
            for key in std::iter::once(&effect.item).chain(&effect.with) {
                assert!(crate::watch_view::lookup(&ws.to_string(), key).is_none(), "{key} outlived its run");
            }
            let note = svc.store.send_manual_message(task.id, Actor::Manager, "old run only", Some(pane.terminal_id), serde_json::json!({})).unwrap();
            let replacement = farcooler_core::inventory::TaggedPane { terminal_id: Uuid::now_v7(), ..pane };
            let _next = crate::watch_view::publish(&ws.to_string(), &task.key, server.0.clone(), replacement);
            watcher.pump_wakes().await;
            assert!(!svc.store.pending_message_wakes().unwrap().iter().any(|w| w.note == note.id));
            assert!(!std::fs::read_to_string(dir.path().join("log")).unwrap().contains("old run only"));
        }
    }

    #[tokio::test]
    async fn engine_message_queues_to_a_working_codex_without_touching_its_pane() {
        use std::os::unix::fs::PermissionsExt;
        for status in [0, 1] {
            let (dir, svc, repo) = crate::test_support::fixture().await;
            let ws = svc.store.ensure_main_workspace(repo).unwrap().id;
            let task = svc.store.create_task(ws, "busy engine", Actor::Manager).unwrap();
            let watcher = Watcher::new(svc.clone());
            let (server, pane) = scratch(dir.path(), "codex").await;
            let _listed = crate::watch_view::publish(&ws.to_string(), &task.key, server.0.clone(), pane.clone());
            let program = dir.path().join("queue.sh");
            let log = dir.path().join("queue.log");
            std::fs::write(&program, format!("#!/bin/sh\nprintf '%s\\n' \"$CODEX_HOME|$*\" >> '{}'\nexit {status}\n", log.display())).unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            QUEUES.lock().unwrap().push((pane.terminal_id, program));
            send(&watcher, &task, "The acceptance changed while you worked").await;
            for _ in 0..300 {
                watcher.pump_wakes().await;
                if svc.store.pending_message_wakes().unwrap().is_empty() { break; }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            assert!(svc.store.pending_message_wakes().unwrap().is_empty());
            let ran = std::fs::read_to_string(&log).unwrap();
            assert_eq!(ran.lines().count(), 1, "an uncertain handoff is never retried");
            assert!(ran.contains("queue --thread 01a117d0-fd5c-7fe3-8f0f-5f2afdf7906d --message=[from the orchestrator] The acceptance changed while you worked"), "{ran}");
            assert!(ran.starts_with(&dir.path().canonicalize().unwrap().join(".codex").to_string_lossy().to_string()));
            let screen_log = std::fs::read_to_string(dir.path().join("log")).unwrap();
            assert!(!screen_log.contains("PASTE") && !screen_log.contains("ENTER"), "{screen_log}");
            let notes = svc.store.notes_for(task.id, None).unwrap();
            assert_eq!(notes.iter().any(|n| n.body.contains("Couldn't confirm")), status != 0);
            watcher.pump_wakes().await;
            assert_eq!(std::fs::read_to_string(log).unwrap(), ran);
            QUEUES.lock().unwrap().retain(|(id, _)| *id != pane.terminal_id);
        }
    }


    #[tokio::test]
    async fn engine_message_waits_behind_a_draft_and_does_not_answer_a_dialog() {
        for mode in ["draft:keep my draft", "menu-on-paste"] {
            let (dir, svc, repo) = crate::test_support::fixture().await;
            let ws = svc.store.ensure_main_workspace(repo).unwrap().id;
            let task = svc.store.create_task(ws, "guarded engine", Actor::Manager).unwrap();
            let watcher = Watcher::new(svc.clone());
            let (server, pane) = scratch(dir.path(), "claude").await;
            let _listed = crate::watch_view::publish(&ws.to_string(), &task.key, server.0.clone(), pane);
            bracketing_followed(dir.path(), &ws.to_string(), &task.key).await;
            std::fs::write(dir.path().join("control"), mode).unwrap();
            for _ in 0..300 {
                if std::fs::read_to_string(dir.path().join("log")).unwrap().contains(&format!("MODE {mode}")) { break; }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            send(&watcher, &task, "A guarded message").await;
            for _ in 0..20 {
                watcher.pump_wakes().await;
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
            assert!(!log.contains("ENTER") && !log.contains("ANSWERED"), "{log}");
            if mode.starts_with("draft:") {
                assert!(!log.contains("PASTE"), "{log}");
                assert_eq!(svc.store.pending_message_wakes().unwrap().len(), 1);
                // Becoming idle doesn't erase a person's draft. Simulate the person clearing it first.
                std::fs::write(dir.path().join("control"), "working-cleared").unwrap();
                for _ in 0..300 {
                    if std::fs::read_to_string(dir.path().join("log")).unwrap().contains("MODE working-cleared") { break; }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                std::fs::write(dir.path().join("control"), "idle").unwrap();
                delivered(&watcher, dir.path(), "A guarded message").await;
            } else {
                assert!(log.contains("PASTE"), "the dialog appeared after the paste: {log}");
                assert!(svc.store.pending_message_wakes().unwrap().is_empty());
            }
        }
    }

}
