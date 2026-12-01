//! A target's latest verdict follows push order, even if CI finishes out of order.
use std::collections::BTreeMap;

use farcooler_workflow::{LandingCi, landing_group_number};
use rusqlite::{Connection, params};

use super::Result;

pub(crate) struct Verdict {
    pub resource: String,
    pub group: String,
    pub sha: String,
    pub ci: LandingCi,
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
         SELECT o.payload ->> '$.resource', v.item, v.sha, v.ci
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
            resource: row.get(0)?, group: row.get(1)?, sha: row.get(2)?,
            ci: serde_json::from_str(&row.get::<_, String>(3)?)?,
        });
    }
    Ok(verdicts)
}

pub(super) fn holds(conn: &Connection, resource: Option<&str>) -> Result<BTreeMap<String, String>> {
    let mut latest = BTreeMap::new();
    for verdict in verdicts(conn, None, resource)? {
        latest.entry(verdict.resource.clone()).or_insert(verdict);
    }
    Ok(latest.into_iter().filter_map(|(resource, verdict)| {
        let LandingCi::Red { origin, .. } = verdict.ci else { return None };
        let commit = origin.as_deref().unwrap_or(&verdict.sha);
        let short = commit.get(..12).unwrap_or(commit);
        let group = landing_group_number(&verdict.group);
        Some((resource, format!("Main CI is red at {short} (landing group {group}). Waiting for a green run or the marked red-main fix.")))
    }).collect())
}
