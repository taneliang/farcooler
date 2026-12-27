//! Closed command vocabulary, shared by the real CLI producer and daemon parser.
pub use farcooler_workflow::{CloseResolution, Definition, valid_rework_reason};
use serde::{Deserialize, Serialize};

pub const MAX_BYTES: usize = 60 * 1024;
/// Ask workflow.get for the published definition and adapter in draft-file format.
pub const BUNDLE_VIEW: &str = "workflow_bundle_v1";
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mutation {
    pub id: String,
    pub revision: u64,
    pub epoch: u64,
    pub sequence: u64,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", deny_unknown_fields)]
pub enum Action {
    Get,
    /// Continue an opted-in workflow read. A changed snapshot restarts at offset zero.
    GetPage { offset: u64, digest: String },
    /// Recent retained process logs of one item, including archived or removed items.
    /// Full retained log history is available through `History`.
    Logs { item: String },
    /// A byte page of retained workflow records, under the same authority as Get.
    History { section: HistorySection, offset: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")] item: Option<String> },
    /// The exact archived ticket's phase and restart identity, even outside Get's preview.
    ArchiveItem { item: String },
    /// A receipt by the id a failure reason cites (`(receipt …)`): a step's journal or a stored command's receipt (ov-1593).
    Receipt { id: String },
    /// Owner in person grants or revokes this workspace orchestrator's publication authority.
    PublicationGrant { mutation: Mutation, enabled: bool },
    /// Restore the last publication's previous immutable bundle. Owner in person only.
    Rollback { mutation: Mutation, expected_pin: String, reason: String },
    Publish { #[serde(default, skip_serializing_if = "Option::is_none")] reason: Option<String>, mutation: Mutation, expected_pin: Option<String>, definition: Definition, #[serde(default, skip_serializing_if = "Option::is_none")] adapter: Option<Box<crate::workflow_config::AdapterConfiguration>>, #[serde(default, skip_serializing_if = "Option::is_none")] notifications: Option<crate::workflow_config::NotificationPolicy> },
    /// Read-only preview. Older readers reject the action rather than publishing it.
    PreviewPublication { publication: Box<Action> },
    Enqueue { mutation: Mutation, item: String, pin: String },
    Approve { mutation: Mutation, item: String, run: String, pin: String, candidate: Option<String> },
    Review { mutation: Mutation, item: String, run: String, pin: String, evidence: farcooler_workflow::Evidence, passed: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")] reason: Option<String> },
    Cancel { mutation: Mutation, item: String, run: String, pin: String },
    /// Decline a ticket: its run, or the ticket at rest, ends as cancelled with `reason` recorded as why (ov-1977).
    /// One verb for "we won't do this", where cancelling said nothing about it (ov-1735).
    Decline { mutation: Mutation, item: String, run: String, pin: String, reason: String },
    /// The owner confirms an uncertain cancellation is quiescent after checking processes and external effects.
    /// The reason records what was lost and what was checked; this never asserts success.
    ResolveCancellation { mutation: Mutation, item: String, run: String, pin: String, reason: String },
    /// Close work completed outside this run, with a verified landing or a continuing ticket.
    Close { mutation: Mutation, item: String, run: String, pin: String, resolution: farcooler_workflow::CloseResolution },
    /// Run a failed item's step again. A controller's command, like cancel.
    Retry { mutation: Mutation, item: String, run: String, pin: String },
    /// Hold a ticket run, ending its active agent and keeping it out of landing.
    Hold { mutation: Mutation, item: String, run: String, pin: String },
    /// Continue a ticket run held with workflow hold.
    ResumeTicket { mutation: Mutation, item: String, run: String, pin: String },
    /// Mark or clear the ticket addressing a red landing target.
    SetRedMainFix { mutation: Mutation, item: String, enabled: bool },
    /// Mark a ticket never to land, or remove the mark (ov-1652). Rides `workflow.hold`: it is a hold on landing.
    SetNeverLand { mutation: Mutation, item: String, enabled: bool },
    /// Settle a step left Uncertain whose outcome can be read from the runner itself: a Provision git never finished,
    /// believed only once the runner finds nothing of the tree (ov-1220). The step then fails, and can run again.
    Resolve { mutation: Mutation, item: String, run: String, pin: String },
    /// Queue a ticket waiting at its join step into the open group. The orchestrator decides.
    Queue { mutation: Mutation, item: String, run: String, pin: String },
    /// Pull a ticket out of its landing group, any time before the group pushes.
    Leave { mutation: Mutation, item: String, run: String, pin: String },
    /// A person's word on a push whose outcome was lost, believed only after the remote is read:
    /// `landed` says the pushed commit is on the target. Person-only; it pushes nothing.
    Settle { mutation: Mutation, item: String, run: String, pin: String, landed: bool },
    /// Bring a ticket under the engine with no run: the tracker-only template, in its first column.
    Track { mutation: Mutation, item: String, #[serde(default, skip_serializing_if = "Option::is_none")] column: Option<String> },
    /// Move a tracker-only ticket to a column (`backlog`, `todo`, `doing`, `review`, `decision`), or close it (`done`, `cancelled`).
    Move { mutation: Mutation, item: String, run: String, pin: String, to: String },
    /// Start a run on a tracker-only ticket under the workspace's published definition `start_pin`. `models`
    /// picks a build step's model, by step id, from the ones the definition lists; a step left out runs its default (ov-966).
    ///
    /// `worktree` names the worktree and branch the run makes and works in, which the app lists, from main as it
    /// is at Start (ov-967). Left out, the run works in a private tree.
    Start { mutation: Mutation, item: String, run: String, pin: String, start_pin: String,
        #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")] models: std::collections::BTreeMap<String, String>,
        #[serde(default, skip_serializing_if = "Option::is_none")] worktree: Option<NamedTree>,
        /// Other tickets at rest that follow this run instead of having runs of their own: one agent, one branch,
        /// one pull request for all of them, and their cards go where the run goes (ov-970).
        #[serde(default, skip_serializing_if = "Vec::is_empty")] with: Vec<String>,
        /// The run never lands: it stops after its last gate and is never queued (ov-1652).
        #[serde(default, skip_serializing_if = "is_false")] never_land: bool },
    /// The orchestrator's (or a person's) proposal of a workflow change (ov-971). It publishes nothing: the daemon
    /// files it, renders its summary from the definition, and asks a person on the board. `reason` is the person's
    /// requirement in the orchestrator's words.
    Propose { reason: String, definition: Definition, adapter: Box<crate::workflow_config::AdapterConfiguration> },
    /// Read the workspace's drafts, or one by id: pending, approved, declined, out of date, replaced.
    Drafts { #[serde(default, skip_serializing_if = "Option::is_none")] draft: Option<String> },
    /// Send a run back to its last build step, which starts again in the same worktree and is told `reason`
    /// (ov-968). Taken while the run waits (for a review, an approval or its landing group) or has failed.
    SendBack { mutation: Mutation, item: String, run: String, pin: String, reason: String },
    /// Restart a run its reviews stopped after three "changes requested" (ov-1978): back to its build in the same
    /// worktree and branch, with a fresh agent and the last review's open items in the ticket's acceptance. A
    /// re-brief adds them to what it had; `split` narrows the acceptance to them. Rides `workflow.retry`: it is the
    /// retry such a run takes.
    Rescope { mutation: Mutation, item: String, run: String, pin: String, #[serde(default, skip_serializing_if = "is_false")] split: bool },
    /// Move a queued, failed or running ticket to another of its step's listed models, keeping its worktree
    /// (ov-1515). A running agent is stopped first. `step` left out is the one the run is at, or the build before it.
    SetModel { mutation: Mutation, item: String, run: String, pin: String, model: String,
        #[serde(default, skip_serializing_if = "Option::is_none")] step: Option<String> },
    /// Close a Failed run as landed with `sha`, a commit already on the target branch. The runner reads the remote
    /// first and refuses a commit that is not an ancestor of the target there (ov-1231).
    Landed { mutation: Mutation, item: String, run: String, pin: String, sha: String },
    /// Reopen a closed ticket: it comes back under the engine as a ticket at rest in `column` (`todo` when left
    /// out), under its own name, so its history stays in one place (ov-968).
    Reopen { mutation: Mutation, item: String, #[serde(default, skip_serializing_if = "Option::is_none")] column: Option<String> },
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistorySection { Items, Groups, Archive, Cleanup, Publications, Notices, Logs, Runs, SourceSequences }

/// A worktree the orchestrator names for a run: what the app calls it, and its new branch (ov-967).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NamedTree { pub name: String, pub branch: String,
    /// The branch exists, with work on it, and the run carries on from it (ov-968): in the worktree that already
    /// has it checked out, or in a new one named `name`. Left out, the branch is new.
    #[serde(default, skip_serializing_if = "is_false")] pub adopt: bool }
fn is_false(b: &bool) -> bool { !*b }
impl Action {
    pub fn method(&self) -> &'static str {
        match self {
            Self::Get | Self::GetPage { .. } | Self::Logs { .. } | Self::History { .. } | Self::ArchiveItem { .. } | Self::Receipt { .. } => "workflow.get",
            Self::PublicationGrant { .. } | Self::Rollback { .. } | Self::Publish { .. } | Self::PreviewPublication { .. } => "workspace.set_workflow",
            Self::Enqueue { .. } => "workflow.enqueue",
            Self::Approve { .. } => "workflow.approve",
            Self::Review { .. } => "workflow.review",
            Self::Cancel { .. } => "workflow.cancel",
            // A decline is a cancel that says why: the same method, under the same authority.
            Self::Decline { .. } => "workflow.cancel",
            Self::ResolveCancellation { .. } => "workflow.resolve_cancellation",
            Self::Close { .. } => "workflow.close",
            Self::Retry { .. } | Self::Rescope { .. } => "workflow.retry",
            Self::Hold { .. } | Self::SetNeverLand { .. } => "workflow.hold",
            Self::ResumeTicket { .. } => "workflow.resume_ticket",
            Self::SetRedMainFix { .. } => "workflow.set_red_main_fix",
            Self::Resolve { .. } => "workflow.resolve",
            Self::Queue { .. } => "workflow.queue",
            Self::Leave { .. } => "workflow.leave",
            Self::Settle { .. } => "workflow.settle",
            Self::Track { .. } => "workflow.track",
            Self::Move { .. } => "workflow.move",
            Self::Start { .. } => "workflow.start",
            Self::Propose { .. } => "workflow.propose",
            Self::Drafts { .. } => "workflow.drafts",
            Self::SendBack { .. } => "workflow.send_back",
            Self::SetModel { .. } => "workflow.set_model",
            Self::Reopen { .. } => "workflow.reopen",
            Self::Landed { .. } => "workflow.landed",
        }
    }
}

/// Reject nested fields that the pure definition's older parser might otherwise drop.
pub fn parse(raw: &str) -> Result<Action, &'static str> {
    if raw.len() > MAX_BYTES { return Err("oversized workflow command"); }
    let value: serde_json::Value = serde_json::from_str(raw).map_err(|_| "invalid JSON")?;
    let action: Action = serde_json::from_value(value.clone()).map_err(|_| "invalid action")?;
    if let Action::PreviewPublication { publication } = &action
        && !matches!(publication.as_ref(), Action::Publish { .. }) { return Err("invalid publication preview"); }
    if serde_json::to_value(&action).map_err(|_| "invalid encoding")? != value { return Err("unknown workflow fields"); }
    Ok(action)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn workflow_reasoned_wire_preserves_legacy_and_refuses_unknown_fields() {
        let legacy = r#"{"action":"Review","mutation":{"id":"same","revision":5,"epoch":1,"sequence":2},"item":"a","run":"run","pin":"pin","evidence":{"candidate":"c","manifest":"m","receipt":"r","policy_pin":"p"},"passed":false}"#;
        assert_eq!(serde_json::to_string(&parse(legacy).unwrap()).unwrap(),legacy);
        let mut value:serde_json::Value=serde_json::from_str(legacy).unwrap();
        value["reason"]=serde_json::json!("  修复 ");
        let parsed=parse(&value.to_string()).unwrap();
        assert!(matches!(parsed,Action::Review{reason:Some(ref r),..} if r=="  修复 "));
        value["reason"]=serde_json::json!({"grant":"Controller"});assert!(parse(&value.to_string()).is_err());
        value["reason"]=serde_json::Value::Null;assert!(parse(&value.to_string()).is_err());
        value.as_object_mut().unwrap().remove("reason");value["authority"]=serde_json::json!("owner");assert!(parse(&value.to_string()).is_err());
    }
    #[test]
    fn workflow_wire_carries_retry_and_routed_definitions_exactly() {
        let retry = Action::Retry { mutation:Mutation { id:"r".into(),revision:3,epoch:1,sequence:2 },item:"a".into(),run:"run".into(),pin:"pin".into() };
        let raw = serde_json::to_string(&retry).unwrap();
        assert_eq!(parse(&raw).unwrap(),retry);
        assert_eq!(retry.method(),"workflow.retry");
        let settle = r#"{"action":"Settle","mutation":{"id":"s","revision":3,"epoch":1,"sequence":2},"item":"a","run":"run","pin":"pin","landed":true}"#;
        assert_eq!(serde_json::to_string(&parse(settle).unwrap()).unwrap(),settle);
        assert_eq!(parse(settle).unwrap().method(),"workflow.settle");
        assert!(parse(&settle.replace(r#","landed":true"#,"")).is_err(),"a settlement says which way");
        for action in ["Queue","Leave"] {
            let raw = format!(r#"{{"action":"{action}","mutation":{{"id":"q","revision":3,"epoch":1,"sequence":2}},"item":"a","run":"run","pin":"pin"}}"#);
            let parsed = parse(&raw).unwrap();
            assert_eq!(serde_json::to_string(&parsed).unwrap(),raw);
            assert_eq!(parsed.method(),format!("workflow.{}",action.to_lowercase()));
        }
        let mut definition = Definition::coding();
        definition.schema = 2; definition.max_reworks = 0; definition.rework_target = None;
        definition.stages[2].routes.insert("rejected".into(), farcooler_workflow::Target::Step("stage-1".into()));
        definition.stages[2].limit = 2;
        let publish = Action::Publish { reason:None, notifications:None, adapter:None, mutation:Mutation { id:"p".into(),revision:0,epoch:1,sequence:1 },expected_pin:None,definition };
        assert_eq!(parse(&serde_json::to_string(&publish).unwrap()).unwrap(),publish);
    }
    #[test]
    fn publication_preview_is_a_separate_read_only_wire_action() {
        let publication = Action::Publish { reason: None, notifications: None, adapter: None,
            mutation: Mutation { id: "publish".into(), revision: 0, epoch: 1, sequence: 1 },
            expected_pin: None, definition: Definition::tracker("owner") };
        let preview = Action::PreviewPublication { publication: Box::new(publication) };
        let raw = serde_json::to_string(&preview).unwrap();
        assert_eq!(parse(&raw).unwrap(), preview);
        assert_eq!(preview.method(), "workspace.set_workflow");
        assert!(parse(r#"{"action":"PreviewPublication","publication":{"action":"Get"}}"#).is_err());
    }
    #[test]
    fn workflow_wire_parser_rejects_authority_result_and_unknown_nested_fields() {
        let action = Action::Publish { reason:None, notifications:None, adapter:None, mutation: Mutation { id:"publish".into(),revision:0,epoch:1,sequence:1 }, expected_pin:None,definition:Definition::tracker("owner") };
        let raw = serde_json::to_string(&action).unwrap();
        assert_eq!(parse(&raw).unwrap(),action);
        let mut value:serde_json::Value = serde_json::from_str(&raw).unwrap();
        value["grant"] = serde_json::json!("Controller");
        assert!(parse(&value.to_string()).is_err());
        value.as_object_mut().unwrap().remove("grant");
        value["definition"]["stages"][0]["operation"]["result"] = serde_json::json!("Passed");
        assert!(parse(&value.to_string()).is_err());
        for raw in [r#"{"action":"Resolve"}"#,r#"{"action":"Observe"}"#,r#"{"action":"Get","principal":"owner"}"#] { assert!(parse(raw).is_err()); }
        assert!(parse(&"x".repeat(MAX_BYTES+1)).is_err());
    }
}

#[cfg(test)]
mod publication_grant_tests {
    use super::*;
    #[test]
    fn ov1179_publication_grant_and_rollback_are_closed_commands() {
        for raw in [
            r#"{"action":"PublicationGrant","mutation":{"id":"g","revision":0,"epoch":1,"sequence":1},"enabled":true}"#,
            r#"{"action":"Rollback","mutation":{"id":"r","revision":0,"epoch":1,"sequence":1},"expected_pin":"pin","reason":"Restore the last workflow"}"#,
        ] {
            let action = parse(raw).expect("ov-1179 command");
            assert_eq!(action.method(), "workspace.set_workflow");
            assert_eq!(serde_json::to_value(action).unwrap(), serde_json::from_str::<serde_json::Value>(raw).unwrap());
        }
    }
}

#[cfg(test)]
mod publication_grant_boundaries {
    use super::*;
    #[test]
    fn ov1179_publication_grant_rejects_unknown_fields_and_actions() {
        // Schema closure only: these names are not operations in this API. This
        // does not test Cloudflare or GitHub authorization (ov-1179 criterion 4).
        let grant = serde_json::json!({"action":"PublicationGrant","mutation":{"id":"g","revision":0,"epoch":1,"sequence":1},"enabled":true});
        assert!(parse(&grant.to_string()).is_ok());
        for field in ["secret_store", "security_flags", "relay_flags", "production_deploy"] {
            let mut broadened = grant.clone();
            broadened[field] = serde_json::json!(true);
            assert!(parse(&broadened.to_string()).is_err(), "grant accepted {field}");
            let mut action = grant.clone();
            action["action"] = serde_json::json!(field);
            assert!(parse(&action.to_string()).is_err(), "grant introduced {field} action");
            assert!(crate::method::Method::parse(field).is_none(), "sensitive action gained a dispatch route");
        }
    }
}
