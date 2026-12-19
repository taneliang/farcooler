//! The engine's state and a person's actions on it over one session (`engine_page`, ov-1486).
use farcooler_protocol::workflow_commands::Action;
use uuid::Uuid;

use super::*;
use crate::engine_page::{self as page, Outcome, Selection};

fn protocol(message: &str) -> SessionError { SessionError::Protocol(message.into()) }

impl Session {
    /// The runner's bounded `workflow.get`: one reply, one control frame, whatever the board holds (ov-1434).
    pub(super) async fn engine_state(&self, workspace: Uuid) -> Result<serde_json::Value, SessionError> {
        self.engine_command(workspace, &Action::Get).await
    }

    pub(super) async fn engine_command(&self, workspace: Uuid, action: &Action) -> Result<serde_json::Value, SessionError> {
        self.workflow_wire(workspace, serde_json::to_string(action).map_err(|e| protocol(&e.to_string()))?).await
    }

    /// Send the command a press means, if the row is still what the person saw. The runner checks who is
    /// asking, and the run itself, again.
    pub(super) async fn engine_act(&self, workspace: Uuid, selection: Selection) -> Result<Outcome, SessionError> {
        if let Some(refused) = page::missing_reason(&selection) { return Ok(refused); }
        // The engine takes a command against one revision of the whole board. A busy board moves between the
        // read and the write, so a stale answer is read again, and sent only if this row hasn't changed.
        let mut tries = 0;
        loop {
            tries += 1;
            let raw = self.engine_state(workspace).await?;
            let Some(command) = page::command(workspace, &raw, &selection)? else {
                return Ok(Outcome::no(page::CHANGED, None));
            };
            let reply = self.engine_command(workspace, &command).await?;
            if tries < 3 && reply.pointer("/receipt/result/Err").and_then(|e| e.as_str()) == Some("Stale") { continue; }
            return Ok(page::receipt_outcome(selection.kind, &reply));
        }
    }
}
