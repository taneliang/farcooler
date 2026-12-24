//! ov-2127: a review whose agent ended its turn beside a command it left running. Whole review steps on the fake runner,
//! with tokio's clock moved on by hand while the reviewer sits at its prompt; and the rules on their own, on a made-up
//! clock.
use super::*;
use super::super::landing::gate_tests::{held_review, three_gates};
use super::super::coding::scripted_agent::{Agent, step};
use crate::pane_runner::fake::{Event, Os};
use serde_json::json;

const MINUTE: Duration = Duration::from_secs(60);
const COMMAND: &str = "cargo test -p farcooler-daemon --lib";

/// One command, which has used `cpu`.
fn beside(cpu: Duration) -> Beside {
    Beside { commands: vec![Command { pid: 1, cpu, args: COMMAND.into() }], orphans: Duration::ZERO }
}

/// A command that has done nothing is given exactly ten minutes from when its reviewer was asked.
#[test]
fn a_command_that_does_nothing_is_given_ten_minutes_from_the_ask() {
    let mut left = LeftRunning::default();
    assert!(left.due(MINUTE, Duration::ZERO));
    assert!(!left.see(MINUTE, Some(&beside(MINUTE))));
    let asked = 5 * MINUTE;
    left.was_asked();
    for at in (0..20).map(|n| asked + n * READ_EVERY) {
        assert!(left.due(at, Duration::ZERO));
        assert!(!left.see(at, Some(&beside(MINUTE))), "stopped {:?} after the ask", at - asked);
        assert!(!left.due(at + READ_EVERY / 2, Duration::ZERO), "read more often than every 30 seconds");
    }
    assert!(left.see(asked + NOTHING_FOR, Some(&beside(MINUTE))));
}

/// Work, an orphan's included, a word from the agent and a read that failed each start the ten minutes again.
#[test]
fn work_a_hook_or_an_unread_process_table_starts_the_time_again() {
    let still = beside(MINUTE);
    for what in ["work", "orphan", "hook", "unread"] {
        let mut left = LeftRunning::default();
        assert!(!left.see(Duration::ZERO, Some(&still)));
        let (at, end) = (9 * MINUTE, NOTHING_FOR);
        let mut now = still.clone();
        match what {
            "work" => { now.commands[0].cpu += MINUTE; assert!(!left.see(at, Some(&now))); }
            "orphan" => { now.orphans += MINUTE; assert!(!left.see(at, Some(&now))); }
            "hook" => { assert!(left.due(at, at)); assert!(!left.see(at, Some(&now))); }
            _ => { assert!(!left.see(at, None)); assert!(!left.see(at + READ_EVERY, Some(&now))); }
        }
        assert!(!left.see(end, Some(&now)), "{what}");
        assert!(left.see(at + READ_EVERY + NOTHING_FOR, Some(&now)), "{what}");
    }
}

#[test]
fn what_an_agent_left_is_everything_under_its_hold_but_itself() {
    let table = "  1  0 9:00.00 /sbin/init\n 10  1 0:01.00 farcoolerd --native-hold s -- sh\n 11 10 1:00.00 claude --model x\n \
        12 11 0:00.50 /bin/bash -c eval 'cargo test'\n 13 12 00:02:00 cargo test\n 14 10 0:00.00 orphan  one\n 20  1 5:00.00 cargo test\n";
    let (hold, mut found) = commands_beside(table, 11).unwrap();
    assert_eq!(hold, 10);
    found.sort_by_key(|c| c.pid);
    assert_eq!(found.iter().map(|c| (c.pid, c.cpu.as_millis(), c.args.as_str())).collect::<Vec<_>>(),
        [(12, 500, "/bin/bash -c eval 'cargo test'"), (13, 120_000, "cargo test"), (14, 0, "orphan  one")]);
    assert_eq!(commands_beside(table, 99), None);
    assert_eq!(commands_beside(table, 10), None, "never everything under init");
    let said = reason(&found);
    assert!(said.ends_with("Still running under it: cargo test (PID 13), orphan  one (PID 14)."), "{said}");
}

/// Work done by children that have exited is counted, for a command and for the hold, on real processes: `ps` gives each
/// process only its own time, so a loop over short tests looked idle and was stopped.
#[tokio::test]
async fn work_done_by_children_that_have_exited_is_counted() {
    use tokio::io::{AsyncBufReadExt, BufReader};
    const WORK: &str = "(i=0; while [ $i -lt 200000 ]; do i=$((i+1)); done)";
    // The outer shell stands for the hold, `sleep` for the agent and the inner shell for its command. All end with stdin.
    let script = format!("sleep 60 >/dev/null & echo $!; {WORK}; sh -c '{WORK}; echo done; read end; :'; kill $!");
    let mut hold = tokio::process::Command::new("sh").args(["-c", &script])
        .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn().unwrap();
    let mut lines = BufReader::new(hold.stdout.take().unwrap()).lines();
    let leader: i32 = lines.next_line().await.unwrap().unwrap().parse().unwrap();
    assert_eq!(lines.next_line().await.unwrap().unwrap(), "done");
    let found = beside_leader(leader).await.expect("the processes are read");
    drop(hold.stdin.take());
    hold.wait().await.unwrap();
    let [command] = &found.commands[..] else { panic!("{found:?}") };
    let least = Duration::from_millis(50);
    assert!(command.cpu >= least && found.orphans >= least, "{found:?}");
}

/// The reviewer goes to its prompt beside a command, and stays there until `woken`, noting each message typed to it.
/// `heard` is whether its `Stop` reaches the step.
async fn waits_beside(agent: &Agent, program: crate::pane_runner::fake::Program, heard: bool) {
    let pid = agent.spawn_session(COMMAND, program).await;
    std::fs::write(agent.shared("command"), pid.to_string()).unwrap();
    if heard { agent.stop().await; }
    let message = agent.at_prompt(1).await;
    std::fs::write(agent.shared("asked"), &message).unwrap();
    agent.hook("UserPromptSubmit", json!({ "prompt": message })).await;
}

struct Review { dir: tempfile::TempDir, runtime: Runtime, fake: super::super::native::coding_native::tests::Fake, binding: Binding }

async fn review(step: super::super::coding::scripted_agent::Step) -> Review {
    let (dir, mut runtime, fake) = three_gates("pass").await;
    fake.agents().before("review", step);
    // The step's own limit is a real one's three hours: nothing here may end by it.
    let CodingHarness::Native { process, .. } = &mut runtime.coding.as_mut().unwrap().harness else { unreachable!() };
    process.timeout_ms = 3 * 60 * 60 * 1000;
    let binding = held_review(&mut runtime).await;
    Review { dir, runtime, fake, binding }
}

impl Review {
    fn has(&self, name: &str) -> bool { self.dir.path().join(name).exists() }
    fn command_gone(&self) -> bool {
        self.fake.gone(std::fs::read_to_string(self.dir.path().join("command")).unwrap().parse().unwrap())
    }
    /// Run the review beside `clock`, which moves the time on, and have what it came to.
    async fn run(&self, clock: impl std::future::Future<Output = ()>) -> Outcome {
        let (_cancel, cancelled) = tokio::sync::watch::channel(false);
        let both = async { tokio::join!(self.runtime.execute_coding("w", &self.binding, cancelled), clock).0.unwrap() };
        // The test's own guard, past every minute it moves the clock on.
        tokio::time::timeout(Duration::from_secs(5 * 60 * 60), both).await.expect("the review never ended")
    }
    async fn until(&self, what: &str, done: impl Fn() -> bool) {
        for _ in 0..3000 {
            if done() { return; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("never happened: {what}");
    }
    /// Move the clock on by `time`, then let what fell due happen.
    async fn pass(&self, time: Duration) {
        // Past the redraw the prompt is given, and past a look.
        tokio::time::sleep(Duration::from_millis(1500)).await;
        tokio::time::pause();
        tokio::time::advance(time).await;
        tokio::time::resume();
        tokio::time::sleep(Duration::from_millis(1500)).await;
    }
    /// The reviewer is at its prompt beside its command, and is asked to finish 90 seconds on, not before.
    async fn asked(&self) {
        self.until("the reviewer's prompt", || std::fs::read_to_string(self.runtime.process_log(&self.binding))
            .unwrap_or_default().contains("1 shell still running")).await;
        self.pass(Duration::from_secs(60)).await;
        assert!(!self.has("asked"), "asked too soon");
        self.pass(Duration::from_secs(30)).await;
        self.until("the reviewer is asked to finish", || self.has("asked")).await;
        assert_eq!(std::fs::read_to_string(self.dir.path().join("asked")).unwrap(), WIND_UP);
    }
}

/// ov-2105's review: a hung command, and no verdict. It's asked once, has ten minutes, and then the step stops the
/// command and says why it failed. Also when its `Stop` was lost.
#[tokio::test]
async fn a_review_beside_a_hung_command_with_no_verdict_is_asked_once_and_then_fails_saying_why() { hung_with_no_verdict(true).await; }
#[tokio::test]
async fn a_review_whose_stop_was_lost_beside_a_hung_command_ends_the_same_way() { hung_with_no_verdict(false).await; }
async fn hung_with_no_verdict(heard: bool) {
    let review = review(step(move |agent| async move {
        waits_beside(&agent, Box::new(|_, _| {}), heard).await;
        if heard { agent.stop().await; }
        let again = agent.at_prompt(1).await;
        std::fs::write(agent.shared("asked-again"), again).unwrap();
        None
    })).await;
    let outcome = review.run(async {
        review.asked().await;
        review.pass(9 * MINUTE).await;
        assert!(!review.command_gone(), "stopped before its ten minutes");
        assert!(!review.has("asked-again"));
        review.pass(2 * MINUTE).await;
    }).await;
    let Outcome::SafeFailureBecause(why) = outcome else { panic!("{outcome:?}") };
    assert!(why.contains("without recording a verdict") && why.contains("10 minutes") && why.contains(COMMAND), "{why}");
    assert!(review.command_gone(), "the command outlived the review");
    assert!(!review.has("asked-again"), "it was asked twice");
}

/// With a verdict, the step takes it and stops the hung command: at once when its turn ends with the verdict recorded,
/// and also when the verdict only comes once it is asked.
#[tokio::test]
async fn a_review_with_its_verdict_recorded_takes_it_and_stops_its_hung_command() { hung_with_a_verdict(false).await; }
#[tokio::test]
async fn a_review_that_gives_its_verdict_once_asked_passes_and_its_hung_command_is_stopped() { hung_with_a_verdict(true).await; }
async fn hung_with_a_verdict(only_when_asked: bool) {
    let review = review(step(move |agent| async move {
        if only_when_asked {
            waits_beside(&agent, Box::new(|_, _| {}), true).await;
            assert!(agent.verdict(true).await);
        } else {
            assert!(agent.verdict(true).await);
            let pid = agent.spawn_session(COMMAND, Box::new(|_, _| {})).await;
            std::fs::write(agent.shared("command"), pid.to_string()).unwrap();
        }
        agent.stop().await;
        agent.at_prompt(1).await;
        None
    })).await;
    let outcome = review.run(async { if only_when_asked { review.asked().await; } }).await;
    assert!(matches!(outcome, Outcome::Passed(_)), "{outcome:?}");
    assert!(review.command_gone(), "the command outlived the review");
    assert_eq!(review.has("asked"), only_when_asked);
}

/// A command that works for 25 minutes is left to finish, and the verdict its reviewer then gives counts. Also when
/// all its work is in children that start and exit between two reads.
#[tokio::test]
async fn a_long_command_that_keeps_working_finishes_and_its_reviewer_gives_its_verdict() { long_command(false).await; }
#[tokio::test]
async fn a_long_command_whose_work_is_all_in_short_lived_children_finishes_too() { long_command(true).await; }
async fn long_command(in_children: bool) {
    let review = review(step(move |agent| async move {
        let done = agent.shared("command-done");
        let mut turns = 0;
        waits_beside(&agent, Box::new(move |event, os: &mut Os<'_>| {
            if matches!(event, Event::Timer) {
                turns += 1;
                if in_children {
                    os.spawn("one short test", Box::new(|_, os: &mut Os<'_>| { os.works(Duration::from_secs(3)); os.exit(0); }));
                } else {
                    os.works(Duration::from_secs(3));
                }
                if turns == 25 * 6 {
                    std::fs::write(&done, "").unwrap();
                    return os.exit(0);
                }
            }
            os.after(Duration::from_secs(10));
        }), true).await;
        agent.stop().await;
        agent.shows(None, true).await;
        agent.draws_prompt(1, "").await;
        while !agent.shared("command-done").exists() { agent.sleep(Duration::from_secs(1)).await; }
        // Claude starts a turn of its own when the command exits.
        agent.shows(Some(&["  esc to interrupt"]), false).await;
        assert!(agent.verdict(true).await);
        agent.stop().await;
        agent.at_prompt(0).await;
        None
    })).await;
    let outcome = review.run(async {
        review.asked().await;
        for _ in 0..4 {
            review.pass(6 * MINUTE).await;
            if review.has("command-done") { break; }
        }
        review.until("the command finishes", || review.has("command-done")).await;
    }).await;
    assert!(matches!(outcome, Outcome::Passed(_)), "{outcome:?}");
    assert!(review.has("command-done"), "the command was stopped while it worked");
}
