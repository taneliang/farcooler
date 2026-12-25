//! Per-file diff behaviour against a real repository.
//!
//! The case worth building a fixture for is the merge commit. `git show` on a
//! merge emits a combined diff, which parses cleanly into nonsense; this checks
//! that the daemon never asks for one, and that a merge still shows something
//! useful rather than an error.

use std::path::Path;
use std::process::Command;

use farcooler_daemon::change_set::FileStatus;
use farcooler_daemon::file_diff::{Selector, Unsupported, commit_files, file_diff, is_merge};
use tempfile::TempDir;

fn run(repo: &Path, args: &[&str]) {
    let out = Command::new("git")
        .current_dir(repo)
        .args(args)
        .output()
        .unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn capture(repo: &Path, args: &[&str]) -> String {
    let out = Command::new("git").current_dir(repo).args(args).output().expect("git");
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn write(repo: &Path, path: &str, contents: &str) {
    std::fs::write(repo.join(path), contents).expect("write");
}

fn repo() -> TempDir {
    let dir = tempfile::tempdir().expect("tempdir");
    let p = dir.path();
    run(p, &["init", "--initial-branch=main", "-q"]);
    run(p, &["config", "user.email", "test@example.com"]);
    run(p, &["config", "user.name", "Test"]);
    run(p, &["config", "commit.gpgsign", "false"]);
    write(p, "shared.txt", "one\ntwo\nthree\n");
    run(p, &["add", "."]);
    run(p, &["commit", "-q", "-m", "initial"]);
    dir
}

#[tokio::test]
async fn an_ordinary_commit_diffs_against_its_parent() {
    let dir = repo();
    let p = dir.path();
    write(p, "shared.txt", "one\nTWO\nthree\n");
    run(p, &["commit", "-qam", "change two"]);
    let sha = capture(p, &["rev-parse", "HEAD"]);

    let r = file_diff(p, &Selector::Commit { sha }, "shared.txt", 0, 0).await.expect("diff");
    assert!(r.unsupported.is_none());
    assert!(!r.first_parent_of_merge);
    assert_eq!(r.diff.hunks.len(), 1);
    let texts: Vec<&str> = r.diff.hunks[0].lines.iter().map(|l| l.text.as_str()).collect();
    assert!(texts.contains(&"two"));
    assert!(texts.contains(&"TWO"));
}

#[tokio::test]
async fn the_first_commit_diffs_against_the_empty_tree_rather_than_failing() {
    // A root commit has no parent. Without the empty-tree fallback this is an
    // error, and the first commit of every repository becomes unreviewable.
    let dir = repo();
    let p = dir.path();
    let root = capture(p, &["rev-list", "--max-parents=0", "HEAD"]);

    let r = file_diff(p, &Selector::Commit { sha: root }, "shared.txt", 0, 0).await.expect("diff");
    assert!(r.unsupported.is_none());
    assert_eq!(r.diff.hunks.len(), 1, "the root commit added the whole file");
    assert!(r.diff.hunks[0].lines.iter().all(|l| l.new_no.is_some()));
}

#[tokio::test]
async fn a_merge_commit_is_shown_by_its_first_parent_and_never_as_a_combined_diff() {
    let dir = repo();
    let p = dir.path();

    run(p, &["checkout", "-q", "-b", "side"]);
    write(p, "side.txt", "from the side\n");
    run(p, &["add", "."]);
    run(p, &["commit", "-q", "-m", "side work"]);

    run(p, &["checkout", "-q", "main"]);
    write(p, "shared.txt", "one\ntwo\nthree\nfour\n");
    run(p, &["commit", "-qam", "main work"]);

    run(p, &["merge", "--no-ff", "-q", "side", "-m", "merge side"]);
    let sha = capture(p, &["rev-parse", "HEAD"]);

    assert!(is_merge(p, &sha).await.expect("rev-list"), "fixture really is a merge");

    let r = file_diff(p, &Selector::Commit { sha }, "side.txt", 0, 0).await.expect("diff");
    assert!(r.first_parent_of_merge, "the client needs to say which view this is");
    assert_ne!(
        r.unsupported,
        Some(Unsupported::CombinedDiff),
        "asking for first-parent means a combined diff never reaches the parser"
    );
    // The merge brought side.txt in, so a first-parent view shows it added.
    assert_eq!(r.diff.hunks.len(), 1);
    assert!(r.diff.hunks[0].lines.iter().all(|l| l.new_no.is_some()));
}

#[tokio::test]
async fn a_binary_file_is_named_as_binary_rather_than_shown_as_unchanged() {
    let dir = repo();
    let p = dir.path();
    std::fs::write(p.join("blob.bin"), [0u8, 159, 146, 150, 0, 1, 2, 3]).expect("write");
    run(p, &["add", "."]);
    run(p, &["commit", "-q", "-m", "add a binary"]);
    let sha = capture(p, &["rev-parse", "HEAD"]);

    let r = file_diff(p, &Selector::Commit { sha }, "blob.bin", 0, 0).await.expect("diff");
    assert_eq!(r.unsupported, Some(Unsupported::Binary));
    assert!(r.diff.hunks.is_empty(), "an empty hunk list plus a reason, never a bare empty diff");
}

#[tokio::test]
async fn staged_and_unstaged_are_different_views_of_the_same_file() {
    let dir = repo();
    let p = dir.path();

    write(p, "shared.txt", "one\nSTAGED\nthree\n");
    run(p, &["add", "shared.txt"]);
    write(p, "shared.txt", "one\nSTAGED\nWORKTREE\n");

    let staged = file_diff(p, &Selector::Staged, "shared.txt", 0, 0).await.expect("staged");
    let unstaged = file_diff(p, &Selector::Unstaged, "shared.txt", 0, 0).await.expect("unstaged");

    let staged_added: Vec<String> = staged.diff.hunks[0]
        .lines
        .iter()
        .filter(|l| l.old_no.is_none())
        .map(|l| l.text.clone())
        .collect();
    let unstaged_added: Vec<String> = unstaged.diff.hunks[0]
        .lines
        .iter()
        .filter(|l| l.old_no.is_none())
        .map(|l| l.text.clone())
        .collect();

    assert!(staged_added.contains(&"STAGED".to_string()));
    assert!(unstaged_added.contains(&"WORKTREE".to_string()));
    assert!(
        !staged_added.contains(&"WORKTREE".to_string()),
        "what is staged and what is merely saved are different answers"
    );
}

#[tokio::test]
async fn a_filename_with_a_glob_character_selects_only_the_literal_file() {
    let dir = repo();
    let p = dir.path();
    write(p, "section[1].txt", "literal old\n");
    write(p, "section1.txt", "other old\n");
    run(p, &["add", "."]);
    run(p, &["commit", "-qm", "both files"]);
    write(p, "section[1].txt", "literal new\n");
    write(p, "section1.txt", "other new\n");

    let patch = file_diff(p, &Selector::Local, "section[1].txt", 0, 0).await.expect("diff");
    let text: Vec<_> = patch.diff.hunks.iter().flat_map(|h| &h.lines)
        .map(|line| line.text.as_str()).collect();
    assert_eq!(text, ["literal old", "literal new"]);
}

#[tokio::test]
async fn a_range_diff_covers_the_whole_branch_not_just_the_last_commit() {
    let dir = repo();
    let p = dir.path();
    let base = capture(p, &["rev-parse", "HEAD"]);

    run(p, &["checkout", "-q", "-b", "feature"]);
    write(p, "shared.txt", "one\nA\nthree\n");
    run(p, &["commit", "-qam", "first"]);
    write(p, "shared.txt", "one\nA\nB\n");
    run(p, &["commit", "-qam", "second"]);

    let candidate = capture(p, &["rev-parse", "HEAD"]);
    write(p, "shared.txt", "one\nA\nC\n");
    run(p, &["commit", "-qam", "later candidate"]);

    let selector = Selector::PinnedRange { base_commit: base, head_commit: candidate };
    let r = file_diff(p, &selector, "shared.txt", 0, 0)
        .await
        .expect("diff");
    let added: Vec<String> = r.diff.hunks[0]
        .lines
        .iter()
        .filter(|l| l.old_no.is_none())
        .map(|l| l.text.clone())
        .collect();
    assert!(added.contains(&"A".to_string()));
    assert!(added.contains(&"B".to_string()), "both commits' work is in the branch view");
    assert!(!added.contains(&"C".to_string()), "the patch stays on the candidate after HEAD moves");
}

#[tokio::test]
async fn commit_files_lists_what_one_commit_touched() {
    let dir = repo();
    let p = dir.path();
    write(p, "shared.txt", "one\ntwo\nthree\nfour\n");
    write(p, "other.txt", "new file\n");
    run(p, &["add", "."]);
    run(p, &["commit", "-q", "-m", "two files"]);
    let sha = capture(p, &["rev-parse", "HEAD"]);

    let files = commit_files(p, &sha).await.expect("files");
    let paths: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
    assert!(paths.contains(&"shared.txt"));
    assert!(paths.contains(&"other.txt"));
    assert_eq!(paths.len(), 2);
}

/// Git runs as the owner, and reads a "commit" that starts with a dash as an option: `--output=` writes a file
/// (ov-2140). In a folder that isn't there no git can start, so this answer comes before any.
#[tokio::test]
async fn a_commit_that_is_no_commit_id_is_refused_before_git_runs() {
    let dir = repo();
    let p = dir.path();
    let head = capture(p, &["rev-parse", "HEAD"]);
    let written = p.join("written");
    let option = format!("--output={}", written.display());
    let refused = |r: Result<(), farcooler_core::DomainError>| matches!(r, Err(farcooler_core::DomainError::InvalidArgument { .. }));
    for bad in [option.as_str(), "-p", "HEAD", "main", "", &head[..8], &format!("{head}^1"), &"-".repeat(40), &"g".repeat(40)] {
        for at in [p, Path::new("/nowhere/at/all")] {
            assert!(refused(commit_files(at, bad).await.map(|_| ())), "commit_files {bad}");
            assert!(refused(is_merge(at, bad).await.map(|_| ())), "is_merge {bad}");
            for selector in [Selector::Commit { sha: bad.into() }, Selector::Range { base_commit: bad.into() },
                Selector::PinnedRange { base_commit: bad.into(), head_commit: head.clone() },
                Selector::PinnedRange { base_commit: head.clone(), head_commit: bad.into() }] {
                assert!(refused(file_diff(at, &selector, "shared.txt", 0, 0).await.map(|_| ())), "{selector:?}");
            }
        }
    }
    for bad in [option.as_str(), "-p", "", "a\nb"] {
        assert!(refused(farcooler_daemon::change_set::merge_base(Path::new("/nowhere/at/all"), bad).await.map(|_| ())), "merge_base {bad}");
    }
    assert!(!written.exists());
    assert_eq!(farcooler_daemon::change_set::merge_base(p, "HEAD").await.unwrap(), head);
    assert!(!commit_files(p, &head).await.unwrap().is_empty());
}

#[tokio::test]
async fn asking_for_context_recovers_the_lines_a_diff_leaves_out() {
    // What the app's expand controls are made of. A diff prints three lines
    // either side of a change and omits the rest, and the omitted lines are
    // exactly where "is this safe?" gets settled — so there has to be a way to
    // ask for them that does not mean opening the file somewhere else.
    let dir = repo();
    let p = dir.path();

    let mut long = String::new();
    for i in 1..=60 {
        long.push_str(&format!("line {i}\n"));
    }
    write(p, "long.txt", &long);
    run(p, &["add", "."]);
    run(p, &["commit", "-q", "-m", "sixty lines"]);

    // Two changes far enough apart that git cannot join their hunks.
    let edited = long.replace("line 5\n", "LINE 5\n").replace("line 55\n", "LINE 55\n");
    write(p, "long.txt", &edited);
    run(p, &["commit", "-qam", "two edits"]);
    let sha = capture(p, &["rev-parse", "HEAD"]);

    let tight = file_diff(p, &Selector::Commit { sha: sha.clone() }, "long.txt", 0, 0)
        .await
        .expect("default context");
    assert_eq!(tight.diff.hunks.len(), 2, "two changes, two hunks, and a gap between them");
    let tight_lines: usize = tight.diff.hunks.iter().map(|h| h.lines.len()).sum();

    let wide = file_diff(p, &Selector::Commit { sha }, "long.txt", 0, 5_000)
        .await
        .expect("full context");
    assert_eq!(wide.diff.hunks.len(), 1, "enough context joins them into one");
    let wide_lines: usize = wide.diff.hunks.iter().map(|h| h.lines.len()).sum();
    assert!(
        wide_lines > tight_lines,
        "the wider diff carries the lines the tighter one left out: {wide_lines} vs {tight_lines}"
    );
    // Line 30 is in neither hunk at three lines of context and in the middle of
    // the gap the app would offer to open.
    assert!(
        wide.diff.hunks[0].lines.iter().any(|l| l.text == "line 30"),
        "a line from the gap is present once the context is asked for"
    );
}

// The status a commit's file list carries.
//
// `--numstat` counts lines; it cannot tell a created file from a deleted one,
// and `parse_numstat_z` fills that gap with `Modified` as a placeholder. These
// check that `commit_files` merges the `--name-status` pass that replaces the
// placeholder, because a badge reading "modified" on a file the commit brought
// into existence is a wrong answer that looks like a right one.

fn status_of<'a>(
    files: &'a [farcooler_daemon::change_set::FileChange],
    path: &str,
) -> &'a farcooler_daemon::change_set::FileChange {
    files.iter().find(|f| f.path == path).unwrap_or_else(|| {
        let seen: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        panic!("{path} missing from commit_files; saw {seen:?}")
    })
}

#[tokio::test]
async fn a_commit_that_creates_a_file_says_added() {
    let dir = repo();
    let p = dir.path();
    write(p, "brand_new.txt", "did not exist before\n");
    run(p, &["add", "."]);
    run(p, &["commit", "-q", "-m", "add a file"]);
    let sha = capture(p, &["rev-parse", "HEAD"]);

    let files = commit_files(p, &sha).await.expect("files");
    assert_eq!(status_of(&files, "brand_new.txt").status, FileStatus::Added);
}

#[tokio::test]
async fn a_commit_that_deletes_a_file_says_deleted() {
    let dir = repo();
    let p = dir.path();
    run(p, &["rm", "-q", "shared.txt"]);
    run(p, &["commit", "-q", "-m", "remove a file"]);
    let sha = capture(p, &["rev-parse", "HEAD"]);

    let files = commit_files(p, &sha).await.expect("files");
    let f = status_of(&files, "shared.txt");
    assert_eq!(f.status, FileStatus::Deleted);
    // A delete is where the placeholder was most misleading: the counts are all
    // removals, so even the line totals agreed it was not a modification.
    assert_eq!(f.insertions, 0);
    assert_eq!(f.deletions, 3);
}

#[tokio::test]
async fn a_commit_that_renames_a_file_says_renamed_and_keeps_the_old_path() {
    // `--numstat -z` already reports renames on its own, so this is the case
    // the merge must not damage: `apply_name_status_z` writes the same verdict
    // over it, and the old path has to survive both passes.
    let dir = repo();
    let p = dir.path();
    run(p, &["mv", "shared.txt", "moved.txt"]);
    run(p, &["commit", "-q", "-m", "rename a file"]);
    let sha = capture(p, &["rev-parse", "HEAD"]);

    let files = commit_files(p, &sha).await.expect("files");
    let f = status_of(&files, "moved.txt");
    assert_eq!(f.status, FileStatus::Renamed);
    assert_eq!(f.old_path.as_deref(), Some("shared.txt"));
}

#[tokio::test]
async fn a_root_commit_reports_every_file_as_added_rather_than_modified() {
    // The trap this is here for: a root commit is diffed against the empty
    // tree, and both diffs have to be given that same left side. Resolve it
    // twice, or let the name-status pass fall back to `sha^1`, and the merge
    // either matches nothing or describes another range entirely — silently,
    // because `apply_name_status_z` leaves unmatched paths alone. Nothing in a
    // repository's first commit is a modification; there was nothing to modify.
    let dir = tempfile::tempdir().expect("tempdir");
    let p = dir.path();
    run(p, &["init", "--initial-branch=main", "-q"]);
    run(p, &["config", "user.email", "test@example.com"]);
    run(p, &["config", "user.name", "Test"]);
    run(p, &["config", "commit.gpgsign", "false"]);
    write(p, "first.txt", "one\n");
    write(p, "second.txt", "two\n");
    write(p, "third.txt", "three\n");
    run(p, &["add", "."]);
    run(p, &["commit", "-q", "-m", "initial"]);
    let root = capture(p, &["rev-list", "--max-parents=0", "HEAD"]);

    let files = commit_files(p, &root).await.expect("files");
    assert_eq!(files.len(), 3);
    for f in &files {
        assert_eq!(f.status, FileStatus::Added, "{} in the first commit", f.path);
    }
}

#[tokio::test]
async fn one_commit_that_adds_deletes_and_renames_reports_three_distinct_statuses() {
    // The end-to-end shape a reviewer actually sees. Before the merge all three
    // of these came back "modified", which made the badge worthless: it said
    // the same word about a file that appeared, one that vanished, and one that
    // only moved.
    let dir = repo();
    let p = dir.path();
    write(p, "doomed.txt", "this file is going away soon\n");
    write(p, "mover.txt", "alpha\nbravo\ncharlie\ndelta\necho\n");
    run(p, &["add", "."]);
    run(p, &["commit", "-q", "-m", "set the stage"]);

    write(p, "fresh.txt", "brand new contents, unlike anything here\n");
    run(p, &["rm", "-q", "doomed.txt"]);
    run(p, &["mv", "mover.txt", "moved.txt"]);
    run(p, &["add", "."]);
    run(p, &["commit", "-q", "-m", "add, delete, rename"]);
    let sha = capture(p, &["rev-parse", "HEAD"]);

    let files = commit_files(p, &sha).await.expect("files");
    assert_eq!(status_of(&files, "fresh.txt").status, FileStatus::Added);
    assert_eq!(status_of(&files, "doomed.txt").status, FileStatus::Deleted);
    assert_eq!(status_of(&files, "moved.txt").status, FileStatus::Renamed);
    assert_eq!(status_of(&files, "moved.txt").old_path.as_deref(), Some("mover.txt"));
    assert_eq!(files.len(), 3);
}

// ---------------------------------------------------------------------------
// untracked files: git has nothing to compare against, so the daemon diffs
// them against nothing and every line is an addition.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn an_untracked_text_file_is_one_all_added_hunk() {
    let dir = repo();
    let p = dir.path();
    write(p, "fresh.txt", "alpha\nbeta\ngamma\n");

    for sel in [Selector::Local, Selector::Unstaged] {
        let r = file_diff(p, &sel, "fresh.txt", 0, 0).await.expect("diff");
        assert!(r.unsupported.is_none());
        assert_eq!(r.diff.hunks.len(), 1, "{sel:?}");
        let h = &r.diff.hunks[0];
        assert_eq!(h.lines.len(), 3);
        assert!(h.lines.iter().all(|l| l.new_no.is_some() && l.old_no.is_none()));
        assert_eq!(h.lines[0].text, "alpha");
    }
    // The index is untouched: no intent-to-add was written to make this work.
    assert_eq!(capture(p, &["status", "--porcelain"]), "?? fresh.txt");
}

#[tokio::test]
async fn an_untracked_binary_file_is_named_as_binary() {
    let dir = repo();
    let p = dir.path();
    std::fs::write(p.join("blob.bin"), [0u8, 159, 146, 150, 0, 1, 2, 3]).expect("write");
    let r = file_diff(p, &Selector::Local, "blob.bin", 0, 0).await.expect("diff");
    assert_eq!(r.unsupported, Some(Unsupported::Binary));
    assert!(r.diff.hunks.is_empty());
}

#[tokio::test]
async fn an_untracked_file_over_the_cap_is_too_large_not_read() {
    use farcooler_review::Truncation;
    let dir = repo();
    let p = dir.path();
    let big = "x\n".repeat(farcooler_review::limits::MAX_BYTES / 2 + 10);
    write(p, "huge.txt", &big);
    let r = file_diff(p, &Selector::Local, "huge.txt", 0, 0).await.expect("diff");
    assert_eq!(r.diff.truncated, Some(Truncation::ByteCap));
    assert!(r.diff.hunks.is_empty());
    assert!(r.unsupported.is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn an_untracked_symlink_shows_its_target_and_never_follows_it() {
    let dir = repo();
    let p = dir.path();
    std::os::unix::fs::symlink("shared.txt", p.join("link")).expect("symlink");
    let r = file_diff(p, &Selector::Local, "link", 0, 0).await.expect("diff");
    assert_eq!(r.diff.hunks.len(), 1);
    assert_eq!(r.diff.hunks[0].lines.len(), 1);
    assert_eq!(r.diff.hunks[0].lines[0].text, "shared.txt");

    // A link out of the worktree is shown as a target, not as the file there.
    let outside = tempfile::tempdir().expect("outside");
    std::fs::write(outside.path().join("secret"), "hunter2\n").expect("write");
    std::os::unix::fs::symlink(outside.path().join("secret"), p.join("escape")).expect("symlink");
    let r = file_diff(p, &Selector::Local, "escape", 0, 0).await.expect("diff");
    let texts: Vec<&str> = r.diff.hunks.iter().flat_map(|h| h.lines.iter()).map(|l| l.text.as_str()).collect();
    assert_eq!(texts, [outside.path().join("secret").to_string_lossy().as_ref()]);

    // And a directory that is a link out is not walked into.
    std::os::unix::fs::symlink(outside.path(), p.join("dirlink")).expect("symlink");
    let r = file_diff(p, &Selector::Local, "dirlink/secret", 0, 0).await;
    let r = r.expect("a file behind a link is simply not an untracked file");
    assert!(r.diff.hunks.is_empty() && r.unsupported.is_none() && r.diff.truncated.is_none());
}

#[tokio::test]
async fn a_path_that_leaves_the_worktree_is_refused() {
    let dir = repo();
    let outer = tempfile::tempdir().expect("outer");
    std::fs::write(outer.path().join("o.txt"), "outside\n").expect("write");
    for bad in [
        outer.path().join("o.txt").to_string_lossy().into_owned(),
        "../o.txt".to_string(),
        "a/../../o.txt".to_string(),
    ] {
        let r = file_diff(dir.path(), &Selector::Local, &bad, 0, 0).await;
        assert!(matches!(r, Err(farcooler_core::DomainError::OperationFailed)), "{bad}: {r:?}");
    }
}

#[tokio::test]
async fn an_empty_untracked_file_has_no_hunks_and_no_reason() {
    let dir = repo();
    let p = dir.path();
    write(p, "empty.txt", "");
    let r = file_diff(p, &Selector::Local, "empty.txt", 0, 0).await.expect("diff");
    assert!(r.diff.hunks.is_empty() && r.unsupported.is_none() && r.diff.truncated.is_none());
}

#[tokio::test]
async fn an_untracked_file_without_a_final_newline_keeps_its_last_line() {
    let dir = repo();
    let p = dir.path();
    write(p, "tail.txt", "one\ntwo");
    let r = file_diff(p, &Selector::Local, "tail.txt", 0, 0).await.expect("diff");
    let texts: Vec<&str> = r.diff.hunks[0].lines.iter().map(|l| l.text.as_str()).collect();
    assert_eq!(texts, ["one", "two"]);
}
