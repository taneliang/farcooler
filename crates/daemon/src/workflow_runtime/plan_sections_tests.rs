//! What the Plan reads of real runs (ov-1758): a claimed step executes, one behind it is in line for a place, and the
//! agent places are every board's.

use super::coding_tests::configured;
use super::concurrency_tests::enqueue_item;
use super::next_finished;
use farcooler_workflow::Phase;

#[tokio::test]
async fn a_claimed_step_executes_and_one_behind_it_is_in_line() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    // The first steps provision, which takes a work place.
    runtime.places().work = 1;
    runtime.places().agent = 5;
    let definition = runtime.configured_definition().unwrap();
    for item in ["one", "two"] { enqueue_item(&mut runtime, "w", item, definition.clone()); }
    let (mut running, mut futures, mut count) = (Vec::new(), Vec::new(), 0);
    runtime.launch_ready(&["w".into()], 2, &mut running, &mut futures, &mut count).await.unwrap();

    let facts = runtime.command_handle(&runtime.controller()).unwrap().plan_facts("w".into()).await.unwrap();
    let state = facts.state.unwrap();
    assert_eq!((&state.items["one"].phase, &state.items["two"].phase), (&Phase::Starting, &Phase::WaitingSlot));
    assert_eq!(facts.in_line.into_iter().collect::<Vec<_>>(), ["two"]);
    assert_eq!(facts.slots, Some((0, 5)), "a provision takes no agent place");

    while !running.is_empty() {
        let (index, _) = next_finished(&mut futures).await;
        running.remove(index);
        futures.remove(index);
    }
}
