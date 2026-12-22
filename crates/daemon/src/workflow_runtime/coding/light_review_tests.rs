//! ov-2029: the light design review, as reports/ov-2029/add-light-review.py adds it to main's workflow, run by the real
//! runtime. `ui` reads docs/dom-port-list.txt's globs, the DOM screens due to be ported (R-160): a ticket whose UI
//! files are all on it goes to `light` (function, accessibility, no regression against the base, no new polish asks),
//! and one that changes any other UI file still goes to the full `design` review.
use super::{adapters, CodingConfigExt, CodingLanding, Runtime};
use farcooler_daemon_contracts::path_routes::PathRules;
use farcooler_workflow::{Definition, Phase, Stage, StageKind, State, Target, digest};
use super::tests::enqueue;
use std::collections::BTreeMap;

const BUNDLE: &str = include_str!("../../../../../reports/ov-2029/workflow-main.json");
const LIST: &str = include_str!("../../../../../docs/dom-port-list.txt");
const BRIEF: &str = include_str!("../../../../../reports/ov-2029/light-brief.txt");

/// The published bundle's `ui`, `light` and `design` steps and their models, pinned to `pin`.
fn published(pin: &str) -> (Vec<Stage>, BTreeMap<String, Vec<String>>) {
    let bundle: serde_json::Value = serde_json::from_str(BUNDLE).unwrap();
    let mut stages: Vec<Stage> = serde_json::from_value(bundle["definition"]["stages"].clone()).unwrap();
    stages.retain(|s| ["ui", "light", "design"].contains(&s.id.as_str()));
    for stage in &mut stages { stage.operation.arguments[0] = pin.into(); }
    let models: BTreeMap<String, Vec<String>> = serde_json::from_value(bundle["definition"]["models"].clone()).unwrap();
    (stages, models.into_iter().filter(|(step, _)| step == "light" || step == "design").collect())
}

fn ui_rules() -> PathRules {
    let (stages, _) = published("pin");
    PathRules::read(&stages.iter().find(|s| s.id == "ui").unwrap().operation.arguments[1]).expect("sound rules")
}

/// The list's globs, in order, as the script reads them.
fn port_list() -> Vec<String> {
    LIST.lines().map(|l| l.split('#').next().unwrap().trim()).filter(|l| !l.is_empty()).map(String::from).collect()
}

/// The pinned route is the list: each glob answers `light`, before the first rule that answers `design`, so a file
/// on the list is decided by it and every other UI file still by `design`. The light step pins the brief.
#[test]
fn the_ui_route_pins_the_port_list_and_the_light_step_pins_its_brief() {
    let rules = ui_rules();
    assert_eq!(rules.labels, ["skip", "light", "design"]);
    let light: Vec<_> = rules.rules.iter().filter(|(_, l)| l == "light").map(|(g, _)| g.clone()).collect();
    assert_eq!(light, port_list(), "republish with reports/ov-2029/add-light-review.py after editing the list");
    let first_light = rules.rules.iter().position(|(_, l)| l == "light").unwrap();
    let last_light = rules.rules.iter().rposition(|(_, l)| l == "light").unwrap();
    assert!(rules.rules[..first_light].iter().all(|(_, l)| l == "skip"));
    assert!(rules.rules[last_light + 1..].iter().all(|(_, l)| l == "design"));

    let (stages, models) = published("pin");
    let light = stages.iter().find(|s| s.id == "light").unwrap();
    let options = crate::review_agent::ReviewOptions::read(&light.operation.arguments[2]).expect("sound options");
    assert_eq!(options.prompt.as_deref(), Some(BRIEF.trim_end()));
    for asks in ["function", "accessibility", "regression", "Don't send it back for spacing values, wording"] {
        assert!(BRIEF.contains(asks), "{asks}");
    }
    assert_eq!(models["light"], ["claude:claude-sonnet-5-6", "claude:claude-opus-5-6"]);
    assert_eq!(light.routes.get("rejected"), Some(&Target::Step("build".into())));
}

/// Each ticket's files, and the review `ui` sends it to: light when every UI file is on the list, the full design
/// review when any other UI file is changed too, and neither when none is UI.
#[test]
fn a_ported_soon_screen_takes_the_light_review_and_any_other_ui_file_the_full_one() {
    let rules = ui_rules();
    let rows: &[(&[&str], &str)] = &[
        (&["services/web/src/client/glacier/screens/Plan.tsx"], "light"),
        (&["services/web/src/client/glacier/screens/TerminalPage.tsx"], "light"),
        (&["services/web/src/client/glacier/shell/Sidebar.tsx"], "light"),
        (&["services/web/src/client/glacier/components/list/VirtualList.tsx"], "light"),
        (&["services/web/src/client/glacier/glacier.css"], "light"),
        (&["services/web/src/client/glacier-host.tsx", "services/web/src/client/glacier-board-link.ts"], "light"),
        (&["services/web/src/client/shell/shell.tsx", "services/web/src/client/shell.css"], "light"),
        (&["services/web/src/client/glacier/screens/Plan.tsx", "crates/daemon/src/a.rs"], "light"),
        // Off the list: the design system, the Changes view, sign-in, and the core's words.
        (&["services/web/src/client/tokens.css"], "design"),
        (&["services/web/src/client/ui/overlay.tsx"], "design"),
        (&["services/web/src/client/components.css"], "design"),
        (&["services/web/src/client/review-screen.ts"], "design"),
        (&["services/web/src/client/connect.ts"], "design"),
        (&["crates/client/src/glacier_plan.rs"], "design"),
        // One file off the list is enough for the full review.
        (&["services/web/src/client/glacier/screens/Plan.tsx", "services/web/src/client/tokens.css"], "design"),
        (&["services/web/src/client/glacier/glacier.css", "crates/client/src/glacier_shell.rs"], "design"),
        // Not UI.
        (&["services/web/src/client/glacier/sync/actions.ts"], "skip"),
        (&["services/web/src/client/generated/wire-types.ts"], "skip"),
        (&["docs/dom-port-list.txt"], "skip"),
        (&["crates/daemon/src/a.rs"], "skip"),
    ];
    for (paths, want) in rows {
        let paths: Vec<String> = paths.iter().map(|p| p.to_string()).collect();
        assert_eq!(rules.answer(&paths).0, *want, "{paths:?}");
    }
}

/// gate-0, the published `ui`, `light` and `design`, then the owner's path rules and the join, pinned to the runner's
/// configuration. Each review runs a model of its own, so the reviews file says which ran, in order.
async fn fixture() -> (tempfile::TempDir, Runtime, super::coding_native::tests::Fake, Definition) {
    use crate::landing_templates::Host;
    use farcooler_workflow::templates::{self, Gate, Plan, Template};
    let (dir, mut runtime, fake) = super::gate_tests::three_gates("subdir").await;
    let config = runtime.coding.as_mut().unwrap();
    let bare = dir.path().join("remote.git"); std::fs::create_dir(&bare).unwrap();
    adapters::git(&bare, &["init", "--bare", "--quiet"]).await.unwrap();
    super::coding_tests::no_background_git(&bare).await;
    let status = tokio::process::Command::new("/usr/bin/git").current_dir(&config.repository)
        .args(["-c", "core.hooksPath=/dev/null", "push", "--quiet", bare.to_str().unwrap(),
            &format!("{}:refs/heads/main", config.base)]).status().await.unwrap();
    assert!(status.success());
    config.landing = Some(CodingLanding { job: "light-test".into(), repository: bare.canonicalize().unwrap(),
        target: "refs/heads/main".into(), config_digest: digest(&std::fs::read(bare.join("config")).unwrap()) });
    let mut d = templates::build(&Plan::new(Template::BatchedPush, vec![Gate::Command(1)]), &Host(config)).unwrap();
    let pin = config.pin();
    let stage = |json: serde_json::Value| -> Stage { serde_json::from_value(json).unwrap() };
    let operation = |adapter: &str, rest: &[&str]| serde_json::json!({ "adapter_version": adapter,
        "arguments": std::iter::once(pin.as_str()).chain(rest.iter().copied()).collect::<Vec<_>>(), "environment": {} });
    let owner = serde_json::json!({ "default": "push", "rules": [["services/site/public/**", "ask"]] }).to_string();
    let (mut reviews, models) = published(&pin);
    // The published bundle goes on to the architecture route; this one has only the owner's path rules after.
    for target in reviews.iter_mut().flat_map(|s| s.routes.values_mut()) {
        if *target == Target::Step("arch".into()) { *target = Target::Step("route".into()); }
    }
    let mut steps = vec![stage(serde_json::json!({ "id": "gate-0", "kind": { "Review": "Agent" }, "progression": "Automatic",
        "max_attempts": 2, "operation": operation("coding-review/v1", &["agent"]), "routes": { "rejected": { "Step": "build" } }, "limit": 4 }))];
    steps.extend(reviews);
    steps.push(stage(serde_json::json!({ "id": "route", "kind": "Route", "progression": "Automatic", "max_attempts": 2,
        "operation": operation("coding-route/v1", &[&owner]), "routes": { "ask": { "Step": "approve" }, "push": { "Step": "join" } } })));
    steps.push(stage(serde_json::json!({ "id": "approve", "kind": { "Review": { "Person": "owner" } }, "progression": "Automatic",
        "max_attempts": 2, "operation": operation("coding-review/v1", &["person:owner"]), "routes": { "rejected": { "Step": "build" } }, "limit": 2 })));
    let join = d.stages.iter().position(|s| matches!(s.kind, StageKind::Join { .. })).unwrap();
    d.stages.splice(join..join, steps);
    d.models = models;
    d.models.insert("gate-0".into(), vec!["claude:sonnet".into()]);
    d.models.insert("light".into(), vec!["claude:light".into()]);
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

/// Both routes, run: a ported-soon screen is reviewed at gate-0 then `light` and goes on to the join, skipping
/// `design`; another UI file is reviewed at gate-0 then `design`, skipping `light`; a non-UI file takes neither.
#[test]
fn the_runtime_sends_a_ported_soon_screen_to_light_and_another_ui_file_to_design() {
    let rows = [
        ("ported soon", ("services/web/src/client/glacier/screens/Plan.tsx", "claude:sonnet\nclaude:light\n")),
        ("ported soon, stylesheet", ("services/web/src/client/glacier/glacier.css", "claude:sonnet\nclaude:light\n")),
        ("other UI", ("services/web/src/client/tokens.css", "claude:sonnet\nclaude:opus\n")),
        ("not UI", ("crates/daemon/src/a.rs", "claude:sonnet\n")),
    ];
    super::coding_tests::table(rows.map(|(name, row)| (name.to_owned(), row)), |(commits, reviews): (&str, &str)| async move {
        let (dir, mut runtime, fake, d) = fixture().await;
        fake.agents().commits(commits, b"candidate native PTY");
        enqueue(&mut runtime, "w", "one", d);
        let state = settled(&mut runtime).await;
        assert_eq!(super::gate_tests::at(&state), ("join".into(), Phase::WaitingJoin), "{:?}", state.items["one"].failed_reason());
        assert_eq!(std::fs::read_to_string(dir.path().join("reviews")).unwrap(), reviews);
    });
}
