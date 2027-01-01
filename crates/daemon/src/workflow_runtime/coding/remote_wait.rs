//! Waiting out a landing remote that doesn't answer (ov-2329). ov-2327 stopped at a step that read GitHub twice, eight
//! seconds apart, in an outage that was over a minute later, and then waited for a person who had nothing to fix.
use std::time::Duration;
use farcooler_core::local_time::moment;
use farcooler_workflow::{Outcome, REMOTE_AWAY, REMOTE_REFUSED};
use tokio::time::Instant;
use super::{coding_landing::Unread, coding_verbs::pause, execution, Binding, Error, Exec};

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
