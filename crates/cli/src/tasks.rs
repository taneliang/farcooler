//! `farcooler task` — the board, for whoever is doing the work.
//!
//! **The split this surface exists to keep.** Current understanding is mutable
//! and lives on the task row; the record of how that understanding was reached
//! is append-only and lives in typed notes. `task set` revises the row. `task
//! note` appends to the record. There is no command here, and no flag on one,
//! that edits or deletes a note — and there must never be. `task_notes` carries
//! a `BEFORE UPDATE` trigger (`task_notes_forbid_update`) that refuses
//! unconditionally, so such a flag would compile, ship, and fail at runtime in
//! front of whoever typed it. Correcting the record is `task note --supersedes`,
//! which writes a NEW note pointing at the old one and leaves both readable
//! forever.
//!
//! **Reads are narrow on purpose.** A manager surveying thirty tasks on every
//! wake-up must not pull thirty histories: `task list` returns rows, and `task
//! show --fields intent,acceptance` prints the two sections it was asked for.
//! The loop gets slower as the board gets more useful, which is exactly
//! backwards, unless the cheap read is the one that is easy to type.
//!
//! **Every write names who made it, out loud.** proto3 cannot tell an omitted
//! `actor` from an empty one, and the daemon reads empty as `user` — so an
//! agent that forgets to name itself files its work under a person, and nothing
//! in the record ever says otherwise. This CLI is the layer that knows who is
//! calling, so it resolves an actor for every write and always sends a
//! non-empty word, `user` included. See `actor_from`.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use clap::Subcommand;
use farcooler_client::tasks_json;
use farcooler_protocol::v1::{self as pb, request, result};
use farcooler_store::models::{Actor, NoteKind, TaskStatus};
use farcooler_transport::ClientError;
use uuid::Uuid;

use crate::workspaces::{
    NO_WORKSPACES, WORKSPACE_ENV, has_workstreams, needs_workstreams, pane_workspace,
    workspaces_on,
};
use crate::{
    Fallible, connect_to, expect_value, id_bytes, list_repositories, req, req_for,
    resolve_repository, short_bytes, truncate, uuid_of, with,
};

/// The ticket a dispatched pane is working.
///
/// The daemon exports it for a pane opened for a task (`terminal new --task`), from
/// the terminal's record, so a restarted pane still names its ticket. See
/// `farcooler_core::pane_env::TASK`. Any other pane has none, and its key is
/// typed.
///
/// Re-exported from `farcooler_core::pane_env` rather than spelled again:
/// this end reads the names the daemon's end writes, and two literals for one
/// contract is a contract that can drift into a write filed under the wrong
/// name.
const TASK_ENV: &str = farcooler_core::pane_env::TASK;

/// Who a dispatched pane is. `user`, `manager`, or `agent:<terminal id>` — the
/// same vocabulary `Actor` parses, because it IS what parses it. See
/// `TASK_ENV` for where both names live.
const ACTOR_ENV: &str = farcooler_core::pane_env::ACTOR;

/// The sections `show` prints, in the order it prints them.
///
/// `key` is not here: it is printed unconditionally, because a card that does
/// not say which task it is about is a card an agent can misfile.
const SECTIONS: [&str; 10] =
    ["title", "status", "starts", "intent", "acceptance", "constraints", "labels", "blocks", "workers", "history"];

#[path = "task_starts.rs"]
pub(crate) mod starts;
#[path = "task_create.rs"]
mod create;
#[path = "task_order.rs"]
mod order;
use order::move_request;

#[derive(Subcommand)]
pub enum TaskCmd {
    /// The board: one row per task.
    ///
    /// The cheap read. The table is rows only — no intent, no acceptance, no
    /// history — so that surveying the whole board costs one call whatever is
    /// on it. `--json` also carries each row's intent and acceptance; history
    /// and blocks are `task show`'s.
    ///
    /// Which board: `--workspace`'s. Otherwise the pane's own workspace's
    /// (FARCOOLER_WORKSPACE). Otherwise every board in the repository, each
    /// row naming its workspace.
    List {
        /// One workspace's board, by name, task prefix or id.
        #[arg(long)]
        workspace: Option<String>,
        /// Which repository. Defaults to the pane's own, then to the only one
        /// there is.
        #[arg(long)]
        repo: Option<String>,
        /// Only tasks sitting in this status.
        #[arg(long)]
        status: Option<String>,
        /// Only tasks nothing has moved on for longer than this -- no move,
        /// note or edit, the clock the boards' "Hasn’t moved" reads: `45s`,
        /// `10m`, `2h`, `3d`.
        ///
        /// A different question rather than a filter on the same one — oldest
        /// first, and only In Progress and In Review, where an agent should be
        /// working — so it cannot be combined with `--status`, which the
        /// runner ignores in this mode.
        #[arg(long = "stale-for", conflicts_with = "status")]
        stale_for: Option<String>,
    },
    /// One task: what is understood, and how it came to be understood.
    ///
    /// Defaults to the whole card. Name `--fields` to pay for less.
    Show {
        /// A key like `fc-42`, or the last eight of a task's id. Defaults to
        /// the pane's own task.
        #[arg(allow_negative_numbers = true)]
        key: Option<String>,
        /// Which sections to print, comma separated: title, status, intent,
        /// acceptance, constraints, labels, blocks, history.
        #[arg(long)]
        fields: Option<String>,
        /// Narrow the history to one kind of note: decision, finding,
        /// question, answer, progress, comment, status_change, created.
        #[arg(long)]
        notes: Option<String>,
        /// Which board the key is on. Only needed when two repositories are
        /// registered here and both use it.
        #[arg(long)]
        repo: Option<String>,
    },
    /// What agents spent on one task: tokens, cost and agent time, in all
    /// and by harness and model.
    Usage {
        /// A key like `fc-42`, or the last eight of a task's id. Defaults to
        /// the pane's own task.
        #[arg(allow_negative_numbers = true)]
        key: Option<String>,
        /// Which board the key is on. Only needed when two repositories are
        /// registered here and both use it.
        #[arg(long)]
        repo: Option<String>,
    },
    /// Put a new task on the board, with whatever is understood so far.
    Create(create::CreateArgs),
    /// Revise what is currently understood, and move the task.
    ///
    /// The mutable half. This writes no note: intent and acceptance are meant
    /// to be rewritten as understanding improves, and a log entry per wording
    /// change would bury the reasoning the record exists to keep. A status move
    /// IS recorded, by the runner, in the same transaction that moves it.
    Set {
        /// A key like `fc-42`, or the last eight of a task's id. Defaults to
        /// the pane's own task.
        #[arg(allow_negative_numbers = true)]
        key: Option<String>,
        /// backlog, todo, needs_decision, in_progress, in_review, done,
        /// cancelled.
        #[arg(long)]
        status: Option<String>,
        /// Rewrite the one line the board shows.
        #[arg(long)]
        title: Option<String>,
        /// Rewrite what this task is for. This is the mutable half: revise it
        /// freely as understanding improves.
        #[arg(long)]
        intent: Option<String>,
        /// Replace the acceptance list. Repeatable.
        #[arg(long = "accept")]
        accept: Vec<String>,
        /// Replace the constraints. Repeatable.
        #[arg(long = "constraint")]
        constraint: Vec<String>,
        /// Replace the labels. Repeatable.
        #[arg(long = "label")]
        label: Vec<String>,
        /// Tick acceptance line N, counting from 1. Repeatable.
        #[arg(long = "met")]
        met: Vec<usize>,
        /// Untick acceptance line N, counting from 1. Repeatable.
        #[arg(long = "unmet")]
        unmet: Vec<usize>,
        /// Move this task onto a worktree's lane.
        #[arg(long)]
        worktree: Option<String>,
        /// Which board the key is on. Only needed when two repositories are
        /// registered here and both use it.
        #[arg(long)]
        repo: Option<String>,
        /// Who this write is from: `user`, `manager`, or `agent:<terminal id>`.
        /// Read from FARCOOLER_ACTOR when not given, and `user` when neither
        /// says — always sent, never left for the runner to assume.
        #[arg(long)]
        actor: Option<String>,
    },
    /// Append one entry to a task's record.
    ///
    /// Nothing here changes an entry already written, and nothing ever will.
    /// Correcting the record is `--supersedes`, which writes a new entry
    /// pointing at the old one; both stay readable.
    Note {
        /// A key like `fc-42`, or the last eight of a task's id. Defaults to
        /// the pane's own task.
        #[arg(allow_negative_numbers = true)]
        key: Option<String>,
        /// decision, finding, question, answer, progress, or comment.
        #[arg(long)]
        kind: String,
        /// What the entry says. Kept forever, and never edited.
        #[arg(long)]
        body: String,
        /// What was considered and turned down. Repeatable; stored as the
        /// note's structure rather than buried in its prose.
        #[arg(long = "rejected")]
        rejected: Vec<String>,
        /// The note this one replaces, by the short id `show` prints.
        #[arg(long)]
        supersedes: Option<String>,
        /// Which board the key is on. Only needed when two repositories are
        /// registered here and both use it.
        #[arg(long)]
        repo: Option<String>,
        /// Who this write is from: `user`, `manager`, or `agent:<terminal id>`.
        /// Read from FARCOOLER_ACTOR when not given, and `user` when neither
        /// says — always sent, never left for the runner to assume.
        #[arg(long)]
        actor: Option<String>,
    },
    /// Ask the user something, and move the task to needs decision.
    ///
    /// This marks the board and nothing more: no notification reaches the
    /// user's phone, so tell them the question too.
    ///
    /// One command rather than two, because a question that does not move the
    /// task is one nobody looking at the board will find — and a task moved to
    /// `needs_decision` with no question on it tells whoever arrives nothing.
    Ask {
        /// A key like `fc-42`, or the last eight of a task's id. Defaults to
        /// the pane's own task.
        #[arg(allow_negative_numbers = true)]
        key: Option<String>,
        /// What only the user can answer.
        #[arg(long)]
        body: String,
        /// One answer worth offering. Repeatable, and at least one: a stop for a
        /// person names the choices (ov-1977).
        #[arg(long = "option")]
        option: Vec<String>,
        /// Who decides: `owner` (the default), or `member:<handle>`.
        #[arg(long, default_value = "owner")]
        decider: String,
        /// The review thread this escalates, as its link: Needs You then shows a PR thread.
        #[arg(long)]
        thread: Option<String>,
        #[arg(long, requires = "thread", help = "Whose words the question quotes, by GitHub login")]
        reviewer: Option<String>,
        /// Which board the key is on. Only needed when two repositories are
        /// registered here and both use it.
        #[arg(long)]
        repo: Option<String>,
        /// Who this write is from: `user`, `manager`, or `agent:<terminal id>`.
        /// Read from FARCOOLER_ACTOR when not given, and `user` when neither
        /// says — always sent, never left for the runner to assume.
        #[arg(long)]
        actor: Option<String>,
    },
    /// Record that a task is waiting on another, or clear that.
    Block {
        /// A key like `fc-42`, or the last eight of a task's id. Defaults to
        /// the pane's own task.
        #[arg(allow_negative_numbers = true)]
        key: Option<String>,
        /// The task this one waits on.
        #[arg(long = "on", allow_negative_numbers = true)]
        on: String,
        /// Why it has to wait.
        ///
        /// Blocking a pair that is already blocked replaces the reason, so
        /// correcting one is the same command again with the new words. Left
        /// off entirely, it leaves the reason already on the edge standing —
        /// re-asserting a block says nothing about why. Pass `--reason ""` to
        /// clear one on purpose.
        #[arg(long)]
        reason: Option<String>,
        /// Remove the edge instead of writing it.
        #[arg(long)]
        clear: bool,
        /// Which board the key is on. Only needed when two repositories are
        /// registered here and both use it.
        #[arg(long)]
        repo: Option<String>,
        /// Who this write is from: `user`, `manager`, or `agent:<terminal id>`.
        /// Read from FARCOOLER_ACTOR when not given, and `user` when neither
        /// says — always sent, never left for the runner to assume.
        #[arg(long)]
        actor: Option<String>,
    },
    /// Move tasks to another workspace's board, in the same repository.
    ///
    /// Each keeps its key, its history and its lane, and gets a note saying
    /// where it came from. A task already on that board is left alone.
    Move {
        /// Keys like `fc-42`, or the last eight of a task's id.
        #[arg(required = true, allow_negative_numbers = true)]
        keys: Vec<String>,
        /// The workspace, by name, task prefix or id, in the tasks'
        /// repository.
        #[arg(long)]
        to: String,
        /// Which board the keys are on. Only needed when two repositories
        /// are registered here and both use one.
        #[arg(long)]
        repo: Option<String>,
        /// Who this write is from: `user`, `manager`, or `agent:<terminal id>`.
        /// Read from FARCOOLER_ACTOR when not given, and `user` when neither
        /// says — always sent, never left for the runner to assume.
        #[arg(long)]
        actor: Option<String>,
    },
    /// Place a ticket before or after another ticket on the same board.
    Reorder(order::Reorder),
    /// Every note in a repository whose body carries a phrase.
    ///
    /// What makes the board a memory rather than a queue. "Why did we do it
    /// this way" is asked months later, about a task nobody remembers the key
    /// of. Matched literally: `%` and `_` are characters, not wildcards.
    Search {
        /// The phrase to look for, matched literally. May be an old key
        /// (`-3`), which is how notes written before a board had a prefix
        /// name a task.
        #[arg(allow_negative_numbers = true)]
        query: String,
        /// Only entries of this kind: decision, finding, question, answer,
        /// progress, comment, status_change, created.
        #[arg(long)]
        kind: Option<String>,
        /// Which repository's record. Defaults to the pane's own board, then
        /// to the only one there is.
        #[arg(long)]
        repo: Option<String>,
    },
    /// Gone: tickets start only through the engine.
    #[command(hide = true)]
    Dispatch {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        rest: Vec<String>,
    },
    #[command(flatten)]
    Starts(starts::StartCmd),
}

pub async fn task(runner: Option<&str>, cmd: TaskCmd, json: bool) -> Fallible {
    if let TaskCmd::Dispatch { .. } = cmd {
        return Err("`task dispatch` is gone: start a ticket with `farcooler workflow start`".into());
    }
    let mut link = connect_to(runner).await?;

    match cmd {
        TaskCmd::Starts(cmd) => starts::run(&mut link, cmd, json, &starts::SessionEnv::from_process()).await?,
        TaskCmd::List { workspace, repo, status, stale_for } => {
            let status = match status.as_deref() {
                Some(word) => Some(status_named(word)?),
                None => None,
            };
            let stale = match stale_for.as_deref() {
                Some(word) => Some(parse_gap(word)?),
                None => None,
            };
            let board =
                board_for(&mut link, repo.as_deref(), workspace.as_deref(), std::env::var(WORKSPACE_ENV).ok())
                    .await?;
            print!("{}", listing(&mut link, &board, status, stale, json).await?);
        }

        TaskCmd::Show { key, fields, notes, repo } => {
            one_question_at_a_time(json, fields.as_deref())?;
            let key = wanted_key(key)?;
            let task = find_task(&mut link, repo.as_deref(), &key).await?;
            let kind = match notes.as_deref() {
                Some(word) => Some(kind_named(word)?),
                None => None,
            };
            let detail = detail_of(&mut link, uuid_of(&task.id), kind).await?;

            if json {
                println!("{}", render_show_json(&detail));
                return Ok(());
            }
            let asked = asked_fields(fields.as_deref())?;
            let borrowed: Vec<&str> = asked.iter().map(String::as_str).collect();
            // Blocks name keys, read from one listing of the board, and only when there are any.
            let keys = match detail.blocks.is_empty() || !wants(&borrowed, "blocks") {
                true => Default::default(),
                false => key_index(&tasks_in(&mut link, &Board::repository(uuid_of(&task.repository_id)), None, None).await?),
            };
            let waits_known = link.daemon_capabilities().iter().any(|c| c == farcooler_protocol::capability::TASK_WAITS);
            print!("{}", render_show(&detail, &borrowed, kind, &keys, waits_known));
        }

        TaskCmd::Usage { key, repo } => {
            let key = wanted_key(key)?;
            println!("{}", crate::task_usage::task_usage(&mut link, repo.as_deref(), &key, json).await?);
        }

        TaskCmd::Create(args) => create::run(&mut link, args, json).await?,

        TaskCmd::Set {
            key,
            status,
            title,
            intent,
            accept,
            constraint,
            label,
            met,
            unmet,
            worktree,
            repo,
            actor,
        } => {
            let revising = title.is_some()
                || intent.is_some()
                || worktree.is_some()
                || !accept.is_empty()
                || !constraint.is_empty()
                || !label.is_empty()
                || !met.is_empty()
                || !unmet.is_empty();
            if !revising && status.is_none() {
                return Err("name something to change: --status, --title, --intent, \
                            --accept, --constraint, --label, --met or --unmet"
                    .into());
            }
            let actor = actor_for(actor.as_deref())?;
            let status = match status.as_deref() {
                Some(word) => Some(status_named(word)?),
                None => None,
            };
            let key = wanted_key(key)?;
            let mut task = find_task(&mut link, repo.as_deref(), &key).await?;

            // Revise first, move second. Both orders can leave half the work
            // done if the second call fails, and this is the half that matters:
            // a status move is what wakes somebody up, so the row should
            // already say what it should say by the time it does.
            //
            // WARNING to whoever next adds a field to `pb::Task`: this is a
            // read-modify-write over a row that came from `task.list`, and it
            // sends every field back. A field `task.list` does not populate is
            // a field `task set --title` silently blanks, and nothing in this
            // crate would notice. Populate it in `task.list`, or read the task
            // through `task.get` here first.
            if revising {
                let mut acceptance = if accept.is_empty() {
                    task.acceptance.clone()
                } else {
                    accept.iter().map(|t| new_acceptance(t)).collect()
                };
                for (n, wanted) in
                    met.iter().map(|n| (n, true)).chain(unmet.iter().map(|n| (n, false)))
                {
                    let lines = acceptance.len();
                    let each = if lines == 1 { "line" } else { "lines" };
                    let line = acceptance
                        .get_mut(n.checked_sub(1).unwrap_or(usize::MAX))
                        .ok_or_else(|| {
                            format!("this task has {lines} acceptance {each}, so there is no {n}")
                        })?;
                    line.met = wanted;
                }
                let worktree_id = match worktree.as_deref() {
                    Some(name) => Some(crate::resolve_worktree_id(&mut link, name).await?),
                    None => task.worktree_id.as_ref().map(|b| uuid_of(b.as_ref())),
                };
                let id = uuid_of(&task.id);
                let r = link
                    .call(with(
                        req_for("task.update", id),
                        request::Payload::TaskUpdate(pb::TaskUpdate {
                            task_id: id_bytes(id),
                            expected_version: task.resource_version,
                            title: title.unwrap_or_else(|| task.title.clone()),
                            intent: intent.unwrap_or_else(|| task.intent.clone()),
                            acceptance,
                            constraints: if constraint.is_empty() {
                                task.constraints.clone()
                            } else {
                                constraint
                            },
                            labels: if label.is_empty() { task.labels.clone() } else { label },
                            worktree_id: worktree_id.map(id_bytes),
                            actor: actor.to_string(),
                        }),
                    ))
                    .await
                    .map_err(|e| {
                        refused(e, "a task needs a title of at most 200 characters")
                    })?;
                let result::Value::Task(revised) = expect_value(r.value)? else {
                    return Err(crate::daemon_link::UNREADABLE.into());
                };
                task = revised;
            }

            if let Some(status) = status {
                let id = uuid_of(&task.id);
                let r = link
                    .call(with(
                        req_for("task.set_status", id),
                        request::Payload::TaskSetStatus(pb::TaskSetStatus {
                            task_id: id_bytes(id),
                            status: pb_status(status),
                            actor: actor.to_string(),
                        }),
                    ))
                    .await
                    .map_err(|e| refused(e, "that is not a status this runner knows"))?;
                let result::Value::Task(moved) = expect_value(r.value)? else {
                    return Err(crate::daemon_link::UNREADABLE.into());
                };
                task = moved;
            }

            if json {
                println!("{}", task_json(&task, now_millis()));
                return Ok(());
            }
            println!("{}  {}  {}", task.key, status_word(task.status), truncate(&task.title, 60));
        }

        TaskCmd::Dispatch { .. } => unreachable!("answered before anything connects"),

        TaskCmd::Move { keys, to, repo, actor } => {
            let actor = actor_for(actor.as_deref())?;
            if !has_workstreams(&link.capabilities()) {
                return Err(NO_WORKSPACES.into());
            }
            let mut tasks = Vec::with_capacity(keys.len());
            for key in &keys {
                tasks.push(find_task(&mut link, repo.as_deref(), key).await?);
            }
            // The first task's repository: a board is only ever moved to
            // within one, and the runner refuses the rest in words.
            let repository = uuid_of(&tasks[0].repository_id);
            let repositories = list_repositories(&mut link).await?;
            let mine = workspaces_on(&mut link, Some(repository)).await?;
            let target = crate::names::resolve_workspace(&mine, &repositories, &to)?;
            let r = link
                .call(move_request(&tasks, uuid_of(&target.id), actor))
                .await
                .map_err(|e| move_refused(e, &target.name))?;
            let result::Value::TaskList(moved) = expect_value(r.value)? else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };
            if json {
                println!("{}", render_list_json(&moved.items));
                return Ok(());
            }
            for line in moved_lines(&tasks, &moved.items, target) {
                println!("{line}");
            }
        }

        TaskCmd::Reorder(args) => order::reorder(&mut link, args, json).await?,
        TaskCmd::Note { key, kind, body, rejected, supersedes, repo, actor } => {
            let kind = writable_kind(&kind)?;
            let actor = actor_for(actor.as_deref())?;
            let key = wanted_key(key)?;
            let task = find_task(&mut link, repo.as_deref(), &key).await?;
            let id = uuid_of(&task.id);

            let superseded = match supersedes.as_deref() {
                Some(short) => {
                    let detail = detail_of(&mut link, id, None).await?;
                    Some(find_note(&detail.notes, short, kind)?)
                }
                None => None,
            };
            if !rejected.is_empty() && kind != NoteKind::Decision {
                return Err("--rejected goes with a decision note, not any other kind".into());
            }
            let extra = if rejected.is_empty() {
                String::new()
            } else {
                serde_json::json!({ "rejected": rejected }).to_string()
            };

            let written = append_note(
                &mut link,
                id,
                kind,
                &body,
                &extra,
                superseded,
                actor,
            )
            .await?;

            if json {
                println!("{}", note_json(&written));
                return Ok(());
            }
            println!("{}  {}  {}", task.key, short_bytes(&written.id), kind.as_str());
            if kind == NoteKind::Answer {
                println!("To deliver this direction to an engine agent, run `farcooler message {} \"Read the answer note just added to this ticket\" --workspace {}`.", task.key, uuid_of(&task.workspace_id));
            }
        }

        TaskCmd::Ask { key, body, option, decider, thread, reviewer, repo, actor } => {
            let actor = actor_for(actor.as_deref())?;
            let key = wanted_key(key)?;
            // The wait line's three parts are checked before anything is written (ov-1977): the runner refuses
            // the move without them, and a question it would not move on is one nobody looking at the board finds.
            crate::task_ask::wait_line_ok(&body, &decider, &option)?;
            let extra = crate::task_ask::ask_extra(&option, thread.as_deref(), reviewer.as_deref(), &crate::task_ask::remote_hosts())?;
            let extra = crate::task_ask::with_decider(&extra, &decider);
            let task = find_task(&mut link, repo.as_deref(), &key).await?;
            let id = uuid_of(&task.id);

            // The question is written before the task moves. If the move fails
            // the record still says what was asked; the other order would move
            // a task to `needs_decision` with nothing on it saying why, which
            // is worse for whoever it summons.
            let written =
                append_note(&mut link, id, NoteKind::Question, &body, &extra, None, actor).await?;
            let r = link
                .call(with(
                    req_for("task.set_status", id),
                    request::Payload::TaskSetStatus(pb::TaskSetStatus {
                        task_id: id_bytes(id),
                        status: pb_status(TaskStatus::NeedsDecision),
                        actor: actor.to_string(),
                    }),
                ))
                .await
                .map_err(|e| {
                    refused(e, "the question was written, but the task would not move")
                })?;
            let result::Value::Task(moved) = expect_value(r.value)? else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };

            if json {
                println!(
                    "{}",
                    serde_json::json!({
                        "note": note_json(&written),
                        "task": task_json(&moved, now_millis()),
                    })
                );
                return Ok(());
            }
            println!("{}  {}  waiting on you", moved.key, status_word(moved.status));
        }

        TaskCmd::Block { key, on, reason, clear, repo, actor } => {
            let actor = actor_for(actor.as_deref())?;
            let key = wanted_key(key)?;
            let task = find_task(&mut link, repo.as_deref(), &key).await?;
            let blocker = find_task(&mut link, repo.as_deref(), &on).await?;
            let id = uuid_of(&task.id);

            let r = link
                .call(with(
                    req_for("task.block", id),
                    request::Payload::TaskBlockSet(pb::TaskBlockSet {
                        task_id: id_bytes(id),
                        blocked_by: blocker.id.clone(),
                        reason,
                        clear,
                        actor: actor.to_string(),
                    }),
                ))
                .await
                .map_err(|e| {
                    refused(e, "those two tasks would end up waiting on each other")
                })?;
            let result::Value::TaskBlockList(l) = expect_value(r.value)? else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };

            if json {
                let items: Vec<_> = l.items.iter().map(block_json).collect();
                println!("{}", serde_json::json!({ "blocks": items }));
                return Ok(());
            }
            if l.items.is_empty() {
                println!("{} is waiting on nothing", task.key);
                return Ok(());
            }
            for b in &l.items {
                let on = if b.blocked_by == blocker.id { blocker.key.clone() } else { short_bytes(&b.blocked_by) };
                println!("{} waits on {on}{}", task.key, said(&b.reason));
            }
        }

        TaskCmd::Search { query, kind, repo } => {
            // The record is the repository's, every board of it: the pane's
            // workspace only says which repository.
            let repository = repository_to_search(&mut link, repo.as_deref(), std::env::var(WORKSPACE_ENV).ok()).await?;
            let kind = match kind.as_deref() {
                Some(word) => Some(kind_named(word)?),
                None => None,
            };
            let r = link
                .call(with(
                    req_for("task.search", repository),
                    request::Payload::TaskSearch(pb::TaskSearchRequest {
                        repository_id: id_bytes(repository),
                        query: query.clone(),
                        kind: kind.map(pb_note_kind).unwrap_or_default(),
                    }),
                ))
                .await
                .map_err(|e| refused(e, "say what to search for"))?;
            let result::Value::TaskNoteHitList(l) = expect_value(r.value)?
            else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };

            // A hit names a task by id, and the whole point of this read is a
            // task nobody remembers the key of. One listing turns every id in
            // the answer back into the word a person would type next.
            let keys = key_index(&tasks_in(&mut link, &Board::repository(repository), None, None).await?);

            if json {
                let items: Vec<_> = l
                    .items
                    .iter()
                    .map(|hit| {
                        let note = hit.note.clone().unwrap_or_default();
                        serde_json::json!({
                            "key": keys.get(&uuid_of(&note.task_id)),
                            "note": note_json(&note),
                            "superseded": hit.superseded,
                        })
                    })
                    .collect();
                println!("{}", serde_json::json!({ "hits": items }));
                return Ok(());
            }
            if l.items.is_empty() {
                println!("nothing in this board's record says that");
                return Ok(());
            }
            for hit in &l.items {
                let Some(note) = &hit.note else { continue };
                let key = keys
                    .get(&uuid_of(&note.task_id))
                    .cloned()
                    .unwrap_or_else(|| short_bytes(&note.task_id));
                let since = if hit.superseded { "  (superseded)" } else { "" };
                println!(
                    "{:<8}  {:<14}  {}{}",
                    key,
                    kind_word(note.kind),
                    truncate(first_line(&note.body), 70),
                    since
                );
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Rendering — the pure half, so what is printed can be tested without a daemon
// ---------------------------------------------------------------------------

/// One task's card, printing only the sections that were asked for.
///
/// `fields` empty means the whole card. Naming any narrows it to those, which
/// is what keeps a manager's wake-up affordable: history is the expensive
/// section and it is the one a survey never needs. `notes` narrows the history
/// further, to one kind — `decision` alone answers "why is it like this"
/// without a wall of progress chatter.
///
/// The key prints whatever was asked for. A card that does not say which task
/// it describes is a card that can be filed against the wrong one.
fn render_show(
    detail: &pb::TaskDetail,
    fields: &[&str],
    notes: Option<NoteKind>,
    keys: &std::collections::HashMap<Uuid, String>,
    waits_known: bool,
) -> String {
    let mut out = String::new();
    let Some(task) = &detail.task else { return out };
    out.push_str(&format!("{}\n", task.key));

    if wants(fields, "title") {
        out.push_str(&format!("title\n  {}\n", task.title));
    }
    if wants(fields, "status") {
        out.push_str(&format!("status\n  {}  {}\n", status_word(task.status), moved_line(task, now_millis())));
    }
    if wants(fields, "starts") {
        out.push_str(&starts::starts_section(task));
    }
    if wants(fields, "intent") && !task.intent.is_empty() {
        out.push_str("intent\n");
        for line in task.intent.lines() {
            out.push_str(&format!("  {line}\n"));
        }
    }
    if wants(fields, "acceptance") && !task.acceptance.is_empty() {
        out.push_str("acceptance\n");
        for (n, item) in task.acceptance.iter().enumerate() {
            let box_ = if item.met { "x" } else { " " };
            out.push_str(&format!("  {:>2}. [{}] {}\n", n + 1, box_, item.text));
        }
    }
    if wants(fields, "constraints") && !task.constraints.is_empty() {
        out.push_str("constraints\n");
        for c in &task.constraints {
            out.push_str(&format!("  {c}\n"));
        }
    }
    if wants(fields, "labels") && !task.labels.is_empty() {
        out.push_str(&format!("labels\n  {}\n", task.labels.join(", ")));
    }
    if wants(fields, "blocks") && !detail.blocks.is_empty() {
        out.push_str("blocks\n");
        for b in &detail.blocks {
            out.push_str(&starts::block_line(b, task, keys, waits_known));
        }
    }
    if wants(fields, "workers") {
        out.push_str(&starts::workers_section(task, now_millis()));
    }
    // `--notes` is a request for history, so it brings the section with it.
    // Naming a kind and being handed no notes at all is the accept-and-ignore
    // this surface must not do: the flag was typed, so it decides something.
    if wants(fields, "history") || notes.is_some() {
        let shown: Vec<&pb::TaskNote> = detail
            .notes
            .iter()
            .filter(|n| notes.is_none_or(|k| note_kind_of(n.kind) == Some(k)))
            .collect();
        if !shown.is_empty() {
            out.push_str("history\n");
            for n in shown {
                out.push_str(&format!(
                    "  {}  {:<14}{}\n",
                    short_bytes(&n.id),
                    kind_word(n.kind),
                    n.actor
                ));
                for line in n.body.lines() {
                    out.push_str(&format!("      {line}\n"));
                }
                for line in extra_lines(&n.extra_json) {
                    out.push_str(&format!("      {line}\n"));
                }
                if let Some(older) = &n.supersedes {
                    out.push_str(&format!("      supersedes {}\n", short_bytes(older)));
                }
            }
        }
    }
    out
}

/// Whether a section was asked for. No `fields` at all means all of them.
fn wants(fields: &[&str], section: &str) -> bool {
    fields.is_empty() || fields.iter().any(|f| f.eq_ignore_ascii_case(section))
}

/// The board with its read state beside the rows (ov-113): `render_list_json`,
/// and `reads` when the runner sent it.
pub(crate) fn render_board_json(list: &pb::TaskList) -> String {
    tasks_json::board_json(list, now_millis()).to_string()
}

/// The board, as a shape a program can hold on to.
///
/// Keys and types, never a rendered table. An agent parses this, and a
/// human-formatted table that shifts when a title grows is a parser that breaks
/// on a Tuesday.
fn render_list_json(tasks: &[pb::Task]) -> String {
    tasks_json::list_json(tasks, now_millis()).to_string()
}

/// The board as a table. `names` is set when the rows are every board in a
/// repository, and each row then says whose it is, in a WORKSPACE column; a
/// single workspace's board has no such column, since every row would say
/// the same thing.
fn render_list(tasks: &[pb::Task], names: Option<&std::collections::HashMap<Uuid, String>>, now: i64) -> String {
    let mut out = String::new();
    // When each starts (ov-212), a column only when some row has something to say.
    let starts: Vec<String> = tasks.iter().map(|t| truncate(&starts::starts_word(t).unwrap_or_default(), 28)).collect();
    let width = starts.iter().map(|s| s.chars().count()).max().unwrap_or(0);
    let column = |s: &str| if width == 0 { String::new() } else { format!("{s:<width$}  ") };
    if names.is_some() {
        let head = format!("{}TITLE", column("STARTS"));
        out.push_str(&format!("{:<8}  {:<14}  {:<16}  {:>6}  {head}\n", "KEY", "STATUS", "WORKSPACE", "MOVED"));
    }
    for (t, starts) in tasks.iter().zip(&starts) {
        // How long since anything moved on it -- a move, a note, an edit --
        // the one clock "stale" reads everywhere, and the one `--stale-for`
        // picked these rows by.
        let since = spoken_gap(stale_for_seconds(tasks_json::last_moved(t), now));
        let (key, status) = (&t.key, status_word(t.status));
        let title = format!("{}{}", column(starts), truncate(&t.title, 60));
        match names {
            Some(names) => {
                let workspace = names
                    .get(&uuid_of(&t.workspace_id))
                    .cloned()
                    .unwrap_or_else(|| short_bytes(&t.workspace_id));
                out.push_str(&format!("{key:<8}  {status:<14}  {:<16}  {since:>6}  {title}\n", truncate(&workspace, 16)));
            }
            None => out.push_str(&format!("{key:<8}  {status:<14}  {since:>6}  {title}\n")),
        }
    }
    out
}

fn render_show_json(detail: &pb::TaskDetail) -> String {
    tasks_json::detail_json(detail, now_millis()).to_string()
}

/// One row, in the shape the phones read through `task.list` as well. The
/// builders live in `farcooler_client::tasks_json` so the two cannot drift:
/// AgentKit decodes both with one decoder.
fn task_json(task: &pb::Task, now: i64) -> serde_json::Value {
    tasks_json::task_json(task, now)
}

fn note_json(note: &pb::TaskNote) -> serde_json::Value {
    tasks_json::note_json(note)
}

/// A reason as it appears after a blocker's id, or nothing at all.
///
/// A block may legitimately carry no reason -- a first block written without
/// `--reason` stores an empty one -- and the naive `"{id}  {reason}"` printed
/// that as an id followed by two spaces and a void, which reads as a line the
/// renderer got wrong rather than as a block nobody explained. Absent is a
/// state this surface has to say nothing about, so it says nothing.
fn said(reason: &str) -> String {
    if reason.is_empty() { String::new() } else { format!("  {reason}") }
}

fn block_json(block: &pb::TaskBlock) -> serde_json::Value {
    tasks_json::block_json(block)
}

fn parsed_extra(raw: &str) -> serde_json::Value {
    tasks_json::parsed_extra(raw)
}

/// A note's structure, as lines under its body.
fn extra_lines(raw: &str) -> Vec<String> {
    let value = parsed_extra(raw);
    let Some(fields) = value.as_object() else { return Vec::new() };
    fields
        .iter()
        .map(|(name, value)| {
            let text = match value {
                serde_json::Value::String(s) => s.clone(),
                serde_json::Value::Array(items) => items
                    .iter()
                    .map(|i| match i {
                        serde_json::Value::String(s) => s.clone(),
                        other => other.to_string(),
                    })
                    .collect::<Vec<_>>()
                    .join(", "),
                other => other.to_string(),
            };
            format!("{name}: {text}")
        })
        .collect()
}

fn first_line(body: &str) -> &str {
    body.lines().next().unwrap_or("")
}

// ---------------------------------------------------------------------------
// Words on the wire, in this CLI's own vocabulary
// ---------------------------------------------------------------------------

fn pb_status(status: TaskStatus) -> i32 {
    (match status {
        TaskStatus::Backlog => pb::TaskStatus::Backlog,
        TaskStatus::Todo => pb::TaskStatus::Todo,
        TaskStatus::NeedsDecision => pb::TaskStatus::NeedsDecision,
        TaskStatus::InProgress => pb::TaskStatus::InProgress,
        TaskStatus::InReview => pb::TaskStatus::InReview,
        TaskStatus::Done => pb::TaskStatus::Done,
        TaskStatus::Cancelled => pb::TaskStatus::Cancelled,
    }) as i32
}

/// The status a number means, or `None` for one this build has no name for.
///
/// Never defaulted. A runner newer than this CLI naming a status it has not
/// heard of must not have it read as the backlog, which is how a finished task
/// gets printed as unstarted.
#[cfg(test)]
fn status_of(raw: i32) -> Option<TaskStatus> {
    match pb::TaskStatus::try_from(raw).ok()? {
        pb::TaskStatus::Unspecified => None,
        pb::TaskStatus::Backlog => Some(TaskStatus::Backlog),
        pb::TaskStatus::Todo => Some(TaskStatus::Todo),
        pb::TaskStatus::NeedsDecision => Some(TaskStatus::NeedsDecision),
        pb::TaskStatus::InProgress => Some(TaskStatus::InProgress),
        pb::TaskStatus::InReview => Some(TaskStatus::InReview),
        pb::TaskStatus::Done => Some(TaskStatus::Done),
        pb::TaskStatus::Cancelled => Some(TaskStatus::Cancelled),
    }
}

/// The client's word, which is the one the phones read too. That it is ALSO
/// the store's `TaskStatus::as_str` is what
/// `every_status_and_kind_survives_the_round_trip` checks.
fn status_word(raw: i32) -> &'static str {
    tasks_json::status_word(raw)
}

fn pb_note_kind(kind: NoteKind) -> i32 {
    (match kind {
        NoteKind::Decision => pb::TaskNoteKind::Decision,
        NoteKind::Finding => pb::TaskNoteKind::Finding,
        NoteKind::Question => pb::TaskNoteKind::Question,
        NoteKind::Answer => pb::TaskNoteKind::Answer,
        NoteKind::Progress => pb::TaskNoteKind::Progress,
        NoteKind::Comment => pb::TaskNoteKind::Comment,
        NoteKind::StatusChange => pb::TaskNoteKind::StatusChange,
        NoteKind::Created => pb::TaskNoteKind::Created,
        NoteKind::Wait => pb::TaskNoteKind::Wait,
        NoteKind::Worker => pb::TaskNoteKind::Worker,
        NoteKind::Unknown => pb::TaskNoteKind::Unspecified,
    }) as i32
}

fn note_kind_of(raw: i32) -> Option<NoteKind> {
    match pb::TaskNoteKind::try_from(raw).ok()? {
        pb::TaskNoteKind::Unspecified => None,
        pb::TaskNoteKind::Decision => Some(NoteKind::Decision),
        pb::TaskNoteKind::Finding => Some(NoteKind::Finding),
        pb::TaskNoteKind::Question => Some(NoteKind::Question),
        pb::TaskNoteKind::Answer => Some(NoteKind::Answer),
        pb::TaskNoteKind::Progress => Some(NoteKind::Progress),
        pb::TaskNoteKind::Comment => Some(NoteKind::Comment),
        pb::TaskNoteKind::StatusChange => Some(NoteKind::StatusChange),
        pb::TaskNoteKind::Created => Some(NoteKind::Created),
        pb::TaskNoteKind::Wait => Some(NoteKind::Wait),
        pb::TaskNoteKind::Worker => Some(NoteKind::Worker),
    }
}

fn kind_word(raw: i32) -> &'static str {
    tasks_json::note_kind_word(raw)
}

/// A status a person typed.
fn status_named(word: &str) -> Result<TaskStatus, String> {
    TaskStatus::parse(word.trim()).ok_or_else(|| {
        format!(
            "{word:?} is not a status. use backlog, todo, needs_decision, \
             in_progress, in_review, done or cancelled"
        )
    })
}

/// A note kind a person typed, for reading.
fn kind_named(word: &str) -> Result<NoteKind, String> {
    NoteKind::parse(word.trim()).ok_or_else(|| {
        format!(
            "{word:?} is not a kind of note. use decision, finding, question, \
             answer, progress, comment, status_change, created, wait or worker"
        )
    })
}

/// A note kind a person may WRITE.
///
/// `status_change` and `created` are written by the transactions that move or
/// make a task, and the runner refuses both. Refused here too, with the sentence
/// that says what to do instead — a round trip to be told no teaches nothing.
fn writable_kind(word: &str) -> Result<NoteKind, String> {
    match kind_named(word)? {
        NoteKind::StatusChange => {
            Err("a move is recorded by `farcooler task set --status`, never written by hand"
                .to_string())
        }
        NoteKind::Created => {
            Err("a task's first entry is written when it is created, never by hand".to_string())
        }
        NoteKind::Wait | NoteKind::Worker => {
            Err("the runner writes those itself, from `task wait`, `task line` and `task worker`".to_string())
        }
        kind => Ok(kind),
    }
}

/// `--fields` and `--json` are answering different questions, so asking both is
/// refused rather than one being dropped.
///
/// `--fields` chooses what a PERSON reads. `--json` answers with the whole task
/// because a parser needs one shape whatever the invocation was — a key that
/// comes and goes with a flag is the instability the JSON exists to avoid.
/// `--notes` is not like this and works with both: it is a narrowing the runner
/// itself performs, so it changes what is fetched rather than what is drawn.
///
/// Refused before the first round trip, so a mistake costs nothing.
fn one_question_at_a_time(json: bool, fields: Option<&str>) -> Result<(), String> {
    if json && fields.is_some() {
        return Err("--fields chooses what a person reads. --json answers with the whole task, \
                    so a parser gets one shape every time. use --notes to narrow the history \
                    in either"
            .to_string());
    }
    Ok(())
}

/// Which sections `show` was asked for, refusing a name it does not have.
///
/// A typo that printed nothing would look exactly like a task with nothing on
/// it, which is the one answer this must never give by accident.
fn asked_fields(raw: Option<&str>) -> Result<Vec<String>, String> {
    let Some(raw) = raw else { return Ok(Vec::new()) };
    let mut asked = Vec::new();
    for word in raw.split(',').map(str::trim).filter(|w| !w.is_empty()) {
        let known = SECTIONS.iter().find(|s| s.eq_ignore_ascii_case(word));
        match known {
            Some(section) => asked.push((*section).to_string()),
            None => {
                return Err(format!(
                    "{word:?} is not a section. use {}",
                    SECTIONS.join(", ")
                ));
            }
        }
    }
    Ok(asked)
}

// ---------------------------------------------------------------------------
// Who is asking, and about what
// ---------------------------------------------------------------------------

/// The task a command is about: the one named, or the pane's own.
///
/// `FARCOOLER_TASK` is the contract with dispatch: the daemon exports it for
/// a pane opened for a task (`terminal new --task`), so an agent there never has to
/// be told its own ticket twice and then be told the wrong one.
///
/// An explicit key always wins: a pane may legitimately talk about another
/// task, and a command that ignored its own argument would write to the wrong
/// ticket in silence.
fn resolve_key(given: Option<String>, from_env: Option<String>) -> Option<String> {
    fn clean(raw: String) -> Option<String> {
        let trimmed = raw.trim().to_string();
        (!trimmed.is_empty()).then_some(trimmed)
    }
    given.and_then(clean).or_else(|| from_env.and_then(clean))
}

pub(crate) fn wanted_key(given: Option<String>) -> Result<String, Box<dyn std::error::Error>> {
    resolve_key(given, std::env::var(TASK_ENV).ok()).ok_or_else(|| {
        format!("name a task, or run this where {TASK_ENV} names one").into()
    })
}

/// Who this invocation says it is.
///
/// The trap this closes: proto3 cannot tell an omitted `actor` from an empty
/// one, and the runner reads empty as `user`. An agent that forgets to name
/// itself files its work under a person, and nothing in the record ever says
/// otherwise. So every write from this CLI names an actor out loud — `user`
/// included — and the runner's default is never the thing that decides.
///
/// A word that does not parse is refused HERE, before the round trip, so a
/// mistyped terminal id is a sentence at the terminal rather than a refusal
/// from a daemon. `Actor::parse` is the store's own reader, paired with the
/// `Display` that writes the column; there is no second vocabulary here.
fn actor_from(given: Option<&str>) -> Result<Actor, String> {
    let Some(word) = given else { return Ok(Actor::User) };
    let word = word.trim();
    // `runner` is the runner's own voice, which it refuses from a caller.
    Actor::parse(word).filter(|a| *a != Actor::Runner).ok_or_else(|| {
        format!("{word:?} is not an actor. use user, manager, or agent:<terminal id>")
    })
}

pub(crate) fn actor_for(given: Option<&str>) -> Result<Actor, String> {
    crate::people::rep_speaks_as_itself(given, std::env::var(farcooler_core::pane_env::REP).ok().as_deref(), std::env::var(ACTOR_ENV).ok().as_deref())?;
    match given {
        Some(word) => actor_from(Some(word)),
        None => {
            let from_env = std::env::var(ACTOR_ENV).ok();
            let named = from_env.as_deref().map(str::trim).filter(|w| !w.is_empty());
            actor_from(named)
        }
    }
}

// ---------------------------------------------------------------------------
// Reaching the board
// ---------------------------------------------------------------------------

/// A board a command reads or writes: one workspace's, or, with no
/// workspace, every board in the repository at once.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Board {
    pub(crate) repository: Uuid,
    pub(crate) workspace: Option<pb::Workspace>,
    /// Whether the runner has workspaces at all. Without them its one board
    /// is the repository's, and no row names a workspace.
    pub(crate) has_workspaces: bool,
}

impl Board {
    /// The whole repository, on a runner whose boards aren't asked about.
    fn repository(repository: Uuid) -> Board {
        Board { repository, workspace: None, has_workspaces: false }
    }
}

/// Which board a command means.
///
/// `--workspace` first, looked for in `--repo` if that's given (see
/// `names::find_workspace`). Then the pane's own workspace, `from_env`
/// (FARCOOLER_WORKSPACE), unless `--repo` names a different repository.
/// Then the whole repository `repository_for` picks, with no workspace:
/// `task list` shows every board, each row naming its own, and `task create`
/// files on the repository's Main.
///
/// A pane whose workspace this runner doesn't have is refused rather than
/// widened to the repository: a board read as the whole repository would be
/// read as that workspace's, and a task created there would land on Main.
pub(crate) async fn board_for<L: DispatchLink>(
    link: &mut L,
    repo: Option<&str>,
    workspace: Option<&str>,
    from_env: Option<String>,
) -> Result<Board, Box<dyn std::error::Error>> {
    let has_workspaces = has_workstreams(&link.capabilities());
    let pane = pane_workspace(from_env);
    if let Some(named) = workspace {
        if !has_workspaces {
            return Err(NO_WORKSPACES.into());
        }
        let repositories = list_repositories(link).await?;
        let all = workspaces_on(link, None).await?;
        let ws = crate::names::find_workspace(&all, &repositories, repo, pane, named)?.clone();
        return Ok(Board { repository: uuid_of(&ws.repository_id), workspace: Some(ws), has_workspaces });
    }
    if let (true, Some(own)) = (has_workspaces, pane) {
        let all = workspaces_on(link, None).await?;
        match (all.into_iter().find(|w| uuid_of(&w.id) == own), repo) {
            (Some(ws), None) => {
                return Ok(Board { repository: uuid_of(&ws.repository_id), workspace: Some(ws), has_workspaces });
            }
            (Some(ws), Some(name)) => {
                let repositories = list_repositories(link).await?;
                let named = uuid_of(&resolve_repository(&repositories, name)?.id);
                let workspace = (named == uuid_of(&ws.repository_id)).then_some(ws);
                return Ok(Board { repository: named, workspace, has_workspaces });
            }
            (None, None) => {
                return Err(format!(
                    "{WORKSPACE_ENV} names a workspace this runner doesn't have. name a board with \
                     --workspace, or a repository with --repo"
                )
                .into());
            }
            (None, Some(_)) => {}
        }
    }
    let repository = repository_for(link, repo).await?;
    Ok(Board { repository, workspace: None, has_workspaces })
}

/// The repository `task search` reads: `board_for`'s, except that a pane
/// whose workspace this runner doesn't have is no reason to refuse. A search
/// covers every board in the repository, so the pane's workspace only ever
/// said which repository, and without it `repository_for` still can.
async fn repository_to_search<L: DispatchLink>(
    link: &mut L,
    repo: Option<&str>,
    from_env: Option<String>,
) -> Result<Uuid, Box<dyn std::error::Error>> {
    if let (None, true, Some(own)) = (repo, has_workstreams(&link.capabilities()), pane_workspace(from_env)) {
        let all = workspaces_on(link, None).await?;
        if let Some(ws) = all.iter().find(|w| uuid_of(&w.id) == own) {
            return Ok(uuid_of(&ws.repository_id));
        }
    }
    repository_for(link, repo).await
}

/// What `task move` says about each task: the runner answers with every
/// task named, moved or not, in the order given, and one that was on
/// `target` already was left alone, and is said to be.
fn moved_lines(before: &[pb::Task], after: &[pb::Task], target: &pb::Workspace) -> Vec<String> {
    before
        .iter()
        .zip(after)
        .map(|(before, after)| {
            if before.workspace_id == target.id {
                format!("{}  was on {} already", after.key, target.name)
            } else {
                format!("{}  moved to {}", after.key, target.name)
            }
        })
        .collect()
}

/// A refused `task.move`, in this CLI's words. Its `not-found` doesn't say
/// which: a task, or the workspace `target`, deleted since both were looked
/// up. `refusal`'s own sentence for it names only the task.
fn move_refused(err: ClientError, target: &str) -> Refused {
    let refused = refusal(err, "those tasks could not be moved");
    if refused.word() == Some("not-found") {
        return refused.reworded(|_| {
            format!("{target}, or one of those tasks, is no longer on this runner. read the board again")
        });
    }
    refused
}

/// Which repository a command works in.
///
/// `--repo` first. Then the only repository, when there is only one. Then the
/// repository the pane's own task lives in, since `FARCOOLER_TASK` names one.
/// A runner with several repositories and no hint at all is asked rather than
/// guessed at: writing a task onto the wrong board is not something a person
/// would notice for days.
async fn repository_for<L: DispatchLink>(
    link: &mut L,
    given: Option<&str>,
) -> Result<Uuid, Box<dyn std::error::Error>> {
    let repositories = list_repositories(link).await?;
    if let Some(name) = given {
        return Ok(uuid_of(&resolve_repository(&repositories, name)?.id));
    }
    match repositories.len() {
        0 => Err("no repository is registered here. add one with `farcooler repo register`"
            .into()),
        1 => Ok(uuid_of(&repositories[0].id)),
        _ => {
            if let Some(key) = std::env::var(TASK_ENV).ok().filter(|k| !k.trim().is_empty()) {
                let found = find_task(link, None, &key).await?;
                return Ok(uuid_of(&found.repository_id));
            }
            let names: Vec<&str> =
                repositories.iter().map(|r| r.display_name.as_str()).collect();
            Err(format!(
                "this runner has {} repositories. name one with --repo: {}",
                names.len(),
                names.join(", ")
            )
            .into())
        }
    }
}

/// What `task list` prints for `board`, newline included: the JSON with its
/// read state beside the rows (ov-113), or the table.
///
/// A function of the link so a test reaches the same call the command makes.
pub(crate) async fn listing<L: DispatchLink>(
    link: &mut L,
    board: &Board,
    status: Option<TaskStatus>,
    stale: Option<Duration>,
    json: bool,
) -> Result<String, Box<dyn std::error::Error>> {
    let list = board_in(link, board, status, stale).await?;
    if json {
        // `reads` beside `tasks`: additive, so a reader of `tasks` alone
        // never sees it.
        return Ok(format!("{}\n", render_board_json(&list)));
    }
    let items = list.items;
    if items.is_empty() {
        return Ok("nothing on this board\n".to_string());
    }
    // Every board in the repository at once: each row says whose.
    let names = match (&board.workspace, board.has_workspaces) {
        (None, true) => Some(
            workspaces_on(link, Some(board.repository)).await?.into_iter().map(|w| (uuid_of(&w.id), w.name)).collect(),
        ),
        _ => None,
    };
    Ok(render_list(&items, names.as_ref(), now_millis()))
}

/// Every task on `board`, or those in `status`, or those nothing has moved
/// on for `stale_after`.
async fn tasks_in<L: DispatchLink>(
    link: &mut L,
    board: &Board,
    status: Option<TaskStatus>,
    stale_after: Option<Duration>,
) -> Result<Vec<pb::Task>, Box<dyn std::error::Error>> {
    Ok(board_in(link, board, status, stale_after).await?.items)
}

/// `tasks_in`, with the board's read state the runner sent beside the rows
/// (ov-113), for the one caller that prints it.
pub(crate) async fn board_in<L: DispatchLink>(
    link: &mut L,
    board: &Board,
    status: Option<TaskStatus>,
    stale_after: Option<Duration>,
) -> Result<pb::TaskList, Box<dyn std::error::Error>> {
    // A page at a time (ov-1298): a long-lived board no longer fits one frame. A runner too old to page
    // answers with every task and no next page. A page whose cursor went (its task deleted or moved between
    // reads) is refused, and the read starts again, once.
    let mut whole = pb::TaskList::default();
    let mut after = bytes::Bytes::new();
    let mut restarted = false;
    loop {
        let call = link.call(task_list_request(board, status, stale_after, after.clone())).await;
        let r = match call {
            Ok(r) => r,
            Err(_) if !restarted && !after.is_empty() => {
                restarted = true;
                (whole, after) = Default::default();
                continue;
            }
            Err(e) => return Err(refused(e, "that board could not be read")),
        };
        let result::Value::TaskList(page) = expect_value(r.value)? else {
            return Err(crate::daemon_link::UNREADABLE.into());
        };
        if whole.reads.is_none() { whole.reads = page.reads; }
        whole.items.extend(page.items);
        match page.next_page_after.filter(|next| !next.is_empty() && *next != after) {
            Some(next) => after = next,
            None => return Ok(whole),
        }
    }
}

/// `task.list` for `board`. A workspace's board names `workstreams`: a runner
/// too old to know the field would drop it and answer with the whole
/// repository, which would read as that workspace's board.
fn task_list_request(board: &Board, status: Option<TaskStatus>, stale_after: Option<Duration>, after: bytes::Bytes) -> pb::Request {
    let workspace = board.workspace.as_ref().map(|w| w.id.clone());
    let asking_a_workspace = workspace.is_some();
    let r = with(
        req_for("task.list", board.repository),
        request::Payload::TaskList(pb::TaskListRequest {
            repository_id: id_bytes(board.repository),
            status: status.map(pb_status).unwrap_or_default(),
            stale_after_millis: stale_after.map(|d| d.as_millis() as u64),
            workspace_id: workspace,
            page_after: Some(after),
            ..Default::default()
        }),
    );
    if asking_a_workspace { needs_workstreams(r) } else { r }
}

async fn detail_of(
    link: &mut crate::Link,
    task: Uuid,
    notes: Option<NoteKind>,
) -> Result<pb::TaskDetail, Box<dyn std::error::Error>> {
    let r = link
        .call(with(
            req_for("task.get", task),
            request::Payload::TaskGet(pb::TaskGetRequest {
                task_id: id_bytes(task),
                note_kind: notes.map(pb_note_kind).unwrap_or_default(),
                notes_limit: None,
            }),
        ))
        .await
        .map_err(|e| refused(e, "that task could not be read"))?;
    let result::Value::TaskDetail(d) = expect_value(r.value)? else {
        return Err(crate::daemon_link::UNREADABLE.into());
    };
    Ok(d)
}

/// Append one entry to a task's record.
///
/// The only write in this file that touches a note, and it only ever adds one.
/// `supersedes` names an earlier entry and changes nothing about it.
async fn append_note(
    link: &mut crate::Link,
    task: Uuid,
    kind: NoteKind,
    body: &str,
    extra: &str,
    supersedes: Option<Uuid>,
    actor: Actor,
) -> Result<pb::TaskNote, Box<dyn std::error::Error>> {
    let r = link
        .call(with(
            req_for("task.note", task),
            request::Payload::TaskNoteAppend(pb::TaskNoteAppend {
                task_id: id_bytes(task),
                kind: pb_note_kind(kind),
                body: body.to_string(),
                extra_json: extra.to_string(),
                supersedes: supersedes.map(id_bytes),
                actor: actor.to_string(),
            }),
        ))
        .await
        .map_err(|e| refused(e, "an entry needs something written in it"))?;
    let result::Value::TaskNote(note) = expect_value(r.value)? else {
        return Err(crate::daemon_link::UNREADABLE.into());
    };
    Ok(note)
}

/// Every task on a board — or on all of them — whose key is `key`.
///
/// The cheap half of `find_task`. `task.get_by_key` answers this from the
/// index behind `UNIQUE (repository_id, key)`, so resolving `fc-42` costs one
/// small reply instead of every row of every board.
///
/// An empty answer for a runner too OLD to have the route, deliberately, and
/// this is the load-bearing line: `task.get_by_key` is newer than `task.list`,
/// a daemon without it answers `CAPABILITY_UNSUPPORTED`, and a client that read
/// that refusal as "no such task" would tell somebody their ticket does not
/// exist because their runner had not been updated. Empty sends `find_task`
/// down the listing it always used, which still works on every daemon ever
/// shipped.
///
/// Any OTHER refusal is passed on. A board that cannot be read is a fact the
/// caller needs, and swallowing it here would hide a scope denial behind a
/// slower path that would only be denied again.
pub(crate) async fn tasks_with_key<L: DispatchLink>(
    link: &mut L,
    repository: Option<Uuid>,
    key: &str,
) -> Result<Vec<pb::Task>, Box<dyn std::error::Error>> {
    let envelope = match repository {
        Some(id) => req_for("task.get_by_key", id),
        // No board named, so there is no one resource this is about.
        None => req("task.get_by_key"),
    };
    let call = link
        .call(with(
            envelope,
            request::Payload::TaskGetByKey(pb::TaskGetByKeyRequest {
                repository_id: repository.map(id_bytes).unwrap_or_default(),
                key: key.to_string(),
            }),
        ))
        .await;
    let r = match call {
        Ok(r) => r,
        Err(ClientError::Daemon { code, .. })
            if farcooler_core::error::word_for(code) == "capability-unsupported" =>
        {
            return Ok(Vec::new());
        }
        Err(e) => return Err(refused(e, "that board could not be read")),
    };
    let result::Value::TaskList(l) = expect_value(r.value)? else {
        return Err(crate::daemon_link::UNREADABLE.into());
    };
    Ok(l.items)
}

/// One task, by the key a person types or by the short id `show` prints.
///
/// Without `--repo` every registered repository is asked and an ambiguous
/// answer is refused rather than picked from — writing to the wrong board is
/// the failure that would be found days later. That the refusal is nearly
/// unreachable is not a reason to drop it: a key is `<prefix>-<n>`, a prefix
/// belongs to one workspace on the whole runner (`workspaces_one_prefix`, a
/// unique index that ignores case), and numbering counts every key and former
/// key on the runner, so a runner cannot mint one key twice — and a task
/// moved to another workspace keeps its key. But a task still answers to the
/// `-1` it had before its board got a prefix, and two boards that were both
/// prefixless each had a `-1` — see `Store::tasks_with_key`.
///
/// Two questions, asked cheapest first. A key goes straight to the runner's
/// index; only if that names nothing does this fall back to reading the boards
/// row by row, which is the one thing that can resolve the SHORT ID `show`
/// prints — there is no index for the last eight characters of a uuid, and
/// `task block` is not worth a second table to avoid one listing on a miss.
/// The fallback is also what answers for a runner too old to have the route.
pub(crate) async fn find_task<L: DispatchLink>(
    link: &mut L,
    repo: Option<&str>,
    needle: &str,
) -> Result<pb::Task, Box<dyn std::error::Error>> {
    let repositories = list_repositories(link).await?;
    let named: Option<Uuid> = match repo {
        Some(name) => Some(uuid_of(&resolve_repository(&repositories, name)?.id)),
        None => None,
    };
    let wanted = needle.trim().to_lowercase();

    let mut found = tasks_with_key(link, named, &wanted).await?;
    if found.is_empty() {
        let searched: Vec<Uuid> = match named {
            Some(id) => vec![id],
            None => repositories.iter().map(|r| uuid_of(&r.id)).collect(),
        };
        for repository in searched {
            for task in tasks_in(link, &Board::repository(repository), None, None).await? {
                if task.key.to_lowercase() == wanted || short_bytes(&task.id) == wanted {
                    found.push(task);
                }
            }
        }
    }
    match found.len() {
        1 => Ok(found.swap_remove(0)),
        0 => Err(format!("no task here is called {needle:?}").into()),
        n => Err(format!(
            "{needle:?} names a task on {n} boards. say which with --repo"
        )
        .into()),
    }
}

/// One note of a task's record, by the short id `show` prints.
///
/// The kind has to match. A note correcting an entry of another kind reads as a
/// correction and is not one, and the runner refuses it — so it is refused here
/// first, where the sentence can say which entry was meant.
fn find_note(
    notes: &[pb::TaskNote],
    short: &str,
    kind: NoteKind,
) -> Result<Uuid, Box<dyn std::error::Error>> {
    let wanted = short.trim().to_lowercase().replace('-', "");
    let matches: Vec<&pb::TaskNote> = notes
        .iter()
        .filter(|n| uuid_of(&n.id).simple().to_string().ends_with(&wanted))
        .collect();
    match matches.len() {
        1 => {
            let note = matches[0];
            if note_kind_of(note.kind) != Some(kind) {
                return Err(format!(
                    "that entry is a {}, and an entry may only be superseded by one of its own \
                     kind",
                    kind_word(note.kind)
                )
                .into());
            }
            Ok(uuid_of(&note.id))
        }
        0 => Err(format!("this task's record has no entry {short:?}").into()),
        n => Err(format!("{short:?} matches {n} entries, be more specific").into()),
    }
}

fn key_index(tasks: &[pb::Task]) -> std::collections::HashMap<Uuid, String> {
    tasks.iter().map(|t| (uuid_of(&t.id), t.key.clone())).collect()
}

fn new_acceptance(text: &str) -> pb::TaskAcceptanceItem {
    // An empty id is a NEW line, and the runner mints one. A client adding a
    // line does not have to invent a uuid to do it.
    pb::TaskAcceptanceItem { id: bytes::Bytes::new(), text: text.to_string(), met: false }
}

/// The sentence this CLI owns for an argument the runner named.
///
/// `None` for a word this build has never heard of, and the caller's own
/// sentence answers instead — which is what every one of these calls did
/// before the runner could say which field it meant. A runner newer than this
/// CLI will refuse things with words that are not here, and guessing at one
/// would put a confident, wrong sentence in front of somebody.
///
/// The runner's own words are switched on and never printed. These are this
/// CLI's sentences about this CLI's flags, which is the whole rule: a word
/// crosses the wire, the app owns the prose.
///
/// **The CLI's style is clap's.** Every error prints after clap's own
/// `error: `, beside clap's own refusals ("error: unexpected argument
/// '--nots' found"), so a sentence here starts lowercase and has no closing
/// full stop, as clap's, cargo's and rustc's do. The runner's sentences
/// (`farcooler_core::error::sentence`) are written for the apps, capitalized
/// and stopped, so each word that has one has this CLI's own here too, in
/// this style (`every_runner_sentence_has_one_in_this_clis_style`). The
/// runner's sentence stands only for a word newer than this build.
pub(crate) fn said_about(what: &str) -> Option<&'static str> {
    Some(match what {
        "title" => "a task needs a title, and it has to fit in a line",
        "adopt_not_local" => "that isn't a local branch. make a local branch for the work, from a remote one if need be, then adopt it",
        "decider_removed" => "this workflow waits on a member who was removed. the owner can publish one that names someone who is here",
        "adopt_alias" => "that branch is a second name for another branch. adopt the branch made for the work by its own name",
        "adopt_protected" => "that's the landing branch or a remote's default branch, which a run must never build on. adopt a branch made for the work",
        "adopt_remote_name" => "that names a remote's branch. make a local branch from it with `git branch <name> <remote>/<name>`, then adopt that",
        "adopt_engine" => "that branch or worktree belongs to another run. send that run back with `farcooler workflow send-back` instead, or adopt a branch made for the work",
        "adopt_unlisted" => "far cooler doesn't list that branch's worktree. add it to its workspace, then adopt the branch",
        "adopt_other_board" => "that branch's worktree belongs to another board. give it to this board with `farcooler worktree assign`, then adopt the branch",
        "adopt_busy" => "a terminal is still running in that branch's worktree. close it, then adopt the branch",
        "actor" => "that is not an actor. use user, manager, or agent:<terminal id>",
        "status" => "that is not a status this board has",
        "no_wait_line" => "a ticket waits on a person only with a wait line: the reason, who decides, and the choices. ask with `farcooler task ask <ticket> --body <reason> --decider <who> --option <choice>`, which moves it",
        "gate_newer_commit" => "that answer was for an older commit than the one the run waits with now, so nothing was done. answer it from Needs you",
        "gate_branch_moved" => "the ticket's branch has a newer commit than the one its run waits with, so nothing was done. send it back to have the new one checked",
        "gate_branch_ahead" => "the ticket's branch has a newer commit than the one its run waits with, so nothing was done. reply on the ticket to say what to do with the newer one",
        "gate_moved_on" => "the run no longer waits for that answer, so nothing was done",
        "gate_not_yours" => "that run waits for someone else's answer, so nothing was done",
        "gate_ends_run" => "only the owner, a Maintainer or the workspace's lead can end or restart a run, so nothing was done",
        "gate_no_commit" => "an answer to a run names the commit it is for, so nothing was done. answer it from Needs you, whose buttons carry it",
        "gate_refused" => "the run didn't take that answer, so nothing was done. its ticket says why, if the engine gave a reason",
        "options" => "a question can't offer a run's own button. only the engine asks for that",
        "kind" => "that is not a kind of entry",
        "body" => "an entry needs something written in it",
        "acceptance" => "one of those acceptance lines is not something this board can store",
        "extra_json" => "the extra for that entry has to be a JSON object",
        "supersedes" => "that entry is not one this task's record has",
        "worktree_id" => "that is not a worktree on this runner",
        "repository_id" => "that is not a repository on this runner",
        "query" => "say what to search for",
        "key" => "name a task",
        "task_key" => "that task isn't on the board of the worktree it was sent to",
        "check_in_hold_unresolved" => "this hold is unknown or still in flight; it cannot be cleared without proof the operation finished",
        "check_in_uncertain" => "an earlier check-in may have arrived. disable it, review the status, then enable with --acknowledge-uncertain",
        "check_in_authority_or_task" => "choose an open task on this workspace, leave wake-on-answer on, and use a verified owner connection",
        "not_orchestrator" => "only this workspace's current orchestrator can disable its check-in",

        "handoff_task" => "that task isn't on this workspace's board",
        "cycle" => "those two tasks would end up waiting on each other",
        "blocked_by" => "the task it would wait on is not on this runner",
        "not_lost" => "that terminal isn't lost anymore: it was already restarted or dismissed",
        // The workspace words, which the runner also has sentences for.
        "task_prefix" => "a prefix is a letter followed by up to seven letters or digits",
        "task_prefix_taken" => "that prefix is already used by another workspace",
        "name" => "a workspace needs a name",
        "main_workspace" => "Main can't be deleted",
        "workspace_not_empty" => "move its tasks (`farcooler task move`) and worktrees (`farcooler worktree assign`) to \
             another workspace, then stop and remove the terminals left in it (`farcooler terminal stop`, `farcooler terminal remove`)",
        "other_repository" => "that workspace is in a different repository",
        "main_checkout" => "the repository's main checkout always belongs to Main",
        "orchestrator_taken" => "this workspace already has an orchestrator running",
        "orchestrator_home" => "this workspace's folder couldn't be made, so its orchestrator wasn't started",
        "workspace" => "this terminal doesn't belong to a workspace yet",
        "role" => "choose a role: shell, agent or orchestrator",
        "task_ids" => "name at least one task to move",
        "in_pane" => "couldn't tell whether a person or an agent ran this in its pane, so nothing was recorded. run it from outside Far Cooler's panes, or answer in the app",
        "engine_lands" => "this board lands through the workflow engine now. landings from before the move are kept as history and can't be changed",
        "engine_owned" => "a workflow runs this ticket, so its column follows the run and can't be moved by hand. ask the orchestrator to use `farcooler workflow close` for work completed elsewhere",
        "engine_owned_ended" => "a workflow ran this ticket and its column is final, so it can't be moved by hand",
        "engine_dispatch" => "this workspace runs its work through its workflow, so a ticket isn't given a pane by hand. \
             track it with `farcooler workflow track`, then start it with `farcooler workflow start`",
        "engine_stage" => "this workspace runs its work through its workflow, so a ticket's stage follows its run. \
             move it with `farcooler workflow move`",
        // `terminal.agent_answer`'s conflicts (no command here sends `pr.thread_reply`, ov-647).
        "writer_busy" => "another client is writing to this terminal",
        "writer_taken_over" => "another client took over this terminal",
        "writer_available" => "this terminal is available for input",
        "not_held" => "someone already answered this",
        "not_delivered" => "the answer didn't reach the agent. try again",
        "not_a_person" => "only a person can answer this, not an agent: tell the owner it's waiting in Needs You",
        "rep_messenger" => "a rep only carries messages: it reads the board, messages the orchestrator and comments on cards",
        "person_only" => "only a person can turn that on, not an agent",
        "claude_too_old" => "this runner's Claude Code is too old to keep each person's login separate. update it to 1.0.8 or later",
        "lead_changed" => "this orchestrator runs on a different Claude login than the workspace's lead. start a new orchestrator to run it on the lead's",
        "login_gone" => "this pane ran on the Claude login of someone who's no longer on this runner, so it can't be restarted",
        "sign_in_too_old" | "sign_in_unreadable" | "sign_in_code" | "code_refused" | "own_device_only" | "sign_in_too_often" | "claude_sign_in_needed" | "codex_sign_in_needed" | "cursor_sign_in_needed" | "codex_server_name" | "unsupported" => crate::people::sign_in_said(what)?,
        _ => return None,
    })
}

/// A refusal from the runner, in this CLI's own words.
///
/// The runner sends a stable machine word and a message written for its own
/// log — "invalid argument: title", "resource version is stale". That text is
/// exactly what `farcooler_core::error::word` exists to keep off a screen, so
/// none of it is printed here.
///
/// `invalid` is the FALLBACK now rather than the whole answer. It used to be
/// the only thing this function had: `invalid-argument` covers a cycle, a
/// blocker naming no task, a bad actor and an over-long title, so each call
/// site had to guess which producer had fired from the call it had just made,
/// and `task block` guessed "those two tasks would end up waiting on each
/// other" for all four. The runner names the argument now (`Error.what`), so
/// `said_about` answers the ones this build knows and `invalid` answers the
/// rest — which is exactly the old behavior for a word this CLI is too old
/// to have heard of.
pub(crate) fn refused(err: ClientError, invalid: &str) -> Box<dyn std::error::Error> {
    Box::new(refusal(err, invalid))
}

/// A refusal from the runner, said in this CLI's words, that still carries
/// the runner's stable code.
///
/// The sentence is for a person; the code is for a script. `main`'s
/// `error_code_lines` prints `code: <word>` under `--json` for a bare
/// `ClientError`, and a refusal reworded into a `String` used to lose it on
/// the way: a `--json` caller couldn't tell `capability-unsupported`
/// from a conflict. This keeps the two together however often the sentence
/// is reworded (see `reworded`). `code` is `None` when there's no runner
/// code to keep: a transport failure, or a refusal of this CLI's own.
///
/// `what` is the runner's `Error.what`, kept for the same reason: a script
/// tells `not_held` from `not_delivered` by it, and both are one code.
#[derive(Debug)]
pub(crate) struct Refused {
    said: String,
    code: Option<i32>,
    what: String,
}

impl Refused {
    pub(crate) fn new(said: String, code: Option<i32>) -> Refused {
        Refused { said, code, what: String::new() }
    }

    /// A refusal that keeps the runner's `what` as well as its code.
    pub(crate) fn naming(said: String, code: i32, what: String) -> Refused {
        Refused { said, code: Some(code), what }
    }

    /// The runner's stable word for this refusal, if it sent one.
    pub(crate) fn word(&self) -> Option<&'static str> {
        self.code.map(farcooler_core::error::word_for)
    }

    /// Which argument or which conflict the runner named, if it named one.
    pub(crate) fn what(&self) -> Option<&str> {
        Some(self.what.as_str()).filter(|w| !w.is_empty())
    }

    /// The same refusal, and the same code, said differently.
    fn reworded(self, f: impl FnOnce(String) -> String) -> Refused {
        Refused { said: f(self.said), ..self }
    }
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.said)
    }
}

impl std::error::Error for Refused {}

/// `refused`, unboxed, for a caller that rewords it before it's returned.
pub(crate) fn refusal(err: ClientError, invalid: &str) -> Refused {
    let (code, what) = match err {
        ClientError::Daemon { code, what, .. } => (code, what),
        // `Codec` is transparent over `CodecError`, which is transparent over
        // `std::io::Error`, so left alone this arm prints "Broken pipe (os
        // error 32)" — an operating system's words, on a screen, about a
        // product it has never heard of. To whoever typed the command a broken
        // pipe, a closed socket and a garbled frame are one fact, so they get
        // one sentence.
        ClientError::VersionMismatch { .. } => {
            return uncoded("this Far Cooler and the runner's speak different protocols. update both");
        }
        ClientError::EmptyResult | ClientError::WrongResult { .. } => {
            return uncoded(crate::daemon_link::UNREADABLE);
        }
        _ => return uncoded("the runner stopped answering"),
    };
    let word = farcooler_core::error::word_for(code);
    let said: String = match word {
        "not-found" => "that task is not on this runner".to_string(),
        // This CLI's sentence for the word first, then the runner's own
        // sentence for a word newer than this build, and only then the call
        // site's guess. Never the word itself.
        "invalid-argument" => said_about(&what)
            .or_else(|| farcooler_core::error::sentence(&what))
            .unwrap_or(invalid)
            .to_string(),
        // A conflict with a name (a rep's pane refused, `rep_messenger`), else the stale read it usually is.
        "resource-conflict" => said_about(&what)
            .unwrap_or("this task changed while you were reading it. read it again and reapply the change")
            .to_string(),
        "scope-denied" => "this client may read the board but not write to it".to_string(),
        "capability-unsupported" => "this runner's Far Cooler is older than the board. update it and try again".to_string(),
        "auth-required" => "this client is not paired with the runner".to_string(),
        // The machine word rather than the runner's prose: it is a stable,
        // client-facing vocabulary, and it is what a bug report needs.
        other => format!("the runner refused that ({other})"),
    };
    Refused::naming(said, code, what)
}

fn uncoded(said: &str) -> Refused {
    Refused::new(said.to_string(), None)
}

// ---------------------------------------------------------------------------
// The seam between a command and the runner
// ---------------------------------------------------------------------------

/// The one seam between a command and a runner: send a request, get its
/// answer. A test that fakes this sees the real requests, keys and actors and
/// all. No test in this crate starts a daemon.
///
/// The board reads that choose which board a command means (`board_for`,
/// `repository_for`, `find_task`) go through it too, for the same reason.
pub(crate) trait DispatchLink {
    /// What the runner said it can do, in its handshake.
    fn capabilities(&self) -> Vec<String>;
    async fn call(&mut self, req: pb::Request) -> Result<pb::Result, ClientError>;
}

impl DispatchLink for crate::Link {
    fn capabilities(&self) -> Vec<String> {
        self.daemon_capabilities().to_vec()
    }
    async fn call(&mut self, req: pb::Request) -> Result<pb::Result, ClientError> {
        crate::Link::call(self, req).await
    }
}

// ---------------------------------------------------------------------------
// Time, as a person writes it and as a person reads it
// ---------------------------------------------------------------------------

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

/// How long since `since`, in seconds. Never negative: a runner whose clock is
/// a little ahead of this one has not moved a task in the future.
fn stale_for_seconds(since: i64, now: i64) -> i64 {
    tasks_json::stale_for_seconds(since, now)
}

/// `moved 2h ago`, or `moved just now`: when anything last moved on the task,
/// on `tasks_json::last_moved`'s clock. Was `for 2h`, the time in its status,
/// which a card with a note ten minutes ago would have printed as three days.
fn moved_line(task: &pb::Task, now: i64) -> String {
    match spoken_gap(stale_for_seconds(tasks_json::last_moved(task), now)).as_str() {
        "just now" => "moved just now".to_string(),
        gap => format!("moved {gap} ago"),
    }
}

/// A length of time written the way a person types it: `45s`, `10m`, `2h`, `3d`.
fn parse_gap(raw: &str) -> Result<Duration, String> {
    let text = raw.trim();
    let bad = || {
        format!("{raw:?} is not a length of time. write it as 45s, 10m, 2h or 3d")
    };
    let unit = text.chars().next_back().ok_or_else(bad)?;
    let seconds: u64 = match unit {
        's' => 1,
        'm' => 60,
        'h' => 3_600,
        'd' => 86_400,
        _ => return Err(bad()),
    };
    let count: u64 = text[..text.len() - unit.len_utf8()].parse().map_err(|_| bad())?;
    Ok(Duration::from_secs(count.checked_mul(seconds).ok_or_else(bad)?))
}

/// A gap, short enough for a column.
fn spoken_gap(seconds: i64) -> String {
    match seconds {
        s if s < 60 => "just now".to_string(),
        s if s < 3_600 => format!("{}m", s / 60),
        s if s < 86_400 => format!("{}h", s / 3_600),
        s => format!("{}d", s / 86_400),
    }
}

#[cfg(test)]
#[path = "tasks_skill_tests.rs"]
mod skill_tests;

#[cfg(test)]
mod tests {
    use super::skill_tests::shell_words;
    use super::*;

    /// A task with a real record on it: a decision, a decision that replaced
    /// it, and the progress chatter both of those are buried in.
    ///
    /// The progress note carries the word "progress" as its KIND and "building"
    /// in its body, and both are what the negative assertions below are for. A
    /// fixture whose history happens not to contain the words would make those
    /// assertions unfailable — they would pass against a renderer that printed
    /// every note every time.
    fn a_task_with_history() -> pb::TaskDetail {
        let task = pb::Task {
            id: id_bytes(Uuid::now_v7()),
            resource_version: 4,
            repository_id: id_bytes(Uuid::now_v7()),
            key: "fc-42".to_string(),
            title: "the board an agent can read".to_string(),
            // Deliberately NOT `in_progress`: that word would put "progress"
            // into a full render for a reason that has nothing to do with the
            // history, and the assertion below is about the history.
            status: pb_status(TaskStatus::InReview),
            status_since: now_millis() - 7_200_000,
            intent: "an agent should reach the board without a person".to_string(),
            acceptance: vec![pb::TaskAcceptanceItem {
                id: id_bytes(Uuid::now_v7()),
                text: "the suite is green".to_string(),
                met: false,
            }],
            constraints: vec!["additive migrations only".to_string()],
            labels: vec!["board".to_string()],
            worktree_id: None,
            created_at: now_millis() - 86_400_000,
            updated_at: now_millis() - 7_200_000,
            workspace_id: id_bytes(Uuid::now_v7()),
            ..Default::default()
        };
        let task_id = task.id.clone();
        let note = |kind: NoteKind, body: &str, extra: &str| pb::TaskNote {
            id: id_bytes(Uuid::now_v7()),
            task_id: task_id.clone(),
            kind: pb_note_kind(kind),
            actor: "manager".to_string(),
            at: now_millis(),
            body: body.to_string(),
            extra_json: extra.to_string(),
            supersedes: None,
        };
        let notes = vec![
            note(NoteKind::Decision, "we will use sqlite", r#"{"rejected":["postgres"]}"#),
            note(NoteKind::Progress, "building the store layer", ""),
            note(NoteKind::Finding, "the trigger refuses an update", ""),
        ];
        pb::TaskDetail { task: Some(task), notes, blocks: Vec::new(), older_notes_before: None }
    }

    /// A block nobody explained still prints as a finished line.
    ///
    /// `set_block` stores an empty reason for a block written without
    /// `--reason`, so this is a state the board really holds, not a
    /// hypothetical -- and `"waits on {id}  {reason}"` rendered it as an id
    /// followed by two spaces and nothing, which reads as a renderer that
    /// dropped something rather than as a block with nothing to say.
    ///
    /// Both directions are asserted, because either alone is passable by a
    /// renderer that has stopped doing its job: dropping the reason entirely
    /// satisfies the trailing-space check, and always prepending the two
    /// spaces satisfies the reason check.
    #[test]
    fn a_block_with_no_reason_prints_no_trailing_gap() {
        let mut detail = a_task_with_history();
        let explained = id_bytes(Uuid::now_v7());
        let bare = id_bytes(Uuid::now_v7());
        detail.blocks = vec![
            pb::TaskBlock {
                task_id: detail.task.as_ref().unwrap().id.clone(),
                blocked_by: explained.clone(),
                reason: "needs the migration first".to_string(),
            },
            pb::TaskBlock {
                task_id: detail.task.as_ref().unwrap().id.clone(),
                blocked_by: bare.clone(),
                reason: String::new(),
            },
        ];

        // The board read names both, as it would on this runner.
        let keys = [(uuid_of(&explained), "fc-7".to_string()), (uuid_of(&bare), "fc-8".to_string())].into();
        let rendered = render_show(&detail, &["blocks"], None, &keys, false);

        let (explained, bare) = ("fc-7", "fc-8");
        assert!(
            rendered.contains(&format!("waits on {explained}  needs the migration first\n")),
            "a reason that was written is still printed beside its blocker:\n{rendered}"
        );
        assert!(
            rendered.contains(&format!("waits on {bare}\n")),
            "a block with no reason ends at its blocker, with no gap after it:\n{rendered}"
        );
    }

    /// A manager surveying thirty tasks must be able to ask for three fields.
    /// Pulling every history on every wake-up is how the loop gets slow and
    /// expensive, and it gets slower as the board gets more useful.
    #[test]
    fn show_returns_only_the_fields_that_were_asked_for() {
        let rendered = render_show(&a_task_with_history(), &["intent", "acceptance"], None, &Default::default(), false);
        assert!(rendered.contains("intent"));
        assert!(rendered.contains("acceptance"));
        assert!(!rendered.contains("progress"), "history was not asked for");
        // And the fixture really would have said it, so the line above is
        // doing work rather than passing on an accident of the data.
        let whole = render_show(&a_task_with_history(), &[], None, &Default::default(), false);
        assert!(whole.contains("progress"), "the fixture carries a progress note");
    }

    #[test]
    fn decisions_can_be_read_without_the_progress_chatter() {
        let rendered = render_show(&a_task_with_history(), &[], Some(NoteKind::Decision), &Default::default(), false);
        assert!(rendered.contains("use sqlite"));
        assert!(!rendered.contains("building"), "progress notes are the noise this skips");
        // The other kinds go too, not just the loud one.
        assert!(!rendered.contains("the trigger refuses"));
    }

    /// Agents parse this. A human-formatted table that shifts when a title
    /// grows is a parser that breaks on a Tuesday.
    #[test]
    fn json_output_is_a_stable_shape_and_not_a_rendered_table() {
        let row = a_task_with_history().task.expect("the fixture's row");
        let out = render_list_json(&[row]);
        let parsed: serde_json::Value = serde_json::from_str(&out).expect("valid json");
        // Parsed structure, never a substring of the serialization: a rendered
        // table containing the word "key" would satisfy a substring check.
        assert!(parsed["tasks"][0]["key"].is_string());
        assert!(parsed["tasks"][0]["status"].is_string());
        assert!(parsed["tasks"][0]["stale_for_seconds"].is_number());
        assert_eq!(parsed["tasks"][0]["key"], "fc-42");
        assert_eq!(parsed["tasks"][0]["status"], "in_review");
        // Two hours of sitting still, to the second, so a renderer that
        // printed a spoken gap here instead of a number fails.
        let sat = parsed["tasks"][0]["stale_for_seconds"].as_i64().expect("a number");
        assert!((7_195..=7_205).contains(&sat), "sat for {sat}s");
        assert!(parsed["tasks"][0]["worktree_id"].is_null(), "a task with no lane says so");
    }

    /// `FARCOOLER_TASK` is what a dispatched pane carries (the daemon's
    /// `with_pane_env`). This pins the reading side of that contract.
    #[test]
    fn a_task_argument_defaults_to_the_panes_own_task() {
        assert_eq!(resolve_key(None, Some("fc-42".to_string())), Some("fc-42".to_string()));
        assert_eq!(
            resolve_key(Some("fc-9".to_string()), Some("fc-42".to_string())),
            Some("fc-9".to_string()),
            "an explicit key always wins over the environment"
        );
        assert_eq!(resolve_key(None, None), None);
        // An exported-but-empty variable is not a ticket. A shell that does
        // `export FARCOOLER_TASK=` would otherwise send an empty key.
        assert_eq!(resolve_key(None, Some("   ".to_string())), None);
    }

    /// Every command and flag under `task`, to full depth, as a person would
    /// type it: `("task note", Some("supersedes"))`, `("task note", None)`.
    ///
    /// Recursive on purpose. A walk that stopped at the first level would say
    /// nothing at all about a nested `task note edit`, and the guard below
    /// would pass by never having looked — which is worse than no guard,
    /// because the next author reads a green suite as permission.
    #[cfg(test)]
    fn every_command_and_flag(
        command: &clap::Command,
        path: &str,
    ) -> Vec<(String, Option<String>)> {
        let mut found = Vec::new();
        for sub in command.get_subcommands() {
            let here = format!("{path} {}", sub.get_name());
            found.push((here.clone(), None));
            for arg in sub.get_arguments() {
                if let Some(flag) = arg.get_long() {
                    found.push((here.clone(), Some(flag.to_string())));
                }
            }
            found.extend(every_command_and_flag(sub, &here));
        }
        found
    }

    /// The walk really does go all the way down.
    ///
    /// Guarded directly, on a tree built for the purpose, because `task` has no
    /// nested command today: asserting recursion only through the real tree
    /// would leave a walk quietly flattened to one level green until somebody
    /// added one — which is the exact moment the guard below is most needed and
    /// the exact moment nobody is looking at it.
    #[test]
    fn the_walk_goes_all_the_way_down() {
        let probe = clap::Command::new("probe").subcommand(
            clap::Command::new("outer").subcommand(
                clap::Command::new("inner").arg(clap::Arg::new("deep").long("deep")),
            ),
        );
        let surface = every_command_and_flag(&probe, "probe");
        assert!(surface.contains(&("probe outer".to_string(), None)), "{surface:?}");
        assert!(surface.contains(&("probe outer inner".to_string(), None)), "{surface:?}");
        assert!(
            surface.contains(&("probe outer inner".to_string(), Some("deep".to_string()))),
            "a flag on a subcommand of a subcommand was never visited: {surface:?}"
        );
    }

    /// The one write in this surface that touches the record only ever ADDS.
    ///
    /// `task_notes` carries a `BEFORE UPDATE` trigger that refuses
    /// unconditionally, so a flag here that edited or deleted an entry would
    /// compile, ship, and fail at runtime in front of whoever typed it. This
    /// walks the parsed command tree rather than the source, TO FULL DEPTH, so
    /// a flag added anywhere under `task` is caught wherever it was written —
    /// including on a subcommand of a subcommand, which is the shape a
    /// one-level walk would wave straight through.
    #[test]
    fn nothing_here_can_edit_or_delete_an_entry_in_the_record() {
        let command = TaskCmd::augment_subcommands(clap::Command::new("task"));
        let surface = every_command_and_flag(&command, "task");
        // A walk that visited nothing would satisfy every assertion below. This
        // is the proof it went somewhere and reached a flag, not just a name.
        assert!(
            surface.contains(&("task note".to_string(), Some("supersedes".to_string()))),
            "the walk did not reach `task note --supersedes`"
        );

        let forbidden = ["edit", "amend", "delete", "remove", "rewrite", "redact"];
        for (name, flag) in &surface {
            let typed = match flag {
                Some(flag) => format!("{name} --{flag}"),
                None => name.clone(),
            };
            for word in forbidden {
                let says = flag.as_deref().unwrap_or(name);
                assert!(!says.contains(word), "`{typed}` can change the record");
            }
        }

        // And the shape that must remain: correcting the record is a NEW entry
        // pointing at the old one.
        let note = command.get_subcommands().find(|s| s.get_name() == "note").expect("note");
        let mut flags: Vec<&str> = note
            .get_arguments()
            .filter_map(|a| a.get_long())
            .filter(|f| *f != "help")
            .collect();
        flags.sort_unstable();
        assert_eq!(flags, ["actor", "body", "kind", "rejected", "repo", "supersedes"]);
    }

    /// Two tables mapped by hand in two directions, which is exactly where an
    /// arm gets copied onto the wrong neighbor.
    #[test]
    fn every_status_and_kind_survives_the_round_trip() {
        for status in [
            TaskStatus::Backlog,
            TaskStatus::Todo,
            TaskStatus::NeedsDecision,
            TaskStatus::InProgress,
            TaskStatus::InReview,
            TaskStatus::Done,
            TaskStatus::Cancelled,
        ] {
            assert_eq!(status_of(pb_status(status)), Some(status), "{status:?}");
            assert_eq!(status_word(pb_status(status)), status.as_str());
            assert_eq!(status_named(status.as_str()), Ok(status));
        }
        for kind in [
            NoteKind::Decision,
            NoteKind::Finding,
            NoteKind::Question,
            NoteKind::Answer,
            NoteKind::Progress,
            NoteKind::Comment,
            NoteKind::StatusChange,
            NoteKind::Created,
        ] {
            assert_eq!(note_kind_of(pb_note_kind(kind)), Some(kind), "{kind:?}");
            assert_eq!(kind_word(pb_note_kind(kind)), kind.as_str());
        }
        // A number no version of this build defines. Never defaulted: a runner
        // newer than this CLI naming a status it has not heard of must not have
        // a finished task printed as unstarted.
        assert_eq!(status_of(9_999), None);
        assert_eq!(status_word(9_999), "unknown");
        assert_eq!(note_kind_of(9_999), None);
        // The two the runner writes and refuses to be handed.
        assert!(writable_kind("status_change").is_err());
        assert!(writable_kind("created").is_err());
        assert_eq!(writable_kind("decision"), Ok(NoteKind::Decision));
    }

    /// An agent that forgets to name itself must not file its work under a
    /// person, and a typo in a terminal id must not either.
    #[test]
    fn a_write_names_who_made_it_and_a_typo_is_refused() {
        // Nobody named is a person at a client, which is what `user` means —
        // and it is SENT, rather than left for the runner's empty-string
        // default to decide.
        assert_eq!(actor_from(None), Ok(Actor::User));
        assert_eq!(Actor::User.to_string(), "user");
        assert_eq!(actor_from(Some("manager")), Ok(Actor::Manager));
        let terminal = Uuid::now_v7();
        assert_eq!(
            actor_from(Some(&format!("agent:{terminal}"))),
            Ok(Actor::Agent { terminal })
        );
        for raw in ["agent:not-a-uuid", "agent:", "AGENT", "robot", "", "runner"] {
            assert!(actor_from(Some(raw)).is_err(), "{raw:?} was accepted");
        }
    }

    #[test]
    fn a_length_of_time_reads_the_way_a_person_writes_it() {
        assert_eq!(parse_gap("45s"), Ok(Duration::from_secs(45)));
        assert_eq!(parse_gap("10m"), Ok(Duration::from_secs(600)));
        assert_eq!(parse_gap(" 2h "), Ok(Duration::from_secs(7_200)));
        assert_eq!(parse_gap("3d"), Ok(Duration::from_secs(259_200)));
        for raw in ["", "2", "2w", "d", "-1d", "two days", "9999999999999999999d"] {
            assert!(parse_gap(raw).is_err(), "{raw:?} was accepted");
        }
    }

    /// A section name nobody has is refused, rather than printing nothing.
    ///
    /// A typo that printed an empty card looks exactly like a task with nothing
    /// on it, which is the one answer this must never give by accident.
    #[test]
    fn an_unknown_section_is_refused_rather_than_printed_as_emptiness() {
        assert_eq!(asked_fields(None), Ok(Vec::new()));
        assert_eq!(
            asked_fields(Some("intent, acceptance")),
            Ok(vec!["intent".to_string(), "acceptance".to_string()])
        );
        assert!(asked_fields(Some("intent,notes")).is_err());
        assert!(asked_fields(Some("history")).is_ok());
    }

    /// The record is read by short id, and only an entry of the same kind may
    /// be superseded — a note correcting an entry of another kind reads as a
    /// correction and is not one.
    #[test]
    fn an_entry_is_superseded_by_one_of_its_own_kind() {
        let detail = a_task_with_history();
        let decision = &detail.notes[0];
        let short = short_bytes(&decision.id);
        assert_eq!(
            find_note(&detail.notes, &short, NoteKind::Decision).expect("found"),
            uuid_of(&decision.id)
        );
        assert!(find_note(&detail.notes, &short, NoteKind::Finding).is_err());
        assert!(find_note(&detail.notes, "deadbeef", NoteKind::Decision).is_err());
    }

    /// A flag that was typed decides something.
    ///
    /// `--notes decision` alongside `--fields intent` used to be accepted and
    /// then dropped on the floor: the history section was not in `--fields`, so
    /// the narrowing had nothing to narrow and the user was told nothing. The
    /// flag now brings its own section with it. (The other half of this — that
    /// `--json` with `--fields` is REFUSED rather than silently answered in
    /// full — is a check in the `Show` arm, above the first round trip.)
    #[test]
    fn asking_for_one_kind_of_note_is_asking_for_the_history() {
        let rendered = render_show(&a_task_with_history(), &["intent"], Some(NoteKind::Decision), &Default::default(), false);
        assert!(rendered.contains("intent"), "the section that was named");
        assert!(rendered.contains("use sqlite"), "and the notes that were asked for");
        // Still a narrowing, not a floodgate.
        assert!(!rendered.contains("building"), "progress notes were not asked for");
        assert!(!rendered.contains("acceptance"), "nor was anything else");
    }

    /// An operating system's words never reach a screen.
    ///
    /// A socket that dies mid-request surfaces as `ClientError::Codec`, which
    /// is transparent over `CodecError`, which is transparent over
    /// `std::io::Error` — so the untreated string is "Broken pipe (os error
    /// 32)", which says nothing to whoever typed the command and names a
    /// product it has never heard of. A stable machine word crosses the wire
    /// and this CLI owns every sentence.
    #[test]
    fn a_broken_socket_is_a_sentence_and_never_an_os_error() {
        let broken = ClientError::Codec(farcooler_transport::CodecError::Io(
            std::io::Error::new(std::io::ErrorKind::BrokenPipe, "Broken pipe (os error 32)"),
        ));
        let said = refused(broken, "unused").to_string();
        assert!(!said.contains("os error"), "an OS error reached a screen: {said}");
        assert!(!said.contains("Broken pipe"), "an OS error reached a screen: {said}");
        assert_eq!(said, "the runner stopped answering");

        // The daemon's own refusals still say their own specific thing, and
        // still never carry its log prose.
        let denied = ClientError::Daemon {
            code: pb::ErrorCode::ScopeDenied as i32,
            retryable: false,
            message: "scope denied: control".to_string(),
            what: String::new(),
        };
        let said = refused(denied, "unused").to_string();
        assert_eq!(said, "this client may read the board but not write to it");
        assert!(
            !said.contains("scope denied: control"),
            "the runner's log prose reached a screen"
        );
    }

    /// A refusal the runner named beats the guess the call site made.
    ///
    /// The bug: `invalid-argument` covers a cycle, a blocker naming no task, a
    /// bad actor and an over-long title, so `refused` took the sentence as a
    /// per-call-site parameter and `task block` passed "those two tasks would
    /// end up waiting on each other" for all four. Telling somebody about a
    /// cycle when what they got wrong was the blocker's id is a confident,
    /// wrong sentence -- and it reads exactly like a right one.
    #[test]
    fn a_named_argument_answers_instead_of_the_call_sites_guess() {
        let refusal = |what: &str| {
            refused(
                ClientError::Daemon {
                    code: pb::ErrorCode::InvalidArgument as i32,
                    retryable: false,
                    message: format!("invalid argument: {what}"),
                    what: what.to_string(),
                },
                // What `task block` passes, which is right for exactly one of
                // the two words below.
                "those two tasks would end up waiting on each other",
            )
            .to_string()
        };

        assert_eq!(refusal("cycle"), "those two tasks would end up waiting on each other");
        assert_eq!(refusal("blocked_by"), "the task it would wait on is not on this runner");
        assert_ne!(
            refusal("blocked_by"),
            refusal("cycle"),
            "two different mistakes must not read as the same one"
        );

        // The runner's log prose never reaches the screen, whatever it says.
        assert!(!refusal("blocked_by").contains("invalid argument"));
    }

    /// A word this build has never heard of falls back rather than guesses.
    ///
    /// A runner newer than this CLI refuses things with words that are not in
    /// `said_about`. The old behavior -- the call site's own sentence -- is
    /// the right answer for those, and inventing one from the word would put
    /// the runner's vocabulary on a screen.
    #[test]
    fn an_argument_this_cli_has_never_heard_of_keeps_the_old_sentence() {
        let said = refused(
            ClientError::Daemon {
                code: pb::ErrorCode::InvalidArgument as i32,
                retryable: false,
                message: "invalid argument: some_future_field".to_string(),
                what: "some_future_field".to_string(),
            },
            "that board could not be read",
        )
        .to_string();
        assert_eq!(said, "that board could not be read");
        assert!(!said.contains("some_future_field"), "the runner's word reached a screen: {said}");
    }

    /// The other half of "a flag that was typed decides something".
    ///
    /// `show --json --fields intent` used to accept both and answer with the
    /// whole task, dropping `--fields` in silence. It is refused by name now,
    /// before any round trip. Each flag alone is still fine, and `--notes`
    /// works with either.
    #[test]
    fn asking_a_person_and_a_parser_the_same_question_is_refused() {
        assert!(one_question_at_a_time(true, Some("intent")).is_err());
        assert!(one_question_at_a_time(true, None).is_ok());
        assert!(one_question_at_a_time(false, Some("intent")).is_ok());
        assert!(one_question_at_a_time(false, None).is_ok());
    }

    /// A clock that runs a little ahead has not moved a task in the future.
    #[test]
    fn a_gap_is_never_negative() {
        assert_eq!(stale_for_seconds(1_000, 0), 0);
        // `task show`: three days in status, a note two hours ago.
        let day = 86_400_000;
        let noted = pb::Task { status_since: 0, updated_at: 3 * day - 7_200_000, ..Default::default() };
        assert_eq!(moved_line(&noted, 3 * day), "moved 2h ago");
        let old_runner = pb::Task { status_since: day, ..Default::default() };
        assert_eq!(moved_line(&old_runner, 3 * day), "moved 2d ago", "no updated_at: the status clock");
        assert_eq!(moved_line(&pb::Task { status_since: 3 * day, ..Default::default() }, 3 * day), "moved just now");
        assert_eq!(stale_for_seconds(0, 7_200_000), 7_200);
        assert_eq!(spoken_gap(0), "just now");
        assert_eq!(spoken_gap(7_200), "2h");
        assert_eq!(spoken_gap(259_200), "3d");
    }

    // ---- the board, against a fake runner ----

    const REPO: [u8; 16] = [0xa; 16];
    const OTHER_REPO: [u8; 16] = [0xb; 16];
    const LANE: Uuid = Uuid::from_u128(0x1a);
    const MADE: Uuid = Uuid::from_u128(0xabc);
    const PANE: Uuid = Uuid::from_u128(0xdef);
    const TASK: Uuid = Uuid::from_u128(0x7a5);
    const MAIN: Uuid = Uuid::from_u128(0x3a1);
    const BILLING: Uuid = Uuid::from_u128(0xb11);

    fn lane(id: Uuid, name: &str, repository: [u8; 16]) -> pb::Worktree {
        pb::Worktree {
            id: id_bytes(id),
            task_name: name.into(),
            repository_id: repository.to_vec().into(),
            ..Default::default()
        }
    }

    /// A runner, faked at the one seam `dispatch` has: every request it is
    /// sent is kept, and answered from canned lists, or refused by method.
    struct FakeLink {
        capabilities: Vec<String>,
        worktrees: Vec<pb::Worktree>,
        terminals: Vec<pb::Terminal>,
        refuse: Option<(&'static str, &'static str)>,
        /// The argument a refusal names (`Error.what`).
        refused_argument: &'static str,
        /// What the task waits on, as `task.get` answers.
        blocks: Vec<pb::TaskBlock>,
        /// The tasks it waits on, as `task.get` of each answers.
        blockers: Vec<pb::Task>,
        /// The new pane's state in `terminal.create`'s answer.
        opened: pb::TerminalState,
        /// Its state in each `terminal.list` after that, in order; the last
        /// one stands once they run out.
        pane_reads: Vec<pb::TerminalState>,
        /// What `repository.list`, `workspace.list` and `task.list` answer.
        repositories: Vec<pb::Repository>,
        workspaces: Vec<pb::Workspace>,
        tasks: Vec<pb::Task>,
        /// Tasks per `task.list` page when the request pages; 0 answers every task at once, as a runner too old
        /// to page does.
        page: usize,
        sent: Vec<pb::Request>,
    }

    impl Default for FakeLink {
        fn default() -> Self {
            FakeLink {
                capabilities: farcooler_protocol::capability::ALL.iter().map(|c| c.to_string()).collect(),
                worktrees: vec![lane(LANE, "lane", REPO)],
                terminals: Vec::new(),
                refuse: None,
                refused_argument: "",
                blocks: Vec::new(),
                blockers: Vec::new(),
                opened: pb::TerminalState::Running,
                pane_reads: Vec::new(),
                page: 0,
                repositories: vec![
                    pb::Repository { id: REPO.to_vec().into(), display_name: "repo".into(), ..Default::default() },
                    pb::Repository { id: OTHER_REPO.to_vec().into(), display_name: "other".into(), ..Default::default() },
                ],
                workspaces: vec![
                    pb::Workspace {
                        id: id_bytes(MAIN),
                        repository_id: REPO.to_vec().into(),
                        name: "Main".into(),
                        task_prefix: "fc".into(),
                        is_main: true,
                        ..Default::default()
                    },
                    pb::Workspace {
                        id: id_bytes(BILLING),
                        repository_id: REPO.to_vec().into(),
                        name: "Billing".into(),
                        task_prefix: "bil".into(),
                        ..Default::default()
                    },
                ],
                tasks: Vec::new(),
                sent: Vec::new(),
            }
        }
    }

    impl DispatchLink for FakeLink {
        fn capabilities(&self) -> Vec<String> {
            self.capabilities.clone()
        }
        async fn call(&mut self, req: pb::Request) -> Result<pb::Result, ClientError> {
            let method = req.method.clone();
            self.sent.push(req);
            if let Some((refused, word)) = self.refuse
                && refused == method
            {
                let code = [
                    pb::ErrorCode::CapabilityUnsupported,
                    pb::ErrorCode::ResourceConflict,
                    pb::ErrorCode::InvalidArgument,
                    pb::ErrorCode::NotFound,
                    pb::ErrorCode::BranchExists,
                ]
                .into_iter()
                .find(|c| farcooler_core::error::word_for(*c as i32) == word)
                .expect("a code this fake knows") as i32;
                return Err(ClientError::Daemon {
                    code,
                    retryable: false,
                    message: String::new(),
                    what: self.refused_argument.into(),
                });
            }
            let pane = |state: pb::TerminalState| pb::Terminal {
                id: id_bytes(PANE),
                state: state as i32,
                ..Default::default()
            };
            let value = match method.as_str() {
                "worktree.list" => result::Value::WorktreeList(pb::WorktreeList { items: self.worktrees.clone() }),
                "repository.list" => {
                    result::Value::RepositoryList(pb::RepositoryList { items: self.repositories.clone() })
                }
                "workspace.list" => {
                    let asked = self.sent.last().and_then(|r| r.target_resource_id.clone());
                    let items = self
                        .workspaces
                        .iter()
                        .filter(|w| asked.as_ref().is_none_or(|repo| w.repository_id == *repo))
                        .cloned()
                        .collect();
                    result::Value::WorkspaceList(pb::WorkspaceList { items })
                }
                "task.list" => {
                    let after = match &self.sent.last().and_then(|r| r.payload.clone()) {
                        Some(request::Payload::TaskList(l)) => l.page_after.clone(),
                        _ => None,
                    };
                    match after.filter(|_| self.page > 0) {
                        None => result::Value::TaskList(pb::TaskList { next_page_after: None, items: self.tasks.clone(), reads: None, ..Default::default() }),
                        Some(after) => {
                            let start = self.tasks.iter().position(|t| t.id == after).map_or(0, |i| i + 1);
                            let items: Vec<_> = self.tasks.iter().skip(start).take(self.page).cloned().collect();
                            let more = start + items.len() < self.tasks.len();
                            let next_page_after = more.then(|| items.last().unwrap().id.clone());
                            result::Value::TaskList(pb::TaskList { next_page_after, items, reads: None, ..Default::default() })
                        }
                    }
                }
                "terminal.list" => {
                    let mut items = self.terminals.clone();
                    if self.sent.iter().any(|r| r.method == "terminal.create") {
                        let state = match self.pane_reads.len() {
                            0 => self.opened,
                            1 => self.pane_reads[0],
                            _ => self.pane_reads.remove(0),
                        };
                        items.push(pane(state));
                    }
                    result::Value::TerminalList(pb::TerminalList { items, ..Default::default() })
                }
                "worktree.create" => result::Value::Worktree(lane(MADE, "fix-it", REPO)),
                // A board with no published workflow, so a pane opens by hand (ov-1011).
                "workflow.get" => result::Value::WorkflowReply(pb::WorkflowReply { schema: 1, json: r#"{"schema":1,"configuration":null,"state":null}"#.into() }),
                "terminal.create" => result::Value::Terminal(pane(self.opened)),
                "task.update" | "task.set_status" => result::Value::Task(fc_2()),
                "task.get" => {
                    let asked = self.sent.last().and_then(|r| r.target_resource_id.clone()).unwrap_or_default();
                    match self.blockers.iter().find(|b| b.id == asked) {
                        Some(blocker) => result::Value::TaskDetail(pb::TaskDetail {
                            task: Some(blocker.clone()),
                            ..Default::default()
                        }),
                        None if asked == id_bytes(TASK) => result::Value::TaskDetail(pb::TaskDetail {
                            task: Some(fc_2()),
                            notes: Vec::new(),
                            blocks: self.blocks.clone(),
                            older_notes_before: None,
                        }),
                        None => return Err(ClientError::Daemon {
                            code: pb::ErrorCode::NotFound as i32,
                            retryable: false,
                            message: String::new(),
                            what: String::new(),
                        }),
                    }
                }
                other => panic!("dispatch sent {other}, which this fake doesn't expect"),
            };
            Ok(pb::Result { value: Some(value) })
        }
    }

    impl FakeLink {
        fn methods(&self) -> Vec<&str> {
            self.sent.iter().map(|r| r.method.as_str()).collect()
        }
        fn sent(&self, method: &str) -> &pb::Request {
            self.sent.iter().find(|r| r.method == method).unwrap_or_else(|| panic!("{method} was not sent"))
        }
    }

    fn fc_2() -> pb::Task {
        pb::Task {
            id: id_bytes(TASK),
            key: "fc-2".into(),
            title: "the work".into(),
            repository_id: REPO.to_vec().into(),
            status: pb_status(TaskStatus::Todo),
            ..Default::default()
        }
    }

    /// The workspace `task.list` was sent for, if any, and whether the
    /// request names the capability a workspace needs.
    fn listed(link: &FakeLink) -> (Option<Uuid>, bool) {
        let req = link.sent("task.list");
        let Some(request::Payload::TaskList(p)) = &req.payload else { panic!("payload") };
        let needs = req.required_capabilities.iter().any(|c| c == farcooler_protocol::capability::WORKSTREAMS);
        (p.workspace_id.as_deref().map(uuid_of), needs)
    }

    async fn list_as(link: &mut FakeLink, repo: Option<&str>, workspace: Option<&str>, env: Option<Uuid>) -> Board {
        let board = board_for(link, repo, workspace, env.map(|u| u.to_string())).await.expect("a board");
        tasks_in(link, &board, None, None).await.expect("read");
        board
    }

    /// ov-1298: a board read a page at a time comes back whole and in order, one request per page, each naming
    /// the last page's last task.
    #[tokio::test]
    async fn task_list_reads_a_long_board_a_page_at_a_time() {
        let mut link = FakeLink { page: 2, ..Default::default() };
        link.tasks = (0..5u8)
            .map(|n| pb::Task { id: id_bytes(Uuid::from_bytes([n + 1; 16])), title: format!("ticket {n}"), ..Default::default() })
            .collect();
        let board = board_for(&mut link, Some("repo"), None, None).await.expect("a board");
        let tasks = tasks_in(&mut link, &board, None, None).await.expect("read");
        let titles: Vec<_> = tasks.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(titles, ["ticket 0", "ticket 1", "ticket 2", "ticket 3", "ticket 4"]);
        let afters: Vec<_> = link.sent.iter().filter(|r| r.method == "task.list").map(|r| match &r.payload {
            Some(request::Payload::TaskList(l)) => l.page_after.clone().expect("every read pages"),
            _ => panic!("payload"),
        }).collect();
        assert_eq!(afters, [bytes::Bytes::new(), link.tasks[1].id.clone(), link.tasks[3].id.clone()]);
    }

    /// `task list` reads the pane's own workspace's board; with no pane
    /// workspace it reads the whole repository; `--workspace` beats both.
    #[tokio::test]
    async fn task_list_defaults_to_the_panes_workspace() {
        let mut link = FakeLink::default();
        list_as(&mut link, None, None, Some(BILLING)).await;
        assert_eq!(listed(&link), (Some(BILLING), true), "the pane's own board");

        let mut link = FakeLink::default();
        let board = list_as(&mut link, Some("repo"), None, None).await;
        assert_eq!(listed(&link), (None, false), "the whole repository");
        assert_eq!(board.repository, uuid_of(&REPO));

        let mut link = FakeLink::default();
        list_as(&mut link, None, Some("main"), Some(BILLING)).await;
        assert_eq!(listed(&link), (Some(MAIN), true), "--workspace beats the pane");

        // `--repo` naming another repository than the pane's is that whole
        // repository, not the pane's board.
        let mut link = FakeLink::default();
        let board = list_as(&mut link, Some("other"), None, Some(BILLING)).await;
        assert_eq!((listed(&link), board.repository), ((None, false), uuid_of(&OTHER_REPO)));

        // A runner without workspaces reads the repository whatever the
        // pane says, and refuses a named workspace.
        let mut old = FakeLink::default();
        old.capabilities.retain(|c| c != farcooler_protocol::capability::WORKSTREAMS);
        list_as(&mut old, Some("repo"), None, Some(BILLING)).await;
        assert_eq!(listed(&old), (None, false));
        assert!(board_for(&mut old, None, Some("Billing"), None).await.is_err());

        // A pane whose workspace is gone is refused, not widened.
        let mut link = FakeLink::default();
        let gone = board_for(&mut link, None, None, Some(Uuid::from_u128(0x90).to_string())).await;
        assert!(gone.expect_err("refused").to_string().contains(WORKSPACE_ENV));
    }

    /// `task create` from a pane files onto the pane's own board
    /// (`FARCOOLER_WORKSPACE`), naming the capability; `--workspace` beats
    /// the pane; with neither it names no workspace, which the runner files
    /// on Main.
    #[tokio::test]
    async fn task_create_files_onto_the_panes_workspace() {
        let created = |board: &Board| {
            let req = create::request(board, pb::TaskCreate { title: "t".into(), ..Default::default() });
            let needs = req.required_capabilities.iter().any(|c| c == farcooler_protocol::capability::WORKSTREAMS);
            let Some(request::Payload::TaskCreate(p)) = req.payload else { panic!("payload") };
            assert_eq!(p.title, "t");
            (uuid_of(&p.repository_id), p.workspace_id.as_deref().map(uuid_of), needs)
        };
        let mut link = FakeLink::default();
        let pane = board_for(&mut link, None, None, Some(BILLING.to_string())).await.expect("a board");
        assert_eq!(created(&pane), (uuid_of(&REPO), Some(BILLING), true), "the pane's own board");

        let named = board_for(&mut link, None, Some("main"), Some(BILLING.to_string())).await.expect("a board");
        assert_eq!(created(&named), (uuid_of(&REPO), Some(MAIN), true), "--workspace beats the pane");

        let whole = board_for(&mut link, Some("repo"), None, None).await.expect("a board");
        assert_eq!(created(&whole), (uuid_of(&REPO), None, false));
    }

    /// `worktree create` reads the workspaces only when something asks for a
    /// claim. `--workspace` fails with the runner; the pane's own workspace
    /// is a default, so a failed read claims nothing, with a warning.
    #[tokio::test]
    async fn a_worktree_claim_asks_the_runner_only_when_asked_and_a_pane_never_fails_it() {
        let repositories = FakeLink::default().repositories;
        async fn claim(
            link: &mut FakeLink,
            repositories: &[pb::Repository],
            named: Option<&str>,
            pane: Option<Uuid>,
        ) -> (Result<Option<Uuid>, String>, Vec<String>) {
            let mut warned = Vec::new();
            let got = crate::worktree_claim(link, repositories, uuid_of(&REPO), named, pane, &mut |w| warned.push(w))
                .await
                .map_err(|e| e.to_string());
            (got, warned)
        }

        // Nothing asked: nothing read.
        let mut link = FakeLink::default();
        assert_eq!(claim(&mut link, &repositories, None, None).await, (Ok(None), vec![]));
        assert!(link.sent.is_empty(), "{:?}", link.methods());

        // Asked, and read in the target repository.
        let mut link = FakeLink::default();
        assert_eq!(claim(&mut link, &repositories, None, Some(BILLING)).await.0, Ok(Some(BILLING)));
        assert_eq!(link.sent("workspace.list").target_resource_id.as_deref(), Some(REPO.as_slice()));

        // A failed read: the pane's default claims nothing and says so ...
        let mut link = FakeLink { refuse: Some(("workspace.list", "not-found")), ..Default::default() };
        let (got, warned) = claim(&mut link, &repositories, None, Some(BILLING)).await;
        assert_eq!(got, Ok(None));
        assert_eq!(warned.len(), 1, "{warned:?}");
        assert!(warned[0].starts_with("warning: the new worktree isn't claimed"), "{warned:?}");
        // ... and a workspace the person named fails the create.
        let mut link = FakeLink { refuse: Some(("workspace.list", "not-found")), ..Default::default() };
        let (got, warned) = claim(&mut link, &repositories, Some("Billing"), Some(BILLING)).await;
        assert!(got.is_err(), "{got:?}");
        assert!(warned.is_empty(), "{warned:?}");

        // An old runner: a pane claims nothing, a named workspace is refused,
        // and neither asks.
        let mut old = FakeLink::default();
        old.capabilities.retain(|c| c != farcooler_protocol::capability::WORKSTREAMS);
        assert_eq!(claim(&mut old, &repositories, None, Some(BILLING)).await, (Ok(None), vec![]));
        assert_eq!(claim(&mut old, &repositories, Some("Billing"), None).await.0, Err(NO_WORKSPACES.to_string()));
        assert!(old.sent.is_empty(), "{:?}", old.methods());
    }

    /// `task search` reads the whole repository, so a pane whose workspace
    /// is gone still searches: the repository comes from elsewhere. A pane
    /// whose workspace is here says which repository.
    #[tokio::test]
    async fn a_stale_pane_workspace_does_not_stop_a_search() {
        let stale = Some(Uuid::from_u128(0x90).to_string());
        let mut link = FakeLink::default();
        link.repositories.retain(|r| r.id == REPO.as_slice());
        assert_eq!(repository_to_search(&mut link, None, stale.clone()).await.expect("searched"), uuid_of(&REPO));
        assert_eq!(repository_to_search(&mut link, Some("repo"), stale).await.expect("searched"), uuid_of(&REPO));

        let mut link = FakeLink::default();
        link.workspaces.push(pb::Workspace {
            id: id_bytes(Uuid::from_u128(0x91)),
            repository_id: OTHER_REPO.to_vec().into(),
            name: "Web".into(),
            task_prefix: "web".into(),
            ..Default::default()
        });
        let pane = Some(Uuid::from_u128(0x91).to_string());
        assert_eq!(repository_to_search(&mut link, None, pane).await.expect("searched"), uuid_of(&OTHER_REPO));
    }

    /// `task move` says, for each task in the order given, whether it moved
    /// or was on the board already.
    #[test]
    fn task_move_says_which_tasks_moved() {
        let billing = FakeLink::default().workspaces.remove(1);
        let task = |key: &str, workspace: Uuid| pb::Task { key: key.into(), workspace_id: id_bytes(workspace), ..Default::default() };
        let before = [task("fc-1", MAIN), task("bil-2", BILLING)];
        let after = [task("fc-1", BILLING), task("bil-2", BILLING)];
        assert_eq!(moved_lines(&before, &after, &billing), ["fc-1  moved to Billing", "bil-2  was on Billing already"]);
    }

    /// A `not-found` from `task.move` names the workspace too, since either
    /// could be gone; any other refusal is `refusal`'s, and every one keeps
    /// its code.
    #[test]
    fn a_move_that_finds_nothing_names_the_workspace_too() {
        let refused = |code: pb::ErrorCode, what: &str| {
            move_refused(
                ClientError::Daemon { code: code as i32, retryable: false, message: String::new(), what: what.into() },
                "Billing",
            )
        };
        let gone = refused(pb::ErrorCode::NotFound, "");
        assert!(gone.to_string().starts_with("Billing, or one of those tasks, is no longer on this runner"), "{gone}");
        assert_eq!(gone.word(), Some("not-found"));
        let other = refused(pb::ErrorCode::InvalidArgument, "other_repository");
        assert!(!other.to_string().contains("no longer"), "{other}");
        assert_eq!(other.word(), Some("invalid-argument"));
    }

    /// The prompt a task's agent opens on names commands, and they are this
    /// CLI's commands: each one parses through the real clap tree, with the
    /// values clap takes as plain strings checked as well. A key without a
    /// prefix (`-1`) is left out of the commands, and they still parse.
    #[test]
    fn every_command_the_opening_prompt_names_parses() {
        use clap::Parser;
        for key in ["fc-12", "-1"] {
            let prompt = farcooler_daemon_contracts::opening::opening_prompt("farcooler", key);
            let commands = commands_in_prose(&prompt);
            assert!(commands.len() >= 4, "too few commands to be checking anything: {commands:?}");
            for words in &commands {
                if let Err(e) = crate::Cli::try_parse_from(words) {
                    panic!("the opening prompt names a command the CLI refuses:\n  {words:?}\n{e}");
                }
                if let Some(e) = refused_value(words) {
                    panic!("the opening prompt writes a value the CLI refuses:\n  {words:?}\n{e}");
                }
            }
            assert!(commands.iter().any(|c| c.windows(2).any(|w| w == ["--status", "in_review"])), "{commands:?}");
        }
    }

    /// Each `farcooler …` command in a paragraph of prose, as words: from
    /// `farcooler` to the full stop that ends its sentence, or to an `and`
    /// that carries on in English. A `"<placeholder>"` is one word, and may
    /// have a full stop or an `and` inside it.
    fn commands_in_prose(prose: &str) -> Vec<Vec<String>> {
        let mut commands = Vec::new();
        for (start, _) in prose.match_indices("farcooler ") {
            let rest = &prose[start..];
            let mut quoted = false;
            let mut end = rest.len();
            for (i, c) in rest.char_indices() {
                match c {
                    '"' => quoted = !quoted,
                    '.' if !quoted && rest[i + 1..].chars().next().is_none_or(char::is_whitespace) => {
                        end = i;
                        break;
                    }
                    _ => {}
                }
            }
            let words = shell_words(&rest[..end]);
            commands.push(words.into_iter().take_while(|w| w != "and").collect());
        }
        commands
    }

    /// Every `task`-command value clap takes as a plain string and that is
    /// only refused when run: `--status`, `--kind`, `--fields` and
    /// `--stale-for`, spelled `--flag value` or `--flag=value`. The first
    /// refusal, if any.
    pub(super) fn refused_value(words: &[String]) -> Option<String> {
        let spaced = words.windows(2).map(|pair| (pair[0].as_str(), pair[1].as_str()));
        let joined = words.iter().filter_map(|w| w.split_once('=')).filter(|(f, _)| f.starts_with("--"));
        for (flag, value) in spaced.chain(joined) {
            if value == "x" {
                continue;
            }
            let checked = match flag {
                "--status" => status_named(value).map(drop),
                "--kind" => writable_kind(value).map(drop),
                "--fields" => asked_fields(Some(value)).map(drop),
                "--stale-for" => parse_gap(value).map(drop),
                _ => Ok(()),
            };
            if let Err(e) = checked {
                return Some(e.to_string());
            }
        }
        None
    }

    /// Every board in a repository at once names each row's workspace, in a
    /// WORKSPACE column; one workspace's board doesn't.
    #[test]
    fn a_whole_repository_board_names_each_rows_workspace() {
        let tasks = [
            pb::Task { key: "fc-1".into(), title: "one".into(), workspace_id: id_bytes(MAIN), ..Default::default() },
            pb::Task { key: "bil-2".into(), title: "two".into(), workspace_id: id_bytes(BILLING), ..Default::default() },
        ];
        let names = [(MAIN, "Main".to_string()), (BILLING, "Billing".to_string())].into_iter().collect();
        let all = render_list(&tasks, Some(&names), 0);
        assert!(all.lines().next().unwrap().contains("WORKSPACE"), "{all}");
        let row = all.lines().find(|l| l.starts_with("bil-2")).expect("row");
        assert!(row.contains("Billing"), "{all}");
        let one = render_list(&tasks, None, 0);
        assert!(!one.contains("WORKSPACE") && !one.contains("Billing"), "{one}");
        assert!(one.lines().next().unwrap().starts_with("fc-1"));
    }

    /// `task move` sends every task named, to the workspace, as the actor,
    /// and names the capability.
    #[test]
    fn a_move_names_every_task_and_the_board_they_go_to() {
        let tasks = [fc_2(), pb::Task { id: id_bytes(PANE), ..fc_2() }];
        let req = move_request(&tasks, BILLING, Actor::Manager);
        assert_eq!(req.required_capabilities, [farcooler_protocol::capability::WORKSTREAMS]);
        let Some(request::Payload::TaskMove(p)) = req.payload else { panic!("payload") };
        assert_eq!(p.task_ids, [id_bytes(TASK), id_bytes(PANE)]);
        assert_eq!(p.workspace_id, id_bytes(BILLING));
        assert_eq!(p.actor, "manager");
    }

    /// A workspace refusal on a board command is this CLI's sentence for
    /// the word, not the word, and not the call site's guess.
    #[test]
    fn a_workspace_refusal_on_the_board_is_said_for_the_word() {
        let said = refused(
            ClientError::Daemon {
                code: pb::ErrorCode::InvalidArgument as i32,
                retryable: false,
                message: "invalid argument: other_repository".into(),
                what: "other_repository".into(),
            },
            "those tasks could not be moved",
        )
        .to_string();
        assert_eq!(said, "that workspace is in a different repository");
    }

    /// Every word the runner has a sentence for has one of this CLI's own,
    /// in clap's style: lowercase but for a name, and no closing full stop.
    /// So is every other sentence `said_about` has.
    ///
    /// The runner's words are read from its own table
    /// (`farcooler_core::error::sentence_words`), not from a copy here: a
    /// copy is how `orchestrator_chat_acp` (since removed) shipped with no
    /// line in this CLI's style while this test stayed green.
    #[test]
    fn every_runner_sentence_has_one_in_this_clis_style() {
        // A runner word this CLI deliberately has no line for, because no
        // command here can meet it. Say why beside each one.
        const NOT_SAID_HERE: &[&str] = &[];
        let runners: Vec<&str> = farcooler_core::error::sentence_words().collect();
        assert!(runners.contains(&"task_prefix"), "the runner's table reads as empty");
        let ours = [
            "title", "actor", "status", "kind", "options", "body", "acceptance", "extra_json", "supersedes",
            "worktree_id", "repository_id", "query", "key", "task_key", "cycle", "blocked_by",
        ];
        for what in runners.iter().chain(&ours) {
            if NOT_SAID_HERE.contains(what) {
                continue;
            }
            let said = said_about(what).unwrap_or_else(|| panic!("this CLI has no sentence for {what}"));
            let first = said.chars().next().expect("a sentence");
            assert!(first.is_lowercase() || said.starts_with("Main "), "{what}: {said}");
            assert!(!said.ends_with('.'), "{what}: {said}");
        }
    }

    /// A key from a board that had no prefix (`-16`) is taken as the key
    /// wherever a key goes, before or after the flags, with no `--`: it is
    /// what `task show` printed, and what an old note or a pane's
    /// `FARCOOLER_TASK` still says. A real flag after it is still a flag.
    #[test]
    fn a_key_that_starts_with_a_dash_is_a_key_not_a_flag() {
        use clap::Parser;
        let parse = |args: &[&str]| {
            crate::Cli::try_parse_from(["farcooler"].iter().chain(args))
                .unwrap_or_else(|e| panic!("{args:?}: {e}"))
                .command
        };
        let key_of = |command: crate::Command| match command {
            crate::Command::Task(
                TaskCmd::Show { key, .. }
                | TaskCmd::Set { key, .. }
                | TaskCmd::Note { key, .. }
                | TaskCmd::Ask { key, .. }
                | TaskCmd::Block { key, .. },
            ) => key,
            _ => panic!("not a task command with a key"),
        };
        for args in [
            &["task", "show", "-16", "--repo", "overnight", "--notes", "decision"][..],
            &["task", "show", "--repo", "overnight", "-16"],
            &["task", "set", "-16", "--repo", "overnight", "--status", "done", "--actor", "manager"],
            &["task", "note", "-16", "--kind", "decision", "--body", "b"],
            &["task", "note", "--kind", "decision", "--body", "b", "-16"],
            &["task", "ask", "-16", "--body", "q", "--option", "a"],
            &["task", "block", "-16", "--on", "-3", "--reason", "r"],
        ] {
            assert_eq!(key_of(parse(args)).as_deref(), Some("-16"), "{args:?}");
        }
        let crate::Command::Task(TaskCmd::Block { on, .. }) = parse(&["task", "block", "fc-1", "--on", "-3"])
        else {
            panic!("block")
        };
        assert_eq!(on, "-3", "the task waited on is a key too");
        let crate::Command::Terminal(crate::TerminalCmd::Create { task, .. }) =
            parse(&["terminal", "create", "lane", "--preset", "claude", "--task", "-16"])
        else {
            panic!("terminal create")
        };
        assert_eq!(task.as_deref(), Some("-16"));
        // Only a key's own shape is let through: anything else that starts
        // with a dash is still read as a flag.
        assert!(crate::Cli::try_parse_from(["farcooler", "task", "show", "-x"]).is_err());
        // A mistyped long flag is an error, not a key, with a key or without.
        assert!(crate::Cli::try_parse_from(["farcooler", "task", "set", "--stauts", "done"]).is_err());
        assert!(crate::Cli::try_parse_from(["farcooler", "task", "set", "-16", "--stauts", "done"]).is_err());
        // And one standing alone, where it is the only thing that could be
        // taken for the key.
        assert!(crate::Cli::try_parse_from(["farcooler", "task", "show", "--nots"]).is_err());
        // Notes from before a board had a prefix name tasks by the old key,
        // so it is also something to search for.
        let crate::Command::Task(TaskCmd::Search { query, .. }) = parse(&["task", "search", "-3", "--repo", "overnight"])
        else {
            panic!("search")
        };
        assert_eq!(query, "-3");
        let crate::Command::Task(TaskCmd::Show { key, fields, .. }) = parse(&["task", "show", "--fields", "title"])
        else {
            panic!("show --fields")
        };
        assert_eq!((key, fields.as_deref()), (None, Some("title")));
    }

}
