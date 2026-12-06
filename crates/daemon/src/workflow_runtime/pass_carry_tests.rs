//! The rebase comparison behind a carried pass (ov-1687), on real repositories. Private fixtures only.
use super::pass_carry::{compare, hunks_within, marker_regions};
use std::path::Path;
use std::process::Command;

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").current_dir(dir).args(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
        "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}
fn write(dir: &Path, path: &str, text: &str) { std::fs::write(dir.join(path), text).unwrap(); }
fn commit(dir: &Path, message: &str) -> String { git(dir, &["add", "-A"]); git(dir, &["commit", "-qm", message]); git(dir, &["rev-parse", "HEAD"]) }
const CI: &str = "name: ci\non: push\njobs:\n  rust:\n    runs-on: macos\n  go:\n    runs-on: linux\n  web:\n    runs-on: linux\n";

/// main at `base`; the ticket's passed commit deletes the Go job and its code; main then moves on.
struct Repo { dir: tempfile::TempDir, approved: String, head: String }
fn repo(main_edit: &str) -> Repo {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    git(d, &["init", "-q", "-b", "main"]);
    write(d, "ci.yml", CI); write(d, "go.txt", "package tailcat\n"); write(d, "notes.txt", "one\ntwo\nthree\n");
    commit(d, "base");
    git(d, &["checkout", "-qb", "ticket"]);
    write(d, "ci.yml", &CI.replace("  go:\n    runs-on: linux\n", "")); std::fs::remove_file(d.join("go.txt")).unwrap();
    let approved = commit(d, "ov-1538: Delete Tailcat and Go");
    git(d, &["checkout", "-q", "main"]);
    match main_edit {
        "notes" => write(d, "notes.txt", "one\ntwo\nthree\nfour\n"),
        "ci" => write(d, "ci.yml", &CI.replace("runs-on: linux\n  web", "runs-on: ubuntu\n  web").replace("runs-on: macos", "runs-on: macos-15")),
        _ => unreachable!(),
    }
    let head = commit(d, "main moves on");
    Repo { dir, approved, head }
}
/// The ticket rebuilt on main by cherry-picking the passed commit, resolving any conflict with `resolved`.
fn rebuild(r: &Repo, resolved: Option<&str>, extra: Option<(&str, &str)>) -> String {
    let d = r.dir.path();
    git(d, &["checkout", "-qb", "rebuilt", &r.head]);
    let picked = Command::new("git").current_dir(d).args(["-c", "user.name=F", "-c", "user.email=f@example.invalid",
        "cherry-pick", "--no-commit", &r.approved]).output().unwrap();
    assert_eq!(picked.status.success(), resolved.is_none(), "{}", String::from_utf8_lossy(&picked.stderr));
    if let Some(text) = resolved { write(d, "ci.yml", text); }
    if let Some((path, text)) = extra { write(d, path, text); }
    commit(d, "ov-1538: Delete Tailcat and Go")
}

#[tokio::test]
async fn a_clean_rebase_is_the_same_change() {
    let r = repo("notes");
    let candidate = rebuild(&r, None, None);
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate).await.unwrap();
    assert!(compared.unchanged, "{compared:?}");
    assert!(compared.range_diff.contains("="), "the range-diff pairs the two commits as equal: {}", compared.range_diff);
}

#[tokio::test]
async fn a_rebase_that_only_resolves_its_conflict_is_the_same_change() {
    let r = repo("ci");
    // main renamed the Go job's runner on the line the ticket deletes; the resolution takes main's other edits.
    let candidate = rebuild(&r, Some("name: ci\non: push\njobs:\n  rust:\n    runs-on: macos-15\n  web:\n    runs-on: linux\n"), None);
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate).await.unwrap();
    assert!(compared.unchanged, "{compared:?}");
}

#[tokio::test]
async fn more_work_with_the_rebase_asks_again() {
    let r = repo("notes");
    let candidate = rebuild(&r, None, Some(("notes.txt", "one\nTWO\nthree\nfour\n")));
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate).await.unwrap();
    assert!(!compared.unchanged, "{compared:?}");
    assert!(compared.range_diff.contains("TWO"), "the range-diff shows what changed: {}", compared.range_diff);
}

#[tokio::test]
async fn work_slipped_into_a_conflicted_file_outside_the_conflict_asks_again() {
    let r = repo("ci");
    let candidate = rebuild(&r, Some("name: ci\non: [push, pull_request]\njobs:\n  rust:\n    runs-on: macos-15\n  web:\n    runs-on: linux\n"), None);
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate).await.unwrap();
    assert!(!compared.unchanged, "{compared:?}");
}

#[test]
fn hunks_must_lie_between_the_markers() {
    let text = "a\n<<<<<<< ours\nb\n=======\nc\n>>>>>>> theirs\nd\n";
    let regions = marker_regions(text);
    assert_eq!(regions, vec![(2, 6)]);
    assert!(hunks_within("@@ -2,5 +2 @@\n-x\n+y\n", &regions));
    assert!(hunks_within("@@ -1,0 +2 @@\n+y\n", &regions), "an addition just before the conflict is among it");
    assert!(!hunks_within("@@ -1 +1 @@\n-a\n+A\n", &regions));
    assert!(!hunks_within("@@ -6,2 +6 @@\n-x\n", &regions));
    assert!(!hunks_within("@@ -7,0 +8 @@\n+e\n", &regions));
}

#[tokio::test]
async fn marker_lines_in_a_file_without_a_conflict_are_not_a_resolution() {
    // A file that documents conflict markers holds them as text; changing lines between them is new work.
    let r = repo("notes");
    let d = r.dir.path();
    git(d, &["checkout", "-q", "main"]);
    write(d, "markers.md", "<<<<<<< ours\nkeep\n>>>>>>> theirs\n");
    let head = commit(d, "document the markers");
    let r = Repo { head, ..r };
    let candidate = rebuild(&r, None, Some(("markers.md", "<<<<<<< ours\nchanged\n>>>>>>> theirs\n")));
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate).await.unwrap();
    assert!(!compared.unchanged, "{compared:?}");
}
