//! What a device that isn't the owner's may do with each method (ov-716):
//! one ruling per row of the protocol's method table, by a match with no
//! wildcard, so a method added later doesn't compile until someone rules on
//! it. `people::gate` enforces these; `reports/ov-716/matrix.md` gives each
//! one's reasons and evidence.

use farcooler_protocol::method::Method as M;

/// A member's device's say over one method, and a released device's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ruling {
    /// A read at Read scope. Members read everything (ov-637). A released
    /// device reads nothing (the owner, 25 Oct, ov-758): every call from
    /// one is refused, this ruling's included.
    Reads,
    /// The caller's own line, login, rep or connectors only, checked by the
    /// handler (`may_sign_in`, `may_start_rep`, `may_set_connectors`, the
    /// connection's own `authorized_keys` line).
    Own,
    /// A member's to call, written under their name (ov-707), within the
    /// gate's rules for panes: a rep is its member's, an orchestrator its
    /// lead's, and another person's lane only answered and stopped (ov-716
    /// rule 5, `refuse_someone_elses_lane`), while a pane of their own is
    /// theirs (ov-633).
    Members,
    /// A person's own read state and attention: what's read, reviewed, seen
    /// and watched. Every member's to call, and kept per person (ov-716 rule
    /// 1, ov-740, `people::reader_of`): a member's mark is theirs and leaves
    /// the owner's alone, and the owner's leaves theirs: the owner's look at
    /// a member's failed turn leaves it on their Needs You, and the owner's
    /// screen holds back only the owner's push (ov-744).
    ///
    /// Whose marks a call reads and writes is its caller's person
    /// (`caller_person`, ov-747): a device's own, and on the local socket
    /// its pane's. A pane on a member's login reads and writes that
    /// member's; anything else on the socket, the owner's. A rep's pane
    /// reads its member's and writes none, these four being no messenger's
    /// (`rep_may`).
    PerPerson,
    /// The plan layer: the ranking, a theme, a ticket, an agent, a ruling or a landing.
    /// Every member's to change, written under their
    /// name (ov-707), and a rep's on its member's behalf, written under the
    /// member's (`stamp_rep`). The owner, 24 Oct (ov-736), reversing ov-637:
    /// a team works on one plan through one orchestrator.
    Plan,
    /// Decided by what the payload asks (`people::gate`): a workspace
    /// setting (the owner's, or a Maintainer's for the four that don't act
    /// as the owner, ov-784), a pane made the orchestrator, members' logins
    /// lent, a shell line enrolled, the owner's device bound or revoked
    /// (ov-719).
    ByPayload,
    /// The workspace's lead's and the owner's (R-54, ov-637).
    Lead,
    /// A workspace's charter, edited (ov-757): the owner's, the workspace's
    /// lead's and a Maintainer's (`people::may_edit_charter`). A rep never
    /// edits it (`rep_may`); it asks the orchestrator.
    Charter,
    /// A workspace's name and key prefix (ov-784): the owner's and a
    /// Maintainer's (`people::maintains`), never a lead's for being one. A
    /// rep never changes them (`rep_may`).
    Maintains,
    /// Acting on a workspace's engine runs (ruling R-107, ov-1000): the
    /// owner's, a Maintainer's on any workspace, and the lead's on theirs
    /// (`people::acts_on_runs`), from their own device or shell, and the
    /// lead's orchestrator's (ov-999). Admission asks again when the engine
    /// uses the command (`Admission::permits`). A rep never does (`rep_may`).
    Engine,
    /// Deciding a gate (approve, or a review's verdict): every member's to
    /// send, and the engine's to take only from whoever holds the name the
    /// gate waits on (ov-1002): `owner`, `member:<handle>` or
    /// `role:maintainer`, picked by admission from the caller, never the wire
    /// (`workflow_deciders`). A rep never does (`rep_may`).
    Decision,
    /// The owner's alone, refused `not_yours`, for the reason given.
    Owners(Why),
}

/// Why a method is the owner's alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// It posts to GitHub with the runner's `gh` login, the owner's (ov-637).
    PostsAsTheOwner,
    /// It deletes or reshapes a workspace, or sets up the runner itself
    /// (ov-637, ov-716).
    Reshapes,
    /// It deletes the owner's files (ov-716).
    Destroys,
    /// It gives a member a role (ov-757): a member admin could otherwise
    /// make themselves a Maintainer.
    Grants,
    /// It reports the owner's own device's crash (ov-797): a member's phone
    /// sends none, and the runner files none from one.
    OwnersDevice,
}

/// The ruling on `method`. See `Ruling`.
pub fn member_ruling(method: M) -> Ruling {
    use Ruling::*;
    match method {
        M::WorkspaceSetWorkflow | M::WorkflowSettle | M::WorkflowResolveCancellation => Owners(Why::Reshapes),
        M::WorkflowApprove | M::WorkflowReview => Decision,
        M::WorkflowEnqueue | M::WorkflowCancel | M::WorkflowResolve | M::WorkflowRetry | M::WorkflowHold | M::WorkflowResumeTicket | M::WorkflowSetRedMainFix | M::WorkflowQueue
        | M::WorkflowLeave | M::WorkflowTrack | M::WorkflowMove | M::WorkflowStart | M::WorkflowSendBack | M::WorkflowSetModel | M::WorkflowClose | M::WorkflowLanded | M::WorkflowReopen
        | M::WorkflowPropose | M::WorkflowDrafts | M::WorkflowPause | M::WorkflowResume | M::WorkflowAnswer => Engine,
        M::HostGet
        | M::HostHealth
        | M::DaemonVersion
        | M::ThemeList
        | M::RepositoryList
        | M::WorktreeList
        | M::TerminalList
        | M::BranchList
        | M::LayoutList
        | M::ChangesInbox
        // Its `gh` fill is a member's, not a released device's (`may_fill_prs`).
        | M::StackGet
        | M::NeedsYouList
        | M::ReportGet
        | M::UsageReport
        | M::UsageTask
        | M::TaskList
        | M::TaskGet
        | M::TaskGetByKey
        | M::TaskSearch
        | M::TaskNotes
        | M::BoardThemeList
        | M::PlanGet
        | M::PlanEvents
        | M::LandingList
        | M::PlanSections
        | M::PlanAgents
        | M::WorkspaceList
        | M::WorkspaceChats
        | M::WorkspaceCheckInShow
        | M::ClientList
        | M::MemberList
        // Who changed what about the people here (ov-757).
        | M::MemberEvents
        // The charter (ov-755): the owner, a member and a member's rep
        // (`rep_may`) read it.
        | M::WorkspaceCharter => Reads,

        // A device's own step-up (ov-856): a nonce, its key, and an approval
        // that `step_up_rpc` holds to the same person.
        M::CeremonyAuthority | M::AuthChallenge
        | M::ClientSetStepUpKey
        | M::ClientApproveStepUp
        // A Mac's ask for its person's phone to approve an action, and that
        // phone's answer (ov-858): `approvals` holds each to the same person.
        | M::ApprovalAsk
        | M::ApprovalList
        | M::ApprovalGrant
        | M::ApprovalStatus
        | M::ApprovalDeny
        // This browser's own session key, under its own passkey (ov-1899).
        | M::ClientEnrollSession
        // That key, kept, by proof its phone's hardware holds it (ov-2167).
        | M::ClientKeepSession
        // One of its own, or of a device its person manages: the call asks.
        | M::ClientRevokeSession
        | M::ClaudeSignIn
        | M::ClaudeSignInFinish
        | M::ClaudeSignInCancel
        | M::ClaudeSignOut
        // Their own rep; only the owner starts anyone's (ov-716 rule 3).
        | M::RepStart
        | M::MemberConnectors => Own,

        // Reads above Read scope: paths, screens, files and diffs.
        M::RepositoryRootList
        | M::WorktreeFileSearch
        | M::WorktreeListDir
        | M::WorktreeReadFile
        | M::WorktreeGrep
        | M::TerminalScreen
        | M::TerminalAttach
        // An engine run's state, and its agent's terminal, read-only (ov-1000):
        // members are collaborators (the owner, 25 Oct). A member's own lead's
        // orchestrator pane drives the rest (ov-999, `Rpc::engine_caller`).
        | M::WorkflowGet
        | M::WorkflowWatch
        | M::TerminalAgentSubscribe
        | M::AgentRows
        | M::AgentRowsFollow
        | M::AgentImage
        | M::AgentFile
        | M::ChangesChangeSet
        | M::ChangesCommitFiles
        | M::ChangesFileDiff
        // Reads GitHub on the owner's `gh`, and writes nothing there.
        | M::PrRefresh
        | M::RepositoryLanding
        | M::RepositorySurvey
        // Lanes and panes: a member's own, under their own login.
        | M::WorktreeCreate
        | M::WorktreeHide
        | M::WorktreeUnhide
        | M::WorktreeReorder
        | M::WorktreeHydrateLfs
        | M::WorktreeAssign
        | M::TerminalCreate
        | M::TerminalResize
        | M::TerminalRename
        | M::TerminalDismissLost
        // Acting on a pane: `gate`'s rules for reps and the orchestrator.
        | M::TerminalWrite | M::TerminalWriter
        | M::TerminalPasteFile
        | M::TerminalStop
        | M::TerminalRestart
        | M::TerminalRemove
        | M::TerminalDraftPrompt
        | M::TerminalTell
        | M::TerminalDraftWithdraw
        | M::TerminalCompose
        | M::TerminalInterrupt
        | M::TerminalSendNow
        | M::TerminalBringDraft
        | M::TerminalAgentAnswer
        | M::MessageSend
        // Stopping an agent, as a person asks the orchestrator to: anyone's
        // who can dispatch one. A pane is gated as `terminal.stop` is.
        | M::AgentStop
        // Shared records of review and tiling, which change no one's work.
        | M::ChangesSetBase
        | M::LayoutSplit
        | M::LayoutMove
        | M::LayoutResize
        | M::LayoutBreak
        | M::LayoutRename
        | M::LayoutViewport
        | M::LayoutPreset
        | M::LayoutCycle
        | M::LayoutFocus
        | M::LayoutZoom
        | M::LayoutSwap
        | M::LayoutGroupSelect
        // The task layer, theirs to make (ov-637).
        | M::TaskCreate
        | M::TaskUpdate
        | M::TaskSetStatus
        | M::TaskReorder
        | M::TaskNote
        | M::TaskBlock
        | M::TaskSetWait
        | M::TaskSetLine
        | M::TaskWorker
        | M::TaskMove
        // A workspace made only adds (ov-716 rule 2). Removing a member is
        // a runner admin's, member or owner (rule 4), by scope.
        | M::WorkspaceCreate
        | M::WorkspaceCheckInDisable
        // The owner, the workspace's lead or a Maintainer (ov-1875): the
        // handler tells which, as it does who may disable.
        | M::WorkspaceCheckInEnable
        | M::MemberRemove => Members,

        M::WorkspaceMarkRead
        | M::WorkspaceChatRead
        | M::ChangesMarkRead
        | M::TerminalSeen
        | M::TerminalWatching => PerPerson,

        M::WorkspaceSetSettings | M::TerminalSetRole | M::MemberSetOwnLogin => ByPayload,
        // A runner admin's, but no shell line, and not the owner's devices;
        // a device enrolled is nobody's until bound (ov-719).
        M::ClientEnroll | M::ClientRevoke | M::MemberSet => ByPayload,

        M::WorkspaceStartOrchestrator => Lead,

        M::WorkspaceSetCharter => Charter,

        M::WorkspaceRename | M::WorkspaceSetPrefix => Maintains,

        M::LineOrder
        | M::BoardThemeCreate
        | M::BoardThemeUpdate
        | M::BoardThemeCards
        | M::BoardThemeMove
        | M::LineSet
        | M::AgentRecord
        | M::AgentWork
        | M::AgentEnd
        | M::RulingAdd
        | M::RulingSet
        | M::RulingKeepAll
        | M::LandingClose => Plan,

        M::PrReady | M::PrThreadReply => Owners(Why::PostsAsTheOwner),

        // A role is the owner's alone to give.
        M::MemberSetRole => Owners(Why::Grants),
        // An access or a cap is the runner's own socket's, or a device's that
        // an Admin or the Owner signed for: the scope gate lets nothing else
        // by, and `person_access_change` decides who may change whom (ov-856).
        M::MemberSetAccess | M::ClientSetCap => Members,

        M::CrashReport => Owners(Why::OwnersDevice),

        M::WorkspaceCheckInHolds
        | M::WorkspaceCheckInResolveHold
        | M::WorkspaceDelete
        | M::WorkspaceWriteCharter
        | M::RepositoryRootAdd
        | M::RepositoryRootRemove
        | M::RepositoryRegister
        | M::SettingsSetBranchPrefix
        | M::SettingsSetProjector
        | M::ThemeUpsert
        | M::ThemeDelete
        | M::DaemonShutdown => Owners(Why::Reshapes),

        M::WorktreeRemove => Owners(Why::Destroys),
    }
}
