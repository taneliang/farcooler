//! A pane is read the way the engine's builds are: through a real tmux, with claude's own captured screens.
use std::sync::atomic::AtomicBool;

use farcooler_tmux::TmuxServer;
use uuid::Uuid;

use super::*;
use crate::pane_runner::PaneRunner;

const TRUST: &str = include_str!("../../core/captures/claude-trust-gate.txt");
const PERMISSION: &str = include_str!("../../core/captures/claude-blocked.txt");
const IDLE: &str = include_str!("../../core/captures/claude-idle-fresh.txt");

#[test]
fn a_trust_or_permission_screen_has_a_question_and_an_idle_one_has_none() {
    assert!(asking("claude", TRUST).is_some_and(|q| q.contains("Trust this folder")), "{:?}", asking("claude", TRUST));
    assert!(asking("claude", PERMISSION).is_some());
    assert_eq!(asking("claude", IDLE), None);
}

struct Pane {
    tmux: TmuxServer,
    id: String,
    dir: std::path::PathBuf,
    /// The same pane, as the watch reads it.
    runner: std::sync::Arc<dyn PaneRunner>,
    on: crate::pane_runner::Pane,
}
impl Drop for Pane {
    fn drop(&mut self) {
        farcooler_tmux::reap_server(self.tmux.socket());
    }
}
impl Pane {
    /// A pane that prints `screen` as it is, then waits.
    async fn showing(screen: &str) -> Self {
        let dir = farcooler_core::scratch::dir("engine-stuck");
        let file = dir.join("screen.txt");
        std::fs::write(&file, screen).unwrap();
        Self::showing_command(&dir, &format!("sh -c \"cat '{}'; sleep 600\"", file.display())).await
    }

    /// A pane running `command`.
    async fn showing_command(dir: &std::path::Path, command: &str) -> Self {
        assert!(farcooler_core::programs::find("tmux").is_some(), "these tests need tmux");
        let tmux = TmuxServer::in_dir(&format!("test-{}", Uuid::now_v7().simple()), Uuid::now_v7(), dir);
        let window = tmux
            .create_terminal_window(Uuid::now_v7(), Uuid::now_v7(), "t", "/", command)
            .await
            .expect("a window");
        let on = crate::pane_runner::Pane { id: window.pane_id.clone(), window: window.window_id, terminal: Uuid::nil(), hold: None };
        Self { runner: crate::test_support::panes_on(&tmux), tmux, id: window.pane_id, dir: dir.to_path_buf(), on }
    }
}

/// Watch the pane until `item` is listed with the trust question, then end the watch. How long the pane takes to
/// draw and be read is the machine's business (ov-1826). The limit is short of `START_WITHIN`, and only guards a hang.
async fn until_asked(pane: &Pane, item: &str, heard: &AtomicBool) {
    let mut watching = std::pin::pin!(watch(Startup::new("ws-test", item, "claude"), &*pane.runner, &pane.on, heard, None, None));
    let found = async {
        while !listed(item).iter().any(|s| s.question.contains("Trust this folder")) {
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    };
    tokio::select! {
        never = &mut watching => match never {},
        found = tokio::time::timeout(Duration::from_secs(30), found) => {
            found.unwrap_or_else(|_| panic!("the trust question was never listed: {:?}", listed(item)))
        }
    }
}

#[tokio::test]
async fn a_build_on_the_trust_question_is_listed_with_it_before_any_hook() {
    let pane = Pane::showing(TRUST).await;
    let heard = AtomicBool::new(false);
    // Well inside `START_WITHIN`: the question alone puts it in the list.
    until_asked(&pane, "ov-t1", &heard).await;
    assert!(listed("ov-t1").is_empty(), "ending the watch unlists it");
    let _ = &pane.dir;
}

#[tokio::test]
async fn a_build_that_becomes_stuck_tells_clients_to_reread_needs_you() {
    use farcooler_protocol::v1::event::Payload;
    let (_dir, svc, _repo) = crate::test_support::fixture().await;
    let watcher = crate::watch::Watcher::new(svc);
    let mut events = watcher.subscribe();
    let pane = Pane::showing(TRUST).await;
    let heard = AtomicBool::new(false);
    until_asked(&pane, "ov-t4", &heard).await;
    let said = tokio::time::timeout(Duration::from_secs(3), async {
        while let Ok(event) = events.recv().await {
            if matches!(event.payload, Some(Payload::NeedsYouChanged(_))) { return true; }
        }
        false
    }).await.unwrap_or(false);
    assert!(said, "no NeedsYouChanged was sent when the build became stuck");
}

fn secs(s: u64) -> Duration { Duration::from_secs(s) }
fn cpu(pairs: &[(i32, u64)]) -> Option<Cpu> { Some(pairs.iter().map(|(pid, ms)| (*pid, Duration::from_millis(*ms))).collect()) }

#[test]
fn an_agent_that_prints_nothing_and_uses_no_cpu_is_quiet_only_after_the_whole_time() {
    let mut quiet = Quiet::default();
    assert!(!quiet.look(secs(0), 100, cpu(&[(1, 5_000)]), secs(600)));
    // An idle terminal program still ticks over a little.
    assert!(!quiet.look(secs(300), 100, cpu(&[(1, 5_600)]), secs(600)));
    assert!(quiet.look(secs(600), 100, cpu(&[(1, 6_200)]), secs(600)));
    // A word from it ends the quiet.
    assert!(!quiet.look(secs(630), 101, cpu(&[(1, 6_200)]), secs(600)));
}

#[test]
fn output_or_cpu_alone_keeps_an_agent_from_being_stalled() {
    let mut printing = Quiet::default();
    let mut building = Quiet::default();
    let mut unread = Quiet::default();
    for minute in 0..30 {
        assert!(!printing.look(secs(minute * 60), 100 + minute, cpu(&[(1, 0)]), secs(600)));
        // A silent compile: a new child each minute, busy while it lives.
        assert!(!building.look(secs(minute * 60), 100, cpu(&[(1, 0), (100 + minute as i32, 40_000)]), secs(600)));
        // CPU that can't be read is not "no CPU".
        assert!(!unread.look(secs(minute * 60), 100, None, secs(600)));
    }
}

#[test]
fn process_times_are_read_for_the_agent_and_everything_under_it() {
    let table = "  10     1   0:01.50\n  11    10  12:00.00\n  12    11   0:00.25\n  20     1  99:00.00\n  30    1 1-00:00:01\n";
    assert_eq!(cpu_under(table, 10), cpu(&[(10, 1_500), (11, 720_000), (12, 250)]));
    assert_eq!(cpu_under(table, 30), cpu(&[(30, 86_401_000)]));
    assert_eq!(cpu_under(table, 999), None);
}

#[tokio::test]
async fn a_silent_idle_pane_is_listed_as_stalled_with_its_last_lines() {
    let pane = Pane::showing("compiling things\nwaiting on nothing at all\n").await;
    let log = pane.dir.join("agent.output");
    std::fs::write(&log, "said once").unwrap();
    // The pane's own process stands in for the agent: asleep, so it uses no CPU.
    let leader = pane.tmux.run(&["display-message", "-p", "-t", &pane.id, "#{pane_pid}"]).await.unwrap().stdout.trim().parse().unwrap();
    let pulse = Pulse { log, agent: Agent::Process(leader), after: Duration::from_millis(600), every: Duration::from_millis(100) };
    let heard = AtomicBool::new(true);
    let mut watching = std::pin::pin!(watch(Startup::new("ws-test", "ov-stalled", "codex"), &*pane.runner, &pane.on, &heard, None, Some(pulse)));
    let found = async {
        loop {
            if let Some(stuck) = list().into_iter().find(|s| s.item == "ov-stalled") { break stuck; }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    };
    let stuck = tokio::select! {
        never = &mut watching => match never {},
        stuck = tokio::time::timeout(Duration::from_secs(10), found) => stuck.expect("an idle agent is never listed"),
    };
    assert!(stuck.question.starts_with("codex has printed nothing and used no CPU for "), "{}", stuck.question);
    assert!(stuck.question.contains("compiling things\nwaiting on nothing at all"), "{}", stuck.question);
}

/// A builder that asks anyway, brief or no brief (ov-1580): the watch reads claude's question box off its real pane and
/// the run carries it, with how to answer; a trust prompt on the same pane never does.
#[tokio::test]
async fn a_build_asking_in_its_terminal_carries_the_question_to_its_run() {
    use crate::workflow_runtime::execution::{ACTIVITY, Activity};
    const ASKING: &str = include_str!("../../core/captures/claude-asking.txt");
    for (screen, answerable) in [(ASKING, true), (crate::engine_question::tests::TALL, true), (TRUST, false)] {
        let pane = Pane::showing(screen).await;
        let heard = AtomicBool::new(true);
        let activity = std::sync::Arc::new(Activity::default());
        let seen = ACTIVITY.scope(activity.clone(), async {
            let mut watching = std::pin::pin!(watch(Startup::new("ws-test", "ov-q", "claude"), &*pane.runner, &pane.on, &heard, None, None));
            let end = tokio::time::sleep(Duration::from_secs(5));
            tokio::pin!(end);
            loop {
                tokio::select! {
                    never = &mut watching => match never {},
                    _ = &mut end => break None,
                    _ = tokio::time::sleep(Duration::from_millis(40)) => {
                        let asked = activity.question.lock().unwrap().clone();
                        if asked.is_some() || (!answerable && list().iter().any(|s| s.item == "ov-q")) { break asked; }
                    }
                }
            }
        }).await;
        if answerable {
            let asked = seen.expect("the question reaches the run");
            assert!(asked.contains("farcooler workflow answer ws-test ov-q <number>"), "{asked}");
            assert!(asked.contains("Should x.txt use tabs or spaces") || asked.contains("store migration"), "{asked}");
        } else {
            assert_eq!(seen, None, "a trust prompt is the owner's, never a question the orchestrator answers");
        }
        assert!(activity.question.lock().unwrap().is_none(), "the run ending clears it");
        let _ = &pane.dir;
    }
}

fn listed(item: &str) -> Vec<Stuck> { list().into_iter().filter(|s| s.item == item).collect() }

/// ov-1503: the 60-second start check runs on a paused clock, so it takes no real time and cannot flake.
#[tokio::test(start_paused = true)]
async fn a_builder_silent_for_sixty_seconds_after_start_is_stalled_and_one_that_spoke_is_not() {
    let (silent, spoke) = (Startup::new("ws-clock", "silent", "claude"), Startup::new("ws-clock", "spoke", "claude"));
    silent.observe(false, None, None, false, None);
    spoke.observe(true, None, None, false, None);
    tokio::time::advance(secs(59)).await;
    silent.observe(false, None, None, false, None);
    spoke.observe(true, None, None, false, None);
    assert!(listed("silent").is_empty() && listed("spoke").is_empty(), "nothing is stalled before 60 seconds");

    tokio::time::advance(secs(1)).await;
    silent.observe(false, None, None, false, None);
    spoke.observe(true, None, None, false, None);
    let stalled = listed("silent");
    assert_eq!(stalled.len(), 1, "the silent builder is stalled at 60 seconds");
    assert!(stalled[0].question.contains("has not reported its start within 60 seconds"), "{}", stalled[0].question);
    assert!(listed("spoke").is_empty(), "a builder that produced output is not stalled");

    silent.observe(true, None, None, false, None);
    assert!(listed("silent").is_empty(), "the alert clears once it speaks");
}

/// ov-1829: an agent a landing gate holds stopped is paused, not stalled, and has its whole start check after it.
#[tokio::test(start_paused = true)]
async fn the_start_check_and_the_stalled_notice_leave_out_time_a_gate_held_the_agent() {
    let activity = std::sync::Arc::new(crate::workflow_runtime::execution::Activity::default());
    crate::workflow_runtime::execution::ACTIVITY.scope(activity.clone(), async {
        let yielding = crate::yielding::Yielding::default();
        // No hold listens here, so stopping and continuing it signals nothing.
        let review = yielding.builder(crate::yielding::Target::Hold("/nonexistent/start-check.hold.sock".into()));
        let startup = Startup::new("ws-gate", "review", "claude");
        let paused = || activity.paused.load(Ordering::SeqCst);
        tokio::time::advance(secs(30)).await;
        let gate = yielding.gate();
        tokio::time::advance(secs(40 * 60)).await;
        startup.observe(false, Some(&review), None, false, Some("claude has printed nothing"));
        assert!(listed("review").is_empty() && paused(), "a paused agent is not stalled: {:?}", listed("review"));
        drop(gate);
        tokio::time::advance(secs(29)).await;
        startup.observe(false, Some(&review), None, false, None);
        assert!(listed("review").is_empty() && !paused(), "59 seconds of its own: {:?}", listed("review"));
        tokio::time::advance(secs(1)).await;
        startup.observe(false, Some(&review), None, false, None);
        assert_eq!(listed("review").len(), 1, "60 seconds of its own");
    }).await;
}

/// A build stopped at a first-run prompt is told by which one, from claude's real screen, not as a claude that "has
/// not reported its start" (ov-1705).
#[tokio::test(start_paused = true)]
async fn a_build_at_a_first_run_prompt_names_it() {
    const NEW_TRUST: &str = include_str!("../../core/captures/claude-trust-gate-2026-12.txt");
    const CHROME: &str = include_str!("../../core/fixtures/chrome_prompt_reconstructed.txt");
    let trust = first_run_report("claude", NEW_TRUST).expect("the trust prompt");
    let chrome = first_run_report("claude", CHROME).expect("the Chrome prompt");
    assert!(trust.starts_with(FIRST_RUN_PREFIX) && trust.contains("Folder trust") && trust.contains("/probe"), "{trust}");
    assert!(chrome.starts_with(FIRST_RUN_PREFIX) && chrome.contains("Claude in Chrome"), "{chrome}");
    assert_eq!(first_run_report("codex", NEW_TRUST), None);
    // ov-1774: claude asked of a build folder passed with `--add-dir`, quoted whole, not a silent 10-minute stall.
    const ADD_DIR: &str = include_str!("../../core/captures/claude-add-dir-gate-2026-12.txt");
    let added = first_run_report("claude", ADD_DIR).expect("the add-dir prompt");
    assert!(added.starts_with(FIRST_RUN_PREFIX) && added.contains("Directory trust"), "{added}");
    assert!(added.contains("Adding a new directory: /home/u/.cache/farcooler-builds/farcooler-build-5f1c0d2a9e3b7a41"), "{added}");
    assert!(added.contains("Is this a directory you created or one you trust?"), "{added}");
    assert_eq!(asking("claude", ADD_DIR).as_deref(), Some(farcooler_core::activity::first_run::ADD_DIR_QUESTION));

    let activity = std::sync::Arc::new(crate::workflow_runtime::execution::Activity::default());
    crate::workflow_runtime::execution::ACTIVITY.scope(activity.clone(), async {
        let startup = Startup::new("ws-first", "ov-t", "claude");
        tokio::time::advance(secs(61)).await;
        startup.observe(false, None, Some(&trust), false, None);
        assert_eq!(activity.startup_stall.lock().unwrap().as_deref(), Some(trust.as_str()), "the execution text");
        assert_eq!(listed("ov-t")[0].question, trust, "Needs You");
    }).await;
}

/// The trust report sends the owner to a folder whose trust reaches the build: the workflow root over a private tree,
/// or a named worktree itself. Never the project's repository, which a private tree is not under (ov-1705).
#[test]
fn the_trust_remedy_names_a_folder_that_covers_the_build() {
    const NEW_TRUST: &str = include_str!("../../core/captures/claude-trust-gate-2026-12.txt");
    const ASKED: &str = "/tmp/farcooler-scratch-16440cc22ef9fddd/probe"; // tmp-exempt: recorded in the capture
    let report = |folder: &str| first_run_report("claude", &NEW_TRUST.replace(ASKED, folder)).expect("the trust prompt");
    let private = report("/home/o/.local/share/farcooler/workflow/tree-wf1-781877f1");
    assert!(private.contains("Run `claude` on this runner in /home/o/.local/share/farcooler/workflow (the workflow root"), "{private}");
    assert!(private.contains("(/home/o/.local/share/farcooler/workflow/tree-wf1-781877f1)"), "{private}");
    let named = report("/home/o/lanes/ov-1705");
    assert!(named.contains("Run `claude` on this runner in /home/o/lanes/ov-1705, trust it"), "{named}");
    assert!(!private.contains("repository") && !named.contains("repository"), "{private}\n{named}");
}

/// ov-1769: a stand-in claude draws the auto mode dialog and waits on keys. The watch must press Not now, log one
/// line on the ticket, and the session carries on; the stand-in says which option it was given.
#[tokio::test]
async fn the_auto_mode_dialog_is_answered_not_now_and_the_session_carries_on() {
    use crate::engine_auto_mode::tests::DIALOG;
    let dir = farcooler_core::scratch::dir("engine-auto-mode");
    let (screen, script) = (dir.join("dialog.txt"), dir.join("claude.sh"));
    std::fs::write(&screen, DIALOG).unwrap();
    // Down arrows move the cursor, Enter chooses; nothing else is read.
    std::fs::write(&script, format!(r#"
cat '{}'
at=1
while :; do
  IFS= read -rsn1 k
  if [ "$k" = "$(printf '\033')" ]; then IFS= read -rsn2 rest; case "$rest" in '[B') [ $at -lt 3 ] && at=$((at+1));; '[A') [ $at -gt 1 ] && at=$((at-1));; esac
  elif [ -z "$k" ]; then break; fi
done
clear
echo "CHOSE OPTION $at"
echo "SESSION CONTINUES"
sleep 600
"#, screen.display())).unwrap();
    let pane = Pane::showing_command(&dir, &format!("bash '{}'", script.display())).await;
    let logged = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = logged.clone();
    let startup = Startup::new("ws-test", "ov-auto", "claude").logging_to(Box::new(move |line| sink.lock().unwrap().push(line.to_owned())));
    let heard = AtomicBool::new(true);
    let mut watching = std::pin::pin!(watch(startup, &*pane.runner, &pane.on, &heard, None, None));
    let carried_on = async {
        loop {
            let screen = pane.tmux.capture_screen(&pane.id).await.unwrap();
            if screen.contains("SESSION CONTINUES") { break screen; }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    };
    let screen = tokio::select! {
        never = &mut watching => match never {},
        screen = tokio::time::timeout(Duration::from_secs(10), carried_on) => screen.expect("the dialog was never answered"),
    };
    assert!(screen.contains("CHOSE OPTION 2"), "{screen}");
    // Let the watch look again: the dialog is gone, so nothing more is logged and nothing is listed.
    let _ = tokio::time::timeout(Duration::from_millis(300), &mut watching).await;
    assert_eq!(*logged.lock().unwrap(), [crate::engine_auto_mode::LOGGED]);
    assert!(listed("ov-auto").is_empty(), "{:?}", listed("ov-auto"));
}

/// ov-1777: the dialog came mid-session, after a follow-up prompt, and the builder sat at it until the stall check.
/// A stand-in claude finishes a turn, takes a follow-up, then draws the real captured screen and waits on keys.
#[tokio::test]
async fn the_auto_mode_dialog_after_a_follow_up_prompt_is_answered_not_now() {
    use crate::engine_auto_mode::tests::MID_SESSION;
    let dir = farcooler_core::scratch::dir("engine-auto-mode-mid");
    let (screen, script) = (dir.join("dialog.txt"), dir.join("claude.sh"));
    std::fs::write(&screen, MID_SESSION).unwrap();
    std::fs::write(&script, format!(r#"
echo "⏺ First turn done."
echo "WAITING FOR A FOLLOW-UP"
IFS= read -r prompt
clear
printf '%s' "$(cat '{}')"
at=1
while :; do
  IFS= read -rsn1 k
  if [ "$k" = "$(printf '\033')" ]; then IFS= read -rsn2 rest; case "$rest" in '[B') [ $at -lt 3 ] && at=$((at+1));; '[A') [ $at -gt 1 ] && at=$((at-1));; esac
  elif [ -z "$k" ]; then break; fi
done
clear
echo "CHOSE OPTION $at AFTER: $prompt"
echo "SESSION CONTINUES"
sleep 600
"#, screen.display())).unwrap();
    let pane = Pane::showing_command(&dir, &format!("bash '{}'", script.display())).await;
    let logged = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = logged.clone();
    let startup = Startup::new("ws-test", "ov-auto-mid", "claude").logging_to(Box::new(move |line| sink.lock().unwrap().push(line.to_owned())));
    let heard = AtomicBool::new(true);
    let mut watching = std::pin::pin!(watch(startup, &*pane.runner, &pane.on, &heard, None, None));
    let shows = |text: &'static str| {
        let tmux = &pane.tmux;
        let id = &pane.id;
        async move {
            loop {
                let screen = tmux.capture_screen(id).await.unwrap();
                if screen.contains(text) { break screen; }
                tokio::time::sleep(Duration::from_millis(40)).await;
            }
        }
    };
    tokio::select! {
        never = &mut watching => match never {},
        shown = tokio::time::timeout(Duration::from_secs(10), shows("WAITING FOR A FOLLOW-UP")) => { shown.expect("the first turn"); }
    }
    // Several looks into the session: no dialog yet, so nothing is pressed or logged.
    let _ = tokio::time::timeout(Duration::from_millis(600), &mut watching).await;
    assert!(logged.lock().unwrap().is_empty());
    pane.tmux.send_keys(&pane.id, "run the tests again\n").await.unwrap();
    let screen = tokio::select! {
        never = &mut watching => match never {},
        screen = tokio::time::timeout(Duration::from_secs(15), shows("SESSION CONTINUES")) => screen.expect("the mid-session dialog was never answered"),
    };
    assert!(screen.contains("CHOSE OPTION 2 AFTER: run the tests again"), "{screen}");
    let _ = tokio::time::timeout(Duration::from_millis(300), &mut watching).await;
    assert_eq!(*logged.lock().unwrap(), [crate::engine_auto_mode::LOGGED]);
    assert!(listed("ov-auto-mid").is_empty(), "{:?}", listed("ov-auto-mid"));
}

/// Any other dialog is left alone, and Needs You carries all of its text.
#[tokio::test]
async fn another_dialog_is_not_answered_and_is_listed_with_its_full_text() {
    use crate::engine_auto_mode::tests::DIALOG;
    let other = DIALOG.replace("Not now", "Maybe later");
    let pane = Pane::showing(&other).await;
    let heard = AtomicBool::new(true);
    let logged = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = logged.clone();
    let startup = Startup::new("ws-test", "ov-other", "claude").logging_to(Box::new(move |line| sink.lock().unwrap().push(line.to_owned())));
    let mut watching = std::pin::pin!(watch(startup, &*pane.runner, &pane.on, &heard, None, None));
    let found = async {
        loop {
            if let Some(stuck) = list().into_iter().find(|s| s.item == "ov-other") { break stuck; }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    };
    let stuck = tokio::select! {
        never = &mut watching => match never {},
        stuck = tokio::time::timeout(Duration::from_secs(10), found) => stuck.expect("the dialog was never raised"),
    };
    assert!(stuck.question.contains("Do you want to set it up?") && stuck.question.contains("3. Don't show again"), "{}", stuck.question);
    assert!(logged.lock().unwrap().is_empty());
    assert!(pane.tmux.capture_screen(&pane.id).await.unwrap().contains("❯ 1. Yes"), "nothing was pressed");
}

/// A stall note keeps a dialog's question, its options and its footer (ov-1769).
#[test]
fn a_stall_note_keeps_enough_of_the_screen_to_read_a_dialogs_question() {
    use crate::engine_auto_mode::tests::DIALOG;
    let noisy: String = (0..40).map(|i| format!("output line {i}\n")).collect();
    let report = stalled_report("claude", secs(600), &format!("{noisy}{DIALOG}"));
    for kept in ["Do you want to set it up?", "2. Not now", "Enter to confirm", "Auto mode lets Claude"] {
        assert!(report.contains(kept), "{report}");
    }
    assert!(!report.contains("output line 0\n"), "older output is still dropped");
}

/// ov-2083: a wait on what an agent left is on its ticket at once, and in Needs you only when the engine has had its time
/// to stop it. It then joins the list with nothing about it changed.
#[tokio::test]
async fn a_wait_for_leftovers_asks_only_once_the_engine_should_have_stopped_them() {
    use farcooler_protocol::v1::event::Payload;
    let (_dir, svc, _repo) = crate::test_support::fixture().await;
    let watcher = crate::watch::Watcher::new(svc);
    let mut events = watcher.subscribe();
    let key = ("ws-wait".to_string(), "e1".to_string());
    let waiting = Leftovers { key: key.clone(), item: "ov-w1".into(), listed: AtomicBool::new(false) };
    let reason = || Some("Waiting for processes left by the agent to exit: sleep (PID 7). To stop it, run: kill 7".to_string());
    waiting.report(reason());
    assert!(listed("ov-w1").is_empty(), "the engine is still stopping it");
    tokio::time::sleep(Duration::from_millis(400)).await;
    while events.try_recv().is_ok() {}

    leftovers().lock().unwrap().get_mut(&key).unwrap().since_ms -= STOPS_WITHIN_MS;
    waiting.report(reason());
    assert_eq!(listed("ov-w1").len(), 1);
    let said = tokio::time::timeout(Duration::from_secs(5), async {
        while !matches!(events.recv().await.unwrap().payload, Some(Payload::NeedsYouChanged(_))) {}
    }).await;
    assert!(said.is_ok(), "clients are told it joined the list");
    drop(waiting);
    assert!(listed("ov-w1").is_empty());
}
