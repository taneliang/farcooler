//! Quiescence for a retained native session.
use super::*;
use farcooler_store::process_cleanups::CleanupLeft;

/// A completed build gives detached commands a final chance to shut down.
const DETACHED_GRACE: Duration = Duration::from_secs(8);

impl NativeOwner {
    pub(super) fn processes(&self, table: &crate::foreground::Foreground) -> Result<Vec<i32>> {
        let tty = self.tty.trim_start_matches("/dev/");
        let Some(supervisor) = &self.supervisor else { return Ok(table.under_tty(tty)) };
        let session = i32::try_from(supervisor.pid).ok().filter(|&pid| pid > 1)
            .ok_or(Error::Refused("invalid native supervisor pid"))?;
        let processes = table.under_tty_in_session(tty, session)
            .ok_or(Error::Refused("native process sessions unavailable"))?;
        // A session keeps its ID while any member survives. If the PID was
        // recycled as a new session leader, its start identity has changed.
        let owns_session = || crate::process_reads::DETAILS.read(move || unsafe { libc::getsid(session) } == session)
            .ok_or(Error::Refused("native process session query timed out"));
        if !processes.is_empty() && owns_session()? {
            match crate::effect_runner::Owner::matches_started(supervisor.pid, &supervisor.started) {
                Ok(false) => return Ok(Vec::new()),
                Err(error) if owns_session()? => return Err(Error::Io(error)),
                _ => {}
            }
        }
        Ok(processes)
    }
}

impl Exec {
    pub(super) fn save_native_turn(&self, binding: &Binding, turn: &NativeSettlement) -> Result<()> {
        use std::io::Write;
        let path = self.native_path(binding, "turn");
        let parent = path.parent().ok_or(Error::Refused("missing native turn directory"))?;
        let mut staged = tempfile::NamedTempFile::new_in(parent)?;
        staged.write_all(&serde_json::to_vec(turn)?)?;
        staged.as_file().sync_all()?;
        staged.persist_noclobber(&path).map_err(|error| error.error)?;
        File::open(parent)?.sync_all()?;
        Ok(())
    }

    pub(super) fn saved_native_turn(&self, binding: &Binding) -> Result<Option<NativeSettlement>> {
        let raw = match self.bytes(&self.native_path(binding, "turn")) {
            Ok(raw) => raw,
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let turn: NativeSettlement = serde_json::from_slice(&raw)?;
        turn.completion(binding)?;
        Ok(Some(turn))
    }

    pub(super) fn save_native_settlement(&self, binding: &Binding, mut turn: NativeSettlement) -> Result<Option<bool>> {
        // The last recorded verdict wins once the reviewer is quiescent (ov-1082).
        if self.recorded_verdict(binding)
            && let NativeSettlement::Launched { completed, failure, .. } = &mut turn {
            *completed = Some(true);
            *failure = None;
        }
        let completed = turn.completion(binding)?;
        durable(&self.native_path(binding, "settled"), &serde_json::to_vec(&turn)?)?;
        let _ = std::fs::remove_file(self.native_path(binding, "turn"));
        Ok(completed)
    }

    /// Resolve may accept a completed turn while detached descendants still
    /// run. Require the hold to confirm both leader exit and an empty group.
    pub(in crate::workflow_runtime) async fn resolve_native_leftovers(&self, binding: &Binding, active: bool) -> Result<bool> {
        let Some(owner) = self.retained_native_owner(binding)? else { return Ok(false); };
        if !owner.hold { return Ok(false); }
        let release = self.native_path(binding, "resolve-leftovers");
        if release.try_exists()? {
            return if active { Ok(true) } else { self.recover_native_result(binding).await };
        }
        let socket = self.native_hold_socket(binding);
        let Some(native_hold::HoldStatus::Exited { group_empty: true, leftovers, .. }) = native_hold::status(&socket).await
            else { return Ok(false); };
        let Some(reason) = native_hold::leftover_reason(&leftovers) else { return Ok(false); };
        let Some(turn @ NativeSettlement::Launched { completed: Some(_), .. }) = self.saved_native_turn(binding)?
            else { return Err(Error::NativeLeftovers(reason)); };
        // Retain the decision across a runner restart. The owned future still
        // closes its pane and drains the log before writing the settlement.
        durable(&release, b"")?;
        if !active {
            self.publish_recovered_native_turn(binding, turn)?;
        }
        Ok(true)
    }

    /// Recover from the saved turn once the hold proves quiescence or the
    /// completed builder's detached grace expires.
    pub(in crate::workflow_runtime) async fn recover_native_result(&self, binding: &Binding) -> Result<bool> {
        let settled = self.native_path(binding, "settled");
        if settled.try_exists()? {
            let result: NativeSettlement = serde_json::from_slice(&self.bytes(&settled)?)?;
            let completed = result.completion(binding)?;
            self.write_native_fact(binding, completed, completed.is_none() && self.effect_pending(binding)?)?;
            return Ok(true);
        }
        let turn = self.saved_native_turn(binding)?;
        if self.native_path(binding, "resolve-leftovers").try_exists()? {
            let turn = turn.ok_or(Error::Refused("missing resolved native turn"))?;
            self.publish_recovered_native_turn(binding, turn)?;
            return Ok(true);
        }
        let Some(owner) = self.retained_native_owner(binding)? else { return Ok(false) };
        if !owner.hold { return Ok(false); }
        let socket = self.native_hold_socket(binding);
        if socket.try_exists()? {
            let status = native_hold::status(&socket).await;
            // The hold can close while it answers.
            if socket.try_exists()? {
                if let Some(native_hold::HoldStatus::Exited { group_empty, leftovers, kept, .. }) = status {
                    // What the hold listed may be what was just stopped; look again at the next round.
                    if group_empty && self.stop_step_machines(binding).await > 0 { return Ok(false); }
                    if group_empty && self.saved_turn_age(binding) >= DETACHED_GRACE
                        && self.release_completed_build(binding, &leftovers, &kept)? {
                        let turn = turn.ok_or(Error::Refused("missing completed builder turn"))?;
                        self.publish_recovered_native_turn(binding, turn)?;
                        return Ok(true);
                    }
                    if let Some(reason) = native_hold::leftover_reason(&leftovers) {
                        return Err(Error::NativeLeftovers(reason));
                    }
                    if group_empty {
                        return Err(Error::NativeLeftovers("Waiting for the hold to confirm the agent's processes have exited.".into()));
                    }
                }
                return Ok(false);
            }
        }
        let turn = match turn {
            Some(turn) => turn,
            None if binding.effect.kind == EffectKind::Execute(StageKind::Build) => {
                if native_hold::settled_exit(&socket) != Some(0) { return Ok(false); }
                NativeSettlement::Launched { owner, hooks: Vec::new(), completed: Some(true), failure: None }
            }
            None => return Ok(false),
        };
        self.stop_step_machines(binding).await;
        self.publish_recovered_native_turn(binding, turn)?;
        Ok(true)
    }

    fn publish_recovered_native_turn(&self, binding: &Binding, turn: NativeSettlement) -> Result<()> {
        self.record_native_cleanup(binding, None);
        if !self.process_log(binding).try_exists()? { durable(&self.process_log(binding), b"")?; }
        let completed = self.save_native_settlement(binding, turn)?;
        self.write_native_fact(binding, completed, completed.is_none() && self.effect_pending(binding)?)?;
        self.remove_native_hook_socket(binding)?;
        self.release_native_hold(binding);
        Ok(())
    }

    /// Once the step is settled and the runner has taken what the agent left outside its group as its own
    /// (`resolve-leftovers`), there is nothing to give it time for: tell the hold to stop it now. This only hurries a
    /// hold, which ends by itself soon after its agent, and the runner's own check stops one that doesn't (ov-1816), so
    /// nothing depends on the message arriving. A hold whose agent still runs, or whose group isn't empty, refuses.
    fn release_native_hold(&self, binding: &Binding) {
        if !self.native_path(binding, "resolve-leftovers").try_exists().unwrap_or(false) { return; }
        let socket = self.native_hold_socket(binding);
        if socket.try_exists().unwrap_or(false) { native_hold::tell(&socket, "release"); }
    }

    pub(super) fn remove_native_hook_socket(&self, binding: &Binding) -> Result<()> {
        match std::fs::remove_file(self.native_socket(binding)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    /// End the owner's agent and close its window. The runner never signals the agent itself (ov-1330): it asks the
    /// agent's hold, which signals only the process group it created and has not reaped, and which answers `ended`
    /// only once that group is empty and nothing descended from the hold is alive; a hold that is gone removed its
    /// socket only after that, so that is the same answer. The owner can end by itself while it is being ended (ov-1287).
    ///
    /// A hold that is there but does not answer was killed before it could prove its agent ended. Its pane and tty prove
    /// nothing (a command that left the agent's session holds neither), so that is a refusal. An owner an earlier engine
    /// launched without a hold can only be observed: pane dead or gone, nothing on its tty. Nothing is ever signalled.
    pub(super) async fn quiesce_native(&self, owner: &NativeOwner) -> Result<()> {
        self.quiesce_native_owner(owner, None).await
    }

    pub(super) async fn quiesce_native_turn(&self, owner: &NativeOwner, cancelled: &tokio::sync::watch::Receiver<bool>) -> Result<()> {
        self.quiesce_native_owner(owner, Some(cancelled)).await
    }

    async fn quiesce_native_owner(&self, owner: &NativeOwner, cancelled: Option<&tokio::sync::watch::Receiver<bool>>) -> Result<()> {
        let (runner, pane) = (self.pane_runner(&owner.binding), self.owner_pane(owner));
        if owner.terminal != terminal(&owner.binding) {
            return Err(Error::Refused("foreign native terminal"));
        }
        // A live pane must still be the retained owner's before its hold is told anything.
        let life = runner.life(&pane).await
            .map_err(|_| Error::Refused("native pane ownership unavailable"))?;
        if life == farcooler_tmux::PaneLife::Live {
            let panes = runner.panes().await.map_err(|_| Error::Refused("native owner inventory unavailable"))?;
            if panes.iter().any(|p| p.pane_id == owner.pane && p.terminal_id == owner.terminal
                && (p.daemon_id != owner.terminal || p.worktree_id != owner.terminal || p.tty != owner.tty)) {
                return Err(Error::Refused("native tty differs from retained owner"));
            }
        }
        if owner.hold {
            self.forget_hold_of_earlier_boot(owner)?;
            self.forget_dead_hold(owner).await?;
            let socket = self.native_hold_socket(&owner.binding);
            let mut answer = native_hold::ask(&socket, if cancelled.is_some() { "end-now" } else { "end" }, END_WAIT).await;
            if answer == Answer::Said("unknown".into()) && cancelled.is_some() {
                answer = native_hold::ask(&socket, "end", END_WAIT).await;
            }
            // The agent has ended once its hold says so, so what it left in its VM homes can be stopped. A VM that
            // kept the hold unsettled is gone then, so the hold is asked again.
            if matches!(&answer, Answer::Gone) || matches!(&answer, Answer::Said(word) if word == "ended" || word == "unsettled") {
                let stopped = self.stop_step_machines(&owner.binding).await;
                if stopped > 0 && matches!(&answer, Answer::Said(word) if word == "unsettled") {
                    answer = native_hold::ask(&socket, "end", END_WAIT).await;
                }
            }
            match answer {
                Answer::Gone => {}
                Answer::Said(word) if word == "ended" => {}
                Answer::Said(word) if word == "unsettled" => {
                    if let Some(cancelled) = cancelled {
                        self.wait_for_native_leftovers(owner, &socket, cancelled).await?;
                    } else if socket.try_exists()? {
                        if let Some(native_hold::HoldStatus::Exited { leftovers, .. }) = native_hold::status(&socket).await
                            && let Some(reason) = native_hold::leftover_reason(&leftovers) {
                            return Err(Error::NativeLeftovers(reason));
                        }
                        if socket.try_exists()? {
                            return Err(Error::Refused("native agent left a process running outside its group"));
                        }
                    }
                }
                Answer::Said(_) => return Err(Error::Refused("native hold did not end its agent")),
                Answer::Silent => {
                    tracing::warn!(effect = %owner.binding.effect.id, "the native hold is not answering; refusing to settle");
                    return Err(Error::NativeLeftovers(native_hold::record::silent_reason(&socket)));
                }
            }
            self.record_native_cleanup(&owner.binding, None);
            close_native(&*runner, &pane).await?;
            self.release_native_hold(&owner.binding);
            return Ok(());
        }
        for round in 0..100u32 {
            let life = runner.life(&pane).await
                .map_err(|_| Error::Refused("native pane ownership unavailable"))?;
            let table = snapshot().await?;
            let busy = !owner.processes(&table)?.is_empty();
            match life {
                farcooler_tmux::PaneLife::Gone if !busy => return Ok(()),
                farcooler_tmux::PaneLife::Gone => return Err(Error::Refused("native vanished pane still has processes")),
                farcooler_tmux::PaneLife::Dead if !busy => return close_native(&*runner, &pane).await,
                _ => {
                    if nudge_due(round) { runner.nudge().await; }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }
        }
        Err(Error::Refused("native owner has no hold to end it"))
    }

    /// A hold that was killed proves nothing by itself (ov-1330), so the runner looks for what it left (ov-1734).
    /// With nothing left, its socket is removed and the hold reads as gone, so the step can be settled, resolved or
    /// cancelled. With something left, the refusal names the hold and the processes.
    pub(super) async fn forget_dead_hold(&self, owner: &NativeOwner) -> Result<()> {
        if !owner.hold { return Ok(()); }
        let socket = self.native_hold_socket(&owner.binding);
        #[cfg(test)]
        let runner = self.pane_runner(&owner.binding);
        let dead = tokio::task::spawn_blocking(move || {
            #[cfg(test)]
            if let Some(said) = runner.dead_hold(&socket) { return said; }
            native_hold::record::clear_dead(&socket)
        }).await
            .map_err(|_| Error::Refused("the runner could not look for the hold's processes"))??;
        match dead {
            native_hold::record::Dead::Waiting(reason) => Err(Error::NativeLeftovers(reason)),
            native_hold::record::Dead::Cleared => {
                tracing::info!(effect = %owner.binding.effect.id, "the agent's hold died and nothing of it is running, so it has exited");
                Ok(())
            }
            native_hold::record::Dead::Unproved => Ok(()),
        }
    }

    /// The hold has already proved the group empty. Wait without asking it
    /// to signal anything again, and keep the turn's owner visible meanwhile.
    async fn wait_for_native_leftovers(&self, owner: &NativeOwner, socket: &Path,
        cancelled: &tokio::sync::watch::Receiver<bool>) -> Result<()> {
        let binding = &owner.binding;
        let waiting = crate::engine_stuck::Leftovers::new(&binding.workspace, &binding.effect);
        let started = tokio::time::Instant::now();
        let mut heard = started;
        let release = self.native_path(binding, "resolve-leftovers");
        while socket.try_exists()? && !release.try_exists()? {
            if *cancelled.borrow() { return Err(Error::Refused("native leftovers are still running")); }
            match native_hold::status(socket).await {
                Some(native_hold::HoldStatus::Exited { group_empty, leftovers, kept, .. }) => {
                    if group_empty && started.elapsed() >= DETACHED_GRACE
                        && self.release_completed_build(binding, &leftovers, &kept)? { break; }
                    waiting.report(native_hold::leftover_reason(&leftovers));
                    heard = tokio::time::Instant::now();
                }
                _ if !socket.try_exists()? => break,
                _ if heard.elapsed() >= END_WAIT => return Err(Error::Refused("native hold did not report its leftovers")),
                _ => {}
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        Ok(())
    }

    fn saved_turn_age(&self, binding: &Binding) -> Duration {
        std::fs::metadata(self.native_path(binding, "turn")).ok().and_then(|m| m.modified().ok())
            .map_or(Duration::ZERO, |at| at.elapsed().unwrap_or(DETACHED_GRACE))
    }

    /// `kept` are the pids in `leftovers` that are meant to go on running.
    pub(super) fn release_completed_build(&self, binding: &Binding, leftovers: &[native_hold::Leftover], kept: &[i32]) -> Result<bool> {
        if binding.effect.kind != EffectKind::Execute(StageKind::Build) || leftovers.is_empty() {
            return Ok(false);
        }
        if !matches!(self.saved_native_turn(binding)?, Some(NativeSettlement::Launched { completed: Some(_), .. })) {
            return Ok(false);
        }
        // As with Resolve, retain the handoff before releasing the build. The hold
        // continues to account for these descendants without signalling them.
        self.record_native_cleanup(binding, Some(native_hold::released_outcome(leftovers, kept)));
        let release = self.native_path(binding, "resolve-leftovers");
        if !release.try_exists()? { durable(&release, b"")?; }
        Ok(true)
    }

    /// `released` is what still ran if the build is released before its hold is done. A hold that finished since has
    /// said the same, and more.
    fn record_native_cleanup(&self, binding: &Binding, released: Option<native_hold::Outcome>) {
        if binding.effect.kind != EffectKind::Execute(StageKind::Build) { return self.record_unstopped_machines(binding); }
        let socket = self.native_hold_socket(binding);
        let mut hold = native_hold::leftovers_outcome(&socket);
        if let Some(released) = released.filter(|_| !hold.finished) {
            hold.done.extend(released.done);
            hold.left = released.left;
        }
        let done = native_hold::cleanup_reason(&socket).into_iter().chain(hold.done).collect();
        self.record_cleanup(binding, done, hold.left.into_iter().chain(self.unstopped_machines(binding)).collect());
    }

    /// Put a cleanup on the step's ticket: what is `done` is only recorded, and what is `left` also goes to Needs you.
    pub(in crate::workflow_runtime) fn record_cleanup(&self, binding: &Binding, done: Vec<String>, left: Vec<CleanupLeft>) {
        let said = done.iter().map(String::as_str).chain(left.iter().map(|left| left.text.as_str())).collect::<Vec<_>>().join(" ");
        if said.is_empty() { return; }
        match self.store.workflow_record_process_cleanup(&binding.workspace, &binding.effect.item, &binding.effect.id, &said, &left) {
            Ok(true) => crate::engine_stuck::announce_change(Uuid::parse_str(&binding.workspace).ok()),
            Ok(false) => {}
            Err(error) => tracing::warn!(effect = %binding.effect.id, %error, "could not record a step's process cleanup"),
        }
    }
}

/// Whether a look at a pane that hasn't settled nudges tmux first: every tenth, starting with the tenth. A nudge is a
/// job tmux runs, so not every look; and not the first, since a pane usually settles without one.
pub(super) fn nudge_due(round: u32) -> bool { round % 10 == 9 }
