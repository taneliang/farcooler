use super::*;

/// Uncommitted work is the whole reason the typed confirmation exists;
/// a worktree with none of it needs no typed name at all.
#[tokio::test]
async fn a_clean_worktree_needs_no_typed_confirmation() {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let side = dir.path().join("side");
    git::git(
        &dir.path().join("repo"),
        &["worktree", "add", "-q", "-b", "feat/side", side.to_str().unwrap()],
    )
    .await
    .unwrap();
    crate::reconcile::repository(&svc, repo).await.unwrap();

    let ws = svc
        .store
        .list_worktrees_for_repository(repo)
        .unwrap()
        .into_iter()
        .find(|w| !w.is_main_checkout)
        .unwrap();

    assert!(!svc.removal_needs_confirmation(ws.id).await.unwrap());
}

/// Uncommitted work is the whole reason the typed confirmation exists.
#[tokio::test]
async fn a_dirty_worktree_demands_the_name() {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let side = dir.path().join("side");
    git::git(
        &dir.path().join("repo"),
        &["worktree", "add", "-q", "-b", "feat/side", side.to_str().unwrap()],
    )
    .await
    .unwrap();
    std::fs::write(side.join("scratch.txt"), "work in progress").unwrap();
    crate::reconcile::repository(&svc, repo).await.unwrap();

    let ws = svc
        .store
        .list_worktrees_for_repository(repo)
        .unwrap()
        .into_iter()
        .find(|w| !w.is_main_checkout)
        .unwrap();

    assert!(svc.removal_needs_confirmation(ws.id).await.unwrap());
}

/// A worktree whose directory is already gone cannot be inspected for
/// dirt, and there is nothing left in it to lose either way — so it must
/// need no confirmation. This is deliberate: it is how a "worktree gone"
/// row gets dismissed without ever asking for a name to type.
#[tokio::test]
async fn a_worktree_whose_directory_is_already_gone_needs_no_confirmation() {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let side = dir.path().join("side");
    git::git(
        &dir.path().join("repo"),
        &["worktree", "add", "-q", "-b", "feat/side", side.to_str().unwrap()],
    )
    .await
    .unwrap();
    crate::reconcile::repository(&svc, repo).await.unwrap();

    let ws = svc
        .store
        .list_worktrees_for_repository(repo)
        .unwrap()
        .into_iter()
        .find(|w| !w.is_main_checkout)
        .unwrap();

    std::fs::remove_dir_all(&side).unwrap();

    assert!(!svc.removal_needs_confirmation(ws.id).await.unwrap());
}

/// `remove_worktree` CLOSES a live terminal rather than refusing over it.
///
/// This test asserted the opposite until a user review pointed out that
/// being told to stop four terminals by hand, after pressing Remove, is
/// being told to do the thing you just asked for. The rule changed; the
/// safety did not — see `remove_worktree`'s own comment on why killing the
/// process first is different from skipping the check.
///
/// `remove_root` still refuses, and deliberately: removing a root revokes
/// permission over a whole directory tree that may hold work in several
/// worktrees, so there the refusal is the user's cue to look at what is
/// running before they take all of it away.
///
/// Built the same way `remove_root_tests::a_starting_terminal_blocks_removal_same_as_a_running_one`
/// is: a terminal created through the store directly, with no live pane
/// behind it, derives `Starting` rather than `Running` as long as the
/// inventory itself is healthy. `Starting` is the harder case — a terminal
/// mid-launch is exactly as alive as one already confirmed.
#[tokio::test]
async fn a_starting_terminal_is_closed_by_worktree_removal_rather_than_blocking_it() {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let side = dir.path().join("side");
    git::git(
        &dir.path().join("repo"),
        &["worktree", "add", "-q", "-b", "feat/side", side.to_str().unwrap()],
    )
    .await
    .unwrap();
    crate::reconcile::repository(&svc, repo).await.unwrap();

    assert!(
        svc.inventory_snapshot().inventory_healthy,
        "this test needs a healthy inventory to mean anything"
    );

    let ws = svc
        .store
        .list_worktrees_for_repository(repo)
        .unwrap()
        .into_iter()
        .find(|w| !w.is_main_checkout)
        .unwrap();

    let term = svc
        .store
        .create_terminal(ws.id, "shell", "shell", TerminalIntent::Running, 80, 24)
        .unwrap();
    let derived = svc.derive_one(&term);
    assert_eq!(
        derived.state,
        TerminalState::Starting,
        "an unconfirmed terminal with no pane must derive as starting, not running, for \
         this test to prove what it claims to: {derived:?}"
    );

    svc.remove_worktree(ws.id).await.expect("a live terminal is closed, not a refusal");

    // The terminal's record goes with it. Left behind it would point at a
    // worktree row that no longer exists, and `terminals.worktree_id` has
    // no cascade to clean that up.
    assert!(
        svc.store.get_terminal(term.id).is_err(),
        "the terminal record must go with the worktree"
    );
    assert!(
        svc.store.list_worktrees_for_repository(repo).unwrap().iter().all(|w| w.id != ws.id),
        "the worktree row is gone"
    );
}

/// The main checkout is refused by `ws.is_main_checkout`, a fact read
/// straight from `git worktree list`, not by comparing paths.
#[tokio::test]
async fn the_main_checkout_is_never_removable() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let ws = svc
        .store
        .list_worktrees_for_repository(repo)
        .unwrap()
        .into_iter()
        .find(|w| w.is_main_checkout)
        .unwrap();

    match svc.remove_worktree(ws.id).await {
        Err(DomainError::InvalidArgument { what }) => assert_eq!(what, "the main checkout"),
        other => panic!("expected InvalidArgument(\"the main checkout\"), got {other:?}"),
    }
}

/// The upgraded-database case: migration 0006 added `is_main_checkout`
/// with `DEFAULT 0`, so a database written before this feature existed
/// has the main checkout's row saying "not main" — and
/// `set_worktree_identity` is used here to put a row into exactly that
/// state deliberately, standing in for that database, rather than relying
/// on `ws.is_main_checkout` ever having been right.
/// The path comparison in `remove_worktree` must refuse it anyway.
///
/// Deleting that path check (and keeping only the `ws.is_main_checkout`
/// guard above it) turns this red, since the row's flag is false here on
/// purpose. Verified by hand.
#[tokio::test]
async fn a_wrong_flag_does_not_defeat_the_path_backstop() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let ws = svc
        .store
        .list_worktrees_for_repository(repo)
        .unwrap()
        .into_iter()
        .find(|w| w.is_main_checkout)
        .unwrap();

    let ws = svc
        .store
        .set_worktree_identity(ws.id, ws.resource_version, &ws.branch, false)
        .unwrap();
    assert!(!ws.is_main_checkout, "the test must start from the wrong flag to mean anything");

    match svc.remove_worktree(ws.id).await {
        Err(DomainError::InvalidArgument { what }) => assert_eq!(what, "the main checkout"),
        other => panic!("expected InvalidArgument(\"the main checkout\"), got {other:?}"),
    }
}

// No test here for the unhealthy-inventory refusal (`TmuxUnavailable`).
// `Service::inventory` is a concrete `LiveInventory`, not a trait object —
// there is no seam to hand it a `FakeInventory::unavailable()` the way
// `derive::tests` can for the pure derivation rule. Forcing it unhealthy
// for real would mean starving or killing the private tmux server a
// `fixture()` service just started, which is exactly the kind of live-tmux
// dependency this task was told not to chase. The guard is exercised
// instead by direct code inspection against `remove_root`'s identical
// check, which this was copied from.

// ---- a removal that fails, and what is never deleted (ov-2142) ----

/// A repository with a clean worktree `side` on `feat/side`, and its row.
async fn with_side() -> (crate::test_support::ScratchDir, std::sync::Arc<Service>, Uuid, PathBuf, models::Worktree) {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let side = dir.path().join("side");
    git::git(&dir.path().join("repo"), &["worktree", "add", "-q", "-b", "feat/side", side.to_str().unwrap()]).await.unwrap();
    crate::reconcile::repository(&svc, repo).await.unwrap();
    let ws = svc.store.list_worktrees_for_repository(repo).unwrap().into_iter().find(|w| !w.is_main_checkout).unwrap();
    (dir, svc, repo, side, ws)
}

/// A repository of its own at `path`, with one commit. (The daemon's git makes no clones.)
async fn own_repo(path: &Path) {
    std::fs::create_dir(path).unwrap();
    for args in [&["init", "-q", "-b", "main", "."][..], &["config", "user.email", "t@example.com"], &["config", "user.name", "t"],
        &["config", "commit.gpgsign", "false"], &["commit", "-q", "--allow-empty", "-m", "base"]] {
        assert!(git::git(path, args).await.unwrap().ok, "{args:?}");
    }
}

async fn is_listed(dir: &Path) -> bool {
    git::list_worktrees(&dir.join("repo")).await.unwrap().iter().any(|w| w.path.ends_with("/side"))
}

/// What the runner says to a removal it refuses, with the row checked to be there still.
async fn refusal(svc: &Service, ws: &models::Worktree) -> String {
    let said = svc.remove_worktree(ws.id).await.expect_err("refused").to_string();
    assert!(svc.store.get_worktree(ws.id).is_ok(), "the row stays: {said}");
    said
}

/// ov-1965's: git, stopped by a file it couldn't delete, forgot the worktree and left the folder.
#[tokio::test]
async fn a_removal_that_fails_names_the_file_keeps_the_row_and_works_again() {
    use std::os::unix::fs::PermissionsExt;
    if rustix::process::geteuid().is_root() { return; }
    let (dir, svc, repo, side, ws) = with_side().await;
    let held = side.join("built/held");
    std::fs::create_dir_all(&held).unwrap();
    std::fs::write(held.join("output"), "x").unwrap();
    let mode = |mode| std::fs::set_permissions(&held, std::fs::Permissions::from_mode(mode)).unwrap();
    mode(0o500);

    let said = refusal(&svc, &ws).await;
    assert!(said.contains("built/held/output"), "{said}");
    assert!(side.join(".git").is_file() && is_listed(dir.path()).await, "git still lists it");
    crate::reconcile::repository(&svc, repo).await.unwrap();
    assert!(svc.store.get_worktree(ws.id).is_ok(), "a reconcile pass keeps the row too");
    assert!(refusal(&svc, &ws).await.contains("built/held/output"), "and so does a second try");

    mode(0o700);
    svc.remove_worktree(ws.id).await.unwrap();
    assert!(!side.exists() && !is_listed(dir.path()).await);
    assert!(svc.store.get_worktree(ws.id).is_err());
}

/// The files go, but the folder itself can't: `.git` is put back, so it can still be removed.
#[tokio::test]
async fn a_folder_that_cant_itself_be_deleted_is_not_done_and_works_again() {
    use std::os::unix::fs::PermissionsExt;
    if rustix::process::geteuid().is_root() { return; }
    let (dir, svc, _repo, side, ws) = with_side().await;
    let mode = |mode| std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(mode)).unwrap();
    mode(0o500);
    let said = svc.remove_worktree(ws.id).await;
    mode(0o700);
    let said = said.expect_err("the folder is still there").to_string();
    assert!(said.contains("could not delete") && side.join(".git").is_file(), "{said}");
    assert!(svc.store.get_worktree(ws.id).is_ok() && is_listed(dir.path()).await);
    svc.remove_worktree(ws.id).await.unwrap();
    assert!(!side.exists());
}

#[tokio::test]
async fn a_separate_repository_at_the_path_is_never_deleted() {
    let (dir, svc, _repo, side, ws) = with_side().await;
    std::fs::remove_dir_all(&side).unwrap();
    own_repo(&side).await;
    std::fs::write(side.join("mine"), "x").unwrap();

    // While git's old record still names the path, and once that record is gone.
    for listed in [true, false] {
        assert_eq!(is_listed(dir.path()).await, listed);
        let said = refusal(&svc, &ws).await;
        assert!(said.to_lowercase().contains("nothing in it was deleted"), "{said}");
        assert!(side.join(".git").is_dir() && side.join("mine").is_file());
        if listed { std::fs::remove_dir_all(dir.path().join("repo/.git/worktrees/side")).unwrap(); }
    }
}

#[tokio::test]
async fn another_repositorys_worktree_at_the_path_is_never_deleted() {
    let (dir, svc, _repo, side, ws) = with_side().await;
    std::fs::remove_dir_all(&side).unwrap();
    let other = dir.path().join("other");
    own_repo(&other).await;
    assert!(git::git(&other, &["worktree", "add", "-q", "-b", "theirs", side.to_str().unwrap()]).await.unwrap().ok);

    let said = refusal(&svc, &ws).await;
    assert!(said.contains("Nothing in it was deleted"), "{said}");
    assert!(side.join(".git").is_file());
}

#[tokio::test]
async fn a_folder_that_lost_its_git_file_is_left_for_a_person_and_then_removed() {
    let (dir, svc, _repo, side, ws) = with_side().await;
    std::fs::remove_file(side.join(".git")).unwrap();
    std::fs::write(side.join("left"), "x").unwrap();
    let said = refusal(&svc, &ws).await;
    assert!(said.contains(".git file") && side.join("left").is_file(), "{said}");

    std::fs::remove_dir_all(&side).unwrap();
    svc.remove_worktree(ws.id).await.unwrap();
    assert!(!is_listed(dir.path()).await && svc.store.get_worktree(ws.id).is_err());
}

#[tokio::test]
async fn a_locked_worktree_keeps_every_file() {
    let (dir, svc, _repo, side, ws) = with_side().await;
    std::fs::write(side.join("kept"), "x").unwrap();
    git::git(&dir.path().join("repo"), &["worktree", "lock", side.to_str().unwrap()]).await.unwrap();
    assert!(refusal(&svc, &ws).await.contains("locked"));
    assert!(side.join("kept").is_file());
}

#[tokio::test]
async fn a_link_in_the_worktree_is_deleted_and_not_followed() {
    let (dir, svc, _repo, side, ws) = with_side().await;
    let outside = dir.path().join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("mine"), "x").unwrap();
    std::os::unix::fs::symlink(&outside, side.join("link")).unwrap();
    svc.remove_worktree(ws.id).await.unwrap();
    assert!(!side.exists() && outside.join("mine").is_file());
}
