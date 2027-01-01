//! The workspaces as a list of chats (ov-2245, ov-2246), on a session: one call reads and follows it, and one says what
//! the person has read.

use farcooler_protocol::{capability::WORKSPACE_CHATS, v1 as pb};
use serde_json::Value;
use uuid::Uuid;

use super::{Session, SessionError, request, require, result, wrong};

impl Session {
    /// The rows that differ from those `after` names (empty for none held), as `glacier_chats::chats` has them, the runner
    /// holding the call up to `wait_ms` while none does. Refused here on a runner from before it.
    pub async fn glacier_chats(&self, after: &str, wait_ms: u32) -> Result<Value, SessionError> {
        require(self.capabilities(), WORKSPACE_CHATS, "workspace.chats")?;
        let held = crate::glacier_chats::held(after);
        let have = held.iter().filter_map(|(id, version)| {
            let id = Uuid::parse_str(id).ok()?;
            Some(pb::WorkspaceChatHeld { workspace_id: bytes::Bytes::copy_from_slice(id.as_bytes()), version: *version })
        }).collect();
        let payload = request::Payload::WorkspaceChats(pb::WorkspaceChatsRequest { have, wait_ms });
        match self.value("workspace.chats", None, Some(payload)).await? {
            result::Value::WorkspaceChats(answer) => Ok(crate::glacier_chats::chats(&answer, held)),
            other => Err(wrong("workspace_chats", &other)),
        }
    }

    /// The person has read `workspace`'s words up to `at_ms`, the row's own.
    pub async fn chat_read(&self, workspace: Uuid, at_ms: i64) -> Result<(), SessionError> {
        require(self.capabilities(), WORKSPACE_CHATS, "workspace.chat_read")?;
        let payload = request::Payload::WorkspaceChatRead(pb::WorkspaceChatRead { workspace_id: bytes::Bytes::copy_from_slice(workspace.as_bytes()), at_ms });
        self.value("workspace.chat_read", Some(workspace), Some(payload)).await.map(|_| ())
    }
}
