//! Move a runner's state onto a new machine (ov-1679, reports/ov-1661.md §2).
//!
//! Run on the new runner, over a copy of the old one's runtime directory, while its daemon is stopped. It refuses
//! while an engine run is running or queued, or while a daemon holds the copy. Then it rewrites the database's path
//! columns and each run's worktree paths old prefix to new (`farcooler_store::runner_move`), publishes each workspace's workflow again with its
//! paths moved, since a published configuration can't be edited, and runs `git worktree repair` from each main
//! checkout. A dry run does all of that to a private copy of the database and throws the copy away, so it reports
//! exactly what the move would do and writes nothing.
//!
//! While it writes, and from `runner move --begin` on, the root is marked (`StartHold::Moving`) so no daemon starts on
//! a copy that isn't whole (ov-1701). A move that finishes clears the mark.
//!
//! Each step can be run again: moved paths are under no old prefix, and a moved workflow names no old path. So a
//! move stopped part way is finished by running it again.
use std::fs::File;
use std::path::{Path, PathBuf};

use farcooler_daemon_contracts::start_hold::StartHold;
use farcooler_protocol::workflow_config::{AdapterConfiguration, CodingConfig, CodingHarness, LaunchFile};
use farcooler_store::Store;
use farcooler_store::runner_move::{EngineRun, PathPlan, Prefixes, engine_runs_at};
use farcooler_store::workflow_publication::{Configuration, Write};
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

/// `config` with each of the engine's own hook files it pins written into `dir` and pinned there instead, and
/// `definition` re-pinned to match: what a dry run checks. A dry run names the files the move would write under the
/// root without writing them (ov-1699), so checking the moved workflow as it stands would refuse every one as
/// changed; this copy differs from it only in where those files sit, so every other check still runs as the moved
/// runner's will.
fn staged(root: &Path, config: &CodingConfig, definition: &farcooler_workflow::Definition, dir: &Path)
    -> Result<(CodingConfig, farcooler_workflow::Definition), String>
{
    let mut copy = config.clone();
    if let CodingHarness::Native { settings, project_hooks, codex_hooks, .. } = &mut copy.harness {
        let files = crate::workflow_starter::engine_hook_files(root);
        for file in [settings, project_hooks, codex_hooks].into_iter().flatten() {
            let Some((_, text)) = files.iter().find(|(engine, _)| engine == file) else { continue };
            let Some(name) = file.path.file_name() else { continue };
            let to = dir.join(name);
            std::fs::write(&to, text).map_err(|e| format!("Couldn't stage {} for the dry run: {e}", to.display()))?;
            file.path = to;
        }
    }
    let definition = crate::workflow_starter::repin_definition(definition, config, &copy).unwrap_or_else(|| definition.clone());
    Ok((copy, definition))
}

/// `previous` as the move that published `current_pin` for `workspace` moved it, when a move did: the same workflow
/// with its paths moved and the engine's own hook files pinned under `root`. A run on `previous` carries its progress
/// onto the moved publication, so one waiting on a review is still waiting on it after the move (ov-1700). Any other
/// difference between the two is a change, and compares as one.
pub(crate) fn moved_publication(store: &Store, root: &Path, workspace: &str, current_pin: &str, previous: &Configuration)
    -> Option<Configuration>
{
    let prefixes = store.runner_move_prefixes(workspace, current_pin).ok()??;
    let Some(AdapterConfiguration::Coding(config)) = &previous.adapter else { return None };
    let next = moved_config(config, &prefixes, &mut Vec::new()).ok()??;
    let next = crate::workflow_starter::repin_engine_hooks(root, &next, false);
    let definition = crate::workflow_starter::repin_definition(&previous.definition, config, &next)
        .unwrap_or_else(|| previous.definition.clone());
    Some(Configuration { pin: previous.pin.clone(), definition, adapter: Some(AdapterConfiguration::Coding(next)),
        notifications: previous.notifications.clone() })
}

/// `config` with its paths moved, adding each change to `moved`. `None` when it names no old path.
fn moved_config(config: &CodingConfig, prefixes: &Prefixes, moved: &mut Vec<(String, String)>)
    -> serde_json::Result<Option<CodingConfig>>
{
    let mut value = serde_json::to_value(config)?;
    move_strings(&mut value, prefixes, moved);
    if moved.is_empty() { return Ok(None); }
    serde_json::from_value(value).map(Some)
}

/// Publish `workspace`'s workflow again with its paths moved, when it names any. `None` when it names none. `staging`
/// is a dry run's own folder: the move writes the engine's hook files under the root, a dry run writes them there.
fn republish(store: &Store, root: &Path, workspace: &str, prefixes: &Prefixes, staging: Option<&Path>) -> Result<Option<Republished>, String> {
    let write = staging.is_none();
    let failed = |e: &dyn std::fmt::Display| format!("Couldn't read the workflow of workspace {workspace}: {e}");
    let Some(current) = store.workflow_configuration(workspace).map_err(|e| failed(&e))? else { return Ok(None) };
    let Some(AdapterConfiguration::Coding(config)) = &current.adapter else { return Ok(None) };
    let mut moved = Vec::new();
    let Some(next) = moved_config(config, prefixes, &mut moved).map_err(|e| failed(&e))? else { return Ok(None) };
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
    let checked = match staging { Some(dir) => Some(staged(root, &next, &definition, dir)?), None => None };
    let (config_checked, definition_checked) = checked.as_ref().map_or((&next, &definition), |(c, d)| (c, d));
    if let Err(error) = crate::workflow_runtime::CodingConfigExt::validate_definition(config_checked, definition_checked) {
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
        crate::git_writes::on_record(&git_dir);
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
    let marked = |e: std::io::Error| format!("Couldn't mark the move in {}: {e}", root.display());
    if StartHold::Retired.is_set(&root).map_err(marked)? {
        let cli = farcooler_protocol::CHANNEL.cli_binary_name();
        return Err(format!("{} is marked retired. If this is the old runner, run this on the new one. If it's the new one, \
            run `{cli} runner move --begin`, then `{cli} runner retire --undo`, which starts nothing while a move is in \
            progress, and run this again.", root.display()));
    }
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
    if std::fs::metadata(root.join("farcooler.db-wal")).is_ok_and(|m| m.len() > 0) {
        return Err("farcooler.db-wal is next to the database: the old runner hadn't stopped cleanly when it was copied. \
            Start the old runner, stop it, and copy farcooler.db again.".into());
    }
    let _daemon = hold(&root.join("farcoolerd.lock"))?;
    let _engine = hold(&root.join("workflow").join("writer.lock"))?;
    let runs = engine_runs_at(&db).map_err(|e| format!("Couldn't read the engine's runs: {e}"))?;
    if !runs.busy.is_empty() {
        return Err(format!("The engine has runs that are running or queued: {}. Let them finish or cancel them on the old \
            runner, stop it, and copy its state again.", runs_line(&runs.busy)));
    }

    // From here a stop part way leaves a half-moved copy, so the mark outlives this process unless the move finishes.
    if !dry_run { StartHold::Moving.set(&root).map_err(marked)?; }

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
        match republish(&store, &root, &workspace, &prefixes, scratch.as_ref().map(|dir| dir.path()))? {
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
    if !dry_run { StartHold::Moving.clear(&root).map_err(marked)?; }
    Ok(MoveReport { dry_run, root, prefixes, paths, workflows, workflows_kept, parked: runs.parked, repairs })
}

#[cfg(test)]
mod tests {
    use super::move_strings;
    use farcooler_store::runner_move::Prefixes;

    /// ov-1699: a dry run over a copied root, even one with only its database and no `workflow` folder yet, names the
    /// engine's own hook files the move would write there, writes none of them under the root, and checks the
    /// workflow against copies in its own folder, so it doesn't say the engine will refuse it.
    #[test]
    fn a_dry_run_checks_the_engines_hook_files_in_its_own_folder_and_writes_none_under_the_root() {
        use farcooler_protocol::workflow_config::{CodingCi, CodingCommand, CodingConfig, CodingHarness, LaunchFile};
        let (root, scratch) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let root = root.path().canonicalize().unwrap();
        let cmd = || CodingCommand { argv: vec!["/usr/bin/true".into()], environment: Default::default(), timeout_ms: 1000 };
        // What the old runner pinned, its prefix already moved: files the copy doesn't hold.
        let old = |name: &str| Some(LaunchFile { path: root.join(name), digest: "wf1:old".into() });
        let moved = CodingConfig { dependency_seed: None, security_reviews: vec![], repository: "/r".into(), base: "a".repeat(40),
            landing_ref: "refs/heads/main".into(), landing: None, pull_request: None,
            harness: CodingHarness::Native { preset: "claude:sonnet".into(), settings: old("workflow-claude-hooks-0123456789abcdef.json"),
                project_hooks: None, codex_hooks: old("workflow-codex-hooks-0123456789abcdef.json"), plugin_dir: None, prompt: String::new(),
                process: CodingCommand { argv: vec![], ..cmd() } },
            checks: vec![], reviewer: None, ci: CodingCi { repository: "o/r".into(), workflow: "CI".into(), event: "push".into(), command: cmd(), unrun: None } };
        let next = crate::workflow_starter::repin_engine_hooks(&root, &moved, false);
        let pinned = |config: &CodingConfig| -> Vec<LaunchFile> {
            let CodingHarness::Native { settings, codex_hooks, .. } = &config.harness else { unreachable!() };
            [settings, codex_hooks].into_iter().flatten().cloned().collect()
        };
        let holds = |file: &LaunchFile| std::fs::read(&file.path).is_ok_and(|bytes| farcooler_workflow::digest(&bytes) == file.digest);
        let named = pinned(&next);
        assert_eq!(named.len(), 2);
        assert!(named.iter().all(|f| f.path.parent() == Some(root.as_path()) && f.digest != "wf1:old"),
            "the engine's files are this build's, under the new root, though it has no workflow folder yet: {named:?}");
        assert!(named.iter().all(|f| !holds(f)), "a dry run writes nothing under the root");

        let (checked, _) = super::staged(&root, &next, &farcooler_workflow::Definition::coding(), scratch.path()).unwrap();
        let staged = pinned(&checked);
        assert!(staged.iter().all(|f| f.path.starts_with(scratch.path()) && holds(f)), "{staged:?}");
        assert_eq!(staged.iter().map(|f| &f.digest).collect::<Vec<_>>(), named.iter().map(|f| &f.digest).collect::<Vec<_>>(),
            "the same bytes the move writes");
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0, "and still nothing under the root");
    }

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
