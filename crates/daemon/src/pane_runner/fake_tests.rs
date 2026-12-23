//! What the contract suite can't say of the fake, since tmux has no such thing: work a program hands off
//! ([`Os::away`]), a program written as one function ([`script`]), and a step's hold at its real socket.
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use uuid::Uuid;

use super::script::{ends_after, program};
use super::{Event, FakeRunner, Os};
use crate::native_hold::{self, Answer};
use crate::pane_runner::{Open, Pane, PaneRunner, ProcessState, hold_socket};

fn open<'a>(dir: &'a Path, terminal: Uuid, command: &'a str) -> Open<'a> {
    Open { worktree: terminal, terminal, title: "fake", dir, command, held: true }
}

async fn shows(runner: &FakeRunner, pane: &Pane, words: &str) {
    for _ in 0..1000 {
        if runner.screen(pane).await.unwrap().contains(words) { return; }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("never {words:?}: {}", runner.screen(pane).await.unwrap());
}

#[tokio::test]
async fn a_program_goes_on_while_its_job_blocks_and_is_told_when_it_is_done() {
    let dir = farcooler_core::scratch::dir("fake-away");
    let runner = FakeRunner::new();
    let (release, wait) = std::sync::mpsc::channel::<()>();
    let wait = Arc::new(std::sync::Mutex::new(wait));
    runner.program("agent", move || {
        let wait = wait.clone();
        Box::new(move |event, os: &mut Os<'_>| match event {
            Event::Start => {
                let wait = wait.clone();
                os.away(move || { let _ = wait.lock().unwrap().recv(); });
                os.say("sent\n");
            }
            Event::Done => os.say("done\n"),
            _ => {}
        })
    });
    let pane = runner.open(open(&dir, Uuid::now_v7(), "agent")).await.unwrap();
    // The job holds nothing the runner needs: it can be looked at while the job waits.
    let screen = runner.screen(&pane).await.unwrap();
    assert!(screen.contains("sent") && !screen.contains("done"), "{screen}");
    release.send(()).unwrap();
    shows(&runner, &pane, "done").await;
}

#[tokio::test(start_paused = true)]
async fn a_script_reads_waits_and_exits_in_order() {
    let dir = farcooler_core::scratch::dir("fake-script");
    let runner = FakeRunner::new();
    runner.program("agent", || program(|script| async move {
        let line = String::from_utf8(script.line().await).unwrap();
        script.act(move |os| os.say(&format!("read {line}"))).await;
        script.sleep(Duration::from_secs(5)).await;
        script.act(|os| os.say("slept\n")).await;
        3
    }));
    let pane = runner.open(open(&dir, Uuid::now_v7(), "agent")).await.unwrap();
    runner.send_text(&pane, "go\n").await.unwrap();
    tokio::time::sleep(Duration::from_millis(4_900)).await;
    let screen = runner.screen(&pane).await.unwrap();
    assert!(screen.contains("read go") && !screen.contains("slept"), "{screen}");
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(runner.screen(&pane).await.unwrap().contains("slept"));
    assert_eq!(runner.panes().await.unwrap()[0].dead_status, Some(3));
}

#[tokio::test]
async fn a_script_that_panics_says_why_and_fails() {
    let dir = farcooler_core::scratch::dir("fake-script-panics");
    let runner = FakeRunner::new();
    runner.program("agent", || program(|script| async move {
        script.act(|_| ()).await;
        panic!("no such file")
    }));
    let pane = runner.open(open(&dir, Uuid::now_v7(), "agent")).await.unwrap();
    // A dead pane moves up a line to say so, so this is off its screen.
    let history = runner.history(&pane, 100).await.unwrap();
    assert!(history.contains("the script panicked: no such file"), "{history:?}");
    assert_eq!(runner.panes().await.unwrap()[0].dead_status, Some(1));
}

#[tokio::test(start_paused = true)]
async fn a_program_that_takes_a_moment_to_end_outlives_its_signal_by_that() {
    let dir = farcooler_core::scratch::dir("fake-ends-after");
    let runner = FakeRunner::new();
    runner.program("agent", || ends_after(Duration::from_millis(50), idle()));
    let pane = runner.open(open(&dir, Uuid::now_v7(), "agent")).await.unwrap();
    let agent = runner.group(&pane).await.unwrap();
    runner.kill(agent, libc::SIGTERM);
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert_eq!(runner.state_of(agent), ProcessState::Running);
    // A second signal doesn't put it off.
    runner.kill(agent, libc::SIGHUP);
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!(runner.state_of(agent), ProcessState::Gone);
}

// ---- A step's hold at its socket. Each test asks it as the daemon does. ----

const SOON: Duration = Duration::from_secs(10);

struct Step { dir: farcooler_core::scratch::Scratch, runner: Arc<FakeRunner>, pane: Pane, agent: i32 }

impl Step {
    async fn of(make: fn() -> super::Program) -> Self {
        let dir = farcooler_core::scratch::short("fs");
        let terminal = Uuid::now_v7();
        let runner = FakeRunner::for_step(dir.to_path_buf(), terminal);
        runner.program("agent", make);
        let pane = runner.open(open(dir.path(), terminal, "agent")).await.unwrap();
        assert_eq!(pane.hold.as_deref(), Some(&*hold_socket(dir.path(), terminal)));
        let agent = runner.group(&pane).await.unwrap();
        Self { dir, runner, pane, agent }
    }
    fn socket(&self) -> &Path { self.pane.hold.as_deref().unwrap() }
    async fn ask(&self, word: &'static str) -> Answer { native_hold::ask(self.socket(), word, SOON).await }
    async fn is(&self, pid: i32, state: ProcessState) {
        for _ in 0..1000 {
            if self.runner.state_of(pid) == state { return; }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("{pid} never {state:?}");
    }
    async fn ended(&self) {
        for _ in 0..1000 {
            if !self.socket().exists() { return; }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("the hold never ended");
    }
}
fn said(word: &str) -> Answer { Answer::Said(word.into()) }
fn idle() -> super::Program { Box::new(|_, _| {}) }
/// Exits 4 when its line comes, leaving a process outside its group that ignores SIGTERM for longer than any test.
fn leaves_a_stray() -> super::Program {
    program(|script| async move {
        script.line().await;
        script.act(|os| os.spawn_session("stray 1", idle())).await;
        4
    })
}

#[tokio::test]
async fn a_steps_hold_answers_and_its_pane_carries_the_steps_tags() {
    let step = Step::of(idle).await;
    assert_eq!(step.ask("ready").await, said("ready"));
    assert_eq!(native_hold::group(step.socket()).unwrap(), Some(step.agent));
    assert!(matches!(native_hold::status(step.socket()).await, Some(native_hold::HoldStatus::Running)));
    assert_eq!(step.ask("release").await, said("running"));
    assert_eq!(step.ask("nonsense").await, said("unknown"));
    let row = step.runner.panes().await.unwrap().remove(0);
    assert_eq!((row.daemon_id, row.terminal_id), (step.pane.terminal, step.pane.terminal));
    assert!(step.agent > 4_194_304, "a pid the kernel could give: {}", step.agent);
}

#[tokio::test]
async fn a_gate_stops_and_continues_the_agent_through_its_hold() {
    let step = Step::of(idle).await;
    assert_eq!(step.ask("stopped").await, said("unsettled"));
    assert_eq!(step.ask("stop").await, said("stopped"));
    assert_eq!(step.runner.state_of(step.agent), ProcessState::Stopped);
    assert_eq!(step.ask("stopped").await, said("stopped"));
    assert_eq!(step.ask("cont").await, said("continued"));
    assert_eq!(step.runner.state_of(step.agent), ProcessState::Running);
}

#[tokio::test]
async fn a_pause_nobody_confirms_is_undone_unless_a_gate_had_stopped_the_agent() {
    let step = Step::of(idle).await;
    let abandon = || {
        let mut caller = std::os::unix::net::UnixStream::connect(step.socket()).unwrap();
        caller.write_all(b"pause\n").unwrap();
        let mut reply = [0; 8];
        caller.read_exact(&mut reply).unwrap();
        assert_eq!(&reply, b"stopped\n");
    };
    abandon();
    step.is(step.agent, ProcessState::Running).await;
    assert_eq!(native_hold::pause(step.socket(), SOON).await, said("stopped"));
    // The hold reads the confirmation before it takes another request.
    assert_eq!(step.ask("ready").await, said("ready"));
    assert_eq!(step.runner.state_of(step.agent), ProcessState::Stopped);
    step.ask("cont").await;
    step.ask("stop").await;
    abandon();
    assert_eq!(step.ask("ready").await, said("ready"));
    assert_eq!(step.runner.state_of(step.agent), ProcessState::Stopped, "the gate's stop stands");
}

#[tokio::test]
async fn an_ended_agent_leaves_no_exit_and_one_that_exits_leaves_its_own() {
    let step = Step::of(idle).await;
    assert_eq!(step.ask("end").await, said("ended"));
    assert!(!step.socket().exists(), "the socket is gone before the answer");
    assert_eq!(native_hold::settled_exit(step.socket()), None, "the agent was ended, so it has no exit of its own");
    assert_eq!(step.ask("ready").await, Answer::Gone);

    let step = Step::of(|| program(|script| async move { script.line().await; 4 })).await;
    step.runner.send_text(&step.pane, "\n").await.unwrap();
    step.ended().await;
    assert_eq!(native_hold::settled_exit(step.socket()), Some(4));
}

#[tokio::test]
async fn what_an_agent_leaves_keeps_its_hold_until_it_is_released() {
    let step = Step::of(leaves_a_stray).await;
    step.runner.send_text(&step.pane, "\n").await.unwrap();
    step.is(step.agent, ProcessState::Gone).await;
    let Some(native_hold::HoldStatus::Exited { code, natural, group_empty, leftovers, .. }) = native_hold::status(step.socket()).await
        else { panic!("the agent has exited") };
    assert_eq!((code, natural, group_empty, leftovers.len()), (4, true, true, 1));
    assert!(native_hold::leftover_reason(&leftovers).unwrap().contains("stray 1"));
    assert_eq!(step.ask("end-now").await, said("unsettled"));
    assert_eq!(step.ask("release").await, said("released"));
    step.ended().await;
}

/// A daemon that dies takes its runtime with it, and nobody looks at the agent: it goes on, as a process does.
#[test]
fn a_steps_agent_goes_on_after_the_daemon_that_started_it() {
    let runtime = || tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let daemon = runtime();
    let step = daemon.block_on(Step::of(|| program(|script| async move {
        script.sleep(Duration::from_millis(50)).await;
        let file = script.act(|os| os.dir()).await.join("went-on");
        std::fs::write(file, "").unwrap();
        script.sleep(Duration::from_secs(600)).await;
        0
    })));
    daemon.shutdown_background();
    let file = step.dir.path().join("went-on");
    for _ in 0..1000 { if file.exists() { break; } std::thread::sleep(Duration::from_millis(5)); }
    assert!(file.exists());
    assert_eq!(runtime().block_on(step.ask("end")), said("ended"));
}
