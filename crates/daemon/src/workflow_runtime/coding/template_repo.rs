//! The repository a coding fixture starts from, and the table runner its folded tests use (ov-1852).
//!
//! `coding_tests::configured` used to `git init` and commit a base for every runtime. It now copies a template made
//! once per test process; the rows of a table test share their process, and with it the template.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use farcooler_protocol::workflow_config::CodingCommand;

use super::adapters;
use super::coding_tests::{main_workflow_draft, no_background_git};

/// What a fixture's repository starts as, by mode: most start from an empty commit, and two carry the files their
/// checks read.
pub(in crate::workflow_runtime) fn seed(mode: &str) -> &'static str {
    match mode { "fast-checks" => "fast-checks", "layers-conflict" => "layers-conflict", _ => "empty" }
}

/// The template repository for a seed: made once in a test process, then copied for each fixture (ov-1852). A table
/// test's rows share one process, and with it one template. Its `base` commit and `workflow-target` ref are made.
pub(in crate::workflow_runtime) async fn template(seed: &'static str) -> &'static Path {
    static TEMPLATES: std::sync::Mutex<BTreeMap<&str, &'static tokio::sync::OnceCell<PathBuf>>> =
        std::sync::Mutex::new(BTreeMap::new());
    let cell = *TEMPLATES.lock().unwrap().entry(seed).or_insert_with(|| Box::leak(Box::default()));
    cell.get_or_init(|| make_template(seed)).await
}

async fn make_template(seed: &str) -> PathBuf {
    let repo = farcooler_core::scratch::dir(&format!("git-template-{seed}"));
    adapters::git(&repo, &["init", "--quiet"]).await.unwrap();
    adapters::git(&repo, &["config", "commit.gpgsign", "false"]).await.unwrap();
    no_background_git(&repo).await;
    if seed == "fast-checks" {
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        std::fs::create_dir(repo.join("scripts")).unwrap();
        for file in fast_checks().iter().map(|c| c.argv[2].as_str()).chain(["scripts/daemon-layers.json"]) {
            std::fs::copy(source.join(file), repo.join(file)).unwrap();
        }
        for file in ["scripts/daemon-layers-counts.txt", "scripts/file-size-budget.txt"] {
            std::fs::write(repo.join(file), "").unwrap();
        }
        std::fs::create_dir_all(repo.join("crates/daemon/src")).unwrap();
        std::fs::write(repo.join("crates/daemon/src/lib.rs"), "mod workflow_runtime;\nmod rpc;\n").unwrap();
        std::fs::write(repo.join("crates/daemon/src/workflow_runtime.rs"), "").unwrap();
        std::fs::write(repo.join("crates/daemon/src/rpc.rs"), "pub fn serve() {}\n").unwrap();
        adapters::git(&repo, &["add", "--", "scripts", "crates"]).await.unwrap();
    }
    if seed == "layers-conflict" {
        std::fs::create_dir_all(repo.join("scripts")).unwrap();
        std::fs::write(repo.join("scripts/daemon-layers.json"), r#"{"about": "t", "allowed": {"engine": []}, "composition": ["main"],
 "modules": {"engine": ["base"]}}
"#).unwrap();
        adapters::git(&repo, &["add", "--", "scripts"]).await.unwrap();
    }
    adapters::git(&repo, &["-c", "user.name=Test", "-c", "user.email=test@localhost",
        "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "base"]).await.unwrap();
    adapters::git(&repo, &["update-ref", "refs/heads/workflow-target", "HEAD"]).await.unwrap();
    repo
}

/// A copy of a tree, modes kept. A repository has no links but its own `HEAD` text.
pub(in crate::workflow_runtime) fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() { copy_tree(&entry.path(), &target); }
        else { std::fs::copy(entry.path(), target).unwrap(); }
    }
}

/// The main workflow's two fast checks, checked to be the steps after build and before lint.
pub(in crate::workflow_runtime) fn fast_checks() -> Vec<CodingCommand> {
    let (definition, config) = main_workflow_draft();
    definition.validate().unwrap();
    let pin = config.pin();
    assert!(definition.stages.iter().chain(definition.groups.values().flat_map(|g| &g.steps))
        .all(|s| s.operation.arguments[0] == pin));
    let checks: Vec<_> = definition.stages.iter().skip(2).take_while(|s| s.id != "lint")
        .map(|s| config.checks[s.operation.arguments[1].parse::<usize>().unwrap()].clone()).collect();
    assert_eq!(checks.iter().map(|c| c.argv[2].as_str()).collect::<Vec<_>>(),
        ["scripts/daemon-layers.py", "scripts/file-size-budget.py"]);
    checks
}

/// Runs every row at once, each on a thread and a tokio runtime of its own, and fails naming each row that failed, not
/// the first (ov-1852). A thread, not a task: the native fixtures' test hooks (`TEST_ARGV`, `VERDICT_QUIET_FOR`) are
/// thread-local, and a row's real processes and tmux take as long as they take, so rows one after another would add up.
pub(in crate::workflow_runtime) fn table<R: Send + 'static, F: std::future::Future<Output = ()>>(rows: impl IntoIterator<Item = (String, R)>,
    run: impl Fn(R) -> F + Send + Copy + 'static)
{
    let threads: Vec<_> = rows.into_iter().map(|(name, row)| {
        let thread = std::thread::Builder::new().name(name.clone()).spawn(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(run(row));
        }).unwrap();
        (name, thread)
    }).collect();
    let rows = threads.len();
    let failed: Vec<_> = threads.into_iter().filter_map(|(name, thread)| thread.join().err().map(|panic| {
        let why = panic.downcast_ref::<String>().cloned().or_else(|| panic.downcast_ref::<&str>().map(|s| s.to_string()));
        format!("{name}: {}", why.unwrap_or_default())
    })).collect();
    assert!(failed.is_empty(), "{} of {rows} rows failed:\n{}", failed.len(), failed.join("\n"));
}

