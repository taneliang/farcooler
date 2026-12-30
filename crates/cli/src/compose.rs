//! `terminal compose`: a native composer's message, with its line breaks,
//! images and slash command, typed into claude's box in a terminal pane and
//! submitted (ov-367). For testing, and for the Mac's composer to call.

use std::io::Read;
use std::path::PathBuf;

use farcooler_protocol::v1::{self as pb, agent_prompt_block::Content, request};

use super::{id_bytes, req, short, tasks, tell, terminal_by_record, with};

/// Ask the daemon to type `text` (or stdin, for `-`) and `images` into
/// claude's box in `terminal` and submit it. Prints whether claude took it as
/// its next prompt (sent) or queued it behind its turn; with `json`,
/// `{"queued":false}` or `{"queued":true}`. A refusal types nothing, or says
/// where the text was left, in this CLI's words and, under `--json`, the
/// runner's word (`what: handoff`).
pub(crate) async fn run(
    runner: Option<&str>,
    terminal: &str,
    text: String,
    images: Vec<PathBuf>,
    files: Vec<PathBuf>,
    json: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let text = if text == "-" {
        let mut read = String::new();
        std::io::stdin().read_to_string(&mut read)?;
        read
    } else {
        text
    };
    let mut blocks = vec![pb::AgentPromptBlock { content: Some(Content::Text(text)) }];
    blocks.extend(super::images::image_blocks(&images)?);
    let (mut link, id) = terminal_by_record(runner, terminal).await?;
    let offered = link.daemon_capabilities().to_vec();
    blocks.extend(staged_files(link.client_mut(), id, &files, &offered).await?);
    let ask = request_for(link.client_mut(), id, blocks, &offered).await?;
    let answer = link.call(ask).await.map_err(refused)?;
    let queued = matches!(answer.value, Some(pb::result::Value::TerminalTold(pb::TerminalTold { queued: true })));
    if json {
        println!("{}", serde_json::json!({ "queued": queued }));
    } else {
        println!("{}", tell::told(answer.value.as_ref(), &short(id)));
    }
    Ok(())
}

/// Each of `files` uploaded to the runner first, as a compose's images are,
/// and named in a `staged_file` block (ov-454): refused before a byte is
/// sent by a runner that doesn't take them.
async fn staged_files<R, W>(
    client: &farcooler_transport::Client<R, W>,
    id: uuid::Uuid,
    files: &[PathBuf],
    offered: &[String],
) -> Result<Vec<pb::AgentPromptBlock>, Box<dyn std::error::Error>>
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
    W: tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    use farcooler_protocol::capability::{COMPOSE_FILES, COMPOSE_UPLOAD};
    if files.is_empty() {
        return Ok(Vec::new());
    }
    if ![COMPOSE_FILES, COMPOSE_UPLOAD].iter().all(|need| offered.iter().any(|c| c == need)) {
        return Err("this runner can't take files in a compose yet. update it".into());
    }
    let mut blocks = Vec::new();
    for path in files {
        let data = std::fs::read(path)?;
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let transfer_id = farcooler_client::actions::stage_compose_image(client, id, "application/octet-stream", &data)
            .await
            .map_err(refused)?;
        blocks.push(pb::AgentPromptBlock { content: Some(Content::StagedFile(pb::StagedFile { transfer_id, name })) });
    }
    Ok(blocks)
}

/// The `terminal.compose` request for `blocks`, to a runner offering
/// `offered`: refused here as the runner would before a frame too big to
/// send; the images uploaded first, in chunks, where the runner takes that
/// (ov-393), and named in it, else carried in it.
pub(crate) async fn request_for<R, W>(
    client: &farcooler_transport::Client<R, W>,
    id: uuid::Uuid,
    mut blocks: Vec<pb::AgentPromptBlock>,
    offered: &[String],
) -> Result<pb::Request, Box<dyn std::error::Error>>
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
    W: tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    use farcooler_protocol::capability::{AGENT_COMPOSE, COMPOSE, COMPOSE_UPLOAD};
    let offers = |need: &str| offered.iter().any(|c| c == need);
    if !(offers(AGENT_COMPOSE) && offers(COMPOSE)) {
        return Err("this runner can't compose into a terminal yet. update it".into());
    }
    let sizes: Vec<usize> = blocks
        .iter()
        .filter_map(|b| match &b.content {
            Some(Content::Image(image)) => Some(image.data.len()),
            _ => None,
        })
        .collect();
    let upload = !sizes.is_empty() && offers(COMPOSE_UPLOAD);
    let cap = if upload { farcooler_protocol::MAX_COMPOSE_UPLOAD_BYTES } else { farcooler_protocol::MAX_COMPOSE_IMAGE_BYTES };
    let one_too_large = upload && sizes.iter().any(|n| *n as u64 > farcooler_protocol::MAX_PASTE_FILE_BYTES);
    if one_too_large || sizes.iter().sum::<usize>() > cap {
        let what = if one_too_large { "image_too_large" } else { "images_too_large" };
        let said = said_about(what).unwrap_or_default().to_string();
        return Err(Box::new(tasks::Refused::naming(said, pb::ErrorCode::ResourceConflict as i32, what.into())));
    }
    let mut required = vec![AGENT_COMPOSE.to_string(), COMPOSE.to_string()];
    if blocks.iter().any(|b| matches!(b.content, Some(Content::StagedFile(_)))) {
        use farcooler_protocol::capability::COMPOSE_FILES;
        required.push(COMPOSE_FILES.to_string());
        if !upload {
            required.push(COMPOSE_UPLOAD.to_string());
        }
    }
    if upload {
        for block in &mut blocks {
            if let Some(Content::Image(image)) = &block.content {
                let staged = farcooler_client::actions::stage_compose_image(client, id, &image.mime_type, &image.data)
                    .await
                    .map_err(refused)?;
                block.content = Some(Content::StagedImage(staged));
            }
        }
        required.push(COMPOSE_UPLOAD.to_string());
    }
    let mut ask = with(
        req("terminal.compose"),
        request::Payload::AgentPrompt(pb::AgentPrompt { terminal_id: id_bytes(id), blocks, hold_behind_dialog: false, pastes: None, over_draft: None }),
    );
    ask.required_capabilities = required;
    // Targeted, as the apps' compose is: its order kept against the pane's
    // other input, beside every other pane's calls.
    ask.target_resource_id = Some(id_bytes(id));
    Ok(ask)
}

/// This CLI's line for a refusal `terminal tell` doesn't have.
pub(crate) fn said_about(what: &str) -> Option<&'static str> {
    Some(match what {
        "handoff" => "that command opens a panel or acts at once in claude, so it's for the terminal. open the pane and type it there",
        "unsupported" => "only claude and codex can be composed into. use terminal draft-prompt for this agent",
        "picker" => "codex would open a picker for a last word that starts with @ or $, so it wasn't sent. add a word after it",
        "too_tall" => "that message has more lines than codex's box shows, so it couldn't be checked and wasn't sent. shorten it",
        "images_too_large" => "the images are too large to send together. send fewer, or smaller ones",
        "image_too_large" => "that image is over 16 MB, too large to send. use a smaller one",
        "images" => "a message takes at most 10 images, and a slash command none",
        "files" => "a message takes at most 10 files, and a slash command none",
        "file" => "one of the files didn't reach the runner, so nothing was sent",
        "image" => "one of the images couldn't be read, so nothing was sent",
        "backslash" => "claude reads a backslash at the end as a new line, so it wasn't sent. remove it, or add a word after it",
        "unconfirmable" => "the agent's session can't be found, so a send couldn't be confirmed. nothing was typed",
        "command" => "a message can't start with !, which claude reads as a shell command, or with a / that isn't a command",
        "too_long" => "that message is over 100,000 characters. shorten it",
        // A working claude is never refused: the runner holds the message and
        // answers queued (ov-468). This is codex's, which takes nothing mid-turn.
        "busy" => "the agent takes messages only between turns, so it wasn't sent. send it again when the turn ends",
        "unconfirmed" => "the message was submitted, but the agent never said it took it. check its pane before sending it again",
        "prompt" => "the agent is showing a question, a menu or a panel. answer it in the terminal first",
        "draft" => "there's a draft in the agent's box. send or clear it first, or bring it here",
        "typing" => "someone typed in the agent's pane in the last 3 seconds, so nothing was sent. try again once they stop",
        // Only a client that typed or sent something there is in the way: one that just shows it isn't (ov-1718).
        "writer_busy" => "another client has typed or sent a message in this terminal and still holds its input, so nothing was sent. \
             close the terminal there to release it, or choose Take Over on its page and send from there",
        "writer_taken_over" => "another client took over this terminal, so nothing was sent. close the terminal there to release it",
        "file_too_large" => "that file is too large to send. files up to 16 MB work",
        "files_too_large" => "the files are too large to send together. send fewer, or smaller ones",
        "followup" => "the agent is working, and takes a message when this turn ends, so it wasn't sent. send it again then",
        "followup_limit" => "the agent takes no more messages until someone types in its pane",
        "terminal" => "that terminal can't take messages",
        "text" => "there was nothing to send",
        other => return tell::said_about(other),
    })
}

/// A refused compose, in this CLI's words when the runner named why.
fn refused(e: farcooler_transport::ClientError) -> Box<dyn std::error::Error> {
    if let farcooler_transport::ClientError::Daemon { code, what, .. } = &e
        && let Some(said) = said_about(what)
    {
        return Box::new(tasks::Refused::naming(said.to_string(), *code, what.clone()));
    }
    Box::new(e)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every word the runner can refuse a message with has a line (ov-2235).
    #[test]
    fn every_refusal_has_a_line() {
        for what in farcooler_core::refusals::MESSAGE.iter().copied() {
            let said = said_about(what).unwrap_or_else(|| panic!("no line for {what}"));
            assert!(!said.ends_with('.') && said.chars().next().is_some_and(char::is_lowercase), "{said}");
        }
    }

    /// A person's send is held three seconds after a key (ov-407); an
    /// automatic one (`tell`) keeps fifteen. The copy names each.
    #[test]
    fn typing_names_the_window_of_each_path() {
        assert!(said_about("typing").is_some_and(|s| s.contains("last 3 seconds")));
        assert!(tell::said_about("typing").is_some_and(|s| s.contains("last 15 seconds")));
    }
}

#[cfg(test)]
#[path = "compose_upload_tests.rs"]
mod upload_tests;
