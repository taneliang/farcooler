//! The reading methods: changes, inbox, reports, usage, stacks and PR refresh.
//!
//! One link of `Rpc::dispatch`'s chain: it takes the arms for its family and
//! hands anything else to the next link (ov-1995).

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{Request, Scope, request, result};
use uuid::Uuid;

use super::Rpc;
use super::scope::satisfies;
use super::status_work;
use crate::wire;

impl Rpc {
    pub(super) async fn dispatch_changes(&self, req: Request) -> Result<result::Value> {
        let svc = &self.service;
        match req.method.as_str() {

            // ---- review ----
            //
            // Thin on purpose: every one of these is a call into `review_ops`,
            // so the dispatch table stays a table and the logic stays testable
            // without a wire frame around it.
            "changes.change_set" => {
                let Some(request::Payload::ChangeSetRequest(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let worktree_id = wire::parse_id(&p.worktree_id);
                let set = status_work::run(svc.clone(), move |svc| async move {
                    crate::review_ops::change_set(&svc, &p).await
                }).await?;
                // The notice for large files that weren't downloaded lives on
                // Changes, so its count is made fresh here (ov-199).
                if let Some(id) = worktree_id {
                    if svc.recheck_lfs_pointers(id).await {
                        self.watcher.announce_fleet_changed();
                    }
                }
                Ok(result::Value::ChangeSet(set))
            }

            "changes.commit_files" => {
                let Some(request::Payload::CommitFilesRequest(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::FileChangeList(
                    crate::review_ops::commit_files(svc, &p).await?,
                ))
            }

            "changes.file_diff" => {
                let Some(request::Payload::FileDiffRequest(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::FileDiff(status_work::run(svc.clone(), move |svc| async move {
                    crate::review_ops::file_diff(&svc, &p).await
                }).await?))
            }

            "changes.set_base" => {
                let Some(request::Payload::ChangesSetBase(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::ChangeSet(status_work::run(svc.clone(), move |svc| async move {
                    crate::review_ops::set_base(&svc, &p).await
                }).await?))
            }

            "changes.mark_read" => {
                let Some(request::Payload::ChangesMarkRead(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let person = self.caller()?; // a member's own pane's is theirs (ov-747)
                status_work::run(svc.clone(), move |svc| async move {
                    crate::review_ops::mark_read(&svc, &p, &person).await
                }).await?;
                // A reviewed worktree leaves the runner's review count, which
                // the lock screen shows and no needs-you item moved for. Only
                // the owner's review moves it (ov-740); a member's announce
                // re-reads a count that hasn't moved.
                self.watcher.announce_needs_you();
                Ok(result::Value::Empty(farcooler_protocol::v1::Empty {}))
            }

            "changes.inbox" => {
                let person = crate::caller_person::caller_person(svc, &self.peer, self.caller_pid, &self.caller_pane)?; // a pane's is its person's (ov-747)
                Ok(result::Value::ChangesInbox(crate::review_ops::inbox(svc, &person).await?))
            }

            "needs_you.list" => {
                let mut inputs = crate::needs_you::gather(svc, &self.watcher).await?;
                let viewer = crate::caller_person::caller_person(svc, &self.peer, self.caller_pid, &self.caller_pane)?;
                self.watcher.observed_as(&viewer, &mut inputs.observed); // the owner's look isn't theirs (ov-744)
                inputs.viewer = Some(viewer);
                crate::needs_you::kept::only_for_clients_that_accept_it(&mut inputs, &req.accepts);
                crate::needs_you::with_people(&svc.store, &mut inputs)?;
                let mut items = crate::needs_you::assemble(&inputs, std::time::SystemTime::now());
                if !satisfies(self.peer.scope, Scope::Control) {
                    items = crate::needs_you::redact_list_below_control(items);
                }
                Ok(result::Value::NeedsYouList(farcooler_protocol::v1::NeedsYouList { items }))
            }

            "report.get" => {
                let Some(request::Payload::ReportRequest(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::Report(crate::report::serve(&svc.store, &p, crate::review::now_millis())?))
            }

            "usage.report" => {
                let Some(request::Payload::UsageReport(q)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::UsageReport(crate::usage::report(svc, &q)?))
            }

            "usage.task" => {
                let Some(request::Payload::UsageTask(q)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::TaskUsage(crate::usage::task(svc, &q)?))
            }

            "stack.get" => {
                let Some(request::Payload::StackGet(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let list = crate::review_ops::stack_get(svc, &p).await?;
                // Fill on first read, and never block the read.
                //
                // PR state is in memory and nowhere else, written until now only
                // by an explicit `pr.refresh` — which is `Scope::Control`. So a
                // read-scoped phone could DISPLAY PR state and never populate
                // it, and every client saw an empty row after a daemon restart
                // until somebody found a sheet and pressed Refresh. A status row
                // that is blank until tapped is not glanceable.
                //
                // This stays `Scope::Read`. The split in `required_scope` is
                // about who may FORCE a refresh; one bounded fill of an empty
                // cache is not that, and it is self-limiting by construction —
                // no client looking at a repository means no `stack.get`, means
                // no fetch. That is what makes it affordable where the
                // daemon-wide poll it could have been would not be.
                //
                // Spawned, never awaited. See `fill_prs_in_background`.
                // Not a released device's: nothing of the owner's is spent on it (ov-716).
                if let Ok(repository_id) = Uuid::from_slice(&p.repository_id)
                    && crate::people::may_fill_prs(&svc.store, &self.peer)
                {
                    crate::review_ops::fill_prs_in_background(
                        self.service.clone(),
                        self.watcher.clone(),
                        repository_id,
                        p.branch.clone(),
                    );
                }
                Ok(result::Value::StackLinkList(list))
            }

            "pr.refresh" => {
                let Some(request::Payload::PrRefresh(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::StackLinkList(crate::review_ops::pr_refresh(svc, &p).await?))
            }
            "pr.ready" | "pr.thread_reply" => crate::pr_actions::dispatch(svc, &self.watcher, self.caller_pid, req).await, // ov-317, ov-647
            // `required_scope` already rejected anything not listed there, so
            // reaching here means the two lists disagree.
            other => {
                tracing::error!(method = %other, "method passed the scope table but has no handler");
                Err(DomainError::NotFound)
            }
        }
    }
}
