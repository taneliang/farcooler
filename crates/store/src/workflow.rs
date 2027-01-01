//! Atomic workflow state, effects, selected informational notices and receipts.
//! Legacy task/line/landing authority remains untouched until coordinated replacement.
use farcooler_workflow::{Command, Input, State, Effect, Refusal, Grant, digest, owns_resource, step};
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use crate::Store;
use std::collections::BTreeMap;
use std::sync::Arc;

#[path = "workflow_landing_ci.rs"]
pub(crate) mod landing_ci;
pub use landing_ci::RedMain;

#[derive(Debug, thiserror::Error)]
pub enum WorkflowError {
    #[error("workflow storage failed: {0}")]
    Storage(#[from] rusqlite::Error),
    #[error("workflow encoding failed: {0}")]
    Encoding(#[from] serde_json::Error),
    #[error("command identity was reused with different content")]
    IdentityConflict,
    #[error("workflow item matches multiple tasks in its workspace")]
    AmbiguousTask,
    #[error("workflow input exceeds the admission bound")]
    Oversized,
    #[error("the board could not follow the run: {0}")]
    Board(String),
}
pub type Result<T> = std::result::Result<T, WorkflowError>;

pub struct WorkflowFailure {
    pub workspace: String,
    pub item: String,
    pub since_ms: i64,
    pub reason: String,
    /// For a run stopped at a usage limit, when that lifts, if the runner could read it (ov-2052).
    pub lifts_ms: Option<i64>,
    /// It is a landing group, not a ticket's run.
    pub group: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Receipt {
    /// Immutable publication or grant audit, written with the selection and receipt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change: Option<serde_json::Value>,
    pub id: String,
    pub result: std::result::Result<u64, Refusal>,
    pub effects: Vec<String>,
    /// Who sent the wire command this answers (ov-1001). Absent on the engine's own receipts, and on a wire
    /// receipt written before anyone was recorded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<WorkflowActor>,
}
impl Receipt {
    pub fn send_back_reason(&self) -> Option<String> {
        match &self.result {
            Err(Refusal::SendBackRefused(reason)) => Some(format!("{reason} (receipt {})", self.id)),
            _ => None,
        }
    }
}
/// Who sent a wire command (ov-1001): the person, and the device or pane it came from. The daemon reads it from
/// the caller's admission; nothing a client sends names it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowActor {
    /// `owner`, or `member:<handle>`: whose the caller is, an orchestrator pane being its login's person.
    pub person: String,
    /// The device id the command came from, if it came from a device rather than the local socket.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
    /// The pane it came from: the orchestrator's, or the person's own shell. Absent for the local socket outside
    /// any pane (the Mac app, the owner's own terminal) and for a device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pane: Option<uuid::Uuid>,
    /// Whether `pane` is the workspace's orchestrator, which the board writes as `manager`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub orchestrator: bool,
}
impl WorkflowActor {
    /// Who the board's history says moved a card this command moved (ruling R-108): the orchestrator as
    /// `manager`, the owner as `user`, a member as themself. Anything else is the runner's, as before.
    pub fn board_actor(&self) -> crate::models::Actor {
        use crate::models::{Actor, Handle};
        if self.orchestrator { return Actor::Manager; }
        match self.person.strip_prefix("member:").map(Handle::new) {
            _ if self.person == "owner" => Actor::User,
            Some(Some(handle)) => Actor::Member { handle },
            _ => Actor::Runner,
        }
    }
}
/// Stable delivery identity; reading or withholding this is never execution authority.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowNotice {
    pub id: String,
    pub revision: u64,
    pub body: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredEffect {
    pub effect: Effect,
    /// True means referenced by current state, not necessarily eligible for dispatch.
    pub active: bool,
    pub dispatch_state: String,
    pub resource_generation: Option<u64>,
    pub lease_until: Option<i64>,
}

impl StoredEffect {
    pub fn can_wait_for_slot(&self) -> bool {
        self.active && matches!(self.dispatch_state.as_str(), "pending" | "claimed")
    }

    pub fn has_live_claim(&self, now_ms: i64) -> bool {
        self.active && self.dispatch_state == "claimed" && self.lease_until.is_some_and(|t| t > now_ms)
    }
}

impl Store {
    /// All new workflow mutations pass through this transaction. An accepted input
    /// cannot leave state without its event/outbox/receipt, even if a later SQL write fails.
    pub fn workflow_apply(&self, input: &Input) -> Result<Receipt> { self.workflow_apply_by(input, None) }
    /// `workflow_apply`, with the card history naming `by` for any card the command moves (R-108, R-111 L4).
    pub fn workflow_apply_by(&self, input: &Input, by: Option<&crate::models::Actor>) -> Result<Receipt> {
        self.workflow_apply_snapshot_by(input, by).map(|(receipt, _)| receipt)
    }
    /// Apply through ordinary admission and return the committed state for the scheduler's scan snapshot.
    /// Refusals and receipt replays return no replacement state.
    pub fn workflow_apply_snapshot(&self, input: &Input) -> Result<(Receipt, Option<State>)> {
        self.workflow_apply_snapshot_by(input, None)
    }
    fn workflow_apply_snapshot_by(&self, input: &Input, by: Option<&crate::models::Actor>) -> Result<(Receipt, Option<State>)> {
        let payload = serde_json::to_string(input)?;
        if farcooler_workflow::request_size(input, true).map_err(|_| WorkflowError::Oversized)? > 65536 {
            return Err(WorkflowError::Oversized);
        }

        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut moved = Vec::new();
        let applied = apply_in_snapshot(&tx, input, &payload, by, &mut moved)?;
        tx.commit()?;
        drop(conn);
        self.announce_board_moves(&moved);
        if applied.0.result.is_ok() { self.announce_commit(&input.workspace); }
        Ok(applied)
    }

    /// Whether `workspace` names a board that was deleted: a key that is a board id with no board behind it.
    /// Other keys are fixtures' and hold (the rule `named_by_a_workflow` uses, ov-1045). So does every key in a
    /// store with no boards at all: a real one always has Main, and a runtime opened alone has none to compare with.
    pub fn workflow_board_deleted(&self, workspace: &str) -> Result<bool> {
        let Ok(id) = workspace.parse::<uuid::Uuid>() else { return Ok(false) };
        let conn = self.read();
        let boards: i64 = conn.query_row("SELECT count(*) FROM workspaces", [], |r| r.get(0))?;
        let found: Option<i64> = conn.query_row("SELECT 1 FROM workspaces WHERE id = ?1", [crate::models::uuid_blob(id)], |r| r.get(0)).optional()?;
        Ok(boards > 0 && found.is_none())
    }
    /// Recovery discovers persisted aggregates without a connected controller.
    pub fn workflow_workspaces(&self) -> Result<Vec<String>> {
        let conn = self.read();
        let mut stmt = conn.prepare("SELECT workspace FROM workflow_states ORDER BY workspace")?;
        Ok(stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Published constraints apply even before a board has its first tracked ticket or run.
    pub fn workflow_scheduling_workspaces(&self) -> Result<Vec<String>> {
        let conn = self.read();
        let mut stmt = conn.prepare("SELECT workspace FROM workflow_states
            UNION SELECT workspace FROM workflow_bundle_selections ORDER BY workspace")?;
        Ok(stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Recover the runner-wide load gap from accepted starts, even after completion or archival.
    /// Events contain only accepted commands, so a refused start cannot postpone admission.
    pub fn workflow_last_automatic_start_ms(&self) -> Result<Option<i64>> {
        Ok(self.read().query_row("SELECT max(json_extract(payload, '$.now_ms')) FROM workflow_events
            WHERE json_extract(payload, '$.source') = 'runtime'
            AND json_type(payload, '$.command.Start') = 'object'", [], |r| r.get(0))?)
    }

    /// Cheap cache invalidation without loading the aggregate JSON.
    pub fn workflow_state_revision(&self, workspace: &str) -> Result<Option<u64>> {
        Ok(self.read().query_row("SELECT revision FROM workflow_states WHERE workspace=?1", [workspace], |r| r.get(0)).optional()?)
    }
    /// Only needed when classifying a changed board without a start policy. Tracker-only boards can be skipped.
    pub fn workflow_has_runs(&self, workspace: &str) -> Result<bool> {
        Ok(self.read().query_row("SELECT EXISTS(SELECT 1 FROM workflow_states s, json_each(s.state, '$.items') i
            WHERE s.workspace=?1 AND json_extract(i.value, '$.definition.source') != ?2)",
            params![workspace, farcooler_workflow::TICKET_SOURCE], |r| r.get(0))?)
    }

    /// Confirmed red CI holds for the runner's shared landing targets.
    pub fn workflow_landing_holds(&self) -> Result<BTreeMap<String, String>> {
        landing_ci::holds(&self.read(), None)
    }

    /// The landing targets whose latest verdict is red, for the runner to read their CI again (ov-1618).
    pub fn workflow_red_mains(&self) -> Result<Vec<RedMain>> {
        landing_ci::red_mains(&self.read())
    }

    /// Whether a main CI including `sha`, which `workspace` pushed, has since passed (ov-1958).
    pub fn workflow_green_since(&self, workspace: &str, sha: &str) -> Result<bool> {
        landing_ci::green_since(&self.read(), workspace, sha)
    }

    /// Check the hold and the fix mark against the same snapshot before a push.
    pub fn workflow_landing_held(&self, workspace: &str, item: &str, resource: &str) -> Result<bool> {
        let tx = self.read();
        let state: String = tx.query_row("SELECT state FROM workflow_states WHERE workspace = ?1",
            [workspace], |row| row.get(0))?;
        let state: State = serde_json::from_str(&state)?;
        if state.items.get(item).is_some_and(|group| state.is_red_main_fix_group(group)) {
            return Ok(false);
        }
        Ok(landing_ci::holds(&tx, Some(resource))?.contains_key(resource))
    }

    /// The board and ticket currently marked as the red-main fix on this runner.
    pub fn workflow_red_main_fix(&self) -> Result<Option<(String, String)>> {
        red_main_fix(&self.read())
    }

    /// When `item` of `workspace` was last marked as the red-main fix, by the events the engine accepted.
    pub fn workflow_red_main_fix_marked_ms(&self, workspace: &str, item: &str) -> Result<Option<i64>> {
        Ok(self.read().query_row("SELECT json_extract(payload, '$.now_ms') FROM workflow_events
            WHERE workspace = ?1 AND json_extract(payload, '$.command.SetRedMainFix.item') = ?2
            AND json_extract(payload, '$.command.SetRedMainFix.enabled') = 1
            ORDER BY revision DESC LIMIT 1", [workspace, item], |r| r.get(0)).optional()?)
    }

    pub fn workflow_state(&self, workspace: &str) -> Result<Option<State>> {
        Ok(self.workflow_state_shared(workspace)?.map(|state| State::clone(&state)))
    }
    /// The same, to read and not to change: it is decoded only when the stored text is not what was decoded last, so
    /// a look that finds nothing new costs little (ov-2290).
    pub fn workflow_state_shared(&self, workspace: &str) -> Result<Option<Arc<State>>> {
        // Compared where SQLite holds it, so an unchanged state isn't even copied.
        enum Row { Known(Arc<State>), New(String) }
        let row = self.read().query_row(
            "SELECT state FROM workflow_states WHERE workspace = ?1", [workspace], |r| {
                let text = r.get_ref(0)?.as_str()?;
                Ok(self.decoded_states.get(workspace, text).map_or_else(|| Row::New(text.into()), Row::Known))
            },
        ).optional()?;
        Ok(match row {
            None => None,
            Some(Row::Known(state)) => Some(state),
            Some(Row::New(text)) => {
                let state = serde_json::from_str(&text)?;
                Some(self.decoded_states.keep(workspace, text, state))
            }
        })
    }
    /// Ask `workspace`'s waiting stops again where their cards carry another release's question (ov-2171), for the
    /// runner to call as it starts. Returns how many it asked.
    pub fn workflow_ask_waiting_again(&self, workspace: &str) -> Result<usize> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let raw: Option<String> = tx.query_row("SELECT state FROM workflow_states WHERE workspace=?1", [workspace], |r| r.get(0)).optional()?;
        let Some(raw) = raw else { return Ok(0) };
        let asked = crate::workflow_projection::ask_waiting_again(&tx, &serde_json::from_str(&raw)?)?;
        tx.commit()?;
        Ok(asked)
    }
    /// Failed runs whose last failure starts with `prefix`.
    pub fn workflow_failures_with_prefix(&self, prefix: &str) -> Result<Vec<WorkflowFailure>> {
        self.workflow_failures_where(prefix, "instr(json_extract(i.value, '$.failure'), ?1) = 1
             AND json_extract(i.value, '$.phase') = 'Failed'")
    }
    /// Runs and landing groups stopped at a usage limit (`Item::at_limit`), whatever their last failure says, and
    /// runs stopped before `limit_stop` was recorded, whose failure starts with `prefix` (ov-2052).
    pub fn workflow_limit_stops(&self, prefix: &str) -> Result<Vec<WorkflowFailure>> {
        self.workflow_failures_where(prefix, "(json_extract(i.value, '$.phase') = 'Failed'
                AND (json_extract(i.value, '$.limit_stop') IS NOT NULL OR instr(json_extract(i.value, '$.failure'), ?1) = 1)
             OR json_extract(i.value, '$.phase') = 'Blocked' AND json_extract(i.value, '$.limit_stop') IS NOT NULL
                AND json_extract(i.value, '$.group_of') IS NOT NULL)")
    }
    fn workflow_failures_where(&self, prefix: &str, matches: &str) -> Result<Vec<WorkflowFailure>> {
        let conn = self.read();
        let mut stmt = conn.prepare(&format!(
            "SELECT s.workspace, i.key, COALESCE(json_extract(i.value, '$.limit_stop.since_ms'),
                        json_extract(i.value, '$.since_ms'), 0),
                    COALESCE(json_extract(i.value, '$.failure'), ''), json_extract(i.value, '$.limit_stop.lifts_ms'),
                    json_extract(i.value, '$.group_of') IS NOT NULL
             FROM workflow_states s, json_each(s.state, '$.items') i
             WHERE {matches}",
        ))?;
        Ok(stmt.query_map([prefix], |r| Ok(WorkflowFailure {
            workspace: r.get(0)?, item: r.get(1)?, since_ms: r.get(2)?, reason: r.get(3)?, lifts_ms: r.get(4)?, group: r.get(5)?,
        }))?
            .collect::<rusqlite::Result<_>>()?)
    }

    /// Test-only: how many times a workflow state and a bundle have been decoded (ov-2290).
    #[cfg(any(test, feature = "testing"))]
    pub fn workflow_decodes_for_tests(&self) -> (u64, u64) {
        let of = |count: &std::sync::atomic::AtomicU64| count.load(std::sync::atomic::Ordering::Relaxed);
        (of(&self.decoded_states.decodes), of(&self.decoded_bundles.decodes))
    }

    /// Test-only: replace a workspace's state as it stands, outside the reducer, for a fixture that needs a
    /// history the reducer would take thousands of steps to build, such as hundreds of archived runs (ov-1298).
    #[cfg(any(test, feature = "testing"))]
    pub fn workflow_state_for_tests(&self, state: &State) -> Result<()> {
        self.conn().execute("UPDATE workflow_states SET state = ?2 WHERE workspace = ?1",
            params![state.workspace, serde_json::to_string(state)?])?;
        Ok(())
    }
    /// The card a run's item is, if it is one (a standalone item has none).
    pub fn workflow_item_task(&self, workspace: &str, item: &str) -> Result<Option<uuid::Uuid>> {
        let raw: Option<Option<Vec<u8>>> = self.read().query_row(
            "SELECT task_id FROM workflow_owned_items WHERE workspace = ?1 AND item = ?2", [workspace, item], |r| r.get(0),
        ).optional()?;
        Ok(raw.flatten().and_then(|b| uuid::Uuid::from_slice(&b).ok()))
    }
    /// The workspace and item of the run a card is, if the engine owns it (`workflow_item_task` the other way).
    pub fn workflow_item_of_task(&self, task: uuid::Uuid) -> Result<Option<(String, String)>> {
        Ok(self.read().query_row(
            "SELECT workspace, item FROM workflow_owned_items WHERE task_id = ?1", [task.as_bytes().as_slice()], |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional()?)
    }
    /// The last refused send-back for each current run. Old requests stay in their immutable receipts.
    pub fn workflow_send_back_refusals(&self, state: &State) -> Result<std::collections::BTreeMap<String, String>> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT payload, receipt FROM workflow_wire_receipts
             WHERE workspace = ?1 AND json_type(receipt, '$.result.Err.SendBackRefused') = 'text'
             ORDER BY rowid DESC")?;
        let mut rows = stmt.query([&state.workspace])?;
        let mut reasons = std::collections::BTreeMap::new();
        while let Some(row) = rows.next()? {
            let payload: String = row.get(0)?;
            let (_, action): (String, farcooler_protocol::workflow_commands::Action) = serde_json::from_str(&payload)?;
            let farcooler_protocol::workflow_commands::Action::SendBack { item, run, pin, mutation, .. } = action else { continue };
            if mutation.epoch != state.epoch || reasons.contains_key(&item)
                || !state.items.get(&item).is_some_and(|i| i.run == run && i.pin == pin) {
                continue;
            }
            let raw: String = row.get(1)?;
            if let Some(reason) = serde_json::from_str::<Receipt>(&raw)?.send_back_reason() {
                reasons.insert(item, reason);
            }
        }
        Ok(reasons)
    }
    pub fn workflow_events(&self, workspace: &str) -> Result<Vec<Input>> {
        let conn = self.read();
        let mut stmt = conn.prepare("SELECT payload FROM workflow_events WHERE workspace = ?1 ORDER BY revision")?;
        let rows = stmt.query_map([workspace], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    }
    /// A command's stored receipt by its id, as a failure reason cites it (ov-1593): the command, then its receipt,
    /// both JSON. `None` when this workspace has none by that id.
    pub fn workflow_stored_receipt(&self, workspace: &str, id: &str) -> Result<Option<(String, String)>> {
        Ok(self.read().query_row("SELECT payload, receipt FROM workflow_receipts WHERE workspace = ?1 AND id = ?2",
            params![workspace, id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
    }
    pub fn workflow_notices(&self, workspace: &str, after_revision: u64) -> Result<Vec<WorkflowNotice>> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT revision, notices FROM workflow_events WHERE workspace = ?1 AND revision > ?2 ORDER BY revision"
        )?;
        let rows = stmt.query_map(params![workspace, after_revision], |r| Ok((r.get::<_, u64>(0)?, r.get::<_, String>(1)?)))?;
        let mut notices = Vec::new();
        for row in rows {
            let (revision, raw) = row?;
            for (index, body) in serde_json::from_str::<Vec<String>>(&raw)?.into_iter().enumerate() {
                notices.push(WorkflowNotice { id: digest(&("notice/v1", workspace, revision, index)), revision, body });
            }
        }
        Ok(notices)
    }
    pub fn workflow_outbox(&self, workspace: &str) -> Result<Vec<StoredEffect>> {
        self.read_outbox("workspace = ?1", rusqlite::params![workspace])
    }

    /// Plan and Needs You read committed items without the runtime's process observations.
    /// Once a held build is admitted for its retry, the previous hold is only history.
    pub fn workflow_project_disk_waits(&self, state: &mut State) -> Result<()> {
        let mut waiting = state.items.values_mut().filter(|item| item.start_wait().is_some()).peekable();
        if waiting.peek().is_none() { return Ok(()); }
        let conn = self.read();
        let mut pending = conn.prepare_cached("SELECT EXISTS(SELECT 1 FROM workflow_outbox
            WHERE workspace=?1 AND id=?2 AND active=1 AND dispatch_state IN ('pending','claimed'))")?;
        for item in waiting {
            let held: bool = pending.query_row(params![state.workspace, item.pending], |row| row.get(0))?;
            if !held { item.failure = None; }
        }
        Ok(())
    }

    /// Dispatch and slot positions need current effects, plus cancelled effects
    /// that the runtime still owns until their workers have stopped.
    pub fn workflow_dispatch_effects(&self, workspace: &str, running: &[&str]) -> Result<Vec<StoredEffect>> {
        if running.is_empty() {
            return self.read_outbox("workspace = ?1 AND active = 1", rusqlite::params![workspace]);
        }
        self.read_outbox(
            "(workspace = ?1 AND active = 1) OR (workspace = ?1 AND id IN (SELECT value FROM json_each(?2)))",
            rusqlite::params![workspace, serde_json::to_string(running)?],
        )
    }

    /// Retained effects of the items a read displays. Archived items' logs
    /// are looked up explicitly via workflow logs.
    pub fn workflow_item_effects<'a>(&self, workspace: &str, items: impl IntoIterator<Item = &'a str>) -> Result<Vec<StoredEffect>> {
        let items: Vec<_> = items.into_iter().collect();
        self.read_outbox(
            "workspace = ?1 AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.item') END
                IN (SELECT value FROM json_each(?2))",
            rusqlite::params![workspace, serde_json::to_string(&items)?],
        )
    }

    fn read_outbox(&self, filter: &str, params: impl rusqlite::Params) -> Result<Vec<StoredEffect>> {
        let raw = {
            let conn = self.read();
            let mut stmt = conn.prepare_cached(&format!(
                "SELECT payload, active, dispatch_state, resource_generation, lease_until FROM workflow_outbox WHERE {filter} ORDER BY revision, id"
            ))?;
            stmt.query_map(params, |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<u64>>(3)?, r.get::<_, Option<i64>>(4)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        raw.into_iter().map(|(payload, active, dispatch_state, resource_generation, lease_until)| {
            Ok(StoredEffect { effect: serde_json::from_str(&payload)?, active, dispatch_state, resource_generation, lease_until })
        }).collect()
    }
}

/// Registry 70's derived read indexes.
pub(crate) const READ_INDEXES: [(&str, &str, &str); 3] = [
    ("workflow_outbox_active", "workflow_outbox",
        "CREATE INDEX workflow_outbox_active ON workflow_outbox(workspace, revision, id) WHERE active = 1"),
    ("workflow_outbox_item", "workflow_outbox",
        "CREATE INDEX workflow_outbox_item ON workflow_outbox(workspace, CASE WHEN json_valid(payload) THEN json_extract(payload, '$.item') END)"),
    ("agent_turns_by_terminal", "agent_turns",
        "CREATE INDEX agent_turns_by_terminal ON agent_turns(terminal_id)"),
];

pub(crate) fn migration_read_indexes(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    for (_, _, sql) in READ_INDEXES { tx.execute_batch(sql)?; }
    Ok(())
}

// Registry position is the version. Refuse older writers even though the tables
// are additive: those writers cannot preserve workflow admission/resource fences.
pub(crate) fn migration_workflow(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE workflow_states (
            workspace TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0),
            epoch INTEGER NOT NULL, state TEXT NOT NULL);
         CREATE TABLE workflow_events (
            workspace TEXT NOT NULL REFERENCES workflow_states(workspace) DEFERRABLE INITIALLY DEFERRED,
            revision INTEGER NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
            payload_hash TEXT NOT NULL, notices TEXT NOT NULL,
            PRIMARY KEY(workspace, revision), UNIQUE(workspace, id));
         CREATE TABLE workflow_receipts (
            workspace TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
            payload_hash TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(workspace, id));
         CREATE TABLE workflow_outbox (
            workspace TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
            payload TEXT NOT NULL, payload_hash TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)),
            dispatch_state TEXT NOT NULL DEFAULT 'pending'
                CHECK(dispatch_state IN ('pending','claimed','admitted','uncertain','settled','suppressed')),
            lease_owner TEXT, lease_generation INTEGER NOT NULL DEFAULT 0, lease_until INTEGER,
            resource_generation INTEGER,
            PRIMARY KEY(workspace, id), FOREIGN KEY(workspace, revision)
                REFERENCES workflow_events(workspace, revision));
         CREATE TABLE workflow_resources (
            resource TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workflow_states(workspace),
            item TEXT NOT NULL, run TEXT NOT NULL, fence INTEGER NOT NULL, generation INTEGER NOT NULL,
            UNIQUE(workspace, item));
         CREATE TABLE workflow_resource_generations (resource TEXT PRIMARY KEY, generation INTEGER NOT NULL);
         CREATE TRIGGER workflow_events_no_update BEFORE UPDATE ON workflow_events
            BEGIN SELECT RAISE(ABORT, 'immutable workflow event'); END;
         CREATE TRIGGER workflow_events_no_delete BEFORE DELETE ON workflow_events
            BEGIN SELECT RAISE(ABORT, 'immutable workflow event'); END;
         CREATE TRIGGER workflow_receipts_no_update BEFORE UPDATE ON workflow_receipts
            BEGIN SELECT RAISE(ABORT, 'immutable workflow receipt'); END;
         CREATE TRIGGER workflow_receipts_no_delete BEFORE DELETE ON workflow_receipts
            BEGIN SELECT RAISE(ABORT, 'immutable workflow receipt'); END;
         CREATE TRIGGER workflow_outbox_no_payload_update
            BEFORE UPDATE OF workspace, id, revision, payload, payload_hash ON workflow_outbox
            BEGIN SELECT RAISE(ABORT, 'immutable workflow effect'); END;
         CREATE TRIGGER workflow_outbox_no_delete BEFORE DELETE ON workflow_outbox
            BEGIN SELECT RAISE(ABORT, 'immutable workflow effect'); END;"
    )
}

#[cfg(test)]
mod tests;

/// `by` is who the board says moved a card this input moves: a wire command's sender (ov-1001), else the runner.
pub(crate) fn apply_in(tx: &Transaction<'_>, input: &Input, payload: &str, by: Option<&crate::models::Actor>,
    moved: &mut Vec<crate::workflow_projection::BoardMove>) -> Result<Receipt> {
    apply_in_snapshot(tx, input, payload, by, moved).map(|(receipt, _)| receipt)
}
fn red_main_fix(conn: &rusqlite::Connection) -> Result<Option<(String, String)>> {
    Ok(conn.query_row(
        "SELECT workspace, json_extract(state, '$.red_main_fix') FROM workflow_states
         WHERE json_type(state, '$.red_main_fix') = 'text' LIMIT 1",
        [], |r| Ok((r.get(0)?, r.get(1)?)),
    ).optional()?)
}

fn apply_in_snapshot(tx: &Transaction<'_>, input: &Input, payload: &str, by: Option<&crate::models::Actor>,
    moved: &mut Vec<crate::workflow_projection::BoardMove>) -> Result<(Receipt, Option<State>)> {
        let previous: Option<(String, String)> = tx.query_row(
            "SELECT payload, receipt FROM workflow_receipts WHERE workspace = ?1 AND id = ?2",
            params![input.workspace, input.id], |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional()?;
        if let Some((original, receipt)) = previous {
            if original != payload { return Err(WorkflowError::IdentityConflict); }
            return Ok((serde_json::from_str(&receipt)?, None));
        }
        let raw: Option<String> = tx.query_row(
            "SELECT state FROM workflow_states WHERE workspace = ?1", [&input.workspace], |r| r.get(0),
        ).optional()?;
        let state = match &raw {
            Some(raw) => serde_json::from_str(raw)?,
            None => State::empty(input.workspace.clone(), input.epoch),
        };
        // The transaction, not a caller, supplies external occupancy. Persist it
        // with the accepted event so replay needs no database/global state reads.
        let mut admitted = input.clone();
        let mut relevant: std::collections::BTreeSet<_> = state.items.values().map(|i| i.resource.clone()).collect();
        if let farcooler_workflow::Command::Enqueue { resource, .. } | farcooler_workflow::Command::Start { resource, .. }
            | farcooler_workflow::Command::Reopen { resource, .. } = &input.command {
            relevant.insert(resource.clone());
        }
        // Queue can create a landing resource not held by any item yet. Include published and pinned
        // group resources before asking the reducer to acquire one, across workspaces as well.
        relevant.extend(state.items.values().flat_map(|i| i.definition.groups.values().map(|g| g.exclusive.clone())));
        if let Some(grouping) = &state.grouping {
            relevant.extend(grouping.definition.groups.values().map(|g| g.exclusive.clone()));
        }
        if let Command::RefreshGroups { definition, .. } = &input.command {
            relevant.extend(definition.groups.values().map(|g| g.exclusive.clone()));
        }
        admitted.busy_resources = tx.prepare(
            "SELECT resource FROM workflow_resources WHERE workspace != ?1
             AND resource IN (SELECT value FROM json_each(?2))"
        )?.query_map(params![input.workspace, serde_json::to_string(&relevant)?], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<_>>()?;
        admitted.landing_holds.clear();
        if state.items.values().any(|item| item.group_of.is_some()) || matches!(input.command, Command::Queue { .. }) {
            admitted.landing_holds = landing_ci::holds(tx, None)?;
            admitted.landing_holds.retain(|resource, _| relevant.contains(resource));
        }
        // A releasing board must leave the shared target available to the marked group's board.
        // Record this just like other external occupancy so event replay sees the same order.
        if state.items.values().any(|item| item.group_of.is_some()) || matches!(input.command, Command::Queue { .. }) {
            let other: Option<String> = tx.query_row(
                "SELECT state FROM workflow_states WHERE workspace != ?1
                 AND json_type(state, '$.red_main_fix') = 'text' LIMIT 1",
                [&input.workspace], |r| r.get(0),
            ).optional()?;
            if let Some(other) = other {
                let other: State = serde_json::from_str(&other)?;
                if let Some((_, group)) = other.waiting_red_main_landing()
                    && relevant.contains(&group.resource)
                {
                    admitted.busy_resources.insert(group.resource.clone());
                }
            }
        }
        let mut result = if raw.is_none() && input.grant != Grant::Controller {
            Err(Refusal::Unauthorized)
        } else { step(&state, &admitted) };
        // The same immediate transaction owns the check and the committed mark across boards.
        if result.is_ok() && matches!(input.command, Command::SetRedMainFix { enabled: true, .. })
            && let Some((workspace, _)) = red_main_fix(tx)?
            && workspace != input.workspace
        {
            result = Err(Refusal::TicketControl("A ticket on another board is already marked as the red-main fix.".into()));
        }
        if result.is_ok() {
            if let Some(why) = crate::workflow_ownership::start_held(tx, input)? { result = Err(Refusal::Held(why)); }
            else if !crate::workflow_ownership::available(tx, input)? { result = Err(Refusal::Resource); }
        }
        if result.is_ok() {
            if let farcooler_workflow::Command::Observe { effect, .. }
                | farcooler_workflow::Command::Resolve { effect, .. } = &input.command
            {
                let status: Option<String> = tx.query_row(
                    "SELECT dispatch_state FROM workflow_outbox WHERE workspace = ?1 AND id = ?2",
                    params![input.workspace, effect], |r| r.get(0),
                ).optional()?;
                let required = if matches!(input.command, farcooler_workflow::Command::Resolve { .. }) {
                    "uncertain"
                } else { "admitted" };
                if status.as_deref() != Some(required) { result = Err(Refusal::Phase); }
            }
        }
        if result.is_ok() && let Command::Decide { item, .. } = &input.command {
            let effect = state.items.get(item).and_then(|i| i.pending.as_ref());
            let status: Option<String> = tx.query_row(
                "SELECT dispatch_state FROM workflow_outbox WHERE workspace=?1 AND id=?2",
                params![input.workspace, effect], |r| r.get(0)).optional()?;
            if status.as_deref() != Some("admitted") { result = Err(Refusal::Phase); }
        }
        if result.is_ok() && let Command::RepinPending { effect, policy_pin, definition, .. } = &input.command {
            // Serialize re-pinning with publication and with the original effect's admission.
            let selected: Option<String> = tx.query_row(
                "SELECT b.definition_pin FROM workflow_bundle_selections s JOIN workflow_bundles b ON b.pin=s.pin
                 WHERE s.workspace=?1 AND s.pin=?2", params![input.workspace, policy_pin], |r| r.get(0),
            ).optional()?;
            if selected.is_none_or(|pin| definition.as_ref().is_some_and(|definition| definition.pin() != pin)) {
                result = Err(Refusal::Stale);
            } else {
                let unstarted: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM workflow_outbox WHERE workspace=?1 AND id=?2 AND active=1
                     AND dispatch_state IN ('pending','claimed') AND json_type(payload, '$.kind.Execute') IS NOT NULL)",
                    params![input.workspace, effect], |r| r.get(0),
                )?;
                if !unstarted || !crate::workflow_effects::executable_payload(tx, &input.workspace, effect)? {
                    result = Err(Refusal::Phase);
                }
            }
        }
        if result.is_ok() && let Command::AdoptPublication { definition, policy_pin, items, .. } = &input.command {
            let selected: Option<String> = tx.query_row(
                "SELECT b.definition_pin FROM workflow_bundle_selections s JOIN workflow_bundles b ON b.pin=s.pin
                 WHERE s.workspace=?1 AND s.pin=?2", params![input.workspace, policy_pin], |r| r.get(0),
            ).optional()?;
            if selected.as_deref() != Some(&definition.pin()) {
                result = Err(Refusal::Stale);
            } else {
                for id in items.keys() {
                    let item = &state.items[id];
                    // Admission and publication migration race under this same writer lock.
                    if let Some(effect) = &item.pending {
                        let status: Option<String> = tx.query_row(
                            "SELECT dispatch_state FROM workflow_outbox WHERE workspace=?1 AND id=?2 AND active=1",
                            params![input.workspace, effect], |r| r.get(0),
                        ).optional()?;
                        if !matches!(status.as_deref(), Some("pending" | "claimed"))
                            || !crate::workflow_effects::executable_payload(tx, &input.workspace, effect)? {
                            result = Err(Refusal::Phase);
                            break;
                        }
                    }
                }
            }
        }
        if let Ok(transition) = &result {
            for item in transition.state.items.values().filter(|i| owns_resource(i)) {
                let owner: Option<String> = tx.query_row(
                    "SELECT workspace FROM workflow_resources WHERE resource = ?1",
                    [&item.resource], |r| r.get(0),
                ).optional()?;
                if owner.as_ref().is_some_and(|owner| owner != &input.workspace) {
                    result = Err(Refusal::Resource);
                    break;
                }
            }
        }
        let mut applied = None;
        // A Start refused for a resource says which, and what holds it (ov-1220).
        if matches!(result, Err(Refusal::Resource)) {
            if let Some(why) = crate::workflow_ownership::resource_held(tx, input, &state)? { result = Err(Refusal::Held(why)); }
        }
        let receipt = match result {
            Err(reason) => Receipt { change:None, id: input.id.clone(), result: Err(reason), effects: vec![], actor: None },
            Ok(transition) => {
                crate::workflow_ownership::reserve(tx, input)?;
                let revision = transition.state.revision;
                tx.execute(
                    "INSERT INTO workflow_events (workspace, revision, id, payload, payload_hash, notices)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![input.workspace, revision, input.id, serde_json::to_string(&admitted)?, digest(&admitted),
                        serde_json::to_string(&transition.notices)?],
                )?;
                tx.execute(
                    "INSERT INTO workflow_states (workspace, revision, epoch, state) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(workspace) DO UPDATE SET revision = excluded.revision,
                     epoch = excluded.epoch, state = excluded.state",
                    params![input.workspace, revision, input.epoch, serde_json::to_string(&transition.state)?],
                )?;
                crate::engine_stage::sync(tx, &input.workspace, &transition.state)?;
                crate::workflow_cleanup::select(tx, &state, &transition.state)?;
                crate::workflow_notices::select(tx, &admitted, &state, &transition.state)?;
                moved.extend(crate::workflow_projection::project(tx, &input.workspace, &transition.state, by)?);
                crate::workflow_projection::start_load_event(tx, &admitted, by)?;
                record_step_note(tx, &state, &transition.state, input)?;
                crate::workflow_effects::reserve(tx, &transition.state)?;
                // Never erase operation history. Cancellation/rework makes old intents inert.
                tx.execute("UPDATE workflow_outbox SET active = 0 WHERE workspace = ?1", [&input.workspace])?;
                for effect in &transition.effects {
                    tx.execute(
                        "INSERT INTO workflow_outbox (workspace, id, revision, payload, payload_hash, active)
                         VALUES (?1, ?2, ?3, ?4, ?5, 1)",
                        params![input.workspace, effect.id, revision, serde_json::to_string(effect)?, digest(effect)],
                    )?;
                }
                for item in transition.state.items.values() {
                    if let Some(effect) = &item.pending {
                        tx.execute("UPDATE workflow_outbox SET active = 1 WHERE workspace = ?1 AND id = ?2",
                            params![input.workspace, effect])?;
                    }
                }
                if let farcooler_workflow::Command::Observe { effect, outcome, .. }
                    | farcooler_workflow::Command::Resolve { effect, outcome, .. } = &input.command
                {
                    let status = if matches!(outcome, farcooler_workflow::Outcome::Uncertain | farcooler_workflow::Outcome::UncertainBecause(_)) {
                        "uncertain"
                    } else { "settled" };
                    tx.execute("UPDATE workflow_outbox SET dispatch_state = ?3 WHERE workspace = ?1 AND id = ?2",
                        params![input.workspace, effect, status])?;
                }
                if let farcooler_workflow::Command::Observe { outcome: farcooler_workflow::Outcome::Stopped { operation, .. }, .. }
                    | farcooler_workflow::Command::Resolve { outcome: farcooler_workflow::Outcome::Stopped { operation, .. }, .. } = &input.command
                {
                    tx.execute("UPDATE workflow_outbox SET dispatch_state = 'settled' WHERE workspace = ?1 AND id = ?2",
                        params![input.workspace, operation])?;
                }
                tx.execute(
                    "UPDATE workflow_outbox SET dispatch_state = CASE
                        WHEN dispatch_state IN ('admitted', 'uncertain') THEN 'uncertain'
                        ELSE 'suppressed' END
                     WHERE workspace = ?1 AND active = 0 AND dispatch_state NOT IN ('settled', 'suppressed')",
                    [&input.workspace],
                )?;
                let effects = transition.effects.iter().map(|e| e.id.clone()).collect();
                applied = Some(transition.state);
                Receipt { change:None, id: input.id.clone(), result: Ok(revision), effects, actor: None }
            }
        };
        tx.execute(
            "INSERT INTO workflow_receipts (workspace, id, payload, payload_hash, receipt)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![input.workspace, input.id, payload, digest(input), serde_json::to_string(&receipt)?],
        )?;
        Ok((receipt, applied))
}

/// Keep the step’s answer and any exhausted review allowance with its tickets in the same transaction.
fn record_step_note(tx: &Transaction<'_>, before: &State, after: &State, input: &Input) -> Result<()> {
    use crate::models::{Actor, NoteKind, get_uuid};
    use farcooler_workflow::{Outcome, Phase};

    let (item, run, outcome) = match &input.command {
        Command::Observe { item, run, outcome, .. } | Command::Resolve { item, run, outcome, .. } =>
            (item, run, Some(outcome)),
        Command::Review { item, run, passed: false, .. } => (item, run, None),
        _ => return Ok(()),
    };
    let previous = before.items.get(item);
    let next = after.items.get(item);
    let failure = previous.filter(|old| old.phase != Phase::Failed)
        .and(next).and_then(|item| item.review_limit_failure().or_else(|| item.rescope_wait().map(str::to_owned)));
    let step_note = match (outcome, &input.command) {
        (Some(Outcome::ReviewRejected { summary, receipt, .. }), _) => {
            let mut details = serde_json::json!({"run":run, "receipt":receipt});
            // Another review rejected this commit first, and the ticket goes back once for both (ov-2054).
            if previous.is_some_and(|item| !item.rejections.is_empty()) { details["same_round"] = true.into(); }
            Some((NoteKind::Finding, summary.as_str(), details))
        }
        // Every reasoned rejection is a finding: the fix round reads it, and it is a review round (ov-1978).
        (None, Command::Review { reason: Some(reason), evidence, .. }) =>
            Some((NoteKind::Finding, reason.as_str(), serde_json::json!({"run":run, "receipt":evidence.receipt}))),
        (Some(Outcome::Interrupted), _) if previous
            .is_some_and(|item| item.definition.stages[item.stage].kind.resumes_after_runner_restart()) =>
            next.and_then(|item| item.reason.as_deref())
                .map(|reason| (NoteKind::Progress, reason, serde_json::json!({"run":run}))),
        _ => None,
    };
    if step_note.is_none() && failure.is_none() { return Ok(()); }
    // The verdict may split a group or hand its members back, so use the membership that was reviewed.
    let reviewed = before.items.get(item).filter(|item| item.group_of.is_some());
    let leads: Vec<&str> = match reviewed {
        Some(group) => group.members.iter().map(|member| member.item.as_str()).collect(),
        None => vec![item.as_str()],
    };
    let tickets = leads.into_iter().flat_map(|lead| {
        let followers = before.items.get(lead).into_iter().flat_map(|item| &item.followers);
        std::iter::once(lead).chain(followers.map(String::as_str))
    });
    let mut task_for = tx.prepare(
        "SELECT task_id FROM workflow_owned_items WHERE workspace=?1 AND item=?2 AND task_id IS NOT NULL",
    )?;
    for ticket in tickets {
        let task = task_for.query_row(params![input.workspace, ticket], |row| get_uuid(row, 0)).optional()?;
        let Some(task) = task else { continue };
        let note = |kind, body: &str, details: &serde_json::Value| {
            crate::tasks::insert_note(tx, task, kind, Actor::Runner, body, details, None)
                .map_err(|error| WorkflowError::Board(error.to_string()))
        };
        if let Some((kind, body, details)) = &step_note {
            note(*kind, body, details)?;
        }
        if let Some(reason) = &failure {
            note(NoteKind::Decision, reason.as_str(), &serde_json::json!({"run":run}))?;
        }
    }
    Ok(())
}
