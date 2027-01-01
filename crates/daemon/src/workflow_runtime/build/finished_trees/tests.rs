//! Each test runs a card's ticket to done in a worktree the engine made, then sweeps at a time it names.
use super::*;
use crate::workflow_runtime::coding_tests::{configured, rerun_command, rerun_tree};
use crate::workflow_runtime::landing::fold_trees_tests::SWIFTPM_CACHE;
use crate::workflow_runtime::tests::finish;
use farcooler_protocol::v1::TerminalIntent;
use farcooler_store::models::{Actor, TaskStatus};

struct Done {
    _dir: tempfile::TempDir,
    runtime: Runtime,
    workspace: String,
    repository: Uuid,
    key: String,
    card: Uuid,
    tree: PathBuf,
}

/// A card on a board, its ticket run to done in a worktree under the folder Far Cooler keeps them in.
async fn done() -> Done { done_in(true).await }

async fn done_in(named: bool) -> Done { done_with(named, None).await }

/// `older`: the branch was there before the ticket, and whether a person's worktree for it was too.
async fn done_with(named: bool, older: Option<bool>) -> Done {
    let (dir, mut runtime) = configured(false, "pass").await;
    let repo = runtime.repository();
    let host = Uuid::now_v7();
    let root = runtime.store.create_repository_root(host, repo.to_str().unwrap(), 0).unwrap();
    let repository = runtime.store.create_repository(host, root.id, "finished", repo.join(".git").to_str().unwrap(), "").unwrap().id;
    let board = runtime.store.create_workspace(repository, "Finished", "fi").unwrap();
    let card = runtime.store.create_task(board.id, "Finish", Actor::User).unwrap();
    let (workspace, key) = (board.id.to_string(), card.key.clone());
    let trees = dir.path().canonicalize().unwrap().join("trees");
    runtime.host = Some(WorktreeHost { dir: trees.clone(), install_id: "test".into(), locks: Default::default() });
    std::fs::write(repo.join(".git/info/exclude"), "node_modules/\ntarget/\nstore/\n*.env\n").unwrap();
    let ticket = Definition::ticket();
    let resource = Exec::item_resource(&workspace, &key);
    rerun_command(&runtime, &workspace, Command::Enqueue { item: key.clone(), initial_candidate: Some(ticket.pin()), definition: ticket,
        policy_pin: "p".into(), resource: resource.clone(), dependencies: BTreeSet::new() });
    let mut named = named.then(|| rerun_tree(&trees.join("finished"), "work", &runtime.base));
    if let (Some(tree), Some(found)) = (&mut named, older) {
        tree.adopted = true;
        adapters::git(&repo, &["branch", "work", &runtime.base]).await.unwrap();
        if found {
            std::fs::create_dir_all(Path::new(&tree.path).parent().unwrap()).unwrap();
            crate::git::create_worktree_from_branch(&repo, "work", Path::new(&tree.path)).await.unwrap();
            runtime.store.create_worktree(repository, "work", &tree.path, false).unwrap();
        }
    }
    rerun_command(&runtime, &workspace, Command::Start { never_land: false, start_load: None, item: key.clone(), definition: runtime.configured_definition().unwrap(),
        policy_pin: "p".into(), resource, dependencies: BTreeSet::new(), initial_candidate: None, models: Default::default(),
        tree: named.clone().map(Box::new), with: vec![] });
    let state = finish(&mut runtime, &workspace).await;
    assert!(state.items.get(&key).is_none_or(|item| item.phase == Phase::Done), "{:?}", state.items.get(&key));
    let tree = named.map_or_else(|| runtime.item_tree(&workspace, &key), |tree| PathBuf::from(tree.path));
    std::fs::create_dir_all(tree.join("web/node_modules/dep")).unwrap();
    std::fs::write(tree.join("web/node_modules/dep/index.js"), "made again").unwrap();
    std::fs::create_dir(tree.join("store")).unwrap();
    let done = Done { _dir: dir, runtime, workspace, repository, key, card: card.id, tree };
    assert_eq!(done.runtime.store.get_task(card.id).unwrap().status, TaskStatus::Done);
    done
}

impl Done {
    /// A day after the ticket was done, and `extra` milliseconds.
    fn a_day_later(&self, extra: i64) -> i64 {
        self.runtime.store.get_task(self.card).unwrap().status_since + KEPT_FOR_MS + extra
    }
    /// Sweep as the runner does, as if no sweep had been before it.
    async fn sweep(&self, now_ms: i64) {
        let trees = self.runtime.finished_trees(now_ms).await.unwrap();
        assert!(!self.runtime.remove_finished_trees(trees, now_ms, self.runtime.clock.now()).await);
    }
    /// What Plan says of this tree now.
    fn why(&self) -> String {
        let holds = self.runtime.finished_tree_holds(&self.workspace, crate::workflow_runtime::now());
        holds.iter().find(|hold| hold["path"] == self.path()).and_then(|hold| hold["why"].as_str()).unwrap_or_default().to_string()
    }
    fn plan(&self) -> serde_json::Value {
        self.runtime.read_plan_get(&self.workspace).unwrap()["finished_tree_holds"].clone()
    }
    fn reopen(&self) {
        rerun_command(&self.runtime, &self.workspace, Command::Reopen { item: self.key.clone(), definition: Definition::ticket(),
            policy_pin: "p".into(), resource: Exec::item_resource(&self.workspace, &self.key) });
    }
    /// Sweep a day later, and find everything still there, with this reason.
    async fn is_kept(&self, reason: &str) {
        self.sweep(self.a_day_later(0)).await;
        assert!(self.why().contains(reason), "{:?}", self.why());
        assert!(self.tree.join("web/node_modules/dep/index.js").exists(), "kept whole");
        assert!(self.is_listed().await);
    }
    async fn git(&self, args: &[&str]) { adapters::git(&self.runtime.repository(), args).await.unwrap(); }
    fn path(&self) -> &str { self.tree.to_str().unwrap() }
    async fn is_listed(&self) -> bool {
        crate::git::list_worktrees(&self.runtime.repository()).await.unwrap().iter().any(|listed| Path::new(&listed.path) == self.tree)
    }
    async fn commit(&self) -> String { adapters::git(&self.tree, &["rev-parse", "HEAD"]).await.unwrap() }
}

#[tokio::test]
async fn a_done_tickets_worktree_goes_after_a_day_and_its_branch_and_commits_stay() {
    let done = done().await;
    let commit = done.commit().await;
    done.sweep(done.a_day_later(-1)).await;
    assert!(done.tree.join("web/node_modules/dep/index.js").exists(), "a millisecond under a day");
    assert!(done.why().contains("less than a day ago"), "{}", done.why());
    let holds = done.runtime.read_plan_get(&done.workspace).unwrap()["finished_tree_holds"].clone();
    assert_eq!(holds, serde_json::json!([{"path": done.tree, "tickets": [done.key], "why": done.why()}]));
    done.sweep(done.a_day_later(0)).await;
    assert!(!done.tree.exists(), "{}", done.why());
    assert!(!done.is_listed().await);
    assert!(done.runtime.read_plan_get(&done.workspace).unwrap()["finished_tree_holds"].is_null());
    assert_eq!(std::fs::read_dir(done.tree.parent().unwrap()).unwrap().count(), 0, "nothing is left beside it");
    assert_eq!(adapters::git(&done.runtime.repository(), &["rev-parse", "refs/heads/work"]).await.unwrap(), commit);
}

#[tokio::test]
async fn plan_lists_a_worktree_that_landed_since_the_last_sweep() {
    let done = done().await;
    assert_eq!(done.plan(), serde_json::json!([{"path": done.tree, "tickets": [done.key], "why": YOUNG}]));
    let holds = done.runtime.finished_tree_holds(&done.workspace, done.a_day_later(0));
    assert_eq!(holds[0]["why"], NOT_LOOKED, "a day on, before any sweep");
}

#[tokio::test]
async fn plan_drops_a_reopened_tickets_worktree_at_once() {
    let done = done().await;
    std::fs::write(done.tree.join("notes.txt"), "mine").unwrap();
    done.is_kept("changes that aren't committed").await;
    assert!(!done.plan().is_null());
    done.reopen();
    assert!(done.plan().is_null(), "{}", done.plan());
}

#[tokio::test]
async fn a_private_worktree_goes_too() {
    let done = done_in(false).await;
    done.sweep(done.a_day_later(0)).await;
    assert!(!done.tree.exists(), "{}", done.why());
}

#[tokio::test]
async fn one_with_changes_is_kept_whole_and_goes_once_they_are_gone() {
    let done = done().await;
    std::fs::write(done.tree.join("notes.txt"), "mine").unwrap();
    done.is_kept("changes that aren't committed").await;
    let holds = done.runtime.read_plan_get(&done.workspace).unwrap()["finished_tree_holds"].clone();
    assert!(holds[0]["why"].as_str().unwrap().contains("changes that aren't committed"), "{holds}");
    assert!(done.runtime.read_plan_get("another").unwrap()["finished_tree_holds"].is_null());
    std::fs::remove_file(done.tree.join("notes.txt")).unwrap();
    done.runtime.finished_trees.0.lock().unwrap().kept.clear();
    done.sweep(done.a_day_later(0)).await;
    assert!(!done.tree.exists(), "{}", done.why());
}

#[tokio::test]
async fn one_with_an_unknown_ignored_file_is_kept_and_the_file_is_named() {
    let done = done().await;
    std::fs::write(done.tree.join("store/keys"), "only here").unwrap();
    done.is_kept("doesn't know: store/keys").await;
    std::fs::remove_file(done.tree.join("store/keys")).unwrap();
    std::fs::write(done.tree.join("web/local.env"), "only here").unwrap();
    done.runtime.finished_trees.0.lock().unwrap().kept.clear();
    done.is_kept("doesn't know: web/local.env").await;
}

#[tokio::test]
async fn one_in_use_is_kept() {
    let done = done().await;
    let open = File::open(done.tree.join("web/node_modules/dep/index.js")).unwrap();
    done.is_kept("open files under folder").await;
    drop(open);
}

#[tokio::test]
async fn one_with_a_terminal_in_it_is_kept() {
    let done = done().await;
    let row = done.runtime.store.list_worktrees_for_repository(done.repository).unwrap().into_iter()
        .find(|row| Path::new(&row.worktree_path) == done.tree).unwrap();
    done.runtime.store.create_terminal(row.id, "shell", "shell", TerminalIntent::Running, 80, 24).unwrap();
    done.is_kept("a terminal is open").await;
}

#[tokio::test]
async fn one_whose_commits_no_branch_holds_is_kept() {
    let done = done().await;
    adapters::git(&done.tree, &["checkout", "--quiet", "--detach"]).await.unwrap();
    done.is_kept("no branch is checked out").await;
}

#[tokio::test]
async fn a_ticket_reopened_before_the_day_is_up_keeps_its_worktree() {
    let done = done().await;
    let due = done.a_day_later(0);
    let listed = done.runtime.finished_trees(due).await.unwrap().remove(0);
    done.reopen();
    assert_ne!(done.runtime.store.get_task(done.card).unwrap().status, TaskStatus::Done);
    done.sweep(due + KEPT_FOR_MS).await;
    assert!(done.tree.join("web/node_modules/dep/index.js").exists() && done.is_listed().await);
    // Reopened after the sweep listed it, but before it was removed.
    let why = done.runtime.remove_finished_tree(&listed, due + KEPT_FOR_MS).await.unwrap_err();
    assert!(why.contains("reopened"), "{why}");
    assert!(done.tree.join("web/node_modules/dep/index.js").exists() && done.is_listed().await);
}

const NO_RECORD: &str = "the engine has no record of making this folder";

#[tokio::test]
async fn a_persons_worktree_at_the_same_path_and_branch_is_kept_every_time_the_engine_looks() {
    let done = done().await;
    let other = done.tree.with_file_name("by-hand");
    done.git(&["worktree", "add", "-q", "-b", "by-hand", other.to_str().unwrap()]).await;
    done.git(&["worktree", "remove", "--force", done.path()]).await;
    // What `Service::adopt_branch` does: this install's owner mark, where the engine's worktree was.
    crate::git::create_worktree_from_branch(&done.runtime.repository(), "work", &done.tree).await.unwrap();
    crate::git::mark_owner(&done.tree, "test").await;
    for hour in 0..3 {
        done.runtime.finished_trees.0.lock().unwrap().kept.clear();
        done.sweep(done.a_day_later(hour * 3_600_000)).await;
        assert!(done.tree.join(".git").exists() && done.is_listed().await && other.join(".git").exists());
        assert!(done.why().contains(NO_RECORD), "{}", done.why());
    }
}

/// Git still lists the engine's worktree there, as nothing has pruned it.
#[tokio::test]
async fn a_separate_clone_at_the_path_is_kept() {
    for separate in [false, true] {
        let done = done().await;
        std::fs::remove_dir_all(&done.tree).unwrap();
        let (repo, elsewhere) = (done.runtime.repository(), done._dir.path().join("elsewhere"));
        let mut args = vec!["clone", "-q", "-b", "work"];
        // Its `.git` is then a file, as a worktree's is.
        if separate { args.extend(["--separate-git-dir", elsewhere.to_str().unwrap()]); }
        args.extend([repo.to_str().unwrap(), done.path()]);
        // The daemon's own git may not clone.
        assert!(std::process::Command::new("/usr/bin/git").args(&args).status().unwrap().success());
        assert!(done.is_listed().await);
        done.sweep(done.a_day_later(0)).await;
        assert!(done.why().contains(if separate { NO_RECORD } else { "a repository of its own" }), "{}", done.why());
        assert!(done.tree.join(".git").exists() && done.commit().await.len() == 40);
    }
}

/// The path, the branch and git's mark all match, and the folder isn't the one the run made.
#[tokio::test]
async fn a_copy_of_the_worktree_in_its_place_is_kept() {
    let done = done().await;
    let first = done.tree.with_file_name("first");
    std::fs::rename(&done.tree, &first).unwrap();
    std::fs::create_dir(&done.tree).unwrap();
    for entry in std::fs::read_dir(&first).unwrap() {
        let entry = entry.unwrap();
        std::fs::rename(entry.path(), done.tree.join(entry.file_name())).unwrap();
    }
    done.is_kept(NO_RECORD).await;
}

#[tokio::test]
async fn one_the_engine_has_no_record_of_making_is_kept_and_named() {
    for named in [true, false] {
        let done = done_in(named).await;
        let mut records = 0;
        for entry in std::fs::read_dir(done.runtime.root.join("receipts")).unwrap() {
            let path = entry.unwrap().path();
            if path.to_str().unwrap().ends_with(".made.json") { std::fs::remove_file(path).unwrap(); records += 1; }
        }
        assert_eq!(records, 1);
        done.is_kept(NO_RECORD).await;
    }
}

/// A run on a branch that was there before: the engine makes its worktree, which goes like any other, or carries on
/// in a person's, which stays.
#[tokio::test]
async fn a_worktree_made_on_an_older_branch_goes_and_one_a_run_found_there_stays() {
    for found in [false, true] {
        let done = done_with(true, Some(found)).await;
        if found {
            done.is_kept(NO_RECORD).await;
        } else {
            done.sweep(done.a_day_later(0)).await;
            assert!(!done.tree.exists() && !done.is_listed().await, "{}", done.why());
            done.git(&["rev-parse", "--verify", "refs/heads/work"]).await;
        }
    }
}

/// Git won't remove one of these without `--force`, and the engine doesn't either.
#[tokio::test]
async fn one_with_a_submodule_is_kept_whole() {
    let done = done().await;
    let record = adapters::git(&done.tree, &["rev-parse", "--absolute-git-dir"]).await.unwrap();
    std::fs::create_dir_all(Path::new(&record).join("modules/dep")).unwrap();
    done.is_kept("it has submodules").await;
}

/// Git would stop partway at it.
#[tokio::test]
async fn one_with_files_the_runner_cant_delete_is_kept_whole() {
    use std::os::unix::fs::PermissionsExt;
    if rustix::process::geteuid().is_root() { return; }
    let done = done().await;
    let held = done.tree.join("web/node_modules/dep");
    let mode = |mode| std::fs::set_permissions(&held, std::fs::Permissions::from_mode(mode)).unwrap();
    mode(0o500);
    done.is_kept("can't delete what is in").await;
    mode(0o700);
}

/// ov-1965's: an older removal lost `.git`. Nothing can say what the rest is, so it stays, and the log says so.
#[tokio::test]
async fn one_an_older_removal_left_without_its_git_file_is_kept_and_named() {
    let done = done().await;
    std::fs::remove_file(done.tree.join(".git")).unwrap();
    done.sweep(done.a_day_later(0)).await;
    assert!(done.why().contains("its .git is gone"), "{}", done.why());
    assert!(done.tree.join("web/node_modules/dep/index.js").exists());
}

/// Sweep while the folder of worktrees is read-only: every file goes, and then the tree's own folder won't.
async fn stopped_partway(done: &Done) {
    use std::os::unix::fs::PermissionsExt;
    let holding = done.tree.parent().unwrap();
    let mode = |mode| std::fs::set_permissions(holding, std::fs::Permissions::from_mode(mode)).unwrap();
    mode(0o500);
    done.sweep(done.a_day_later(0)).await;
    mode(0o700);
    assert!(done.why().contains("could not delete"), "{}", done.why());
    assert_eq!(std::fs::read_dir(&done.tree).unwrap().count(), 1, "only .git is left");
    done.runtime.finished_trees.0.lock().unwrap().kept.clear();
}

async fn tracked(done: &Done) -> PathBuf {
    let files = adapters::git(&done.tree, &["ls-files"]).await.unwrap();
    done.tree.join(files.lines().next().expect("the fixture tracks a file"))
}

#[tokio::test]
async fn a_removal_that_stopped_partway_is_finished_by_a_later_sweep() {
    if rustix::process::geteuid().is_root() { return; }
    let done = done().await;
    stopped_partway(&done).await;
    assert!(done.is_listed().await);
    done.sweep(done.a_day_later(3_600_000)).await;
    assert!(!done.tree.exists() && !done.is_listed().await, "{}", done.why());
}

/// The runner stopped after `.git` went and before the folder did.
#[tokio::test]
async fn an_empty_folder_left_by_a_removal_goes() {
    if rustix::process::geteuid().is_root() { return; }
    let done = done().await;
    stopped_partway(&done).await;
    std::fs::remove_file(done.tree.join(".git")).unwrap();
    done.sweep(done.a_day_later(0)).await;
    assert!(!done.tree.exists() && !done.is_listed().await, "{}", done.why());
}

#[tokio::test]
async fn what_somebody_did_to_a_half_removed_tree_is_kept() {
    if rustix::process::geteuid().is_root() { return; }
    for edit in [true, false] {
        let done = done().await;
        let file = tracked(&done).await;
        stopped_partway(&done).await;
        let mine = if edit { file.clone() } else { done.tree.join("notes.txt") };
        std::fs::create_dir_all(mine.parent().unwrap()).unwrap();
        std::fs::write(&mine, "mine").unwrap();
        done.sweep(done.a_day_later(0)).await;
        assert!(done.why().contains("changes that aren't committed"), "{}", done.why());
        assert_eq!(std::fs::read_to_string(&mine).unwrap(), "mine");
        assert!(file.exists(), "the rest was put back");
        // The files are back, so one deleted now is a person's doing, and stays deleted.
        if edit { continue; }
        std::fs::remove_file(&mine).unwrap();
        std::fs::remove_file(&file).unwrap();
        done.runtime.finished_trees.0.lock().unwrap().kept.clear();
        done.sweep(done.a_day_later(0)).await;
        assert!(done.why().contains("changes that aren't committed") && !file.exists(), "{}", done.why());
    }
}

#[tokio::test]
async fn files_a_person_deleted_before_any_removal_keep_the_tree() {
    let done = done().await;
    let file = tracked(&done).await;
    std::fs::remove_file(&file).unwrap();
    done.is_kept("changes that aren't committed").await;
    let holds = done.runtime.read_plan_get(&done.workspace).unwrap()["finished_tree_holds"].clone();
    assert!(holds[0]["why"].as_str().unwrap().contains("changes that aren't committed"), "{holds}");
    assert!(done.runtime.read_plan_get("another").unwrap()["finished_tree_holds"].is_null());
    assert!(!file.exists());
}

/// A SwiftPM checkout and its mirror in an ignored `.build`, with the pins committed, as a build leaves them.
async fn swiftpm_pair(done: &Done) -> (PathBuf, PathBuf) {
    let exclude = done.runtime.repository().join(".git/info/exclude");
    let mut rules = std::fs::read_to_string(&exclude).unwrap();
    rules.push_str(".build/\n");
    std::fs::write(exclude, rules).unwrap();
    let script = done._dir.path().join("swiftpm-cache.py");
    std::fs::write(&script, SWIFTPM_CACHE).unwrap();
    assert!(std::process::Command::new("/usr/bin/python3").arg(script).arg(&done.tree).status().unwrap().success());
    adapters::git(&done.tree, &["add", "apps/macos/Package.resolved"]).await.unwrap();
    commit_in(&done.tree, "pins").await;
    let cache = done.tree.join("apps/macos/.build");
    (cache.join("checkouts/Fixture"), cache.join("repositories/Fixture-1234abcd"))
}

async fn commit_in(repo: &Path, message: &str) {
    adapters::git(repo, &["-c", "user.name=Person", "-c", "user.email=person@example.invalid", "-c", "commit.gpgsign=false",
        "commit", "--quiet", "--allow-empty", "-m", message]).await.unwrap();
}

/// What a sweep leaves when the runner stops right after [`Exec::note_begun`]: the record, and every file.
async fn begun_and_stopped(done: &Done, repositories: &[&PathBuf]) {
    let tree = done.runtime.finished_trees(done.a_day_later(0)).await.unwrap().remove(0);
    let inode = tree.path.symlink_metadata().unwrap().ino();
    let made = tree.made.iter().find(|made| made.inode == inode).unwrap().clone();
    let nested = repositories.iter().map(|repo| ((*repo).clone(), contents(repo).unwrap())).collect();
    done.runtime.note_begun(&tree, &Begun { made, commit: done.commit().await, ended: tree.ended, nested, restored: false })
        .unwrap();
}

/// Half a repository passes no check, so one that passed before the removal began isn't asked again.
#[tokio::test]
async fn a_half_deleted_repository_inside_does_not_stop_the_rest() {
    for lost in [".git/index", ".git/HEAD", ".git"] {
        let done = done().await;
        let (checkout, mirror) = swiftpm_pair(&done).await;
        begun_and_stopped(&done, &[&checkout, &mirror]).await;
        let lost = checkout.join(lost);
        if lost.is_dir() { std::fs::remove_dir_all(lost).unwrap() } else { std::fs::remove_file(lost).unwrap() }
        std::fs::remove_file(mirror.join("config")).unwrap();
        done.sweep(done.a_day_later(0)).await;
        assert!(!done.tree.exists(), "{}", done.why());
    }
}

/// What a person does in a repository inside, after a removal stopped short of it, is not the removal's leftover.
#[tokio::test]
async fn work_in_a_nested_repository_after_a_stopped_removal_is_kept() {
    for work in ["commit", "edit", "another", "no longer a repository"] {
        let done = done().await;
        let (checkout, mirror) = swiftpm_pair(&done).await;
        begun_and_stopped(&done, &[&checkout, &mirror]).await;
        let patch = checkout.join("patch.txt");
        match work {
            "commit" => {
                std::fs::write(&patch, "mine").unwrap();
                adapters::git(&checkout, &["add", "patch.txt"]).await.unwrap();
                commit_in(&checkout, "patch").await;
            }
            "edit" => std::fs::write(&patch, "mine").unwrap(),
            "another" => {
                std::fs::remove_dir_all(&checkout).unwrap();
                std::fs::create_dir(&checkout).unwrap();
                adapters::git(&checkout, &["init", "--quiet"]).await.unwrap();
                std::fs::write(&patch, "mine").unwrap();
            }
            _ => {
                std::fs::remove_dir_all(checkout.join(".git")).unwrap();
                std::fs::write(&patch, "mine").unwrap();
            }
        }
        done.sweep(done.a_day_later(0)).await;
        let reason = if work == "no longer a repository" { "has been changed since" } else { "unverified Git metadata" };
        assert!(done.why().contains(reason), "{work}: {}", done.why());
        assert_eq!(std::fs::read_to_string(&patch).unwrap(), "mine", "{work}");
    }
}

#[tokio::test]
async fn the_runner_looks_once_an_hour_and_a_fixture_never_does() {
    let mut done = done().await;
    assert!(done.runtime.sweep_finished_trees(done.a_day_later(0)).await.is_none());
    assert!(done.tree.exists());
    done.runtime.exec.service_mode = true;
    let next = done.runtime.sweep_finished_trees(0).await.unwrap();
    let wait = next.saturating_duration_since(done.runtime.clock.now());
    assert!(wait > CLEANUP_MAINTENANCE_INTERVAL - Duration::from_secs(60) && wait <= CLEANUP_MAINTENANCE_INTERVAL, "{wait:?}");
    assert_eq!(done.runtime.sweep_finished_trees(done.a_day_later(0)).await, Some(next));
    assert!(done.tree.exists(), "the hour isn't up");
}

#[test]
fn only_a_folder_with_something_that_cant_be_deleted_is_undeletable() {
    use std::os::unix::fs::PermissionsExt;
    if rustix::process::geteuid().is_root() { return; }
    let dir = tempfile::tempdir().unwrap();
    let held = dir.path().join("a/held");
    std::fs::create_dir_all(&held).unwrap();
    let mode = |mode| std::fs::set_permissions(&held, std::fs::Permissions::from_mode(mode)).unwrap();
    mode(0o500);
    assert_eq!(undeletable(dir.path()).unwrap(), None, "an empty one goes");
    mode(0o700);
    std::fs::write(held.join("file"), "x").unwrap();
    assert_eq!(undeletable(dir.path()).unwrap(), None);
    for refused in [0o500, 0o300] {
        mode(refused);
        assert_eq!(undeletable(dir.path()).unwrap().as_ref(), Some(&held));
    }
    mode(0o700);
}
