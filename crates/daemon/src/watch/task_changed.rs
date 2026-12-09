//! The `task_changed` event (ov-1763 moved it out of `watch.rs`).

use farcooler_protocol::v1::Event;
use uuid::Uuid;

/// Build a `TaskChanged` event, without sending it.
///
/// Split from `Watcher::announce_task_changed` so a test can check what an
/// event carries without standing up a `Watcher` to send it through — the
/// same split `announce_fleet_changed` and `announce_change_set` above do not
/// need, because nothing has to assert on their payload's shape independent
/// of delivery.
pub(super) fn task_changed_event(
    task_id: Uuid,
    repository_id: Uuid,
    (workspace_id, board_revision): (Uuid, Option<u64>),
    from: Option<(Uuid, Option<u64>)>,
    actor: farcooler_store::models::Actor,
    parts: &[farcooler_protocol::v1::TaskPart],
) -> Event {
    Event {
        event_id: bytes::Bytes::copy_from_slice(Uuid::now_v7().as_bytes()),
        sequence: 0,
        payload: Some(farcooler_protocol::v1::event::Payload::TaskChanged(
            farcooler_protocol::v1::TaskChanged {
                task_id: bytes::Bytes::copy_from_slice(task_id.as_bytes()),
                repository_id: bytes::Bytes::copy_from_slice(repository_id.as_bytes()),
                actor: actor.to_string(),
                workspace_id: Some(bytes::Bytes::copy_from_slice(workspace_id.as_bytes())),
                from_workspace_id: from.map(|(id, _)| bytes::Bytes::copy_from_slice(id.as_bytes())),
                board_revision,
                from_board_revision: from.and_then(|(_, revision)| revision),
                parts: parts.iter().map(|part| *part as i32).collect(),
            },
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use farcooler_protocol::v1::event::Payload;
    use farcooler_store::models::Actor;

    /// Without this the manager updates a ticket, is told the ticket changed,
    /// updates it again, and the loop never settles. The filter belongs on the
    /// event rather than in the manager, because a manager that has to
    /// remember not to answer itself will one day forget.
    #[test]
    fn a_task_event_names_who_caused_it() {
        let event = task_changed_event(Uuid::now_v7(), Uuid::now_v7(), (Uuid::now_v7(), None), None, Actor::Manager, &[]);
        let Some(Payload::TaskChanged(payload)) = event.payload else {
            panic!("wrong payload");
        };
        assert_eq!(payload.actor, "manager");
    }

    #[test]
    fn an_agents_event_names_the_terminal_that_caused_it() {
        let terminal = Uuid::now_v7();
        let event =
            task_changed_event(Uuid::now_v7(), Uuid::now_v7(), (Uuid::now_v7(), None), None, Actor::Agent { terminal }, &[]);
        let Some(Payload::TaskChanged(payload)) = event.payload else {
            panic!("wrong payload");
        };
        assert_eq!(payload.actor, format!("agent:{terminal}"));
    }

    /// A board view re-reads only when its own board moved, so the event
    /// names the board, and on a move the board the task left as well.
    #[test]
    fn a_task_event_names_its_board_and_the_one_it_left() {
        let (task, repository, billing, main) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        let event = task_changed_event(task, repository, (billing, Some(8)), Some((main, Some(9))), Actor::User, &[]);
        let Some(Payload::TaskChanged(payload)) = event.payload else {
            panic!("wrong payload");
        };
        assert_eq!(payload.workspace_id.as_deref(), Some(&billing.as_bytes()[..]));
        assert_eq!(payload.from_workspace_id.as_deref(), Some(&main.as_bytes()[..]));
        assert_eq!(payload.repository_id.as_ref(), repository.as_bytes());
        assert_eq!((payload.board_revision, payload.from_board_revision), (Some(8), Some(9)));
    }
}
