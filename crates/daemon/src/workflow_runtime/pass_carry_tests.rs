//! The rebase comparison behind a carried pass (ov-1687, ov-1954), on real repositories. Private fixtures only.
use super::pass_carry::{compare, hunks_within, marker_regions, normalized_patch, Routes};
use crate::path_routes::PathRules;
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
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate, &Routes::all()).await.unwrap();
    assert!(compared.unchanged(), "{compared:?}");
    assert!(compared.range_diff.contains("="), "the range-diff pairs the two commits as equal: {}", compared.range_diff);
}

#[tokio::test]
async fn a_rebase_that_only_resolves_its_conflict_is_the_same_change() {
    let r = repo("ci");
    // main renamed the Go job's runner on the line the ticket deletes; the resolution takes main's other edits.
    let candidate = rebuild(&r, Some("name: ci\non: push\njobs:\n  rust:\n    runs-on: macos-15\n  web:\n    runs-on: linux\n"), None);
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate, &Routes::all()).await.unwrap();
    assert!(compared.unchanged(), "{compared:?}");
}

#[tokio::test]
async fn more_work_with_the_rebase_asks_again() {
    let r = repo("notes");
    let candidate = rebuild(&r, None, Some(("notes.txt", "one\nTWO\nthree\nfour\n")));
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate, &Routes::all()).await.unwrap();
    assert!(!compared.unchanged(), "{compared:?}");
    assert!(compared.range_diff.contains("TWO"), "the range-diff shows what changed: {}", compared.range_diff);
}

#[tokio::test]
async fn work_slipped_into_a_conflicted_file_outside_the_conflict_asks_again() {
    let r = repo("ci");
    let candidate = rebuild(&r, Some("name: ci\non: [push, pull_request]\njobs:\n  rust:\n    runs-on: macos-15\n  web:\n    runs-on: linux\n"), None);
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate, &Routes::all()).await.unwrap();
    assert!(!compared.unchanged(), "{compared:?}");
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
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate, &Routes::all()).await.unwrap();
    assert!(!compared.unchanged(), "{compared:?}");
}

// ov-1954: what the person approved is the change to the paths routed to them. On Dec 17 the owner passed ov-1942 three
// times and ov-1899 twice for changes a rebase left the same. Here `site/**` asks the owner and the rest pushes.

const PAGE: &str = "title\nintro\nbody\nfooter\n";
fn site_rules() -> Routes { Routes::rules(PathRules { default: "push".into(), rules: vec![("site/**".into(), "ask".into())] }) }

/// main at `base`; the passed commit edits the routed page and the unrouted CI; main then changes the CI's runners.
fn site_repo() -> Repo {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    git(d, &["init", "-q", "-b", "main"]);
    std::fs::create_dir(d.join("site")).unwrap();
    write(d, "ci.yml", CI); write(d, "site/page.txt", PAGE); write(d, "notes.txt", "one\ntwo\nthree\n");
    commit(d, "base");
    git(d, &["checkout", "-qb", "ticket"]);
    write(d, "ci.yml", &CI.replace("  go:\n    runs-on: linux\n", "")); write(d, "site/page.txt", &PAGE.replace("intro", "welcome"));
    let approved = commit(d, "ov-1538: Delete Tailcat and Go");
    git(d, &["checkout", "-q", "main"]);
    write(d, "ci.yml", &CI.replace("runs-on: linux\n  web", "runs-on: ubuntu\n  web").replace("runs-on: macos", "runs-on: macos-15"));
    let head = commit(d, "main moves on");
    Repo { dir, approved, head }
}
const RESOLVED: &str = "name: ci\non: push\njobs:\n  rust:\n    runs-on: macos-15\n  web:\n    runs-on: linux\n";

#[tokio::test]
async fn the_same_routed_change_carries_and_names_both_bases() {
    let r = site_repo();
    let candidate = rebuild(&r, Some(RESOLVED), None);
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate, &site_rules()).await.unwrap();
    assert!(compared.unchanged(), "{compared:?}");
    let d = r.dir.path();
    assert_eq!(compared.bases.approved, git(d, &["merge-base", &r.head, &r.approved]));
    assert_eq!(compared.bases.candidate, r.head, "the rebuild starts on main's head");
    assert_ne!(compared.bases.approved, compared.bases.candidate);
}

#[tokio::test]
async fn a_conflict_resolved_only_in_an_unrouted_file_carries() {
    let r = site_repo();
    // The resolution also bumps the trigger, outside the conflict's lines: the old rule asked again for that.
    let resolution = RESOLVED.replace("on: push", "on: [push, pull_request]");
    let candidate = rebuild(&r, Some(&resolution), Some(("notes.txt", "one\ntwo\nthree\nfour\n")));
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate, &site_rules()).await.unwrap();
    assert!(compared.unchanged(), "nothing routed to the owner changed: {compared:?}");
    let everything = compare(r.dir.path(), &r.head, &r.approved, &candidate, &Routes::all()).await.unwrap();
    assert_eq!(everything.changed, vec!["ci.yml".to_owned(), "notes.txt".to_owned()],
        "with no path rules every file is the person's, and these changed");
}

#[tokio::test]
async fn a_changed_line_in_a_routed_path_asks_again_and_names_it() {
    let r = site_repo();
    let candidate = rebuild(&r, Some(RESOLVED), Some(("site/page.txt", "title\nwelcome\nbody!\nfooter\n")));
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate, &site_rules()).await.unwrap();
    assert!(!compared.unchanged(), "{compared:?}");
    assert_eq!(compared.changed, vec!["site/page.txt".to_owned()], "only the routed file is named");
    assert!(compared.range_diff.contains("body!"), "the range-diff shows what changed: {}", compared.range_diff);
}

#[tokio::test]
async fn a_new_routed_file_asks_again() {
    let r = site_repo();
    std::fs::create_dir_all(r.dir.path().join("site")).unwrap();
    let candidate = rebuild(&r, Some(RESOLVED), Some(("site/extra.txt", "more\n")));
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate, &site_rules()).await.unwrap();
    assert_eq!(compared.changed, vec!["site/extra.txt".to_owned()]);
}

#[tokio::test]
async fn a_routed_change_on_moved_context_is_the_same_patch() {
    // main edits the page two lines from the ticket's hunk: the patch-ids differ (the context moved) but the replay
    // merges cleanly into the rebuilt tree, so the change is the one approved.
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    git(d, &["init", "-q", "-b", "main"]);
    std::fs::create_dir(d.join("site")).unwrap();
    let page = "a\nb\nc\nd\ne\nf\ng\n";
    write(d, "site/page.txt", page);
    commit(d, "base");
    git(d, &["checkout", "-qb", "ticket"]);
    write(d, "site/page.txt", &page.replace("b\n", "B\n"));
    let approved = commit(d, "ticket");
    git(d, &["checkout", "-q", "main"]);
    write(d, "site/page.txt", &page.replace("e\n", "E\n"));
    let head = commit(d, "main");
    let r = Repo { dir, approved, head };
    let candidate = rebuild(&r, None, None);
    let compared = compare(r.dir.path(), &r.head, &r.approved, &candidate, &site_rules()).await.unwrap();
    assert!(compared.unchanged(), "{compared:?}");
}

#[test]
fn a_patch_id_ignores_line_numbers_and_blob_names_but_not_whitespace() {
    let at = |line: u32, index: &str, text: &str| format!("diff --git a/p b/p\nindex {index} 100644\n--- a/p\n+++ b/p\n\
        @@ -{line},3 +{line},3 @@ fn x\n a\n-b\n+{text}\n c\n");
    let (one, two) = (at(1, "1111..2222", "B"), at(40, "3333..4444", "B"));
    assert_eq!(normalized_patch(&one), normalized_patch(&two));
    assert_ne!(normalized_patch(&one), normalized_patch(&at(1, "1111..2222", "B ")), "a whitespace change is a change");
    let binary = |index: &str| format!("diff --git a/p b/p\nindex {index} 100644\nBinary files a/p and b/p differ\n");
    assert_ne!(normalized_patch(&binary("1111..2222")), normalized_patch(&binary("1111..5555")),
        "a binary file's diff shows no lines, so its blobs decide");
}
