//! ov-1618: a red verdict turns green on the commit it was given for, even once its group left live state.
use farcooler_workflow::*;
use std::collections::BTreeSet;

fn input(state: &State, sha: &str, grant: Grant) -> Input {
    Input { landing_holds: Default::default(), busy_resources: BTreeSet::new(), schema: 1, id: format!("green-{}", state.revision), workspace: state.workspace.clone(),
        expected_revision: state.revision, epoch: state.epoch, source: "fixture".into(),
        source_sequence: state.revision + 1, now_ms: 9000, grant, command: Command::MainGreen { item: "group".into(), sha: sha.into() } }
}

#[test]
fn an_archived_red_group_turns_green_only_for_its_own_pushed_commit() {
    let (pushed, other) = ("a".repeat(40), "b".repeat(40));
    let mut state = State::empty("workspace".into(), 1);
    state.archive.insert("group".into(), Archived { start_load: None, closed: None, phase: Phase::Done, candidate: Some(pushed.clone()),
        group: Some(ArchivedGroup { name: "landing".into(), tickets: Vec::new(), pushed: Some(pushed.clone()), since_ms: 1,
            landing_ci: Some(LandingCi::Red { observed_ms: 2, origin: None, inherited: Vec::new() }) }),
        last_run: None, history: Vec::new() });
    assert_eq!(step(&state, &input(&state, &other, Grant::Controller)).err(), Some(Refusal::Stale));
    let operation = Grant::Operation { effect: "e".into(), run: "r".into(), fence: 1 };
    assert_eq!(step(&state, &input(&state, &pushed, operation)).err(), Some(Refusal::Unauthorized));
    let green = step(&state, &input(&state, &pushed, Grant::Controller)).unwrap().state;
    assert_eq!(green.archive["group"].group.as_ref().unwrap().landing_ci, Some(LandingCi::Green { observed_ms: 9000 }));
    assert_eq!(step(&green, &input(&green, &pushed, Grant::Controller)).err(), Some(Refusal::Stale), "nothing red is left");
}
