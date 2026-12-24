//! Each test runs a card's ticket to done in a worktree the engine made, then sweeps at a time it names.
use super::*;
use crate::workflow_runtime::coding_tests::{configured, rerun_command, rerun_tree};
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

async fn done_in(named: bool) -> Done {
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
    let named = named.then(|| rerun_tree(&trees.join("finished"), "work", &runtime.base));
    rerun_command(&runtime, &workspace, Command::Start { start_load: None, item: key.clone(), definition: runtime.configured_definition().unwrap(),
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
        self.runtime.finish_removals().await;
        let trees = self.runtime.finished_trees(now_ms).await.unwrap();
        assert!(!self.runtime.remove_finished_trees(trees, now_ms, self.runtime.clock.now()).await);
    }
    fn why(&self) -> String {
        self.runtime.finished_trees.0.lock().unwrap().kept.get(&self.tree).map(|(why, _)| why.clone()).unwrap_or_default()
    }
    /// Sweep a day later, and find everything still there, with this reason.
    async fn is_kept(&self, reason: &str) {
        self.sweep(self.a_day_later(0)).await;
        assert!(self.why().contains(reason), "{:?}", self.why());
        assert!(self.tree.join("web/node_modules/dep/index.js").exists(), "kept whole");
        assert!(self.is_listed().await);
        assert!(worktree_removal::leftovers(&self.notes()).unwrap().is_empty());
    }
    fn notes(&self) -> PathBuf { removal_notes(self.runtime.host.as_ref().unwrap()).unwrap() }
    async fn take_out(&self) -> Option<worktree_removal::Left> {
        worktree_removal::take_out(&self.notes(), self.repository, &self.runtime.repository(), &self.tree, true).await.unwrap()
    }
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
    assert_eq!(done.why(), "", "it isn't due, so there is nothing to say");
    done.sweep(done.a_day_later(0)).await;
    assert!(!done.tree.exists(), "{}", done.why());
    assert!(!done.is_listed().await);
    assert_eq!(std::fs::read_dir(done.tree.parent().unwrap()).unwrap().count(), 0, "nothing is left beside it");
    assert_eq!(adapters::git(&done.runtime.repository(), &["rev-parse", "refs/heads/work"]).await.unwrap(), commit);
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
    rerun_command(&done.runtime, &done.workspace, Command::Reopen { item: done.key.clone(), definition: Definition::ticket(),
        policy_pin: "p".into(), resource: Exec::item_resource(&done.workspace, &done.key) });
    assert_ne!(done.runtime.store.get_task(done.card).unwrap().status, TaskStatus::Done);
    done.sweep(due + KEPT_FOR_MS).await;
    assert!(done.tree.join("web/node_modules/dep/index.js").exists() && done.is_listed().await);
    // Reopened after the sweep listed it, but before it was removed.
    let listed = Finished { path: done.tree.clone(), workspace: done.workspace.clone(), items: [done.key.clone()].into(),
        branches: ["work".to_string()].into(), named: true };
    let why = done.runtime.remove_finished_tree(&listed, due + KEPT_FOR_MS).await.unwrap_err();
    assert!(why.contains("reopened"), "{why}");
    assert!(done.tree.join("web/node_modules/dep/index.js").exists() && done.is_listed().await);
}

#[tokio::test]
async fn a_worktree_the_engine_did_not_make_is_never_looked_at() {
    let done = done().await;
    let other = done.tree.with_file_name("by-hand");
    adapters::git(&done.runtime.repository(), &["worktree", "add", "-q", "-b", "by-hand", other.to_str().unwrap()]).await.unwrap();
    // The engine's was replaced by one a person made at the same path, on the same branch.
    adapters::git(&done.runtime.repository(), &["worktree", "remove", "--force", done.tree.to_str().unwrap()]).await.unwrap();
    adapters::git(&done.runtime.repository(), &["worktree", "add", "-q", done.tree.to_str().unwrap(), "work"]).await.unwrap();
    done.sweep(done.a_day_later(0)).await;
    assert!(other.join(".git").exists() && done.tree.join(".git").exists());
    assert!(done.why().contains("isn't marked as made by this runner's engine"), "{}", done.why());
}

/// `Service::adopt_branch` puts the worktree where the engine's was, on its branch, with this install's owner mark.
#[tokio::test]
async fn a_worktree_a_person_opens_again_in_the_app_is_kept_every_time_the_engine_looks() {
    let done = done().await;
    done.sweep(done.a_day_later(0)).await;
    assert!(!done.tree.exists(), "{}", done.why());
    crate::git::create_worktree_from_branch(&done.runtime.repository(), "work", &done.tree).await.unwrap();
    crate::git::mark_owner(&done.tree, "test").await;
    for hour in 1..3 {
        done.runtime.finished_trees.0.lock().unwrap().kept.clear();
        done.sweep(done.a_day_later(hour * 3_600_000)).await;
        assert!(done.tree.join(".git").exists() && done.is_listed().await);
        assert!(done.why().contains("isn't marked as made by this runner's engine"), "{}", done.why());
    }
}

/// One made before the mark was written has only the owner mark, or, a private one, none.
#[tokio::test]
async fn a_worktree_older_than_the_mark_is_kept_and_named() {
    for named in [true, false] {
        let done = done_in(named).await;
        let record = adapters::git(&done.tree, &["rev-parse", "--absolute-git-dir"]).await.unwrap();
        std::fs::remove_file(Path::new(&record).join("farcooler-provisioned")).unwrap();
        done.is_kept("older than the mark").await;
    }
}

/// A run on a branch that was there before: the engine makes its worktree, or carries on in a person's.
#[tokio::test]
async fn a_run_marks_the_worktree_it_makes_on_an_older_branch_and_never_one_it_finds() {
    let done = done().await;
    let board = Uuid::parse_str(&done.workspace).unwrap();
    let mut tree = rerun_tree(done.tree.parent().unwrap(), "work", &done.runtime.base);
    tree.adopted = true;
    done.sweep(done.a_day_later(0)).await;
    done.runtime.provision_adopted(board, done.repository, "test", &tree).await.unwrap();
    assert_eq!(crate::git::provisioned_by(&done.tree).await.as_deref(), Some("test"));
    adapters::git(&done.runtime.repository(), &["worktree", "remove", done.tree.to_str().unwrap()]).await.unwrap();
    crate::git::create_worktree_from_branch(&done.runtime.repository(), "work", &done.tree).await.unwrap();
    done.runtime.provision_adopted(board, done.repository, "test", &tree).await.unwrap();
    assert_eq!(crate::git::provisioned_by(&done.tree).await, None);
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

#[tokio::test]
async fn a_removal_a_restart_cut_short_is_finished_by_the_next_sweep() {
    let done = done().await;
    let left = done.take_out().await.unwrap();
    std::fs::remove_file(left.moved.join(".git")).unwrap();
    done.sweep(0).await;
    assert!(!left.moved.exists() && !done.tree.exists());
}

/// The sweep lists a folder that a person's removal has just renamed. It waits for that removal to let the repository
/// go, then finds the note gone or the files left to delete, and never puts the folder back.
#[tokio::test]
async fn a_sweep_during_a_removal_leaves_nothing_at_the_worktrees_path() {
    let done = done().await;
    for folder in 0..40 {
        let folder = done.tree.join(format!("web/node_modules/dep/{folder}"));
        std::fs::create_dir(&folder).unwrap();
        for file in 0..20 { std::fs::write(folder.join(file.to_string()), "x").unwrap(); }
    }
    let lock = done.runtime.host.as_ref().unwrap().lock(done.repository);
    let held = lock.lock_owned().await;
    let removal = async {
        let left = done.take_out().await.unwrap();
        // Still held, as it is while git answers: the sweep has the note by now.
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(left.moved.join("web/node_modules/dep/index.js").exists(), "the sweep waits");
        drop(held);
        worktree_removal::delete(left).await.unwrap();
    };
    let sweep = async {
        while worktree_removal::leftovers(&done.notes()).unwrap().is_empty() { tokio::time::sleep(Duration::from_millis(1)).await; }
        done.runtime.finish_removals().await;
    };
    tokio::join!(removal, sweep);
    assert!(!done.tree.exists() && !done.is_listed().await);
    assert_eq!(std::fs::read_dir(done.tree.parent().unwrap()).unwrap().count(), 0);
    assert!(worktree_removal::leftovers(&done.notes()).unwrap().is_empty());
}

/// A delete that fails is tried again by every later sweep, wherever the worktree was.
#[tokio::test]
async fn a_failed_delete_is_kept_in_mind_until_it_works() {
    use std::os::unix::fs::PermissionsExt;
    if rustix::process::geteuid().is_root() { return; }
    let done = done().await;
    // One a person made by hand, outside every folder Far Cooler makes worktrees in.
    let (repo, outside) = (done.runtime.repository(), done._dir.path().canonicalize().unwrap().join("by-hand"));
    adapters::git(&repo, &["worktree", "add", "-q", "-b", "by-hand", outside.to_str().unwrap()]).await.unwrap();
    std::fs::create_dir(outside.join("held")).unwrap();
    std::fs::write(outside.join("held/file"), "x").unwrap();
    let left = worktree_removal::take_out(&done.notes(), done.repository, &repo, &outside, true).await.unwrap().unwrap();
    let held = left.moved.join("held");
    let mode = |mode| std::fs::set_permissions(&held, std::fs::Permissions::from_mode(mode)).unwrap();
    mode(0o500);
    assert!(worktree_removal::delete(left.clone()).await.unwrap_err().contains("partly deleted"));
    done.sweep(0).await;
    assert!(held.join("file").exists() && !outside.exists());
    mode(0o700);
    done.sweep(0).await;
    assert!(!left.moved.exists());
    assert!(worktree_removal::leftovers(&done.notes()).unwrap().is_empty());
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
