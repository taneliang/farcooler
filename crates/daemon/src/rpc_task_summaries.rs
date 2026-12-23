//! `task.list`'s summary form and `since` (ov-1763): what a board reads in
//! place of every card in full. The revision they speak of is the store's
//! (`farcooler_store::board_summary`).

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1 as pb;
use farcooler_store::board_summary::SummaryRow;
use farcooler_store::models::TaskStatus;
use prost::Message;

use crate::service::Service;
use crate::task_ops::{PAGE_BYTES, named_workspace, pb_status, status_from_wire};
use crate::wire::id_bytes;

/// The longest title a summary carries, which with every other field at its
/// largest keeps a row under 200 bytes.
const TITLE_BYTES: usize = 120;

fn pb_summary(row: &SummaryRow) -> pb::TaskSummary {
    let mut title = row.title.clone();
    if title.len() > TITLE_BYTES {
        let mut cut = TITLE_BYTES - '…'.len_utf8();
        while !title.is_char_boundary(cut) {
            cut -= 1;
        }
        title.truncate(cut);
        title.push('…');
    }
    pb::TaskSummary {
        id: id_bytes(row.id),
        key: row.key.clone(),
        title,
        status: pb_status(row.status),
        status_since: row.status_since,
        rank: row.rank,
        agent: row.agent.clone(),
        resource_version: row.resource_version,
        answered: row.answered,
    }
}

fn finished(status: TaskStatus) -> bool {
    matches!(status, TaskStatus::Done | TaskStatus::Cancelled)
}

pub(crate) fn list(svc: &Service, req: &pb::TaskListRequest, person: &crate::people::Person) -> Result<pb::TaskList> {
    let refuse = |what| Err(DomainError::InvalidArgument { what });
    // A revision, and a rank, are one board's.
    let Some(workspace) = &req.workspace_id else { return refuse("workspace_id") };
    let board = named_workspace(svc, workspace, &req.repository_id)?.id;
    if req.stale_after_millis.is_some_and(|ms| ms > 0) {
        return refuse("stale_after_millis");
    }
    let status = status_from_wire(req.status);
    if let Some(since) = req.since {
        if status.is_some() || req.omit_finished || req.page_after.is_some() || req.page_size.is_some() {
            return refuse("since");
        }
        return changes(svc, board, since);
    }
    if status.is_some() && req.omit_finished {
        return refuse("omit_finished");
    }
    let (revision, mut rows) = svc.store.board_summary(board)?;
    rows.retain(|row| status.is_none_or(|s| row.status == s) && !(req.omit_finished && finished(row.status)));
    // A finished column grows for ever and is read from its newest end.
    if status.is_some_and(finished) {
        rows.sort_by_key(|row| (std::cmp::Reverse(row.status_since), std::cmp::Reverse(row.id)));
    }
    let after = req.page_after.as_deref().unwrap_or_default();
    let start = if after.is_empty() {
        0
    } else {
        let at = rows.iter().position(|row| row.id.as_bytes() == after);
        at.ok_or(DomainError::InvalidArgument { what: "page_after" })? + 1
    };
    let most = req.page_size.filter(|n| *n > 0).map_or(usize::MAX, |n| n as usize);
    let mut summaries = Vec::new();
    let mut used = 0;
    for row in rows.iter().skip(start).take(most) {
        let summary = pb_summary(row);
        used += summary.encoded_len() + 8;
        if used > PAGE_BYTES {
            break;
        }
        summaries.push(summary);
    }
    let end = start + summaries.len();
    let next_page_after = (end < rows.len()).then(|| id_bytes(rows[end - 1].id));
    let first = after.is_empty();
    Ok(pb::TaskList {
        summaries,
        next_page_after,
        board_revision: first.then_some(revision),
        reads: first.then(|| crate::board_reads_ops::reads_of(svc, board, person)).transpose()?,
        ..Default::default()
    })
}

fn changes(svc: &Service, board: uuid::Uuid, since: u64) -> Result<pb::TaskList> {
    let changes = svc.store.board_changes(board, since)?;
    let again = pb::TaskList { board_revision: Some(changes.revision), read_again: true, ..Default::default() };
    let Some(delta) = changes.delta else { return Ok(again) };
    let reply = pb::TaskList {
        summaries: delta.changed.iter().map(pb_summary).collect(),
        removed: delta.removed.into_iter().map(id_bytes).collect(),
        moved_away: delta.moved_away.into_iter().map(id_bytes).collect(),
        read_again: false,
        ..again.clone()
    };
    // A change too large for one reply is a board to read again, in pages.
    Ok(if reply.encoded_len() > PAGE_BYTES { again } else { reply })
}

#[cfg(test)]
#[path = "rpc_task_summaries_tests.rs"]
mod tests;
