//! The watcher's half of the workspaces' chat list (ov-2245): it keeps each
//! orchestrator's last words, and wakes the follows of `workspace.chats`
//! (`chats`).

use uuid::Uuid;

use super::Watcher;

/// The most characters of one line.
pub(crate) const LINE_CHARS: usize = 140;

/// `text` on one line, redacted, and cut. Flattened before it is redacted, so
/// a secret split by a line break or a stray control byte is still found.
pub(crate) fn one_line(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let flat: String = flat.chars().filter(|c| !c.is_control()).collect();
    let flat = farcooler_core::redact::redact(&flat);
    if flat.chars().count() <= LINE_CHARS {
        return flat;
    }
    let mut cut: String = flat.chars().take(LINE_CHARS - 1).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

impl Watcher {
    /// Keep an orchestrator's last words for its workspace's chat row. The
    /// words go to the database and never to a log.
    pub(crate) fn keep_chat_words(&self, workspace: Uuid, said: &str) {
        match self.service.store.note_chat_words(workspace, &one_line(said), crate::review::now_millis()) {
            Ok(true) => self.chats_changed(),
            Ok(false) => {}
            Err(error) => tracing::warn!(%workspace, error = %error.what(), "a workspace's chat row wasn't kept"),
        }
    }

    /// Wake every held `workspace.chats`.
    pub(crate) fn chats_changed(&self) {
        self.chats_moved.send_modify(|n| *n = n.wrapping_add(1));
    }

    pub(crate) fn chat_changes(&self) -> tokio::sync::watch::Receiver<u64> {
        self.chats_moved.subscribe()
    }
}
