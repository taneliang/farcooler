//! Ordinary daemon ownership and immutable per-item adapter resolution.
use super::*;
use super::{coding::PinnedDefinition, publication_classes::restart_reason};
use farcooler_protocol::workflow_config::AdapterConfiguration;
use farcooler_store::workflow_publication::{Configuration, notification_configuration_pin};

/// No publication moves this run as it is. One that is retried or let go is looked at again then.
fn settled(item: &Item) -> bool {
    matches!(item.phase, Phase::Done | Phase::Failed | Phase::Cancelled | Phase::Cancelling | Phase::Held)
}

/// The base a publication names is where its tickets start, so it has to be a commit the landing refs
/// still contain: the same commit or an older one. A landing since the base was set moves the refs on,
/// and the group's fold re-bases onto the target's head, so a moved target must not refuse a publication.
pub(in crate::workflow_runtime) async fn publication_base_current(config: &CodingConfig) -> Result<()> {
    adapters::git(&config.repository, &["cat-file", "-e", &format!("{}^{{commit}}", config.base)]).await
        .map_err(|_| Error::Refused("base isn't a commit in the runner's repository"))?;
    adapters::git(&config.repository, &["rev-parse", "--verify", &config.landing_ref]).await
        .map_err(|_| Error::Refused("landing_ref isn't a branch in the runner's repository"))?;
    let is_ancestor = crate::git::git(&config.repository, &["merge-base", "--is-ancestor", &config.base, &config.landing_ref]).await
        .map_err(|_| Error::Refused("git invocation failed"))?.ok;
    if !is_ancestor {
        return Err(Error::Refused("landing_ref doesn't contain base"));
    }
    // A network remote is not read here: publishing makes no network call. The group's first step fetches the
    // target's head and folds onto it, and the push leases against exactly what it saw (ov-1026).
    if let Some(landing) = config.landing.as_ref().filter(|l| super::coding::landing_url(l).is_none()) {
        adapters::git(&landing.repository, &["rev-parse", "--verify", &landing.target]).await
            .map_err(|_| Error::Refused("landing: target isn't a branch in the landing repository"))?;
        let ancestor = crate::git::git(&landing.repository, &["merge-base", "--is-ancestor", &config.base, &landing.target]).await
            .map_err(|_| Error::Refused("git invocation failed"))?;
        if !ancestor.ok { return Err(Error::Refused("landing: target doesn't contain base")); }
    }
    Ok(())
}

impl Runtime {
    pub(in crate::workflow_runtime) async fn validate_wire_publication(&self, workspace: &str, principal: &str,
        action: &farcooler_protocol::workflow_commands::Action) -> Result<()> {
        use farcooler_protocol::workflow_commands::Action;
        let Action::Publish { mutation, definition, adapter, .. } = action else { return Ok(()) };
        // A configuration read back from `workflow.get` carries the marker in place of each value it hides; published
        // as it is, the marker would become the value (R-111, L11), as `propose` refuses too.
        if let Some(adapter) = adapter
            && crate::workflow_drafts::hides_a_value(adapter)
        {
            return Err(Error::Refused(publication_refusals::HIDDEN_VALUE));
        }
        let payload = serde_json::to_string(&(principal, action))?;
        let id = format!("wire:{principal}:{}", mutation.id);
        // A retry replays its receipt, whatever has changed since.
        if self.store.workflow_wire_receipt(workspace, &id, &payload)?.is_some() { return Ok(()); }
        // A gate names a decider who exists, whatever else the publication carries (ov-1002).
        if let Some((stage, field, _)) = crate::workflow_deciders::unknown_decider(&self.store, definition) {
            return Err(Error::Validation(format!("stage {stage:?} field {field} names a decider who isn't on this runner")));
        }
        let Some(adapter) = adapter else { return Ok(()) };
        let AdapterConfiguration::Coding(config) = adapter.as_ref();
        let state = self.state(workspace)?.unwrap_or_else(|| State::empty(workspace.into(), 1));
        if state.epoch != mutation.epoch || state.revision != mutation.revision { return Ok(()); }
        self.validate_workspace_repository(workspace, config)?;
        config.validate_definition(definition)?;
        self.validate_native_configuration(config)?;
        let check = publication_base_current(config);
        tokio::time::timeout(Duration::from_secs(5), check).await
            .map_err(|_| Error::Refused(publication_refusals::SLOW_GIT))?
    }

    /// Called only by the exclusive daemon bootstrap; secondary Service opens
    /// retain no writer. The workflow and legacy ownership transactions share DB.
    pub(crate) fn open_service(root: &Path, store: std::sync::Arc<Store>) -> Result<Self> {
        if root.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) { return Err(Error::Refused("aliased service runtime root")); }
        std::fs::create_dir_all(root)?;
        let root = root.canonicalize()?;
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700))?;
        let receipts = root.join("receipts");
        if !receipts.try_exists()? { std::fs::create_dir(&receipts)?; }
        if receipts.canonicalize()? != receipts { return Err(Error::Refused("aliased receipts")); }
        let writer = OpenOptions::new().read(true).write(true).create(true).truncate(false)
            .mode(0o600).custom_flags(libc::O_NOFOLLOW).open(root.join("writer.lock"))?;
        if !writer.metadata()?.is_file() || writer.metadata()?.nlink() != 1 { return Err(Error::Refused("aliased writer")); }
        rustix::fs::flock(&writer, rustix::fs::FlockOperation::NonBlockingLockExclusive)
            .map_err(|_| Error::Refused("workflow service already owned"))?;
        store.workflow_upgrade_sol_62()?;
        // Before anything reads a card: a button drawn from an earlier release's question would be refused (ov-2171).
        for workspace in store.workflow_workspaces()? {
            match store.workflow_ask_waiting_again(&workspace) {
                Ok(0) => {}
                Ok(asked) => tracing::info!(%workspace, asked, "asked waiting runs' questions again"),
                Err(error) => tracing::warn!(%error, %workspace, "could not ask waiting runs' questions again"),
            }
        }
        let (send,inbox) = mpsc::channel(32);
        let size = machine_limits::this_machine(&root);
        let runtime = Self { exec:Exec { last_start: Default::default(), yielding:crate::yielding::Yielding::at(&root, Some(store.clone())), activities: Default::default(), places: std::sync::Arc::new(std::sync::Mutex::new(Places::load(&root, machine_limits::runner_slots(&size))?)), machine_size: size, machine: None, root,store,service_mode:true,resource:String::new(),base:"0".repeat(40),coding:None,launched:None, clock: crate::clock::system(), runner_interrupted:Default::default(),host:None,seeding:Default::default(),tree_locks:Default::default(),finished_trees:Default::default(),
            disk_usage:Default::default(), holds:Default::default(), live_builds:Default::default(), seeds:Default::default(), #[cfg(test)] seams: super::test_support::ExecSeams::new(), open_file_checks:None },
            notice_wake:None,configuration_locks:Default::default(),shutdown:None,
            instance:Uuid::now_v7(),
            last_occupancy:None,trees_recovered:false,next_join_refresh:None,next_main_check:None,last_main_look:None,cleanup_started:None,cancel_refused:Default::default(),landed_unread:Default::default(),recovery:Default::default(),restart_pacing:Default::default(),limit_resume:Default::default(),scheduling:Default::default(),inbox,send,next_lease:None,next_cleanup:None,orphan_cleanup_retries:Default::default(),next_process_log_prune:None,next_scratch_sweep:None,continuous:false,
            #[cfg(test)] sweeps:0, #[cfg(test)] fail_observe:Default::default(), #[cfg(test)] drained:0,
            _writer:writer,_repository_writer:None,_landing_writer:None };
        runtime.keep_from_gits();
        Ok(runtime)
    }
    fn validate_workspace_repository(&self, workspace: &str, config: &CodingConfig) -> Result<()> {
        if !self.service_mode { return Ok(()); }
        let workspace = Uuid::parse_str(workspace).map_err(|_| Error::Refused("invalid workspace"))?;
        let board = self.store.get_workspace(workspace).map_err(|_| Error::Refused("unknown workspace"))?;
        let repository = self.store.get_repository(board.repository_id).map_err(|_| Error::Refused("unknown repository"))?;
        if Path::new(&repository.canonical_git_dir).canonicalize()? != config.repository.join(".git") {
            return Err(Error::Refused(publication_refusals::OTHER_REPOSITORY));
        }
        Ok(())
    }
    pub(in crate::workflow_runtime) fn publication_resource(&self, workspace: &str, adapter: Option<&AdapterConfiguration>) -> String {
        match adapter {
            Some(AdapterConfiguration::Coding(config)) => digest(&("configured-repository/v1", &config.repository)),
            None if self.service_mode => digest(&("workflow-tracker/v1", workspace)),
            None => self.resource.clone(),
        }
    }
    /// A run that would wait on a member who was removed waits for good, so none starts: the one check an Enqueue
    /// and a Start share (ov-1002 review F2, R1).
    pub(in crate::workflow_runtime) fn refuse_removed_decider(&self, definition: &Definition) -> Result<()> {
        if crate::workflow_deciders::names_a_removed_member(&self.store, definition).is_some() {
            return Err(Error::Domain(farcooler_core::error::DomainError::InvalidArgument { what: "decider_removed" }));
        }
        Ok(())
    }
    pub(in crate::workflow_runtime) fn validate_publication(&self, definition: &Definition, adapter: Option<&AdapterConfiguration>) -> Result<()> {
        match adapter {
            Some(AdapterConfiguration::Coding(config)) => {
                config.validate_definition(definition)?;
                self.validate_native_configuration(config)
            },
            None if self.service_mode => {
                if definition.stages.iter().any(|s| s.kind != StageKind::Tracker) {
                    return Err(Error::Refused(publication_refusals::NO_ADAPTER));
                }
                definition.validate_detailed().map_err(Error::Validation)?;
                adapters::validate(definition)
            },
            None => self.validate_definition(definition),
        }
    }
    pub(in crate::workflow_runtime) fn select_item_configuration(&mut self, workspace: &str, item_id: &str, item: &Item) -> Result<()> {
        // The run's machine limits move with it onto each new publication, as its definition does (ov-1662).
        self.machine = item.definition.machine.clone();
        if !self.service_mode { return Ok(()); }
        self.coding = self.item_configuration(workspace, item_id, item)?;
        self.resource = item.resource.clone();
        self.base = self.coding.as_ref().map_or_else(|| "0".repeat(40), |c| c.base.clone());
        Ok(())
    }
    pub(in crate::workflow_runtime) fn item_configuration(&self, workspace: &str, item_id: &str, item: &Item) -> Result<Option<CodingConfig>> {
        if !self.service_mode { return Ok(self.coding.clone()); }
        // Every admitted effect and receipt keeps its original binding. Resolve
        // the item's bundle here, even when the workspace has since published another.
        let bundle = self.store.workflow_bundle(&item.policy_pin)?.ok_or(Error::Refused("missing item bundle"))?;
        // A group item runs the steps of one of the ticket bundle's groups.
        let expected = match &item.group_of {
            Some(group) => bundle.definition.group_definition(&group.name),
            None => Some(bundle.definition.clone()),
        };
        let group_resource = bundle.adapter.as_ref().and_then(|AdapterConfiguration::Coding(c)| c.landing_resource());
        if expected.as_ref() != Some(&item.definition)
            || (item.resource != Exec::item_resource(workspace, item_id)
                && self.publication_resource(workspace,bundle.adapter.as_ref()) != item.resource
                && !(item.group_of.is_some() && group_resource.as_ref() == Some(&item.resource))) {
            return Err(Error::Refused("item configuration binding changed"));
        }
        // Bundle bytes, workspace/resource and operation pins remain mandatory
        // during recovery; launchable current files and resource locks do not.
        match (&bundle.adapter, &expected) {
            (Some(AdapterConfiguration::Coding(config)), Some(definition)) if item.group_of.is_some() =>
                config.validate_pinned_group(definition)?,
            (Some(AdapterConfiguration::Coding(config)), _) => config.validate_pinned_definition(&bundle.definition)?,
            (None, _) => self.validate_publication(&bundle.definition, None)?,
        }
        Ok(bundle.adapter.map(|AdapterConfiguration::Coding(config)| config))
    }
    /// The runs with a step in flight: what they run keeps the definition it started with.
    fn busy_runs(&self, state: &State) -> Result<BTreeSet<String>> {
        let unsettled = self.store.workflow_outbox(&state.workspace)?.into_iter()
            .filter(|effect| effect.active && matches!(effect.dispatch_state.as_str(), "admitted" | "uncertain"))
            .map(|effect| effect.effect.item);
        Ok(unsettled.chain(state.items.iter().filter(|(_, i)| i.deciding.is_some()).map(|(id, _)| id.clone())).collect())
    }
    /// Why `item` can't go on under `current` from where it is, judged against the bundle it runs on.
    fn restart_reason(&self, state: &State, current: &Configuration, item: &Item, busy: bool,
        bundles: &mut BTreeMap<String, Vec<Configuration>>) -> Result<Option<String>> {
        let earlier = match bundles.entry(item.policy_pin.clone()) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                let previous = self.store.workflow_bundle(&item.policy_pin)?;
                let root = self.root.parent();
                // An app update moves the engine's own hook files, and `runner move` publishes the same workflow at
                // new paths (ov-1700). Neither is a change to a step.
                let engine = previous.as_ref().zip(root).and_then(|(p, root)| crate::workflow_starter::engine_repinned(root, p));
                let moved = previous.as_ref().zip(root).and_then(|(p, root)|
                    crate::runner_move::moved_publication(&self.store, root, &state.workspace, &current.pin, p));
                entry.insert([previous, engine, moved].into_iter().flatten().collect())
            }
        };
        let mut reason = None;
        for previous in earlier.iter() {
            match restart_reason(previous, current, item, busy) {
                None => return Ok(None),
                Some(why) => { reason.get_or_insert(why); }
            }
        }
        Ok(Some(reason.unwrap_or_else(|| "The workflow this run was on isn't on record.".into())))
    }
    /// What becomes of each run that isn't on `current`: `None` carries on from where it is, `Some` starts over, and
    /// says why. Each is judged against its own retained bundle, as runs may span several publications.
    fn publication_plan(&self, state: &State, current: &Configuration, busy: &BTreeSet<String>)
        -> Result<BTreeMap<String, Option<String>>> {
        let mut bundles = BTreeMap::new();
        let mut plan = BTreeMap::new();
        for (id, item) in &state.items {
            if item.policy_pin == current.pin || item.definition.is_ticket()
                || matches!(item.phase, Phase::Done | Phase::Failed | Phase::Cancelled | Phase::Cancelling | Phase::Uncertain | Phase::Held) {
                continue;
            }
            let reason = self.restart_reason(state, current, item, busy.contains(id), &mut bundles)?;
            // A group that has pushed must finish accounting for that push.
            if reason.is_some() && item.group_of.is_some() && item.pushed.is_some() { continue; }
            plan.insert(id.clone(), reason);
        }
        for (id, item) in &state.items {
            let Some(group) = &item.grouped_in else { continue };
            let restarts = plan.get(id).is_some_and(Option::is_some);
            match plan.get(group) {
                // A ticket can't leave for its first step while its group holds its commits, so the group lets go.
                Some(None) if restarts => {
                    plan.insert(group.clone(), Some(format!("Ticket {id} in this landing group starts over.")));
                }
                None if state.items[group].policy_pin != current.pin || restarts => {
                    // A group still accounting for its landing keeps its tickets until it settles.
                    plan.remove(id);
                }
                _ => {}
            }
        }
        Ok(plan)
    }
    /// Remember, for each run whose step is in flight, that this publication changed that step, and forget it where a
    /// later publication put the step back. The step's end moves the run on, so only now can the engine tell.
    fn note_changed_steps(&self, state: &State, current: &Configuration, busy: &BTreeSet<String>, now_ms: i64) -> Result<()> {
        let mut bundles = BTreeMap::new();
        let mut steps = BTreeMap::new();
        for (id, item) in state.items.iter().filter(|(_, i)| !i.definition.is_ticket() && !settled(i)) {
            let running = busy.contains(id) || item.phase == Phase::Uncertain;
            if item.changed_step.is_none() && (!running || item.policy_pin == current.pin) { continue; }
            let changed = item.policy_pin != current.pin && item.pushed.is_none()
                && self.restart_reason(state, current, item, running, &mut bundles)?.is_some();
            let step = if !changed { None } else if running { item.definition.stages.get(item.stage).map(|s| s.id.clone()) }
                else { item.changed_step.clone() };
            if step != item.changed_step { steps.insert(id.clone(), step); }
        }
        if steps.is_empty() { return Ok(()); }
        let receipt = self.internal(&state.workspace, Command::NoteChangedSteps { steps }, Grant::Controller, now_ms)?;
        if let Err(refusal) = receipt.result { tracing::warn!(workspace = %state.workspace, ?refusal, "could not note the steps a publication changed"); }
        Ok(())
    }

    /// The tickets this publication would start over, each with why.
    pub(in crate::workflow_runtime) fn publication_preview(&self, workspace: &str, principal: &str,
        action: &farcooler_protocol::workflow_commands::Action) -> Result<BTreeMap<String, String>> {
        use farcooler_protocol::workflow_commands::Action;
        let Action::Publish { mutation, expected_pin, definition, adapter, notifications, .. } = action
            else { return Err(Error::Refused("publication preview requires Publish")); };
        let payload = serde_json::to_string(&(principal, action))?;
        if self.store.workflow_wire_receipt(workspace, &format!("wire:{principal}:{}", mutation.id), &payload)?.is_some() {
            return Ok(BTreeMap::new());
        }
        let current = self.store.workflow_configuration(workspace)?;
        let state = self.state(workspace)?.unwrap_or_else(|| State::empty(workspace.into(), 1));
        if let Some(why) = publication_refusals::out_of_date(&state, mutation, current.as_ref().map(|c| c.pin.as_str()), expected_pin.as_deref()) {
            return Err(Error::Domain(farcooler_core::DomainError::refused(why)));
        }
        let proposed = Configuration {
            pin: notification_configuration_pin(definition, adapter.as_deref(), notifications.as_ref()),
            definition: definition.clone(), adapter: adapter.as_deref().cloned(), notifications: notifications.clone(),
        };
        Ok(self.publication_plan(&state, &proposed, &self.busy_runs(&state)?)?.into_iter()
            .filter(|(id, _)| state.items[id].group_of.is_none())
            .filter_map(|(id, why)| Some((id, why?))).collect())
    }

    pub(in crate::workflow_runtime) fn adopt_publication(&self, workspace: &str, now_ms: i64) -> Result<bool> {
        if !self.service_mode { return Ok(false); }
        let Some(current) = self.store.workflow_configuration(workspace)? else { return Ok(false) };
        let Some(state) = self.state_shared(workspace)? else { return Ok(false) };
        let waits = |i: &Item| !settled(i) && !i.definition.is_ticket() && (i.changed_step.is_some() || i.policy_pin != current.pin);
        if !state.items.values().any(waits) {
            self.places().moving.retain(|(board, _), _| board != workspace);
            return Ok(false);
        }
        let busy = self.busy_runs(&state)?;
        self.note_changed_steps(&state, &current, &busy, now_ms)?;
        let mut items = self.publication_plan(&state, &current, &busy)?;
        if items.is_empty() {
            self.places().moving.retain(|(board, _), _| board != workspace);
            return Ok(false);
        }
        // Each run moves as soon as its own step is quiet. Holding every restart until the last busy run ended
        // stopped all work for 85 minutes on Nov 29 while two builds ran (ov-1552); a run that waits to move
        // starts nothing, so the hold reached every ticket. Only a landing group that lets its tickets go moves with
        // them, because the engine releases the tickets in the same step that cancels their group.
        let mut held: BTreeMap<String, String> = BTreeMap::new();
        for (id, why) in &items {
            if !busy.contains(id) { continue; }
            let item = &state.items[id];
            held.insert(id.clone(), match why {
                Some(why) => format!("This run starts over on the newly published workflow when its current step ends. {why}"),
                None => "This run moves onto the newly published workflow when its current step ends.".into(),
            });
            let Some(group) = item.grouped_in.as_ref().or(item.group_of.is_some().then_some(id)) else { continue };
            let members = state.items.get(group).map(|g| &g.members[..]).unwrap_or_default();
            if !members.iter().any(|m| items.get(&m.item).is_some_and(Option::is_some)) { continue; }
            let together = format!("This run moves onto the newly published workflow with its landing group, \
                once {id} finishes its current step.");
            for id in std::iter::once(group).chain(members.iter().map(|m| &m.item)) {
                held.entry(id.clone()).or_insert_with(|| together.clone());
            }
        }
        items.retain(|id, _| !held.contains_key(id));
        let mut refused = None;
        let moved = !items.is_empty() && {
            let restarted = items.values().flatten().count();
            let count = items.len();
            let receipt = self.internal(workspace, Command::AdoptPublication {
                definition: current.definition, policy_pin: current.pin,
                items: items.iter().map(|(id, why)| (id.clone(), why.is_some())).collect(),
                why: items.iter().filter_map(|(id, why)| Some((id.clone(), why.clone()?))).collect(),
            }, Grant::Controller, now_ms)?;
            match receipt.result {
                Ok(_) => {
                    for (id, why) in &items {
                        if let Some(why) = why { tracing::info!(%workspace, item = %id, %why, "a publication restarted this run"); }
                    }
                    tracing::info!(%workspace, moved = count, restarted, waiting = held.len(),
                        "runs moved onto the published workflow");
                    true
                }
                Err(refusal) => {
                    let why = match &refusal {
                        Refusal::Held(sentence) => sentence.clone(),
                        Refusal::Resource => "Another board holds what this run works on.".into(),
                        Refusal::Stale => "The workflow was published again while it moved.".into(),
                        Refusal::Phase => "A run changed step while it moved.".into(),
                        _ => "The engine refused the move.".into(),
                    };
                    let reason = format!("This run can't move onto the newly published workflow yet. {why} \
                        The runner tries again every second.");
                    // Said once per refusal, not once per retry.
                    let first = items.keys().next().map(|id| (workspace.to_owned(), id.clone()));
                    if first.and_then(|key| self.places().moving.get(&key).cloned()).as_ref() != Some(&reason) {
                        tracing::warn!(%workspace, ?refusal, items = ?items.keys().collect::<Vec<_>>(),
                            "the engine refused to move runs onto the published workflow");
                    }
                    refused = Some(reason);
                    false
                }
            }
        };
        let mut places = self.places();
        places.moving.retain(|(board, _), _| board != workspace);
        let refused = refused.iter().flat_map(|reason| items.keys().map(move |id| (id.clone(), reason.clone())));
        for (id, reason) in held.into_iter().chain(refused) {
            places.moving.insert((workspace.to_owned(), id), reason);
        }
        Ok(moved)
    }

    pub(in crate::workflow_runtime) fn validate_item_launch(&mut self, workspace: &str, item: &Item) -> Result<()> {
        if !self.service_mode { return Ok(()); }
        if let Some(config) = &self.coding { self.validate_workspace_repository(workspace, config)?; }
        if let Some(config) = &self.coding { use super::coding::PinnedDefinition;
            if item.group_of.is_some() { config.validate()?; config.validate_pinned_group(&item.definition)?; } else { self.validate_definition(&item.definition)?; } }
        else { self.validate_definition(&item.definition)?; }
        self.validate_native_host()?;
        if let Some(config) = &self.coding {
            let mut paths = vec![config.repository.join(".git/farcooler-workflow.lock")];
            // A network remote can't be locked from here; its push leases instead (ov-1026).
            if let Some(landing) = config.landing.as_ref().filter(|l| super::coding::landing_url(l).is_none()) {
                paths.push(landing.repository.join("farcooler-workflow.lock"));
            }
            for path in paths {
                if self.configuration_locks.contains_key(&path) { continue; }
                let file = OpenOptions::new().read(true).write(true).create(true).truncate(false)
                    .mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&path)?;
                if !file.metadata()?.is_file() || file.metadata()?.nlink() != 1 { return Err(Error::Refused("aliased configuration lock")); }
                rustix::fs::flock(&file, rustix::fs::FlockOperation::NonBlockingLockExclusive)
                    .map_err(|_| Error::Refused("configured resource already owned"))?;
                self.configuration_locks.insert(path,file);
            }
        }
        self.validate_native_host()
    }
}

#[cfg(test)]
#[path = "publication_moves_tests.rs"]
mod publication_moves_tests;
#[cfg(test)]
#[path = "publication_classes_tests.rs"]
mod publication_classes_tests;
