use super::{NOT_MOVED, PATH_COLUMNS, Prefixes, plan_paths};
use crate::Store;

fn prefixes(pairs: &[(&str, &str)]) -> Prefixes {
    Prefixes::new(pairs.iter().map(|(a, b)| (a.to_string(), b.to_string()))).unwrap()
}

/// A Mac runner moving to Linux: its root sits inside its home on both.
fn mac_to_linux() -> Prefixes {
    prefixes(&[
        ("/Users/me", "/home/me"),
        ("/Users/me/Library/Application Support/com.farcooler.FarCoolerCanary", "/home/me/.local/share/farcoolercanary"),
    ])
}

#[test]
fn the_longest_prefix_moves_a_path_and_only_whole_names_match() {
    let p = mac_to_linux();
    assert_eq!(p.map("/Users/me/Library/Application Support/com.farcooler.FarCoolerCanary/worktrees/overnight/ov-1"),
        Some("/home/me/.local/share/farcoolercanary/worktrees/overnight/ov-1".into()));
    assert_eq!(p.map("/Users/me/Dev/overnight/.git"), Some("/home/me/Dev/overnight/.git".into()));
    assert_eq!(p.map("/Users/me"), Some("/home/me".into()));
    assert_eq!(p.map("/Users/meg/Dev"), None, "another user's home only shares the letters");
    assert_eq!(p.map("/opt/homebrew/bin/gh"), None);
    assert!(p.is_old("/Users/me/x") && !p.is_old("/home/me/x"));
}

#[test]
fn a_prefix_inside_a_command_or_a_path_list_moves_too() {
    let p = mac_to_linux();
    assert_eq!(p.map_text("/Users/me/.local/bin:/opt/homebrew/bin:/Users/me/.cargo/bin"),
        Some("/home/me/.local/bin:/opt/homebrew/bin:/home/me/.cargo/bin".into()));
    assert_eq!(p.map_text("--config=/Users/me/.config/x.toml"), Some("--config=/home/me/.config/x.toml".into()));
    assert_eq!(p.map_text("cd '/Users/me/Dev' && make"), Some("cd '/home/me/Dev' && make".into()));
    assert_eq!(p.map_text("/srv/Users/me/x"), None, "not at a path's start");
    assert_eq!(p.map_text("/Users/meg"), None);
    assert_eq!(p.map_text("owner/name"), None);
}

#[test]
fn a_prefix_has_to_be_absolute_distinct_and_new_outside_old() {
    let refused = |pairs: &[(&str, &str)]| Prefixes::new(pairs.iter().map(|(a, b)| (a.to_string(), b.to_string()))).unwrap_err();
    assert!(refused(&[("Users/me", "/home/me")]).contains("isn't an absolute path"));
    assert!(refused(&[("/Users/me", "/Users/me/new")]).contains("inside the old"));
    assert!(refused(&[("/Users/me", "/Users/me")]).contains("inside the old"));
    assert!(refused(&[("/a", "/b"), ("/a/", "/c")]).contains("named twice"));
    assert!(refused(&[("/", "/b")]).contains("can't be `/`"));
    assert!(refused(&[("/a/../b", "/c")]).contains("without"));
    assert!(refused(&[]).contains("at least one"));
    assert_eq!(prefixes(&[("/a/", "/b/")]).map("/a/x"), Some("/b/x".into()), "a trailing slash is the same prefix");
}

/// Every column whose name says it holds a path is moved or named as one that isn't, so a path column added
/// later fails here until the move knows about it.
#[test]
fn every_path_column_is_moved_or_named() {
    let store = Store::open_in_memory().unwrap();
    let conn = store.conn();
    let mut stmt = conn.prepare(
        "SELECT m.name, c.name FROM sqlite_schema m, pragma_table_info(m.name) c
         WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'
           AND (c.name LIKE '%path%' OR c.name LIKE '%\\_dir' ESCAPE '\\' OR c.name LIKE '%cwd%' OR c.name = 'root')
         ORDER BY 1, 2").unwrap();
    let found: Vec<(String, String)> = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect();
    let unknown: Vec<_> = found.iter().filter(|(t, c)| !PATH_COLUMNS.contains(&(t.as_str(), c.as_str()))
        && !NOT_MOVED.iter().any(|(nt, nc, _)| nt == t && nc == c)).collect();
    assert!(unknown.is_empty(), "path columns the move doesn't know: {unknown:?}");
    for (table, column) in PATH_COLUMNS {
        assert!(found.iter().any(|(t, c)| t == table && c == column), "{table}.{column} isn't in the schema");
    }
}

#[test]
fn moving_paths_rewrites_the_old_ones_keeps_the_rest_and_runs_again_as_a_no_op() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path().join("farcooler.db")).unwrap();
    let host = uuid::Uuid::now_v7();
    let root = store.create_repository_root(host, "/Users/me/Dev", 1).unwrap();
    let repo = store.create_repository(host, root.id, "overnight", "/Users/me/Dev/overnight/.git", "").unwrap();
    store.create_worktree(repo.id, "ov-1", "/Users/me/Library/Application Support/com.farcooler.FarCoolerCanary/worktrees/overnight/ov-1", false).unwrap();
    store.create_worktree(repo.id, "elsewhere", "/Volumes/scratch/elsewhere", false).unwrap();
    let p = mac_to_linux();

    let planned = plan_paths(&store.conn(), &p).unwrap();
    assert_eq!(store.plan_paths(&p).unwrap(), planned);
    let moved = store.move_paths(&p).unwrap();
    assert_eq!(moved, planned, "the plan is what the move did");
    let afters: Vec<_> = moved.changed.iter().map(|c| (c.table, c.column, c.after.as_str())).collect();
    assert!(afters.contains(&("repository_roots", "path", "/home/me/Dev")), "{afters:?}");
    assert!(afters.contains(&("repositories", "canonical_git_dir", "/home/me/Dev/overnight/.git")), "{afters:?}");
    assert!(afters.contains(&("worktrees", "worktree_path", "/home/me/.local/share/farcoolercanary/worktrees/overnight/ov-1")), "{afters:?}");
    assert!(moved.kept.iter().any(|k| k.table == "worktrees" && k.value == "/Volumes/scratch/elsewhere" && k.rows == 1), "{:?}", moved.kept);

    assert_eq!(store.get_repository(repo.id).unwrap().canonical_git_dir, "/home/me/Dev/overnight/.git");
    let again = store.move_paths(&p).unwrap();
    assert!(again.changed.is_empty(), "a second run moves nothing: {:?}", again.changed);
}

#[test]
fn a_queued_run_is_busy_and_a_board_with_none_is_not() {
    use farcooler_workflow::{Command, Definition, Grant, Input};
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("farcooler.db");
    let store = Store::open(&db).unwrap();
    assert_eq!(super::engine_runs_at(&db).unwrap(), super::EngineRuns::default());
    let receipt = store.workflow_apply(&Input { landing_holds: Default::default(), busy_resources: Default::default(), schema: 1,
        id: "enqueue".into(), workspace: "ws".into(), expected_revision: 0, epoch: 1, source: "controller".into(), source_sequence: 1,
        now_ms: 1000, grant: Grant::Controller,
        command: Command::Enqueue { item: "ov-7".into(), definition: Definition::coding(), policy_pin: "policy-1".into(),
            resource: "r".into(), dependencies: Default::default(), initial_candidate: None } }).unwrap();
    assert!(receipt.result.is_ok(), "{receipt:?}");
    let runs = super::engine_runs_at(&db).unwrap();
    assert_eq!(runs.busy.iter().map(|r| r.item.as_str()).collect::<Vec<_>>(), ["ov-7"], "{runs:?}");
    assert!(runs.parked.is_empty());
}

/// ov-1699: a ticket a run owns keeps its line's worktree path, and the fence that refuses every other write to that
/// line must let the move through, then stand again exactly as it was. Of the fenced tables only `ticket_lines`
/// holds a path (`ticket_work`, `terminals` and `landing_tickets` have no path column, which
/// `every_path_column_is_moved_or_named` keeps true), so this is the one row a real board trips on.
#[test]
fn a_ticket_the_engine_owns_has_its_line_path_moved_and_its_fence_kept() {
    use crate::models::Actor;
    use crate::ticket_lines::NewTicketLine;
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path().join("farcooler.db")).unwrap();
    let host = uuid::Uuid::now_v7();
    let root = store.create_repository_root(host, "/Users/me/Dev", 1).unwrap();
    let repo = store.create_repository(host, root.id, "overnight", "/Users/me/Dev/overnight/.git", "").unwrap();
    let workspace = store.create_workspace(repo.id, "overnight", "ov").unwrap();
    let task = store.create_task(workspace.id, "Owned", Actor::User).unwrap();
    let before = "/Users/me/Library/Application Support/com.farcooler.FarCoolerCanary/worktrees/overnight/ov-1";
    store.put_on_line(task.id, &NewTicketLine { reason: String::new(), branch: "ov-1".into(), worktree_id: None,
        worktree_path: before.into(), stack_parent: None }, Actor::User).unwrap();
    store.conn().execute("INSERT INTO workflow_owned_items(workspace,item,task_id) VALUES(?1,'ov-1',?2)",
        rusqlite::params![workspace.id.to_string(), task.id.as_bytes().as_slice()]).unwrap();
    let triggers = |store: &Store| -> Vec<(String, String)> {
        let conn = store.conn();
        let mut stmt = conn.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' ORDER BY name").unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
    };
    let catalog = triggers(&store);
    let refused = |store: &Store| store.conn().execute("UPDATE ticket_lines SET worktree_path = '/elsewhere' WHERE task_id = ?1",
        [task.id.as_bytes().as_slice()]).unwrap_err().to_string();
    assert!(refused(&store).contains("task owned by workflow engine"), "the fence stands before the move");

    let moved = store.move_paths(&mac_to_linux()).unwrap();
    let after = "/home/me/.local/share/farcoolercanary/worktrees/overnight/ov-1";
    assert!(moved.changed.iter().any(|c| c.table == "ticket_lines" && c.before == before && c.after == after), "{:?}", moved.changed);
    let stored: String = store.conn().query_row("SELECT worktree_path FROM ticket_lines WHERE task_id = ?1",
        [task.id.as_bytes().as_slice()], |r| r.get(0)).unwrap();
    assert_eq!(stored, after);
    assert_eq!(triggers(&store), catalog, "every fence is back, byte for byte");
    assert!(refused(&store).contains("task owned by workflow engine"), "and still refuses a write that isn't the move");
}

/// ov-1700: build-output clean-ups name worktrees and engine folders too, and a retained tree's result is claimed
/// by comparing its stored text, so the moved text is exactly what the engine would write.
#[test]
fn a_clean_ups_paths_move_and_stay_spelled_as_the_engine_writes_them() {
    use farcooler_workflow::cleanup::{CleanupEffect, CleanupResult, OwnedDirectory, RetainedTree};
    use farcooler_workflow::RunTree;
    let store = Store::open_in_memory().unwrap();
    let effect = |root: &str| CleanupEffect { id: "c".into(), workspace: "ws".into(), revision: 1, item: "ov-1".into(), run: "r".into(),
        restart: None, tree: Some(RunTree { name: "n".into(), branch: "b".into(), path: format!("{root}/Dev/tree"), base: "a".repeat(40), adopted: false }),
        folders: vec!["target".into()], uncertain: false,
        directory: Some(OwnedDirectory { path: format!("{root}/Dev/out"), device: 1, inode: 2, owner_effect: "e".into(), retain_until_ms: 0 }) };
    let result = |root: &str| CleanupResult { retry: true,
        retained_tree: Some(RetainedTree { path: format!("{root}/Dev/tree"), bytes: Some(3) }), ..CleanupResult::default() };
    store.workflow_cleanup_enqueue(&effect("/Users/me")).unwrap();
    store.conn().execute("UPDATE engine_build_cleanup SET result = ?1", [serde_json::to_string(&result("/Users/me")).unwrap()]).unwrap();

    let p = mac_to_linux();
    let planned = plan_paths(&store.conn(), &p).unwrap();
    assert_eq!(store.move_paths(&p).unwrap(), planned);
    assert_eq!(planned.runs.len(), 3, "{:?}", planned.runs);
    assert!(planned.runs.iter().all(|r| r.item == "ov-1" && r.workspace == "ws" && r.after.starts_with("/home/me/")), "{:?}", planned.runs);
    let record = store.workflow_cleanups("ws").unwrap().remove(0);
    assert_eq!(record.effect, effect("/home/me"));
    assert!(store.workflow_cleanup_begin(&record.effect, Some(&result("/home/me"))).unwrap(), "the moved result can still be claimed");
    assert!(store.move_paths(&p).unwrap().runs.is_empty());
}
