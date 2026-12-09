//! Boards written by older schemas, opened by this build.

use super::*;

/// A board from before the board had prefixes, opened by this build.
mod prefixless_boards {
    use super::*;

    fn id(n: u128) -> Uuid {
        Uuid::from_u128(0x0000_7e57_0000_0000_0000_0000_0000_0000 | n)
    }

    /// A database file exactly as a schema-11 runner left it: `Far Cooler`
    /// registered with the board and holding `fc`; `overnight` and `Far Cry`
    /// registered before it, prefixless, each with a `-1`; `Ovation`, also
    /// prefixless, registered after `overnight` and deriving the same `ov`; and on
    /// `overnight`, a second task blocked on the first, a note naming `-1`
    /// in its text, and a terminal opened for `-1`.
    fn schema_11_database(path: &std::path::Path) {
        let mut conn = Connection::open(path).unwrap();
        conn.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);").unwrap();
        crate::migrate::migrate_only_to(&mut conn, 11);
        let (root, host) = (uuid_blob(id(1)), uuid_blob(id(2)));
        let repo = |n: u128, name: &str, prefix: &str| {
            conn.execute(
                "INSERT INTO repositories VALUES (?1, ?2, ?3, ?4, '/r/.git', '', 1, ?5)",
                params![uuid_blob(id(n)), host, root, name, prefix],
            )
            .unwrap();
        };
        conn.execute("INSERT INTO repository_roots VALUES (?1, ?2, '/r', 0, 1)", params![root, host]).unwrap();
        repo(10, "overnight", "");
        repo(11, "Far Cooler", "fc");
        repo(12, "Far Cry", "");
        repo(13, "Ovation", "");
        let task = |n: u128, repo: u128, key: &str| {
            conn.execute(
                "INSERT INTO tasks (id, repository_id, key, title, status, status_since, created_at, resource_version)
                 VALUES (?1, ?2, ?3, ?3, 'backlog', 0, 0, 1)",
                params![uuid_blob(id(n)), uuid_blob(id(repo)), key],
            )
            .unwrap();
        };
        task(20, 10, "-1");
        task(21, 10, "-2");
        task(22, 11, "fc-1");
        task(23, 12, "-1");
        conn.execute_batch(&format!(
            "INSERT INTO task_notes (id, task_id, kind, actor, at, body, extra)
                 VALUES (x'{n}', x'{t21}', 'decision', 'user', 0, 'waits on -1, see there', '{{}}');
             INSERT INTO task_blocks (task_id, blocked_by, reason) VALUES (x'{t21}', x'{t20}', 'first');
             INSERT INTO workspaces (id, repository_id, branch, worktree_path, hidden, creation_failed, resource_version)
                 VALUES (x'{w}', x'{r10}', 'main', '/r', 0, 0, 1);
             INSERT INTO terminals (id, workspace_id, title, command_preset, intent, runtime_confirmed,
                 lease_generation, epoch, \"columns\", \"rows\", resource_version, task_id)
                 VALUES (x'{term}', x'{w}', 'agent', 'claude', 1, 0, 0, 0, 80, 24, 1, x'{t20}');",
            n = id(30).simple(),
            t20 = id(20).simple(),
            t21 = id(21).simple(),
            r10 = id(10).simple(),
            w = id(40).simple(),
            term = id(41).simple(),
        ))
        .unwrap();
    }

    fn opened() -> (std::path::PathBuf, Store) {
        let dir = farcooler_core::scratch::dir("prefixless");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("db.sqlite3");
        schema_11_database(&path);
        let store = Store::open_fixture(&path).expect("a schema-11 board opens");
        (dir, store)
    }

    /// Every board gets a prefix, by registration's own rule: `overnight`
    /// derives `ov`, and `Ovation`, registered after it, `ov2`: in
    /// registration order, so the older board wins. `Far Cry` derives `fc`,
    /// which `Far Cooler` already holds, so it gets `fc2` the way a second
    /// registration would. A board that already had one keeps it.
    #[test]
    fn a_board_registered_before_prefixes_gets_one_by_the_registration_rule() {
        let (dir, store) = opened();
        // Migration 0012 gave each repository its prefix, and 0015 gave it
        // to the repository's Main.
        let prefix = |n| store.main_workspace(id(n)).unwrap().task_prefix;
        assert_eq!(prefix(10), "ov");
        assert_eq!(prefix(11), "fc", "an assigned prefix is never recomputed");
        assert_eq!(prefix(12), "fc2", "a contested prefix resolves like registration's");
        assert_eq!(prefix(13), "ov2", "the older of two prefixless boards wins the prefix");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The backup is the schema-11 file as it was BEFORE the migration: a
    /// backup named `.bak-v11` but taken after would hold the renamed keys
    /// and be no way back at all.
    #[test]
    fn the_backup_is_the_board_before_the_migration() {
        let (dir, _store) = opened();
        let backup = Connection::open_with_flags(
            dir.join("db.sqlite3.bak-v11"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .expect("the backup is there");
        let version: String = backup
            .query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, "11");
        let key: String = backup
            .query_row("SELECT key FROM tasks WHERE id = ?1", params![uuid_blob(id(20))], |r| r.get(0))
            .unwrap();
        assert_eq!(key, "-1", "the backup holds the key as it was");
        let former: i64 = backup
            .query_row("SELECT count(*) FROM pragma_table_info('tasks') WHERE name = 'former_key'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(former, 0, "and no trace of migration 12");
        drop(backup);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Its tasks are renamed, nothing that points at them moves, and the next
    /// key carries on from the renamed ones.
    #[test]
    fn its_tasks_take_the_prefix_and_keep_their_history() {
        let (dir, store) = opened();
        assert_eq!(store.get_task(id(20)).unwrap().key, "ov-1");
        assert_eq!(store.get_task(id(21)).unwrap().key, "ov-2");
        assert_eq!(store.get_task(id(22)).unwrap().key, "fc-1", "a prefixed board's keys are untouched");
        assert_eq!(store.get_task(id(23)).unwrap().key, "fc2-1");

        let notes = store.notes_for(id(21), None).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].body, "waits on -1, see there", "no note is rewritten");
        let blocks = store.blocks_for(id(21)).unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].blocked_by, id(20));
        assert_eq!(store.get_terminal(id(41)).unwrap().task_id, Some(id(20)));

        let main = store.main_workspace(id(10)).unwrap();
        assert_eq!(store.next_task_key(main.id).unwrap(), "ov-3");
        assert_eq!(
            store.list_tasks(TaskScope::Workspace(main.id), None).unwrap().len(),
            2,
            "both renamed tasks are on overnight's Main"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A repository that has no Main yet (created, then its registration
    /// failed before Main was made) gets one on asking, with a prefix by the
    /// collision rule, and never mints `-1`.
    #[test]
    fn a_repository_without_a_main_gets_one_with_a_free_prefix() {
        let store = Store::open_in_memory().unwrap();
        let host = Uuid::now_v7();
        let root = store.create_repository_root(host, "/r", 0).unwrap();
        let taken = store.create_repository(host, root.id, "Far Cooler", "/r/a/.git", "").unwrap().id;
        store.ensure_main_workspace(taken).unwrap();
        let bare = store.create_repository(host, root.id, "Far Cry", "/r/b/.git", "").unwrap().id;
        assert!(matches!(store.main_workspace(bare), Err(DomainError::NotFound)));

        let main = store.ensure_main_workspace(bare).unwrap().id;
        let first = store.create_task(main, "first", Actor::User).unwrap();
        assert_eq!(first.key, "fc2-1", "a real prefix, by the collision rule, not -1");
        assert_eq!(store.main_workspace(bare).unwrap().task_prefix, "fc2", "and it is stored");
        assert_eq!(store.create_task(main, "second", Actor::User).unwrap().key, "fc2-2");
    }

    /// The old key still names its task: the note above says `-1`, and a pane
    /// launched before the upgrade still exports it. On one board it is that
    /// board's task; asked of every board it is the two it always was, which
    /// a caller refuses rather than picks from.
    #[test]
    fn the_old_key_still_resolves() {
        let (dir, store) = opened();
        let found = store.tasks_with_key(Some(id(10)), "-1").unwrap();
        assert_eq!(found.iter().map(|t| t.id).collect::<Vec<_>>(), vec![id(20)]);
        assert_eq!(found[0].key, "ov-1", "and comes back under its new key");
        assert_eq!(store.tasks_with_key(Some(id(10)), "ov-1").unwrap().len(), 1);
        assert_eq!(store.tasks_with_key(None, "-1").unwrap().len(), 2, "still two boards' -1");
        assert!(store.tasks_with_key(Some(id(11)), "-1").unwrap().is_empty(), "never had one");
        std::fs::remove_dir_all(&dir).ok();
    }
}

/// A board from before `edited_at`, opened by this build: migration 13.
mod boards_from_before_card_times {
    use super::*;

    fn id(n: u128) -> Uuid {
        Uuid::from_u128(0x0000_7131_0000_0000_0000_0000_0000_0000 | n)
    }

    /// A database file as a schema-12 runner left it: one board, a task with
    /// a decision on it long after it was filed, and a task nothing happened
    /// to but its creation.
    fn opened() -> (std::path::PathBuf, Store) {
        let dir = farcooler_core::scratch::dir("card-times");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("db.sqlite3");
        {
            let mut conn = Connection::open(&path).unwrap();
            conn.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);").unwrap();
            crate::migrate::migrate_only_to(&mut conn, 12);
            conn.execute_batch(&format!(
                "INSERT INTO repository_roots VALUES (x'{root}', x'{host}', '/r', 0, 1);
                 INSERT INTO repositories VALUES (x'{repo}', x'{host}', x'{root}', 'overnight', '/r/.git', '', 1, 'ov');
                 INSERT INTO tasks (id, repository_id, key, title, status, status_since, created_at, resource_version)
                     VALUES (x'{decided}', x'{repo}', 'ov-1', 'decided', 'backlog', 1000, 1000, 1),
                            (x'{quiet}', x'{repo}', 'ov-2', 'quiet', 'backlog', 2000, 2000, 1);
                 INSERT INTO task_notes (id, task_id, kind, actor, at, body, extra)
                     VALUES (x'{n1}', x'{decided}', 'created', 'user', 1001, 'decided', '{{}}'),
                            (x'{n2}', x'{decided}', 'decision', 'user', 5000, 'because', '{{}}'),
                            (x'{n3}', x'{quiet}', 'created', 'user', 2001, 'quiet', '{{}}');",
                root = id(1).simple(),
                host = id(2).simple(),
                repo = id(3).simple(),
                decided = id(10).simple(),
                quiet = id(11).simple(),
                n1 = id(20).simple(),
                n2 = id(21).simple(),
                n3 = id(22).simple(),
            ))
            .unwrap();
        }
        let store = Store::open_fixture(&path).expect("a schema-12 board opens");
        (dir, store)
    }

    /// What was already on disk answers "last updated" the moment the board
    /// opens: the decision's time, not the migration's and not 1970. And a
    /// revision from before the migration, which left no time, is not
    /// invented as one -- `edited_at` is NULL until something is revised.
    #[test]
    fn an_old_board_reads_its_last_change_from_what_was_already_written() {
        let (dir, store) = opened();
        let decided = store.get_task(id(10)).unwrap();
        assert_eq!((decided.created_at, decided.updated_at), (1000, 5000));
        let quiet = store.get_task(id(11)).unwrap();
        assert_eq!(
            (quiet.created_at, quiet.updated_at),
            (2000, 2000),
            "a card nothing happened to reads as added, its creation note notwithstanding"
        );
        let edited: Option<i64> = store
            .conn()
            .query_row("SELECT edited_at FROM tasks WHERE id = ?1", params![uuid_blob(id(10))], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(edited, None, "no revision time was made up for the rows already there");
        std::fs::remove_dir_all(&dir).ok();
    }
}
