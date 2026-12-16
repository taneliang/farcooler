//! Migration tests moved out of migrate.rs, to keep it inside its size
//! ceiling (ov-169).

use rusqlite::Connection;

use super::{MIGRATIONS, Migration, migrate, migrate_only_to};
use crate::compat::Older;

fn open() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);").unwrap();
    conn
}

#[test]
fn upgrading_keeps_retired_pages_and_their_history() {
    let mut conn = open();
    migrate_only_to(&mut conn, 25);
    conn.execute_batch(
        "INSERT INTO repository_roots VALUES (x'01', x'02', '/r', 0, 1);
         INSERT INTO repositories VALUES (x'03', x'02', x'01', 'r', '/r/.git', '', 1, 'r');
         INSERT INTO workspaces (id, repository_id, name, task_prefix, is_main, ordinal, created_at)
             VALUES (x'04', x'03', 'Main', 'r', 1, 0, 0);
         INSERT INTO board_pages (id, workspace_id, slot, title, doc_json, schema_v, bytes,
             revision, ordinal, actor, updated_at, created_at, resource_version)
             VALUES (x'05', x'04', 'status', 'Status', '{\"version\":1}', 1, 13, 1, 0, 'owner', 1, 1, 1);
         INSERT INTO page_events (at, workspace_id, slot, actor, kind, bytes, revision)
             VALUES (1, x'04', 'status', 'owner', 'set', 13, 1);",
    )
    .unwrap();

    migrate(&mut conn, 25).unwrap();

    let document: String = conn
        .query_row("SELECT doc_json FROM board_pages WHERE id = x'05'", [], |row| row.get(0))
        .unwrap();
    let revision: i64 = conn
        .query_row("SELECT revision FROM page_events WHERE workspace_id = x'04' AND slot = 'status'", [], |row| row.get(0))
        .unwrap();
    assert_eq!(document, r#"{"version":1}"#);
    assert_eq!(revision, 1);
}

/// One Main per repository, held by the schema.
#[test]
fn a_repository_has_one_main() {
    let mut conn = open();
    migrate(&mut conn, 0).unwrap();
    conn.execute_batch(
        "INSERT INTO repository_roots VALUES (x'01', x'02', '/r', 0, 1);
         INSERT INTO repositories VALUES (x'03', x'02', x'01', 'r', '/r/.git', '', 1, '');
         INSERT INTO workspaces (id, repository_id, name, task_prefix, is_main, ordinal, created_at)
             VALUES (x'04', x'03', 'Main', 'r', 1, 0, 0);",
    )
    .unwrap();
    let second = conn.execute(
        "INSERT INTO workspaces (id, repository_id, name, task_prefix, is_main, ordinal, created_at)
             VALUES (x'05', x'03', 'Main', 'r2', 1, 1, 0)",
        [],
    );
    assert!(second.is_err(), "a second Main is refused");
}

/// A terminal from before web panes gains the column and reads as no page
/// (ov-435): NULL, which every older pane is.
#[test]
fn a_terminal_from_before_web_panes_has_no_page() {
    let before = MIGRATIONS
        .iter()
        .position(|(m, _)| std::ptr::fn_addr_eq(*m, crate::web_panes::migration_0040_web_url as super::Migration))
        .expect("the migration is registered") as u32;
    let mut conn = open();
    migrate_only_to(&mut conn, before);
    conn.execute_batch(
        "INSERT INTO repository_roots VALUES (x'01', x'02', '/r', 0, 1);
         INSERT INTO repositories VALUES (x'03', x'02', x'01', 'r', '/r/.git', '', 1, 'r');
         INSERT INTO worktrees (id, repository_id, branch, worktree_path, hidden, creation_failed, resource_version)
             VALUES (x'05', x'03', 'main', '/r', 0, 0, 1);
         INSERT INTO terminals (id, worktree_id, title, command_preset, intent, runtime_confirmed,
             lease_generation, epoch, \"columns\", \"rows\", resource_version)
             VALUES (x'06', x'05', 'old', 'shell', 1, 0, 0, 0, 80, 24, 1);",
    )
    .unwrap();

    migrate(&mut conn, before).unwrap();

    let url: Option<String> = conn
        .query_row("SELECT web_url FROM terminals WHERE id = x'06'", [], |r| r.get(0))
        .expect("the old terminal is still there, with the column");
    assert_eq!(url, None, "an old pane has no page");
}

/// A database from before a terminal recorded where it came from gains
/// the column, and its terminals read as unknown: NULL, never a guess.
#[test]
fn a_database_from_before_splits_were_recorded_reads_every_terminal_as_unknown() {
    let mut conn = open();
    migrate_only_to(&mut conn, 16);
    conn.execute_batch(
        "INSERT INTO repository_roots VALUES (x'01', x'02', '/r', 0, 1);
         INSERT INTO repositories VALUES (x'03', x'02', x'01', 'r', '/r/.git', '', 1, 'r');
         INSERT INTO worktrees (id, repository_id, branch, worktree_path, hidden, creation_failed, resource_version)
             VALUES (x'05', x'03', 'main', '/r', 0, 0, 1);
         INSERT INTO terminals (id, worktree_id, title, command_preset, intent, runtime_confirmed,
             lease_generation, epoch, \"columns\", \"rows\", resource_version)
             VALUES (x'06', x'05', 'old', 'shell', 1, 0, 0, 0, 80, 24, 1);",
    )
    .unwrap();

    migrate(&mut conn, 16).unwrap();

    let split_of: Option<Vec<u8>> = conn
        .query_row("SELECT split_of FROM terminals WHERE id = x'06'", [], |r| r.get(0))
        .expect("the old terminal is still there, with the column");
    assert_eq!(split_of, None, "an old row's origin is unknown");
}

/// A split recorded before the source's role was gains the column, and
/// reads as not known: NULL, never a guess either way.
#[test]
fn a_split_from_before_the_sources_role_was_recorded_reads_as_unknown() {
    let mut conn = open();
    migrate_only_to(&mut conn, 17);
    conn.execute_batch(
        "INSERT INTO repository_roots VALUES (x'01', x'02', '/r', 0, 1);
         INSERT INTO repositories VALUES (x'03', x'02', x'01', 'r', '/r/.git', '', 1, 'r');
         INSERT INTO worktrees (id, repository_id, branch, worktree_path, hidden, creation_failed, resource_version)
             VALUES (x'05', x'03', 'main', '/r', 0, 0, 1);
         INSERT INTO terminals (id, worktree_id, title, command_preset, intent, runtime_confirmed,
             lease_generation, epoch, \"columns\", \"rows\", resource_version, split_of)
             VALUES (x'06', x'05', 'old', 'shell', 1, 0, 0, 0, 80, 24, 1, x'07');",
    )
    .unwrap();

    migrate(&mut conn, 17).unwrap();

    let (split_of, from_orchestrator): (Option<Vec<u8>>, Option<i64>) = conn
        .query_row("SELECT split_of, split_of_orchestrator FROM terminals WHERE id = x'06'", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .expect("the old split is still there, with the column");
    assert_eq!(split_of, Some(vec![7]), "its origin stands");
    assert_eq!(from_orchestrator, None, "whether that was the orchestrator isn't known");
}

/// Each sits at its place in the list and is `Welcome`: a build from before
/// it never names its tables or columns, so it can still open the file.
#[test]
fn migrations_an_older_build_can_open_are_welcome() {
    let cases: [(usize, &str, Migration); 15] = [
        (26, "0026 rulings", crate::rulings::migration_0026_rulings),
        (30, "0030 ruling reversals", crate::rulings::migration_0030_ruling_reversals),
        (43, "0052 pull request nudges", crate::pr_nudges::migration_0052_pr_nudge),
        (45, "0054 member connectors", crate::member_connectors::migration_0054_member_connectors),
        (46, "0055 login flags", crate::claude_logins::migration_0055_login_flags),
        (48, "0057 member login policy", crate::member_login_policy::migration_0057_member_login_policy),
        (49, "0058 device enrollers", crate::device_enrollers::migration_0058_device_enrollers),
        (50, "0059 member marks", crate::member_marks::migration_0059_member_marks),
        (51, "0060 member roles", crate::member_roles::migration_0060_member_roles),
        (52, "0061 crash signatures", crate::crash_signatures::migration_0061_crash_signatures),
        (53, "0062 compose waits", crate::compose_waits::migration_0062_compose_waits),
        (54, "0063 pending teammates", crate::device_enrollers::migration_0063_pending_teammates),
        (55, "0064 revoked marks", crate::revoked_marks::migration_0064_revoked_marks),
        (56, "0065 device added by", crate::device_added_by::migration_0065_device_added_by),
        (57, "0066 person access", crate::access::migration_0066_person_access),
    ];
    let wrong: Vec<_> = cases
        .into_iter()
        .filter(|(nth, _, migration)| {
            let (registered, older) = &MIGRATIONS[nth - 1];
            !std::ptr::fn_addr_eq(*registered, *migration) || *older != Older::Welcome
        })
        .map(|(nth, name, _)| format!("{name} is not the {nth}th, or not Welcome"))
        .collect();
    assert!(wrong.is_empty(), "{wrong:#?}");
}
