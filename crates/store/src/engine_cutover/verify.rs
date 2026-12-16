//! Verify every retained field plus the exact finite ledger and named deltas.
use super::*;

pub(super) fn row_key(table:&manifest::Table,row:&[Cell]) -> String {
    manifest::identity(&table.columns,row)
}
/// The source's catalog as registry 68 leaves it: a source from 65 to 67 has its four `workflow_excludes_ticket_*`
/// guards narrowed for a ticket at rest (ov-965), and nothing else. Every comparison made after the freeze (which
/// migrates the source to the current registry) compares against this, not the raw plan. Only the exact text that registry wrote is
/// replaced, so a guard changed by hand still fails conservation.
pub(super) fn as_registry68(plan:&Preflight) -> manifest::Manifest {
    let raw = if (65..68).contains(&plan.registry) { narrowed(plan.raw.clone()) } else { plan.raw.clone() };
    if plan.registry < 72 { with_enabler_columns(raw) } else { raw }
}
/// A source from before registry 72 (ov-1875) as that registry leaves it: `check_in_schedules` gains
/// `authorizer_handle` (empty) and `authorizer_role` ('owner': only the owner could enable then) on every row,
/// and its catalog text grows by exactly those columns. Only the exact text registry 71 and earlier wrote is
/// replaced, so a table changed by hand still fails conservation.
pub(super) fn with_enabler_columns(mut raw:manifest::Manifest) -> manifest::Manifest {
    use manifest::{Cell,Column};
    let Some((_,_,sql))=raw.objects.get_mut("check_in_schedules") else { return raw };
    if sql.as_deref()!=Some(crate::check_ins::CHECK_IN_SCHEDULES_SQL) { return raw; }
    *sql=Some(crate::check_ins::schedules_sql_with_enabler());
    if let Some(table)=raw.tables.get_mut("check_in_schedules") {
        table.columns.push(Column{name:"authorizer_handle".into(),declared_type:"TEXT".into(),not_null:false,default:None,primary_key_order:0});
        table.columns.push(Column{name:"authorizer_role".into(),declared_type:"TEXT".into(),not_null:true,default:Some("'owner'".into()),primary_key_order:0});
        for row in &mut table.rows { row.push(Cell::Null); row.push(Cell::Text(b"owner".to_vec())); }
        table.rows.sort_by_cached_key(|row| serde_json::to_vec(row).expect("closed cells"));
    }
    raw
}
/// `raw` with the four guards' pre-68 text, where it is exactly that, replaced by registry 68's.
pub(super) fn narrowed(mut raw:manifest::Manifest) -> manifest::Manifest {
    for (table,suffix,event) in crate::engine_stage::EXCLUDES {
        if let Some((_,_,sql))=raw.objects.get_mut(&format!("workflow_excludes_{table}_{suffix}"))
            && sql.as_deref()==Some(crate::engine_stage::excludes(table,suffix,event,false).as_str()) {
            *sql=Some(crate::engine_stage::excludes(table,suffix,event,true));
        }
    }
    raw
}
/// A source at the registry keeps its exact catalog. A raw60 source grows into
/// exactly the pinned later catalog. The board-order backfill is checked
/// against the retained source fields by `check`.
pub(super) fn catalog_matches(plan:&Preflight, after:&manifest::Manifest) -> bool {
    if plan.registry == 60 {
        return composed_catalog_matches(after, 74)
            && after.tables.iter().all(|(name, table)| plan.raw.tables.contains_key(name)
                || name == crate::tasks::BOARD_ORDER_TABLE || table.rows.is_empty());
    }
    // Migration 71 adds the board ordering table 73 the former prefixes (ov-1885) and 74 the landing
    // closures (ov-1891), each retaining every source
    // field. A source from before one gains exactly that table; the former prefixes start empty.
    let mut added = Vec::new();
    if plan.registry < 71 {
        let name = crate::tasks::BOARD_ORDER_TABLE;
        if !after.objects.get(name).is_some_and(is_board_order_table) || !after.tables.contains_key(name) { return false }
        added.push(name);
    }
    if plan.registry < 73 {
        let name = crate::former_prefixes::TABLE;
        if !after.objects.get(name).is_some_and(is_former_prefixes_table)
            || !after.tables.get(name).is_some_and(|table| table.rows.is_empty()) { return false }
        added.push(name);
    }
    if plan.registry < 74 {
        let name = crate::landing_closures::TABLE;
        if !after.objects.get(name).is_some_and(is_landing_closures_table)
            || !after.tables.get(name).is_some_and(|table| table.rows.is_empty()) { return false }
        added.push(name);
    }
    plan.raw.tables.keys().eq(after.tables.keys().filter(|key| !added.contains(&key.as_str())))
        && plan.raw.objects.keys().eq(after.objects.keys().filter(|key| !added.contains(&key.as_str())))
}
pub(super) fn check(plan:&Preflight, conn:&Connection) -> Result<()> {
    let mut after=preflight(conn)?.raw;
    // These are named transfer deltas, checked for exact +1. Never ignore an
    // entire column or table; every other value in the row must match the source.
    for name in ["workflow_resources","workflow_resource_generations"] {
        let Some(before)=plan.raw.tables.get(name) else { continue };
        let current=after.tables.get_mut(name).ok_or_else(||Error::Refused("resource table lost".into()))?;
        let generation=before.columns.iter().position(|c|c.name=="generation").ok_or_else(||Error::Refused("resource generation missing".into()))?;
        if before.rows.len()!=current.rows.len() { return refuse("resource set changed"); }
        for row in &mut current.rows {
            let Some(old)=before.rows.iter().find(|old| row_key(before,old)==row_key(before,row)) else { return refuse("resource key changed"); };
            match (&old[generation],&row[generation]) {
                (Cell::Integer(old),Cell::Integer(new)) if old.checked_add(1)==Some(*new) => row[generation]=Cell::Integer(*old),
                _ => return refuse("resource generation delta is not exactly +1"),
            }
        }
        current.rows.sort_by_cached_key(|row|serde_json::to_vec(row).expect("closed cells"));
    }
    if !as_registry68(plan).conserved_by(&after) || !catalog_matches(plan,&after) {
        return refuse("per-field/schema/relationship/allocator conservation failed");
    }
    if plan.registry < 71 {
        let expected = crate::tasks::LEGACY_BOARD_ORDER;
        let actual = "SELECT task_id, position FROM task_board_positions";
        let differs: bool = conn.query_row(&format!(
            "SELECT EXISTS({expected} EXCEPT {actual}) OR EXISTS({actual} EXCEPT {expected})"
        ), [], |row| row.get(0))?;
        if differs { return refuse("board order differs from the legacy lines"); }
    }
    let schema:String=conn.query_row("SELECT value FROM meta WHERE key='schema_version'",[],|r|r.get(0))?;
    let floor:String=conn.query_row("SELECT value FROM meta WHERE key='compatible_down_to'",[],|r|r.get(0))?;
    let current=crate::migrate::CURRENT_SCHEMA_VERSION.to_string();
    if schema!=current || floor!=current { return refuse("authority compatibility stamp differs from the current registry"); }
    let mut expected=BTreeMap::new();
    for (name,table) in &plan.raw.tables {
        for row in &table.rows {
            let key=row_key(table,row);
            if let Some(ids)=table.rowids.as_ref().and_then(|ids|ids.get(&key)) {
                expected.insert((name.clone(),key.clone(),"@rowid".into()),farcooler_workflow::digest(ids));
            }
            for (column,value) in table.columns.iter().zip(row) {
                expected.insert((name.clone(),key.clone(),column.name.clone()),farcooler_workflow::digest(value));
            }
        }
    }
    let mut statement=conn.prepare("SELECT source_pin,table_name,row_key,field,value_hash,destination FROM engine_cutover_ledger")?;
    let mut actual=BTreeMap::new();
    for row in statement.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?)))? {
        let (source,table,key,field,hash,destination)=row?;
        if source!=SOURCE_PIN || destination!=format!("{table}/{key}/{field}") { return refuse("ledger source/destination binding lost"); }
        actual.insert((table,key,field),hash);
    }
    if expected!=actual { return refuse("per-field ledger injectivity/coverage failed"); }
    let current=authority(conn)?;
    if current.manifest.as_deref()!=Some(plan.raw.hash().as_str()) { return refuse("authority baseline identity changed"); }
    let workspace_count:u64=conn.query_row("SELECT count(*) FROM engine_cutover_workspaces WHERE incarnation=?1",[current.incarnation],|r|r.get(0))?;
    if workspace_count!=plan.workspaces.len() as u64 { return refuse("workspace authority coverage lost"); }
    Ok(())
}
impl Store {
    pub fn engine_verify(&self,plan:&Preflight) -> Result<()> { check(plan,&self.conn()) }
    /// Explicit private-admin release after bootstrap has supplied joined-writer
    /// proof. Scoped unknown effects stay quarantined; unknown schema blocks all.
    pub fn engine_release(&self,plan:&Preflight,owners:super::JoinedOwners) -> Result<()> {
        let mut conn=self.conn();
        owners.check_store(&conn)?;
        let tx=conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        frozen_by(&tx,owners.attempt())?;
        if authority(&tx)?.phase!="committed" { return refuse("not a committed authority"); }
        check(plan,&tx)?;
        let unknown:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM engine_cutover_quarantine WHERE resource='schema:unknown')",[],|r|r.get(0))?;
        if unknown { return refuse("unreviewed source schema stays frozen"); }
        tx.execute("UPDATE engine_cutover_authority SET phase='released' WHERE singleton=1",[])?;
        boundary::reach("release.in-transaction");
        tx.commit()?;
        boundary::reach("release.after");
        Ok(())
    }
}
