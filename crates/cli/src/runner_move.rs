//! `runner move`: point a copied runner's state at its new paths (ov-1679). The work is the daemon's
//! `runner_move`; this reads the prefixes and says what changed.
use std::fmt::Write as _;

use farcooler_daemon::runner_move::{MoveReport, MoveRequest, move_state};
use farcooler_daemon_contracts::{paths, start_hold::StartHold};
use farcooler_store::runner_move::Prefixes;

use crate::Fallible;

#[derive(clap::Args, Debug)]
pub(crate) struct Args {
    /// The old runner's runtime directory, as its paths were stored: on a Mac canary runner,
    /// `/Users/<you>/Library/Application Support/com.farcooler.FarCoolerCanary`.
    #[arg(long, value_name = "PATH", required_unless_present_any = ["begin", "cancel"])]
    pub(crate) from_root: Option<String>,
    /// The old runner's home directory, where its repository checkouts were (`/Users/<you>`).
    #[arg(long, value_name = "PATH")]
    pub(crate) from_home: Option<String>,
    /// This runner's home directory. Defaults to `$HOME`.
    #[arg(long, value_name = "PATH")]
    pub(crate) home: Option<String>,
    /// Another prefix to move, such as a checkout outside the home. Repeat for each.
    #[arg(long = "map", value_name = "OLD=NEW")]
    pub(crate) maps: Vec<String>,
    /// Do everything to a private copy of the database, print what changed, and write nothing.
    #[arg(long)]
    pub(crate) dry_run: bool,
    /// Before copying: stop this runner, and let nothing start it until the move finishes or `--cancel`.
    #[arg(long, conflicts_with_all = ["cancel", "from_root", "from_home", "home", "maps", "dry_run"])]
    pub(crate) begin: bool,
    /// Give up a move that was begun, so this runner can start again on whatever is in its runtime directory.
    #[arg(long, conflicts_with_all = ["from_root", "from_home", "home", "maps", "dry_run"])]
    pub(crate) cancel: bool,
}

/// Mark the move first, then stop the daemon, so nothing starts one in between. The service stays on: a daemon it
/// starts finds the mark and exits.
async fn begin(root: &std::path::Path) -> Result<&'static str, Box<dyn std::error::Error>> {
    StartHold::Moving.set(root).map_err(|e| format!("Couldn't mark the move in {}: {e}", root.display()))?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let socket = root.join("farcoolerd.sock");
        crate::daemon_link::stop_on(&socket).await?;
        crate::standalone_shared::wait_for_runtime_stop(&socket).await?;
    }
    Ok("begun")
}

fn cancel(root: &std::path::Path) -> std::io::Result<&'static str> {
    Ok(if StartHold::Moving.clear(root)? { "cancelled" } else { "no_move" })
}

fn prefixes(args: &Args, root: &std::path::Path) -> Result<Prefixes, String> {
    let from_root = args.from_root.clone().ok_or("Name the old runner's runtime directory with --from-root.")?;
    let mut pairs = vec![(from_root, root.to_string_lossy().into_owned())];
    if let Some(old) = &args.from_home {
        let new = match &args.home {
            Some(home) => home.clone(),
            None => std::env::var("HOME").map_err(|_| "Name this runner's home with --home: $HOME isn't set.".to_string())?,
        };
        pairs.push((old.clone(), new));
    }
    for map in &args.maps {
        let (old, new) = map.split_once('=').ok_or_else(|| format!("--map {map} has to be OLD=NEW."))?;
        pairs.push((old.into(), new.into()));
    }
    Prefixes::new(pairs)
}

pub(crate) async fn run(runner: Option<&str>, args: Args, json: bool) -> Fallible {
    if runner.is_some() {
        return Err("Run `runner move` on the new runner itself, as its Unix user, without --runner.".into());
    }
    if args.begin || args.cancel {
        let root = paths::ensure_runtime_dir()?;
        let action = if args.begin { begin(&root).await? } else { cancel(&root)? };
        if json {
            println!("{}", serde_json::json!({ "action": action }));
        } else {
            println!("{}", match action {
                "begun" => format!("The runner is stopped, and nothing starts it until the move is done. Copy the old runner's \
                    files into {}, then run `runner move` (docs/runners.md).", root.display()),
                "cancelled" => "The move is cancelled, and this runner can start again. A copy that wasn't finished is still \
                    in its runtime directory.".into(),
                _ => "No move was in progress here, so nothing was changed.".to_string(),
            });
        }
        return Ok(());
    }
    let root = paths::selection()?.root().to_path_buf();
    let root = root.canonicalize().map_err(|e| format!("Couldn't read {}: {e}", root.display()))?;
    let prefixes = prefixes(&args, &root)?;
    let report = move_state(MoveRequest { root, prefixes, dry_run: args.dry_run }).await?;
    if json {
        println!("{}", serde_json::to_string_pretty(&report)?);
    } else {
        print!("{}", render(&report));
    }
    Ok(())
}

fn plural(n: usize, one: &str, many: &str) -> String { format!("{n} {}", if n == 1 { one } else { many }) }

fn short(pin: &str) -> &str { pin.get(..16).unwrap_or(pin) }

/// The report, as the person who ran the move reads it.
pub(crate) fn render(report: &MoveReport) -> String {
    let mut out = String::new();
    if report.dry_run {
        let _ = writeln!(out, "Dry run: nothing was written. Run it again without --dry-run to move.");
    } else {
        let _ = writeln!(out, "Moved the state in {}.", report.root.display());
    }
    let _ = writeln!(out, "\nPrefixes, longest first");
    for p in report.prefixes.iter() { let _ = writeln!(out, "  {} -> {}", p.old, p.new); }

    let paths = plural(report.paths.changed.len() + report.paths.runs.len(), "path", "paths");
    let _ = writeln!(out, "\n{}", if report.dry_run { format!("Would rewrite {paths}") } else { format!("Rewrote {paths}") });
    for c in &report.paths.changed {
        let _ = writeln!(out, "  {}.{}  {} -> {}", c.table, c.column, c.before, c.after);
    }
    for c in &report.paths.runs {
        let _ = writeln!(out, "  {}, {}  {} -> {}", c.table, c.item, c.before, c.after);
    }
    if !report.paths.kept.is_empty() {
        let _ = writeln!(out, "\nLeft {} alone, under no old prefix", plural(report.paths.kept.len(), "path", "paths"));
        for k in &report.paths.kept {
            let _ = writeln!(out, "  {}.{}  {}, {}", k.table, k.column, k.value, plural(k.rows, "row", "rows"));
        }
    }

    let workflows = plural(report.workflows.len(), "workflow", "workflows");
    let _ = writeln!(out, "\n{}", if report.dry_run { format!("Would publish {workflows} again") } else { format!("Published {workflows} again") });
    for w in &report.workflows {
        let _ = writeln!(out, "  {}, workspace {}: {} -> {}", w.name.as_deref().unwrap_or("Unnamed"), w.workspace, short(&w.from_pin), short(&w.to_pin));
        for (before, after) in &w.moved { let _ = writeln!(out, "    {before} -> {after}"); }
        for warning in &w.warnings { let _ = writeln!(out, "    Check: {warning}"); }
    }
    if !report.workflows_kept.is_empty() {
        let _ = writeln!(out, "\nLeft {} as published: no old path in them", plural(report.workflows_kept.len(), "workflow", "workflows"));
        for w in &report.workflows_kept { let _ = writeln!(out, "  {w}"); }
    }
    if !report.parked.is_empty() {
        let _ = writeln!(out, "\nKept {} at their step", plural(report.parked.len(), "run", "runs"));
        for r in &report.parked {
            let what = if r.why == "Held" {
                "held: the engine moves it onto the new workflow once it's resumed"
            } else {
                "waiting on a person: it keeps waiting, and the engine moves it onto the new workflow when the runner starts"
            };
            let _ = writeln!(out, "  {}, {}: {what}", r.item, r.why);
        }
    }

    let _ = writeln!(out, "\nWorktrees");
    if report.repairs.is_empty() { let _ = writeln!(out, "  No worktree to repair."); }
    for r in &report.repairs {
        for (file, before, after) in &r.records {
            let _ = writeln!(out, "  {}: {before} -> {after}", file.display());
        }
        if !r.worktrees.is_empty() || !r.records.is_empty() {
            let status = match r.ok { None => "Would run", Some(true) => "Ran", Some(false) => "Failed" };
            let _ = writeln!(out, "  {status}: git -C {} worktree repair, {}", r.checkout.display(), plural(r.worktrees.len(), "worktree", "worktrees"));
            for w in &r.worktrees { let _ = writeln!(out, "    {}", w.display()); }
            for line in r.output.lines() { let _ = writeln!(out, "    {line}"); }
        }
        for m in &r.missing {
            let _ = writeln!(out, "  Missing: {}. Copy it or create it again from its branch, then run `git worktree repair` from {}.",
                m.display(), r.checkout.display());
        }
    }
    if !report.dry_run {
        let _ = writeln!(out, "\nStart the runner, then check `status`, `task list`, each `workspace charter` and `workflow get` (docs/runners.md).");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{Args, prefixes};

    fn args(maps: &[&str]) -> Args {
        Args { begin: false, cancel: false, from_root: Some("/Users/me/Library/Application Support/com.farcooler.FarCoolerCanary".into()),
            from_home: Some("/Users/me".into()), home: Some("/home/me".into()), maps: maps.iter().map(|m| m.to_string()).collect(), dry_run: true }
    }

    #[test]
    fn the_root_the_home_and_each_map_are_prefixes() {
        let root = std::path::Path::new("/home/me/.local/share/farcoolercanary");
        let p = prefixes(&args(&["/Volumes/work=/srv/work"]), root).unwrap();
        assert_eq!(p.map("/Users/me/Library/Application Support/com.farcooler.FarCoolerCanary/worktrees/a").as_deref(),
            Some("/home/me/.local/share/farcoolercanary/worktrees/a"));
        assert_eq!(p.map("/Users/me/Dev/x").as_deref(), Some("/home/me/Dev/x"));
        assert_eq!(p.map("/Volumes/work/y").as_deref(), Some("/srv/work/y"));
        assert!(prefixes(&args(&["nope"]), root).unwrap_err().contains("OLD=NEW"));
    }

    #[test]
    fn a_dry_run_says_what_it_would_do_without_counts_in_parentheses() {
        use farcooler_daemon::runner_move::{MoveReport, Repair, Republished};
        use farcooler_store::runner_move::{PathChange, PathKept, PathPlan, RunPathChange};
        let root = std::path::Path::new("/home/me/.local/share/farcoolercanary");
        let report = MoveReport { dry_run: true, root: root.into(), prefixes: prefixes(&args(&[]), root).unwrap(),
            paths: PathPlan {
                changed: vec![PathChange { table: "repositories", column: "canonical_git_dir", rowid: 1,
                    before: "/Users/me/Dev/x/.git".into(), after: "/home/me/Dev/x/.git".into() }],
                runs: vec![RunPathChange { table: "workflow_states", workspace: "w1".into(), item: "ov-1".into(),
                    before: "/Users/me/w/ov-1".into(), after: "/home/me/w/ov-1".into() }],
                kept: vec![PathKept { table: "agents", column: "session_cwd", value: "/Volumes/w".into(), rows: 3 }] },
            workflows: vec![Republished { workspace: "w1".into(), name: Some("x".into()), from_pin: "wf1:aaaaaaaaaaaaaaaaaaaa".into(),
                to_pin: "wf1:bbbbbbbbbbbbbbbbbbbb".into(), moved: vec![("/Users/me/Dev/x".into(), "/home/me/Dev/x".into())], warnings: vec![] }],
            workflows_kept: vec![], parked: vec![],
            repairs: vec![Repair { checkout: "/home/me/Dev/x".into(), worktrees: vec!["/home/me/w/a".into()], missing: vec![],
                records: vec![], ok: None, output: String::new() }] };
        let text = super::render(&report);
        for line in ["Dry run: nothing was written.", "Would rewrite 2 paths", "workflow_states, ov-1  /Users/me/w/ov-1 -> /home/me/w/ov-1", "repositories.canonical_git_dir  /Users/me/Dev/x/.git -> /home/me/Dev/x/.git",
            "Left 1 path alone", "agents.session_cwd  /Volumes/w, 3 rows", "Would publish 1 workflow again", "x, workspace w1: wf1:aaaaaaaaaaaa -> wf1:bbbbbbbbbbbb",
            "Would run: git -C /home/me/Dev/x worktree repair, 1 worktree"] {
            assert!(text.contains(line), "{line:?} isn't in:\n{text}");
        }
        assert!(!text.contains("Start the runner"), "a dry run doesn't say what to do after a move");
        assert!(!text.contains('('), "{text}");
    }

    #[test]
    fn runner_move_parses() {
        use clap::Parser;
        let cli = crate::Cli::try_parse_from(["farcooler", "runner", "move", "--from-root", "/Users/me/r", "--from-home", "/Users/me",
            "--map", "/a=/b", "--dry-run"]).expect("parses");
        let crate::Command::RunnerCmd(crate::runner_cmd::RunnerCmd::Move(a)) = cli.command else { panic!("not runner move") };
        assert!(a.dry_run && a.maps == ["/a=/b"] && a.from_home.as_deref() == Some("/Users/me"));
        let parses = |args: &[&str]| crate::Cli::try_parse_from(["farcooler", "runner", "move"].iter().chain(args)).is_ok();
        assert!(parses(&["--begin"]) && parses(&["--cancel"]));
        assert!(!parses(&[]) && !parses(&["--begin", "--cancel"]) && !parses(&["--begin", "--from-root", "/r"]));
    }
}
