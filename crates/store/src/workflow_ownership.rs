//! Atomic engine/legacy task ownership. Standalone items have an explicit NULL
//! task mapping; a board item resolves only on its own workspace by key or UUID.
use crate::workflow::Result;
use farcooler_workflow::{Input, Command, owns_resource};
use rusqlite::{Transaction, OptionalExtension, params};

fn task(tx: &Transaction<'_>, input: &Input, item: &str) -> Result<Option<Vec<u8>>> {
    let Ok(workspace) = uuid::Uuid::parse_str(&input.workspace) else { return Ok(None) };
    let id = uuid::Uuid::parse_str(item).ok().map(|u| u.as_bytes().to_vec());
    let mut statement = tx.prepare("SELECT id FROM tasks WHERE workspace_id=?1
        AND (key=?2 COLLATE NOCASE OR former_key=?2 COLLATE NOCASE OR id=?3) LIMIT 2")?;
    let mut rows = statement.query(params![workspace.as_bytes().as_slice(),item,id])?;
    let found = rows.next()?.map(|row| row.get(0)).transpose()?;
    if rows.next()?.is_some() { return Err(crate::workflow::WorkflowError::AmbiguousTask); }
    Ok(found)
}
/// Why a Start must wait, as a sentence naming what holds it and the command that settles each (ov-1220).
/// Start fences a ticket's subagent records and blocks (a run owns them), so it waits for the orchestrator to
/// settle them: otherwise a stopped subagent could never end and a block could never clear (ov-965).
/// The tickets that follow the run are fenced with it, so the same holds for each of them (ov-970).
/// A block on a ticket that is done or cancelled holds nothing (ov-1505), as the board read has it
/// (`task_facts`). Its row stays on the card, and the run fences it with the rest.
pub(crate) fn start_held(tx: &Transaction<'_>, input: &Input) -> Result<Option<String>> {
    let Command::Start { item, with, .. } = &input.command else { return Ok(None) };
    let mut held = Vec::new();
    for ticket in std::iter::once(item).chain(with) {
        let Some(task) = task(tx,input,ticket)? else { continue };
        let key: String = tx.query_row("SELECT key FROM tasks WHERE id=?1", [&task], |r| r.get(0))?;
        let mut blocks = tx.prepare("SELECT t.key FROM task_blocks b JOIN tasks t ON t.id=b.blocked_by
            WHERE b.task_id=?1 AND t.status NOT IN ('done','cancelled') ORDER BY b.rowid")?;
        for on in blocks.query_map([&task], |r| r.get::<_,String>(0))? {
            let on = on?;
            held.push(format!("{key} waits on {on}; clear that with `farcooler task block {key} --on {on} --clear`"));
        }
        // The agent's own id where it has one (what `agent end` was told), else the runner's.
        let mut work = tx.prepare("SELECT coalesce(a.subagent_id, lower(hex(a.id))), w.role FROM ticket_work w JOIN agents a ON a.id=w.agent_id
            WHERE w.task_id=?1 AND w.ended_at IS NULL ORDER BY w.started_at")?;
        for row in work.query_map([&task], |r| Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?)))? {
            let (agent, role) = row?;
            held.push(format!("a subagent ({role}) still works {key}; end it with `farcooler agent end {agent} --verdict stopped`"));
        }
    }
    if held.is_empty() { return Ok(None); }
    Ok(Some(format!("A run would hold these for good, so it waits until they're settled: {}. Then start it again.", held.join("; "))))
}
/// A Start refused as `Resource`, said as a sentence: each resource the run would take (the lead's and its
/// followers') that something holds, and what: the engine cutover's quarantine with its reason, or another item's
/// run, in this workspace or another (ov-1220). `None` when nothing is found to name, so the bare refusal stands.
pub(crate) fn resource_held(tx: &Transaction<'_>, input: &Input, state: &farcooler_workflow::State) -> Result<Option<String>> {
    let Command::Start { item, resource, with, .. } = &input.command else { return Ok(None) };
    let run: Vec<&String> = std::iter::once(item).chain(with).collect();
    let taken = std::iter::once((item, resource.as_str()))
        .chain(with.iter().filter_map(|f| state.items.get(f).map(|i| (f, i.resource.as_str()))));
    let mut held = Vec::new();
    for (ticket, resource) in taken {
        let reason: Option<String> = tx.query_row("SELECT reason FROM engine_cutover_quarantine WHERE resource=?1", [resource], |r| r.get(0)).optional()?;
        if let Some(reason) = reason {
            held.push(format!("{ticket}'s resource {resource} is quarantined since the engine's cutover ({reason})"));
            continue;
        }
        let elsewhere: Option<(String, String)> = tx.query_row("SELECT workspace, item FROM workflow_resources WHERE resource=?1",
            [resource], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        if let Some((workspace, holder)) = elsewhere.filter(|(w, i)| w != &input.workspace || !run.contains(&i)) {
            let named: Option<String> = uuid::Uuid::parse_str(&workspace).ok().map(|w| tx.query_row("SELECT name FROM workspaces WHERE id=?1",
                [w.as_bytes().as_slice()], |r| r.get(0)).optional()).transpose()?.flatten();
            let place = if workspace == input.workspace { "this workspace".to_string() }
                else { format!("the workspace {}", named.unwrap_or_else(|| workspace.clone())) };
            held.push(format!("{ticket}'s resource {resource} is held by {holder}'s run in {place}; see it with `farcooler workflow get {workspace}`"));
            continue;
        }
        if let Some((holder, _)) = state.items.iter().find(|(id, i)| !run.contains(id) && owns_resource(i) && i.resource == resource) {
            held.push(format!("{ticket}'s resource {resource} is held by {holder}'s run in this workspace; see it with `farcooler workflow get {}`",
                input.workspace));
        }
    }
    if held.is_empty() { return Ok(None); }
    Ok(Some(format!("Something else holds what the run needs: {}. Start it again once that's done.", held.join("; "))))
}
pub(crate) fn available(tx: &Transaction<'_>, input: &Input) -> Result<bool> {
    if matches!(input.command, Command::Start { .. }) { return Ok(start_held(tx, input)?.is_none()); }
    let Command::Enqueue { item, definition, .. } = &input.command else { return Ok(true) };
    let Some(task) = task(tx,input,item)? else { return Ok(true) };
    // A migrated card must be retained-intent. Its history stays inert (a landed line, an old
    // landing in any state since ov-960, a dead pane), but anything live after release is a hand worker the engine must
    // not run beside: the same facts `preflight` quarantines at cutover, plus live panes and
    // open work, which only a post-release hand agent can have (ov-946).
    let migrated: Option<String> = tx.query_row("SELECT disposition FROM engine_cutover_items WHERE task=?1", [&task], |r|r.get(0)).optional()?;
    let live = match migrated {
        Some(d) if d != "retained-intent" => return Ok(false),
        Some(_) => "OR EXISTS(SELECT 1 FROM terminals WHERE task_id=?1 AND exit_code IS NULL AND exit_signal IS NULL)
            OR EXISTS(SELECT 1 FROM ticket_lines WHERE task_id=?1 AND stage NOT IN ('landed','dropped'))
            OR EXISTS(SELECT 1 FROM task_blocks WHERE task_id=?1)
            OR EXISTS(SELECT 1 FROM tasks WHERE id=?1 AND wait_kind IS NOT NULL)
            OR EXISTS(SELECT 1 FROM check_in_schedules WHERE task_id=?1 AND state='enabled')",
        // A ticket tracked with no run takes over an existing card and its line; only a live worker blocks it.
        // The old landings are history whatever state they were left in, so none holds a ticket (ov-960).
        None if definition.is_ticket() => "OR EXISTS(SELECT 1 FROM terminals WHERE task_id=?1 AND exit_code IS NULL AND exit_signal IS NULL)",
        None => "OR EXISTS(SELECT 1 FROM terminals WHERE task_id=?1)
            OR EXISTS(SELECT 1 FROM ticket_lines WHERE task_id=?1)
            OR EXISTS(SELECT 1 FROM landing_tickets WHERE task_id=?1)",
    };
    Ok(!tx.query_row(&format!("SELECT EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=?1)
        OR EXISTS(SELECT 1 FROM ticket_work WHERE task_id=?1 AND ended_at IS NULL) {live}"), [task], |r| r.get::<_,bool>(0))?)
}
pub(crate) fn reserve(tx: &Transaction<'_>, input: &Input) -> Result<()> {
    if let Command::Enqueue { item,.. } = &input.command {
        tx.execute("INSERT INTO workflow_owned_items(workspace,item,task_id) VALUES(?1,?2,?3)",
            params![input.workspace,item,task(tx,input,item)?])?;
    }
    Ok(())
}
pub(crate) fn migration(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    tx.execute_batch("CREATE TABLE workflow_owned_items(workspace TEXT NOT NULL,item TEXT NOT NULL,task_id BLOB UNIQUE REFERENCES tasks(id),PRIMARY KEY(workspace,item));
        CREATE TRIGGER workflow_owned_no_update BEFORE UPDATE ON workflow_owned_items BEGIN SELECT RAISE(ABORT,'immutable execution ownership'); END;
        CREATE TRIGGER workflow_owned_no_delete BEFORE DELETE ON workflow_owned_items BEGIN SELECT RAISE(ABORT,'immutable execution ownership'); END;")?;
    // All normal legacy entry points converge on these durable writes, including
    // a relink/restart or worker discovered after the engine transaction commits.
    for table in ["terminals","ticket_lines","ticket_work","landing_tickets"] {
        for (suffix,event) in [("insert","INSERT"),("update","UPDATE")] {
            // The text registry 68 recognizes and narrows for a ticket at rest (`engine_stage`).
            tx.execute_batch(&format!("{};", crate::engine_stage::excludes(table, suffix, event, false)))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Store, models::Actor};
    use farcooler_workflow::{Definition,Grant,Refusal};
    use farcooler_protocol::v1::TerminalIntent;
    #[test]
    fn workflow_ownership_concurrent_engine_and_legacy_have_one_winner() {
        for _ in 0..6 {
            let store=std::sync::Arc::new(Store::open_in_memory().unwrap());
            let repo=store.register_repository_for_test("Workflow ownership");
            let workspace=store.ensure_main_workspace(repo).unwrap();
            let task=store.create_task(workspace.id,"fresh",Actor::User).unwrap();
            let tree=store.create_worktree(repo,"topic","/isolated",false).unwrap();
            let definition=Definition::tracker("owner");
            let input=Input {schema:1,id:"e".into(),workspace:workspace.id.to_string(),expected_revision:0,epoch:1,
                source:"controller".into(),source_sequence:1,now_ms:0,grant:Grant::Controller,landing_holds: Default::default(), busy_resources:Default::default(),
                command:Command::Enqueue {item:task.key.clone(),policy_pin:definition.pin(),resource:"own".into(),
                    dependencies:Default::default(),initial_candidate:Some(definition.pin()),definition}};
            let gate=std::sync::Arc::new(std::sync::Barrier::new(2));
            let (other,ready)=(store.clone(),gate.clone());
            let legacy=std::thread::spawn(move || { ready.wait(); other.create_terminal_for_task(tree.id,"worker","claude",TerminalIntent::Running,80,24,Some(task.id)) });
            gate.wait();let engine=store.workflow_apply(&input).unwrap();let legacy=legacy.join().unwrap();
            assert_ne!(engine.result.is_ok(),legacy.is_ok(),"both paths won or neither did");
            if engine.result.is_err() {assert_eq!(engine.result,Err(Refusal::Resource));}
            else {
                assert!(store.create_terminal_for_task(tree.id,"again","claude",TerminalIntent::Running,80,24,Some(task.id)).is_err());
                assert_eq!(store.workflow_apply(&input).unwrap(),engine,"receipt retry must not reclaim ownership");
            }
        }
    }
}

#[cfg(test)]
mod legacy_first_tests {
    use super::*;
    use crate::{Store,models::Actor};
    use farcooler_workflow::{Definition,Grant,Refusal};
    use farcooler_protocol::v1::TerminalIntent;
    #[test]
    fn workflow_ownership_existing_legacy_terminal_refuses_before_any_effect() {
        let store=Store::open_in_memory().unwrap();let repo=store.register_repository_for_test("Ownership");
        let workspace=store.ensure_main_workspace(repo).unwrap();let task=store.create_task(workspace.id,"legacy",Actor::User).unwrap();
        let tree=store.create_worktree(repo,"topic","/isolated",false).unwrap();
        store.create_terminal_for_task(tree.id,"worker","claude",TerminalIntent::Running,80,24,Some(task.id)).unwrap();
        let definition=Definition::tracker("owner");let input=Input {schema:1,id:"e".into(),workspace:workspace.id.to_string(),expected_revision:0,epoch:1,
            source:"controller".into(),source_sequence:1,now_ms:0,grant:Grant::Controller,landing_holds: Default::default(), busy_resources:Default::default(),
            command:Command::Enqueue {item:task.key,policy_pin:definition.pin(),resource:"own".into(),dependencies:Default::default(),initial_candidate:Some(definition.pin()),definition}};
        let receipt=store.workflow_apply(&input).unwrap();assert_eq!(receipt.result,Err(Refusal::Resource));
        assert!(store.workflow_outbox(&input.workspace).unwrap().is_empty());
        assert!(store.workflow_state(&input.workspace).unwrap().is_none());
    }
}

#[cfg(test)]
mod alias_tests {
    use super::*;
    use crate::{Store, models::Actor};
    use farcooler_workflow::{Definition, Grant, Refusal};
    use farcooler_protocol::v1::TerminalIntent;
    fn input(workspace: uuid::Uuid, item: String) -> Input {
        let definition = Definition::tracker("alias-owner");
        Input { schema:1, id:"alias".into(), workspace:workspace.to_string(), expected_revision:0,
            epoch:1, source:"controller".into(), source_sequence:1, now_ms:0,
            grant:Grant::Controller, landing_holds: Default::default(), busy_resources:Default::default(), command:Command::Enqueue {
                item, policy_pin:definition.pin(), resource:"alias-resource".into(), dependencies:Default::default(),
                initial_candidate:Some(definition.pin()), definition } }
    }
    fn alias_order(former: bool, engine_first: bool) {
                let store = Store::open_in_memory().unwrap();
                let repo = store.register_repository_for_test("Aliases");
                let workspace = store.ensure_main_workspace(repo).unwrap();
                let task = store.create_task(workspace.id,"alias",Actor::User).unwrap();
                let alias = if former {
                    store.conn().execute("UPDATE tasks SET former_key='-old42' WHERE id=?1", [task.id.as_bytes().as_slice()]).unwrap();
                    "-OLD42".to_string()
                } else { task.key.to_uppercase() };
                assert_ne!(alias, task.key);
                let tree = store.create_worktree(repo,"topic","/isolated",false).unwrap();
                let legacy = || store.create_terminal_for_task(tree.id,"worker","claude",TerminalIntent::Running,80,24,Some(task.id));
                let input = input(workspace.id, alias);
                if engine_first {
                    assert!(store.workflow_apply(&input).unwrap().result.is_ok());
                    assert!(legacy().is_err(), "engine alias must own the actual task UUID");
                } else {
                    legacy().unwrap();
                    assert_eq!(store.workflow_apply(&input).unwrap().result, Err(Refusal::Resource));
                    assert!(store.workflow_state(&input.workspace).unwrap().is_none());
                    assert!(store.workflow_outbox(&input.workspace).unwrap().is_empty());
                }
    }
    #[test]
    fn workflow_ownership_aliases_current_legacy_first() { alias_order(false,false); }
    #[test]
    fn workflow_ownership_aliases_current_engine_first() { alias_order(false,true); }
    #[test]
    fn workflow_ownership_aliases_former_legacy_first() { alias_order(true,false); }
    #[test]
    fn workflow_ownership_aliases_former_engine_first() { alias_order(true,true); }
    #[test]
    fn workflow_ownership_aliases_refuse_ambiguity_and_keep_workspace_boundary() {
        let store = Store::open_in_memory().unwrap();
        let repo = store.register_repository_for_test("Aliases");
        let workspace = store.ensure_main_workspace(repo).unwrap();
        let a = store.create_task(workspace.id,"a",Actor::User).unwrap();
        let b = store.create_task(workspace.id,"b",Actor::User).unwrap();
        store.conn().execute("UPDATE tasks SET former_key='-collision' WHERE id IN (?1,?2)",
            params![a.id.as_bytes().as_slice(), b.id.as_bytes().as_slice()]).unwrap();
        assert!(matches!(store.workflow_apply(&input(workspace.id,"-COLLISION".into())),
            Err(crate::workflow::WorkflowError::AmbiguousTask)));
        assert!(store.workflow_state(&workspace.id.to_string()).unwrap().is_none());
        // Another workspace's exact UUID/key cannot grant ownership here.
        for item in [a.id.to_string(), a.key, "genuinely-standalone".into()] {
            let mut conn = store.conn(); let tx = conn.transaction().unwrap();
            let other = uuid::Uuid::now_v7();
            assert_eq!(task(&tx, &input(other,item.clone()), &item).unwrap(), None);
        }
        {
            let mut conn = store.conn(); let tx = conn.transaction().unwrap();
            assert_eq!(task(&tx, &input(workspace.id,a.id.to_string()), &a.id.to_string()).unwrap(), Some(a.id.as_bytes().to_vec()));
        }
        let standalone = input(workspace.id,"genuinely-standalone".into());
        assert!(store.workflow_apply(&standalone).unwrap().result.is_ok());
        let mapped: Option<Vec<u8>> = store.conn().query_row(
            "SELECT task_id FROM workflow_owned_items WHERE workspace=?1 AND item='genuinely-standalone'",
            [&standalone.workspace], |r| r.get(0)).unwrap();
        assert_eq!(mapped,None,"a genuinely unmatched item must remain standalone");
    }
}
