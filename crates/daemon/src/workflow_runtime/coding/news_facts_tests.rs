use std::collections::BTreeSet;
use std::sync::Arc;

use super::super::coding_tests::{configured, rerun_command};
use farcooler_workflow::{Command, Definition};

/// What a runner says of its machine, and the tickets in To Do that wait for nothing.
#[tokio::test]
async fn the_facts_are_the_machines_and_the_tickets_that_could_start() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    runtime.places().agent = 3;
    runtime.seams.seed_load = Some(Arc::new(|| Some(7.5)));
    runtime.seams.build_free_bytes = Some(5);
    for (item, column) in [("rests", "backlog"), ("ready", "todo")] {
        let ticket = Definition::ticket_at(column).unwrap();
        rerun_command(&runtime, "w", Command::Enqueue { item: item.into(), initial_candidate: Some(ticket.pin()), definition: ticket,
            policy_pin: "p".into(), resource: item.into(), dependencies: BTreeSet::new() });
    }
    let (state, machine) = runtime.command_handle(&runtime.controller()).unwrap().news_facts("w".into()).await.unwrap();
    assert_eq!(state.unwrap().items.len(), 2);
    assert_eq!((machine.slots, machine.load, machine.free_bytes), ((0, 3), Some(7.5), Some(5)));
    assert_eq!(machine.startable, ["ready"]);
    assert!(machine.load_limit > 0 && machine.floor_bytes > 5);
}
