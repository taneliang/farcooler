//! Bring Here in a terminal-mode claude pane (ov-369, R-28): the draft a
//! person left in claude's own box, read so a native composer can take it,
//! then cleared. Two calls, so the text is never in neither place
//! (`answer_wake::bring`).

use farcooler_protocol::capability::{BRING_DRAFT, COMPOSE_OVER_DRAFT};
use farcooler_protocol::v1::{self as pb, BroughtDraft, request, result};
use uuid::Uuid;

use super::results::wrong;
use super::{Session, SessionError, require};

impl Session {
    /// `terminal.bring_draft`: the box's draft, read with nothing typed; with
    /// `expected`, the text a read answered, the box cleared too, only while
    /// it still reads exactly that.
    pub async fn bring_draft(&self, terminal: Uuid, expected: Option<&str>) -> Result<BroughtDraft, SessionError> {
        require(self.capabilities(), BRING_DRAFT, "terminal.bring_draft")?;
        let payload = request::Payload::BringDraft(pb::BringDraft {
            terminal_id: bytes::Bytes::copy_from_slice(terminal.as_bytes()),
            expected: expected.unwrap_or_default().to_string(),
            theirs: false,
        });
        // Targeted, so it keeps its order against this terminal's other input.
        match self.value_requiring("terminal.bring_draft", Some(terminal), Some(payload), Vec::new()).await? {
            result::Value::BroughtDraft(brought) => Ok(brought),
            other => Err(wrong("brought_draft", &other)),
        }
    }

    /// What a person typed in the box and hasn't sent (ov-2235), without text
    /// the runner itself left there: what the choice to send it or put it
    /// aside shows them, and `compose_as` then names. Empty for none.
    pub async fn their_draft(&self, terminal: Uuid) -> Result<String, SessionError> {
        require(self.capabilities(), COMPOSE_OVER_DRAFT, "terminal.bring_draft")?;
        let payload = request::Payload::BringDraft(pb::BringDraft {
            terminal_id: bytes::Bytes::copy_from_slice(terminal.as_bytes()),
            expected: String::new(),
            theirs: true,
        });
        match self.value_requiring("terminal.bring_draft", Some(terminal), Some(payload), vec![COMPOSE_OVER_DRAFT.to_string()]).await? {
            result::Value::BroughtDraft(brought) => Ok(brought.text),
            other => Err(wrong("brought_draft", &other)),
        }
    }
}
