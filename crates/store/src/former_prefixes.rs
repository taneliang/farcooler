//! Prefixes a workspace used to have (ov-1885): a link made before the change
//! (`?workspace=bil`) still opens it, until another workspace takes the
//! prefix.
//!
//! Only ever a way to find a workspace. What a prefix names is decided by
//! `workspaces.task_prefix` first, so a row here never outranks a prefix in
//! use. Prefixes changed before this table can't be recovered.

use rusqlite::{Connection, Transaction, params};
use uuid::Uuid;

use crate::models::uuid_blob;

pub(crate) const TABLE: &str = "workspace_former_prefixes";
pub(crate) const SCHEMA: &str = "CREATE TABLE workspace_former_prefixes (
    prefix TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
    workspace_id BLOB NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    retired_at INTEGER NOT NULL
)";

pub(crate) fn migration(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(SCHEMA)
}

/// `workspace` gave up `prefix`.
pub(crate) fn retire(conn: &Connection, workspace: Uuid, prefix: &str, now: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO workspace_former_prefixes (prefix, workspace_id, retired_at) VALUES (?1, ?2, ?3)",
        params![prefix, uuid_blob(workspace), now],
    )?;
    Ok(())
}

/// A workspace took `prefix`: it is nobody's former one now.
pub(crate) fn take(conn: &Connection, prefix: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM workspace_former_prefixes WHERE prefix = ?1", params![prefix])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::Store;

    #[test]
    fn an_old_prefix_is_remembered_until_another_workspace_takes_it() {
        let store = Store::open_in_memory().unwrap();
        let repo = store.register_repository_for_test("rosa");
        let billing = store.create_workspace(repo, "Billing", "bil").unwrap();
        assert!(billing.former_prefixes.is_empty());
        let billing = store.set_workspace_prefix(billing.id, billing.resource_version, "pay").unwrap();
        assert_eq!(billing.former_prefixes, ["bil"]);
        // The same prefix in another case isn't a change.
        let billing = store.set_workspace_prefix(billing.id, billing.resource_version, "PAY").unwrap();
        assert_eq!(billing.former_prefixes, ["bil"]);
        let billing = store.set_workspace_prefix(billing.id, billing.resource_version, "inv").unwrap();
        let mut held = billing.former_prefixes.clone();
        held.sort();
        assert_eq!(held, ["bil", "pay"]);
        // Its own prefix back is current again, not former.
        let billing = store.set_workspace_prefix(billing.id, billing.resource_version, "pay").unwrap();
        let mut held = billing.former_prefixes.clone();
        held.sort();
        assert_eq!(held, ["bil", "inv"]);

        // A new workspace takes one, and a changed prefix takes the other.
        let other = store.create_workspace(repo, "Other", "BIL").unwrap();
        assert_eq!(store.get_workspace(billing.id).unwrap().former_prefixes, ["inv"]);
        store.set_workspace_prefix(other.id, other.resource_version, "inv").unwrap();
        assert!(store.get_workspace(billing.id).unwrap().former_prefixes.is_empty());
        let listed = store.list_workspaces(None).unwrap();
        assert_eq!(listed.iter().find(|w| w.id == other.id).unwrap().former_prefixes, ["bil"]);

        // A deleted workspace's go with it.
        store.delete_workspace(other.id).unwrap();
        let left: i64 = store.conn().query_row("SELECT count(*) FROM workspace_former_prefixes", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn a_main_workspace_made_under_an_old_prefix_takes_it() {
        let store = Store::open_in_memory().unwrap();
        let repo = store.register_repository_for_test("rosa");
        let first = store.create_workspace(repo, "First", "zeb").unwrap();
        store.set_workspace_prefix(first.id, first.resource_version, "new").unwrap();
        let zebra = store.register_repository_for_test("zeb");
        let main = store.ensure_main_workspace(zebra).unwrap();
        let free = !store.get_workspace(first.id).unwrap().former_prefixes.contains(&main.task_prefix);
        assert!(free, "Main holds {} now", main.task_prefix);
    }
}
