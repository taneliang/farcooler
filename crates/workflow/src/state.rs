use std::collections::{BTreeMap, BTreeSet};
use serde::{Deserialize, Serialize};
use typeshare::typeshare;
use crate::{Definition, StageKind, OperationSpec, CiRetry, CiRun};

/// The stable start of a build's recorded disk hold, after the resource-hold marker.
pub const BUILD_DISK_WAIT: &str = "Waiting for disk space to start this build.";
/// The stable start of a step's recorded process-limit hold (ov-1501): the runner's user was too near
/// the per-user process limit to start a build, test or landing check without starving tmux and git.
pub const PROCESS_LIMIT_WAIT: &str = "Waiting for room under the process limit to start this step.";
pub const LANDING_CHECK_TIMEOUT: &str = "Landing check timed out.";
/// How the reason of a landing group held for the check's own self-tests starts (ov-2220).
pub const SELF_TEST_WAIT: &str = "The landing check's own self-test failed twice";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Refusal {
    TicketControl(String),
    Definition, Invalid, Duplicate, Stale, Unauthorized, Missing, Blocked, Resource,
    Phase, Evidence, Limit,
    /// A send-back cannot be accepted; the sentence identifies the exhausted budget.
    SendBackRefused(String),
    /// A start pick names a model the step does not list. Includes both model and step.
    ModelRefused(String),
    /// A `Resource` refusal said as a sentence: what holds the item, and the command that settles it (ov-1220).
    Held(String),
}
pub const QUEUE_HOLD_NOTICE_MS: i64 = 5 * 60_000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueueHold {
    pub reason: String,
    pub since_ms: i64,
    pub notified: bool,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
// Retained reducer records use Running for scheduled intent for replay compatibility.
// Public reads replace it with execution_view's observed phase; it is never liveness evidence.
pub enum Phase { Blocked, WaitingApproval, WaitingReview, Running, WaitingSlot, Starting, Uncertain, Cancelling, Done, Failed, Cancelled,
    /// At a `Join` step, not yet queued into a group. Holds no resource.
    WaitingJoin,
    /// Queued into a group (`grouped_in`). Holds no resource.
    Joined,
    /// The live runner has yet to hear from the agent. This phase is only projected on reads.
    Stalled,
    /// The live agent waits on a question in its terminal (ov-1580). Only projected on reads.
    WaitingQuestion,
    /// A controller has suspended this run. Its prior phase is kept in `held_from`.
    Held,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Item {
    /// Load observed and effective load threshold at an automatic start.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_load: Option<StartLoad>,
    /// Read-time execution facts. Never persisted or used for reducer authority (ov-1107).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<crate::ExecutionView>,
    pub definition: Definition,
    pub pin: String,
    pub policy_pin: String,
    pub dependencies: BTreeSet<String>,
    pub resource: String,
    pub stage: usize,
    pub iteration: u8,
    pub attempt: u8,
    pub fence: u64,
    pub phase: Phase,
    pub run: String,
    /// Identifies the private checkout of a replacement run across its steps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restart: Option<String>,
    /// A publication restarted this run with an already provisioned checkout.
    /// Cleared after the replacement's first successful build.
    #[serde(default, skip_serializing_if = "is_false")]
    pub reuse_checkout: bool,
    /// An in-place publication retained this run’s original evidence and budget usage.
    #[serde(default, skip_serializing_if = "is_false")]
    pub carried_progress: bool,
    /// The step this run was in when a publication changed that very step (ov-1906). The step finishes as it began;
    /// a run that then goes on past it starts over, because what it has rests on a step nobody publishes any more.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_step: Option<String>,
    /// Earlier runs stopped under this ticket key, oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<RunRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landing_ci: Option<LandingCi>,
    pub pending: Option<String>,
    pub candidate: Option<String>,
    pub last_evidence: Option<Evidence>,
    pub stopping: Option<String>,
    /// The execution run which the separate cancellation operation stopped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stopped_from: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rework_history: Vec<ReworkDecision>,
    /// Back edges taken so far, by the id of the step that took them (schema 2).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub back_edges: BTreeMap<String, u8>,
    /// Step retries spent in the current run.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub retries: u8,
    /// The fence at which the runner refused to launch this run's step (`Outcome::LaunchRefused`). While it
    /// is the run's fence, Retry spends none of the run's retries. Any later move changes the fence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refused_launch: Option<u64>,
    /// A group item only: the tickets it runs, each pinned to the candidate it joined with.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub members: Vec<Member>,
    /// A group item only: the join name and definition pin governing its landing steps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_of: Option<GroupOf>,
    /// A group item only: the commit its push put on the target. From here its members' commits are
    /// landed, whatever CI says, so the group can no longer be cancelled and never ends as `rejected`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pushed: Option<String>,
    /// A group item only: the tickets it handed back when it ended, so a finished group still names
    /// the tickets it ran after `members` has been emptied.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub handed: Vec<String>,
    /// A group item only: when it last changed step or phase, in the clock of the inputs that moved it.
    #[serde(default, skip_serializing_if = "is_zero_ms")]
    pub since_ms: i64,
    /// A joined ticket only: the group item it is queued into.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grouped_in: Option<String>,
    /// A wait step only: when its first effect was made. A restart looks again with the same deadline,
    /// measured from the real stage entry rather than the start of an earlier sweep.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_since: Option<i64>,
    /// The model each build step runs with, by step id: the orchestrator's pick at Start, or the step's
    /// default (ov-966). Empty when the definition lists none.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub models: BTreeMap<String, String>,
    /// The steps whose model was chosen after Start: a move to another model, or a fallback at a usage limit
    /// (ov-1515). Such a pick holds even where a review's options would choose a model by path.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub moved: BTreeSet<String>,
    /// A move to another model is stopping the agent: once it has stopped, the step runs again (ov-1515).
    #[serde(default, skip_serializing_if = "is_false")]
    pub resume_after_stop: bool,
    /// The run failed at its provider's usage limit, and when that lifts (ov-2052). Gone once the run moves on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_stop: Option<LimitStop>,
    /// The step's agent turn ended on a provider outage (ov-1686): how many times in a row, and when it starts again.
    /// Kept while the step runs again, so the waits grow; gone once the step answers anything else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outage: Option<Outage>,
    /// The phase to restore after a ticket hold. Set before fencing any active execution.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held_from: Option<Phase>,
    /// The current build has already used its automatic zero-token relaunch.
    #[serde(default, skip_serializing_if = "is_false")]
    pub startup_relaunched: bool,
    /// Its pending step resumes one a runner update or restart interrupted, so it takes a slot before any waiting
    /// run does (ov-1955). The next step it starts clears it.
    #[serde(default, skip_serializing_if = "is_false")]
    pub resumed: bool,
    /// The worktree the orchestrator named at Start, and main's commit then (ov-967). `None`: a private tree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tree: Option<RunTree>,
    /// Each time the orchestrator sent the run back to its build step, oldest first (ov-968).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sent_back: Vec<SendBack>,
    /// A ticket whose group's fold conflicted with main and sent it back to rebuild (ov-1542). It lands ahead of
    /// tickets that queued later, and a conflict is not the ticket's fault, so it spends no send-back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fold_returned: Option<FoldReturned>,
    /// Why the run was last sent back to build, by the orchestrator or a review, until that build passes. Every
    /// build effect carries it, so the agent is told (ov-968).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brief: Option<String>,
    /// A ticket that follows another's run (ov-970): its card sits where the lead's run is, and it closes when the
    /// run does. It has no run of its own while it follows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub follows: Option<String>,
    /// A run's other tickets, which follow it (ov-970). One agent, one branch, one pull request for all of them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub followers: Vec<String>,
    /// Why the run was cancelled, when the cancel gave a reason (ov-1047): the board it ran on was deleted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancel_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed: Option<CloseResolution>,
    /// Why the step's last attempt failed, such as a safe download failure or an exhausted review allowance.
    /// Kept on a Failed run so the ticket reads why; the next answer clears it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<String>,
    /// The current landing preflight hold, with a durable clock for escalation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue_hold: Option<QueueHold>,
    /// The run's ticket is marked never to land (ov-1652), mirrored from `State::never_land`. It stops after its last
    /// gate: nothing queues it, and no landing step starts, until the mark is removed.
    #[serde(default, skip_serializing_if = "is_false")]
    pub never_lands: bool,
    /// The orchestrator took this run out of its landing group (ov-1652), so the board doesn't queue it on its own
    /// again. Queueing it by hand clears this.
    #[serde(default, skip_serializing_if = "is_false")]
    pub left_queue: bool,
    /// Reruns spent on each CI step. Spent before dispatch and never refunded by a restart or Retry.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub ci_reruns: BTreeMap<String, u8>,
    /// The run being rerun, then watched at a strictly newer attempt on the same commit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ci_retry: Option<CiRetry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deciding: Option<crate::HookCall>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub hook_calls: BTreeMap<String, u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hook_refused: Option<String>,
    /// The last rejected landing gate, retained through a split and subsequent steps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_failure: Option<GroupFailure>,
    /// The commit an orchestrator closed this run as landed with (ov-1231), when its work reached the target
    /// outside the run. The board writes it on the ticket's line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landed: Option<String>,
    /// The last pass a person gave at each of this run's person review steps, by step id (ov-1678). When the
    /// run comes back to that step with the same candidate, the pass carries forward instead of asking again.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub passes: BTreeMap<String, PersonPass>,
    /// Changes requested by this run's reviews since it last took on a new scope (ov-1978). A Retry at a gate's
    /// send-back limit keeps the count, so the loop it made can't go on: at `RESCOPE_AFTER_ROUNDS` the run stops at
    /// the review until a rescope (or a move to another model) clears it.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub review_rounds: u8,
    /// Reviews that asked for changes on `candidate` while the other reviews it goes to are still to report, in the
    /// order they did (ov-2054). The run then goes back once, with all of them. Kept on a run stopped for a re-scope.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rejections: Vec<Rejection>,
}
/// A run stopped at its provider's usage limit (ov-2052): whose, when it stopped, and when the provider said the
/// limit lifts. `None` there is a time the runner couldn't read, and such a run waits for a person.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LimitStop {
    pub harness: String,
    pub since_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lifts_ms: Option<i64>,
}
/// How long after the stated time a stopped step starts again: a provider's clock may be a little behind.
pub const LIMIT_MARGIN_MS: i64 = 60_000;
/// The least a step waits at a limit. One that starts as the limit lifts can still be refused, with a time that
/// has just passed, and must not start over and over.
pub const LIMIT_LEAST_WAIT_MS: i64 = 4 * 60_000;
impl LimitStop {
    /// When the step starts again by itself.
    pub fn restarts_ms(&self) -> Option<i64> {
        self.lifts_ms.map(|lifts| lifts.saturating_add(LIMIT_MARGIN_MS).max(self.since_ms.saturating_add(LIMIT_LEAST_WAIT_MS)))
    }
}
/// A step whose agent's turn a provider outage ended (ov-1686). It says nothing about the work, so it spends no
/// attempt: the step waits, Blocked, and starts again by itself at `retry_ms`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Outage {
    /// Outages in a row at this step.
    pub times: u32,
    pub since_ms: i64,
    pub retry_ms: i64,
}
/// The first wait after an outage, and the longest. The agent has already retried for some minutes by itself.
pub const OUTAGE_FIRST_WAIT_MS: i64 = 60_000;
pub const OUTAGE_LONGEST_WAIT_MS: i64 = 15 * 60_000;
impl Outage {
    /// The outage after `prior`: each wait is twice the one before, up to the longest.
    pub(crate) fn after(prior: Option<&Outage>, now_ms: i64) -> Self {
        let times = prior.map_or(0, |o| o.times).saturating_add(1);
        let wait = OUTAGE_FIRST_WAIT_MS.saturating_mul(1 << (times - 1).min(16)).min(OUTAGE_LONGEST_WAIT_MS);
        Self { times, since_ms: now_ms, retry_ms: now_ms.saturating_add(wait) }
    }
    /// Whether its wait is over. A clock set back to before it began must not hold the step until it catches up.
    pub fn over(&self, now_ms: i64) -> bool { now_ms >= self.retry_ms || now_ms < self.since_ms }
}
/// How the reason of an agent's failed turn starts, and what it then says of a provider that was down or cut its
/// answer short, or that could not be reached (ov-1686). `provider_outage` reads them back.
pub const TURN_FAILED: &str = "The agent's turn failed: ";
pub const PROVIDER_DOWN: &str = "the provider was overloaded or down";
pub const PROVIDER_UNREACHED: &str = "the provider could not be reached";
/// What a failed turn's reason says of the provider, when an outage ended the turn.
pub fn provider_outage(reason: &str) -> Option<&str> {
    let said = reason.strip_prefix(TURN_FAILED)?;
    (said.starts_with(PROVIDER_DOWN) || said.starts_with(PROVIDER_UNREACHED)).then_some(said)
}
/// How the reason of a step that waited out its time for the landing remote starts, and of one the remote turned down,
/// which no wait mends (ov-2329). `remote_stop` reads them back.
pub const REMOTE_AWAY: &str = "The landing remote hasn’t answered";
pub const REMOTE_REFUSED: &str = "The landing remote turned this runner down";
/// Whether a step's reason says the landing remote stopped it. Another attempt at once would meet the same.
pub fn remote_stop(reason: &str) -> bool { reason.starts_with(REMOTE_AWAY) || reason.starts_with(REMOTE_REFUSED) }
/// One review's rejection, kept until its round ends: the step that gave it, for what evidence, its finding, and the
/// receipt that finding was read from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rejection { pub step: String, pub evidence: Evidence, pub summary: String, pub receipt: String }
/// A person's pass at a review step: who gave it, at which revision, for what evidence, and, once the run has
/// gone back to before that step, why it went back.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersonPass {
    pub principal: String,
    pub revision: u64,
    pub evidence: Evidence,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub returned: Option<String>,
    /// The commit the person actually passed, once the pass has carried over a rebase to `evidence.candidate`
    /// (ov-1687). `None`: the person passed `evidence.candidate` itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passed: Option<String>,
    /// A rebuilt candidate the runtime compared with this pass and found changed (ov-1687), so it looks only once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compared: Option<String>,
}
/// A comparison the runtime owes a ticket (ov-1687): the run came back to a person step the person passed, with a
/// new candidate. When `approved` and `candidate` make the same change against their own bases to the paths routed
/// to that step (the same patch-id; since ov-1954 lines that resolve a conflict there are a change), the pass carries
/// over (`Command::CarryPass`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PassCheck { pub item: String, pub run: String, pub step: String, pub approved: String, pub candidate: String }
/// Where the two changes a pass comparison read start (ov-1954): the approved commit's base and the rebuilt one's.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CarryBases { pub approved: String, pub candidate: String }
/// The most changed files a pass comparison names (ov-1954); the range-diff shows the rest.
pub const MAX_CARRY_CHANGED_PATHS: usize = 32;
/// The most of a range-diff a card shows (ov-1687).
pub const MAX_RANGE_DIFF_BYTES: usize = 6000;
/// The most of a return's reason a pass keeps.
pub const MAX_RETURN_REASON_BYTES: usize = 1024;
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupFailure {
    pub job: String,
    pub first_line: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub split: bool,
}
/// What a ticket has spent on fold conflicts (ov-1542). A conflict excuses only the return it caused: once the
/// ticket is returned for any other reason, `first` and `returns` clear and the send-back limit binds again.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoldReturned {
    /// Conflicts in a row that the engine has returned the ticket for by itself.
    pub returns: u8,
    /// Send-backs a person made for a conflict, which the send-back limit does not count.
    #[serde(default, skip_serializing_if = "is_zero_u8")]
    pub send_backs: u8,
    /// The last conflict has not been got past yet: the ticket lands ahead of later ones and says why it waits.
    #[serde(default, skip_serializing_if = "is_false")]
    pub first: bool,
    /// The conflict failed the ticket, so the one send-back that restarts it spends none of the limit.
    #[serde(default, skip_serializing_if = "is_false")]
    pub failed: bool,
    /// The ticket is back only to rebase, so it takes the next free slot (ov-1914).
    #[serde(default, skip_serializing_if = "is_false")]
    pub rebase: bool,
}
fn is_zero_u8(n: &u8) -> bool { *n == 0 }
/// How many times a fold conflict may return one ticket by itself before it fails. A conflict is another ticket
/// landing first, so this is far above the send-back limit.
pub const MAX_FOLD_RETURNS: u8 = 10;
/// One send-back: who asked (the input), when (the revision), from which step to which, on which run, and why.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SendBack { pub id: String, pub revision: u64, pub run: String, pub from: String, pub to: String, pub reason: String }
/// A run's worktree, named by the orchestrator at Start: one the app lists, on `branch`, made at `path` from
/// `base`, which is main as it was at Start (ov-967).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunTree { pub name: String, pub branch: String, pub path: String, pub base: String,
    /// The branch existed before the run, with work on it, and the run carries on from it (ov-968). `path` is the
    /// worktree that already has it checked out, or where Provision makes one on it.
    #[serde(default, skip_serializing_if = "is_false")]
    pub adopted: bool }
fn is_false(b: &bool) -> bool { !*b }
impl RunTree {
    /// Bounded and plain. The runner checks the names as `worktree.create` does before it sends one.
    pub fn valid(&self) -> bool {
        let plain = |s: &str| !s.is_empty() && s.len() <= 256 && !s.contains('\0') && !s.bytes().any(|b| b.is_ascii_control());
        plain(&self.name) && plain(&self.branch) && plain(&self.path) && self.path.starts_with('/')
            && self.base.len() == 40 && self.base.bytes().all(|b| b.is_ascii_hexdigit())
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Member { pub item: String, pub candidate: String }
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupOf { pub name: String, pub pin: String }
fn is_zero_ms(n: &i64) -> bool { *n == 0 }
fn is_zero(n: &u8) -> bool { *n == 0 }
/// Default retry allowance; a publication can override it in its execution limits.
pub const MAX_RETRIES: u8 = 3;
/// Live items a workspace holds; every way of adding one refuses at this count, so a step never commits past it.
pub const MAX_ITEMS: usize = 1024;
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Grouping { pub definition: Definition, pub policy_pin: String }
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct State {
    /// The ticket addressing a red landing target.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub red_main_fix: Option<String>,
    /// Tickets marked never to land (ov-1652). Kept by name, so a cancel, a new run or a reopen keeps the mark.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub never_land: BTreeSet<String>,
    /// Published landing rules, adopted only by tickets at a join and groups that have not started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grouping: Option<Grouping>,
    pub schema: u32,
    pub workspace: String,
    pub revision: u64,
    pub epoch: u64,
    pub items: BTreeMap<String, Item>,
    pub seen: BTreeSet<String>,
    pub source_sequences: BTreeMap<String, u64>,
    /// Items that finished and left `items`. A name stays taken, and a dependency on a
    /// finished item stays met. The whole record is in the event log (ov-953).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub archive: BTreeMap<String, Archived>,
}
/// The terminal facts of a workflow run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunRecord {
    pub phase: Phase,
    pub run: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_run: Option<String>,
    pub pin: String,
    pub fence: u64,
    pub candidate: Option<String>,
    pub tree: Option<RunTree>,
    pub models: BTreeMap<String, String>,
    pub reason: Option<String>,
    pub rework_history: Vec<ReworkDecision>,
    pub sent_back: Vec<SendBack>,
    pub back_edges: BTreeMap<String, u8>,
}
impl Item {
    /// Whether the board may queue this waiting run by itself.
    pub fn may_auto_queue(&self) -> bool { !self.never_lands && !self.left_queue }

    /// A run marked never to land that has reached its landing and stopped there.
    pub fn stopped_before_landing(&self) -> bool {
        self.never_lands && matches!(self.phase, Phase::WaitingJoin | Phase::Blocked)
            && self.definition.stages.get(self.stage).is_some_and(|s| crate::definition::starts_a_landing(&s.kind))
    }

    pub fn can_start(&self) -> bool {
        self.follows.is_none() && self.group_of.is_none() && self.grouped_in.is_none()
            && self.closed.is_none() && self.stopping.is_none()
            && (self.pending.is_none() || self.deciding.is_some())
            && (matches!(self.phase, Phase::Cancelled | Phase::Failed)
                || self.phase == Phase::WaitingApproval && self.definition.is_ticket())
    }

    /// The commit a run's group pushed to the target before the group failed (ov-1958): the run sits Failed at its
    /// join, landed with red CI, and closes as landed once a main CI that includes the commit passes.
    pub fn landed_red_ci(&self) -> Option<&str> {
        let at_join = self.definition.stages.get(self.stage).is_some_and(|s| matches!(s.kind, StageKind::Join { .. }));
        self.landed.as_deref().filter(|sha| self.phase == Phase::Failed && at_join && self.pending.is_none()
            && self.group_of.is_none() && self.follows.is_none() && self.candidate.as_deref() == Some(*sha))
    }

    fn review_return_target(&self) -> Option<&str> {
        if self.definition.schema == 2 {
            match self.definition.stages.get(self.stage)?.routes.get("rejected") {
                Some(crate::Target::Step(to)) => Some(to),
                _ => None,
            }
        } else { self.definition.rework_target.as_deref() }
    }

    /// Whether a send-back (`Command::SendBack`) has a build to go to from this step: one at it or before it, with no
    /// landing between, since what landed would be built and landed again.
    pub fn has_a_build_to_send_back_to(&self) -> bool {
        self.definition.stages.get(..=self.stage).is_some_and(|steps| steps.iter().rposition(|s| s.kind == StageKind::Build)
            .is_some_and(|to| !steps[to..].iter().any(|s| crate::definition::lands(&s.kind))))
    }

    /// Whether a person's "no" here takes a reason (`Command::Review`): only with an earlier step to send the run back
    /// to, whose build reads it. That holds on the last round too, where the reason is what a re-scope reads.
    pub fn takes_rework_reason(&self) -> bool {
        self.phase == Phase::WaitingReview && self.review_return_target().is_some_and(|target| self.definition.schema != 2
            || self.definition.stages[..=self.stage].iter().any(|step| step.id == target))
    }

    /// The gate and its exhausted allowance, including diagnoses retained by earlier engines.
    pub fn review_limit_failure(&self) -> Option<String> {
        if self.phase != Phase::Failed { return None; }
        let stage = self.definition.stages.get(self.stage)?;
        if !matches!(stage.kind, StageKind::Review(_)) { return None; }
        let target = self.review_return_target()?;
        let (limit, previous) = if self.definition.schema == 2 {
            if !self.definition.stages[..=self.stage].iter().any(|step| step.id == target)
                || self.back_edges.get(&stage.id).copied().unwrap_or(0) < stage.limit { return None; }
            (stage.limit, back_edge_failure("rejected", stage.limit))
        } else {
            let limit = self.definition.max_reworks;
            if self.iteration < limit { return None; }
            (limit, "Review rejected the candidate.".into())
        };
        let reason = self.reason.as_deref()?;
        let failure = format_reason(&stage.id, &review_limit_cause(limit), None);
        // The old route verdict can also be followed by a finding and a receipt.
        let previous = format_reason(&stage.id, &previous, None);
        let has_cause = |prefix: &str| reason.strip_prefix(prefix)
            .is_some_and(|tail| tail.is_empty() || tail.starts_with(' '));
        (has_cause(&failure) || has_cause(&previous)).then_some(failure)
    }

    /// A run stopped at a review until it is re-scoped: its reviews sent it back `RESCOPE_AFTER_ROUNDS` times
    /// (ov-1978), or a gate's send-back limit was reached (ov-2029). The wait line it reads, open items included.
    pub fn rescope_wait(&self) -> Option<&str> {
        if self.phase != Phase::Failed || self.group_of.is_some() { return None; }
        if !matches!(self.definition.stages.get(self.stage)?.kind, StageKind::Review(_)) { return None; }
        self.failure.as_deref().filter(|failure| failure.starts_with(RESCOPE_WAIT))
    }

    /// Only a re-brief or a split restarts this run (ov-2029): it waits for a re-scope, or an earlier engine stopped it
    /// at a gate's send-back limit. Retry, RestartReview, SendBack, Start and a move to another model are refused, since
    /// each sends it round the same loop again (ov-1760 was retried past its design limit by hand). Never due without a
    /// build to go back to: a rescope could not restart that run, so it keeps its plain verbs.
    pub fn rescope_due(&self) -> bool {
        self.review_build().is_some()
            && (self.rescope_wait().is_some() || (self.group_of.is_none() && self.review_limit_failure().is_some()))
    }

    /// Stopped at its provider's usage limit (ov-2052): a run is Failed, and a landing group waits, Blocked, with its
    /// tickets still in it. Neither goes on until it is retried.
    pub fn at_limit(&self) -> bool {
        self.limit_stop.is_some() && (self.phase == Phase::Failed || self.phase == Phase::Blocked && self.group_of.is_some())
    }

    /// One stopped at its provider's usage limit whose time has come: the runner retries it (ov-2052).
    pub fn limit_lifted(&self, now_ms: i64) -> bool {
        self.at_limit() && self.pending.is_none() && self.deciding.is_none()
            && self.limit_stop.as_ref().and_then(LimitStop::restarts_ms).is_some_and(|at| now_ms >= at)
    }

    /// Waiting for its provider to come back from an outage (ov-1686). It starts again by itself.
    pub fn outage_wait(&self) -> Option<&Outage> {
        self.outage.as_ref().filter(|_| self.phase == Phase::Blocked && self.pending.is_none())
    }

    /// Whether a Retry spends none of the run's retries: the runner or the provider refused the launch, or the run
    /// failed on a provider outage under an earlier engine, which counted one as an attempt (ov-1686), or the landing
    /// remote stopped it (ov-2329).
    pub fn retry_is_free(&self) -> bool {
        self.refused_launch == Some(self.fence)
            || self.self_test_wait().is_some()
            || self.phase == Phase::Failed && self.failure.as_deref().is_some_and(|why| provider_outage(why).is_some() || remote_stop(why))
    }

    /// The build a rescope sends this review's run back to: the one its rejections go to, else, as for a send-back, the
    /// nearest before it. Never one across a landing: what it landed would be built and landed again.
    pub(crate) fn review_build(&self) -> Option<usize> {
        let target = self.review_return_target();
        let mut builds = self.definition.stages.get(..self.stage)?.iter().enumerate().rev()
            .take_while(|(_, stage)| !crate::lands(&stage.kind))
            .filter(|(_, stage)| stage.kind == StageKind::Build);
        builds.clone().find(|(_, stage)| Some(stage.id.as_str()) == target)
            .or_else(|| builds.next()).map(|(index, _)| index)
    }

    /// What the last review asked for, one item a line, from the brief it left for the build (ov-1978). Bullets and
    /// numbers are dropped; a finding in one paragraph is one item.
    pub fn open_items(&self) -> Vec<String> {
        // More than one reviewer: each names its own, and none is crowded out by the one before it (ov-2054).
        if self.rejections.len() > 1 {
            let lists: Vec<Vec<String>> = self.rejections.iter().map(|r| open_items_of(&r.summary)).collect();
            let mut kept = vec![0; lists.len()];
            let mut left = MAX_OPEN_ITEMS;
            while left > 0 && lists.iter().zip(&kept).any(|(list, n)| list.len() > *n) {
                for (list, n) in lists.iter().zip(kept.iter_mut()) {
                    if left > 0 && list.len() > *n { *n += 1; left -= 1; }
                }
            }
            return self.rejections.iter().zip(lists).zip(kept)
                .flat_map(|((r, list), n)| list.into_iter().take(n).map(|item| format!("{}: {item}", r.step))).collect();
        }
        open_items_of(self.brief.as_deref().unwrap_or_default())
    }

    pub fn review_restart_stage(&self) -> Option<usize> {
        if !self.can_start() || !self.rescope_due() { return None; }
        self.review_build()
    }

    /// Why the pending step waits to start: too little disk for a build (ov-1516), or too many of the
    /// user's processes for a build, test or landing check (ov-1501). The recorded hold belongs to the
    /// pending step even after a runner restart.
    pub fn start_wait(&self) -> Option<&str> {
        if !matches!(self.phase, Phase::Running | Phase::WaitingSlot) || self.pending.is_none() { return None; }
        let kind = &self.definition.stages.get(self.stage)?.kind;
        let reason = self.failure.as_deref()?.strip_prefix("resource hold: ")?;
        match kind {
            StageKind::Build if reason.starts_with(BUILD_DISK_WAIT) => Some(reason),
            StageKind::Build | StageKind::Check if reason.starts_with(PROCESS_LIMIT_WAIT) => Some(reason),
            StageKind::Run if self.group_of.is_some() && reason.starts_with(PROCESS_LIMIT_WAIT) => Some(reason),
            _ => None,
        }
    }

    /// Send-backs that count toward the limit: a person's send-back for a fold conflict does not.
    pub fn counted_send_backs(&self) -> usize {
        self.sent_back.len().saturating_sub(self.fold_returned.as_ref().map_or(0, |f| usize::from(f.send_backs)))
    }

    /// Plain words for a ticket that is back in the landing queue after its fold conflicted with main.
    /// Shown only while it waits: not yet queued, or queued into a group that has not started.
    pub fn fold_return_note(&self, state: &State) -> Option<&'static str> {
        let waiting = match self.phase {
            Phase::WaitingJoin => true,
            Phase::Joined => self.grouped_in.as_ref().and_then(|g| state.items.get(g))
                .is_some_and(|group| group.phase == Phase::Blocked),
            _ => false,
        };
        (self.goes_first() && waiting)
            .then_some("Waiting to land again after a conflict with main. It goes first in the landing queue.")
    }

    /// Count a return for a fold conflict. Past MAX_FOLD_RETURNS it fails at `build` with the conflict named, and
    /// answers true (ov-1542).
    pub(crate) fn count_fold_return(&mut self, build: usize, conflict: &str) -> bool {
        let f = self.fold_returned.get_or_insert_with(FoldReturned::default);
        f.first = true;
        f.rebase = true;
        if f.returns < MAX_FOLD_RETURNS {
            f.returns += 1;
            return false;
        }
        f.failed = true;
        self.stage = build;
        self.brief = Some(conflict.to_owned());
        let cause = format!("Landing conflicted with main {MAX_FOLD_RETURNS} times in a row. The last conflict: {conflict}");
        self.failure = Some(cause.clone());
        self.phase = Phase::Failed;
        self.reason = Some(format_reason(&self.definition.stages[build].id, &cause, None));
        true
    }

    /// Whether a fold conflict put this ticket at the front of the landing queue.
    pub fn goes_first(&self) -> bool { self.fold_returned.as_ref().is_some_and(|f| f.first) }

    /// The ticket was returned for a reason other than a fold conflict: it keeps no place at the front.
    pub(crate) fn clear_fold_return(&mut self) {
        if let Some(f) = &mut self.fold_returned { f.returns = 0; f.first = false; f.failed = false; f.rebase = false; }
    }

    /// Whether a send-back now answers a fold conflict that failed the ticket, so it spends none of the limit.
    pub fn fold_failed(&self) -> bool { self.fold_returned.as_ref().is_some_and(|f| f.failed) }

    pub fn landing_timeout(&self) -> Option<&str> {
        self.failure.as_deref().filter(|why| why.starts_with(LANDING_CHECK_TIMEOUT))
    }

    /// A landing group whose check failed only in the gate's own self-tests, each run twice (ov-2220). That says
    /// nothing against a member's work, so none goes back to its build: the group waits until it is retried.
    pub fn self_test_wait(&self) -> Option<&str> {
        if self.phase != Phase::Blocked || self.group_of.is_none() || self.pending.is_some() { return None; }
        self.failure.as_deref().filter(|why| why.starts_with(SELF_TEST_WAIT))
    }

    pub fn landing_hold(&self) -> Option<&str> {
        if self.phase != Phase::Blocked || self.group_of.is_none() { return None; }
        self.failure.as_deref().filter(|reason| reason.starts_with("Main CI is red"))
    }

    /// Why the run failed, or what its provider is keeping it waiting for.
    pub fn failed_reason(&self) -> Option<String> {
        (self.phase == Phase::Failed || self.at_limit() || self.outage_wait().is_some() || self.self_test_wait().is_some()).then(|| self.reason.clone().unwrap_or_else(|| {
            let step = &self.definition.stages[self.stage].id;
            let cause = self.failure.clone().or_else(|| self.group_failure.as_ref()
                .map(|detail| format!("{}: {}", detail.job, detail.first_line)))
                .unwrap_or_else(|| "The step did not pass.".into());
            let receipt = self.last_evidence.as_ref().map(|e| e.receipt.as_str());
            format_reason(step, &cause, receipt)
        }))
    }

    pub(crate) fn last_run(&self) -> RunRecord {
        RunRecord { phase: self.phase.clone(), run: self.stopped_from.as_ref().unwrap_or(&self.run).clone(),
            stop_run: self.stopped_from.as_ref().map(|_| self.run.clone()), pin: self.pin.clone(),
            fence: self.fence, candidate: self.candidate.clone(), tree: self.tree.clone(),
            models: self.models.clone(), reason: self.failed_reason().or_else(|| self.reason.clone())
                .or_else(|| self.cancel_reason.clone()),
            rework_history: self.rework_history.clone(), sent_back: self.sent_back.clone(),
            back_edges: self.back_edges.clone() }
    }
}

pub(crate) fn back_edge_failure(label: &str, limit: u8) -> String {
    format!("The step returned {label} and its back-edge limit of {limit} was reached.")
}

/// Reviews that may send a run back before it stops for a re-scope (ov-1978): the third "changes requested" stops it.
pub const RESCOPE_AFTER_ROUNDS: u8 = 3;
/// How a run stopped for a re-scope reads, first.
pub const RESCOPE_WAIT: &str = "Waiting for a re-scope:";
/// The most open items a wait line or an acceptance takes from one finding.
pub const MAX_OPEN_ITEMS: usize = 12;
/// The most of one open item kept, in bytes.
const MAX_OPEN_ITEM_BYTES: usize = 400;

pub fn open_items_of(finding: &str) -> Vec<String> {
    let lines: Vec<&str> = finding.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    // A heading line ("Changes needed:") that only introduces a list is not an item.
    let listed = lines.iter().filter(|l| bullet(l).is_some()).count();
    lines.into_iter()
        .filter_map(|line| match bullet(line) {
            Some(rest) => Some(rest),
            None if listed > 0 && line.ends_with(':') => None,
            None => Some(line),
        })
        .map(|item| {
            let item = item.split_whitespace().collect::<Vec<_>>().join(" ");
            if item.len() <= MAX_OPEN_ITEM_BYTES { return item; }
            let mut end = MAX_OPEN_ITEM_BYTES;
            while !item.is_char_boundary(end) { end -= 1; }
            format!("{}…", &item[..end])
        })
        .filter(|item| !item.is_empty())
        .take(MAX_OPEN_ITEMS)
        .collect()
}

/// The text of a list line, without its bullet or number: "- x", "* x", "• x", "1. x", "2) x".
fn bullet(line: &str) -> Option<&str> {
    for mark in ["- ", "* ", "• ", "– "] {
        if let Some(rest) = line.strip_prefix(mark) { return Some(rest.trim()); }
    }
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 || digits > 3 { return None; }
    let rest = &line[digits..];
    rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")).map(str::trim)
}

/// Why a run stops for a re-scope: its third round (ov-1978), or a gate's send-back limit reached first (ov-2029).
pub(crate) enum RescopeWhy { Rounds(u8), Limit(u8) }

/// The wait line of a run stopped for a re-scope: why, its open items, and the only verbs that restart it, a re-brief
/// or a split. Items past what a reason holds are counted, not said.
pub(crate) fn rescope_cause(item: &str, why: RescopeWhy, open: &[String]) -> String {
    let why = match why {
        RescopeWhy::Rounds(rounds) => format!("reviews requested changes {rounds} times"),
        RescopeWhy::Limit(limit) => format!("the review reached its send-back limit of {limit}"),
    };
    fitted(open, |items| {
        let items = if items.is_empty() { "none written; read the ticket's newest findings".to_owned() } else { items.join(" ") };
        format!("{RESCOPE_WAIT} {why}, so it is not sent back or retried again. Open items: {items}. \
            Restart it as a re-brief with `farcooler workflow rescope <workspace> {item}`, or as a split with \
            `farcooler workflow rescope <workspace> {item} --split`, which narrows it to the open items.")
    }, |n, text| format!("({n}) {text}"))
}

/// What the fresh agent of a re-scoped run is told (ov-1978): why it was re-scoped, and the open items now in its
/// acceptance. Items past what a brief holds are counted, not said: the ticket's acceptance has them all.
pub fn rescope_brief(rounds: u8, open: &[String], split: bool) -> String {
    let narrowed = if split { ", and its acceptance is narrowed to them (the lines it had are in a note on the ticket)" } else { "" };
    fitted(open, |items| {
        let items = if items.is_empty() { "Read the ticket's newest findings for them.".to_owned() } else { items.join("\n") };
        format!("Re-scoped after its reviews requested changes {rounds} times. You are a fresh agent on the same branch. \
            The open items the last review named are now in the ticket's acceptance{narrowed}. Close each of them, keep \
            what is right, run the checks your change reaches, and commit:\n{items}")
    }, |_, text| format!("- {text}"))
}

/// `say` of as many of `open` as fit in a reason, each written by `item`, with how many more were left out.
fn fitted(open: &[String], say: impl Fn(&[String]) -> String, item: impl Fn(usize, &str) -> String) -> String {
    let all: Vec<String> = open.iter().enumerate().map(|(n, text)| item(n + 1, text)).collect();
    for kept in (0..=all.len()).rev() {
        let mut items = all[..kept].to_vec();
        if kept < all.len() { items.push(format!("(and {} more on the ticket)", all.len() - kept)); }
        let text = say(&items);
        if text.len() <= MAX_REWORK_REASON_BYTES { return text; }
    }
    say(&[])
}

pub(crate) fn review_limit_cause(limit: u8) -> String {
    format!("The review rejected the candidate after reaching its send-back limit of {limit}.")
}

pub(crate) fn format_reason(step: &str, cause: &str, receipt: Option<&str>) -> String {
    let cause = cause.split_whitespace().collect::<Vec<_>>().join(" ");
    match receipt {
        Some(receipt) => format!("{step}: {cause} (receipt {receipt})"),
        None => format!("{step}: {cause}"),
    }
}

/// What a later step needs to know about an item that has left live state.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Archived {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_load: Option<StartLoad>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed: Option<CloseResolution>,
    pub phase: Phase,
    pub candidate: Option<String>,
    /// A group that landed: what the board needs to keep drawing it. Absent for tickets, and for
    /// archives written before groups were kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<ArchivedGroup>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run: Option<RunRecord>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<RunRecord>,
}
impl Archived {
    pub fn can_start(&self) -> bool {
        self.phase == Phase::Cancelled && self.group.is_none() && self.closed.is_none()
    }

    pub fn start_identity(&self, key: &str) -> (String, String) {
        if let Some(run) = &self.last_run { return (run.stop_run.as_ref().unwrap_or(&run.run).clone(), run.pin.clone()); }
        // Legacy archives have terminal status but no run binding. The archive itself
        // supplies an identity, still fenced by the command's expected revision.
        let identity = crate::digest(&("legacy-archive", key, self));
        (identity.clone(), identity)
    }
}
impl State {
    pub fn matches_start(&self, key: &str, run: &str, pin: &str) -> bool {
        if let Some(item) = self.items.get(key) { return item.run == run && item.pin == pin; }
        self.archive.get(key).is_some_and(|item| item.can_start()
            && item.start_identity(key) == (run.to_owned(), pin.to_owned()))
    }
}
/// A finished group's name, tickets and clock, kept so its landing stays on the board.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArchivedGroup {
    pub name: String,
    pub tickets: Vec<String>,
    pub pushed: Option<String>,
    pub since_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landing_ci: Option<LandingCi>,
}

/// CI on a commit actually pushed by an engine landing group.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum LandingCi {
    Green { observed_ms: i64 },
    Red {
        observed_ms: i64,
        /// First red commit in the first-parent history, when the boundary was observed.
        origin: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        inherited: Vec<String>,
    },
}
impl LandingCi {
    pub fn observed_ms(&self) -> i64 {
        match self {
            Self::Green { observed_ms } | Self::Red { observed_ms, .. } => *observed_ms,
        }
    }

    pub fn note(&self) -> Option<String> {
        match self {
            Self::Red { inherited, .. } if !inherited.is_empty() =>
                Some(format!("Landed with inherited CI failures in {}", inherited.join(", "))),
            _ => None,
        }
    }
}
impl State {
    pub(crate) fn set_red_main_fix(&mut self, item: &str, enabled: bool) -> Result<(), Refusal> {
        if !crate::valid_id(item) { return Err(Refusal::Invalid); }
        if enabled {
            let ticket = self.items.get(item).ok_or(Refusal::Missing)?;
            if ticket.group_of.is_some() || ticket.follows.is_some() || matches!(ticket.phase, Phase::Done | Phase::Cancelled) {
                return Err(Refusal::TicketControl("Only a live independent ticket can be marked as the red-main fix.".into()));
            }
            if let Some(current) = self.red_main_fix.as_deref().filter(|current| *current != item) {
                return Err(Refusal::TicketControl(format!("{current} is already marked as the red-main fix.")));
            }
            self.red_main_fix = Some(item.into());
        } else if self.red_main_fix.as_deref() == Some(item) {
            self.red_main_fix = None;
        }
        Ok(())
    }

    /// Copy each ticket's never-land mark onto its run.
    pub(crate) fn mirror_never_land(&mut self) {
        for (id, item) in &mut self.items { item.never_lands = self.never_land.contains(id); }
    }

    pub fn is_red_main_fix_group(&self, group: &Item) -> bool {
        self.red_main_fix.as_ref().is_some_and(|id| group.members.iter().any(|member| &member.item == id))
    }

    /// The marked ticket's group when it can take the landing target once it is free.
    pub fn waiting_red_main_landing(&self) -> Option<(&str, &Item)> {
        let ticket = self.items.get(self.red_main_fix.as_ref()?)?;
        let id = ticket.grouped_in.as_deref()?;
        let group = self.items.get(id)?;
        (group.phase == Phase::Blocked && group.stage == 0 && group.deciding.is_none()
            && group.pending.is_none() && group.candidate.is_none() && group.pushed.is_none())
            .then_some((id, group))
    }

    pub fn empty(workspace: String, epoch: u64) -> Self {
        Self { red_main_fix: None, never_land: BTreeSet::new(), grouping: None, schema: 1, workspace, epoch, revision: 0, items: BTreeMap::new(),
            seen: BTreeSet::new(), source_sequences: BTreeMap::new(), archive: BTreeMap::new() }
    }
}
/// Admission is trusted only after the runtime authenticates this capability.
/// Attribution strings on untrusted wire payloads must never construct this value.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Grant {
    Controller,
    Decision { principal: String },
    Operation { effect: String, run: String, fence: u64 },
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Input {
    pub schema: u32,
    pub id: String,
    pub workspace: String,
    pub expected_revision: u64,
    pub epoch: u64,
    pub source: String,
    pub source_sequence: u64,
    pub now_ms: i64,
    pub grant: Grant,
    pub command: Command,
    /// Store-stamped occupancy of other workspaces, persisted for deterministic replay.
    #[serde(default)]
    pub busy_resources: BTreeSet<String>,
    /// Store-stamped red CI holds by landing target, kept with the event for replay.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub landing_holds: BTreeMap<String, String>,
}
/// The one-minute load sample and strictest runner-wide load budget, in thousandths.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartLoad {
    pub sample_milli: Option<u64>,
    pub below_milli: Option<u64>,
}

/// Why a run ended outside the engine. Kept in the accepted event and archived run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub enum CloseResolution { Landed { sha: String }, Continued { item: String } }

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Command {
    Decide { item: String, call: String, fence: u64, policy_pin: String, result: crate::HookResult },
    Advance,
    /// Refresh waiting landing groups from the owner's published definition. Build evidence keeps its original pin.
    RefreshGroups { definition: Definition, policy_pin: String },
    /// Legacy publication event, retained for replay.
    RepinPending { item: String, effect: String, policy_pin: String, definition: Option<Box<Definition>> },
    /// Move quiescent runs to a selected publication. A true entry restarts the ticket
    /// from the first step. A landing group with a true entry starts over with its tickets, or releases them when one
    /// of them restarts too. `why` says why each true entry restarts; events from before ov-1906 have none.
    AdoptPublication { definition: Definition, policy_pin: String, items: BTreeMap<String, bool>,
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] why: BTreeMap<String, String> },
    /// Remember the step each run was in when a publication changed it (`Item::changed_step`), or forget it.
    NoteChangedSteps { steps: BTreeMap<String, Option<String>> },
    Enqueue { item: String, definition: Definition, policy_pin: String,
        resource: String, dependencies: BTreeSet<String>, initial_candidate: Option<String> },
    Approve { item: String, run: String, pin: String, candidate: Option<String> },
    Review { item: String, run: String, evidence: Evidence, passed: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")] reason: Option<String> },
    Observe { item: String, effect: String, run: String, fence: u64, outcome: Outcome },
    /// `reason` is why, kept on the run when the runtime or a person gives one (ov-1047).
    Cancel { item: String, #[serde(default, skip_serializing_if = "Option::is_none")] reason: Option<String> },
    /// A controller records work finished outside the run. The runtime verifies the landing first.
    Close { item: String, resolution: CloseResolution },
    /// A controller runs a failed item's step again, within `MAX_RETRIES`.
    Retry { item: String },
    Hold { item: String },
    ResumeTicket { item: String },
    SetRedMainFix { item: String, enabled: bool },
    /// Mark a ticket never to land, or remove the mark (ov-1652).
    SetNeverLand { item: String, enabled: bool },
    /// A later look found CI green on the commit a landing group pushed and was judged red for (ov-1618).
    MainGreen { item: String, sha: String },
    /// Rebuild after an exhausted review, on the same checkout with fresh gate and step retry allowances.
    RestartReview { item: String },
    /// Restart a run stopped for a re-scope (ov-1978) at its build, in the same worktree and branch, with a fresh agent
    /// told `brief`: the open items it now has as acceptance. Its review rounds and the gate's allowance start again.
    Rescope { item: String, brief: String },
    /// The orchestrator queues a ticket waiting at its `Join` step into the open group.
    Queue { item: String },
    /// Record why a landing preflight could not finish for a waiting ticket.
    HoldQueue { item: String, reason: String },
    /// A conflict with the landing target returns a waiting candidate to build without spending a back edge.
    /// Older runners also recorded successful rebases here. Those events still replay.
    RefreshJoin { item: String, previous: String, base: String, result: JoinRefresh },
    /// The orchestrator pulls a ticket out of its group, any time before the group pushes (ov-1600).
    Leave { item: String },
    /// The orchestrator moves a tracker-only ticket to a column: one of its steps, or `done` or `cancelled`.
    Move { item: String, to: String },
    /// The orchestrator starts a run on a tracker-only ticket: the same item takes a real definition.
    /// `models` picks a model for a build step, by step id, from the ones the definition lists (ov-966).
    Start { item: String, definition: Definition, policy_pin: String, resource: String,
        #[serde(default, skip_serializing_if = "Option::is_none")] start_load: Option<StartLoad>,
        dependencies: BTreeSet<String>, initial_candidate: Option<String>,
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] models: BTreeMap<String, String>,
        /// The worktree the run makes and works in (ov-967). `None` keeps the runtime's private tree.
        #[serde(default, skip_serializing_if = "Option::is_none")] tree: Option<Box<RunTree>>,
        /// Tickets at rest that follow this run instead of having runs of their own (ov-970).
        #[serde(default, skip_serializing_if = "Vec::is_empty")] with: Vec<String>,
        /// Mark the ticket never to land as its run starts (ov-1652). `false` leaves a mark it already has.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")] never_land: bool },
    Resolve { item: String, effect: String, run: String, fence: u64, outcome: Outcome },
    /// The orchestrator moves a queued, failed or running ticket to another of its step's listed models, in the same
    /// worktree (ov-1515). `step` left out is the step the run is at, or the build before it. A running agent of
    /// that step is stopped first; a failed run runs again.
    SetModel { item: String, model: String, #[serde(default, skip_serializing_if = "Option::is_none")] step: Option<String> },
    /// The runtime compared a kept person pass with the run's rebuilt candidate (ov-1687; `State::pass_checks`).
    /// `unchanged`: the candidate's change to the paths routed to the person, against its own base, is the approved
    /// one's (ov-1954), so the pass carries over. Either way the card shows `range_diff`. `bases` are where the two
    /// changes start, and `changed` the routed files that differ, at most `MAX_CARRY_CHANGED_PATHS`; events from
    /// before ov-1954 have neither.
    CarryPass { item: String, run: String, step: String, approved: String, candidate: String, unchanged: bool, range_diff: String,
        #[serde(default, skip_serializing_if = "Option::is_none")] bases: Option<CarryBases>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")] changed: Vec<String> },
    /// The orchestrator sends a run back to its last build step, with a reason the agent is told (ov-968).
    SendBack { item: String, reason: String },
    /// The orchestrator closes a Failed run whose work is already on the target branch: the ticket lands with
    /// `commit` (ov-1231). The reducer cannot read a remote, so the runtime proves `commit` is an ancestor of the
    /// target on the remote before it submits this, and the reducer holds only to the shape of the claim.
    Land { item: String, commit: String },
    /// The orchestrator reopens a closed ticket: it comes back under its own name as a ticket at rest, on
    /// `definition`, the tracker-only template at the column it reopens in (ov-968).
    Reopen { item: String, definition: Definition, policy_pin: String, resource: String },
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum JoinRefresh {
    Rebased { candidate: String },
    Conflict { paths: Vec<String> },
}
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Evidence {
    pub candidate: String,
    pub manifest: String,
    pub receipt: String,
    pub policy_pin: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Outcome {
    Hook(crate::HookResult),
    /// CI facts are authenticated operation input, so the pure rule sees the same facts on replay.
    CiResult { label: String, evidence: Evidence, run: Option<CiRun>, #[serde(default, skip_serializing_if = "Option::is_none")] failure: Option<GroupFailure>,
        #[serde(default, skip_serializing_if = "Option::is_none")] landing_ci: Option<LandingCi> },
    /// A fold receipt carries conflict paths into the next build, including after recovery.
    FoldConflict { evidence: Evidence, #[serde(default)] files: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")] members: Option<Vec<String>> },
    /// A fold that sorted its members in one pass (ov-1477): which don't apply in order, and which have nothing
    /// left to land. The rest applied cleanly. `FoldConflict` stays for receipts and events from before.
    FoldSorted { evidence: Evidence, returns: Vec<FoldReturn>, landed: Vec<String> },
    /// Digest-verified gate diagnostics and the members whose changed paths they name.
    /// An empty member list takes the published anonymous-failure route.
    GateRejected { evidence: Evidence, members: Vec<String>, brief: String, failure: GroupFailure },
    /// A review asked for changes. `broken`: the reviewer says the change doesn't work at all, so the run goes back at
    /// once instead of after the other reviews of the commit (ov-2054). Events from before that have no `broken`, and
    /// went back at once.
    ReviewRejected { evidence: Evidence, summary: String, receipt: String,
        #[serde(default, skip_serializing_if = "Option::is_none")] broken: Option<bool> },
    Passed(Evidence), Rejected(Evidence), RejectedWithDetails(Evidence, GroupFailure), RejectedWithBrief(Evidence, String), Labeled(String, Evidence), SafeFailure,
    LabeledWithReason { label: String, evidence: Evidence, reason: String },
    /// A `SafeFailure` that says why, in a sentence kept on the run as its `failure` (ov-1058).
    SafeFailureBecause(String),
    /// A native builder was ended and verified quiescent before it produced tokens.
    BuildStartupTimeout,
    /// A safe failure backed by a durable settlement journal.
    SafeFailureWithReceipt { reason: Option<String>, receipt: String },
    /// A temporary resource refusal; retry without spending an attempt or a back-edge.
    ResourceHold(String),
    /// The group reached Push, but red main stopped it before send intent.
    LandingHeld,
    /// A group's gate failed only in its own self-tests, which it had already run again (ov-2220): the step and
    /// its log. The group waits for a Retry.
    SelfTestsHeld(String),
    /// The runner would not start the step's program until a person fixes something on the host, and says
    /// what (ov-1511). The run fails at once without spending an attempt, and the Retry that follows is free.
    LaunchRefused(String),
    /// The step's agent is at its provider's usage or rate limit (ov-1515): `harness` is the one that said so and
    /// `reason` says until when. The step moves to its fallback model, if the workflow names one on another
    /// harness; otherwise it fails at once, spending no attempt, and the Retry that follows is free.
    /// `lifts_ms` is that time, where the runner could read it.
    UsageLimit { harness: String, reason: String, #[serde(default, skip_serializing_if = "Option::is_none")] lifts_ms: Option<i64> },
    /// The step's agent turn ended on a provider outage, and this is its reason (ov-1686). The step waits and runs
    /// again, spending no attempt.
    ProviderOutage(String),
    Interrupted, Uncertain,
    /// A fenced recovery check could not establish what happened.
    UncertainBecause(String),
    Stopped { operation: String, receipt: String } }
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum EffectKind { Decide { policy: crate::ScriptPolicy, input: Box<crate::HookInput> }, Execute(StageKind), Stop { operation: String } }
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Effect {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restart: Option<String>,
    /// A replacement Provision or first Build works with the existing checkout.
    #[serde(default, skip_serializing_if = "is_false")]
    pub reuse_checkout: bool,
    pub id: String,
    pub item: String,
    pub run: String,
    pub epoch: u64,
    pub fence: u64,
    pub resource: String,
    pub definition_pin: String,
    pub policy_pin: String,
    pub candidate: Option<String>,
    /// A group's tickets and the candidates they joined with, so none is resolved again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub members: Vec<Member>,
    pub kind: EffectKind,
    pub operation: OperationSpec,
    pub created_ms: i64,
    /// A build step's model, from the item's record (ov-966), so a launch reads it from the effect alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// `model` was chosen after Start (`Item::moved`), so nothing else picks over it (ov-1515).
    #[serde(default, skip_serializing_if = "is_false")]
    pub model_chosen: bool,
    /// The item's named worktree (ov-967), so every step finds the tree from the effect alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tree: Option<RunTree>,
    /// A build step only: why the run was sent back to it (ov-968), so the launch says so from the effect alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brief: Option<String>,
    /// The tickets that follow this item's run (ov-970), so the agent is told every ticket it works.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub with: Vec<String>,
    /// The exact failed run, carried by the rerun and subsequent CI look effects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ci_retry: Option<CiRetry>,
    /// The machine limits the run's workflow sets (ov-1662), as the variables the step's processes read, so a
    /// recovery rebuilds the same command from the effect alone.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub machine_env: BTreeMap<String, String>,
    /// Another review has already rejected `candidate`, so the run goes back to its build whatever this step answers
    /// (ov-2054). Uncommitted files in the tree, which that reviewer may have left, then don't stop the step.
    #[serde(default, skip_serializing_if = "is_false")]
    pub rejected: bool,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Transition {
    pub state: State,
    pub effects: Vec<Effect>,
    /// Delivery metadata never participates in eligibility or approval.
    pub notices: Vec<String>,
}

/// Accepted borrowed text and the exact authenticated observation it describes.
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReworkDecision {
    pub id: String,
    pub principal: String,
    #[typeshare(serialized_as = "I54")]
    pub revision: u64,
    pub run: String,
    pub definition_pin: String,
    pub evidence: Evidence,
    pub iteration: u8,
    pub reason: String,
}
pub const MAX_REWORK_REASON_BYTES: usize = 4096;
pub fn valid_rework_reason(reason: &str) -> bool {
    !reason.trim().is_empty() && reason.len() <= MAX_REWORK_REASON_BYTES
        && !reason.chars().any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
}

/// How every brief that asks a builder to bring its branch onto a base says to do it (ov-2010): the landing replays
/// the branch's own commits, so a conflict settled only in a merge commit of the base would come back each time.
pub const REBASE_NOT_MERGE: &str = "Use `git rebase`, not `git merge`: keep the branch linear, its own commits on top of the base, with no merge commits.";

/// A member a fold could not apply in order (ov-1477).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoldReturn {
    pub item: String,
    /// The tickets folded before it whose changes it hit. Empty: it doesn't apply to the target itself.
    pub with: Vec<String>,
    /// Where its own commits conflicted, and nothing any other member conflicted in.
    pub files: Vec<String>,
}

/// The builder's instructions after a landing conflict.
pub fn rebase_conflict_brief(base: &str, paths: &[String]) -> String {
    let mut brief = format!("Rebase your existing work onto landing base {base}, resolve the conflicts, run the affected tests, and commit the result. {REBASE_NOT_MERGE} Conflicting paths: {paths:?}");
    if brief.len() > MAX_REWORK_REASON_BYTES {
        let mut end = MAX_REWORK_REASON_BYTES - '…'.len_utf8();
        while !brief.is_char_boundary(end) { end -= 1; }
        brief.truncate(end);
        brief.push('…');
    }
    brief
}

/// Each step's back-edge budget, including unused and zero-limit steps.
pub fn back_edge_budgets(item: &Item) -> BTreeMap<String, BackEdgeBudget> {
    item.definition.stages.iter().map(|stage| (stage.id.clone(), BackEdgeBudget {
        used: item.back_edges.get(&stage.id).copied().unwrap_or(0), limit: stage.limit,
    })).collect()
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackEdgeBudget { pub used: u8, pub limit: u8 }

/// Why a run stopped for a re-scope refuses Retry, RestartReview, SendBack, Start and a model move (ov-1978, ov-2029).
pub const RESCOPE_NOT_RETRY: &str = "This run's reviews reached their limit, so a retry would only send it round the same loop again. \
    Restart it as a re-brief, `farcooler workflow rescope <workspace> <key>`, which puts the open items in its acceptance, \
    or as a split, `farcooler workflow rescope <workspace> <key> --split`, which narrows its acceptance to them.";

#[cfg(test)]
mod rebase_brief_tests {
    /// The brief a landing conflict sends back says rebase, not merge (ov-2010), and still names the paths.
    #[test]
    fn a_landing_conflict_brief_says_rebase_not_merge() {
        let brief = super::rebase_conflict_brief(&"b".repeat(40), &["shared.txt".into()]);
        assert!(brief.starts_with("Rebase ") && brief.contains(super::REBASE_NOT_MERGE) && brief.ends_with("[\"shared.txt\"]"), "{brief}");
    }
}
