//! ov-2054: a ticket's reviewers all judge a commit before it goes back. The definition has the shape of main's: a code
//! review, then a route to each of the design, architecture and security reviews, then the join.
use farcooler_workflow::*;
use std::collections::{BTreeMap, BTreeSet};

const ITEM: &str = "ov-1";
const REVIEWS: [&str; 4] = ["code", "design", "architecture", "security"];

fn stage(id: &str, kind: StageKind, routes: &[(&str, &str)], limit: u8) -> Stage {
    Stage { id: id.into(), kind, progression: Progression::Automatic, max_attempts: 1, limit,
        operation: OperationSpec { adapter_version: "test/v1".into(), arguments: vec![], environment: BTreeMap::new() },
        routes: routes.iter().map(|(label, to)| (label.to_string(), Target::Step(to.to_string()))).collect() }
}
fn definition() -> Definition {
    let review = |id| stage(id, StageKind::Review(Reviewer::Agent), &[("rejected", "build")], 3);
    let route = |id, label, next| stage(id, StageKind::Route, &[(label, label), ("skip", next)], 0);
    let mut d = Definition::coding();
    d.schema = 2; d.max_reworks = 0; d.rework_target = None;
    d.stages = vec![stage("provision", StageKind::Provision, &[], 0), stage("build", StageKind::Build, &[], 0), review("code"),
        route("ui", "design", "arch"), review("design"), route("arch", "architecture", "sec"), review("architecture"),
        route("sec", "security", "owner"), review("security"),
        stage("owner", StageKind::Route, &[("ask", "approve"), ("push", "land")], 0),
        stage("approve", StageKind::Review(Reviewer::Person("owner".into())), &[("rejected", "build")], 2),
        stage("land", StageKind::Land, &[], 0)];
    d.validate().unwrap();
    d
}

struct Run { state: State, builds: u8 }
impl Run {
    fn new(d: Definition) -> Self {
        let mut run = Run { state: State::empty("w".into(), 1), builds: 0 };
        run.send(Command::Enqueue { item: ITEM.into(), definition: d, policy_pin: "policy".into(), resource: "tree".into(),
            dependencies: BTreeSet::new(), initial_candidate: None }, Grant::Controller);
        run
    }
    fn item(&self) -> &Item { &self.state.items[ITEM] }
    fn at(&self) -> &str { &self.item().definition.stages[self.item().stage].id }
    fn send(&mut self, command: Command, grant: Grant) -> Vec<Effect> {
        let revision = self.state.revision + 1;
        let input = Input { landing_holds: Default::default(), busy_resources: BTreeSet::new(), schema: 1, id: format!("c{revision}"),
            workspace: "w".into(), expected_revision: self.state.revision, epoch: 1, source: "test".into(), source_sequence: revision,
            now_ms: 1000, grant, command };
        // The event log is JSON, and a replay of it must come to the same state.
        let input: Input = serde_json::from_str(&serde_json::to_string(&input).unwrap()).unwrap();
        let next = step(&self.state, &input).unwrap();
        self.state = serde_json::from_str(&serde_json::to_string(&next.state).unwrap()).unwrap();
        assert_eq!(self.state, next.state);
        next.effects
    }
    fn answer(&mut self, outcome: Outcome) -> Vec<Effect> {
        let (effect, run, fence) = (self.item().pending.clone().unwrap(), self.item().run.clone(), self.item().fence);
        self.send(Command::Observe { item: ITEM.into(), effect: effect.clone(), run: run.clone(), fence, outcome },
            Grant::Operation { effect, run, fence })
    }
    fn evidence(&self) -> Evidence {
        Evidence { candidate: self.item().candidate.clone().unwrap_or(format!("commit-{}", self.builds)), manifest: "m".into(),
            receipt: format!("{}-evidence", self.at()), policy_pin: "policy".into() }
    }
    fn pass(&mut self) -> Vec<Effect> { let e = self.evidence(); self.answer(Outcome::Passed(e)) }
    fn reject(&mut self, summary: &str, broken: Option<bool>) -> Vec<Effect> {
        let (evidence, receipt) = (self.evidence(), format!("{}.json", self.at()));
        self.answer(Outcome::ReviewRejected { evidence, summary: summary.into(), receipt, broken })
    }
    /// To the code review of a new commit.
    fn build(&mut self) {
        while self.at() != "code" { if self.at() == "build" { self.builds += 1; } self.pass(); }
    }
    /// Give the commit's reviews their verdicts, for a ticket whose files call for `called`, until the run leaves them.
    /// Which reviews ran, and the effects of the last answer.
    fn review(&mut self, called: &[&str], rejecting: &[&str]) -> (Vec<String>, Vec<Effect>) {
        let (mut ran, commit) = (Vec::new(), self.item().candidate.clone());
        loop {
            let at = self.at().to_owned();
            let effects = match at.as_str() {
                "ui" | "arch" | "sec" => {
                    let review = match at.as_str() { "ui" => "design", "arch" => "architecture", _ => "security" };
                    let e = self.evidence();
                    self.answer(Outcome::Labeled(if called.contains(&review) { review } else { "skip" }.into(), e))
                }
                review => {
                    assert_eq!(self.item().candidate, commit, "every reviewer judges the same commit");
                    ran.push(review.to_owned());
                    if rejecting.contains(&review) { self.reject(&finding(review), Some(false)) } else { self.pass() }
                }
            };
            if !REVIEWS.contains(&self.at()) && !["ui", "arch", "sec"].contains(&self.at()) || self.item().phase == Phase::Failed {
                return (ran, effects);
            }
        }
    }
}
fn finding(review: &str) -> String { format!("Changes needed:\n- {review} one\n- {review} two") }

/// Each step after a rejection is told the commit is already rejected, a retried one too, so files the rejecting reviewer
/// left don't stop it. The first review and the rebuild aren't: a dirty tree still matters to them.
#[test]
fn a_step_is_told_when_its_commit_is_already_rejected() {
    let mut d = definition();
    d.stages[4].max_attempts = 2;
    let mut run = Run::new(d);
    let told = |effects: Vec<Effect>| { let [e] = &effects[..] else { panic!("{effects:?}") }; e.rejected };
    run.build();
    assert!(told(run.reject("- One", Some(false))), "the design route");
    let e = run.evidence();
    assert!(told(run.answer(Outcome::Labeled("design".into(), e))), "the design review");
    assert!(told(run.answer(Outcome::SafeFailure)), "its second attempt");
    assert!(told(run.reject("- Two", Some(false))), "the architecture route");
    for next in ["sec", "build"] {
        let e = run.evidence();
        assert_eq!(told(run.answer(Outcome::Labeled("skip".into(), e))), next == "sec", "{next}");
        assert_eq!(run.at(), next);
    }
    run.builds += 1;
    assert!(!told(run.pass()), "the new commit's code review");
}

/// Every set of reviewers rejecting, from none to all four: each review the files call for runs once, on one commit, and
/// the ticket goes back once, with every rejecting reviewer's findings, for one round and one send-back.
#[test]
fn whoever_rejects_every_review_reports_and_the_ticket_goes_back_once() {
    for called in [&REVIEWS[..], &["code", "architecture"], &["code", "design", "security"], &["code"]] {
        for bits in 0..1u8 << called.len() {
            let rejecting: Vec<&str> = called.iter().enumerate().filter(|(i, _)| bits & (1 << i) != 0).map(|(_, r)| *r).collect();
            let mut run = Run::new(definition());
            run.build();
            let (ran, effects) = run.review(called, &rejecting);
            assert_eq!(ran, called, "{rejecting:?}");
            let item = run.item();
            assert!(item.rejections.is_empty());
            if rejecting.is_empty() {
                assert_eq!((run.at(), item.review_rounds), ("owner", 0));
                continue;
            }
            assert_eq!((run.at(), &item.phase, &item.candidate), ("build", &Phase::Running, &None), "{rejecting:?}");
            assert_eq!((item.review_rounds, item.iteration), (1, 1), "one round, whoever rejected: {rejecting:?}");
            assert_eq!(item.back_edges, BTreeMap::from([(rejecting[0].to_owned(), 1)]));
            let brief = item.brief.clone().unwrap();
            assert_eq!(effects.iter().map(|e| e.brief.as_deref()).collect::<Vec<_>>(), [Some(brief.as_str())], "one build, told all of it");
            if let [only] = rejecting[..] { assert_eq!(brief, finding(only), "one reviewer's finding is left as written"); continue; }
            let places: Vec<usize> = rejecting.iter().map(|r| brief.find(&format!("\n\n{r}:\n{}", finding(r))).expect(r)).collect();
            assert!(places.is_sorted() && brief.starts_with(&format!("{} reviewers", rejecting.len())), "{brief}");
        }
    }
}

/// The card says who has asked for changes while the others are still to report, and stops saying so after.
#[test]
fn an_open_round_says_who_has_rejected() {
    let mut run = Run::new(definition());
    run.build();
    run.reject("Fix it.", Some(false));
    assert_eq!(run.at(), "ui");
    let e = run.evidence();
    run.answer(Outcome::Labeled("design".into(), e));
    assert!(run.item().reason.as_deref().unwrap().starts_with("design: code requested changes."), "{:?}", run.item().reason);
    run.review(&[], &[]);
    assert_eq!((run.at(), &run.item().reason), ("build", &None));
}

/// A change that doesn't work at all goes back at once, from the code review or from a later one with a finding already
/// kept. So does a rejection from before ov-2054, which a replayed log must take as it was taken then.
#[test]
fn a_broken_change_goes_back_at_once() {
    for broken in [Some(true), None] {
        let mut run = Run::new(definition());
        run.build();
        run.reject("It doesn't build.", broken);
        assert_eq!((run.at(), run.item().review_rounds, run.item().brief.as_deref()), ("build", 1, Some("It doesn't build.")));
    }
    let mut run = Run::new(definition());
    run.build();
    run.reject(&finding("code"), Some(false));
    let e = run.evidence();
    run.answer(Outcome::Labeled("design".into(), e));
    run.reject("The screen is blank.", Some(true));
    assert_eq!((run.at(), run.item().review_rounds), ("build", 1));
    let brief = run.item().brief.clone().unwrap();
    assert!(brief.contains("code:\n") && brief.contains("design:\nThe screen is blank."), "{brief}");
}

/// Three rounds stop the run for a re-scope, whichever reviews made them, once the third's reviews have all reported. Its
/// open items name each reviewer, and a long list leaves room for the others'.
#[test]
fn the_third_round_stops_after_every_review_with_each_reviewers_open_items() {
    let mut run = Run::new(definition());
    for rejecting in [&["code", "design"][..], &["security"]] {
        run.build();
        run.review(&REVIEWS, rejecting);
        assert_eq!(run.at(), "build");
    }
    run.build();
    for review in ["code", "ui", "design", "arch", "architecture", "sec", "security"] {
        assert_eq!(run.at(), review);
        let e = run.evidence();
        match review {
            "ui" => run.answer(Outcome::Labeled("design".into(), e)),
            "arch" => run.answer(Outcome::Labeled("architecture".into(), e)),
            "sec" => run.answer(Outcome::Labeled("security".into(), e)),
            "code" => run.reject(&(0..20).map(|n| format!("- code {n}\n")).collect::<String>(), Some(false)),
            "security" => run.reject("- The key leaks", Some(false)),
            _ => run.pass(),
        };
    }
    let item = run.item();
    assert_eq!((run.at(), &item.phase, item.review_rounds), ("code", &Phase::Failed, 3));
    assert!(item.rescope_due());
    let open = item.open_items();
    assert_eq!((open.len(), open[0].as_str(), open.last().unwrap().as_str()), (MAX_OPEN_ITEMS, "code: code 0", "security: The key leaks"));
    assert!(item.rescope_wait().unwrap().contains("security: The key leaks"), "{:?}", item.failure);
    let brief = rescope_brief(3, &open, false);
    run.send(Command::Rescope { item: ITEM.into(), brief }, Grant::Controller);
    assert_eq!((run.at(), run.item().review_rounds, run.item().rejections.len()), ("build", 0, 0));
}

/// A review that fails without a verdict doesn't hold back what the others found, and the build is told it is missing.
/// One stopped for a person keeps them: a retry carries the round on, and a send-back takes them along as one round.
#[test]
fn a_review_that_gives_no_verdict_never_loses_the_others_findings() {
    let to_security = || {
        let mut run = Run::new(definition());
        run.build();
        run.reject("Bound the loop.", Some(false));
        for label in ["skip", "skip", "security"] { let e = run.evidence(); run.answer(Outcome::Labeled(label.into(), e)); }
        assert_eq!(run.at(), "security");
        run
    };
    let mut run = to_security();
    run.answer(Outcome::SafeFailureBecause("The reviewing agent ended without recording a verdict.".into()));
    assert_eq!((run.at(), run.item().review_rounds, &run.item().phase), ("build", 1, &Phase::Running));
    let brief = run.item().brief.clone().unwrap();
    assert!(brief.starts_with("Bound the loop.") && brief.contains("The security step failed without an answer"), "{brief}");
    assert_eq!(run.item().failure, None);

    let stopped = || { let mut run = to_security(); run.answer(Outcome::LaunchRefused("No room.".into())); run };
    let mut run = stopped();
    assert_eq!((run.at(), &run.item().phase), ("security", &Phase::Failed));
    run.send(Command::Retry { item: ITEM.into() }, Grant::Controller);
    run.pass();
    assert_eq!((run.at(), run.item().review_rounds, run.item().brief.as_deref()), ("build", 1, Some("Bound the loop.")));

    let mut run = stopped();
    run.send(Command::SendBack { item: ITEM.into(), reason: "Carry on.".into() }, Grant::Controller);
    assert_eq!((run.at(), run.item().review_rounds, run.item().brief.as_deref(), run.item().rejections.len()),
        ("build", 1, Some("Carry on.\n\nBound the loop."), 0));
}

/// A step the landing remote stopped has waited already, or met a refusal: it takes no second attempt, its reason names
/// the remote and a retry is free (ov-2329). With a rejection kept the ticket goes back with it, as for any failed step.
#[test]
fn a_step_the_landing_remote_stopped_takes_no_second_attempt() {
    for why in [format!("{REMOTE_AWAY} since Dec 31, 11:49 PM, after 20 tries."), format!("{REMOTE_REFUSED}, and waiting can’t mend that.")] {
        let mut two = definition();
        for stage in &mut two.stages { stage.max_attempts = 2; }
        let mut run = Run::new(two.clone());
        run.build();
        run.pass();
        run.answer(Outcome::SafeFailureBecause(why.clone()));
        assert_eq!((run.at(), &run.item().phase, run.item().attempt), ("ui", &Phase::Failed, 1));
        let reason = run.item().reason.clone().unwrap();
        assert!(reason.starts_with(&format!("ui: {why} (receipt ")), "{reason}");
        assert!(run.item().retry_is_free());

        let mut run = Run::new(two);
        run.build();
        run.reject("Bound the loop.", Some(false));
        run.answer(Outcome::SafeFailureBecause(why));
        assert_eq!((run.at(), &run.item().phase), ("build", &Phase::Running));
    }
}

/// A route cut short, by a runner restart while it waits for the remote, starts again on the same attempt (ov-2329).
#[test]
fn an_interrupted_route_keeps_its_attempt() {
    let mut run = Run::new(definition());
    run.build();
    run.pass();
    let started = run.answer(Outcome::Interrupted);
    assert_eq!((run.at(), &run.item().phase, run.item().attempt, started.len()), ("ui", &Phase::Running, 1, 1));
}

/// The round is only agent reviews that send a rejection to the same place. A review with another way out, or one a
/// person must approve first, isn't in it, so the ticket goes back before it.
#[test]
fn a_round_ends_before_a_review_that_is_not_part_of_it() {
    type Edit = fn(&mut Stage);
    let edits: [Edit; 3] = [
        |s| { s.routes.clear(); s.limit = 0; },
        |s| s.progression = Progression::AwaitApproval { principal: "owner".into() },
        |s| s.kind = StageKind::Review(Reviewer::Person("owner".into())),
    ];
    for edit in edits {
        let mut d = definition();
        edit(&mut d.stages[8]);
        d.validate().unwrap();
        let mut run = Run::new(d);
        run.build();
        let (ran, _) = run.review(&REVIEWS, &["code"]);
        assert_eq!((ran.join(" "), run.at(), run.item().review_rounds), ("code design architecture".into(), "build", 1));
    }
}

/// Four long findings still fit in one brief, each cut only as far as it must be.
#[test]
fn long_findings_share_the_brief() {
    let mut run = Run::new(definition());
    run.build();
    for review in REVIEWS {
        let text = if review == "design" { "Short.".into() } else { format!("{review} {}", "修".repeat(1200)) };
        run.reject(&text, Some(false));
        if run.at() == "build" { break; }
        let e = run.evidence();
        let label = match run.at() { "ui" => "design", "arch" => "architecture", _ => "security" };
        run.answer(Outcome::Labeled(label.into(), e));
    }
    let brief = run.item().brief.clone().unwrap();
    assert!(valid_rework_reason(&brief) && brief.len() > MAX_REWORK_REASON_BYTES - 20, "{}", brief.len());
    assert!(brief.contains("design:\nShort.\n") && REVIEWS.iter().all(|r| brief.contains(&format!("\n\n{r}:\n"))), "{brief}");
}

/// A publication that starts a run over in the middle of a round ends the round there: the rebuild is told every finding,
/// and the round counts, so the run can't get past its third by it. With no round open the count starts afresh.
#[test]
fn a_run_started_over_keeps_its_open_round() {
    let restart = |run: &mut Run| run.send(Command::AdoptPublication { definition: definition(), policy_pin: "policy-2".into(),
        items: BTreeMap::from([(ITEM.into(), true)]), why: BTreeMap::new() }, Grant::Controller);
    let mut run = Run::new(definition());
    for _ in 0..2 { run.build(); run.review(&["code"], &["code"]); }
    run.build();
    run.reject(&finding("code"), Some(false));
    let e = run.evidence();
    run.answer(Outcome::Labeled("design".into(), e));
    run.reject(&finding("design"), Some(false));
    restart(&mut run);
    let item = run.item();
    assert_eq!((run.at(), item.review_rounds, item.rejections.len(), item.history.len()), ("provision", 3, 0, 1));
    let brief = item.brief.clone().unwrap();
    assert!(brief.starts_with("The workflow changed. Continue from the work already on this branch.\n\n2 reviewers")
        && ["code", "design"].iter().all(|r| brief.contains(&format!("\n\n{r}:\n{}", finding(r)))), "{brief}");
    let answer = |run: &mut Run, outcome: fn(Evidence) -> Outcome| { let mut e = run.evidence(); e.policy_pin = "policy-2".into(); run.answer(outcome(e)) };
    let build = answer(&mut run, Outcome::Passed);
    assert_eq!(build.iter().map(|e| e.brief.as_ref()).collect::<Vec<_>>(), [Some(&brief)], "the build is told");
    run.builds += 1;
    answer(&mut run, Outcome::Passed);
    answer(&mut run, |evidence| Outcome::ReviewRejected { evidence, summary: "- Again".into(), receipt: "code.json".into(), broken: Some(true) });
    assert!(run.item().rescope_due(), "{:?}", run.item().failure);

    let mut run = Run::new(definition());
    run.build();
    run.review(&["code"], &["code"]);
    restart(&mut run);
    assert_eq!((run.at(), run.item().review_rounds), ("provision", 0));
}

/// A review stopped at its provider's usage limit (ov-2052) hasn't failed to answer: its round waits, and the findings
/// already in go back with its own once the limit lifts.
#[test]
fn a_usage_limit_in_a_round_keeps_the_findings_until_it_lifts() {
    let mut run = Run::new(definition());
    run.build();
    run.reject(&finding("code"), Some(false));
    let commit = run.item().candidate.clone();
    let e = run.evidence();
    run.answer(Outcome::Labeled("design".into(), e));
    run.answer(Outcome::UsageLimit { harness: "claude".into(), reason: "usage limit until 1pm (UTC) (Claude)".into(), lifts_ms: Some(2_000) });
    let stopped = run.item();
    assert!(stopped.at_limit() && stopped.rejections.len() == 1, "{stopped:?}");
    assert_eq!((run.at(), stopped.review_rounds, &stopped.candidate), ("design", 0, &commit));
    run.send(Command::Retry { item: ITEM.into() }, Grant::Controller);
    assert_eq!((run.at(), &run.item().phase, &run.item().candidate), ("design", &Phase::Running, &commit));
    let (ran, _) = run.review(&REVIEWS, &["design"]);
    assert_eq!(ran, ["design", "architecture", "security"]);
    let brief = run.item().brief.clone().unwrap();
    assert!(brief.contains(&finding("code")) && brief.contains(&finding("design")), "{brief}");
    assert_eq!((run.at(), run.item().review_rounds, run.item().rejections.len()), ("build", 1, 0));
}

/// ov-2087: main's workflow with reports/ov-2087/add-quick-checks.py's step. The landing check's lints and type checks
/// run when a build ends, and a failure goes back to the build with their output: no review starts, no round is spent.
#[test]
fn quick_checks_send_a_build_back_before_any_review_and_spend_no_round() {
    let bundle: serde_json::Value = serde_json::from_str(include_str!("../../../reports/ov-2087/workflow-main.json")).unwrap();
    let mut run = Run::new(serde_json::from_value(bundle["definition"].clone()).unwrap());
    run.pass();
    for round in 1..=2 {
        assert_eq!(run.at(), "build");
        run.builds += 1;
        let next = run.pass();
        assert_eq!((run.at(), &next[0].kind), ("quick-checks", &EffectKind::Execute(StageKind::Check)));
        let said = format!("Check failed: lane-gate.py --quick-only\nsrc/for-app.ts: problem {round}");
        let evidence = run.evidence();
        let next = run.answer(Outcome::RejectedWithBrief(evidence, said.clone()));
        assert_eq!((&next[0].kind, next[0].brief.as_deref()), (&EffectKind::Execute(StageKind::Build), Some(said.as_str())));
        assert_eq!((run.item().review_rounds, run.item().rejections.len(), run.item().iteration), (0, 0, round));
    }
    run.builds += 1;
    run.pass();
    run.pass();
    assert_eq!(run.at(), "gate-0", "the reviews start once the quick checks pass");
}
