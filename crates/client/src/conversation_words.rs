//! The words a conversation says that more than one screen needs (ov-1049;
//! ruling R-112): what the composer says for each word the runner refuses a
//! message or a file with, and the words on the files and images of a
//! conversation. `glacier_thread` hands them to the page. A count, a time or a
//! name is a `{placeholder}` the page fills, since the page holds the row.

use std::collections::BTreeMap;

const LONGEST: u32 = 500;
const MOST_IMAGES: u32 = 10;

#[derive(Debug, PartialEq, Eq)]
pub struct Words {
    /// By `terminal.compose`'s refusal word; `images:command` is `images` for a slash command. A word with no
    /// sentence here is one only the terminal can show.
    pub refused: BTreeMap<&'static str, String>,
    /// Everything else, by name, in Title Case where it is a label.
    pub phrases: BTreeMap<&'static str, String>,
}

/// The words, naming the agent as the conversation does.
pub fn words(agent: &str) -> Words {
    let refused = BTreeMap::from([
        ("typing", "Someone typed in the terminal in the last 3 seconds, so the message wasn’t sent. Try again once they stop.".into()),
        ("busy", format!("{agent} takes messages only between turns, so this one wasn’t sent. Send it again when the turn ends.")),
        ("too_long", format!("That message is over {LONGEST} characters. Shorten it, or paste it in the terminal.")),
        ("command", format!("{agent} would run that as a shell command or doesn’t have that command, so it wasn’t sent. Use the terminal for it.")),
        ("paste_left", "The message didn’t land in the box as typed, so it was left there and not sent.".into()),
        ("left_at_shell", format!("{agent} quit as the message was typed. It wasn’t run.")),
        ("unconfirmed", format!("{agent} didn’t confirm it took the message. Check the terminal before sending it again.")),
        ("not_running", format!("{agent} isn’t running in this pane.")),
        ("not_an_agent", format!("{agent} isn’t running in this pane.")),
        ("process_unreadable", "The runner couldn’t read the agent pane’s processes, so the message wasn’t sent. Check the terminal.".into()),
        ("unfamiliar", "Far Cooler can’t read this terminal’s box, so nothing was typed.".into()),
        ("unproven", format!("Far Cooler can’t tell yet whether {agent} takes a paste, so nothing was typed. Restart {agent} in its pane, then try again.")),
        ("unconfirmable", format!("Far Cooler can’t find {agent}’s session to confirm a send, so nothing was typed.")),
        ("unsupported", format!("{agent} can’t take a message from here. Use the terminal.")),
        ("picker", format!("{agent} would open a picker for a last word that starts with @ or $, so the message wasn’t sent. Add a word after it, or use the terminal.")),
        ("too_tall", format!("That message is too tall for {agent}’s box to show whole, so it wasn’t sent. Shorten it, or paste it in the terminal.")),
        ("images_too_large", "These images are too large to send together. Send fewer or smaller ones.".into()),
        ("images", format!("A message takes at most {MOST_IMAGES} images.")),
        ("images:command", "A slash command can’t carry images. Send it without them.".into()),
        ("image_too_large", "That image is too large to send. Use a smaller one.".into()),
        ("backslash", "Claude reads a backslash at the end as a new line, so the message wasn’t sent. Remove it, or add a word after it.".into()),
        ("image", "One of the images couldn’t be read, so nothing was sent.".into()),
        ("files", format!("A message takes at most {MOST_IMAGES} files.")),
        ("files:command", "A slash command can’t carry files. Send it without them.".into()),
        ("file", "One of the files didn’t reach the runner, so nothing was sent.".into()),
        ("file_too_large", "That file is too large to send. Files up to 16 MB work.".into()),
        ("files_too_large", "These files are too large to send together. Send fewer or smaller ones.".into()),
        // An agent's words (ov-620): the runner read this send as an agent's.
        ("typing_off", "This workspace doesn’t let Far Cooler type into its agents’ panes. Turn on waking agents in its settings.".into()),
        ("in_pane", "Far Cooler couldn’t tell whether a person or an agent sent this, so it wasn’t sent. Send it from your own terminal, outside Far Cooler’s panes.".into()),
        ("writer_busy", farcooler_core::error::sentence("writer_busy").unwrap_or_default().into()),
        ("writer_taken_over", farcooler_core::error::sentence("writer_taken_over").unwrap_or_default().into()),
        ("word:scope-denied", "This device can’t send messages to this runner.".into()),
    ]);
    let phrases = BTreeMap::from([
        // The files an agent sends, and a message's images (ov-1509).
        ("file_download", "Download".into()),
        ("file_too_large", "Too large to download here".into()),
        ("file_failed", "Couldn’t load this file. It may have moved or changed since it was sent.".into()),
        ("file_retry", "Try Again".into()),
        ("image_load", "Load Image ({size})".into()),
        ("image_loading", "Loading…".into()),
        ("image_open", "Open {name} at full size".into()),
        ("image_actual", "Actual Size".into()),
        ("image_fit", "Fit to Window".into()),
        ("image_close", "Close".into()),
        ("image_attached", "Attached image {n}".into()),
    ]);
    Words { refused, phrases }
}

/// Why a message an app sent `agent` outside its composer didn't arrive, in one
/// sentence, by the refusal's word: `timed_out` when the runner didn't answer.
pub(crate) fn unsent(agent: &str, word: &str) -> String {
    let why = match word {
        "timed_out" => "The runner didn’t answer in time. The message may have been sent, so check the terminal before sending it again.".into(),
        // No pane is on screen for the composer's sentence to point at.
        "not_running" | "not_an_agent" => format!("{agent} isn’t running, so the message wasn’t sent."),
        "draft" => "The terminal’s box already holds a draft. Send or clear it there first.".into(),
        "prompt" | "dialog" | "handoff" => format!("{agent} is showing something only the terminal can."),
        _ => words(agent).refused.remove(word).unwrap_or_else(|| "The message wasn’t sent.".into()),
    };
    crate::plan_view::words::capitalize(&why)
}

#[cfg(test)]
#[path = "conversation_words/tests.rs"]
mod tests;
