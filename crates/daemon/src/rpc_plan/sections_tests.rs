use super::*;

use crate::watch::plan_revision::{Parts, Since};
use farcooler_store::models::Task;
use farcooler_store::testing::seed_landing_groups;

struct Board { _dir: crate::test_support::ScratchDir, svc: Arc<Service>, watcher: Arc<Watcher>, id: Uuid, cards: Vec<Task> }

/// A board with `n` tickets in review, each on an engine landing group of its own.
async fn landing(n: usize) -> (Board, State) {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let id = svc.store.ensure_main_workspace(repo).unwrap().id;
    let cards = seed_landing_groups(&svc.store, id, n);
    let state = svc.store.workflow_state(&id.to_string()).unwrap().unwrap();
    let watcher = Watcher::new(svc.clone());
    (Board { _dir: dir, svc, watcher, id, cards }, state)
}

/// Put the tickets' own runs beside their groups: each joined the group its card is on.
fn join(state: &mut State, cards: &[Task]) {
    for (i, card) in cards.iter().enumerate() {
        let group = format!("group-{i:03}");
        let mut own = state.items[&group].clone();
        own.group_of = None;
        own.members.clear();
        own.phase = Phase::Joined;
        own.grouped_in = Some(group);
        state.items.insert(card.key.clone(), own);
    }
}

impl Board {
    async fn read(&self, state: State, in_line: &[&str]) -> pb::PlanSections {
        let facts = PlanFacts { state: Some(state), in_line: in_line.iter().map(|i| i.to_string()).collect(), slots: Some((3, 4)) };
        compose(&self.svc, &self.watcher, self.id, Default::default(), facts).await.unwrap()
    }
}

fn keys(tickets: &[pb::PlanTicket]) -> Vec<&str> { tickets.iter().map(|t| t.key.as_str()).collect() }

/// A ticket in the gate runs with its group's step; one whose group waits its turn is next, and says it is landing.
#[tokio::test]
async fn a_ticket_lands_with_its_group() {
    let (board, mut state) = landing(2).await;
    join(&mut state, &board.cards);
    state.items.get_mut("group-001").unwrap().phase = Phase::Blocked;
    let said = board.read(state, &[]).await;
    let running = said.running.unwrap();
    assert_eq!((running.slots_used, running.slots), (Some(3), Some(4)));
    assert_eq!(keys(&running.tickets), [board.cards[0].key.as_str()]);
    let t = &running.tickets[0];
    assert_eq!((t.landing, t.step, t.steps, t.step_id.as_str(), t.step_since), (true, 3, 5, "gate", 100));
    let next = said.next.unwrap();
    assert_eq!(keys(&next.tickets), [board.cards[1].key.as_str()]);
    assert!(next.tickets[0].landing && !next.tickets[0].asks);
}

/// A ticket's own run: in line for a slot, waiting on another ticket, or on a person, who comes first.
#[tokio::test]
async fn a_run_says_why_it_waits_and_a_person_s_turn_comes_first() {
    let (board, mut state) = landing(3).await;
    join(&mut state, &board.cards);
    state.items.retain(|id, _| !id.starts_with("group-"));
    let keys_of: Vec<_> = board.cards.iter().map(|c| c.key.clone()).collect();
    for key in &keys_of { state.items.get_mut(key).unwrap().grouped_in = None }
    let item = |state: &mut State, i: usize, phase: Phase| { state.items.get_mut(&keys_of[i]).unwrap().phase = phase };
    item(&mut state, 0, Phase::WaitingSlot);
    item(&mut state, 1, Phase::Blocked);
    state.items.get_mut(&keys_of[1]).unwrap().dependencies.insert(keys_of[0].clone());
    item(&mut state, 2, Phase::WaitingReview);
    state.items.get_mut(&keys_of[2]).unwrap().definition.stages[2].kind = StageKind::Review(Reviewer::Person("owner".into()));

    let next = board.read(state.clone(), &[&keys_of[0]]).await.next.unwrap();
    assert_eq!(keys(&next.tickets), [&keys_of[2], &keys_of[0], &keys_of[1]]);
    assert!(next.tickets[0].asks && next.tickets[0].run.as_ref().unwrap().gate == "review");
    assert!(next.tickets[1].for_slot);
    assert_eq!(next.tickets[2].after, [keys_of[0].clone()]);

    // The orchestrator's review is nobody's to answer here.
    state.items.get_mut(&keys_of[2]).unwrap().definition.stages[2].kind = StageKind::Review(Reviewer::Orchestrator("orchestrator".into()));
    let next = board.read(state, &[]).await.next.unwrap();
    assert!(next.tickets.iter().all(|t| !t.asks));
}

/// A place taken on one board is told to the Plans that say how many are, once for each read.
#[tokio::test]
async fn an_agent_place_taken_is_told_to_every_open_plan_once() {
    let (board, _) = landing(1).await;
    let (open, closed) = (board.id, Uuid::now_v7());
    let revisions = &board.watcher.plan_revisions;
    read(&board.svc, &board.watcher, pb::PlanSectionsRequest { workspace_id: id_bytes(open), ..Default::default() }).await.unwrap();
    let (held, other) = (revisions.current(open), revisions.current(closed));
    board.watcher.announce_slots_taken();
    assert_eq!(revisions.since(open, held), Since::Parts(Parts::SLOTS));
    assert_eq!(revisions.since(closed, other), Since::Same, "no Plan read that board");
    let held = revisions.current(open);
    board.watcher.announce_slots_taken();
    assert_eq!(revisions.since(open, held), Since::Same, "and no more until it is read again");
}

/// Agents that drop off the list by time alone are announced then, with nobody asking.
#[tokio::test]
async fn a_lapse_is_announced_when_it_comes() {
    let (board, _) = landing(1).await;
    let revisions = &board.watcher.plan_revisions;
    let held = revisions.current(board.id);
    board.watcher.follow_lapse(board.id, Some(super::super::now() + 40));
    let moved = async { while revisions.since(board.id, held) == Since::Same { tokio::time::sleep(std::time::Duration::from_millis(5)).await } };
    tokio::time::timeout(std::time::Duration::from_secs(10), moved).await.expect("the lapse was told");
    assert_eq!(revisions.since(board.id, held), Since::Parts(Parts::SLOTS));
}

#[test]
fn a_line_is_the_first_one_and_bounded() {
    assert_eq!(line("  one\ntwo"), "one");
    assert_eq!(line(&"x".repeat(500)).chars().count(), WORDS);
}
