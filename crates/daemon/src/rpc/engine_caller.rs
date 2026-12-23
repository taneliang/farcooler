//! Who may send a workspace's engine a `workflow.*` command at all (ov-999, ruling R-107).
use super::*;

impl Rpc {
    /// Who may send `workspace`'s engine `method` at all (ruling R-107):
    /// - the owner;
    /// - any member, to read its runs (`workflow.get`), and to decide a gate
    ///   that names them or a role they hold (ov-1002), which the engine judges;
    /// - the member who leads `workspace`, from their own device or shell or
    ///   their orchestrator pane (ov-999), and a Maintainer on any workspace,
    ///   to act on its runs (`people::acts_on_runs`, ov-1000).
    ///
    /// Publishing is also reachable by a granted workspace's lead; retained admission proves the
    /// orchestrator seat. Settling a push and resolving a lost cancellation stay the owner's. This
    /// only narrows: `admit` then proves who the caller is, and
    /// `Admission::permits` asks the same again when the command is used.
    pub(super) fn engine_caller(&self, workspace: Uuid, method: &str) -> Result<()> {
        use crate::people::Person;
        let person = self.caller()?;
        let owners = matches!(method, "workspace.set_workflow" | "workflow.settle" | "workflow.resolve_cancellation");
        match &person {
            Person::Owner => Ok(()),
            Person::Member(_) if method == "workspace.set_workflow" && crate::people::leads(&self.service.store, &person, workspace)? =>
                match self.service.store.orchestrator_publishes_workflow(&workspace.to_string()).map_err(|_| DomainError::OperationFailed)? {
                    true => Ok(()),
                    false => Err(DomainError::denied(crate::workflow_runtime::PUBLISHING_RESERVED)),
                },
            Person::Member(_) if method == "workflow.get" => Ok(()),
            // The engine takes a decision only from whoever holds the name its gate waits on (ov-1002).
            Person::Member(_) if matches!(method, "workflow.approve" | "workflow.review") => Ok(()),
            Person::Member(_) if !owners && crate::people::acts_on_runs(&self.service.store, &person, workspace)? => Ok(()),
            _ => Err(DomainError::ScopeDenied { needed: "owner" }),
        }
    }

    pub(super) async fn workflow_publication_preview(
        handle: &crate::workflow_runtime::CommandHandle,
        admission: crate::workflow_runtime::Admission,
        publication: farcooler_protocol::workflow_commands::Action,
    ) -> Result<result::Value> {
        admission.permits(&publication)?;
        let restarts = handle.preview_publication(admission, publication).await
            .map_err(crate::workflow_runtime::publication_refusal)?;
        Ok(result::Value::WorkflowReply(farcooler_protocol::v1::WorkflowReply {
            schema: 1,
            json: serde_json::json!({"schema":1,"restarts":restarts.len(),"why":restarts}).to_string(),
        }))
    }
}
