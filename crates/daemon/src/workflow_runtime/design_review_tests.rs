//! ov-1921: the design review, as reports/ov-1921/design-step.json adds it to main's workflow, run by the real runtime.
//! gate-0, then `ui` routes a ticket that changes the web client's screens to the `design` review, and every ticket on
//! to the owner's path rules: one that asks waits for the owner after both reviews.
use super::{adapters, CodingConfigExt, CodingLanding, CodingReviewReceipt, Runtime};
use farcooler_workflow::{Definition, Phase, Stage, StageKind, State, digest};
use super::scripted_agent::{Agents, step};
use super::tests::enqueue;
use std::collections::BTreeMap;

const STEP: &str = include_str!("../../../../reports/ov-1921/design-step.json");
const UI: &str = "services/web/src/client/glacier/screens/Plan.tsx";

/// The published fragment's two steps and their models, pinned to `pin`.
fn fragment(pin: &str) -> (Vec<Stage>, BTreeMap<String, Vec<String>>) {
    let step: serde_json::Value = serde_json::from_str(&STEP.replace("\"PIN\"", &serde_json::to_string(pin).unwrap())).unwrap();
    (serde_json::from_value(step["stages"].clone()).unwrap(), serde_json::from_value(step["models"].clone()).unwrap())
}

/// Main's shape before the join: gate-0, then the fragment, then the owner's path rules and approval, all pinned to the
/// runner's configuration. `ask` is the glob whose files the owner approves.
async fn fixture(ask: &str) -> (tempfile::TempDir, Runtime, super::coding_native::tests::Fake, Definition) {
    use crate::landing_templates::Host;
    use farcooler_workflow::templates::{self, Gate, Plan, Template};
    let (dir, mut runtime, fake) = super::gate_tests::three_gates("subdir").await;
    let config = runtime.coding.as_mut().unwrap();
    // A route reads the change against the landing target, so the test has one.
    let bare = dir.path().join("remote.git"); std::fs::create_dir(&bare).unwrap();
    adapters::git(&bare, &["init", "--bare", "--quiet"]).await.unwrap();
    super::coding_tests::no_background_git(&bare).await;
    let status = tokio::process::Command::new("/usr/bin/git").current_dir(&config.repository)
        .args(["-c", "core.hooksPath=/dev/null", "push", "--quiet", bare.to_str().unwrap(),
            &format!("{}:refs/heads/main", config.base)]).status().await.unwrap();
    assert!(status.success());
    config.landing = Some(CodingLanding { job: "design-test".into(), repository: bare.canonicalize().unwrap(),
        target: "refs/heads/main".into(), config_digest: digest(&std::fs::read(bare.join("config")).unwrap()) });
    let mut d = templates::build(&Plan::new(Template::BatchedPush, vec![Gate::Command(1)]), &Host(config)).unwrap();
    let pin = config.pin();
    let stage = |json: serde_json::Value| -> Stage { serde_json::from_value(json).unwrap() };
    let operation = |adapter: &str, rest: &[&str]| serde_json::json!({ "adapter_version": adapter,
        "arguments": std::iter::once(pin.as_str()).chain(rest.iter().copied()).collect::<Vec<_>>(), "environment": {} });
    let rules = serde_json::json!({ "default": "push", "rules": [[ask, "ask"]] }).to_string();
    let (design, models) = fragment(&pin);
    let mut steps = vec![stage(serde_json::json!({ "id": "gate-0", "kind": { "Review": "Agent" }, "progression": "Automatic",
        "max_attempts": 2, "operation": operation("coding-review/v1", &["agent"]), "routes": { "rejected": { "Step": "build" } }, "limit": 4 }))];
    steps.extend(design);
    steps.push(stage(serde_json::json!({ "id": "route", "kind": "Route", "progression": "Automatic", "max_attempts": 2,
        "operation": operation("coding-route/v1", &[&rules]), "routes": { "ask": { "Step": "approve" }, "push": { "Step": "join" } } })));
    steps.push(stage(serde_json::json!({ "id": "approve", "kind": { "Review": { "Person": "owner" } }, "progression": "Automatic",
        "max_attempts": 2, "operation": operation("coding-review/v1", &["person:owner"]), "routes": { "rejected": { "Step": "build" } }, "limit": 2 })));
    let join = d.stages.iter().position(|s| matches!(s.kind, StageKind::Join { .. })).unwrap();
    d.stages.splice(join..join, steps);
    d.models = models;
    d.models.insert("gate-0".into(), vec!["claude:sonnet".into()]);
    d.validate().unwrap();
    config.validate_definition(&d).unwrap();
    (dir, runtime, fake, d)
}

async fn settled(runtime: &mut Runtime) -> State {
    for time in 2..200 {
        runtime.pump(time).await.unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        if !matches!(state.items["one"].phase, Phase::Running | Phase::Blocked) { return state; }
    }
    panic!("never settled: {:?}", runtime.state("w").unwrap());
}

/// A row: what the build changes, what the owner approves, and where the ticket ends up, after which reviews.
struct Row { commits: &'static str, ask: &'static str, at: &'static str, phase: Phase, reviews: &'static str }

/// gate-0 reviews with Sonnet and the design review with Opus, so the reviews file says which ran, in order.
#[test]
fn a_ui_ticket_takes_the_design_review_after_gate_0_and_a_non_ui_ticket_skips_it() {
    let rows = [
        ("non-UI", Row { commits: "crates/daemon/src/a.rs", ask: "services/site/public/**", at: "join", phase: Phase::WaitingJoin, reviews: "claude:sonnet\n" }),
        ("UI", Row { commits: UI, ask: "services/site/public/**", at: "join", phase: Phase::WaitingJoin, reviews: "claude:sonnet\nclaude:opus\n" }),
        ("UI and owner-ask", Row { commits: UI, ask: "services/web/**", at: "approve", phase: Phase::WaitingReview, reviews: "claude:sonnet\nclaude:opus\n" }),
        ("owner-ask only", Row { commits: "services/site/public/index.html", ask: "services/site/public/**", at: "approve", phase: Phase::WaitingReview, reviews: "claude:sonnet\n" }),
        ("generated wire types", Row { commits: "services/web/src/client/generated/wire-types.ts", ask: "services/site/public/**", at: "join", phase: Phase::WaitingJoin, reviews: "claude:sonnet\n" }),
        ("Glacier's words in the core", Row { commits: "crates/client/src/glacier_plan.rs", ask: "services/site/public/**", at: "join", phase: Phase::WaitingJoin, reviews: "claude:sonnet\nclaude:opus\n" }),
    ];
    super::coding_tests::table(rows.map(|(name, row)| (name.to_owned(), row)), |row: Row| async move {
        let (dir, mut runtime, fake, d) = fixture(row.ask).await;
        fake.agents().commits(row.commits, b"candidate native PTY");
        enqueue(&mut runtime, "w", "one", d);
        let state = settled(&mut runtime).await;
        assert_eq!(super::gate_tests::at(&state), (row.at.into(), row.phase), "{:?}", state.items["one"].failed_reason());
        assert_eq!(std::fs::read_to_string(dir.path().join("reviews")).unwrap(), row.reviews);
    });
}

/// The design reviewer is told the step's brief; its rejection keeps its screenshots beside the receipt, sends the ticket
/// back to the build, and the finding says where they are. The next round runs gate-0 and the design review again.
#[tokio::test]
async fn a_design_rejection_keeps_its_screenshots_and_sends_the_ticket_back_to_build() {
    let (dir, mut runtime, fake, d) = fixture("services/site/public/**").await;
    let agents: &Agents = fake.agents();
    // Each build commits the screen anew, so the fix round has a candidate of its own.
    agents.before("build", step(|agent| async move {
        let iteration = agent.var("FARCOOLER_ITERATION").unwrap().to_owned();
        std::fs::create_dir_all(agent.path(UI).parent().unwrap()).unwrap();
        std::fs::write(agent.path(UI), format!("the Plan, build {iteration}")).unwrap();
        agent.commit(std::path::Path::new(UI), &format!("build {iteration}")).await;
        agent.stop().await;
        Some(0)
    }));
    agents.before("review", step(|agent| async move {
        let design = agent.var("FARCOOLER_WORKFLOW_MODEL") == Some("claude:opus");
        if !design || agent.shared("sent-back").exists() { return None; }
        agent.reviewed();
        let prompt = std::fs::read_to_string(agent.var("TEST_LAUNCHED_PROMPT_FILE").unwrap()).unwrap();
        assert!(prompt.starts_with("You are reviewing ticket one.") && prompt.contains("This is the design review.")
            && prompt.contains("390, 768, 1024 and 1280") && prompt.contains("ov-1751") && prompt.contains("--shot FILE"), "{prompt}");
        let shot = agent.shared("plan.390.dark.png");
        std::fs::write(&shot, b"\x89PNG\r\n\x1a\npixels").unwrap();
        let env = |key: &str| agent.var(key).map(String::from);
        let finding = "Plan, 390 dark: the Next line is cut off at the right edge; ov-1751 wraps it. plan.390.dark.png";
        super::write_agent_verdict_with_shots(env, false, Some(finding.into()), &[shot]).unwrap();
        std::fs::write(agent.shared("sent-back"), "").unwrap();
        agent.stop().await;
        Some(0)
    }));
    enqueue(&mut runtime, "w", "one", d);
    let state = settled(&mut runtime).await;
    assert_eq!(super::gate_tests::at(&state), ("join".into(), Phase::WaitingJoin), "{:?}", state.items["one"].failed_reason());
    // gate-0, the design review that sent it back, then both again on the rebuilt candidate.
    assert_eq!(std::fs::read_to_string(dir.path().join("reviews")).unwrap(), "claude:sonnet\nclaude:opus\nclaude:sonnet\nclaude:opus\n");
    let kept: Vec<_> = std::fs::read_dir(runtime.root.join("receipts")).unwrap().flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".shots")).collect();
    assert_eq!(kept.len(), 1);
    assert_eq!(std::fs::read(kept[0].path().join("plan.390.dark.png")).unwrap(), b"\x89PNG\r\n\x1a\npixels");
    let rejected = std::fs::read_dir(runtime.root.join("receipts")).unwrap().flatten()
        .filter_map(|e| serde_json::from_slice::<CodingReviewReceipt>(&std::fs::read(e.path()).ok()?).ok())
        .find(|r| !r.passed).expect("the rejecting verdict");
    let summary = rejected.summary.unwrap();
    assert!(summary.starts_with("Plan, 390 dark:") && summary.ends_with(&format!("Screenshots: {}/", kept[0].path().display())), "{summary}");
}

/// The route's labels are the definition's own, so each must be routed, and the summary a person approves says which
/// tickets the design review takes.
#[tokio::test]
async fn an_unrouted_design_label_is_refused_and_the_draft_summary_names_the_design_review() {
    let (_dir, runtime, _fake, d) = fixture("services/site/public/**").await;
    let config = runtime.coding.as_ref().unwrap();
    for label in ["design", "skip"] {
        let mut bad = d.clone();
        bad.stages.iter_mut().find(|s| s.id == "ui").unwrap().routes.remove(label);
        assert!(config.validate_definition(&bad).unwrap_err().to_string().contains("has no route"), "{label}");
    }
    // The brief the report shows is the one the step pins, and it fits a review's options.
    let design = d.stages.iter().find(|s| s.id == "design").unwrap();
    let options = crate::review_agent::ReviewOptions::read(&design.operation.arguments[2]).expect("sound options");
    assert_eq!(options.prompt.as_deref(), Some(include_str!("../../../../reports/ov-1921/design-brief.txt").trim_end()));
    let bundle = crate::landing_templates::Bundle { definition: d.clone(),
        adapter: farcooler_protocol::workflow_config::AdapterConfiguration::Coding(config.clone()) };
    let summary = crate::workflow_summary::summarize("", &bundle, None, None);
    assert!(summary.contains("An agent reviews tickets routed to `design` at `design`")
        && summary.contains("`services/web/src/client/**`: `design`") && summary.contains("otherwise `skip`"), "{summary}");
}
