//! ov-1958, Dec 17: ov-1919 and ov-1942 pushed to main, then their groups' CI failed, and both sat Failed at their
//! join with no command to close them. A run whose group pushed is landed with red CI: it closes by itself once a
//! main CI that includes its commits passes, and a person can move it to done once the remote holds its commit.
use farcooler_protocol::workflow_commands::{Action, Mutation};
use farcooler_workflow::{Command, Phase};
use super::scripted_adapter::{ci_receipt, step, Adapter};
use super::coding_verbs_tests::{lander, batched_push, at_join, command, until, phase_of, remote_head};
use super::wire_commands::Prepared;

#[tokio::test]
async fn a_run_whose_group_pushed_then_went_red_closes_once_main_is_green_or_a_person_moves_it() {
    let (dir, mut runtime) = lander("pass").await;
    // Every CI look fails while `red` is there, and passes once it is gone: a later attempt on the same commit.
    let control = dir.path().to_owned();
    Adapter::of(dir.path()).before("ci", step(move |call| {
        let candidate = call.var("FARCOOLER_CANDIDATE").unwrap();
        let (attempt, conclusion) = if control.join("red").exists() { (1, "failure") } else { (2, "success") };
        ci_receipt(&call, serde_json::json!({"id": 91, "run_attempt": attempt, "name": "configured-check",
            "head_sha": candidate, "status": "completed", "conclusion": conclusion, "html_url": "fixture://ci/91",
            "created_at": "2026-12-17T00:00:00Z", "event": "push"}), serde_json::Value::Null);
        std::future::ready(Some(0))
    }));
    std::fs::write(dir.path().join("red"), "").unwrap();
    let definition = batched_push(&runtime, "any", 30_000);
    for item in ["auto", "manual"] { at_join(&mut runtime, item, &definition).await; }

    // Its group pushes, and CI fails after: the run is marked landed with red CI, never rejected.
    assert!(command(&runtime, Command::Queue { item: "auto".into() }).result.is_ok());
    let state = until(&mut runtime, |s| phase_of(s, "auto") == Some(Phase::Failed)).await;
    let pushed = remote_head(&runtime).await;
    let auto = &state.items["auto"];
    assert_eq!(auto.landed_red_ci(), Some(pushed.as_str()), "{auto:?}");
    assert!(auto.reason.as_deref().is_some_and(|r| r.contains(&format!("landed on the target in {}", &pushed[..12]))), "{:?}", auto.reason);
    // While main stays red, it stays open.
    for time in 300..306 { runtime.pump(time).await.unwrap(); }
    assert_eq!(phase_of(&runtime.state("w").unwrap().unwrap(), "auto"), Some(Phase::Failed));
    assert!(!runtime.store.workflow_green_since("w", &pushed).unwrap());

    // A main CI that includes its commits passes: it closes as landed with the commit its group pushed.
    std::fs::remove_file(dir.path().join("red")).unwrap();
    let state = until(&mut runtime, |s| phase_of(s, "auto") == Some(Phase::Done)).await;
    let auto = &state.items["auto"];
    assert_eq!((auto.candidate.as_deref(), auto.landed.as_deref()), (Some(pushed.as_str()), Some(pushed.as_str())));

    // Another lands red. Like ov-1919 and ov-1942, it was marked before ov-1958, so it carries no landed commit.
    std::fs::write(dir.path().join("red"), "").unwrap();
    assert!(command(&runtime, Command::Queue { item: "manual".into() }).result.is_ok());
    until(&mut runtime, |s| phase_of(s, "manual") == Some(Phase::Failed)).await;
    let pushed = remote_head(&runtime).await;
    farcooler_store::testing::exec_for_tests(&runtime.store,
        "UPDATE workflow_states SET state = json_remove(state, '$.items.manual.landed') WHERE workspace = 'w'");
    let state = runtime.state("w").unwrap().unwrap();
    let manual = &state.items["manual"];
    assert_eq!((manual.landed.as_deref(), manual.candidate.as_deref()), (None, Some(pushed.as_str())));
    let to_done = |id: &str, revision| Action::Move { mutation: Mutation { id: id.into(), revision, epoch: state.epoch, sequence: revision + 1 },
        item: "manual".into(), run: manual.run.clone(), pin: manual.pin.clone(), to: "done".into() };
    let orchestrator = ["orchestrator".to_string()];
    // Moved to done without the remote read, nothing closes.
    let unread = runtime.wire_command_with("w", "orchestrator", &orchestrator, None, to_done("unread", state.revision), Prepared::default()).unwrap();
    assert_eq!(unread.pointer("/receipt/result/Err").and_then(|e| e.as_str()), Some("Evidence"), "{unread}");
    assert_eq!(phase_of(&runtime.state("w").unwrap().unwrap(), "manual"), Some(Phase::Failed));
    // The remote holds the commit its join took from the group, so the move closes it as landed with that commit.
    let sha = runtime.move_landed_sha("w", "manual", &manual.run, &manual.pin, "done").unwrap().unwrap();
    assert_eq!(sha, pushed);
    assert_eq!(runtime.landed_check("w", "manual", &manual.run, &manual.pin, &sha).await.unwrap(), None);
    let moved = runtime.wire_command_with("w", "orchestrator", &orchestrator, None, to_done("read", state.revision),
        Prepared { landed: Some(sha), ..Default::default() }).unwrap();
    assert!(moved.pointer("/receipt/result/Ok").is_some(), "{moved}");
    let manual = &runtime.state("w").unwrap().unwrap().items["manual"];
    assert_eq!((manual.phase.clone(), manual.landed.as_deref()), (Phase::Done, Some(pushed.as_str())));
}

/// ov-1977, today's shape: a run failed at its join before ov-1958 marked it, so it carries no landed commit, only
/// the candidate its group pushed. Its group's CI was red; main is green now. It closes as landed by itself, with no
/// move: the push of its commit has a green main verdict since, and the remote, read once, holds the commit.
#[tokio::test]
async fn an_unmarked_run_whose_commit_is_on_main_closes_by_itself_once_main_is_green() {
    let (dir, mut runtime) = lander("pass").await;
    let control = dir.path().to_owned();
    Adapter::of(dir.path()).before("ci", step(move |call| {
        let candidate = call.var("FARCOOLER_CANDIDATE").unwrap();
        let (attempt, conclusion) = if control.join("red").exists() { (1, "failure") } else { (2, "success") };
        ci_receipt(&call, serde_json::json!({"id": 92, "run_attempt": attempt, "name": "configured-check",
            "head_sha": candidate, "status": "completed", "conclusion": conclusion, "html_url": "fixture://ci/92",
            "created_at": "2026-12-18T00:00:00Z", "event": "push"}), serde_json::Value::Null);
        std::future::ready(Some(0))
    }));
    std::fs::write(dir.path().join("red"), "").unwrap();
    let definition = batched_push(&runtime, "any", 30_000);
    at_join(&mut runtime, "old", &definition).await;
    assert!(command(&runtime, Command::Queue { item: "old".into() }).result.is_ok());
    until(&mut runtime, |s| phase_of(s, "old") == Some(Phase::Failed)).await;
    let pushed = remote_head(&runtime).await;
    // As ov-1919 and ov-1942 were: no landed mark, only the candidate.
    farcooler_store::testing::exec_for_tests(&runtime.store,
        "UPDATE workflow_states SET state = json_remove(state, '$.items.old.landed') WHERE workspace = 'w'");
    let old = &runtime.state("w").unwrap().unwrap().items["old"];
    assert_eq!((old.landed.as_deref(), old.candidate.as_deref(), old.landed_red_ci()), (None, Some(pushed.as_str()), None));

    // Group CI red, main red: it stays for now.
    for time in 300..306 { runtime.pump(time).await.unwrap(); }
    assert_eq!(phase_of(&runtime.state("w").unwrap().unwrap(), "old"), Some(Phase::Failed));

    // Main turns green: it closes as landed with the commit its group pushed, by itself.
    std::fs::remove_file(dir.path().join("red")).unwrap();
    let state = until(&mut runtime, |s| phase_of(s, "old") == Some(Phase::Done)).await;
    let old = &state.items["old"];
    assert_eq!((old.candidate.as_deref(), old.landed.as_deref()), (Some(pushed.as_str()), Some(pushed.as_str())));
}
