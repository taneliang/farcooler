//! What a sweep starts: publications and holds brought up to date, then each ready effect admitted and
//! launched, or an admitted one recovered.
use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;
use farcooler_store::workflow_effects::EffectClaim;
use farcooler_workflow::*;
use uuid::Uuid;
use super::{Binding, Error, Placed, Pool, Result, Running, Runtime, Slot, effect_slot, execution, execution::order_by_class, machine_limits, places};

impl Runtime {
    pub(in crate::workflow_runtime) fn admit_effect(&self, claim: &EffectClaim, now_ms: i64) -> Result<bool> {
        Ok(if self.service_mode { self.store.workflow_admit_published_effect(claim, now_ms)? }
            else { self.store.workflow_admit_effect(claim, now_ms)? })
    }
    fn advance_blocked(&mut self, workspaces: &[String], now_ms: i64) -> Result<()> {
        let mut occupancy = Vec::new();
        let mut priority_landing = None;
        let mut held_targets_possible = false;
        let mut blocked_boards = Vec::new();
        // Steps whose wait after a provider outage is over (ov-1686): each asks for one advance.
        let mut outages_over = Vec::new();
        for workspace in workspaces {
            if let Some(state) = self.state_shared(workspace)? {
                let waiting_landing = state.items.values().any(|i| i.group_of.is_some()
                    && matches!(i.phase, Phase::Blocked | Phase::WaitingApproval));
                if waiting_landing || state.items.values().any(|i| i.phase == Phase::Blocked) {
                    blocked_boards.push(workspace);
                }
                held_targets_possible |= waiting_landing;
                if let Some((id, group)) = state.waiting_red_main_landing() {
                    priority_landing = Some((workspace.clone(), id.to_owned(), group.resource.clone()));
                }
                outages_over.extend(state.items.iter().filter(|(_, i)| i.outage_wait().is_some_and(|o| o.over(now_ms)))
                    .map(|(id, item)| (workspace.clone(), id.clone(), item.fence)));
                for (id, item) in state.items.iter().filter(|(_, i)| owns_resource(i)) {
                    occupancy.push((workspace.clone(), id.clone(), item.resource.clone(), item.run.clone()));
                }
            }
        }
        let holds = if held_targets_possible { self.store.workflow_landing_holds()? } else { Default::default() };
        let fingerprint = digest(&(occupancy, priority_landing, holds, outages_over));
        let released_or_recovered = self.last_occupancy.as_ref() != Some(&fingerprint);
        self.last_occupancy = Some(fingerprint);
        if released_or_recovered {
            for workspace in blocked_boards {
                // Store stamps actual cross-workspace occupancy in the same transaction.
                self.internal(workspace, Command::Advance, Grant::Controller, now_ms)?;
            }
        }
        Ok(())
    }
    #[allow(clippy::too_many_arguments)] // The waiting and held notes are outputs of the same sweep.
    pub(in crate::workflow_runtime) async fn launch_ready_noting(&mut self, workspaces: &[String], now_ms: i64, running: &mut Vec<Running>,
        futures: &mut Vec<Slot>, count: &mut usize, waiting: &mut Vec<Placed>,
        held: &mut BTreeMap<(String, String), (i64, String)>) -> Result<()>
    {
        for workspace in workspaces {
            if self.adopt_publication(workspace, now_ms)? { *count += 1; }
            self.refresh_groups(workspace, now_ms)?;
        }
        // A green verdict can release a group while older CI jobs keep the sweep open.
        self.advance_blocked(workspaces, now_ms)?;
        // Passive waiting branches used to ask the remote on every dispatch
        // turn. An explicit Queue still verifies the current head immediately.
        let at = tokio::time::Instant::now();
        let ready_queues = if !self.continuous || self.next_join_refresh.is_none_or(|due| at >= due) {
            self.next_join_refresh = Some(at + Duration::from_secs(30));
            // A rebuilt candidate waiting on a person who passed the work before it is compared first (ov-1687).
            self.check_pass_carries(workspaces, now_ms).await?;
            self.check_auto_queues(workspaces, now_ms).await?
        } else {
            BTreeSet::new()
        };
        self.schedule_ready(workspaces, now_ms, &ready_queues)?;
        // Build slots are the workflow's when it sets them, the fewest any workspace asks for (ov-1662). Once none
        // does, the runner's own places come back.
        {
            let slots = machine_limits::build_slots(&self.store, workspaces);
            let mut places = self.places();
            match slots {
                Some(n) => { places.agent = n; places.slots_from_workflow = true; }
                None if places.slots_from_workflow => { places.agent = places.runner_agent; places.slots_from_workflow = false; }
                None => {}
            }
        }
        let clock = self.stamps(now_ms);
        // Every board's steps share the slots, so all of them are read before any is started (ov-1914).
        let mut boards = Vec::new();
        for workspace in workspaces {
            let published = if self.service_mode { self.store.workflow_configuration(workspace)? } else { None };
            boards.push((workspace, published, self.store.workflow_dispatch_effects(workspace, &[])?, BTreeSet::new()));
        }
        let contested = boards.iter().flat_map(|board| &board.2).filter(|stored| stored.can_wait_for_slot()).take(2).count() == 2;
        let mut queue = Vec::new();
        for (at, (workspace, _, effects, _)) in boards.iter_mut().enumerate() {
            let mut places = vec![None; effects.len()];
            if contested && effects.iter().any(|stored| stored.can_wait_for_slot()) {
                let state = self.state_shared(workspace)?.ok_or(Error::Refused("missing state"))?;
                self.order_effects(&state, effects)?;
                places = self.slot_places(&state, effects)?;
            }
            queue.extend(std::mem::take(effects).into_iter().zip(places).map(|(stored, place)| (at, place, stored)));
        }
        order_by_class(&mut queue, |entry| entry.1);
        // Places kept this sweep for steps an update interrupted that cannot start yet: no waiting step takes them (ov-1955).
        let mut kept: Vec<Pool> = Vec::new();
        for (at, place, stored) in queue {
            let (workspace, published, _, uncertain) = &mut boards[at];
            let workspace: &String = workspace;
            if self.shutdown.as_ref().is_some_and(|s| *s.borrow()) { return Ok(()); }
            let effect = stored.effect;
            if stored.dispatch_state == "uncertain" { uncertain.insert(effect.id.clone()); }
            if running.iter().any(|j| j.effect.id == effect.id && &j.workspace == workspace) { continue; }
            // Back off an inconclusive recovery or a hold still draining detached processes.
            if matches!(stored.dispatch_state.as_str(), "admitted" | "uncertain")
                && self.recovery.waiting(workspace, &effect.id, now_ms) {
                uncertain.insert(effect.id.clone());
                continue;
            }
            let state = self.state_shared(workspace)?.ok_or(Error::Refused("missing state"))?;
            // A finished item has left live state and has nothing left to run.
            let Some(item) = state.items.get(&effect.item) else { continue };
            if item.pending.as_ref() != Some(&effect.id) { continue; }
            // Resource holds retry at most once a minute, including after a restart.
            if item.phase == Phase::Running && item.failure.as_deref().is_some_and(|reason| reason.starts_with("resource hold:"))
                && matches!(effect.kind, EffectKind::Execute(StageKind::Run | StageKind::Build | StageKind::Check))
                && now_ms < effect.created_ms.saturating_add(60_000) { continue; }
            let selected = self.select_item_configuration(workspace, &effect.item, item);
            if matches!(stored.dispatch_state.as_str(), "admitted" | "uncertain") {
                let tree = self.effect_tree(workspace, &effect);
                let Ok(tree) = self.tree_lock(&tree).try_read_owned() else { continue };
                let resolving = stored.dispatch_state == "uncertain";
                let auto = resolving && item.phase == Phase::Uncertain
                    && matches!(effect.kind, EffectKind::Execute(StageKind::Provision | StageKind::Build | StageKind::Push))
                    && self.recovery.automatic_due(workspace, &effect.id, now_ms);
                if let Err(error) = selected {
                    if stored.dispatch_state != "uncertain" {
                        tracing::warn!(effect = %effect.id, %error, "retained configuration unavailable; ownership remains uncertain");
                        if self.observe(workspace, &effect, Outcome::Uncertain, false, clock())? {
                            *count += 1;
                            uncertain.insert(effect.id.clone());
                            self.recovery.unsettled(workspace, &effect.id, None, now_ms);
                        }
                    } else {
                        let finding = format!("retained configuration unavailable: {error}");
                        if auto && self.say_uncertain(workspace, &effect, item, &finding, clock())? { *count += 1; }
                        self.recovery.unsettled(workspace, &effect.id, Some(finding), now_ms);
                    }
                    continue;
                }
                self.recovery.looking();
                let binding: Result<Binding> = (|| Ok(Binding::new(workspace, &effect, stored.resource_generation
                    .ok_or(Error::Refused("admitted effect lacks generation"))?, item.iteration, &self.item_base(workspace, &effect)?)))();
                let binding = match binding {
                    Ok(binding) => binding,
                    Err(error) => {
                        let finding = format!("could not bind the effect: {error}");
                        if auto && self.say_uncertain(workspace, &effect, item, &finding, clock())? { *count += 1; }
                        self.recovery.unsettled(workspace, &effect.id, Some(finding), now_ms);
                        if !resolving && self.observe(workspace, &effect, Outcome::Uncertain, false, clock())? {
                            *count += 1;
                            uncertain.insert(effect.id.clone());
                        }
                        continue;
                    }
                };
                // A Land whose push the remote took is settled by reading it again, off this loop too (ov-2329).
                let auto = auto || resolving && item.phase == Phase::Uncertain && matches!(effect.kind, EffectKind::Execute(StageKind::Land))
                    && self.recovery.automatic_due(workspace, &effect.id, now_ms) && self.land_reported(&binding);
                if auto && self.coding.is_some() {
                    let exec = self.exec.clone();
                    let (cancel, _) = tokio::sync::watch::channel(false);
                    let probe = binding.clone();
                    self.activities.lock().unwrap().insert((workspace.clone(), effect.id.clone()), Default::default());
                    futures.push(effect_slot(async move {
                        match exec.reconcile_coding(&probe).await {
                            Ok(outcome) if outcome != Outcome::Uncertain => Ok(outcome),
                            Err(error @ Error::NativeLeftovers(_)) => Err(error),
                            _ => exec.auto_settle(&probe).await,
                        }
                    }));
                    running.push(Running { workspace: workspace.clone(), effect, binding, cancel,
                        pool: None, _tree: tree, _landing: None, reconciling: true });
                    continue;
                }
                let recovered = async {
                    if matches!(effect.kind, EffectKind::Decide { .. }) {
                        self.recover_hook(&binding, now_ms).map(Some)
                    } else if self.coding.is_some() {
                        self.reconcile_coding(&binding).await.map(Some)
                    } else {
                        self.read_journal(&binding).map(|journal| journal.map(|j| j.outcome))
                    }
                }.await;
                let (outcome, why) = match recovered {
                    Ok(outcome) => (outcome.unwrap_or(Outcome::Uncertain), None),
                    Err(Error::NativeLeftovers(reason)) => {
                        uncertain.insert(effect.id.clone());
                        self.recovery.wait_for_leftovers(workspace, &effect, reason, now_ms);
                        continue;
                    }
                    Err(error) => (Outcome::Uncertain, Some(error.to_string())),
                };
                if outcome == Outcome::Uncertain {
                    uncertain.insert(effect.id.clone());
                    self.recovery.unsettled(workspace, &effect.id, why, now_ms);
                    if resolving { continue; }
                } else {
                    self.recovery.settled(workspace, &effect.id);
                }
                if self.observe(workspace, &effect, outcome, resolving, clock())? {
                    *count += 1;
                    if resolving && item.failure.is_some() { crate::engine_stuck::announce(); }
                    // An interrupted step resumed by this recovery starts next sweep; its place is kept until then.
                    if let Some(after) = self.state_shared(workspace)?.and_then(|s| s.items.get(&effect.item).cloned())
                        && after.resumed && let Some(pool) = Pool::of(&effect, &after) { kept.push(pool); }
                }
                continue;
            }
            if item.deciding.is_none() && !matches!(item.phase, Phase::Running | Phase::WaitingSlot | Phase::Cancelling) { continue; }
            // A stop waits for the effect it stops to end; they must not touch one pane at once.
            if let EffectKind::Stop { operation } = &effect.kind {
                if running.iter().any(|j| &j.effect.id == operation && &j.workspace == workspace) { continue; }
            }
            // Only admitted operations and post-push group accounting may
            // continue on the previous publication while a migration waits. Such a step is
            // not in any pool's line: `workflow get` says why it waits (ov-1552).
            if places::waits_to_move(&effect, item, published.as_ref().map(|c| c.pin.as_str())) { continue; }
            // A stop and a wait take no place; everything else waits for a free place in its own pool, so a
            // landing group or a provision never waits behind a build (ov-1198).
            let pool = Pool::of(&effect, item);
            // The red-main fix takes even a place kept for an interrupted step (ov-2070).
            let marked = state.red_main_fix.as_deref() == Some(effect.item.as_str());
            let kept_before = if marked { 0 } else { kept.iter().filter(|k| Some(**k) == pool).count() };
            if let Some(pool) = pool
                && running.iter().filter(|j| j.pool == Some(pool)).count() + kept_before
                    >= self.places().cap(pool)
            {
                let mut placed = Placed::new(workspace, &effect, pool);
                placed.class = place.map(|(_, class)| class).unwrap_or_default();
                waiting.push(placed);
                continue;
            }
            let mut hold = |why: &str| { held.insert((workspace.clone(), effect.item.clone()), (effect.created_ms, why.into())); };
            // A resumed step or the red-main fix held back below keeps its place, so a waiting step cannot take it
            // meanwhile (ov-1955, ov-2070).
            let keeps_place = (item.resumed || marked) && pool.is_some();
            if self.restart_pacing.delayed(workspace, &effect) {
                if keeps_place { kept.extend(pool); }
                hold(places::PACED_RESTART);
                if let Some(pool) = pool {
                    let mut placed = Placed::new(workspace, &effect, pool);
                    placed.hold = Some(places::PACED_RESTART.into());
                    waiting.push(placed);
                }
                continue;
            }
            let tree = self.effect_tree(workspace, &effect);
            let Ok(tree) = self.tree_lock(&tree).try_read_owned() else {
                if keeps_place { kept.extend(pool); }
                hold(places::TREE_BUSY);
                continue
            };
            let landing = match &effect.kind {
                EffectKind::Execute(StageKind::Land | StageKind::Push | StageKind::PushCandidate | StageKind::PushBranch) => true,
                EffectKind::Execute(StageKind::Run | StageKind::Check | StageKind::Review(Reviewer::Agent | Reviewer::Dispatch)) =>
                    item.group_of.is_some(),
                _ => false,
            };
            let landing = if landing {
                let home = if self.service_mode { self.root.parent().unwrap_or(&self.root) } else { &self.root };
                let Some(lock) = crate::landing_update::try_landing(home)? else { hold(places::LANDING_BUSY); continue };
                Some(lock)
            } else { None };
            let Some(claim) = self.store.workflow_claim_effect(workspace, &effect.id,
                &format!("runtime:{}", self.instance), state.revision, state.epoch,
                clock(), clock().saturating_add(30_000))? else {
                if let Some(deadline) = stored.lease_until.filter(|t| *t > clock()) {
                    self.next_lease = Some(self.next_lease.map_or(deadline, |t| t.min(deadline)));
                }
                continue;
            };
            // Stop uses retained evidence and never needs current launch files
            // or a new repository lock. A fresh launch still validates all of them.
            let prepared = async {
                selected?;
                if matches!(effect.kind, EffectKind::Decide { .. }) { return self.item_base(workspace, &effect); }
                if matches!(effect.kind, EffectKind::Stop { .. }) {
                    return self.item_base(workspace, &effect);
                }
                self.validate_item_launch(workspace, item)?;
                let base = self.pin_base(workspace, &effect).await?;
                if self.coding.is_some() {
                    self.prepare_provision_lock(&effect)?;
                    self.prepare_push_lock(&effect)?;
                }
                Ok(base)
            }.await;
            let base = match prepared {
                Ok(base) => base,
                Err(error) => {
                    tracing::warn!(effect = %effect.id, %error, "workflow item refused before external execution");
                    // No external operation was invoked. Persist the refusal
                    // through the normal admission/observation fence, so Get
                    // exposes Failed rather than silently abandoning the item.
                    if self.admit_effect(&claim, clock())? {
                        // A refusal that is a sentence (an unreadable landing remote, ov-1059) stays on the run.
                        let outcome = if matches!(effect.kind, EffectKind::Stop { .. }) {
                            Outcome::Uncertain
                        } else if let Some(reason) = error.reason() {
                            Outcome::SafeFailureBecause(reason)
                        } else { Outcome::SafeFailure };
                        if self.observe(workspace, &effect, outcome, false, clock())? { *count += 1; }
                    }
                    continue;
                }
            };
            if !self.admit_effect(&claim, clock())? { continue; }
            let per_minute = self.places().cap(Pool::Agent);
            self.restart_pacing.started(workspace, &effect, per_minute);
            let activity = std::sync::Arc::new(execution::Activity::default());
            self.activities.lock().unwrap().insert((workspace.clone(), effect.id.clone()), activity.clone());
            if item.start_wait().is_some() {
                crate::engine_stuck::announce_change(Uuid::parse_str(workspace).ok());
            }
            let binding = Binding::new(workspace, &effect, claim.resource_generation, item.iteration, &base);
            // Any I/O failure beyond admission is ambiguous, not a retry permission.
            let (cancel, cancelled) = tokio::sync::watch::channel(false);
            // This effect runs on its own copy of the item's configuration, so the next
            // item's selection cannot change what it sees.
            let mut exec = self.exec.clone();
            exec.launched = Some((clock(), exec.clock.now()));
            let (run_workspace, run_binding) = (workspace.clone(), binding.clone());
            let wait_clock = exec.clock.clone();
            futures.push(effect_slot(execution::WAIT_CLOCK.scope(wait_clock, execution::ACTIVITY.scope(activity.clone(), async move {
                // Internal adapters own an async session; native agents and configured commands
                // publish presence only after the real PTY or child exists.
                let process = exec.coding.is_some() && matches!(run_binding.effect.kind,
                    EffectKind::Execute(StageKind::Build | StageKind::Check | StageKind::Run | StageKind::Review(Reviewer::Agent | Reviewer::Dispatch)));
                if !process { activity.session.store(true, std::sync::atomic::Ordering::SeqCst); }
                if matches!(run_binding.effect.kind, EffectKind::Decide { .. }) { exec.execute_hook(&run_binding, Some(cancelled)).await }
                else if exec.coding.is_some() { exec.execute_coding(&run_workspace, &run_binding, cancelled).await }
                else { exec.execute(&run_workspace, &run_binding).await }
            }))));
            running.push(Running { workspace: workspace.clone(), effect, binding, cancel, pool, _tree: tree, _landing: landing, reconciling: false });
        }
        for (workspace, _, _, uncertain) in &boards {
            self.recovery.keep_only(workspace, uncertain);
        }
        Ok(())
    }
}
