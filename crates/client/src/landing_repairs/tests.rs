use super::*;
use farcooler_workflow::{Command, Definition, Grant, GroupOf, Input, Member, StageKind};

const WORKSPACE: Uuid = Uuid::from_u128(42);

/// A board with `tickets` at their landing step and one landing that holds them, as `shape` leaves it.
fn board(tickets: &[&str], shape: impl Fn(&mut Item)) -> (State, Uuid) {
    let mut state = State::empty(WORKSPACE.to_string(), 1);
    let definition = Definition::coding();
    for id in tickets.iter().chain([&"group-7-a"]) {
        let input = Input { schema: state.schema, id: format!("event-{id}"), workspace: state.workspace.clone(),
            expected_revision: state.revision, epoch: 1, source: "test".into(), source_sequence: state.revision + 1, now_ms: 100,
            grant: Grant::Controller, landing_holds: Default::default(), busy_resources: Default::default(),
            command: Command::Enqueue { item: (*id).into(), definition: definition.clone(), policy_pin: "policy".into(),
                resource: (*id).into(), dependencies: Default::default(), initial_candidate: None } };
        state = farcooler_workflow::step(&state, &input).unwrap().state;
    }
    let group = state.items.get_mut("group-7-a").unwrap();
    group.group_of = Some(GroupOf { name: "landing".into(), pin: definition.pin() });
    group.members = tickets.iter().map(|t| Member { item: (*t).into(), candidate: "candidate".into() }).collect();
    group.phase = Phase::Running;
    shape(group);
    let id = Uuid::parse_str(&group_landing_id(&WORKSPACE.to_string(), "group-7-a")).unwrap();
    (state, id)
}

fn raw(state: &State, principal: &str) -> serde_json::Value {
    serde_json::json!({ "state": state, "context": { "binding": "b", "capabilities": { "workspace": WORKSPACE, "epoch": 1,
        "inspect": true, "controller": true, "decision_principal": principal } } })
}

fn labels(state: &State, landing: Uuid, record: bool) -> Vec<String> {
    repairs(WORKSPACE, &raw(state, "owner"), landing, record).unwrap().into_iter().map(|r| r.label).collect()
}

fn failed(group: &mut Item) {
    group.phase = Phase::Failed;
    group.handed = std::mem::take(&mut group.members).into_iter().map(|m| m.item).collect();
}

#[test]
fn a_landing_offers_what_its_engine_item_leaves_open() {
    let (state, id) = board(&["ov-1"], |_| {});
    assert_eq!(labels(&state, id, false), ["Cancel Landing"]);
    let (state, id) = board(&["ov-1"], failed);
    assert_eq!(labels(&state, id, true), ["Close Landing"], "the engine's own close, not a second one for the record");
    let (state, id) = board(&["ov-1"], |group| {
        group.definition.stages[0].kind = StageKind::Push;
        group.stage = 0;
        group.phase = Phase::Uncertain;
        group.pending = Some("push".into());
    });
    assert_eq!(labels(&state, id, false), ["Settle as Landed", "Settle as Not Landed"]);
    let members = repairs(WORKSPACE, &raw(&state, "orchestrator"), id, false).unwrap();
    assert!(members.is_empty(), "settling a push is the owner's: {members:?}");
}

#[test]
fn a_step_one_of_its_tickets_left_is_resolved_from_its_row() {
    let (mut state, id) = board(&["ov-1", "ov-2"], failed);
    let ticket = state.items.get_mut("ov-2").unwrap();
    ticket.stage = ticket.definition.stages.iter().position(|s| s.kind == StageKind::Build).unwrap();
    ticket.phase = Phase::Uncertain;
    ticket.pending = Some("build".into());
    let found = repairs(WORKSPACE, &raw(&state, "owner"), id, false).unwrap();
    let shown: Vec<_> = found.iter().map(|r| (r.label.as_str(), r.item.as_deref(), r.destructive)).collect();
    assert_eq!(shown, [("Resolve Step · ov-2", Some("ov-2"), false), ("Close Landing", Some("group-7-a"), true)]);
}

#[test]
fn a_failed_record_the_engine_has_no_action_for_is_closed_with_a_reason() {
    let (state, _) = board(&["ov-1"], failed);
    let gone = Uuid::from_u128(9);
    let found = repairs(WORKSPACE, &raw(&state, "owner"), gone, true).unwrap();
    let [close] = found.as_slice() else { panic!("{found:?}") };
    assert_eq!((close.item.as_deref(), close.label.as_str(), close.reason_label.as_deref()), (None, "Close Landing", Some("Why It Is Over")));
    assert!(repairs(WORKSPACE, &raw(&state, "owner"), gone, false).unwrap().is_empty());
    let press: Press = serde_json::from_value(serde_json::json!({ "item": null, "kind": null, "guard": "", "reason": "by hand" })).unwrap();
    assert_eq!(press.selection().unwrap_err().as_deref(), Some("by hand"));
}

#[test]
fn retry_runs_each_failed_ticket_again_and_no_other() {
    let (mut state, id) = board(&["ov-1", "ov-2", "ov-3"], failed);
    for key in ["ov-1", "ov-3"] { state.items.get_mut(key).unwrap().phase = Phase::Failed; }
    let send = |done: &[String]| match retry(WORKSPACE, &raw(&state, "owner"), id, done).unwrap() {
        Retry::Send(commands) => commands,
        other => panic!("{other:?}"),
    };
    let commands = send(&[]);
    assert_eq!(commands.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["ov-1", "ov-3"]);
    let Action::Retry { mutation, item, run, .. } = &commands[0].1 else { panic!("{commands:?}") };
    assert_eq!((item.as_str(), run, mutation.revision), ("ov-1", &state.items["ov-1"].run, state.revision));
    assert_eq!(send(&["ov-1".into()])[0].0, "ov-3");
}

#[test]
fn a_landing_with_nothing_to_retry_says_why() {
    let nothing = |state: &State, id: Uuid| match retry(WORKSPACE, &raw(state, "owner"), id, &[]).unwrap() {
        Retry::Nothing(why) => why,
        other => panic!("{other:?}"),
    };
    let (mut state, id) = board(&["ov-1"], failed);
    assert_eq!(nothing(&state, id), MOVING);
    assert_eq!(nothing(&state, Uuid::from_u128(9)), GONE);
    let ticket = state.items.get_mut("ov-1").unwrap();
    ticket.phase = Phase::Failed;
    ticket.retries = MAX_RETRIES;
    assert_eq!(nothing(&state, id), SPENT);
    let (state, id) = board(&["ov-1"], |group| group.phase = Phase::Uncertain);
    assert_eq!(nothing(&state, id), UNKNOWN);
}

#[test]
fn a_retry_is_told_by_the_tickets_the_engine_took() {
    let keys = |of: &[&str]| of.iter().map(|k| (*k).to_string()).collect::<Vec<_>>();
    let all = retried(&keys(&["ov-1", "ov-2"]), None);
    assert!(all.ok && all.message.starts_with("Retried ov-1 and ov-2."), "{all:?}");
    let some = retried(&keys(&["ov-1"]), Some(Outcome::no("Nothing was done.", Some("Held".into()))));
    assert!(!some.ok && some.message.contains("ov-1") && some.detail.as_deref() == Some("Held"), "{some:?}");
    assert_eq!(retried(&[], Some(Outcome::no("Nothing was done.", None))).message, "Nothing was done.");
}
