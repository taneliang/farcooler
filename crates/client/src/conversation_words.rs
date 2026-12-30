//! The words a conversation says that more than one screen needs (ov-1049;
//! ruling R-112): what the composer says for each word the runner refuses a
//! message or a file with, and the words on the files and images of a
//! conversation. `glacier_thread` hands them to the page. A count, a time or a
//! name is a `{placeholder}` the page fills, since the page holds the row.

use std::collections::BTreeMap;

const MOST_IMAGES: u32 = 10;

#[derive(Debug, PartialEq, Eq)]
pub struct Words {
    /// By `terminal.compose`'s refusal word; `images:command` is `images` for a slash command, and `too_tall:box`
    /// `too_tall` for reading its box. Every word of `farcooler_core::refusals` has one (ov-2235).
    pub refused: BTreeMap<&'static str, String>,
    /// Everything else, by name, in Title Case where it is a label.
    pub phrases: BTreeMap<&'static str, String>,
}

/// The words, naming the agent as the conversation does.
pub fn words(agent: &str) -> Words {
    // To start a sentence with.
    let named = crate::plan_view::words::capitalize(agent);
    let refused = BTreeMap::from([
        ("typing", "Someone typed in the terminal in the last 3 seconds, so the message wasn’t sent. Try again once they stop.".into()),
        ("busy", format!("{agent} takes messages only between turns, so this one wasn’t sent. Send it again when the turn ends.")),
        ("too_long", "That message is over 100,000 characters. Shorten it, or send it as a file.".into()),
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
        ("writer_busy", format!("Not sent. Someone was typing to {agent}. Send it again in a moment.")),
        ("writer_taken_over", format!("Not sent. Another device was typing to {agent}. Send it again in a moment.")),
        // What only the terminal can show, and what someone left in the box (ov-2235).
        ("draft", format!("Not sent. {named}’s message box already has words in it that nobody sent.")),
        ("prompt", format!("Not sent. {named} is showing a question or a menu. Answer it first.")),
        ("dialog", format!("{agent} raised a question as the message was typed, so it’s in the box there, not sent. Answer the question first.")),
        ("handoff", format!("{agent} opens that command’s own screen, so it wasn’t sent from here. Use the terminal.")),
        ("followup", format!("Not sent. {named} is working, and takes a message when this turn ends. Send it again then.")),
        ("followup_limit", format!("Not sent. {named} takes no more messages until someone types in its terminal.")),
        ("flood", format!("Not sent. Too many messages are already waiting for {agent}.")),
        ("no_task", "Not sent. A message from inside a pane goes on a ticket, and neither pane is working on one.".into()),
        ("terminal", format!("Not sent. {named}’s pane can’t take messages from here.")),
        ("text", "There was nothing to send.".into()),
        ("changed", format!("Not sent. The words in {agent}’s box changed after you saw them. Look again.")),
        ("pasted", format!("{agent}’s box holds a long paste or an image, which can’t be shown here. You can put it aside, or use the terminal.")),
        ("cursor", format!("Someone is part way through the words in {agent}’s box, so they can’t be read here. You can put them aside, or use the terminal.")),
        ("leftover", format!("Not sent. Words Far Cooler left in {agent}’s box are in the way, and couldn’t be taken out just now. Send it again in a moment, or put them aside.")),
        ("too_tall:box", format!("The words in {agent}’s box are too long to show here. You can put them aside, or use the terminal.")),
        ("partly", format!("Not sent. Only some of the words in {agent}’s box could be cleared. Check the terminal.")),
        ("sending", format!("Not sent. Another message is still being typed to {agent}. Try again in a moment.")),
        ("stashed", format!("Not sent. {named} already has a message put aside in its terminal, and can keep only one. Use the terminal.")),
        // Stop's.
        ("idle", format!("{agent} isn’t working on anything, so there was nothing to stop.")),
        ("nothing_queued", format!("No message is waiting for {agent}.")),
        ("settling", format!("{agent} was changing state just then, so nothing was pressed. Try again.")),
        ("too_soon", format!("{agent} was just asked to stop. Give it a moment, then try again.")),
        // The runner's error codes, where it named nothing more, and the link's own words.
        ("attachment-limit", "Not sent. The runner has no room for more files right now.".into()),
        ("auth-required", "Not sent. Sign in to this runner again.".into()),
        ("capability-unsupported", "Not sent. This runner needs a newer Far Cooler for that.".into()),
        ("client-too-slow", "Not sent. The connection fell too far behind. Try again.".into()),
        ("host-offline", "Not sent. The runner is offline.".into()),
        ("idempotency-mismatch", "Not sent. The runner took this for a different message sent earlier. Try again.".into()),
        ("invalid-argument", "Not sent. The runner couldn’t read that message. Update Far Cooler here, then try again.".into()),
        ("method-retired", "Not sent. This Far Cooler is too old for the runner. Update it, then try again.".into()),
        ("not-found", format!("Not sent. {named}’s pane is gone.")),
        ("not-yours", format!("Not sent. {named} belongs to someone else on this runner.")),
        ("operation-failed", format!("Something failed on the runner as this was sent. {named} may have it, so check before sending it again.")),
        ("resource-conflict", "Not sent. Something changed on the runner at the same moment. Try again.".into()),
        ("scope-denied", "Not sent. This device can’t send messages to this runner.".into()),
        ("tmux-timed-out", format!("The runner’s tmux didn’t answer in time. {named} may have the message, so check before sending it again.")),
        ("tmux-unavailable", format!("The runner couldn’t reach tmux. {named} may have the message, so check before sending it again.")),
        ("unrecognized", "Not sent, for a reason this Far Cooler doesn’t know yet. Update it to see why.".into()),
        ("unspecified", "Not sent. The runner didn’t say why.".into()),
        ("version-incompatible", "Not sent. This Far Cooler and the runner are too far apart in version. Update both.".into()),
        ("closed", "The connection to the runner closed before it answered. The message may have been sent, so check before sending it again.".into()),
        ("no_answer", "The runner didn’t answer. The message may have been sent, so check before sending it again.".into()),
        ("protocol", "The runner’s answer couldn’t be read. The message may have been sent, so check before sending it again.".into()),
        ("runner_too_old", "This runner needs a newer Far Cooler to take that. Update it, then try again.".into()),
        ("timed_out", "The runner didn’t answer in time. The message may have been sent, so check before sending it again.".into()),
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
        // No pane is on screen for the composer's sentence to point at.
        "not_running" | "not_an_agent" => format!("{agent} isn’t running, so the message wasn’t sent."),
        _ => words(agent).refused.remove(word).unwrap_or_else(|| "The message wasn’t sent.".into()),
    };
    crate::plan_view::words::capitalize(&why)
}

#[cfg(test)]
#[path = "conversation_words/tests.rs"]
mod tests;
