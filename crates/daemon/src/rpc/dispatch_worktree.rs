//! The repository, worktree, branch and layout methods.
//!
//! One link of `Rpc::dispatch`'s chain: it takes the arms for its family and
//! hands anything else back through `unclaimed`, for `dispatch` to try the next
//! link (ov-1995). It never awaits that link itself (ov-2012).

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{Request, request, result};
use uuid::Uuid;

use super::Rpc;
use super::status_work;
use crate::wire;

impl Rpc {
    pub(super) async fn dispatch_worktree(&self, req: Request, unclaimed: &mut Option<Request>) -> Result<result::Value> {
        let svc = &self.service;
        let scope = self.peer.scope;
        match req.method.as_str() {

            "repository_root.list" => {
                let repositories = svc.list_repositories()?;
                let items = svc
                    .list_roots()?
                    .iter()
                    .map(|root| {
                        let count = repositories
                            .iter()
                            .filter(|r| r.repository_root_id == root.id)
                            .count() as u32;
                        wire::repository_root(root, count, scope)
                    })
                    .collect();
                Ok(result::Value::RepositoryRootList(
                    farcooler_protocol::v1::RepositoryRootList { items },
                ))
            }

            "repository.list" => {
                let items =
                    svc.list_repositories()?.iter().map(|r| wire::repository(r, scope)).collect();
                Ok(result::Value::RepositoryList(farcooler_protocol::v1::RepositoryList { items }))
            }

            "worktree.list" => {
                let items =
                    svc.fleet_as_inventoried().await?.iter().map(|view| wire::worktree(view, scope)).collect();
                Ok(result::Value::WorktreeList(farcooler_protocol::v1::WorktreeList { items }))
            }

            // ---- mutations ----
            "repository_root.add" => {
                let Some(request::Payload::RepositoryRootAdd(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let root = svc.add_root(std::path::Path::new(&p.absolute_path)).await?;
                Ok(result::Value::RepositoryRoot(wire::repository_root(&root, 0, scope)))
            }

            "repository.register" => {
                let Some(request::Payload::RepositoryRegister(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let repo = svc.register_repository(std::path::Path::new(&p.relative_path)).await?;
                // Registering adopts every worktree the repository already
                // has, which changes the fleet without touching git — so the
                // reconciler's mtime gate never fires for this. Without an
                // explicit announce, other connected clients would not learn
                // about the new worktrees until this repository's next
                // RECONCILE_BACKSTOP_MS pass (5 min).
                self.watcher.announce_fleet_changed();
                Ok(result::Value::Repository(wire::repository(&repo, scope)))
            }

            "branch.list" => {
                let repository = Self::target(&req)?;
                let items = svc
                    .list_branches(repository)
                    .await?
                    .into_iter()
                    .map(|b| farcooler_protocol::v1::Branch {
                        name: b.name,
                        local: b.local,
                        remote: b.remote,
                        checked_out: b.checked_out,
                        updated_at: Some(wire::timestamp(b.updated_at * 1000)),
                        subject: b.subject,
                    })
                    .collect();
                Ok(result::Value::BranchList(farcooler_protocol::v1::BranchList { items }))
            }

            "worktree.create" => {
                let repository = Self::target(&req)?;
                let Some(request::Payload::WorktreeCreate(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                // `task_name` keeps its name on the wire and changes meaning:
                // it is the worktree's name now, not a description of the work.
                // Renaming the field would have made every shipped client fail
                // to create a worktree against a new daemon, to say the same
                // thing in different words.
                //
                // Adoption ignores it outright. A worktree taken over for a
                // branch that already exists is named after that branch, so
                // there is nothing for a caller to choose.
                // The workspace to claim it for, explicitly, when the caller
                // names one. Unreadable is refused rather than dropped:
                // quietly making an unclaimed worktree would leave the caller
                // believing it had claimed one.
                let workspace = match p.workspace_id.as_deref() {
                    None => None,
                    Some(raw) => Some(wire::parse_id(raw).ok_or(DomainError::NotFound)?),
                };
                // Failure rollback checks dirt too, so creation and adoption use the worker.
                let creation = p.clone();
                let ws = status_work::run(svc.clone(), move |svc| async move {
                    let p = creation;
                    if p.adopt_existing {
                        svc.adopt_branch(repository, &p.branch, workspace).await
                    } else {
                        svc.create_worktree_with(
                            repository,
                            &p.task_name,
                            &p.branch,
                            &p.base_revision,
                            p.fork_only,
                            workspace,
                        ).await
                    }
                }).await?;
                // A worktree with nothing running in it is a directory.
                //
                // Done here rather than as a second call from each client
                // because it is a product rule, not a client preference — and
                // a rule implemented three times is a rule three clients can
                // disagree about. The apps ask for `shell`; a caller about to
                // start its own agent terminal asks for nothing.
                //
                // A terminal that fails to start is LOGGED, not fatal. The
                // worktree exists and is useful, and failing the call would
                // report an error for a worktree that was in fact created —
                // which sends someone looking for a worktree that is already
                // there. The view returned below shows no terminals, so the
                // failure is visible without being reported as the wrong one.
                //
                // The title is the preset, which is the convention the CLI's
                // own `terminal create` already follows. An empty title would
                // be refused by `validate::display_name`.
                let preset = p.terminal_preset.trim();
                if !preset.is_empty() {
                    if let Err(e) = svc.create_terminal(ws.id, preset, preset).await {
                        tracing::warn!(
                            worktree_id = %ws.id,
                            preset = %preset,
                            error = ?e,
                            "the worktree was created but its terminal was not"
                        );
                    }
                }
                // The mutation writes the worktree row itself, so the
                // reconcile pass that follows finds nothing to adopt — the
                // fleet already matches git by the time it runs, which makes
                // `Outcome::is_quiet()` true and skips its own broadcast.
                // Hoisted above `worktree_view` so a transient store error
                // there does not cost the announce too: nothing else would
                // ever raise it.
                self.watcher.announce_fleet_changed();
                let view = svc.worktree_view(&ws).await?;
                Ok(result::Value::Worktree(wire::worktree(&view, scope)))
            }

            "worktree.hide" => {
                let ws = svc.hide_worktree(Self::target(&req)?).await?;
                // Hoisted above `worktree_view`: hiding changes the fleet
                // without touching git, so the reconciler's mtime gate never
                // sees it, and a transient store error from `worktree_view`
                // must not cost the announce too — nothing else will ever
                // raise it.
                self.watcher.announce_fleet_changed();
                let view = svc.worktree_view(&ws).await?;
                Ok(result::Value::Worktree(wire::worktree(&view, scope)))
            }

            // Try again to download the large files a worktree still holds as
            // pointers (ov-199). `control`, like the reorder below it: it
            // writes files only into the worktree's own, and reveals no path.
            "worktree.hydrate_lfs" => {
                let ws = svc.hydrate_lfs(Self::target(&req)?).await?;
                // The count moved without git's help, so the reconciler's gate
                // never sees it; announce so every device's notice follows.
                self.watcher.announce_fleet_changed();
                let view = svc.worktree_view(&ws).await?;
                Ok(result::Value::Worktree(wire::worktree(&view, scope)))
            }

            "worktree.reorder" => {
                let Some(request::Payload::WorktreeReorder(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let mut ids = Vec::with_capacity(p.worktree_ids.len());
                for raw in &p.worktree_ids {
                    // A client that sent something that is not a uuid is
                    // refused whole. Skipping the bad one would silently
                    // reorder around it and hand back a layout nobody asked
                    // for, which is worse than an error a client can retry.
                    ids.push(wire::parse_id(raw).ok_or(DomainError::InvalidArgument {
                        what: "worktree_ids",
                    })?);
                }
                svc.reorder_worktrees(&ids).await?;
                // Reordering never touches git, so the reconciler's mtime gate
                // never sees it — the same reasoning `worktree.hide` gives.
                // Without this announce, every OTHER connected client keeps
                // drawing the old order until the next backstop pass, which is
                // five minutes of a phone and a Mac disagreeing about where a
                // card is.
                self.watcher.announce_fleet_changed();
                Ok(result::Value::Empty(farcooler_protocol::v1::Empty {}))
            }

            "worktree.unhide" => {
                let ws = svc.unhide_worktree(Self::target(&req)?).await?;
                // Same reasoning as `worktree.hide`: unhiding never touches
                // git either, so this is the only signal other clients get
                // before the next backstop tick, and it must not depend on
                // `worktree_view` succeeding.
                self.watcher.announce_fleet_changed();
                let view = svc.worktree_view(&ws).await?;
                Ok(result::Value::Worktree(wire::worktree(&view, scope)))
            }

            "repository_root.remove" => {
                let id = Self::target(&req)?;
                // Removing a root revokes Far Cooler's permission to operate
                // under a whole directory tree, so it is confirmed by name for
                // the same reason deleting a worktree is.
                let Some(request::Payload::TypedConfirmation(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let root = svc
                    .list_roots()?
                    .into_iter()
                    .find(|r| r.id == id)
                    .ok_or(DomainError::NotFound)?;
                let expected = std::path::Path::new(&root.path)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| root.path.clone());
                if p.typed_confirmation.trim() != expected {
                    return Err(DomainError::ConfirmationRequired);
                }
                let removed = svc.remove_root(id).await?;
                Ok(result::Value::RepositoryRoot(wire::repository_root(&removed, 0, scope)))
            }

            "worktree.remove" => {
                let id = Self::target(&req)?;
                let ws = svc
                    .list_worktrees()?
                    .into_iter()
                    .find(|w| w.id == id)
                    .ok_or(DomainError::NotFound)?;
                // Whose worktree this is to remove (ov-1288), before its
                // dirtiness is checked, so a pane learns nothing of another
                // lane's tree by asking.
                let caller = crate::caller_seat::caller_seat(svc, self.caller_pid).await;
                crate::caller_seat::authorize_worktree_removal(svc, caller, &ws)?;
                // Checked HERE rather than in the client, because a client that
                // skips the dialog must still be refused. Demanded only for a
                // dirty worktree: everything committed lives in the branch,
                // which this never touches.
                if status_work::needs_confirmation(svc.clone(), id).await? {
                    let Some(request::Payload::TypedConfirmation(p)) = req.payload else {
                        return Err(DomainError::ConfirmationRequired);
                    };
                    if p.typed_confirmation.trim() != ws.name() {
                        return Err(DomainError::ConfirmationRequired);
                    }
                }
                // An adopted orchestrator can be in this worktree: every pane
                // is checked before any is removed, under the seat locks a
                // promotion takes, so none becomes one in between (ov-1286).
                svc.remove_worktree_as(id, caller).await?;
                // Same reasoning as `worktree.create`: this mutation writes
                // the worktree row itself, so the reconcile pass that
                // follows finds nothing gone and stays quiet. Without this,
                // other connected clients would not learn the worktree is
                // gone until this repository's next RECONCILE_BACKSTOP_MS
                // pass (5 min), if ever.
                self.watcher.announce_fleet_changed();
                let view = svc.worktree_view(&ws).await?;
                Ok(result::Value::Worktree(wire::worktree(&view, scope)))
            }
            "repository.landing" => crate::landing_read::handle(svc, req).await, // ov-313
            "worktree.grep" => crate::repo_grep::handle(svc, self.caller_pid, req).await, // ov-555
            "repository.survey" => crate::survey_ops::survey(svc, req).await, // ov-519

            "worktree.assign" => {
                let worktree = Self::target(&req)?;
                let Some(request::Payload::WorktreeAssign(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::Worktree(
                    crate::workspace_ops::assign_worktree(svc, &self.watcher, worktree, &p, scope, self.caller_pid).await?,
                ))
            }

            "worktree.file_search" => {
                let Some(request::Payload::WorktreeFileSearch(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let id = wire::parse_id(&p.worktree_id).ok_or(DomainError::NotFound)?;
                let paths = svc.search_worktree_files(id, &p.query, p.limit).await?;
                Ok(result::Value::WorktreeFileList(farcooler_protocol::v1::WorktreeFileList {
                    paths,
                }))
            }

            "worktree.list_dir" => {
                let Some(request::Payload::WorktreeDir(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::WorktreeDir(crate::worktree_files::list_dir(svc, &p).await?))
            }

            "worktree.read_file" => {
                let Some(request::Payload::WorktreeFile(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::WorktreeFile(crate::worktree_files::read_file(svc, &p).await?))
            }

            // ---- tiling ----
            //
            // The worktree is always the envelope target and the group is
            // always in the payload, so every one of these reads the same two
            // things and differs only in what it does with them.
            "layout.list" => {
                let worktree = Self::target(&req)?;
                Ok(result::Value::PaneGroupList(wire::pane_group_list(
                    worktree,
                    &svc.layout(worktree).await?,
                )))
            }

            method if method.starts_with("layout.") => {
                let worktree = Self::target(&req)?;
                let p = match req.payload {
                    Some(request::Payload::LayoutUpdate(p)) => p,
                    // Legal for the verbs that need no arguments.
                    Some(request::Payload::Empty(_)) | None => Default::default(),
                    _ => return Err(DomainError::InvalidArgument { what: "payload" }),
                };
                let group = (!p.group_id.is_empty()).then_some(p.group_id.as_str());
                let step = p.step.unwrap_or(1) as i64;
                let side = p.side();
                let terminals: Vec<Uuid> =
                    p.terminals.iter().filter_map(|t| wire::parse_id(t)).collect();
                let target = p.target.as_deref().and_then(wire::parse_id);

                let groups = match method {
                    // A new pane beside an existing one: `%`, `"`, and a drop on
                    // an edge. The only layout verb that creates a terminal.
                    "layout.split" => {
                        let preset = if p.command_preset.is_empty() {
                            "shell"
                        } else {
                            p.command_preset.as_str()
                        };
                        let title = if p.name.is_empty() { preset } else { p.name.as_str() };
                        // A `web` pane takes its URL, and may open in a
                        // window of its own (ov-435). See `web_pane`.
                        svc.split_for_wire(worktree, target, group, side, title, preset, p.url.as_deref()).await?;
                        // A split is the one layout verb that CREATES a
                        // terminal, so it is the one that changes the fleet.
                        //
                        // Only the layout was announced, and a layout carries
                        // rectangles keyed by terminal id, not the terminals
                        // themselves. So a client drew a rectangle for a pane
                        // it had no record of and left it blank until some
                        // unrelated read happened to fetch the fleet again —
                        // seconds of empty space after every `⌃B %`, every
                        // drop on an edge, and every diff opened from the
                        // toolbar. `terminal.create` has always announced its
                        // own arrival; this is the same announcement for the
                        // other way a terminal can be born.
                        self.watcher.announce_fleet_changed();
                        svc.layout(worktree).await?
                    }
                    // An existing pane moved against another, on an edge. The
                    // drag half of drag and drop, and it works across layouts.
                    "layout.move" => {
                        let [dragged] = terminals.as_slice() else {
                            return Err(DomainError::InvalidArgument { what: "one terminal" });
                        };
                        let onto = target.ok_or(DomainError::InvalidArgument { what: "target" })?;
                        svc.layout_move(worktree, *dragged, onto, side).await?
                    }
                    "layout.preset" => {
                        let preset = p
                            .preset
                            .and_then(|raw| farcooler_protocol::v1::LayoutPreset::try_from(raw).ok())
                            .unwrap_or(farcooler_protocol::v1::LayoutPreset::Tiled);
                        svc.layout_preset(worktree, group, preset).await?
                    }
                    "layout.cycle" => svc.layout_cycle(worktree, group).await?,
                    "layout.focus" => match (p.focus.as_deref().and_then(wire::parse_id), p.pane) {
                        (Some(terminal), _) => svc.layout_focus(worktree, terminal).await?,
                        (None, Some(index)) => {
                            svc.layout_focus_index(worktree, group, index as usize).await?
                        }
                        (None, None) => svc.layout_focus_step(worktree, group, step).await?,
                    },
                    "layout.zoom" => {
                        let terminal = p.zoom.as_deref().and_then(wire::parse_id);
                        svc.layout_zoom(worktree, group, terminal, p.unzoom).await?
                    }
                    "layout.swap" => {
                        let [a, b] = terminals.as_slice() else {
                            return Err(DomainError::InvalidArgument { what: "two terminals" });
                        };
                        svc.layout_swap(worktree, *a, *b).await?
                    }
                    "layout.resize" => {
                        let terminal = target.ok_or(DomainError::InvalidArgument {
                            what: "target",
                        })?;
                        svc.layout_resize(worktree, terminal, side, p.resize.unwrap_or(2)).await?
                    }
                    // Out into a layout of its own, tmux's break-pane.
                    "layout.break" => {
                        let terminal = match target.or(terminals.first().copied()) {
                            Some(id) => id,
                            None => svc.focused_pane(worktree, group).await?,
                        };
                        svc.layout_break(worktree, terminal).await?
                    }
                    "layout.rename" => svc.layout_rename(worktree, group, &p.name).await?,
                    "layout.group.select" => match group {
                        Some(id) => svc.layout_group_select(worktree, id).await?,
                        None => svc.layout_group_step(worktree, step).await?,
                    },
                    // The viewport, so tmux lays out for the size actually on
                    // screen rather than for whatever the window last had.
                    "layout.viewport" => {
                        svc.layout_resize_window(
                            worktree,
                            group,
                            p.columns.unwrap_or(0),
                            p.rows.unwrap_or(0),
                        )
                        .await?
                    }
                    other => {
                        tracing::error!(method = %other, "layout method has no handler");
                        return Err(DomainError::NotFound);
                    }
                };

                self.watcher.publish_layout(worktree, &groups);
                Ok(result::Value::PaneGroupList(wire::pane_group_list(worktree, &groups)))
            }

            // Not a worktree method: hand it to the next family in the chain.
            _ => super::unclaimed(req, unclaimed),
        }
    }
}
