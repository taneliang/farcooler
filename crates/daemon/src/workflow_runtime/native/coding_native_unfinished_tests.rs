//! Builds that end with no new commit: which of them fail, with what sentence, and which keep earlier work.
use super::*;
use super::tests::native_agent;
use super::super::native_messages::{ASK_TO_COMMIT, ASK_TO_COMMIT_THEN};
use super::super::scripted_agent::step;
use serde_json::json;
use super::super::{coding_tests::admitted, tests::{enqueue, finish}};

#[tokio::test]
async fn ov_1217_build_without_a_commit_reports_ended_without_changes_and_last_message() {
    let (_dir, mut runtime, _fake) = native_agent("no-changes", "codex").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    let item = &state.items["one"];
    assert_eq!(item.phase, Phase::Failed, "{state:?}");
    assert_eq!(item.failure.as_deref(), Some("The build ended without changes: it made no new commit.\n\nThe agent's last message:\nI could not read the ticket; the runner request hung."));
    assert!(item.candidate.is_none());
}
#[tokio::test]
async fn ov_1235_cursor_build_without_a_commit_reports_the_last_message_from_its_transcript() {
    let (_dir, mut runtime, _fake) = native_agent("no-changes", "cursor").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    let item = &state.items["one"];
    assert_eq!(item.phase, Phase::Failed, "{state:?}");
    assert_eq!(item.failure.as_deref(), Some("The build ended without changes: it made no new commit.\n\nThe agent's last message:\nI could not read the ticket; the runner request hung."));
}
#[tokio::test]
async fn ov_1235_cursor_build_without_a_transcript_says_its_last_message_is_unavailable() {
    let (_dir, mut runtime, _fake) = native_agent("no-changes-bare", "cursor").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    let item = &state.items["one"];
    assert_eq!(item.phase, Phase::Failed, "{state:?}");
    assert_eq!(item.failure.as_deref(), Some("The build ended without changes: it made no new commit.\n\nThe agent's last message: unavailable for this agent."));
}
#[tokio::test]
async fn ov_1217_dirty_build_without_a_commit_reports_reason_files_and_last_message() {
    let (_dir, mut runtime, _fake) = native_agent("dirty-no-commit", "codex").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    let item = &state.items["one"];
    assert_eq!(item.phase, Phase::Failed, "{state:?}");
    assert_eq!(item.failure.as_deref(), Some("The build ended without changes: it made no new commit.\n\n\
        The build ended its turn with changes it hadn't committed: result.txt. \
        They're still in its worktree, and the build carries on from them.\n\n\
        The agent's last message:\nI could not read the ticket; the runner request hung."));
    assert!(item.candidate.is_none());
    assert_eq!(std::fs::read_to_string(runtime.item_tree("w", "one").join("result.txt")).unwrap(), "work kept without a commit");
}
/// An adopted branch can sit behind the run's base: its HEAD differs from the base, yet it holds nothing beyond it.
#[tokio::test]
async fn ov_1492_build_on_a_tree_behind_the_base_still_ends_without_changes() {
    let (_dir, mut runtime, _fake) = native_agent("no-changes", "codex").await;
    let repo = runtime.repository();
    adapters::git(&repo, &["-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false",
        "commit", "--allow-empty", "--quiet", "-m", "base moved on"]).await.unwrap();
    let base = adapters::git(&repo, &["rev-parse", "HEAD"]).await.unwrap();
    adapters::git(&repo, &["update-ref", runtime.landing_ref(), &base]).await.unwrap();
    runtime.coding.as_mut().unwrap().base = base;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let tree = runtime.tree(&binding);
    // The same files, one commit back, so the tree stays clean.
    adapters::git(&tree, &["update-ref", "HEAD", &format!("{}~1", binding.base)]).await.unwrap();
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let outcome = runtime.execute_coding("w", &binding, cancelled).await.unwrap();
    assert!(matches!(outcome, Outcome::SafeFailureBecause(ref why)
        if why.starts_with("The build ended without changes: it made no new commit.")), "{outcome:?}");
}
#[tokio::test]
async fn ov_1492_retry_keeps_committed_work_from_interrupted_attempt() {
    use super::super::{Command, Grant};

    let (dir, mut runtime, _fake) = native_agent("commit-then-interrupt", "codex").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let tree = runtime.tree(&binding);
    let (cancel, cancelled) = tokio::sync::watch::channel(false);
    let interrupt = async {
        let committed = super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
            Duration::from_millis(10), || dir.path().join("committed").exists()).await;
        cancel.send_replace(true);
        committed
    };
    let (outcome, committed_before_interrupt) = tokio::join!(runtime.execute_coding("w", &binding, cancelled), interrupt);
    let outcome = outcome.unwrap();
    assert!(committed_before_interrupt, "the first build did not commit: {outcome:?}");
    assert_eq!(outcome, Outcome::SafeFailure);
    let committed = adapters::git(&tree, &["rev-parse", "HEAD"]).await.unwrap();
    assert_ne!(committed, binding.base);
    assert!(runtime.observe("w", &binding.effect, outcome, false, 11).unwrap());
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Failed);

    let retry = runtime.internal("w", Command::Retry { item: "one".into() }, Grant::Controller, 12).unwrap();
    assert!(retry.result.is_ok(), "{retry:?}");
    runtime.pump(13).await.unwrap();
    let state = runtime.state("w").unwrap().unwrap();
    let item = &state.items["one"];
    assert_eq!(item.phase, Phase::Running, "{item:?}");
    assert_eq!(item.stage, 2);
    assert_eq!(item.candidate.as_deref(), Some(committed.as_str()));
}
/// ov-1739's builds committed, ended their turn and sat at their prompt until they read Stalled, on every launch. Its
/// ticket names claude's paste tag, which claude escapes in the prompt its hook reports, so the runner never took the
/// brief as submitted and ignored the turn's end (ov-1870).
#[tokio::test]
async fn ov_1870_resumed_build_whose_ticket_names_claudes_paste_tag_is_seen_to_end() {
    use super::super::{Command, Grant};
    use farcooler_store::models::{Actor, TaskUpdate};

    let (dir, mut runtime, fake) = native_agent("pass", "claude").await;
    let host = Uuid::now_v7();
    let root = runtime.store.create_repository_root(host, "/paste-tag", 0).unwrap();
    let repo = runtime.store.create_repository(host, root.id, "paste tag", "/paste-tag/.git", "").unwrap();
    let workspace = runtime.store.ensure_main_workspace(repo.id).unwrap();
    let task = runtime.store.create_task(workspace.id, "A typed message arrives as a paste", Actor::User).unwrap();
    runtime.store.update_task(task.id, task.resource_version, &TaskUpdate {
        title: task.title.clone(), intent: "It arrives in <pasted_content id=…> and </pasted_content>.".into(),
        acceptance: vec![], constraints: vec![], labels: vec![], worktree_id: None,
    }).unwrap();
    // The first launch is interrupted at work. The one that resumes it does the work and ends its turn.
    fake.agents().before("build", super::super::scripted_agent::step(|agent| async move {
        let interrupted = agent.shared("interrupted");
        if !interrupted.exists() {
            std::fs::write(&interrupted, "").unwrap();
            agent.sleep(Duration::from_secs(30)).await;
        }
        None
    }));
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", &task.key, definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    assert!(runtime.exec.native_prompt(&binding).unwrap().contains("<pasted_content id=…>"), "the brief must name the tag");
    let (cancel, cancelled) = tokio::sync::watch::channel(false);
    let interrupt = async {
        assert!(super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
            Duration::from_millis(10), || dir.path().join("interrupted").exists()).await);
        cancel.send_replace(true);
    };
    let (outcome, ()) = tokio::join!(runtime.execute_coding("w", &binding, cancelled), interrupt);
    assert!(runtime.observe("w", &binding.effect, outcome.unwrap(), false, 11).unwrap());
    assert_eq!(runtime.state("w").unwrap().unwrap().items[&task.key].phase, Phase::Failed);

    let retry = runtime.internal("w", Command::Retry { item: task.key.clone() }, Grant::Controller, 12).unwrap();
    assert!(retry.result.is_ok(), "{retry:?}");
    let state = finish(&mut runtime, "w").await;
    let item = &state.items[&task.key];
    assert_eq!(item.phase, Phase::Done, "the resumed build's end was not seen: {item:?}");
}

/// ov-2213: a build that ends its turn with changes uncommitted is told so in the answer to its `Stop`, commits them in
/// the turn that starts, and passes on its first attempt.
#[tokio::test]
async fn ov_2213_a_build_asked_to_commit_does_and_passes() {
    for name in ["claude", "codex", "cursor"] {
        let (dir, mut runtime, fake) = native_agent("pass", name).await;
        fake.agents().before("build", step(move |agent| async move {
            let stop = if name == "cursor" { "stop" } else { "Stop" };
            std::fs::write(agent.path("result.txt"), "left while the tests ran").unwrap();
            let reply = agent.ask(stop, &["followup"], json!({})).await;
            std::fs::write(agent.shared("asked"), reply["followup_message"].as_str().unwrap_or_default()).unwrap();
            std::fs::write(agent.path("result.txt"), "candidate native PTY").unwrap();
            agent.commit(Path::new("result.txt"), "committed when asked").await;
            assert_eq!(agent.ask(stop, &["followup"], json!({ "turn": 2 })).await, json!({}), "a clean tree is left alone");
            Some(0)
        }));
        let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
        let state = finish(&mut runtime, "w").await;
        let item = &state.items["one"];
        assert_eq!(item.phase, Phase::Done, "{name}: {item:?}");
        assert_eq!(item.iteration, 0, "{name}: asking costs no attempt");
        assert_eq!(std::fs::read_to_string(dir.path().join("asked")).unwrap(), format!("{ASK_TO_COMMIT}: result.txt. {ASK_TO_COMMIT_THEN}"), "{name}");
    }
}

/// ov-2213: one that still hasn't committed after being asked twice isn't asked again, and its step fails as before,
/// with its work kept.
#[tokio::test]
async fn ov_2213_a_build_that_never_commits_is_asked_twice_then_fails_with_its_work_kept() {
    for name in ["claude", "codex"] {
        let (dir, mut runtime, fake) = native_agent("pass", name).await;
        fake.agents().before("build", step(|agent| async move {
            std::fs::write(agent.path("result.txt"), "never committed").unwrap();
            let mut said = String::new();
            for turn in 0..3 {
                let reply = agent.ask("Stop", &["followup"], json!({ "turn": turn })).await;
                said.push_str(if reply["followup_message"].as_str().is_some_and(|m| m.starts_with(ASK_TO_COMMIT)) { "asked " } else { "left " });
            }
            std::fs::write(agent.shared("said"), said).unwrap();
            agent.sleep(Duration::from_secs(30)).await;
            Some(0)
        }));
        let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
        let state = finish(&mut runtime, "w").await;
        let item = &state.items["one"];
        assert_eq!(std::fs::read_to_string(dir.path().join("said")).unwrap(), "asked asked left ", "{name}");
        assert_eq!(item.phase, Phase::Failed, "{name}: {item:?}");
        assert!(item.failure.as_deref().unwrap().contains("changes it hadn't committed: result.txt"), "{name}: {item:?}");
        assert_eq!(std::fs::read_to_string(runtime.item_tree("w", "one").join("result.txt")).unwrap(), "never committed", "{name}");
    }
}
