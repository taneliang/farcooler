//! The old landings as history (ov-960): read, never moved.

use rusqlite::{Connection, OptionalExtension, Row, params};

use super::*;
use crate::error::map_err;
use crate::models::{get_optional_uuid, get_uuid, uuid_blob};
use crate::store::Store;
use farcooler_core::{DomainError, Result};

use crate::models::Actor;
use crate::testing::old_landing;
use crate::ticket_lines::{LineUpdate, NewTicketLine, Stage};

// The stored rows, read back for the tests that check what a migration wrote.
const COLS: &str = "id, workspace_id, number, route, base, pushed_sha, state, state_since, lander_id, title, collecting, \
     actor, created_at, landed_at, resource_version";

fn row_to_landing(r: &Row) -> rusqlite::Result<Landing> {
    let route: String = r.get(3)?;
    let state: String = r.get(6)?;
    Ok(Landing {
        id: get_uuid(r, 0)?,
        workspace_id: get_uuid(r, 1)?,
        number: r.get::<_, i64>(2)?.clamp(0, u32::MAX as i64) as u32,
        route: Route::parse(&route).unwrap_or(Route::Ask),
        base: r.get(4)?,
        pushed_sha: r.get(5)?,
        // A word from a newer build reads as open: unsettled, so nothing
        // treats it as done.
        state: LandingState::parse(&state).unwrap_or(LandingState::Open),
        state_since: r.get(7)?,
        lander_id: get_optional_uuid(r, 8)?,
        title: r.get(9)?,
        collecting: r.get::<_, i64>(10)? != 0,
        actor: r.get(11)?,
        created_at: r.get(12)?,
        landed_at: r.get(13)?,
        resource_version: r.get::<_, i64>(14)?.max(0) as u64,
        tickets: Vec::new(),
    })
}

fn landing_in(conn: &Connection, id: Uuid) -> Result<Landing> {
    let mut landing = conn
        .query_row(&format!("SELECT {COLS} FROM landings WHERE id = ?1"), params![uuid_blob(id)], row_to_landing)
        .optional()
        .map_err(map_err)?
        .ok_or(DomainError::NotFound)?;
    let mut stmt = conn
        .prepare("SELECT task_id FROM landing_tickets WHERE landing_id = ?1 ORDER BY added_at, task_id")
        .map_err(map_err)?;
    landing.tickets = stmt
        .query_map(params![uuid_blob(id)], |r| get_uuid(r, 0))
        .map_err(map_err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(map_err)?;
    Ok(landing)
}

fn landings_where(conn: &Connection, filter: &str, id: Uuid) -> Result<Vec<Landing>> {
    let ids: Vec<Uuid> = {
        let mut stmt = conn
            .prepare(&format!("SELECT id FROM landings WHERE {filter} ORDER BY number, id"))
            .map_err(map_err)?;
        stmt.query_map(params![uuid_blob(id)], |r| get_uuid(r, 0))
            .map_err(map_err)?
            .collect::<rusqlite::Result<_>>()
            .map_err(map_err)?
    };
    ids.into_iter().map(|id| landing_in(conn, id)).collect()
}


impl Store {
    pub(crate) fn landings(&self, workspace: Uuid) -> Result<Vec<Landing>> {
        landings_where(&self.conn(), "workspace_id = ?1", workspace)
    }
}

fn board() -> (Store, Uuid, Uuid) {
    let store = Store::open_in_memory().unwrap().legacy_for_tests();
    let repo = store.register_repository_for_test("overnight");
    let main = store.ensure_main_workspace(repo).unwrap().id;
    let task = store.create_task(main, "Bring the CI chip back", Actor::Manager).unwrap().id;
    store.put_on_line(task, &NewTicketLine::default(), Actor::Manager).unwrap();
    for s in [Stage::Building, Stage::Reviewing, Stage::Landing] {
        store.update_line(task, &LineUpdate { stage: Some(s), ..Default::default() }, Actor::Manager).unwrap();
    }
    (store, main, task)
}

/// Historical rows never enter the Plan, whatever their state or age.
#[test]
fn old_landings_do_not_enter_the_plan() {
    let (store, main, task) = board();
    let now = crate::tasks::now_millis();
    for (n, state) in LandingState::WORDS.iter().enumerate() {
        old_landing(&store, main, n as u32 + 1, state, Some("abcdef1"), &[task], now);
    }
    assert!(store.plan(main, 0).unwrap().landings.is_empty());
    assert_eq!(store.landings(main).unwrap().len(), LandingState::WORDS.len());
}

/// Review B2: on a board that never cut over, a ticket left on an open old
/// landing read as Dropped but stayed the landing's: the engine refused it and
/// left it untracked, and no writer was left to take it off. History holds no
/// ticket, so the engine takes it like any other card.
#[test]
fn a_ticket_on_an_old_open_landing_is_free_for_the_engine() {
    use farcooler_workflow::{Command, Definition, Grant, Input};
    let (store, main, task) = board();
    assert!(store.legacy_authority(), "a board that never cut over");
    let now = crate::tasks::now_millis();
    old_landing(&store, main, 13, "open", None, &[task], now);
    let plan = store.plan(main, 0).unwrap();
    assert!(plan.landings.is_empty());
    let untracked = crate::workflow_projection::untracked(&store.conn(), Some(task)).unwrap();
    assert_eq!(untracked.len(), 1, "the projection offers it to the engine");
    let key = store.get_task(task).unwrap().key;
    let definition = Definition::ticket();
    let input = Input {
        schema: 1, id: "b2".into(), workspace: main.to_string(), expected_revision: 0, epoch: 1,
        source: "controller".into(), source_sequence: 1, now_ms: 0, grant: Grant::Controller, landing_holds: Default::default(), busy_resources: Default::default(),
        command: Command::Enqueue { item: key, policy_pin: definition.pin(), resource: "b2".into(),
            dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition },
    };
    assert_eq!(store.workflow_apply(&input).unwrap().result.map(|_| ()), Ok(()), "the engine takes it");
}
