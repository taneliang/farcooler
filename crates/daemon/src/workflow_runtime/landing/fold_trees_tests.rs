//! Finished landing groups release their checkout when it can be safely removed.
use super::*;
use super::coding_verbs_tests::{at_join, batched_push, command, lander, outbox, phase_of, reopened, until};

/// The group a ticket ran in, live or archived.
fn group_of(state: &State) -> String {
    state.items.iter().find(|(_, i)| i.group_of.is_some()).map(|(id, _)| id.clone())
        .or_else(|| state.archive.iter().find(|(_, a)| a.group.is_some()).map(|(id, _)| id.clone()))
        .expect("a group ran")
}
async fn branch_exists(runtime: &Runtime, workspace: &str, item: &str) -> bool {
    let branch = format!("refs/heads/wf-{}", &digest(&(workspace, item))[4..]);
    crate::git::git(&runtime.repository(), &["rev-parse", "--verify", "--quiet", &branch]).await.unwrap().ok
}
fn ignore_build_output(runtime: &Runtime) {
    let info = runtime.repository().join(".git/info");
    std::fs::create_dir_all(&info).unwrap();
    std::fs::write(info.join("exclude"), "target/\n/apps/android/app/build/\n").unwrap();
}

// A real checkout and mirror in the layout SwiftPM uses. Use a local donor
// repository so the landing fixture and its dependency are both offline.
pub(in crate::workflow_runtime) const SWIFTPM_CACHE: &str = r#"
import json, os, pathlib, subprocess, sys
cache = pathlib.Path(sys.argv[1]) / 'apps/macos/.build'
mirror = cache / 'repositories/Fixture-1234abcd'
checkout = cache / 'checkouts/Fixture'
for path in (mirror, checkout):
    path.parent.mkdir(parents=True, exist_ok=True)
env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
git = lambda *args: subprocess.check_output(['/usr/bin/git', *args], env=env, text=True).strip()
donor = pathlib.Path(__file__).with_name('swiftpm-source')
if not donor.exists():
    git('init', '--quiet', '-b', 'main', str(donor))
    git('-C', str(donor), '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
        '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
        'commit', '--quiet', '--allow-empty', '-m', 'SwiftPM dependency')
git('clone', '--quiet', '--mirror', str(donor), str(mirror))
git('clone', '--quiet', '--shared', str(mirror), str(checkout))
location = 'https://example.invalid/Fixture'
git('-C', str(mirror), 'config', 'remote.origin.url', location)
revision = git('-C', str(checkout), 'rev-parse', 'HEAD')
pin = dict(identity='fixture', location=location)
(cache / 'workspace-state.json').write_text(json.dumps(dict(object=dict(dependencies=[
    dict(subpath='Fixture', packageRef=dict(**pin, kind='remoteSourceControl'),
         state=dict(name='sourceControlCheckout', checkoutState=dict(revision=revision)))
]))))
(cache.parent / 'Package.resolved').write_text(json.dumps(dict(pins=[dict(**pin, state=dict(revision=revision))])))
(cache / 'fixture-output').write_bytes(b'x' * 1048576)
"#;

fn swiftpm_fixture(dir: &Path, runtime: &Runtime) -> PathBuf {
    let repo = runtime.repository();
    let exclude = repo.join(".git/info/exclude");
    let mut rules = OpenOptions::new().create(true).append(true).open(exclude).unwrap();
    use std::io::Write;
    writeln!(rules, "\n/apps/macos/.build/\n/apps/macos/Package.resolved").unwrap();
    let script = dir.join("swiftpm-cache.py");
    std::fs::write(&script, SWIFTPM_CACHE).unwrap();
    script
}

fn cache_during_gate(dir: &Path, runtime: &Runtime) {
    let fixture = swiftpm_fixture(dir, runtime);
    let fixture = fixture.to_string_lossy().into_owned();
    use super::scripted_adapter::{step, Adapter};
    Adapter::of(dir).before("gate", step(move |call| {
        let fixture = fixture.clone();
        async move {
            let tree = call.tree.to_string_lossy().into_owned();
            match call.tool("/usr/bin/python3", &[&fixture, &tree]).await { Ok(Some(0)) => None, _ => Some(1) }
        }
    }));
}

fn seed_swiftpm_cache(dir: &Path, runtime: &Runtime, tree: &Path) {
    assert!(std::process::Command::new("/usr/bin/python3")
        .arg(swiftpm_fixture(dir, runtime)).arg(tree).status().unwrap().success());
}

fn report_release(runtime: &Runtime, item: &str, outcome: &str) {
    let record = runtime.store.workflow_cleanups("w").unwrap().into_iter().rev()
        .find(|record| record.effect.item == item && record.effect.directory.is_none()).unwrap();
    let result = record.result.unwrap();
    assert!(result.bytes_freed > 1048576, "{result:?}");
    println!("{outcome}: freed {} bytes", result.bytes_freed);
}
fn trees(runtime: &Runtime) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(&runtime.root).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with("tree-")).collect();
    names.sort();
    names
}

#[tokio::test]
async fn an_interrupted_fold_checkout_retries_without_stranding_the_group() {
    use std::os::unix::fs::PermissionsExt;
    struct RestoreGit;
    impl Drop for RestoreGit {
        fn drop(&mut self) { crate::git::PROGRAM.with(|p| *p.borrow_mut() = None); }
    }

    let (dir, mut runtime) = lander("pass").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    let wrapper = dir.path().join("git-interrupt-checkout.py");
    let marker = dir.path().join("checkout-interrupted");
    std::fs::write(&wrapper, format!(r#"#!/usr/bin/python3
import os, pathlib, subprocess, sys
args = sys.argv[1:]
marker = pathlib.Path({marker:?})
if not marker.exists():
    if args[:2] == ['worktree', 'add'] and '--no-checkout' not in args:
        # A killed worktree add can leave Git's initializing lock behind.
        subprocess.check_call(['/usr/bin/git', *args[:2], '--no-checkout',
                               '--lock', '--reason', 'initializing', *args[2:]])
    elif args[:1] != ['read-tree']:
        os.execv('/usr/bin/git', ['/usr/bin/git', *args])
    marker.write_text('interrupted')
    sys.exit(128)
os.execv('/usr/bin/git', ['/usr/bin/git', *args])
"#, marker = marker.to_str().unwrap())).unwrap();
    std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
    let _restore = RestoreGit;
    crate::git::PROGRAM.with(|p| *p.borrow_mut() = Some(wrapper.into_os_string()));

    assert!(command(&runtime, Command::Queue { item: "one".into() }).result.is_ok());
    let state = until(&mut runtime, |s| matches!(phase_of(s, "one"), Some(Phase::Done | Phase::Failed))).await;
    assert!(marker.exists(), "the checkout fault was exercised");
    assert_eq!(phase_of(&state, "one"), Some(Phase::Done));
    assert_eq!(outbox(&runtime, StageKind::Fold), 2);
    assert_eq!(outbox(&runtime, StageKind::Build), 1);
}

#[tokio::test]
async fn a_landed_group_releases_build_output_instead_of_parking_it() {
    let (dir, mut runtime) = lander("build").await;
    ignore_build_output(&runtime);
    cache_during_gate(dir.path(), &runtime);
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    let state = until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    let first = group_of(&state);
    assert_eq!(phase_of(&state, &first), Some(Phase::Done), "the landed group stays on the board");
    let tree = runtime.item_tree("w", &first);
    assert!(!tree.exists(), "the landed checkout is released: {}", runtime.read_plan_get("w").unwrap()["landing_tree_holds"]);
    report_release(&runtime, &first, "landed");
    assert!(branch_exists(&runtime, "w", &first).await, "its commits aren't merged into the local checkout, so its branch stays");
    let listed = adapters::git(&runtime.repository(), &["worktree", "list", "--porcelain"]).await.unwrap();
    assert!(!listed.contains(tree.to_str().unwrap()), "the checkout is unregistered: {listed}");

    at_join(&mut runtime, "two", &definition).await;
    command(&runtime, Command::Queue { item: "two".into() });
    until(&mut runtime, |s| phase_of(s, "two") == Some(Phase::Done)).await;
    assert_eq!(std::fs::read_to_string(dir.path().join("marker")).unwrap(), "cold\ncold\n",
        "ended groups release output instead of caching it for another run");
    assert!(std::fs::read_dir(&runtime.root).unwrap().all(|e|
        !e.unwrap().file_name().to_string_lossy().starts_with("build-")), "no ended output is parked");
    let records = runtime.store.workflow_cleanups("w").unwrap();
    let cleanup = records.iter().find(|r| r.effect.item == first && r.effect.directory.is_none()).expect("group cleanup recorded");
    assert!(cleanup.result.as_ref().unwrap().bytes_freed > 1);
    assert_eq!(trees(&runtime).len(), 2, "only the builder checkouts remain");
}

fn folder_name_of(item: &str) -> String { adapters::folder_name(&digest(&("w", item))) }

#[tokio::test]
async fn recovery_preserves_an_unowned_legacy_trees_files_and_detached_commits() {
    let (_dir, runtime) = lander("pass").await;
    let repo = runtime.repository();
    let tree = runtime.root.join(format!("tree-{}", digest(&("w", "long-gone"))));
    adapters::git(&repo, &["worktree", "add", "--detach", tree.to_str().unwrap(), "HEAD"]).await.unwrap();
    adapters::git(&tree, &["-c", "commit.gpgsign=false", "-c", "user.name=Test",
        "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "legacy work"]).await.unwrap();
    let head = adapters::git(&tree, &["rev-parse", "HEAD"]).await.unwrap();
    std::fs::write(tree.join("personal-notes"), b"keep notes").unwrap();
    std::fs::create_dir(tree.join("target")).unwrap();
    std::fs::write(tree.join("target/output"), b"unknown policy").unwrap();
    let root = runtime.root.clone();
    drop(runtime);
    let mut runtime = reopened(&root);
    runtime.pump(10).await.unwrap();
    assert!(tree.exists(), "a legacy name alone is not permission to discard a tree");
    assert_eq!(std::fs::read(tree.join("personal-notes")).unwrap(), b"keep notes");
    assert_eq!(std::fs::read(tree.join("target/output")).unwrap(), b"unknown policy");
    assert_eq!(adapters::git(&tree, &["rev-parse", "HEAD"]).await.unwrap(), head);
    let listed = adapters::git(&repo, &["worktree", "list", "--porcelain"]).await.unwrap();
    assert!(listed.contains(tree.to_str().unwrap()), "the detached commit keeps its worktree reference");
}

#[tokio::test]
async fn a_failed_group_releases_its_landing_tree_and_reports_the_bytes() {
    let (dir, mut runtime) = lander("gate-fail").await;
    cache_during_gate(dir.path(), &runtime);
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    let state = until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Failed)).await;
    let group = group_of(&state);
    assert_eq!(phase_of(&state, &group), Some(Phase::Failed), "the failed group stays on the board");
    assert!(!runtime.item_tree("w", &group).exists(), "the failed landing must release its tree: {}",
        runtime.read_plan_get("w").unwrap()["landing_tree_holds"]);
    report_release(&runtime, &group, "failed");
    assert!(runtime.item_tree("w", "one").join(".git").is_file(), "the builder's tree stays");
    assert!(branch_exists(&runtime, "w", &group).await, "the landing branch keeps the commits");
    let view = runtime.read_get("w").unwrap();
    assert!(view["build_cleanup"].as_array().unwrap().iter().any(|record|
        record["effect"]["item"] == group && record["result"]["bytes_freed"].as_u64().is_some_and(|bytes| bytes > 0)));

}

/// The open-file check reads the whole tree, so there is time to save a file or take a lock before the files go.
async fn a_change_during_the_open_file_check_keeps_the_tree(change: &str, why: &str) {
    let (dir, mut runtime) = lander("gate-fail").await;
    // `lsof`, asked for the tree: its last argument. It finds nothing open, but the tree is changed by then.
    let program = dir.path().join("lsof");
    std::fs::write(&program, format!("#!/bin/sh\nfor tree; do :; done\n\
        case \"$tree\" in */tree-*) [ -e \"$tree/.git\" ] && {{ {change}; }} >/dev/null 2>&1;; esac\nexit 1\n")).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    runtime.seams.cleanup_test_probe = Some(build_cleanup::CleanupTestProbe { program, walking: Default::default() });
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    let state = until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Failed)).await;
    let group = group_of(&state);
    let tree = runtime.item_tree("w", &group);
    let result = runtime.store.workflow_cleanups("w").unwrap().into_iter()
        .filter(|record| record.effect.item == group && record.effect.directory.is_none())
        .find_map(|record| record.result.filter(|result| result.retained_tree.is_some()))
        .expect("the tree is kept, and the board says so");
    assert!(result.retry && result.bytes_freed == 0, "{result:?}");
    assert_eq!(result.skipped, [why]);
    assert!(tree.join(".git").is_file() && has_every_tracked_file(&tree).await, "no file of the tree went");
    if change.contains("OWNERS-EDIT") {
        assert_eq!(std::fs::read_to_string(tree.join("OWNERS-EDIT.txt")).unwrap(), "keep\n");
    }
}
async fn has_every_tracked_file(tree: &Path) -> bool {
    adapters::git(tree, &["ls-files", "--deleted"]).await.unwrap().is_empty()
}

#[tokio::test]
async fn a_file_saved_during_the_open_file_check_keeps_the_landing_tree() {
    a_change_during_the_open_file_check_keeps_the_tree("echo keep > \"$tree/OWNERS-EDIT.txt\"",
        "landing worktree has local changes or Git could not verify it").await;
}

#[tokio::test]
async fn a_lock_taken_during_the_open_file_check_keeps_the_landing_tree() {
    a_change_during_the_open_file_check_keeps_the_tree("git -C \"$tree\" worktree lock \"$tree\"",
        "landing worktree is locked in Git").await;
}

/// The fold tree of a group that is still working stays, and so does a run's tree under the old name while the run
/// is live. An unowned old-name tree stays too: recovery cannot guess its policy or ownership.
/// Unknown leftovers from earlier deletion implementations also remain.
#[tokio::test]
async fn recovery_keeps_unowned_live_and_unknown_discarded_trees() {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    let repo = runtime.repository();
    let base = adapters::git(&repo, &["rev-parse", "HEAD"]).await.unwrap();
    let orphan = runtime.root.join(format!("tree-{}", digest(&("w", "long-gone"))));
    let live = runtime.root.join(format!("tree-{}", digest(&("w", "one"))));
    for tree in [&orphan, &live] {
        adapters::git(&repo, &["worktree", "add", "--detach", tree.to_str().unwrap(), &base]).await.unwrap();
    }
    let unknown = runtime.root.join(format!("tree-{}", folder_name_of("not-on-this-board")));
    adapters::git(&repo, &["worktree", "add", "--detach", unknown.to_str().unwrap(), &base]).await.unwrap();
    let trash = runtime.root.join("trash-left-by-a-crash");
    std::fs::create_dir_all(trash.join("deep")).unwrap();

    let root = runtime.root.clone();
    drop(runtime);
    let mut runtime = reopened(&root);
    runtime.pump(10).await.unwrap();
    assert!(orphan.exists(), "without an owner and cleanup record even a clean old-name tree stays");
    assert!(live.exists(), "a live run's old-name tree stays");
    assert!(unknown.exists(), "a current-name tree no state knows of is left alone");
    let listed = adapters::git(&repo, &["worktree", "list", "--porcelain"]).await.unwrap();
    assert!(listed.contains(orphan.to_str().unwrap()), "{listed}");
    assert!(trash.exists(), "unknown leftovers are not permission to delete source");
}

#[tokio::test]
async fn a_split_group_releases_its_tree_after_rejection() {
    let (_dir, mut runtime) = lander("batch-fail").await;
    let definition = batched_push(&runtime, "any", 5000);
    for item in ["x", "a", "b"] { at_join(&mut runtime, item, &definition).await; }
    for item in ["x", "a", "b"] { command(&runtime, Command::Queue { item: item.into() }); }
    let state = runtime.state("w").unwrap().unwrap();
    let split = state.items["a"].grouped_in.clone().unwrap();
    assert_eq!(state.items[&split].members.len(), 2);
    for item in ["x", "a", "b"] {
        until(&mut runtime, |s| phase_of(s, item) == Some(Phase::Done)).await;
    }
    assert!(!runtime.item_tree("w", &split).exists(), "the rejected parent checkout is released");
}

#[tokio::test]
async fn a_cancelled_group_keeps_its_output_until_the_running_effect_settles() {
    let (dir, mut runtime, group, tree) = super::build_cleanup_tests::building_group(None).await;
    super::build_cleanup_tests::review_built_group(&mut runtime, &group).await;
    seed_swiftpm_cache(dir.path(), &runtime, &tree);
    let archive = super::build_cleanup_tests::seed_nextest_archive(&tree);
    let bytes = archive.metadata().unwrap().len();
    let open = File::open(tree.join(".git")).unwrap();
    command(&runtime, Command::Cancel { item: group.clone(), reason: None });
    let active = runtime.tree_lock(&tree).try_read_owned().unwrap();
    runtime.release_builds(&["w".into()]).await.unwrap();
    assert!(archive.exists(), "an in-flight gate still owns the tree");
    drop(active);
    runtime.release_builds(&["w".into()]).await.unwrap();
    assert!(archive.exists(), "an open file protects the entire landing tree");
    let plan = runtime.read_plan_get("w").unwrap();
    let hold = &plan["landing_tree_holds"][0];
    assert_eq!(hold["path"], tree.to_str().unwrap());
    assert!(hold["bytes"].as_u64().unwrap() > bytes);
    let reason = hold["reasons"][0].as_str().unwrap();
    assert!(reason.contains("farcooler") && reason.contains(&format!("PID {}", std::process::id())), "{reason}");
    println!("cancelled hold: {} bytes, {reason}", hold["bytes"]);
    let orphan_retries = runtime.release_orphan_builds(std::slice::from_ref(&tree)).await.unwrap();
    assert!(orphan_retries.is_empty(), "the queued landing cleanup owns the retry");
    // A still-blocked retry keeps the first inventory even if ignored output changes.
    std::fs::OpenOptions::new().append(true).open(&archive).unwrap().set_len(bytes + 4096).unwrap();
    runtime.release_builds_at(&["w".into()], now() + 16_000, || Ok(())).await.unwrap();
    assert_eq!(runtime.read_plan_get("w").unwrap()["landing_tree_holds"][0], *hold);
    drop(open);
    // The service loop's retry comes on its clock, which this test moves as it waits.
    let clock = crate::clock::TestClock::new();
    runtime.on_clock(&clock);
    let reader = runtime.exec.clone();
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move { runtime.run(shutdown).await.unwrap(); runtime });
    let released = || { clock.advance(Duration::from_secs(1)); !tree.exists() };
    assert!(wait_until(tokio::time::Instant::now() + Duration::from_secs(59), Duration::from_millis(20), released).await,
        "cancelled landing stayed: {}", reader.read_plan_get("w").unwrap()["landing_tree_holds"]);
    stop.send(true).unwrap();
    let runtime = task.await.unwrap();
    assert!(!tree.exists(), "the cancelled checkout is released once idle");
    report_release(&runtime, &group, "cancelled after file close");
    assert!(runtime.read_plan_get("w").unwrap()["landing_tree_holds"].is_null());
    let board = runtime.wire_command("w", "owner", farcooler_protocol::workflow_commands::Action::Get).unwrap();
    assert!(board["build_cleanup"].as_array().unwrap().iter().any(|r|
        r["effect"]["item"] == group && r["result"]["bytes_freed"].as_u64().is_some_and(|freed| freed > bytes)));
}

#[tokio::test]
async fn restart_revisits_a_landing_tree_the_old_engine_settled_as_retained() {
    let (dir, mut runtime, group, tree) = super::build_cleanup_tests::building_group(None).await;
    super::build_cleanup_tests::review_built_group(&mut runtime, &group).await;
    seed_swiftpm_cache(dir.path(), &runtime, &tree);
    command(&runtime, Command::Cancel { item: group.clone(), reason: None });
    let state = runtime.state("w").unwrap().unwrap();
    assert_eq!(phase_of(&state, &group), Some(Phase::Cancelled));
    let store = &runtime.store;
    for record in store.workflow_pending_cleanups("w").unwrap().into_iter().filter(|r| r.effect.item == group) {
        assert!(store.workflow_cleanup_begin(&record.effect, None).unwrap());
        store.workflow_cleanup_result(&record.effect, &Default::default()).unwrap();
    }
    let previous = farcooler_workflow::cleanup::CleanupEffect {
        id: digest(&("group-tree-release/v2", "w", &group)), workspace: "w".into(), item: group.clone(),
        revision: state.revision, run: String::new(), restart: None, tree: None, folders: Vec::new(),
        uncertain: false, directory: None,
    };
    store.workflow_cleanup_enqueue(&previous).unwrap();
    assert!(store.workflow_cleanup_begin(&previous, None).unwrap());
    store.workflow_cleanup_result(&previous, &farcooler_workflow::cleanup::CleanupResult {
        skipped: vec!["cleanup unavailable: runtime I/O: landing tree contains Git metadata".into()],
        ..Default::default()
    }).unwrap();
    assert!(tree.is_dir());
    let root = runtime.root.clone();
    drop(runtime);
    let mut runtime = reopened(&root);
    runtime.pump(100).await.unwrap();
    assert!(!tree.exists(), "{}", runtime.read_plan_get("w").unwrap()["landing_tree_holds"]);
    report_release(&runtime, &group, "restart");
}

#[tokio::test]
async fn a_nested_checkout_with_local_work_keeps_the_landing_tree() {
    let (dir, mut runtime, group, tree) = super::build_cleanup_tests::building_group(None).await;
    super::build_cleanup_tests::review_built_group(&mut runtime, &group).await;
    seed_swiftpm_cache(dir.path(), &runtime, &tree);
    let notes = tree.join("apps/macos/.build/checkouts/Fixture/local-notes");
    std::fs::write(&notes, b"keep").unwrap();
    command(&runtime, Command::Cancel { item: group, reason: None });
    runtime.pump(100).await.unwrap();
    assert_eq!(std::fs::read(notes).unwrap(), b"keep");
    let plan = runtime.read_plan_get("w").unwrap();
    assert!(plan["landing_tree_holds"][0]["reasons"][0].as_str().unwrap().contains("unverified Git metadata"));
}

async fn interrupted_group_recovery(missing_git_link: bool, missing_result: bool) {
    let (_dir, mut runtime, group, tree) = super::build_cleanup_tests::building_group(None).await;
    super::build_cleanup_tests::review_built_group(&mut runtime, &group).await;
    let archive = super::build_cleanup_tests::seed_nextest_archive(&tree);
    std::fs::write(tree.join("notes"), b"keep").unwrap();
    command(&runtime, Command::Cancel { item: group.clone(), reason: None });
    let record = runtime.store.workflow_cleanups("w").unwrap().into_iter().rev()
        .find(|r| r.effect.item == group).unwrap();
    if missing_result {
        let crash = runtime.release_builds_checked(&["w".into()], || Err(Error::Refused("simulated crash"))).await;
        assert!(crash.is_err());
        assert!(!archive.exists());
    } else {
        assert!(runtime.store.workflow_cleanup_begin(&record.effect, None).unwrap());
        if missing_git_link { std::fs::remove_file(tree.join(".git")).unwrap(); }
    }
    let root = runtime.root.clone();
    drop(runtime);
    let mut runtime = reopened(&root);
    runtime.pump(100).await.unwrap();
    assert_eq!(std::fs::read(tree.join("notes")).unwrap(), b"keep");
    assert_eq!(archive.exists(), missing_git_link, "only a linked checkout can verify its index");
    let records = runtime.store.workflow_cleanups("w").unwrap();
    let result = records.iter().find(|r| r.effect.id == record.effect.id).unwrap().result.as_ref().unwrap();
    assert!(!result.retry, "{result:?}");
    assert_eq!(result.bytes_freed, 0, "remaining bytes cannot reconstruct the interrupted total");
    assert!(result.skipped.iter().any(|s| s.contains("bytes freed unknown")), "{result:?}");
    let board = runtime.wire_command("w", "owner", farcooler_protocol::workflow_commands::Action::Get).unwrap();
    assert!(board["build_cleanup"].as_array().unwrap().iter().any(|r|
        r["effect"]["id"] == record.effect.id && r["result"]["skipped"].to_string().contains("bytes freed unknown")));
    runtime.pump(100).await.unwrap();
    assert_eq!(runtime.store.workflow_cleanups("w").unwrap().len(), records.len());
}

#[tokio::test]
async fn recovery_retries_interrupted_group_output_cleanup() { interrupted_group_recovery(false, false).await; }

#[tokio::test]
async fn recovery_preserves_partly_deleted_group_without_git_link() { interrupted_group_recovery(true, false).await; }

#[tokio::test]
async fn recovery_keeps_unknown_bytes_after_group_output_was_removed() { interrupted_group_recovery(false, true).await; }
