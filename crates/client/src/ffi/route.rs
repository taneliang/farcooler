//! The names an app passes `farcooler_client_call`, one per wire method.
//!
//! In its own file, outside `#[cfg(test)]`, so the exhaustive match below is
//! compiled into every build (ov-171). `dispatch` matches wire names as
//! strings and the compiler cannot check those; this match is the half it can.

use farcooler_protocol::method::Method;

/// The name an app passes `farcooler_client_call` to reach each wire method,
/// or `None` where no app can.
///
/// A match on `Method` with no wildcard, so a method added to the protocol's
/// table does not build here, in any profile, until somebody decides whether
/// apps reach it. It was test-only (ov-115), so `cargo build` and a release
/// build passed a method nobody had decided on; `dispatch`'s last arm now
/// calls it, which is what keeps it in every build. Deciding `None` is
/// allowed; forgetting is not. `every_route_has_an_arm` then calls each name.
pub(super) fn route(method: Method) -> Option<&'static str> {
    match method {
        Method::WorkspaceSetWorkflow | Method::WorkflowEnqueue | Method::WorkflowGet | Method::WorkflowApprove | Method::WorkflowResolveCancellation | Method::WorkflowCancel | Method::WorkflowResolve | Method::WorkflowRetry | Method::WorkflowHold | Method::WorkflowResumeTicket | Method::WorkflowSetRedMainFix | Method::WorkflowQueue | Method::WorkflowLeave | Method::WorkflowSettle | Method::WorkflowTrack | Method::WorkflowMove | Method::WorkflowStart | Method::WorkflowSendBack | Method::WorkflowSetModel | Method::WorkflowClose | Method::WorkflowLanded | Method::WorkflowReopen | Method::WorkflowPropose | Method::WorkflowDrafts | Method::WorkflowCutover | Method::WorkflowReview | Method::WorkflowWatch | Method::WorkflowPause | Method::WorkflowResume | Method::WorkflowAnswer => None,
        // The files an agent sends (ov-1509): only the browser draws them yet.
        Method::AgentFile => None,
        // The web's Plan (ov-1758), through `Session::workflow_call`; the other apps read `plan.get`.
        Method::PlanSections => None,
        // An arm under its own wire name.
        Method::HostHealth
        | Method::DaemonVersion
        | Method::RepositoryRegister
        | Method::RepositoryRootList
        | Method::RepositoryRootAdd
        | Method::RepositoryRootRemove
        | Method::WorktreeCreate
        | Method::WorktreeHide
        | Method::WorktreeHydrateLfs
        | Method::WorktreeUnhide
        | Method::WorktreeRemove
        | Method::BranchList
        | Method::WorktreeFileSearch
        | Method::TerminalCreate
        | Method::TerminalScreen
        | Method::TerminalWrite
        | Method::TerminalResize
        | Method::TerminalStop
        | Method::TerminalSeen
        | Method::TerminalRemove
        | Method::TerminalDismissLost
        | Method::TerminalRestart
        | Method::TerminalAgentSubscribe
        | Method::TerminalDraftPrompt
        // Withdraw a draft held behind a dialog (ov-385).
        | Method::TerminalDraftWithdraw
        | Method::TerminalAgentAnswer
        | Method::ChangesChangeSet
        | Method::ChangesCommitFiles
        | Method::ChangesFileDiff
        | Method::ChangesSetBase
        | Method::ChangesMarkRead
        | Method::ChangesInbox
        | Method::StackGet
        | Method::PrRefresh
        | Method::ThemeUpsert
        | Method::ThemeDelete
        | Method::SettingsSetBranchPrefix
        | Method::ClientList
        | Method::ClientEnroll
        | Method::ClientRevoke
        // A phone's "Make a New Key" (ov-569).
        | Method::ClientRekey
        // A lane's pull request marked ready, and a review thread replied to,
        // as the runner's gh login (ov-317).
        | Method::PrReady
        | Method::PrThreadReply
        | Method::WorktreeReorder
        | Method::TaskList
        | Method::TaskGet
        | Method::TaskNote
        | Method::TaskReorder
        // Read state on the runner (ov-113): a phone opens a ticket, and
        // the Unread section is built from what comes back.
        | Method::WorkspaceMarkRead
        | Method::WorkspaceStartOrchestrator
        | Method::TerminalWatching
        // A worktree's files and the runner's read-only folders, read-only
        // (ov-259).
        | Method::WorktreeListDir
        | Method::WorktreeReadFile
        | Method::UsageTask
        // The plan layer's two reads (ov-274), behind `board_plan`.
        | Method::PlanGet
        | Method::PlanEvents
        | Method::LandingList
        // A terminal's agent rows (ov-366), for the native views (ov-372).
        | Method::AgentRows
        | Method::AgentRowsFollow
        // A prompt's images on its turn row (ov-454).
        | Method::AgentImage
        // The native view's composer (ov-372), and its Stop and Send Now (ov-368).
        | Method::TerminalCompose
        | Method::TerminalInterrupt
        | Method::TerminalSendNow
        // Bring Here (ov-369).
        | Method::TerminalBringDraft => Some(method.name()),
        // The owner's two marks on a ruling (ov-333): Keep, and Keep All.
        // `ruling.set` is a phone's only as `ruling.keep`: it can't reverse or
        // settle any other way. Reversing is a request to the orchestrator,
        // which goes as a message (`terminal.tell`).
        Method::RulingSet => Some("ruling.keep"),
        Method::RulingKeepAll => Some(method.name()),
        Method::ThemeList => Some("themes"),
        Method::RepositoryList => Some("repositories"),
        Method::NeedsYouList => Some("needs_you"),
        Method::WorktreeList | Method::TerminalList => Some("fleet"),
        // `host` is `host.health` with this client's build beside it.
        Method::HostGet => None,
        // A browser's session key (ov-1899): crates/web calls these through
        // `Session`, and no other client has a passkey to spare a touch.
        Method::ClientEnrollSession | Method::ClientRevokeSession => None,
        // The Mac app owns the local daemon's lifecycle, through the CLI.
        Method::DaemonShutdown => None,
        // The title bar's message to a terminal orchestrator (ov-214): a phone
        // has no title bar. Ask the Orchestrator's paste (ov-184,
        // `terminal.draft_prompt`) is routed above, for the phones' task screen
        // (ov-241).
        Method::TerminalTell => None,
        // Agents and their orchestrator, through the CLI (ov-455): the apps
        // read messages as the card's notes.
        Method::MessageSend => None,
        // The projector's setting, gone (ov-830): a runner serves rows to
        // whoever views a pane. Kept on the runner for apps from before.
        Method::SettingsSetProjector => None,
        // Who's on a runner and whose Claude account it runs on (ov-508), for
        // the phones' runner settings. A member's Talk starts their own rep
        // (ov-526), which the runner refuses for anyone else's. Adding and
        // removing people stay the CLI's.
        Method::MemberList | Method::RepStart => Some(method.name()),
        Method::MemberSet | Method::MemberRemove => None,
        // A runner admin's switches, in the phones' runner settings (ov-652).
        Method::MemberSetOwnLogin => Some(method.name()),
        // A member's rep connectors (ov-586): the CLI's for now
        // (`member connectors`); no app sets them yet.
        Method::MemberConnectors => None,
        // A member signs in to Claude from their own device (ov-584).
        Method::ClaudeSignIn | Method::ClaudeSignInFinish | Method::ClaudeSignInCancel | Method::ClaudeSignOut => {
            Some(method.name())
        }
        // The first run's survey and charter (ov-519): the Mac's, through the
        // CLI (`repo survey`, `workspace write-charter`), like starting one.
        Method::RepositorySurvey | Method::WorkspaceWriteCharter => None,
        // A workspace's charter (ov-755): the Mac's sheet, through the CLI.
        // No phone surface has one yet.
        Method::WorkspaceCharter => None,
        // The owner's role picker on the phones' People (ov-784). The people
        // log and the charter's edit stay the CLI's and the Mac's: no phone
        // shows either.
        Method::MemberSetRole => Some(method.name()),
        Method::MemberEvents | Method::WorkspaceSetCharter => None,
        // The app's step-up arrives with its Face ID prompt (ov-856, slice 4).
        // Reached through `step_up.begin`, `step_up.finish` and `step_up.propose`,
        // which build them with the bytes a key signs.
        Method::CeremonyAuthority => Some(method.name()),
        Method::AuthChallenge | Method::ClientSetStepUpKey => None,
        // A Mac's ask for its iPhone to approve an admin action, and the
        // iPhone's side of it (ov-858): `approval_args`.
        Method::ApprovalAsk | Method::ApprovalList | Method::ApprovalGrant | Method::ApprovalStatus | Method::ApprovalDeny => Some(method.name()),
        // Plain while a phone has no trusted key; signed through `step_up.begin` after.
        // A person's access and a device's cap are an Owner's or an Admin's, signed (ov-856).
        Method::ClientApproveStepUp | Method::MemberSetAccess | Method::ClientSetCap => Some(method.name()),
        // A rep's search, through the CLI in its pane (ov-555).
        Method::WorktreeGrep => None,
        // A crash's signature from the owner's own phone (ov-797).
        Method::CrashReport => Some(method.name()),
        // Streaming and binary payloads do not use the JSON call boundary.
        Method::TerminalPasteFile | Method::TerminalAttach | Method::TerminalWriter => None,
        // Tiling is tmux's, and a phone shows one pane at a time.
        Method::LayoutList
        | Method::LayoutSplit
        | Method::LayoutMove
        | Method::LayoutResize
        | Method::LayoutBreak
        | Method::LayoutRename
        | Method::LayoutViewport
        | Method::LayoutPreset
        | Method::LayoutCycle
        | Method::LayoutFocus
        | Method::LayoutZoom
        | Method::LayoutSwap
        | Method::LayoutGroupSelect => None,
        // The orchestrator owns the task list (ov-184): a phone never
        // creates, edits, moves or blocks a task. `PHONES_NEVER_WRITE_A_TASK`.
        Method::TaskCreate
        | Method::TaskUpdate
        | Method::TaskSetStatus
        | Method::TaskBlock
        | Method::TaskMove => None,
        // The workspaces' writes and the stack's, and two board reads: the
        // Mac and the CLI make them, and no phone screen offers them yet.
        // `workspace.list` is read inside `worktree.create`.
        Method::TaskGetByKey
        | Method::TaskSearch
        | Method::TaskNotes
        | Method::WorkspaceList
        | Method::WorkspaceCreate
        | Method::WorkspaceRename
        | Method::WorkspaceSetPrefix
        | Method::WorkspaceSetSettings
        | Method::WorkspaceCheckInShow
        | Method::WorkspaceCheckInEnable
        | Method::WorkspaceCheckInDisable
        | Method::WorkspaceCheckInHolds
        | Method::WorkspaceCheckInResolveHold
        | Method::WorkspaceDelete
        | Method::WorktreeAssign
        | Method::TerminalSetRole
        // Naming a terminal (ov-234): the phones show the name and do not set it.
        | Method::TerminalRename => None,
        // The CLI uses this lookup when filing a card.
        Method::BoardThemeList => None,
        // The plan layer's writes (ov-268): the CLI makes them, the
        // orchestrator being the layer's one writer. A phone reads `plan.get`
        // and `plan.events`, routed above, and never routes a write.
        Method::LineOrder
        | Method::BoardThemeCreate
        | Method::BoardThemeUpdate
        | Method::BoardThemeCards
        | Method::BoardThemeMove
        | Method::LandingClose
        | Method::LineSet
        | Method::AgentRecord
        | Method::AgentWork
        | Method::AgentEnd
        // Stopping is the orchestrator's (ov-872): no screen has a Stop button.
        | Method::AgentStop
        // Rulings (ov-304) are read in `plan.get`'s answer. Only the
        // orchestrator records one: the owner asks it, citing the short id.
        | Method::RulingAdd
        // Landings (ov-309, ov-872) are read in `plan.get`'s answer too, and
        // only the orchestrator writes them.
        // Landing detection (ov-313) is the CLI's, run with the owner's `gh`.
        | Method::RepositoryLanding => None,
        // The CLI reads it today; the Summary page (ov-188 phase 3) will
        // route it here.
        Method::ReportGet => None,
        // Spend (ov-194): the CLI's `farcooler report` reads the whole
        // runner's through `Session`. A task's own is the task screen's
        // Usage section (ov-195), routed above.
        Method::UsageReport => None,
        // When a task starts and who works it (ov-212, ov-213): the CLI
        // writes them, from the orchestrator's session. The phones only read
        // the board (ov-184), and the board's rows carry both.
        Method::TaskSetWait | Method::TaskSetLine | Method::TaskWorker => None,
    }
}
