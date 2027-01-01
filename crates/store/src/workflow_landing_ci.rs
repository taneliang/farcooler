//! A target's latest verdict follows push order, even if CI finishes out of order.
use std::collections::BTreeMap;

use farcooler_workflow::{LandingCi, landing_group_number};
use rusqlite::{Connection, OptionalExtension, params};

use super::Result;

pub(crate) struct Verdict {
    pub workspace: String,
    pub resource: String,
    pub group: String,
    pub sha: String,
    pub ci: LandingCi,
    /// The Push effect's place in the outbox: pushes to a target are in this order.
    pub push: i64,
}

/// The immutable Push effect retains the shared target even after AwaitCi
/// gives the group its own resource and after the group leaves live state.
pub(crate) fn verdicts(
    conn: &Connection, workspace: Option<&str>, resource: Option<&str>,
) -> Result<Vec<Verdict>> {
    let mut statement = conn.prepare_cached(
        "WITH verdicts AS MATERIALIZED (
            SELECT workspace, i.key AS item, i.value ->> '$.pushed' AS sha, i.value -> '$.landing_ci' AS ci
            FROM workflow_states, json_each(state, '$.items') i
            WHERE (?1 IS NULL OR workspace = ?1) AND i.value -> '$.group_of' IS NOT NULL
              AND json_type(i.value, '$.landing_ci') = 'object'
            UNION ALL
            SELECT workspace, a.key, a.value ->> '$.group.pushed', a.value -> '$.group.landing_ci'
            FROM workflow_states, json_each(state, '$.archive') a
            WHERE (?1 IS NULL OR workspace = ?1) AND json_type(a.value, '$.group.landing_ci') = 'object'
         )
         SELECT o.payload ->> '$.resource', v.item, v.sha, v.ci, v.workspace, o.rowid
         FROM verdicts v JOIN workflow_outbox o ON o.workspace = v.workspace
             AND o.payload ->> '$.kind.Execute' = 'Push'
             AND CASE WHEN json_valid(o.payload) THEN json_extract(o.payload, '$.item') END = v.item
             AND o.payload ->> '$.candidate' = v.sha
         WHERE (?2 IS NULL OR o.payload ->> '$.resource' = ?2)
         ORDER BY o.rowid DESC"
    )?;
    let mut rows = statement.query(params![workspace, resource])?;
    let mut verdicts = Vec::new();
    while let Some(row) = rows.next()? {
        verdicts.push(Verdict {
            workspace: row.get(4)?,
            resource: row.get(0)?, group: row.get(1)?, sha: row.get(2)?,
            ci: serde_json::from_str(&row.get::<_, String>(3)?)?,
            push: row.get(5)?,
        });
    }
    Ok(verdicts)
}

/// A target whose latest verdict is red: the group that was judged, and the commit it pushed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RedMain {
    pub workspace: String,
    pub resource: String,
    pub group: String,
    pub sha: String,
    /// When this red spell began: the earliest red verdict with no green push since (Unix ms).
    pub since: i64,
}

/// Each target's newest verdict, by push order.
fn latest(conn: &Connection, resource: Option<&str>) -> Result<BTreeMap<String, Verdict>> {
    let mut latest = BTreeMap::new();
    for verdict in verdicts(conn, None, resource)? {
        latest.entry(verdict.resource.clone()).or_insert(verdict);
    }
    Ok(latest)
}

pub(super) fn red_mains(conn: &Connection) -> Result<Vec<RedMain>> {
    let all = verdicts(conn, None, None)?;
    Ok(latest(conn, None)?.into_values().filter(|v| matches!(v.ci, LandingCi::Red { .. })).map(|v| {
        // Newest first, so this walks back to the last green.
        let since = all.iter().filter(|o| o.resource == v.resource).take_while(|o| !matches!(o.ci, LandingCi::Green { .. }))
            .filter(|o| matches!(o.ci, LandingCi::Red { .. })).map(|o| o.ci.observed_ms()).fold(v.ci.observed_ms(), i64::min);
        RedMain { since, workspace: v.workspace, resource: v.resource, group: v.group, sha: v.sha }
    }).collect())
}

/// Whether a main CI that includes `sha`, pushed from `workspace`, has passed (ov-1958): the push's own verdict
/// turned green, or a push to the same target after it was judged green. Each push to a target builds on the one
/// before, so a later green run holds this commit too. A commit with no push on record has no green.
pub(super) fn green_since(conn: &Connection, workspace: &str, sha: &str) -> Result<bool> {
    let push: Option<(i64, String)> = conn.query_row(
        "SELECT rowid, payload ->> '$.resource' FROM workflow_outbox
         WHERE workspace = ?1 AND payload ->> '$.kind.Execute' = 'Push' AND payload ->> '$.candidate' = ?2
           AND payload ->> '$.resource' IS NOT NULL
         ORDER BY rowid DESC LIMIT 1",
        params![workspace, sha], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
    let Some((row, resource)) = push else { return Ok(false) };
    Ok(verdicts(conn, None, Some(&resource))?.iter().any(|v| v.push >= row && matches!(v.ci, LandingCi::Green { .. })))
}

pub(super) fn holds(conn: &Connection, resource: Option<&str>) -> Result<BTreeMap<String, String>> {
    Ok(latest(conn, resource)?.into_iter().filter_map(|(resource, verdict)| {
        let LandingCi::Red { origin, .. } = verdict.ci else { return None };
        let commit = origin.as_deref().unwrap_or(&verdict.sha);
        let short = commit.get(..12).unwrap_or(commit);
        let group = landing_group_number(&verdict.group);
        Some((resource, format!("Main CI is red at {short} (landing group {group}). Waiting for a green run or the marked red-main fix.")))
    }).collect())
}
