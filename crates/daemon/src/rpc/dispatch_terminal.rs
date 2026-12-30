//! The `terminal.*` methods: a pane's life, its screen and its writers.
//!
//! One link of `Rpc::dispatch`'s chain: it takes the arms for its family and
//! hands anything else back through `unclaimed`, for `dispatch` to try the next
//! link (ov-1995). It never awaits that link itself (ov-2012).

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{Empty, Request, request, result};
use uuid::Uuid;

use super::{Attachment, Rpc};
use super::screen_revision::screen_revision;
use crate::wire;

impl Rpc {
    /// Say on `task`'s record that an agent was opened for it (ov-2033). The agent runs by now, so a note that can't
    /// be written is logged, not the caller's error.
    fn note_opened_for(&self, task: Option<Uuid>, terminal: Uuid, preset: &str) {
        let Some(task) = task else { return };
        let store = &self.service.store;
        match store.note_pane_agent(task, terminal, preset).and_then(|()| store.get_task(task)) {
            Ok(task) => self.watcher.announce_task_changed(&task, None, farcooler_store::models::Actor::Runner),
            Err(e) => tracing::warn!(%terminal, error = %e, "couldn't note the agent opened for a ticket"),
        }
    }

    pub(super) async fn dispatch_terminal(&self, req: Request, unclaimed: &mut Option<Request>) -> Result<result::Value> {
        let svc = &self.service;
        match req.method.as_str() {

            "terminal.list" => {
                // An absent target lists every terminal; a present one filters to that worktree.
                let filter = req.target_resource_id.as_deref().and_then(wire::parse_id);
                let mut items = Vec::new();
                let seen = svc.claude_logins_seen();
                let fleet = svc.fleet().await?;
                // Whose rows these are, looked up once and only if needed
                // (ov-740): a pane's caller reads as its person (ov-747).
                let panes = fleet.iter().flat_map(|v| v.terminals.iter().map(|t| t.terminal.id));
                let person = self.watcher.viewer_for(panes, || crate::caller_person::caller_person(svc, &self.peer, self.caller_pid, &self.caller_pane));
                for view in fleet {
                    if filter.is_some_and(|id| id != view.worktree.id) {
                        continue;
                    }
                    for terminal in &view.terminals {
                        items.push(self.with_activity(terminal, crate::claude_login_wire::Logins::List(&seen), &person).await);
                    }
                }
                // The fleet trace: every ring added together at one width.
                //
                // Added here rather than left for the client because rows do
                // not share a width — each snaps to the shortest window holding
                // its own activity — so adding one row's bucket 4 to another's
                // would add two different spans of time. Only the daemon holds
                // every ring.
                //
                // Sent on the whole-fleet listing only. A filtered list is one
                // worktree, and a fleet figure beside it would be a number
                // about terminals the reply does not contain.
                let (fleet_trace, fleet_trace_anchor) =
                    if filter.is_none() { self.watcher.fleet_trace() } else { (Vec::new(), None) };
                Ok(result::Value::TerminalList(farcooler_protocol::v1::TerminalList {
                    items,
                    fleet_trace: fleet_trace.into(),
                    fleet_trace_anchor,
                }))
            }

            "terminal.create" => {
                let worktree = Self::target(&req)?;
                let Some(request::Payload::TerminalCreate(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                // A CLI from before ov-2003 sends `agent` from `agent dispatch`, and would report its
                // role and tickets as started. Refused in a word that CLI has a `workflow start` line for.
                if p.agent.is_some() {
                    return Err(DomainError::InvalidArgument { what: "engine_dispatch" });
                }
                // A web pane is opened with a page, by `layout.split` only.
                crate::web_pane::refuse_without_page(&p.command_preset)?;
                // Before anything is made, so a key that isn't on this
                // worktree's board opens no pane and writes no record.
                let task = match p.task_key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
                    Some(key) => Some(svc.task_on_worktree_board(worktree, key)?),
                    None => None,
                };
                // Joining the active layout is a SPLIT of the focused pane,
                // not a new window.
                //
                // This used to call `layout_add`, which went away when the
                // layout model moved into tmux — a window IS a layout and a
                // pane IS a terminal. The flag survived in the proto and in
                // the CLI's `--tile`, but nothing honoured it any more, so
                // every new terminal opened outside the layout it was asked to
                // join.
                //
                // A no-op when there is no layout to join, which is what makes
                // it safe to pass unconditionally from a `%` binding.
                if p.join_active_group {
                    // The active layout among the worktree's own, so a new
                    // pane never joins an orchestrator's window.
                    let anchor = svc.active_layout(worktree).await.ok().flatten().and_then(|view| {
                        let pane =
                            view.panes.iter().find(|pane| pane.pane_active).or(view.panes.first())?;
                        Some(pane.terminal_id)
                    });
                    if let Some(anchor) = anchor {
                        let term = svc
                            .split_terminal_with_prompt(
                                worktree,
                                anchor,
                                farcooler_protocol::v1::SplitSide::Right,
                                &p.title,
                                &p.command_preset,
                                p.prompt.as_deref(),
                                task,
                            )
                            .await?;
                        self.note_opened_for(task, term.id, &p.command_preset);
                        return self.terminal_result(term.id).await;
                    }
                }
                let term = svc
                    .create_terminal_with_prompt(worktree, &p.title, &p.command_preset, p.prompt.as_deref(), task)
                    .await?;
                self.note_opened_for(task, term.id, &p.command_preset);
                // A new terminal is a new tmux window, which IS a new layout —
                // so the worktree's set of layouts just changed and every
                // watcher has to be told.
                //
                // Clients read layouts once at startup and rely on events for
                // everything after, so without this the tab simply does not
                // appear. It shows up minutes later when some unrelated action
                // happens to refresh, which reads as the pane arriving nowhere
                // and then teleporting into a tab.
                if let Ok(groups) = svc.layout(worktree).await {
                    self.watcher.publish_layout(worktree, &groups);
                }
                self.terminal_result(term.id).await
            }

            // A screen, for clients that cannot read tmux themselves.
            //
            // The CLI and the Mac app go straight to tmux because they are on the
            // runner; a phone over ssh cannot, so without this it can list
            // terminals and act on them but never show one.
            "terminal.screen" => {
                let id = Self::target(&req)?;
                // An engine agent's pane, by the terminal id `agent list` prints (ov-1580), else one of the daemon's.
                let runtime = crate::watch_view::readable(id, || self.caller()).await?.unwrap_or_else(|| svc.runtime());
                let (known, history_lines) = match req.payload {
                    Some(request::Payload::TerminalScreenRequest(p)) => {
                        (p.known_revision, p.history_lines)
                    }
                    _ => (0, 0),
                };

                // Only when it was asked for. The scrollback is a second
                // `capture-pane` on the runner and a second capture on the wire,
                // and a client showing a pane polls this several times a second
                // — so a poll that wants only the screen has to cost exactly
                // what it cost before scrollback existed. `Runtime::history`
                // spawns nothing at zero.
                let history = bytes::Bytes::from(runtime.history(id, history_lines).await?);

                let (contents, columns, rows) = runtime.screen(id).await?;
                let (cursor_column, cursor_row) = runtime.cursor(id).await.unwrap_or((0, 0));
                // Sent with every screen, including an unchanged one: a client
                // that rebuilt its emulator needs these even when the contents
                // it already holds are still current.
                let modes = runtime.pane_modes(id).await.unwrap_or_default();

                // The cursor is part of the identity, not just the contents: a
                // caret moving along a line changes nothing else on screen, and a
                // client told "unchanged" would draw it in the old cell.
                let revision = screen_revision(&contents, cursor_column, cursor_row);
                if known != 0 && known == revision {
                    return Ok(result::Value::TerminalScreen(
                        farcooler_protocol::v1::TerminalScreen {
                            contents: bytes::Bytes::new(),
                            columns,
                            rows,
                            cursor_column,
                            cursor_row,
                            revision,
                            unchanged: true,
                            modes: modes.clone(),
                            // Still sent, unlike the contents. A client asks
                            // for scrollback because it has none, and "your
                            // screen has not moved" is not an answer to "give
                            // me your history" — withheld here, a client whose
                            // screen happened to be current would have to dirty
                            // the pane to be allowed to scroll.
                            history,
                        },
                    ));
                }

                Ok(result::Value::TerminalScreen(farcooler_protocol::v1::TerminalScreen {
                    contents: bytes::Bytes::from(contents.into_bytes()),
                    columns,
                    rows,
                    cursor_column,
                    cursor_row,
                    revision,
                    unchanged: false,
                    modes,
                    history,
                }))
            }

            // Attach this connection to a pane's live bytes.
            //
            // Answers, then streams: the result goes back through
            // `serve_connection`'s request arm, and the frames this spawns are
            // only drained on a later turn of that loop, so the client is told
            // the attachment exists before the first byte of it arrives.
            //
            // The pane is resolved HERE and the four captures the replay costs
            // are left to the task, which is what keeps a terminal that is not
            // running an error a client can act on rather than an attachment
            // that opens and immediately ends — while still answering in the
            // time an in-memory lookup takes.
            "terminal.attach" => {
                let id = Self::target(&req)?;
                let pane = svc.runtime().live_pane(id)?;
                let (columns, rows) = (pane.columns, pane.rows);
                // Zero for a pane the daemon has no record of, which a runtime
                // handle can legitimately see: the epoch says which RUN this is,
                // and "the one I have" is a better answer than refusing to
                // stream a pane that is plainly alive.
                let epoch = svc.terminal_epoch(id).unwrap_or(0);

                let service = self.service.clone();
                let sink = crate::resync::TerminalSink::new(self.push.clone(), id, epoch);
                let task = tokio::spawn(async move {
                    let _ = service.runtime().attach(pane, sink).await;
                });

                // One attachment per connection, so this ends whatever the last
                // one was streaming. Two panes' bytes interleaved on one
                // connection would be two streams a client has to demultiplex
                // for no gain — and the client that attaches gives every
                // attachment a session of its own anyway.
                // The previous one is dropped here, and `Attachment`'s own
                // `Drop` is what ends it — the same line that ends this one when
                // the connection goes away, rather than a second place that has
                // to remember to.
                if let Ok(mut held) = self.attachment.lock() {
                    held.replace(Attachment(task));
                }

                Ok(result::Value::TerminalAttach(
                    farcooler_protocol::v1::TerminalAttachResult {
                        epoch,
                        // Equal, which is this runner saying it retained nothing
                        // for you: the replay that follows is the whole of what
                        // there is. See `TerminalAttach.last_acked_sequence` for
                        // what it would take to answer otherwise, and why no
                        // runner does yet.
                        next_sequence: 0,
                        oldest_sequence: 0,
                        columns,
                        rows,
                        // Empty for the same reason. A client stores it and
                        // hands it back; an empty one means start over.
                        resume_token: String::new(),
                    },
                ))
            }

            "terminal.writer" => {
                use farcooler_protocol::v1::terminal_writer_request::Action;
                let id = Self::target(&req)?;
                let Some(request::Payload::TerminalWriter(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let action = Action::try_from(p.action).map_err(|_| DomainError::InvalidArgument { what: "action" })?;
                if action != Action::Release {
                    svc.runtime().live_pane(id)?;
                }
                let state = svc.sessions().terminal_writers
                    .access(id, &self.session, &self.push, action, req.expected_lease_generation).await?;
                Ok(result::Value::TerminalWriter(state))
            }

            "terminal.write" => {
                let id = Self::target(&req)?;
                let Some(request::Payload::TerminalWrite(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                svc.runtime().live_pane(id)?;
                // A page's focus and mouse reports come this way too, and aren't typing (ov-1718).
                let typed = crate::runtime::typed::typed(&p.payload);
                svc.store.get_terminal(id)?;
                let writer = svc.sessions().terminal_writers
                    .write(id, &self.session, &self.push, req.expected_lease_generation, typed).await?;
                svc.send_bytes(id, &p.payload).await?;
                drop(writer);
                if req.expected_lease_generation.is_some() {
                    Ok(result::Value::Empty(Empty {}))
                } else {
                    self.terminal_result(id).await
                }
            }

            // One chunk of a file on its way into a pane. The last one names
            // the file and types its path; every other one only says how much
            // has landed, which is what the sender's next `offset` must be.
            "terminal.paste_file" => {
                let id = Self::target(&req)?;
                let Some(request::Payload::TerminalFilePut(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                // A compose's image, kept for the compose and typed nowhere
                // (`compose_upload`, ov-393).
                if p.stage {
                    svc.store.get_terminal(id)?;
                    let stored = crate::pastes::staged::put_chunk(svc.root_dir(), &p.transfer_id, p.total_size, p.offset, &p.chunk).await?;
                    let (stored, path) = match stored {
                        crate::pastes::Stored::Partial { stored } => (stored, None),
                        crate::pastes::Stored::Complete { path, stored } => (stored, Some(path.to_string_lossy().to_string())),
                    };
                    return Ok(result::Value::TerminalFilePut(farcooler_protocol::v1::TerminalFilePutResult { stored, path }));
                }
                let _writer = self.terminal_write_admission(id, req.expected_lease_generation).await?;
                let stored = crate::pastes::put_chunk(
                    svc.root_dir(),
                    &p.transfer_id,
                    &p.name,
                    p.total_size,
                    p.offset,
                    &p.chunk,
                )
                .await?;
                let out = match stored {
                    crate::pastes::Stored::Partial { stored } => {
                        farcooler_protocol::v1::TerminalFilePutResult { stored, path: None }
                    }
                    crate::pastes::Stored::Complete { path, stored } => {
                        let shown = path.to_string_lossy().to_string();
                        svc.paste_path(id, &shown).await?;
                        farcooler_protocol::v1::TerminalFilePutResult {
                            stored,
                            path: Some(shown),
                        }
                    }
                };
                Ok(result::Value::TerminalFilePut(out))
            }

            "terminal.resize" => {
                let id = Self::target(&req)?;
                let Some(request::Payload::TerminalResize(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let _writer = svc.sessions().terminal_writers
                    .check(id, &self.session, req.expected_lease_generation).await?;
                svc.resize_terminal(id, p.columns, p.rows).await?;
                self.terminal_result(id).await
            }

            "terminal.stop" => {
                let id = Self::target(&req)?;
                let caller = crate::caller_seat::caller_seat(svc, self.caller_pid).await;
                crate::caller_seat::authorize_terminal(svc, caller, id)?;
                let worktree = svc.store.get_terminal(id)?.worktree_id;
                svc.stop_terminal(id).await?;
                // Stopping kills the pane, so its window's grid just changed.
                self.announce_layout(worktree).await;
                self.terminal_result(id).await
            }

            // Opening a terminal is what ends `Done`, which is defined as
            // idle-and-unseen. Deliberately its own method rather than a side
            // effect of listing: appearing in a list is not reading it, and
            // clearing a notification nobody read is worse than not sending one.
            // A person's look (ov-740): a member's ends `Done` for them alone,
            // from their device or their own pane (ov-747).
            "terminal.seen" => {
                let id = Self::target(&req)?;
                let person = self.caller()?;
                self.watcher.mark_seen_by(&person, id).await;
                self.terminal_result(id).await
            }

            // What this client currently has in front of a person, replacing
            // whatever it last said.
            //
            // The counterpart to `terminal.seen` and deliberately NOT a variant
            // of it: `seen` is a fact about the past that ends `Done`, where
            // this is a claim about the present that decides whether a
            // transition is allowed to interrupt anybody. They also fire at
            // different moments, which is the entire point — `seen` arrives on
            // the poll AFTER an agent finished, and by then the push has already
            // buzzed a wrist. See `crate::watch::attention`.
            //
            // Nothing on the runner changes, so nothing is echoed back: an
            // `Empty` rather than the terminal rows, since the rows this
            // describes are the rows the caller was already looking at when it
            // made the call. It also takes no `target_resource_id` — there are
            // several ids, a Mac window shows a whole tiled layout at once —
            // and ids it cannot parse are dropped rather than refused, because
            // a heartbeat is not a place to fail a client over one bad entry.
            //
            // Answering an unpaired or unenrolled client costs nothing and is
            // still correct: a runner nobody has paired for push sends no push
            // to suppress, and the claim expires on its own either way.
            "terminal.watching" => {
                let Some(request::Payload::TerminalsWatched(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let terminals: Vec<Uuid> =
                    p.terminal_ids.iter().filter_map(|id| wire::parse_id(id)).collect();
                // Whose screen it is (ov-740): a member's silences no push of the
                // owner's. A released device's call is refused before here, and
                // a pane on a removed member's login is refused here (ov-747).
                let member = match self.caller()? {
                    crate::people::Person::Member(handle) => Some(handle),
                    crate::people::Person::Owner => None,
                    crate::people::Person::Released => return Err(DomainError::NotYours { what: "not_yours" }),
                };
                // The local socket is one client to `report_watching`; a
                // member's pane on it claims apart, so it never replaces the
                // owner's Mac's claim, nor the Mac's theirs.
                let client = match (&self.peer.client_id, &member) {
                    (None, Some(handle)) => format!("-:{handle}"),
                    _ => self.who().to_string(),
                };
                self.watcher.report_watching(&client, member.as_deref(), terminals);
                Ok(result::Value::Empty(farcooler_protocol::v1::Empty {}))
            }

            "terminal.remove" => {
                let id = Self::target(&req)?;
                let caller = crate::caller_seat::caller_seat(svc, self.caller_pid).await;
                crate::caller_seat::authorize_terminal(svc, caller, id)?;
                let worktree = svc.store.get_terminal(id)?.worktree_id;
                svc.remove_terminal(id).await?;
                // Removing takes an exited terminal's retained dead pane with
                // it, which is a cell leaving the window's grid.
                self.announce_layout(worktree).await;
                // No terminal to return: it is gone. An empty worktree list is
                // the honest shape for "this succeeded and there is nothing to
                // show", rather than echoing back a record that no longer
                // exists.
                Ok(result::Value::TerminalList(farcooler_protocol::v1::TerminalList {
                    items: Vec::new(),
                    fleet_trace: Default::default(),
                    fleet_trace_anchor: None,
                }))
            }

            "terminal.dismiss_lost" => {
                let id = Self::target(&req)?;
                svc.dismiss_lost(id).await?;
                // Gone, so there is no record to echo — the same shape
                // `terminal.remove` answers with, for the same reason.
                Ok(result::Value::TerminalList(farcooler_protocol::v1::TerminalList {
                    items: Vec::new(),
                    fleet_trace: Default::default(),
                    fleet_trace_anchor: None,
                }))
            }

            "terminal.restart" => {
                let id = Self::target(&req)?;
                let caller = crate::caller_seat::caller_seat(svc, self.caller_pid).await;
                crate::caller_seat::authorize_terminal(svc, caller, id)?;
                let restarted = crate::lead_change::restart_published(svc, &self.watcher, id).await?; // ov-585: may be a new pane
                self.terminal_result(restarted.id).await
            }

            // ---- agent channel ----
            //
            // Every payload here names its own `terminal_id` rather than
            // relying on the envelope's `target_resource_id`. The envelope
            // convention is for a mutation of an existing versioned resource;
            // `AgentSubscribe` in particular legitimately targets a terminal
            // that holds no session yet, which is not that shape.
            "terminal.agent_subscribe" => {
                let Some(request::Payload::AgentSubscribe(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let id = wire::parse_id(&p.terminal_id).ok_or(DomainError::NotFound)?;
                // Accepted even with no session: a client attaches to a PANE,
                // not to a session, and an empty batch is the honest answer
                // for one that has not run an agent yet.
                let (epoch, events) = svc.agents().replay(id, p.from_seq, p.epoch);
                Ok(result::Value::AgentEventBatch(wire::agent_batch(id, events, epoch)))
            }

            // A person's words and keys, each by its route past its gate
            // (`answer_wake::route`, ov-620): a draft is pasted with no
            // Enter (Ask the Orchestrator, ov-184); `terminal tell` (ov-214)
            // and a native composer's message (ov-367) are typed as the
            // person's own turn, Sent or Queued once claude confirms it.
            "terminal.draft_prompt" | "terminal.tell" | "terminal.compose" => {
                use crate::watch::answer_wake::route::{Author, Delivered, Delivery, Part};
                let author = Author::of(crate::caller_seat::caller_seat(svc, self.caller_pid).await); // a person, an agent or unknown, by its process
                let Some(request::Payload::AgentPrompt(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let id = wire::parse_id(&p.terminal_id).ok_or(DomainError::NotFound)?;
                let text = wire::prompt_text(&p.blocks);
                // A keyed message is typed once (ov-2239): a resend is answered
                // from the first try, before anything about this connection is asked.
                let ticket = match req.idempotency_key.as_deref().filter(|_| req.method == "terminal.compose") {
                    None => None,
                    Some(key) => {
                        let device = self.peer.client_id.as_deref().unwrap_or("local");
                        match crate::compose_once::claim(&svc.store, device, key, id, &text).await? {
                            crate::compose_once::Claim::Go(ticket) => Some(ticket),
                            crate::compose_once::Claim::Had(came) => {
                                return came.map(|queued| result::Value::TerminalTold(farcooler_protocol::v1::TerminalTold { queued }));
                            }
                        }
                    }
                };
                let typed = async {
                // A composed message goes whoever holds the terminal's input (ov-2235).
                let composed = req.method == "terminal.compose";
                let behind = if composed { self.typist(id).await? } else { None };
                let _writer = if composed {
                    svc.sessions().terminal_writers.pass(id, &self.session, &self.push).await?
                } else {
                    self.terminal_write_admission(id, req.expected_lease_generation).await?
                };
                let said = match req.method.as_str() {
                    "terminal.tell" => self.watcher.tell_into(id, &text, author).await?.into(),
                    "terminal.draft_prompt" => self.watcher.deliver(id, Delivery { author, ..Delivery::draft(&text, p.hold_behind_dialog) }).await?,
                    _ => {
                        // Images carried, or uploaded first and named (ov-393);
                        // files of any kind (ov-454), written here, their paths typed first.
                        let images = crate::pastes::staged::images(svc.root_dir(), &p.blocks).await?;
                        let files = crate::pastes::staged::files(svc.root_dir(), &p.blocks).await?;
                        let mut parts: Vec<Part> = images.into_iter().map(|(mime, bytes)| Part::Image(mime, bytes)).collect();
                        parts.extend(files.into_iter().map(Part::File));
                        let pasted = p.pastes.map(|p| p.text);
                        let over = p.over_draft.map(crate::watch::answer_wake::over::Over::of).transpose()?;
                        self.watcher.deliver(id, Delivery { parts, author, pasted, over, behind, ..Delivery::prompt(&text) }).await?
                    }
                };
                Ok::<_, DomainError>(said)
                };
                let said = crate::watch::answer_wake::route::watched(async {
                    let typed = typed.await;
                    if let Some(ticket) = ticket {
                        ticket.came_to(&typed.as_ref().map(|said| matches!(said, Delivered::Queued)).map_err(Clone::clone));
                    }
                    typed
                })
                .await?;
                match said {
                    Delivered::Drafted(crate::watch::answer_wake::draft_hold::Drafted::Held(hold)) => Ok(result::Value::DraftHold(hold)),
                    Delivered::Drafted(_) => self.terminal_result(id).await,
                    said => Ok(result::Value::TerminalTold(farcooler_protocol::v1::TerminalTold { queued: matches!(said, Delivered::Queued) })),
                }
            }

            // Stop and Send Now in claude's TUI: one key, past the gate
            // (`Watcher::press`, ov-368). The payload names the terminal.
            "terminal.interrupt" | "terminal.send_now" => {
                use crate::watch::answer_wake::route::{Delivery, Press};
                let Some(request::Payload::AgentCancel(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let id = wire::parse_id(&p.terminal_id).ok_or(DomainError::NotFound)?;
                let _writer = self.terminal_write_admission(id, req.expected_lease_generation).await?;
                let press = if req.method == "terminal.interrupt" { Press::Interrupt } else { Press::SendNow };
                self.watcher.deliver(id, Delivery::key(press)).await?;
                self.terminal_result(id).await
            }

            // Bring Here (ov-369): the box's draft read; with `expected`, cleared too.
            "terminal.bring_draft" => {
                let Some(request::Payload::BringDraft(p)) = req.payload else { return Err(DomainError::InvalidArgument { what: "payload" }) };
                let id = wire::parse_id(&p.terminal_id).ok_or(DomainError::NotFound)?;
                let _writer = if p.theirs && p.expected.is_empty() {
                    svc.sessions().terminal_writers.look(id, &self.session).await?
                } else if p.expected.is_empty() {
                    svc.sessions().terminal_writers.check(id, &self.session, req.expected_lease_generation).await?
                } else {
                    self.terminal_write_admission(id, req.expected_lease_generation).await?
                };
                Ok(result::Value::BroughtDraft(self.watcher.bring_draft_wire(&p).await?))
            }

            // Stop waiting to paste a draft held behind a dialog (ov-385).
            "terminal.draft_withdraw" => {
                let Some(request::Payload::DraftWithdraw(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let id = wire::parse_id(&p.terminal_id).ok_or(DomainError::NotFound)?;
                let hold = wire::parse_id(&p.hold_id).ok_or(DomainError::NotFound)?;
                Ok(result::Value::DraftHold(self.watcher.withdraw_draft(id, hold).await?))
            }

            "terminal.rename" => {
                let terminal = Self::target(&req)?;
                let Some(request::Payload::TerminalRename(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                svc.rename_terminal(terminal, &p.name)?;
                // A rename changes nothing the watcher observes, so no tick
                // would announce it: without this every other client kept the
                // old name until something unrelated moved the pane.
                self.watcher.announce_fleet_changed();
                self.terminal_result(terminal).await
            }

            "terminal.set_role" => {
                let terminal = Self::target(&req)?;
                let Some(request::Payload::TerminalSetRole(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                crate::workspace_ops::refuse_an_agent_moving_the_orchestrator_seat(svc, terminal, &p, self.caller_pid).await?;
                crate::workspace_ops::set_role(svc, &self.watcher, terminal, &p).await?;
                self.terminal_result(terminal).await
            }

            // A person's answer to a pane's prompt, refused to an agent (ov-647).
            "terminal.agent_answer" => {
                let Some(request::Payload::AgentAnswer(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let id = crate::rpc_agent_answer::answer(
                    svc, &self.watcher, &self.peer, (self.caller_pid, &self.caller_pane), p,
                    |id| self.terminal_write_admission(id, req.expected_lease_generation),
                ).await?;
                self.terminal_result(id).await
            }
            _ => super::unclaimed(req, unclaimed),
        }
    }
}
