//! Private fixtures only: a scratch store, throwaway tasks, and a group state written as the engine would.
use super::*;
use crate::{Store, models::Actor};
use farcooler_workflow::*;
use std::collections::{BTreeMap, BTreeSet};

fn stage(id: &str, kind: StageKind) -> Stage {
    Stage { id: id.into(), kind, progression: Progression::Automatic, max_attempts: 1,
        operation: OperationSpec { adapter_version: "fixture/v1".into(), arguments: vec![id.into()], environment: BTreeMap::new() },
        routes: BTreeMap::new(), limit: 0 }
}
fn steps() -> Vec<Stage> {
    vec![stage("base", StageKind::AwaitBase), stage("fold", StageKind::Fold), stage("gate", StageKind::Run),
         stage("push", StageKind::Push), stage("ci", StageKind::AwaitCi)]
}
fn group(at: usize, phase: Phase, candidate: Option<&str>, members: &[&str]) -> Item {
    let definition = Definition { machine: None, schema: 2, source: "group/landing".into(), stages: steps(), max_reworks: 0,
        rework_target: None, groups: BTreeMap::new(), models: BTreeMap::new(), fallbacks: Default::default(), send_backs: None, build_folders: None, script_policies: Default::default(), start_policy: None, limits: None, policies: Default::default() };
    Item { start_load: None, execution: None, restart: None, reuse_checkout: false, carried_progress: false, changed_step: None, history: Vec::new(), reason: None, landing_ci: None, stopped_from: None, definition, pin: "pin".into(), policy_pin: "policy".into(), dependencies: BTreeSet::new(),
        resource: "ref:origin:main".into(), stage: at, iteration: 0, attempt: 0, fence: 1, phase, run: "run".into(),
        pending: None, candidate: candidate.map(Into::into), last_evidence: None, stopping: None, cancel_reason: None, closed: None, failure: None, queue_hold: None, group_failure: None, deciding: None, hook_calls: BTreeMap::new(), hook_refused: None, ci_reruns: BTreeMap::new(), ci_retry: None, landed: None,
        rework_history: vec![], back_edges: BTreeMap::new(), retries: 0, refused_launch: None, pushed: None,
        members: members.iter().map(|m| Member { item: (*m).into(), candidate: format!("cand-{m}") }).collect(),
        handed: vec![], since_ms: 0, wait_since: None,
        group_of: Some(GroupOf { name: "landing".into(), pin: "pin".into() }), grouped_in: None, models: BTreeMap::new(), moved: Default::default(), resume_after_stop: false, held_from: None, startup_relaunched: false, resumed: false, tree: None,
        sent_back: vec![], fold_returned: None, brief: None, follows: None, followers: vec![], passes: Default::default(), review_rounds: 0 }
}
fn ci(sha: &str, status: CiStatus) -> CiRead {
    CiRead { subject: sha_subject(sha), sha: sha.into(), status, url: String::new(), jobs: vec![], fetched_at: 1, changed_at: 1, asked_at: 1 }
}
fn view(mut item: Item) -> GroupLanding {
    // A finished group is drawn only when it can name a ticket.
    if item.members.is_empty() { item.handed = vec!["t".into()]; }
    let mut state = State::empty("w".into(), 1);
    state.items.insert("group-1".into(), item);
    groups_in(&state, &|_| Some(Uuid::from_u128(1)), &|_| 0).remove(0)
}

#[test]
fn each_verb_maps_to_the_phase_a_person_would_name() {
    let at = |i, p| view(group(i, p, Some("abc1234"), &[])).phase(None);
    assert_eq!(at(0, Phase::Blocked), LandingPhase::WaitingForPreviousLanding);
    assert_eq!(at(0, Phase::Running), LandingPhase::WaitingForMain);
    assert_eq!(at(1, Phase::Running), LandingPhase::Integrating);
    assert_eq!(at(2, Phase::Running), LandingPhase::GatingLocally);
    assert_eq!(at(3, Phase::Running), LandingPhase::GatingLocally);
    assert_eq!(at(4, Phase::Running), LandingPhase::WaitingForCi);
    assert_eq!(at(4, Phase::Failed), LandingPhase::Stalled, "a failure with no word from CI is not a red run");
    assert_eq!(at(2, Phase::Failed), LandingPhase::Stalled);
    assert_eq!(at(3, Phase::Uncertain), LandingPhase::Stalled, "an unknown push is not claimed as landed or not");
    assert_eq!(at(2, Phase::WaitingApproval), LandingPhase::ReadyToLand);
}

#[test]
fn a_commit_is_pushed_only_once_the_push_step_is_behind_the_group() {
    assert_eq!(view(group(2, Phase::Running, Some("abc1234"), &[])).pushed_sha, None, "gating: the candidate is not out yet");
    assert_eq!(view(group(3, Phase::Running, Some("abc1234"), &[])).pushed_sha, None, "pushing: nobody knows yet");
    assert_eq!(view(group(4, Phase::Running, Some("abc1234"), &[])).pushed_sha.as_deref(), Some("abc1234"));
    assert_eq!(view(group(1, Phase::Running, Some("abc1234"), &[])).pushed_sha, None, "a moved base sent it back");
}

#[test]
fn ci_on_the_pushed_commit_moves_the_phase_and_the_stored_state_word() {
    let g = view(group(4, Phase::Running, Some("abc1234"), &[]));
    assert_eq!(g.state(None), LandingState::Pushed);
    assert_eq!(g.state(Some(&ci("abc1234", CiStatus::Running))), LandingState::Pushed);
    assert_eq!(g.state(Some(&ci("abc1234", CiStatus::Passed))), LandingState::Green);
    assert_eq!(g.phase(Some(&ci("abc1234", CiStatus::Failed))), LandingPhase::CiFailed);
    assert_eq!(g.state(Some(&ci("abc1234", CiStatus::Failed))), LandingState::Red);
}

fn board_with_group(item: Item, members: &[&str]) -> (Store, Uuid, Vec<crate::models::Task>) {
    // Legacy: the last case moves a card the engine's group holds by hand.
    let store = Store::open_in_memory().unwrap().legacy_for_tests();
    let repo = store.register_repository_for_test("Overlay");
    let ws = store.ensure_main_workspace(repo).unwrap().id;
    let tasks: Vec<_> = members.iter().map(|m| store.create_task(ws, m, Actor::User).unwrap()).collect();
    let mut state = State::empty(ws.to_string(), 1);
    state.revision = 3;
    for (m, t) in members.iter().zip(&tasks) {
        let _ = m;
        let mut ticket = group(0, Phase::Joined, None, &[]);
        ticket.group_of = None;
        state.items.insert(t.key.clone(), ticket);
    }
    let mut item = item;
    item.members = tasks.iter().map(|t| Member { item: t.key.clone(), candidate: "c".into() }).collect();
    state.items.insert("group-00000000000000000002-landing".into(), item);
    let conn = store.conn();
    conn.execute("INSERT INTO workflow_states(workspace,revision,epoch,state) VALUES(?1,3,1,?2)", params![ws.to_string(), serde_json::to_string(&state).unwrap()]).unwrap();
    for t in &tasks {
        conn.execute("INSERT INTO workflow_owned_items(workspace,item,task_id) VALUES(?1,?2,?3)", params![ws.to_string(), t.key, t.id.as_bytes().as_slice()]).unwrap();
    }
    drop(conn);
    (store, ws, tasks)
}

#[test]
fn the_plan_draws_a_live_group_as_a_landing_with_its_tickets_and_phase() {
    let (store, ws, tasks) = board_with_group(group(2, Phase::Running, Some("abc1234"), &[]), &["first", "second"]);
    let plan = store.plan(ws, i64::MIN).unwrap();
    let [view] = plan.landings.as_slice() else { panic!("one group, one landing: {:?}", plan.landings.len()) };
    assert_eq!(view.phase, LandingPhase::GatingLocally);
    assert_eq!(view.title, "Landing");
    assert_eq!(view.landing.tickets, tasks.iter().map(|t| t.id).collect::<Vec<_>>());
    assert_eq!(view.summary, "First; Second");
    assert_eq!(plan.landings[0].landing.id, store.plan(ws, i64::MIN).unwrap().landings[0].landing.id, "the row keeps its id between reads");
}

#[test]
fn a_pushed_group_names_its_commit_for_the_ci_watch_and_shows_what_ci_says() {
    let (store, ws, _) = board_with_group(group(4, Phase::Running, Some("ABC1234"), &[]), &["only"]);
    assert_eq!(store.workflow_ci_subjects().unwrap(), vec![(ws, "sha:abc1234".to_string())]);
    store.record_ci(ws, &ci("abc1234", CiStatus::Failed)).unwrap();
    let plan = store.plan(ws, i64::MIN).unwrap();
    assert_eq!(plan.landings[0].phase, LandingPhase::CiFailed);
    assert_eq!(plan.landings[0].landing.ci_subject().as_deref(), Some("sha:abc1234"), "the chip reads under the same subject");
}

#[test]
fn a_board_with_no_engine_state_has_no_group_landings() {
    let store = Store::open_in_memory().unwrap();
    let repo = store.register_repository_for_test("Plain");
    let ws = store.ensure_main_workspace(repo).unwrap().id;
    assert!(store.workflow_groups(ws).unwrap().is_empty());
    assert!(store.workflow_ci_subjects().unwrap().is_empty());
}

// Groups from real reducer steps: the engine hands a finished group's members back in the step that
// ends it, so a group that has ended must still name the tickets it ran.

fn act(id: &str, kind: StageKind) -> Stage { stage(id, kind) }
fn ticket_definition() -> Definition {
    let mut d = Definition::coding();
    d.schema = 2; d.max_reworks = 0; d.rework_target = None;
    d.stages.truncate(3);
    d.stages[2].routes.insert("rejected".into(), Target::Step("stage-1".into()));
    d.stages[2].limit = 2;
    let mut join = act("join", StageKind::Join { group: "landing".into(), adopt: true });
    join.routes.insert("rejected".into(), Target::Step("stage-1".into()));
    join.limit = 1;
    d.stages.push(join);
    d.stages.push(act("tidy", StageKind::Ci));
    d.groups.insert("landing".into(), GroupDef { limit: Some(2), exclusive: "ref:origin:main".into(), steps: steps() });
    d
}
struct Engine { state: State }
impl Engine {
    fn run(&mut self, command: Command, grant: Grant) {
        let s = &self.state;
        let input = Input { landing_holds: Default::default(), busy_resources: BTreeSet::new(), schema: 1, id: format!("command-{}", s.revision + 1),
            workspace: s.workspace.clone(), expected_revision: s.revision, epoch: s.epoch, source: "fixture".into(),
            source_sequence: s.revision + 1, now_ms: 1000 + s.revision as i64, grant, command };
        self.state = step(s, &input).unwrap().state;
    }
    fn observe(&mut self, item: &str, outcome: impl FnOnce(Evidence) -> Outcome) {
        let i = &self.state.items[item];
        let (effect, run, fence) = (i.pending.clone().unwrap(), i.run.clone(), i.fence);
        let evidence = Evidence { candidate: i.candidate.clone().unwrap_or_else(|| "f".repeat(40)), manifest: "m".into(),
            receipt: "r".into(), policy_pin: i.policy_pin.clone() };
        self.run(Command::Observe { item: item.into(), effect: effect.clone(), run, fence, outcome: outcome(evidence) },
            Grant::Operation { effect, run: self.state.items[item].run.clone(), fence });
    }
}
/// One ticket, queued into a group, walked to the stage `at` with every earlier step passed.
fn engine_group(ticket: &str, at: usize) -> (Engine, String) {
    let mut e = Engine { state: State::empty("w".into(), 1) };
    e.run(Command::Enqueue { item: ticket.into(), definition: ticket_definition(), policy_pin: "policy".into(),
        resource: format!("res-{ticket}"), dependencies: BTreeSet::new(), initial_candidate: None }, Grant::Controller);
    while e.state.items[ticket].phase != Phase::WaitingJoin { e.observe(ticket, Outcome::Passed); }
    e.run(Command::Queue { item: ticket.into() }, Grant::Controller);
    let group = e.state.items[ticket].grouped_in.clone().unwrap();
    while e.state.items[&group].stage < at {
        e.observe(&group, |ev| Outcome::Passed(Evidence { candidate: "f".repeat(40), ..ev }));
    }
    (e, group)
}
fn viewed(e: &Engine, ticket: &str, group: &str) -> GroupLanding {
    let id = Uuid::from_u128(7);
    let key = ticket.to_string();
    groups_in(&e.state, &|i| (i == key).then_some(id), &|_| 0).into_iter().find(|g| g.group == group).unwrap()
}

#[test]
fn a_group_whose_ci_failed_still_names_its_tickets() {
    let (mut e, group) = engine_group("a", 4);
    e.observe(&group, Outcome::Rejected);
    assert_eq!(e.state.items[&group].phase, Phase::Failed);
    assert!(e.state.items[&group].members.is_empty(), "the engine has handed them back already");
    let g = viewed(&e, "a", &group);
    assert_eq!(g.tickets.len(), 1, "the landing still shows its ticket");
    assert_eq!(g.phase(Some(&ci(&"f".repeat(40), CiStatus::Failed))), LandingPhase::CiFailed);
}

#[test]
fn a_wait_that_failed_is_not_called_a_failed_ci_run() {
    let (mut e, group) = engine_group("a", 4);
    e.observe(&group, |ev| Outcome::Labeled("timeout".into(), ev));
    let g = viewed(&e, "a", &group);
    assert_eq!(e.state.items[&group].phase, Phase::Failed);
    assert_eq!(g.phase(None), LandingPhase::Stalled);
    assert_eq!(g.phase(Some(&ci(&"f".repeat(40), CiStatus::Running))), LandingPhase::Stalled);
}

#[test]
fn a_group_says_when_it_reached_the_step_it_is_at() {
    let (mut e, group) = engine_group("a", 2);
    let at_gate = e.state.items[&group].since_ms;
    e.observe(&group, Outcome::Passed);
    assert!(e.state.items[&group].since_ms > at_gate, "moving to the next step moves the time");
    assert!(at_gate > 0);
}

#[test]
fn the_notice_that_a_group_failed_names_the_tickets_it_ran() {
    let (e, group) = engine_group("a", 4);
    let before = e.state.clone();
    let mut e = e;
    e.observe(&group, Outcome::Rejected);
    let input = Input { landing_holds: Default::default(), busy_resources: BTreeSet::new(), schema: 1, id: "fail".into(), workspace: "w".into(),
        expected_revision: before.revision, epoch: 1, source: "fixture".into(), source_sequence: 1, now_ms: 2000,
        grant: Grant::Controller, command: Command::Advance };
    let store = Store::open_in_memory().unwrap();
    let mut conn = store.conn();
    conn.execute("INSERT INTO workflow_states(workspace,revision,epoch,state) VALUES('w',?1,1,?2)",
        params![e.state.revision as i64, serde_json::to_string(&e.state).unwrap()]).unwrap();
    conn.execute("INSERT INTO workflow_events(workspace,revision,id,payload,payload_hash,notices) VALUES('w',?1,'fail','{}','h','[]')",
        params![e.state.revision as i64]).unwrap();
    let tx = conn.transaction().unwrap();
    crate::workflow_notices::select(&tx, &input, &before, &e.state).unwrap();
    tx.commit().unwrap();
    drop(conn);
    let notices = store.workflow_pending_notices(0).unwrap();
    let failed = notices.iter().map(|(_, d)| &d.notice).find(|n| n.item == group).expect("a notice for the group");
    assert_eq!(failed.tickets, vec!["a".to_string()]);
}

// ov-995: a landed group stays drawn, and a ticket draws in one group only.

#[test]
fn a_landed_group_stays_drawn_after_the_step_that_archives_it() {
    let (mut e, group) = engine_group("a", 4);
    e.observe(&group, |ev| Outcome::Passed(Evidence { candidate: "f".repeat(40), ..ev }));
    assert_eq!(e.state.items[&group].phase, Phase::Done);
    // Any later step archives the finished group; the ticket's card moves on too.
    e.run(Command::Advance, Grant::Controller);
    assert!(!e.state.items.contains_key(&group), "the engine archived it");
    let g = viewed(&e, "a", &group);
    assert_eq!(g.phase(None), LandingPhase::Landed);
    assert_eq!(g.tickets.len(), 1, "the landed group still names its ticket");
    assert!(g.pushed_sha.is_some());
    assert!(g.since > 0);
}

#[test]
fn a_ticket_draws_on_its_live_group_not_on_the_stale_failed_one() {
    let mut state = State::empty("w".into(), 1);
    let mut stale = group(4, Phase::Failed, Some("abc1234"), &[]);
    stale.handed = vec!["t".into()];
    stale.since_ms = 100;
    let mut live = group(1, Phase::Running, None, &["t"]);
    live.since_ms = 200;
    state.items.insert("group-00000000000000000001-landing".into(), stale);
    state.items.insert("group-00000000000000000002-landing".into(), live);
    let id = Uuid::from_u128(9);
    let groups = groups_in(&state, &|i| (i == "t").then_some(id), &|_| 0);
    assert_eq!(groups.len(), 1, "the stale group has nothing left to show: {groups:?}");
    assert_eq!(groups[0].group, "group-00000000000000000002-landing");
    assert_eq!(groups[0].tickets, vec![id]);
}

#[test]
fn a_stale_group_keeps_the_tickets_the_live_group_does_not_hold() {
    let mut state = State::empty("w".into(), 1);
    let mut stale = group(4, Phase::Failed, Some("abc1234"), &[]);
    stale.handed = vec!["t".into(), "u".into()];
    state.items.insert("group-00000000000000000001-landing".into(), stale);
    state.items.insert("group-00000000000000000002-landing".into(), group(1, Phase::Running, None, &["t"]));
    let (t, u) = (Uuid::from_u128(1), Uuid::from_u128(2));
    let groups = groups_in(&state, &|i| match i { "t" => Some(t), "u" => Some(u), _ => None }, &|_| 0);
    assert_eq!(groups.len(), 2);
    assert_eq!(groups[0].tickets, vec![u]);
    assert_eq!(groups[1].tickets, vec![t]);
}

#[test]
fn a_stale_group_lists_commits_only_for_the_tickets_it_keeps() {
    let mut state = State::empty("w".into(), 1);
    let mut stale = group(4, Phase::Failed, Some("abc1234"), &[]);
    stale.handed = vec!["x".into(), "y".into()];
    state.items.insert("group-00000000000000000001-landing".into(), stale);
    state.items.insert("group-00000000000000000002-landing".into(), group(1, Phase::Running, None, &["y"]));
    let (x, y) = (Uuid::from_u128(1), Uuid::from_u128(2));
    let groups = groups_in(&state, &|i| match i { "x" => Some(x), "y" => Some(y), _ => None }, &|_| 0);
    let stale = groups.iter().find(|g| g.group == "group-00000000000000000001-landing").unwrap();
    assert_eq!(stale.tickets, vec![x]);
    assert_eq!(stale.commits.iter().map(|(t, _)| *t).collect::<Vec<_>>(), vec![x], "y is drawn on the live group only");
    let live = groups.iter().find(|g| g.group == "group-00000000000000000002-landing").unwrap();
    assert_eq!(live.commits.iter().map(|(t, _)| *t).collect::<Vec<_>>(), vec![y]);
}

#[test]
fn a_landed_group_leaves_the_plan_when_its_tickets_leave_the_board() {
    let (store, ws, tasks) = board_with_group(group(4, Phase::Running, Some("abc1234"), &[]), &["only"]);
    // Archive it as the engine does: the group is gone from items, kept in the archive.
    let mut state = store.workflow_state(&ws.to_string()).unwrap().unwrap();
    let key = "group-00000000000000000002-landing".to_string();
    let item = state.items.remove(&key).unwrap();
    state.archive.insert(key, Archived { start_load: None, last_run: None, history: Vec::new(), closed:None, phase: Phase::Done, candidate: item.candidate.clone(),
        group: Some(ArchivedGroup { name: "landing".into(), tickets: vec![tasks[0].key.clone()], pushed: item.candidate, since_ms: 5, landing_ci: None }) });
    store.conn().execute("UPDATE workflow_states SET state = ?2 WHERE workspace = ?1",
        params![ws.to_string(), serde_json::to_string(&state).unwrap()]).unwrap();
    let plan = store.plan(ws, i64::MIN).unwrap();
    let [view] = plan.landings.as_slice() else { panic!("a landed group draws: {}", plan.landings.len()) };
    assert_eq!(view.phase, LandingPhase::Landed);
    assert_eq!(view.landing.tickets, vec![tasks[0].id]);
    assert!(store.workflow_ci_subjects().unwrap().is_empty(), "nobody watches CI for a landing that landed");
    let repo: Uuid = store.conn().query_row("SELECT repository_id FROM workspaces WHERE id = ?1", params![ws.as_bytes().as_slice()], |r| get_uuid(r, 0)).unwrap();
    let elsewhere = store.create_workspace(repo, "Elsewhere", "el").unwrap();
    store.move_tasks(&[tasks[0].id], elsewhere.id, Actor::User).unwrap();
    assert!(store.plan(ws, i64::MIN).unwrap().landings.is_empty(), "its ticket left the board");
}

#[test]
fn a_finished_group_with_no_ticket_to_name_is_not_drawn() {
    let mut state = State::empty("w".into(), 1);
    let mut failed = group(4, Phase::Failed, Some("abc1234"), &[]);
    failed.handed = vec!["gone".into()];
    state.items.insert("group-00000000000000000001-landing".into(), failed);
    state.archive.insert("group-00000000000000000002-landing".into(), Archived { start_load: None, last_run: None, history: Vec::new(), closed:None, phase: Phase::Done, candidate: None,
        group: Some(ArchivedGroup { name: "landing".into(), tickets: vec!["gone".into()], pushed: None, since_ms: 5, landing_ci: None }) });
    state.items.insert("group-00000000000000000003-landing".into(), group(1, Phase::Blocked, None, &[]));
    let groups = groups_in(&state, &|_| None, &|_| 0);
    assert_eq!(groups.len(), 1, "only the live group draws: {groups:?}");
    assert_eq!(groups[0].group, "group-00000000000000000003-landing");
}

#[test]
fn plan_shows_one_red_main_at_the_breaking_commit_and_keeps_inherited_tickets_landed() {
    let origin = "a".repeat(40);
    let (store, ws, tasks) = board_with_group(group(4, Phase::Failed, Some(&origin), &[]), &["breaker", "later", "third"]);
    let mut state = store.workflow_state(&ws.to_string()).unwrap().unwrap();
    let culprit = state.items.values_mut().find(|i| i.group_of.is_some()).unwrap();
    culprit.pushed = Some(origin.clone());
    culprit.members.truncate(1);
    culprit.landing_ci = Some(LandingCi::Red { observed_ms: 10, origin: Some(origin.clone()), inherited: vec![] });
    culprit.since_ms = 10;
    let inherited = LandingCi::Red { observed_ms: 11, origin: Some(origin.clone()), inherited: vec!["CI / Linux — pause_hold::one".into()] };
    for (index, task) in tasks.iter().enumerate().skip(1) {
        let sha = format!("{index:040}");
        let observed_ms = 10 + index as i64;
        let landing_ci = match &inherited {
            LandingCi::Red { origin, inherited, .. } => LandingCi::Red { observed_ms, origin: origin.clone(), inherited: inherited.clone() },
            _ => unreachable!(),
        };
        state.archive.insert(format!("group-{index}"), Archived {
            start_load: None, closed: None, phase: Phase::Done, candidate: Some(sha.clone()), last_run: None, history: vec![],
            group: Some(ArchivedGroup { name: "landing".into(), tickets: vec![task.key.clone()], pushed: Some(sha),
                since_ms: observed_ms, landing_ci: Some(landing_ci) }),
        });
    }
    let install = |state: &State| {
        store.conn().execute("UPDATE workflow_states SET state = ?2 WHERE workspace = ?1",
            params![ws.to_string(), serde_json::to_string(state).unwrap()]).unwrap();
    };
    install(&state);
    store.record_ci(ws, &ci(&origin, CiStatus::Failed)).unwrap();
    let plan = store.plan(ws, i64::MIN).unwrap();
    let red: Vec<_> = plan.landings.iter().filter(|l| l.phase == LandingPhase::CiFailed).collect();
    assert_eq!(red.len(), 1);
    assert_eq!(red[0].title, "Main is red");
    assert_eq!(red[0].landing.pushed_sha.as_deref(), Some(origin.as_str()));
    assert_eq!(red[0].landing.tickets, vec![tasks[0].id]);
    assert_eq!(plan.landings.iter().filter(|l| l.phase == LandingPhase::Landed && l.reason == inherited.note()).count(), 2);

    let latest = format!("{:040}", 2);
    assert!(store.workflow_ci_subjects().unwrap().contains(&(ws, sha_subject(&latest))));
    store.record_ci(ws, &ci(&latest, CiStatus::Passed)).unwrap();
    assert!(store.plan(ws, i64::MIN).unwrap().landings.iter().all(|l| l.title != "Main is red"));
    store.record_ci(ws, &ci(&latest, CiStatus::Failed)).unwrap();
    // Closing an older broken landing does not make its CI observation newer.
    state.items.values_mut().find(|i| i.group_of.is_some()).unwrap().since_ms = 20;
    state.archive.get_mut("group-2").unwrap().group.as_mut().unwrap().landing_ci = Some(LandingCi::Green { observed_ms: 13 });
    install(&state);
    assert!(store.plan(ws, i64::MIN).unwrap().landings.iter().all(|l| l.title != "Main is red"));

    let sha = "b".repeat(40);
    let later = state.items.get_mut(&tasks[1].key).unwrap();
    later.stage = later.definition.stages.len();
    later.phase = Phase::Done;
    later.landed = Some(sha.clone());
    later.landing_ci = Some(inherited.clone());
    let mut conn = store.conn();
    let tx = conn.transaction().unwrap();
    for _ in 0..2 {
        crate::workflow_projection::project(&tx, &ws.to_string(), &state, None).unwrap();
    }
    tx.commit().unwrap();
    drop(conn);
    let notes = store.notes_for(tasks[1].id, Some(crate::models::NoteKind::Comment)).unwrap();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].body, inherited.note().unwrap());
    assert_eq!(notes[0].extra["sha"], sha);
}

// ov-1765: landings a page at a time.

/// A board holding `n` live groups, each with a real ticket, the ith entered at time 100 + i.
fn board_with_groups(n: usize) -> (Store, Uuid, Vec<crate::models::Task>) {
    let store = Store::open_in_memory().unwrap().legacy_for_tests();
    let repo = store.register_repository_for_test("Overlay");
    let ws = store.ensure_main_workspace(repo).unwrap().id;
    let tasks: Vec<_> = (0..n).map(|i| store.create_task(ws, &format!("t{i}"), Actor::User).unwrap()).collect();
    let mut state = State::empty(ws.to_string(), 1);
    state.revision = 3;
    for (i, task) in tasks.iter().enumerate() {
        let mut item = group(2, Phase::Running, Some("abc1234"), &[]);
        item.members = vec![Member { item: task.key.clone(), candidate: format!("cand-{i}") }];
        item.since_ms = 100 + i as i64;
        state.items.insert(format!("group-{i:03}"), item);
    }
    let conn = store.conn();
    conn.execute("INSERT INTO workflow_states(workspace,revision,epoch,state) VALUES(?1,3,1,?2)",
        params![ws.to_string(), serde_json::to_string(&state).unwrap()]).unwrap();
    for t in &tasks {
        conn.execute("INSERT INTO workflow_owned_items(workspace,item,task_id) VALUES(?1,?2,?3)",
            params![ws.to_string(), t.key, t.id.as_bytes().as_slice()]).unwrap();
    }
    drop(conn);
    (store, ws, tasks)
}

#[test]
fn landings_come_newest_first_a_page_at_a_time_with_steps_and_commits() {
    let (store, workspace, tickets) = board_with_groups(5);
    let size = |_: &LandingEntry| 100;
    let (first, next) = store.landing_page(workspace, None, 2, usize::MAX, &size).unwrap();
    assert_eq!(first.len(), 2);
    assert_eq!(first[0].view.landing.state_since, 104, "the newest comes first");
    assert_eq!(first[1].view.landing.state_since, 103);
    let steps: Vec<_> = first[0].steps.iter().map(|s| (s.id.as_str(), s.progress)).collect();
    assert_eq!(steps, [("base", StepProgress::Done), ("fold", StepProgress::Done), ("gate", StepProgress::Active),
        ("push", StepProgress::Pending), ("ci", StepProgress::Pending)]);
    assert_eq!(first[0].commits.len(), 1);
    assert_eq!(first[0].commits[0].0, tickets[4].id);
    assert_eq!(first[0].commits[0].1, tickets[4].key);
    assert_eq!(first[0].commits[0].2, "cand-4", "the commit the ticket joined with");
    assert_eq!(first[0].commits[0].3, "t4", "the ticket's title");
    assert!(first[0].version >= 1);
    let (second, next) = store.landing_page(workspace, next.as_deref(), 2, usize::MAX, &size).unwrap();
    assert_eq!(second.iter().map(|e| e.view.landing.state_since).collect::<Vec<_>>(), [102, 101]);
    let (last, end) = store.landing_page(workspace, next.as_deref(), 2, usize::MAX, &size).unwrap();
    assert_eq!(last.iter().map(|e| e.view.landing.state_since).collect::<Vec<_>>(), [100]);
    assert_eq!(end, None, "the oldest page has no next");
}

#[test]
fn a_page_stops_at_its_byte_budget_but_holds_one_landing() {
    let (store, workspace, _) = board_with_groups(5);
    let size = |_: &LandingEntry| 40;
    let (page, next) = store.landing_page(workspace, None, 50, 100, &size).unwrap();
    assert_eq!(page.len(), 2, "two of 40 fit in 100");
    assert!(next.is_some());
    let (page, _) = store.landing_page(workspace, None, 50, 10, &size).unwrap();
    assert_eq!(page.len(), 1, "a landing bigger than the budget still comes");
}

/// The Landings page draws the gate, what waits and what failed above its history, so its first
/// read has them however old they are (ov-1759). Later pages are history alone.
#[test]
fn the_first_page_also_holds_the_open_and_stuck_landings_older_than_it() {
    let (store, workspace, _) = board_with_groups(6);
    let mut state = store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    for (id, phase) in [("group-000", Phase::Failed), ("group-001", Phase::Done), ("group-002", Phase::Blocked),
        ("group-003", Phase::Done), ("group-004", Phase::Done), ("group-005", Phase::Done)] {
        state.items.get_mut(id).unwrap().phase = phase;
    }
    store.conn().execute("UPDATE workflow_states SET state = ?2 WHERE workspace = ?1",
        params![workspace.to_string(), serde_json::to_string(&state).unwrap()]).unwrap();
    let since = |page: &[LandingEntry]| page.iter().map(|e| e.view.landing.state_since).collect::<Vec<_>>();
    let size = |_: &LandingEntry| 40;
    let (first, next) = store.landing_first_page(workspace, 2, usize::MAX, &size).unwrap();
    assert_eq!(since(&first), [105, 104, 102, 100], "the page, then the waiting and the failed one");
    let (second, _) = store.landing_page(workspace, next.as_deref(), 2, usize::MAX, &size).unwrap();
    assert_eq!(since(&second), [103, 102], "the cursor is the page's own");
    let (whole, next) = store.landing_first_page(workspace, 20, usize::MAX, &size).unwrap();
    assert_eq!((whole.len(), next), (6, None), "a page that holds them all names each once");
    let (tight, next) = store.landing_first_page(workspace, 2, 130, &size).unwrap();
    assert_eq!(since(&tight), [105, 104, 102], "all of it within the budget");
    assert!(next.is_some());
}

/// A cancelled group leaves the engine's state with no archive a page draws: the page is told once (ov-1759).
#[test]
fn a_landing_that_left_the_board_is_told_once_as_dropped() {
    let (store, workspace, _) = board_with_groups(2);
    let known: std::collections::HashMap<_, _> = prints(&store, workspace).into_iter().collect();
    let was = store.landing_changes(workspace, &Default::default(), false).unwrap().1;
    let mut state = store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    state.items.remove("group-001").unwrap();
    store.conn().execute("UPDATE workflow_states SET state = ?2 WHERE workspace = ?1",
        params![workspace.to_string(), serde_json::to_string(&state).unwrap()]).unwrap();
    let (after, changed) = store.landing_changes(workspace, &known, false).unwrap();
    let [gone] = changed.as_slice() else { panic!("one landing left: {changed:?}") };
    assert_eq!((gone.view.phase, gone.view.landing.state), (LandingPhase::Dropped, LandingState::Dropped));
    let before = was.iter().find(|e| e.view.landing.id == gone.view.landing.id).unwrap();
    assert!(gone.version > before.version);
    assert!(store.landing_changes(workspace, &after.into_iter().collect(), false).unwrap().1.is_empty(), "told once");
}

#[test]
fn a_cursor_the_runner_did_not_give_is_refused() {
    let (store, workspace, _) = board_with_groups(1);
    assert!(store.landing_page(workspace, Some("yesterday"), 5, usize::MAX, &|_| 1).is_err());
}

fn prints(store: &Store, workspace: Uuid) -> Vec<(Uuid, u64)> {
    store.landing_changes(workspace, &Default::default(), false).unwrap().0
}

/// Only landings that differ from what was told are built, and finished ones not at all on a first pass.
#[test]
fn landing_changes_builds_only_what_differs() {
    let (store, workspace, _) = board_with_groups(2);
    let (all, built) = store.landing_changes(workspace, &Default::default(), false).unwrap();
    assert_eq!(built.len(), all.len());
    let known = all.iter().cloned().collect();
    assert!(store.landing_changes(workspace, &known, false).unwrap().1.is_empty());
}

#[test]
fn a_landing_that_moves_changes_its_fingerprint_and_nothing_else_does() {
    let (store, workspace, _) = board_with_groups(2);
    let before = prints(&store, workspace);
    assert_eq!(before, prints(&store, workspace));
    let mut state = store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    state.items.get_mut("group-000").unwrap().stage = 3;
    store.conn().execute("UPDATE workflow_states SET state = ?2 WHERE workspace = ?1",
        params![workspace.to_string(), serde_json::to_string(&state).unwrap()]).unwrap();
    let after = prints(&store, workspace);
    let moved: Vec<_> = before.iter().zip(&after).filter(|(a, b)| a != b).collect();
    assert_eq!(moved.len(), 1, "only the landing that moved");
}

/// A change that names no workflow event (here a ticket's title) still raises the landing's
/// version, and an unchanged landing keeps it (ov-1765).
#[test]
fn a_landing_changed_without_a_workflow_event_still_rises_in_version() {
    let (store, workspace, tasks) = board_with_groups(1);
    let read = || store.landing_changes(workspace, &Default::default(), false).unwrap().1.remove(0);
    let first = read();
    assert_eq!(read().version, first.version, "unchanged keeps its version");
    let n = store.conn().execute("UPDATE tasks SET title = 'A new title' WHERE id = ?1", params![tasks[0].id.as_bytes().as_slice()]).unwrap();
    assert_eq!(n, 1);
    let second = read();
    assert_ne!(second.view.summary, first.view.summary);
    assert!(second.version > first.version, "{} should outrank {}", second.version, first.version);
}

/// The canary board's shape (ov-1765 review): hundreds of failed groups still drawn, none of them
/// finished in the sense a first announce skips, over a long event history. A watcher pass over
/// it once ran a LIKE scan of the event log per landing (about 40 ms each there, 6 s a pass);
/// it now reads the state and the tickets once, so the pass does not grow with the history.
#[test]
fn a_pass_over_hundreds_of_failed_groups_and_a_long_history_stays_cheap() {
    let (store, workspace, _) = board_with_groups(400);
    let mut state = store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    for item in state.items.values_mut() { item.phase = Phase::Failed; }
    {
        let mut conn = store.conn();
        let tx = conn.transaction().unwrap();
        tx.execute("UPDATE workflow_states SET state = ?2, revision = 20004 WHERE workspace = ?1",
            params![workspace.to_string(), serde_json::to_string(&state).unwrap()]).unwrap();
        for revision in 4..20004_i64 {
            let notices = format!("[\"group-{:03}: moved to gate\",\"{}\"]", revision % 400, "x".repeat(150));
            tx.execute("INSERT INTO workflow_events(workspace,revision,id,payload,payload_hash,notices) VALUES(?1,?2,?3,?4,'h',?5)",
                params![workspace.to_string(), revision, format!("e{revision}"), format!("{{\"now_ms\":{revision},\"pad\":\"{}\"}}", "p".repeat(100)), notices]).unwrap();
        }
        tx.commit().unwrap();
    }
    let started = std::time::Instant::now();
    let (prints, built) = store.landing_changes(workspace, &Default::default(), true).unwrap();
    let first = started.elapsed();
    assert_eq!((prints.len(), built.len()), (400, 0), "a failed group is not built on a first pass");
    let started = std::time::Instant::now();
    assert_eq!(store.landing_changes(workspace, &Default::default(), false).unwrap().1.len(), 400);
    let every = started.elapsed();
    let known = prints.into_iter().collect();
    let started = std::time::Instant::now();
    assert!(store.landing_changes(workspace, &known, false).unwrap().1.is_empty());
    let again = started.elapsed();
    let started = std::time::Instant::now();
    let (page, _) = store.landing_page(workspace, None, 20, usize::MAX, &|_| 1).unwrap();
    let paged = started.elapsed();
    assert_eq!(page.len(), 20);
    eprintln!("400 failed groups, 20k events: first pass {first:?}, every entry built {every:?}, unchanged pass {again:?}, a page of 20 {paged:?}");
    // Generous for a debug build on a busy machine: the per-landing scan took seconds here.
    for took in [first, every, again, paged] {
        assert!(took < std::time::Duration::from_millis(1500), "{took:?}");
    }
}

// ov-1891: a Red or Stalled record that is over stops reading as one.

fn set_status(store: &Store, task: Uuid, status: &str) {
    store.conn().execute("UPDATE tasks SET status = ?2 WHERE id = ?1", params![task.as_bytes().as_slice(), status]).unwrap();
}

fn stored_state(store: &Store, ws: Uuid) -> String {
    store.conn().query_row("SELECT state FROM workflow_states WHERE workspace = ?1", params![ws.to_string()], |r| r.get(0)).unwrap()
}

fn page_of_one(store: &Store, ws: Uuid) -> LandingEntry {
    store.landing_page(ws, None, 10, usize::MAX, &|_| 1).unwrap().0.remove(0)
}

#[test]
fn a_stalled_group_is_over_once_every_ticket_is_done_or_cancelled() {
    let (store, ws, tasks) = board_with_group(group(2, Phase::Failed, None, &[]), &["first", "second"]);
    let before = stored_state(&store, ws);
    set_status(&store, tasks[0].id, "done");
    assert_eq!(store.plan(ws, i64::MIN).unwrap().landings[0].phase, LandingPhase::Stalled, "one ticket is still open");
    set_status(&store, tasks[1].id, "cancelled");
    let view = store.plan(ws, i64::MIN).unwrap().landings.remove(0);
    assert_eq!((view.phase, view.landing.state), (LandingPhase::Dropped, LandingState::Dropped));
    assert_eq!(view.reason.as_deref(), Some("Closed: every ticket on it is done or cancelled."));
    assert_eq!(page_of_one(&store, ws).view.phase, LandingPhase::Dropped, "landing.list agrees");
    assert_eq!(stored_state(&store, ws), before, "nothing is rewritten");
}

#[test]
fn closing_by_hand_adds_an_event_and_holds_until_the_landing_moves() {
    let (store, ws, _) = board_with_group(group(2, Phase::Failed, None, &[]), &["only"]);
    let id = store.plan(ws, i64::MIN).unwrap().landings[0].landing.id;
    assert!(store.close_landing(ws, id, "  ", Actor::Manager).is_err(), "a reason is required");
    let closed = store.close_landing(ws, id, "superseded by hand", Actor::Manager).unwrap();
    assert_eq!(closed.phase, LandingPhase::Dropped);
    assert_eq!(closed.reason.as_deref(), Some("Closed by manager: superseded by hand"));
    assert_eq!(store.plan(ws, i64::MIN).unwrap().landings[0].phase, LandingPhase::Dropped);
    assert_eq!(page_of_one(&store, ws).view.phase, LandingPhase::Dropped);
    let events = store.line_events(crate::ticket_lines::LineSubject::Landing(id), 0).unwrap();
    let [event] = events.as_slice() else { panic!("one closure: {events:?}") };
    assert_eq!((event.kind.as_str(), event.actor.as_str(), event.body.as_str()), ("closed", "manager", "Closed: superseded by hand"));
    assert!(store.close_landing(ws, id, "again", Actor::Manager).is_err(), "it is no longer stuck");

    // A later failure of the same group is news.
    let mut state = store.workflow_state(&ws.to_string()).unwrap().unwrap();
    state.items.values_mut().find(|i| i.group_of.is_some()).unwrap().since_ms = crate::tasks::now_millis() + 60_000;
    store.conn().execute("UPDATE workflow_states SET state = ?2 WHERE workspace = ?1",
        params![ws.to_string(), serde_json::to_string(&state).unwrap()]).unwrap();
    assert_eq!(store.plan(ws, i64::MIN).unwrap().landings[0].phase, LandingPhase::Stalled);
}

#[test]
fn a_group_whose_tickets_a_later_one_took_is_over() {
    let (store, ws, tasks) = board_with_group(group(3, Phase::Uncertain, None, &[]), &["only"]);
    let mut state = store.workflow_state(&ws.to_string()).unwrap().unwrap();
    let mut later = group(2, Phase::Running, None, &[]);
    later.members = vec![Member { item: tasks[0].key.clone(), candidate: "c2".into() }];
    later.since_ms = 500;
    state.items.insert("group-00000000000000000009-landing".into(), later);
    store.conn().execute("UPDATE workflow_states SET state = ?2 WHERE workspace = ?1",
        params![ws.to_string(), serde_json::to_string(&state).unwrap()]).unwrap();
    let landings = store.plan(ws, i64::MIN).unwrap().landings;
    let old = landings.iter().find(|l| l.landing.tickets.is_empty()).unwrap();
    assert_eq!((old.phase, old.reason.as_deref()), (LandingPhase::Dropped, Some("Closed: a later landing took its tickets.")));
}

#[test]
fn a_stored_red_landing_is_over_once_its_ticket_is_done() {
    let (store, ws, tasks) = board_with_group(group(2, Phase::Running, None, &[]), &["grouped"]);
    let task = store.create_task(ws, "old", Actor::User).unwrap();
    let id = Uuid::now_v7();
    store.conn().execute("INSERT INTO landings(id,workspace_id,number,route,base,state,state_since,title,collecting,actor,created_at,resource_version)
        VALUES(?1,?2,1,'push','','red',5,'',0,'manager',5,1)", params![id.as_bytes().as_slice(), ws.as_bytes().as_slice()]).unwrap();
    store.conn().execute("INSERT INTO landing_tickets VALUES(?1,?2,1)", params![id.as_bytes().as_slice(), task.id.as_bytes().as_slice()]).unwrap();
    let read = || store.landing_history(ws).unwrap().0.remove(0);
    assert_eq!(read().phase, LandingPhase::CiFailed);
    set_status(&store, task.id, "done");
    assert_eq!(read().phase, LandingPhase::Dropped);
    assert_eq!(store.landing(id).unwrap().state, LandingState::Red, "the row is as it was");
    let _ = tasks;
}

#[test]
fn a_done_card_left_at_the_landing_stage_is_not_stuck_landing() {
    let store = Store::open_in_memory().unwrap().legacy_for_tests();
    let repo = store.register_repository_for_test("Line");
    let ws = store.ensure_main_workspace(repo).unwrap().id;
    let task = store.create_task(ws, "old", Actor::User).unwrap();
    store.ensure_on_line(task.id, Actor::User).unwrap();
    store.conn().execute("UPDATE ticket_lines SET stage = 'landing', stage_since = 1 WHERE task_id = ?1", params![task.id.as_bytes().as_slice()]).unwrap();
    assert!(store.plan(ws, i64::MIN).unwrap().lines[0].stale);
    set_status(&store, task.id, "done");
    let plan = store.plan(ws, i64::MIN).unwrap();
    assert_eq!((plan.lines[0].line.stage, plan.lines[0].stale), (crate::ticket_lines::Stage::Landed, false));
    assert_eq!(store.ticket_line(task.id).unwrap().stage, crate::ticket_lines::Stage::Landing, "the line is as it was");
}
