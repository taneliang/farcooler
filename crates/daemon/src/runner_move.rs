//! Move a runner's state onto a new machine (ov-1679, reports/ov-1661.md §2).
//!
//! Run on the new runner, over a copy of the old one's runtime directory, while its daemon is stopped. It refuses
//! while an engine run is running or queued, or while a daemon holds the copy. Then it rewrites the database's path
//! columns old prefix to new (`farcooler_store::runner_move`), publishes each workspace's workflow again with its
//! paths moved, since a published configuration can't be edited, and runs `git worktree repair` from each main
//! checkout. A dry run does all of that to a private copy of the database and throws the copy away, so it reports
//! exactly what the move would do and writes nothing.
//!
//! Each step can be run again: moved paths are under no old prefix, and a moved workflow names no old path. So a
//! move stopped part way is finished by running it again.
use std::fs::File;
use std::path::{Path, PathBuf};

use farcooler_protocol::workflow_config::{AdapterConfiguration, CodingConfig, CodingHarness, LaunchFile};
use farcooler_store::Store;
use farcooler_store::runner_move::{EngineRun, PathPlan, Prefixes, engine_runs_at};
use farcooler_store::workflow_publication::Write;
use serde::Serialize;

/// What to move, and where.
pub struct MoveRequest {
    /// The new runner's runtime root, holding the copy.
    pub root: PathBuf,
    pub prefixes: Prefixes,
    pub dry_run: bool,
}

/// A workspace's workflow, published again with its paths moved.
#[derive(Clone, Debug, Serialize)]
pub struct Republished {
    pub workspace: String,
    pub name: Option<String>,
    pub from_pin: String,
    pub to_pin: String,
    /// Each value in the configuration that moved, before and after.
    pub moved: Vec<(String, String)>,
    /// What still needs a person after the runner starts: a pinned file that differs at its new path, or a
    /// repository that doesn't agree with the board's.
    pub warnings: Vec<String>,
}

/// `git worktree repair` from one main checkout.
#[derive(Clone, Debug, Serialize)]
pub struct Repair {
    pub checkout: PathBuf,
    pub worktrees: Vec<PathBuf>,
    /// Moved worktrees with nothing at their new path: copy or re-create them, then run `git worktree repair`.
    pub missing: Vec<PathBuf>,
    /// The checkout's records of where each of its worktrees is (`.git/worktrees/<name>/gitdir`) that named an old
    /// path, before and after. They're rewritten before git runs: `git worktree repair` follows every record to the
    /// worktree it names and rewrites that worktree's `.git` file, and an old path may still be the old runner's.
    pub records: Vec<(PathBuf, String, String)>,
    /// `None` on a dry run, or when there was nothing to repair.
    pub ok: Option<bool>,
    pub output: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct MoveReport {
    pub dry_run: bool,
    pub root: PathBuf,
    pub prefixes: Prefixes,
    pub paths: PathPlan,
    pub workflows: Vec<Republished>,
    /// Workspaces whose workflow names no old path, published as they were.
    pub workflows_kept: Vec<String>,
    /// Runs waiting on a person or held, which the move leaves alone.
    pub parked: Vec<EngineRun>,
    pub repairs: Vec<Repair>,
}

/// A lock a daemon holds while it runs, held here for the move so none starts part way. Absent, nobody holds it.
fn hold(path: &Path) -> Result<Option<File>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Couldn't open {}: {err}", path.display())),
    };
    match rustix::fs::flock(&file, rustix::fs::FlockOperation::NonBlockingLockExclusive) {
        Ok(()) => Ok(Some(file)),
        Err(rustix::io::Errno::WOULDBLOCK) => Err(format!(
            "A daemon holds {}. Stop the runner before moving its state, and keep it stopped until the move is done.",
            path.display())),
        Err(err) => Err(format!("Couldn't lock {}: {err}", path.display())),
    }
}

fn runs_line(runs: &[EngineRun]) -> String {
    runs.iter().map(|r| format!("{} ({})", r.item, r.why)).collect::<Vec<_>>().join(", ")
}

/// Every string in `value` moved by `prefixes`, and what moved.
fn move_strings(value: &mut serde_json::Value, prefixes: &Prefixes, moved: &mut Vec<(String, String)>) {
    match value {
        serde_json::Value::String(text) => if let Some(after) = prefixes.map_text(text) {
            let pair = (std::mem::replace(text, after.clone()), after);
            if !moved.contains(&pair) { moved.push(pair); }
        },
        serde_json::Value::Array(items) => items.iter_mut().for_each(|v| move_strings(v, prefixes, moved)),
        serde_json::Value::Object(map) => map.values_mut().for_each(|v| move_strings(v, prefixes, moved)),
        _ => {}
    }
}

/// What a person has to look at in `config` once it's moved: each pinned file that isn't the engine's own and
/// reads differently at its new path, and a local landing whose config does.
fn pinned_file_warnings(root: &Path, config: &CodingConfig) -> Vec<String> {
    let mut warnings = Vec::new();
    let mut check = |path: &Path, digest: &str, what: &str| match std::fs::read(path) {
        Err(_) => warnings.push(format!("{what} {} isn't there. Copy it before starting the runner.", path.display())),
        Ok(bytes) if farcooler_workflow::digest(&bytes) != digest => warnings.push(format!(
            "{what} {} differs from the one the workflow pinned. Run `workspace re-pin` once the runner starts.", path.display())),
        Ok(_) => {}
    };
    if let CodingHarness::Native { settings, project_hooks, codex_hooks, .. } = &config.harness {
        let files: [&Option<LaunchFile>; 3] = [settings, project_hooks, codex_hooks];
        for file in files.into_iter().flatten() {
            if !crate::workflow_starter::is_engine_hooks(root, &file.path) { check(&file.path, &file.digest, "The hooks file"); }
        }
    }
    if let Some(landing) = &config.landing {
        let to = landing.repository.to_string_lossy();
        if !(to.starts_with("ssh://") || to.starts_with("https://")) {
            check(&landing.repository.join("config"), &landing.config_digest, "The landing repository's config");
        }
    }
    warnings
}

/// Publish `workspace`'s workflow again with its paths moved, when it names any. `None` when it names none.
fn republish(store: &Store, root: &Path, workspace: &str, prefixes: &Prefixes, write: bool) -> Result<Option<Republished>, String> {
    let failed = |e: &dyn std::fmt::Display| format!("Couldn't read the workflow of workspace {workspace}: {e}");
    let Some(current) = store.workflow_configuration(workspace).map_err(|e| failed(&e))? else { return Ok(None) };
    let Some(AdapterConfiguration::Coding(config)) = &current.adapter else { return Ok(None) };
    let mut value = serde_json::to_value(config).map_err(|e| failed(&e))?;
    let mut moved = Vec::new();
    move_strings(&mut value, prefixes, &mut moved);
    if moved.is_empty() { return Ok(None); }
    let next: CodingConfig = serde_json::from_value(value).map_err(|e| failed(&e))?;
    let next = crate::workflow_starter::repin_engine_hooks(root, &next, write);
    let mut warnings = pinned_file_warnings(root, &next);
    // The engine refuses a configuration whose repository isn't the workspace's (`validate_workspace_repository`).
    if let Ok(id) = uuid::Uuid::parse_str(workspace)
        && let Ok(board) = store.get_workspace(id)
        && let Ok(repository) = store.get_repository(board.repository_id)
        && Path::new(&repository.canonical_git_dir) != next.repository.join(".git")
    {
        warnings.push(format!("The board's repository is {} but the workflow's is {}. Publish a workflow for {} once the runner starts.",
            repository.canonical_git_dir, next.repository.display(), Path::new(&repository.canonical_git_dir).parent().unwrap_or(Path::new("/")).display()));
    }
    // Each step names its adapter by pin, so the definition moves with it.
    let definition = crate::workflow_starter::repin_definition(&current.definition, config, &next)
        .unwrap_or_else(|| current.definition.clone());
    // What the engine checks at every Start. A command missing on this machine fails it: still publish, since the
    // old paths can't run here either, and say what to fix.
    if let Err(error) = crate::workflow_runtime::CodingConfigExt::validate_definition(&next, &definition) {
        warnings.push(format!("The engine will refuse this workflow until it's fixed: {error}."));
    }
    let adapter = AdapterConfiguration::Coding(next);
    let revision = store.workflow_state(workspace).map_err(|e| failed(&e))?.map_or(0, |s| s.revision);
    let pin = farcooler_store::workflow_publication::notification_configuration_pin(&definition, Some(&adapter), current.notifications.as_ref());
    let reason = "Runner moved: its paths are the new runner's (ov-1679)";
    let payload = serde_json::json!(["runner-move", {"reason": reason, "prefixes": prefixes}]).to_string();
    let receipt = store.workflow_wire_write(workspace, &format!("runner-move:{pin}"), &payload, Write::Publish {
        expected_pin: Some(&current.pin), definition: &definition, adapter: Some(&adapter),
        notifications: current.notifications.as_ref(), revision,
    }).map_err(|e| format!("Couldn't publish the moved workflow of workspace {workspace}: {e}"))?;
    if let Err(refusal) = receipt.result {
        return Err(format!("The engine refused the moved workflow of workspace {workspace}: {refusal:?}"));
    }
    Ok(Some(Republished { workspace: workspace.into(), name: store.workspace_name(workspace), from_pin: current.pin.clone(),
        to_pin: pin, moved, warnings }))
}

/// Each record in `git_dir/worktrees/*/gitdir` that names an old path, and what it becomes.
fn worktree_records(git_dir: &Path, prefixes: &Prefixes) -> Vec<(PathBuf, String, String)> {
    let Ok(entries) = std::fs::read_dir(git_dir.join("worktrees")) else { return Vec::new() };
    let mut records: Vec<_> = entries.flatten().filter_map(|entry| {
        let file = entry.path().join("gitdir");
        let before = std::fs::read_to_string(&file).ok()?;
        let after = prefixes.map(before.trim_end())?;
        Some((file, before.trim_end().to_string(), after))
    }).collect();
    records.sort();
    records
}

/// The worktrees under a new prefix, by the main checkout each belongs to: the ones this run moved, and any an
/// earlier run moved and didn't get to repair. Every moved checkout is listed, so its records are moved too.
fn repairs(store: &Store, prefixes: &Prefixes) -> Result<Vec<Repair>, String> {
    let worktrees = store.list_all_worktrees().map_err(|e| format!("Couldn't list the worktrees: {e}"))?;
    let mut by_repository: std::collections::BTreeMap<uuid::Uuid, Vec<PathBuf>> = Default::default();
    for worktree in worktrees.iter().filter(|w| !w.is_main_checkout && prefixes.is_new(&w.worktree_path)) {
        by_repository.entry(worktree.repository_id).or_default().push(PathBuf::from(&worktree.worktree_path));
    }
    let mut out = Vec::new();
    let listed = |e: farcooler_core::DomainError| format!("Couldn't list the repositories: {e}");
    let mut repositories = Vec::new();
    for root in store.list_repository_roots().map_err(listed)? {
        repositories.extend(store.list_repositories_for_root(root.id).map_err(listed)?);
    }
    for repository in repositories.into_iter().filter(|r| prefixes.is_new(&r.canonical_git_dir)) {
        let paths = by_repository.remove(&repository.id).unwrap_or_default();
        let git_dir = PathBuf::from(&repository.canonical_git_dir);
        let checkout = git_dir.parent().map_or_else(|| git_dir.clone(), Path::to_path_buf);
        let records = worktree_records(&git_dir, prefixes);
        if paths.is_empty() && records.is_empty() { continue; }
        let (worktrees, missing) = paths.into_iter().partition(|p| p.join(".git").exists());
        out.push(Repair { checkout, worktrees, missing, records, ok: None, output: String::new() });
    }
    Ok(out)
}

/// Move the state in `request.root` (see the module).
pub async fn move_state(request: MoveRequest) -> Result<MoveReport, String> {
    let MoveRequest { root, prefixes, dry_run } = request;
    if !root.is_dir() {
        return Err(format!("{} isn't a runner's runtime directory: it isn't there.", root.display()));
    }
    let root = root.canonicalize().map_err(|e| format!("Couldn't read {}: {e}", root.display()))?;
    if prefixes.is_old(&root.to_string_lossy()) {
        return Err(format!("{} is under an old prefix: that's the runner being moved from. Run this on the new runner, over its copy.", root.display()));
    }
    let db = root.join("farcooler.db");
    if !db.is_file() {
        return Err(format!("There's no farcooler.db in {}. Copy the old runner's there first.", root.display()));
    }
    if std::fs::metadata(root.join("farcooler.db-journal")).is_ok_and(|m| m.len() > 0) {
        return Err("farcooler.db-journal is next to the database: it was copied while the runner was writing. \
            Stop the old runner and copy farcooler.db again.".into());
    }
    let _daemon = hold(&root.join("farcoolerd.lock"))?;
    let _engine = hold(&root.join("workflow").join("writer.lock"))?;
    let runs = engine_runs_at(&db).map_err(|e| format!("Couldn't read the engine's runs: {e}"))?;
    if !runs.busy.is_empty() {
        return Err(format!("The engine has runs that are running or queued: {}. Let them finish or cancel them on the old \
            runner, stop it, and copy its state again.", runs_line(&runs.busy)));
    }

    // A dry run moves a private copy, so it reports what the move would do by doing it.
    let scratch = if dry_run {
        let dir = tempfile::Builder::new().prefix("farcooler-move-").tempdir()
            .map_err(|e| format!("Couldn't make a folder for the dry run: {e}"))?;
        std::fs::copy(&db, dir.path().join("farcooler.db")).map_err(|e| format!("Couldn't copy the database for the dry run: {e}"))?;
        Some(dir)
    } else { None };
    let target = scratch.as_ref().map_or_else(|| db.clone(), |dir| dir.path().join("farcooler.db"));
    let store = Store::open(&target).map_err(|e| format!("Couldn't open {}: {e}", db.display()))?;

    let paths = store.move_paths(&prefixes).map_err(|e| format!("Couldn't rewrite the stored paths: {e}"))?;
    let mut workflows = Vec::new();
    let mut workflows_kept = Vec::new();
    for workspace in store.workflow_selections().map_err(|e| format!("Couldn't list the workflows: {e}"))? {
        match republish(&store, &root, &workspace, &prefixes, !dry_run)? {
            Some(republished) => workflows.push(republished),
            None => workflows_kept.push(workspace),
        }
    }
    let mut repairs = repairs(&store, &prefixes)?;
    drop(store);
    if !dry_run {
        for repair in repairs.iter_mut() {
            for (file, _, after) in &repair.records {
                std::fs::write(file, format!("{after}\n")).map_err(|e| format!("Couldn't write {}: {e}", file.display()))?;
            }
            if repair.worktrees.is_empty() && repair.records.is_empty() { continue; }
            let mut args = vec!["worktree", "repair"];
            args.extend(repair.worktrees.iter().filter_map(|p| p.to_str()));
            match crate::git::git(&repair.checkout, &args).await {
                Ok(out) => {
                    repair.ok = Some(out.ok);
                    repair.output = format!("{}{}", out.stdout, out.stderr).trim().to_string();
                }
                Err(err) => {
                    repair.ok = Some(false);
                    repair.output = err.to_string();
                }
            }
        }
    }
    Ok(MoveReport { dry_run, root, prefixes, paths, workflows, workflows_kept, parked: runs.parked, repairs })
}

#[cfg(test)]
mod tests {
    use super::move_strings;
    use farcooler_store::runner_move::Prefixes;

    #[test]
    fn every_string_in_a_configuration_moves_and_each_change_is_said_once() {
        let prefixes = Prefixes::new([("/Users/me".to_string(), "/home/me".to_string())]).unwrap();
        let mut value = serde_json::json!({"repository": "/Users/me/Dev/x", "argv": ["/Users/me/ci.py", "/usr/bin/true"],
            "environment": {"PATH": "/Users/me/.local/bin:/usr/bin"}, "again": "/Users/me/ci.py", "count": 3});
        let mut moved = Vec::new();
        move_strings(&mut value, &prefixes, &mut moved);
        assert_eq!(value["repository"], "/home/me/Dev/x");
        assert_eq!(value["argv"], serde_json::json!(["/home/me/ci.py", "/usr/bin/true"]));
        assert_eq!(value["environment"]["PATH"], "/home/me/.local/bin:/usr/bin");
        assert_eq!(moved.iter().filter(|(before, _)| before == "/Users/me/ci.py").count(), 1);
        assert_eq!(moved.len(), 3);
    }
}
