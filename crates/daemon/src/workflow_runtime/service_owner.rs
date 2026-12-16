//! Ordinary daemon ownership and immutable per-item adapter resolution.
use super::*;
use super::coding::PinnedDefinition;
use farcooler_protocol::workflow_config::AdapterConfiguration;
use farcooler_store::workflow_publication::{Configuration, notification_configuration_pin, runs_the_same};

fn carries_progress(previous: &Configuration, current: &Configuration) -> bool {
    if previous.notifications != current.notifications { return false; }
    let mut definition = previous.definition.clone();
    match (&previous.adapter, &current.adapter) {
        (old, new) if old == new => {}
        // The build seed only warms the cache a builder starts from, after a landing; it changes nothing a run's
        // steps do. Turning it on must not restart every run in flight (ov-1552). Steps name their configuration
        // by its digest, so that digest moves with the seed.
        (Some(AdapterConfiguration::Coding(old)), Some(AdapterConfiguration::Coding(new))) => {
            let mut seeded = old.clone();
            seeded.dependency_seed = new.dependency_seed.clone();
            if &seeded != new { return false; }
            let (from, to) = (old.pin(), new.pin());
            let steps = definition.stages.iter_mut()
                .chain(definition.groups.values_mut().flat_map(|group| group.steps.iter_mut()));
            for argument in steps.flat_map(|step| step.operation.arguments.iter_mut()) {
                if *argument == from { argument.clone_from(&to); }
            }
        }
        _ => return false,
    }
    definition.start_policy = current.definition.start_policy.clone();
    definition.limits = current.definition.limits.clone();
    definition.send_backs = current.definition.send_backs;
    definition.max_reworks = current.definition.max_reworks;
    for (old, new) in definition.stages.iter_mut().zip(&current.definition.stages) {
        old.limit = new.limit;
        old.max_attempts = new.max_attempts;
    }
    for (name, old) in &mut definition.groups {
        if let Some(new) = current.definition.groups.get(name) {
            old.limit = new.limit;
            for (old, new) in old.steps.iter_mut().zip(&new.steps) {
                old.limit = new.limit;
                old.max_attempts = new.max_attempts;
            }
        }
    }
    // A model change must not activate another agent's commands or hooks in a
    // run that already passed approval. Publication admission is separate.
    let models_changed = definition.models != current.definition.models;
    definition.models = current.definition.models.clone();
    definition == current.definition
        && (!models_changed || runs_the_same(Some(previous), &current.definition, current.adapter.as_ref()))
}

/// The base a publication names is where its tickets start, so it has to be a commit the landing refs
/// still contain: the same commit or an older one. A landing since the base was set moves the refs on,
/// and the group's fold re-bases onto the target's head, so a moved target must not refuse a publication.
pub(super) async fn publication_base_current(config: &CodingConfig) -> Result<()> {
    adapters::git(&config.repository, &["cat-file", "-e", &format!("{}^{{commit}}", config.base)]).await?;
    adapters::git(&config.repository, &["rev-parse", &config.landing_ref]).await?;
    let is_ancestor = crate::git::git(&config.repository, &["merge-base", "--is-ancestor", &config.base, &config.landing_ref]).await
        .map_err(|_| Error::Refused("git invocation failed"))?.ok;
    if !is_ancestor {
        return Err(Error::Refused("publication landing ref differs from selected base"));
    }
    // A network remote is not read here: publishing makes no network call. The group's first step fetches the
    // target's head and folds onto it, and the push leases against exactly what it saw (ov-1026).
    if let Some(landing) = config.landing.as_ref().filter(|l| super::coding::landing_url(l).is_none()) {
        adapters::git(&landing.repository, &["rev-parse", &landing.target]).await?;
        let ancestor = crate::git::git(&landing.repository, &["merge-base", "--is-ancestor", &config.base, &landing.target]).await
            .map_err(|_| Error::Refused("git invocation failed"))?;
        if !ancestor.ok { return Err(Error::Refused("publication remote ref differs from selected base")); }
    }
    Ok(())
}

impl Runtime {
    pub(super) async fn validate_wire_publication(&self, workspace: &str, principal: &str,
        action: &farcooler_protocol::workflow_commands::Action) -> Result<()> {
        use farcooler_protocol::workflow_commands::Action;
        let Action::Publish { mutation, definition, adapter, .. } = action else { return Ok(()) };
        // A configuration read back from `workflow.get` carries the marker in place of each value it hides; published
        // as it is, the marker would become the value (R-111, L11), as `propose` refuses too.
        if let Some(adapter) = adapter
            && crate::workflow_drafts::hides_a_value(adapter)
        {
            return Err(Error::Domain(farcooler_core::error::DomainError::InvalidArgument { what: "adapter" }));
        }
        let payload = serde_json::to_string(&(principal, action))?;
        let id = format!("wire:{principal}:{}", mutation.id);
        // A retry replays its receipt, whatever has changed since.
        if self.store.workflow_wire_receipt(workspace, &id, &payload)?.is_some() { return Ok(()); }
        // A gate names a decider who exists, whatever else the publication carries (ov-1002).
        if crate::workflow_deciders::refuse_unknown(&self.store, definition).is_err() {
            return Err(Error::Refused("a gate names a decider who isn't on this runner"));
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
            .map_err(|_| Error::Refused("publication identity check timed out"))?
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
        let (send,inbox) = mpsc::channel(32);
        let size = machine_limits::this_machine(&root);
        Ok(Self { exec:Exec { yielding:crate::yielding::Yielding::at(&root, Some(store.clone())), activities: Default::default(), places: std::sync::Arc::new(std::sync::Mutex::new(Places::load(&root, machine_limits::runner_slots(&size))?)), machine_size: size, machine: None, root,store,service_mode:true,resource:String::new(),base:"0".repeat(40),coding:None,launched:None, clock: crate::clock::system(), #[cfg(test)] test_clock: None,runner_interrupted:Default::default(),host:None,seeding:Default::default(),tree_locks:Default::default(),
            disk_usage:Default::default(), holds:Default::default(), live_builds:Default::default(), seeds:Default::default(), #[cfg(test)] user_home:None, #[cfg(test)] build_free_bytes:Some(u64::MAX), #[cfg(test)] target_cap_bytes:None, #[cfg(test)] process_headroom:Some(farcooler_core::process_limit::Headroom { used:0, limit:usize::MAX }), #[cfg(test)] seed_clone:None, #[cfg(test)] seed_load:None, #[cfg(test)] scratch_base:None, #[cfg(test)] build_base:None, #[cfg(test)] cleanup_check:None, #[cfg(test)] cleanup_test_probe:None, #[cfg(test)] native_unfinished_waiting: None, #[cfg(test)] boot: None, #[cfg(test)] pane_runner: None, open_file_checks:None },
            notice_wake:None,configuration_locks:Default::default(),shutdown:None,
            instance:Uuid::now_v7(),
            last_occupancy:None,trees_recovered:false,next_join_refresh:None,next_main_check:None,last_main_look:None,cleanup_started:None,cancel_refused:Default::default(),recovery:Default::default(),restart_pacing:Default::default(),scheduling:Default::default(),inbox,send,next_lease:None,next_cleanup:None,orphan_cleanup_retries:Default::default(),next_process_log_prune:None,next_scratch_sweep:None,continuous:false,
            #[cfg(test)] sweeps:0, #[cfg(test)] fail_observe:Default::default(), #[cfg(test)] drained:0,
            _writer:writer,_repository_writer:None,_landing_writer:None })
    }
    fn validate_workspace_repository(&self, workspace: &str, config: &CodingConfig) -> Result<()> {
        if !self.service_mode { return Ok(()); }
        let workspace = Uuid::parse_str(workspace).map_err(|_| Error::Refused("invalid workspace"))?;
        let board = self.store.get_workspace(workspace).map_err(|_| Error::Refused("unknown workspace"))?;
        let repository = self.store.get_repository(board.repository_id).map_err(|_| Error::Refused("unknown repository"))?;
        if Path::new(&repository.canonical_git_dir).canonicalize()? != config.repository.join(".git") {
            return Err(Error::Refused("configuration belongs to another repository"));
        }
        Ok(())
    }
    pub(super) fn publication_resource(&self, workspace: &str, adapter: Option<&AdapterConfiguration>) -> String {
        match adapter {
            Some(AdapterConfiguration::Coding(config)) => digest(&("configured-repository/v1", &config.repository)),
            None if self.service_mode => digest(&("workflow-tracker/v1", workspace)),
            None => self.resource.clone(),
        }
    }
    /// A run that would wait on a member who was removed waits for good, so none starts: the one check an Enqueue
    /// and a Start share (ov-1002 review F2, R1).
    pub(super) fn refuse_removed_decider(&self, definition: &Definition) -> Result<()> {
        if crate::workflow_deciders::names_a_removed_member(&self.store, definition).is_some() {
            return Err(Error::Domain(farcooler_core::error::DomainError::InvalidArgument { what: "decider_removed" }));
        }
        Ok(())
    }
    pub(super) fn validate_publication(&self, definition: &Definition, adapter: Option<&AdapterConfiguration>) -> Result<()> {
        match adapter {
            Some(AdapterConfiguration::Coding(config)) => {
                config.validate_definition(definition)?;
                self.validate_native_configuration(config)
            },
            None if self.service_mode => {
                if definition.stages.iter().any(|s| s.kind != StageKind::Tracker) {
                    return Err(Error::Refused("coding definition requires versioned configuration"));
                }
                adapters::validate(definition)
            },
            None => self.validate_definition(definition),
        }
    }
    pub(super) fn select_item_configuration(&mut self, workspace: &str, item_id: &str, item: &Item) -> Result<()> {
        // The run's machine limits move with it onto each new publication, as its definition does (ov-1662).
        self.machine = item.definition.machine.clone();
        if !self.service_mode { return Ok(()); }
        self.coding = self.item_configuration(workspace, item_id, item)?;
        self.resource = item.resource.clone();
        self.base = self.coding.as_ref().map_or_else(|| "0".repeat(40), |c| c.base.clone());
        Ok(())
    }
    pub(super) fn item_configuration(&self, workspace: &str, item_id: &str, item: &Item) -> Result<Option<CodingConfig>> {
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
    /// Plan against each item's retained bundle, including runs spanning multiple publications.
    fn publication_plan(&self, state: &State, current: &Configuration) -> Result<std::collections::BTreeMap<String, bool>> {
        let mut compatible = std::collections::BTreeMap::new();
        let mut plan = std::collections::BTreeMap::new();
        for (id, item) in &state.items {
            if item.policy_pin == current.pin || item.definition.is_ticket()
                || matches!(item.phase, Phase::Done | Phase::Failed | Phase::Cancelled | Phase::Cancelling | Phase::Uncertain | Phase::Held) {
                continue;
            }
            let same = match compatible.entry(&item.policy_pin) {
                std::collections::btree_map::Entry::Occupied(entry) => *entry.get(),
                std::collections::btree_map::Entry::Vacant(entry) => {
                    let previous = self.store.workflow_bundle(&item.policy_pin)?;
                    *entry.insert(previous.is_some_and(|previous| {
                        carries_progress(&previous, current)
                            || self.root.parent().and_then(|root| crate::workflow_starter::engine_repinned(root, &previous))
                                .is_some_and(|engine| carries_progress(&engine, current))
                            // `runner move` publishes the same workflow at new paths (ov-1700).
                            || self.root.parent().and_then(|root| crate::runner_move::moved_publication(
                                &self.store, root, &state.workspace, &current.pin, &previous))
                                .is_some_and(|moved| carries_progress(&moved, current))
                    }))
                }
            };
            // A group that has pushed must finish accounting for that push.
            if !same && item.group_of.is_some() && item.pushed.is_some() { continue; }
            plan.insert(id.clone(), !same);
        }
        for (id, item) in &state.items {
            if let Some(group) = &item.grouped_in {
                match plan.get(group) {
                    Some(true) => { plan.insert(id.clone(), true); }
                    None if state.items[group].policy_pin != current.pin || plan.get(id) == Some(&true) => {
                        // A group still accounting for its landing keeps its tickets until it settles.
                        plan.remove(id);
                    }
                    _ => {}
                }
            }
        }
        Ok(plan)
    }

    pub(super) fn publication_preview(&self, workspace: &str, principal: &str,
        action: &farcooler_protocol::workflow_commands::Action) -> Result<usize> {
        use farcooler_protocol::workflow_commands::Action;
        let Action::Publish { mutation, expected_pin, definition, adapter, notifications, .. } = action
            else { return Err(Error::Refused("publication preview requires Publish")); };
        let payload = serde_json::to_string(&(principal, action))?;
        if self.store.workflow_wire_receipt(workspace, &format!("wire:{principal}:{}", mutation.id), &payload)?.is_some() {
            return Ok(0);
        }
        let current = self.store.workflow_configuration(workspace)?;
        let state = self.state(workspace)?.unwrap_or_else(|| State::empty(workspace.into(), 1));
        if state.revision != mutation.revision || state.epoch != mutation.epoch
            || current.as_ref().map(|c| &c.pin) != expected_pin.as_ref() {
            return Err(Error::Refused("publication preview is stale"));
        }
        let proposed = Configuration {
            pin: notification_configuration_pin(definition, adapter.as_deref(), notifications.as_ref()),
            definition: definition.clone(), adapter: adapter.as_deref().cloned(), notifications: notifications.clone(),
        };
        Ok(self.publication_plan(&state, &proposed)?.into_iter()
            .filter(|(id, restart)| *restart && state.items[id].group_of.is_none()).count())
    }

    pub(super) fn adopt_publication(&self, workspace: &str, now_ms: i64) -> Result<bool> {
        if !self.service_mode { return Ok(false); }
        let Some(current) = self.store.workflow_configuration(workspace)? else { return Ok(false) };
        let Some(state) = self.state(workspace)? else { return Ok(false) };
        let mut items = self.publication_plan(&state, &current)?;
        if items.is_empty() {
            self.places().moving.retain(|(board, _), _| board != workspace);
            return Ok(false);
        }
        let unsettled: BTreeSet<_> = self.store.workflow_outbox(workspace)?.into_iter()
            .filter(|effect| effect.active && matches!(effect.dispatch_state.as_str(), "admitted" | "uncertain"))
            .map(|effect| effect.effect.item).collect();
        let busy = |id: &String| unsettled.contains(id) || state.items[id].deciding.is_some();
        // Each run moves as soon as its own step is quiet. Holding every restart until the last busy run ended
        // stopped all work for 85 minutes on Nov 29 while two builds ran (ov-1552); a run that waits to move
        // starts nothing, so the hold reached every ticket. Only a landing group and its tickets move together,
        // because the engine releases the tickets in the same step that cancels their group.
        let mut held: BTreeMap<String, String> = BTreeMap::new();
        for (id, restart) in &items {
            if !busy(id) { continue; }
            let item = &state.items[id];
            held.insert(id.clone(), "This run moves onto the newly published workflow when its current step ends.".into());
            if !*restart { continue; }
            let group = item.grouped_in.as_ref().filter(|group| items.get(*group) == Some(&true))
                .or(item.group_of.is_some().then_some(id));
            if let Some(group) = group {
                let together = format!("This run moves onto the newly published workflow with its landing group, \
                    once {id} finishes its current step.");
                held.entry(group.clone()).or_insert_with(|| together.clone());
                for member in state.items.get(group).into_iter().flat_map(|g| &g.members) {
                    held.entry(member.item.clone()).or_insert_with(|| together.clone());
                }
            }
        }
        items.retain(|id, _| !held.contains_key(id));
        let mut refused = None;
        let moved = !items.is_empty() && {
            let restarted = items.values().filter(|restart| **restart).count();
            let count = items.len();
            let receipt = self.internal(workspace, Command::AdoptPublication {
                definition: current.definition, policy_pin: current.pin, items: items.clone(),
            }, Grant::Controller, now_ms)?;
            match receipt.result {
                Ok(_) => {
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

    pub(super) fn validate_item_launch(&mut self, workspace: &str, item: &Item) -> Result<()> {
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
