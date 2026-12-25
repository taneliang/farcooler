use super::*;

use crate::models::{Actor, NoteKind, Task};
use crate::plan::{NewTheme, ThemeState, ThemeUpdate};
use crate::rulings::{NewRuling, RulingState};

fn board(n: usize) -> (Store, Uuid, Vec<Task>) {
    let store = Store::open_in_memory().unwrap();
    let repo = store.register_repository_for_test("overnight");
    let main = store.ensure_main_workspace(repo).unwrap().id;
    let tasks = (0..n).map(|i| store.create_task(main, &format!("task {i}"), Actor::Manager).unwrap()).collect();
    (store, main, tasks)
}

fn block(store: &Store, task: &Task, by: &Task) {
    store.conn()
        .execute("INSERT INTO task_blocks(task_id, blocked_by) VALUES (?1, ?2)", params![uuid_blob(task.id), uuid_blob(by.id)])
        .unwrap();
}

/// The open tickets come in the board's own order, without the backlog or what is finished, each with the blockers
/// still open and its newest question.
#[test]
fn open_tickets_keep_the_board_order_and_say_what_holds_them() {
    let (store, main, t) = board(6);
    for (task, status) in [(0, TaskStatus::Todo), (1, TaskStatus::InProgress), (2, TaskStatus::Todo), (4, TaskStatus::Done)] {
        store.set_task_status(t[task].id, status, Actor::User).unwrap();
    }
    for question in ["Which one?", "Run it 50 times?"] {
        store.add_note(t[3].id, NoteKind::Question, Actor::Manager, question, serde_json::json!({})).unwrap();
    }
    store.set_task_status(t[3].id, TaskStatus::NeedsDecision, Actor::User).unwrap();
    store.reorder_task(t[2].id, t[0].id, false).unwrap();
    block(&store, &t[0], &t[1]);
    block(&store, &t[0], &t[4]);

    let open = store.open_tickets(main).unwrap();
    let said: Vec<_> = open.iter().map(|o| (o.key.as_str(), o.status)).collect();
    assert_eq!(said, [
        (t[2].key.as_str(), TaskStatus::Todo), (t[0].key.as_str(), TaskStatus::Todo),
        (t[1].key.as_str(), TaskStatus::InProgress), (t[3].key.as_str(), TaskStatus::NeedsDecision),
    ]);
    assert_eq!(open[1].blocked_by, [t[1].key.clone()], "a finished blocker holds nothing");
    assert_eq!(open[3].question, "Run it 50 times?");
    assert!(open[..3].iter().all(|o| o.question.is_empty()));
}

/// Active before paused, never a done or dropped one, and each counts its own tickets.
#[test]
fn live_initiatives_count_their_tickets() {
    let (store, main, t) = board(3);
    let theme = |name: &str, tasks: &[Uuid]| {
        store.create_theme(main, &NewTheme { name: name.into(), outcome: String::new() }, tasks, Actor::Manager).unwrap().id
    };
    let set = |theme, update: ThemeUpdate| store.update_theme(theme, &update, Actor::Manager).unwrap();
    let (paused, over, calm) = (theme("Paused", &[]), theme("Over", &[]), theme("Calm UI", &[t[0].id, t[1].id]));
    set(paused, ThemeUpdate { state: Some(ThemeState::Paused), ..Default::default() });
    set(over, ThemeUpdate { state: Some(ThemeState::Done), ..Default::default() });
    set(calm, ThemeUpdate { next: Some("the shell".into()), ..Default::default() });
    store.set_task_status(t[0].id, TaskStatus::Done, Actor::User).unwrap();

    let live = store.live_initiatives(main).unwrap();
    assert_eq!(live.iter().map(|i| (i.name.as_str(), i.paused)).collect::<Vec<_>>(), [("Calm UI", false), ("Paused", true)]);
    assert_eq!((live[0].counts.done, live[0].counts.total(), live[0].next.as_str()), (1, 2, "the shell"));
    // Each says the place `move_theme` takes, which the done one between them holds one of (ov-2074).
    assert_eq!(live.iter().map(|i| i.place).collect::<Vec<_>>(), [3, 1]);
    store.move_theme(calm, live[1].place, Actor::User).unwrap();
    assert_eq!(store.live_initiatives(main).unwrap().iter().map(|i| i.place).collect::<Vec<_>>(), [1, 2]);
}

/// A Next line or story that names a `done` or `cancelled` ticket is stale (ov-2028), on both reads of the plan.
#[test]
fn a_theme_naming_a_closed_key_is_flagged() {
    let (store, main, t) = board(4);
    let new = NewTheme { name: "Calm UI".into(), outcome: String::new() };
    // The tickets it names needn't be its own.
    let theme = store.create_theme(main, &new, &[], Actor::Manager).unwrap().id;
    let words = ThemeUpdate {
        next: Some(format!("{}, then {} and {}.", t[0].key.to_uppercase(), t[1].key, t[0].key)),
        story: Some(format!("({}) waits on {}'s fix, not {}0.", t[2].key, t[3].key, t[0].key)),
        ..Default::default()
    };
    store.update_theme(theme, &words, Actor::Manager).unwrap();
    let said = || {
        let plan = store.plan(main, i64::MIN).unwrap().themes.remove(0).closed_named;
        let section = store.live_initiatives(main).unwrap().into_iter().next().map(|i| {
            let mut both = i.closed_next;
            both.extend(i.closed_story.into_iter().filter(|k| !both.contains(k)).collect::<Vec<_>>());
            both
        });
        assert!(section.is_none_or(|s| s == plan), "both reads say the same");
        plan
    };
    assert!(said().is_empty(), "every ticket it names is open");

    store.set_task_status(t[0].id, TaskStatus::Done, Actor::User).unwrap();
    store.set_task_status(t[3].id, TaskStatus::Cancelled, Actor::User).unwrap();
    assert_eq!(said(), [t[0].key.clone(), t[3].key.clone()]);

    // A theme that is over names what it finished.
    store.update_theme(theme, &ThemeUpdate { state: Some(ThemeState::Done), ..Default::default() }, Actor::Manager).unwrap();
    assert!(said().is_empty());
}

/// The newest that stand, and how many stand in all; one that was kept is gone and the next takes its place.
#[test]
fn standing_rulings_are_two_at_a_time() {
    let (store, main, t) = board(1);
    let add = |decision: &str| {
        let new = NewRuling { decision: decision.into(), why: "Why.".into(), reversal: "A day.".into(), theme_id: None };
        store.add_ruling(main, &new, &[t[0].id], Actor::Manager).unwrap().id
    };
    let ids = [add("A"), add("B"), add("C")];
    let said = || {
        let (rulings, total) = store.standing_rulings(main, 2).unwrap();
        (rulings.into_iter().map(|r| r.decision).collect::<Vec<_>>(), total)
    };
    assert_eq!(said(), (vec!["C".into(), "B".into()], 3));
    assert_eq!(store.standing_rulings(main, 2).unwrap().0[0].task_keys, [t[0].key.clone()]);
    store.set_ruling(ids[2], RulingState::Confirmed, None, Actor::User).unwrap();
    assert_eq!(said(), (vec!["B".into(), "A".into()], 2));
}
