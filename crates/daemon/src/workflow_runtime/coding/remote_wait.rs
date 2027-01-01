//! Waiting out a landing remote that doesn't answer (ov-2329). ov-2327 stopped at a step that read GitHub twice, eight
//! seconds apart, in an outage that was over a minute later, and then waited for a person who had nothing to fix.
use std::time::Duration;
use farcooler_core::local_time::moment;
use farcooler_workflow::{EffectKind, Outcome, StageKind, REMOTE_AWAY, REMOTE_REFUSED};
use tokio::time::Instant;
use super::{coding_landing::Unread, coding_verbs::pause, digest, durable, execution, Binding, Error, Exec, Result};

/// How long a step keeps trying to read the remote before it stops.
pub(in crate::workflow_runtime) const PATIENCE: Duration = Duration::from_secs(15 * 60);
/// How long it keeps trying when the trouble is a git on this machine that didn't start or finish.
const LOCAL_PATIENCE: Duration = Duration::from_secs(120);
/// The wait after the first failed read. Each one after is twice as long, up to `LONGEST_WAIT`.
const FIRST_WAIT: Duration = Duration::from_secs(2);
const LONGEST_WAIT: Duration = Duration::from_secs(60);
/// How long one read of the remote may take. The queue's check allows 5 seconds, which a machine under load can spend
/// starting ssh (ov-1787).
pub(in crate::workflow_runtime) const READ: Duration = Duration::from_secs(30);

/// One step's wait for the remote: made before its first read, told of each one that fails, dropped once one answers.
pub(in crate::workflow_runtime) struct RemoteWait<'a> {
    exec: &'a Exec,
    effect: &'a str,
    board: Option<uuid::Uuid>,
    started: Instant,
    since_ms: i64,
    tries: u32,
    wait: Duration,
    /// The step's line while it waits.
    line: Option<execution::RemoteLine>,
}

/// Why a step stopped reading the remote.
#[derive(Debug)]
pub(in crate::workflow_runtime) enum Stopped {
    /// The step was stopped, or the runner is stopping.
    Cancelled,
    /// It couldn't be read: the sentence for the ticket.
    Unread(String),
}
impl Stopped {
    /// For a step that has changed nothing yet.
    pub(in crate::workflow_runtime) fn outcome(self) -> Outcome {
        match self {
            Self::Cancelled => Outcome::Interrupted,
            Self::Unread(why) => Outcome::SafeFailureBecause(why),
        }
    }
    /// For a step whose push was sent: `known` is what is known of it. The step is left uncertain with this line, and
    /// the runner settles it by reading the remote, never by pushing again.
    pub(in crate::workflow_runtime) fn after_send(self, known: &str) -> Error {
        let why = match self {
            Self::Cancelled => "The runner stopped before the landing remote answered.".into(),
            Self::Unread(why) => why,
        };
        Error::Domain(farcooler_core::DomainError::refused(format!("{known} {why}")))
    }
}

impl Exec {
    pub(in crate::workflow_runtime) fn remote_wait<'a>(&'a self, binding: &'a Binding) -> RemoteWait<'a> {
        RemoteWait { exec: self, effect: &binding.effect.id, board: binding.workspace.parse().ok(), started: self.clock.now(),
            since_ms: self.clock_ms(), tries: 0, wait: FIRST_WAIT, line: None }
    }

    fn begun_path(&self, binding: &Binding, phase: &str) -> std::path::PathBuf {
        self.root.join("receipts").join(format!("{}.begun-{phase}.json", digest(&binding.effect)))
    }
    fn record_begun(&self, binding: &Binding, phase: &str) -> Result<()> {
        durable(&self.begun_path(binding, phase), &serde_json::to_vec(binding)?)
    }
    /// A Land starts, and has sent nothing. One started before this record existed never counts as unsent.
    pub(in crate::workflow_runtime) fn record_land_unsent(&self, binding: &Binding) -> Result<()> { self.record_begun(binding, "unsent") }
    /// Synced to disk before a Land moves any target, on a remote or here: from then on it may have landed.
    pub(in crate::workflow_runtime) fn record_land_send(&self, binding: &Binding) -> Result<()> { self.record_begun(binding, "send") }
    /// Whether a Land or CI step is proved to have sent and launched nothing, whatever stopped it: the runner, a cancel
    /// during the wait for the remote, or a refusal. So it can be called stopped without an answer from the remote.
    pub(in crate::workflow_runtime) fn never_began(&self, binding: &Binding) -> Result<bool> {
        match binding.effect.kind {
            // Its log is made before its process starts.
            EffectKind::Execute(StageKind::Ci) => Ok(!self.process_log(binding).try_exists()? && !self.process_fact_recorded(binding)?
                && !self.owner_path(binding).try_exists()?),
            EffectKind::Execute(StageKind::Land) => {
                if self.begun_path(binding, "send").try_exists()? { return Ok(false); }
                let raw = match self.bytes(&self.begun_path(binding, "unsent")) {
                    Ok(raw) => raw,
                    Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
                    Err(error) => return Err(error),
                };
                if serde_json::from_slice::<Binding>(&raw)? != *binding { return Err(Error::Refused("foreign landing pre-send record")); }
                Ok(true)
            }
            _ => Ok(false),
        }
    }
    /// Note that a step which never began was refused, not cut short. The same refusal would meet it again, so it stays
    /// where a person sees it instead of starting anew at every sweep.
    pub(in crate::workflow_runtime) fn note_refused_unbegun(&self, binding: &Binding) {
        let noted = self.never_began(binding).and_then(|unbegun| if unbegun { self.record_begun(binding, "refused") } else { Ok(()) });
        if let Err(error) = noted { tracing::warn!(effect = %binding.effect.id, %error, "a refusal before the step began could not be noted"); }
    }
    /// Whether a step was cut short before it began, so it can start anew.
    pub(in crate::workflow_runtime) fn cut_short_unbegun(&self, binding: &Binding) -> Result<bool> {
        Ok(self.never_began(binding)? && !self.begun_path(binding, "refused").try_exists()?)
    }
}

impl RemoteWait<'_> {
    /// As a step that looks every `every` waits: that long first.
    pub(in crate::workflow_runtime) fn from(mut self, every: Duration) -> Self { self.wait = every; self }

    /// A read failed. `None` once it is time to read again; otherwise why the step stops.
    pub(in crate::workflow_runtime) async fn after(&mut self, unread: Unread, cancel: &tokio::sync::watch::Receiver<bool>) -> Option<Stopped> {
        if *cancel.borrow() { return Some(Stopped::Cancelled); }
        let patience = if unread.remote { PATIENCE } else { LOCAL_PATIENCE };
        let left = patience.saturating_sub(self.exec.clock.now().duration_since(self.started));
        let last = !unread.again || left.is_zero();
        tracing::warn!(effect = %self.effect, tries = self.tries + 1, last, error = %unread.error, why = %unread.why, "the landing target could not be read");
        if last {
            self.tries += 1;
            return Some(Stopped::Unread(match (unread.remote, unread.again) {
                (true, true) => self.away(&unread.why),
                (true, false) => format!("{REMOTE_REFUSED}, and waiting can’t mend that. {}", unread.why),
                (false, _) => format!("The landing target couldn’t be read on this runner. {}", unread.why),
            }));
        }
        let wait = if unread.remote { self.missed() } else { self.tries += 1; self.longer() };
        if pause(wait.min(left).as_millis() as u64, cancel).await { return Some(Stopped::Cancelled); }
        None
    }

    /// Count a read the remote didn't answer, and say on the ticket that the step waits for it. How long to wait.
    pub(in crate::workflow_runtime) fn missed(&mut self) -> Duration {
        self.tries += 1;
        if self.line.is_none() { self.line = execution::RemoteLine::show(self.since_ms, self.board); }
        self.longer()
    }

    fn longer(&mut self) -> Duration {
        let wait = self.wait;
        self.wait = (wait * 2).min(LONGEST_WAIT.max(wait));
        wait
    }

    /// The sentence for a wait that ended with the remote still away.
    pub(in crate::workflow_runtime) fn away(&self, why: &str) -> String {
        let times = if self.tries == 1 { "1 try".into() } else { format!("{} tries", self.tries) };
        format!("{REMOTE_AWAY} since {}, after {times}. {why}", moment(self.since_ms))
    }
}
