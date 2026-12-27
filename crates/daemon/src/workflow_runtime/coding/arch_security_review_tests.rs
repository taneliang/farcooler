//! ov-1971: the architecture and security reviews, as reports/ov-1971/add-arch-security-reviews.py adds them to main's
//! workflow after ov-1921's design review, run by the real runtime. `arch` sends a ticket that changes the engine, the
//! protocol, the store or the shared core to `architecture`; `sec` sends one that changes auth, keys, the fence, the
//! relay, the content policy, crypto, secrets or a dependency to `security`. Every ticket passes both routes, so one
//! that changes both kinds of path takes both reviews.
use super::{adapters, CodingConfigExt, CodingLanding, Runtime};
use farcooler_daemon_contracts::path_routes::PathRules;
use farcooler_workflow::{Definition, Phase, Stage, StageKind, State, digest};
use super::scripted_agent::step;
use super::tests::enqueue;
use std::collections::BTreeMap;

const STEPS: &str = include_str!("../../../../../reports/ov-1971/review-steps.json");
const DESIGN: &str = include_str!("../../../../../reports/ov-1921/design-step.json");
const ARCHITECTURE_BRIEF: &str = include_str!("../../../../../reports/ov-1971/architecture-brief.txt");
const SECURITY_BRIEF: &str = include_str!("../../../../../reports/ov-1971/security-brief.txt");

/// A published fragment's steps and models, pinned to `pin`.
fn fragment(text: &str, pin: &str) -> (Vec<Stage>, BTreeMap<String, Vec<String>>) {
    let step: serde_json::Value = serde_json::from_str(&text.replace("\"PIN\"", &serde_json::to_string(pin).unwrap())).unwrap();
    (serde_json::from_value(step["stages"].clone()).unwrap(), serde_json::from_value(step["models"].clone()).unwrap())
}

/// The rules a route step of the fragment pins.
fn rules(id: &str) -> PathRules {
    let (stages, _) = fragment(STEPS, "pin");
    let stage = stages.iter().find(|s| s.id == id).unwrap();
    PathRules::read(&stage.operation.arguments[1]).expect("sound rules")
}

/// Main's shape before the join, as the script leaves it: gate-0, the design review, `arch`, `architecture`, `sec`,
/// `security`, then the owner's path rules and approval. `ui`'s `skip` goes to `arch`, as the script rewrites it.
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
    config.landing = Some(CodingLanding { job: "arch-security-test".into(), repository: bare.canonicalize().unwrap(),
        target: "refs/heads/main".into(), config_digest: digest(&std::fs::read(bare.join("config")).unwrap()) });
    let mut d = templates::build(&Plan::new(Template::BatchedPush, vec![Gate::Command(1)]), &Host(config)).unwrap();
    let pin = config.pin();
    let stage = |json: serde_json::Value| -> Stage { serde_json::from_value(json).unwrap() };
    let operation = |adapter: &str, rest: &[&str]| serde_json::json!({ "adapter_version": adapter,
        "arguments": std::iter::once(pin.as_str()).chain(rest.iter().copied()).collect::<Vec<_>>(), "environment": {} });
    let owner = serde_json::json!({ "default": "push", "rules": [["services/site/public/**", "ask"]] }).to_string();
    let (mut design, mut models) = fragment(DESIGN, &pin);
    let (reviews, review_models) = fragment(STEPS, &pin);
    for target in design.iter_mut().flat_map(|s| s.routes.values_mut()) {
        if *target == farcooler_workflow::Target::Step("route".into()) { *target = farcooler_workflow::Target::Step("arch".into()); }
    }
    let mut steps = vec![stage(serde_json::json!({ "id": "gate-0", "kind": { "Review": "Agent" }, "progression": "Automatic",
        "max_attempts": 2, "operation": operation("coding-review/v1", &["agent"]), "routes": { "rejected": { "Step": "build" } }, "limit": 4 }))];
    steps.extend(design);
    steps.extend(reviews);
    steps.push(stage(serde_json::json!({ "id": "route", "kind": "Route", "progression": "Automatic", "max_attempts": 2,
        "operation": operation("coding-route/v1", &[&owner]), "routes": { "ask": { "Step": "approve" }, "push": { "Step": "join" } } })));
    steps.push(stage(serde_json::json!({ "id": "approve", "kind": { "Review": { "Person": "owner" } }, "progression": "Automatic",
        "max_attempts": 2, "operation": operation("coding-review/v1", &["person:owner"]), "routes": { "rejected": { "Step": "build" } }, "limit": 2 })));
    let join = d.stages.iter().position(|s| matches!(s.kind, StageKind::Join { .. })).unwrap();
    d.stages.splice(join..join, steps);
    models.extend(review_models);
    d.models = models;
    // Each review runs with a model of its own, so the reviews file says which ran, in order.
    d.models.insert("gate-0".into(), vec!["claude:sonnet".into()]);
    d.models.insert("architecture".into(), vec!["claude:architect".into()]);
    d.models.insert("security".into(), vec!["claude:security".into()]);
    d.validate().unwrap();
    config.validate_definition(&d).unwrap();
    (dir, runtime, fake, d)
}

async fn settled(runtime: &mut Runtime) -> State { settled_in(runtime, "w").await }
async fn settled_in(runtime: &mut Runtime, workspace: &str) -> State {
    for time in 2..300 {
        runtime.pump(time).await.unwrap();
        let state = runtime.state(workspace).unwrap().unwrap();
        if !matches!(state.items["one"].phase, Phase::Running | Phase::Blocked) { return state; }
    }
    panic!("never settled: {:?}", runtime.state(workspace).unwrap());
}

/// Start `one` in a named worktree the app lists, in a workspace of its own. Its workspace.
fn start_named(runtime: &mut Runtime, dir: &std::path::Path, definition: Definition) -> String {
    use super::coding_tests::{rerun_command, rerun_tree};
    use farcooler_workflow::Command;
    let host = uuid::Uuid::now_v7();
    let repo = runtime.repository();
    let root = runtime.store.create_repository_root(host, repo.to_str().unwrap(), 0).unwrap();
    let repository = runtime.store.create_repository(host, root.id, "named", repo.join(".git").to_str().unwrap(), "").unwrap();
    let workspace = runtime.store.create_workspace(repository.id, "Named", "nm").unwrap().id.to_string();
    runtime.host = Some(super::WorktreeHost { dir: dir.join("trees"), install_id: "test".into(), locks: Default::default() });
    let resource = super::Exec::item_resource(&workspace, "one");
    rerun_command(runtime, &workspace, Command::Enqueue { item: "one".into(), definition: Definition::ticket(), policy_pin: "p".into(),
        resource: resource.clone(), dependencies: Default::default(), initial_candidate: Some("one".into()) });
    let tree = rerun_tree(dir, "named", &runtime.base.clone());
    rerun_command(runtime, &workspace, Command::Start { never_land: false, start_load: None, item: "one".into(), definition, policy_pin: "p".into(),
        resource, dependencies: Default::default(), initial_candidate: None, models: Default::default(),
        tree: Some(Box::new(tree)), with: vec![] });
    workspace
}

/// Each file a ticket changes, and the labels `arch` and `sec` answer for a ticket that changes only it.
#[test]
fn the_route_rules_send_engine_protocol_store_and_core_to_architecture_and_auth_keys_and_dependencies_to_security() {
    let (arch, sec) = (rules("arch"), rules("sec"));
    let rows: &[(&str, &str, &str)] = &[
        // The engine, the protocol, the store and the shared core.
        ("crates/workflow/src/machine.rs", "architecture", "skip"),
        ("crates/daemon/src/workflow_runtime/coding/coding_verbs.rs", "architecture", "skip"),
        ("crates/daemon/src/workflow_runtime.rs", "architecture", "skip"),
        ("crates/daemon/src/engine_moves.rs", "architecture", "skip"),
        ("crates/daemon-contracts/src/path_routes.rs", "architecture", "skip"),
        ("crates/protocol/src/workflow_config.rs", "architecture", "skip"),
        ("crates/transport/src/codec.rs", "architecture", "skip"),
        ("crates/store/src/landings.rs", "architecture", "skip"),
        ("crates/core/src/charter_landing.rs", "architecture", "skip"),
        ("crates/agent-core/src/event.rs", "architecture", "skip"),
        ("services/glacier-core/src/index.ts", "architecture", "skip"),
        // Auth, keys, the fence, the relay, the content policy, crypto, secrets and dependencies.
        ("crates/fence/src/scope.rs", "skip", "security"),
        ("crates/ceremony/src/seal.rs", "skip", "security"),
        ("services/relay/src/auth-limit.ts", "skip", "security"),
        ("services/common/session.ts", "skip", "security"),
        ("crates/web/src/passkey.rs", "skip", "security"),
        ("crates/daemon/src/enrollment/grant.rs", "skip", "security"),
        ("crates/daemon/src/rpc/enroll.rs", "skip", "security"),
        ("crates/daemon/src/runner_key.rs", "skip", "security"),
        ("crates/client/src/session/session_keys.rs", "skip", "security"),
        ("crates/daemon/src/claude_sign_in.rs", "skip", "security"),
        ("crates/daemon/src/person_access.rs", "skip", "security"),
        ("crates/daemon/src/rpc/scope.rs", "skip", "security"),
        ("crates/client/src/ssh.rs", "skip", "security"),
        ("services/web/src/client/passkey-ask.ts", "skip", "security"),
        ("services/web/src/client/vault.ts", "skip", "security"),
        ("services/web/src/client/sign-out.ts", "skip", "security"),
        ("services/web/src/headers.ts", "skip", "security"),
        ("services/web/src/csp-report.ts", "skip", "security"),
        ("crates/cli/src/local_web.rs", "skip", "security"),
        ("scripts/ci-secrets-lint.py", "skip", "security"),
        (".github/workflows/ci.yml", "skip", "security"),
        ("services/relay/wrangler.toml", "skip", "security"),
        ("Cargo.lock", "skip", "security"),
        ("crates/fence/Cargo.toml", "skip", "security"),
        ("services/web/package.json", "skip", "security"),
        ("services/web/package-lock.json", "skip", "security"),
        // Both at once: the store's login policy is the store, and auth.
        ("crates/store/src/member_login_policy.rs", "architecture", "security"),
        ("crates/core/src/claude_keys.rs", "architecture", "security"),
        ("crates/core/src/redact.rs", "architecture", "security"),
        ("crates/store/Cargo.toml", "architecture", "security"),
        // Neither: the UI, the CLI, docs, tests, reports and fixtures.
        ("services/web/src/client/glacier/screens/Plan.tsx", "skip", "skip"),
        ("crates/client/src/glacier_plan.rs", "skip", "skip"),
        ("crates/cli/src/workflow.rs", "skip", "skip"),
        ("crates/workflow/src/machine_tests.rs", "skip", "skip"),
        ("crates/daemon/src/runner_key_tests.rs", "skip", "skip"),
        ("crates/fence/tests/a_scope.rs", "skip", "skip"),
        ("services/relay/test/signal.test.ts", "skip", "skip"),
        ("services/web/test/vault.test.ts", "skip", "skip"),
        ("crates/core/fixtures/session-logs/README.md", "skip", "skip"),
        ("crates/core/captures/claude-after-a-keyboard-yes.txt", "skip", "skip"),
        ("reports/ov-1971/README.md", "skip", "skip"),
        ("services/site/public/index.html", "skip", "skip"),
    ];
    for (path, a, s) in rows {
        let paths = vec![path.to_string()];
        assert_eq!((arch.answer(&paths).0.as_str(), sec.answer(&paths).0.as_str()), (*a, *s), "{path}");
    }
    // A ticket's most careful file decides each route on its own, so one with a file of each kind takes both.
    let both = vec!["crates/workflow/src/machine.rs".to_string(), "crates/fence/src/scope.rs".into(), "docs/a.md".into()];
    assert_eq!((arch.answer(&both).0, sec.answer(&both).0), ("architecture".into(), "security".into()));
    assert_eq!((arch.answer(&[]).0, sec.answer(&[]).0), ("skip".into(), "skip".into()), "no change takes the default");
}

/// A row: the files the build changes, where the ticket ends up, and after which reviews.
struct Row { files: &'static [&'static str], at: &'static str, phase: Phase, reviews: &'static str }

#[test]
fn a_ticket_takes_the_reviews_its_paths_route_it_to_and_one_touching_both_takes_both() {
    let rows = [
        ("neither", Row { files: &["crates/cli/src/workflow.rs"], at: "join", phase: Phase::WaitingJoin, reviews: "claude:sonnet\n" }),
        ("engine", Row { files: &["crates/workflow/src/machine.rs"], at: "join", phase: Phase::WaitingJoin,
            reviews: "claude:sonnet\nclaude:architect\n" }),
        ("fence", Row { files: &["crates/fence/src/scope.rs"], at: "join", phase: Phase::WaitingJoin,
            reviews: "claude:sonnet\nclaude:security\n" }),
        ("engine and fence", Row { files: &["crates/workflow/src/machine.rs", "crates/fence/src/scope.rs"], at: "join",
            phase: Phase::WaitingJoin, reviews: "claude:sonnet\nclaude:architect\nclaude:security\n" }),
        ("one file of both", Row { files: &["crates/store/src/member_login_policy.rs"], at: "join", phase: Phase::WaitingJoin,
            reviews: "claude:sonnet\nclaude:architect\nclaude:security\n" }),
        ("UI, store and a dependency, owner-ask", Row {
            files: &["services/web/src/client/glacier/screens/Plan.tsx", "crates/store/src/landings.rs", "Cargo.lock", "services/site/public/index.html"],
            at: "approve", phase: Phase::WaitingReview, reviews: "claude:sonnet\nclaude:opus\nclaude:architect\nclaude:security\n" }),
    ];
    super::coding_tests::table(rows.map(|(name, row)| (name.to_owned(), row)), |row: Row| async move {
        let (dir, mut runtime, fake, d) = fixture().await;
        let files = row.files;
        fake.agents().before("build", step(move |agent| async move {
            for file in files {
                std::fs::create_dir_all(agent.path(file).parent().unwrap()).unwrap();
                std::fs::write(agent.path(file), "candidate").unwrap();
                agent.commit(std::path::Path::new(file), file).await;
            }
            agent.stop().await;
            Some(0)
        }));
        enqueue(&mut runtime, "w", "one", d);
        let state = settled(&mut runtime).await;
        assert_eq!(super::gate_tests::at(&state), (row.at.into(), row.phase), "{:?}", state.items["one"].failed_reason());
        assert_eq!(std::fs::read_to_string(dir.path().join("reviews")).unwrap(), row.reviews);
    });
}

/// Each brief the report shows is the one its step pins, fits a review's options, and asks for a concrete failure or
/// exploit path, or for none; each label is routed; the draft's summary names both reviews and their rules.
#[tokio::test]
async fn the_briefs_ask_for_a_concrete_path_or_none_each_label_is_routed_and_the_summary_names_both_reviews() {
    let (_dir, runtime, _fake, d) = fixture().await;
    let config = runtime.coding.as_ref().unwrap();
    for (route, label) in [("arch", "architecture"), ("arch", "skip"), ("sec", "security"), ("sec", "skip")] {
        let mut bad = d.clone();
        bad.stages.iter_mut().find(|s| s.id == route).unwrap().routes.remove(label);
        assert!(config.validate_definition(&bad).unwrap_err().to_string().contains("has no route"), "{route} {label}");
    }
    for (id, brief, path) in [("architecture", ARCHITECTURE_BRIEF, "failure path"), ("security", SECURITY_BRIEF, "exploit path")] {
        let stage = d.stages.iter().find(|s| s.id == id).unwrap();
        let options = crate::review_agent::ReviewOptions::read(&stage.operation.arguments[2]).expect("sound options");
        let prompt = options.prompt.unwrap();
        assert_eq!(prompt, brief.trim_end(), "{id}");
        assert!(prompt.contains(&format!("Send it back only for a concrete {path}"))
            && prompt.contains(&format!("with no {path}, `--passed true`"))
            && prompt.contains(&format!("\"No {path} found\""))
            && prompt.contains(&format!("one line per {path}")), "{id}: {prompt}");
        assert_eq!(stage.routes.get("rejected"), Some(&farcooler_workflow::Target::Step("build".into())), "{id}");
    }
    let bundle = crate::landing_templates::Bundle { definition: d.clone(),
        adapter: farcooler_protocol::workflow_config::AdapterConfiguration::Coding(config.clone()) };
    let summary = crate::workflow_summary::summarize("", &bundle, None, None);
    assert!(summary.contains("An agent reviews tickets routed to `architecture` at `architecture`")
        && summary.contains("An agent reviews tickets routed to `security` at `security`")
        && summary.contains("`crates/workflow/**`: `architecture`") && summary.contains("`crates/fence/**`: `security`"), "{summary}");
}

/// ov-2054, on the real runtime: gate-0 and the security review both reject one commit. The design and architecture
/// reviews its files call for still run on it, the ticket goes back once, and the one rebuild is told both findings.
/// Then gate-0 says a rebuild doesn't work at all, and that one goes back with no other review.
#[tokio::test]
async fn every_review_judges_the_commit_before_one_send_back_with_all_the_findings() {
    let (dir, mut runtime, fake, d) = fixture().await;
    fake.agents().before("build", step(|agent| async move {
        let round = agent.var("FARCOOLER_ITERATION").unwrap().to_owned();
        let prompt = std::fs::read_to_string(agent.var("TEST_LAUNCHED_PROMPT_FILE").unwrap()).unwrap();
        std::fs::write(agent.shared(&format!("told-{round}")), prompt).unwrap();
        for file in ["services/web/src/client/glacier/screens/Plan.tsx", "crates/store/src/member_login_policy.rs"] {
            std::fs::create_dir_all(agent.path(file).parent().unwrap()).unwrap();
            std::fs::write(agent.path(file), format!("round {round}")).unwrap();
            agent.commit(std::path::Path::new(file), &format!("{file} round {round}")).await;
        }
        agent.stop().await;
        Some(0)
    }));
    fake.agents().before("review", step(|agent| async move {
        let finding = match (agent.var("FARCOOLER_ITERATION").unwrap(), agent.var("FARCOOLER_WORKFLOW_MODEL").unwrap()) {
            ("0", "claude:sonnet") => ("- Bound the retry loop", false),
            ("0", "claude:security") => ("- A member can read another's policy", false),
            ("1", "claude:sonnet") => ("It doesn't build.", true),
            _ => return None,
        };
        agent.reviewed();
        let prompt = std::fs::read_to_string(agent.var("TEST_LAUNCHED_PROMPT_FILE").unwrap()).unwrap();
        assert!(prompt.contains("add `--broken true` to the rejection"), "{prompt}");
        assert!(agent.rejects(finding.0, finding.1).await, "the verdict wasn't taken");
        agent.stop().await;
        Some(0)
    }));
    enqueue(&mut runtime, "w", "one", d);
    let state = settled(&mut runtime).await;
    let item = &state.items["one"];
    assert_eq!(super::gate_tests::at(&state), ("join".into(), Phase::WaitingJoin), "{:?}", item.failed_reason());
    let all = "claude:sonnet\nclaude:opus\nclaude:architect\nclaude:security\n";
    assert_eq!(std::fs::read_to_string(dir.path().join("reviews")).unwrap(), format!("{all}claude:sonnet\n{all}"));
    assert_eq!((item.review_rounds, item.iteration), (2, 2), "one round for the two reviewers, one for the broken build");
    let told = |round: u8| std::fs::read_to_string(dir.path().join(format!("told-{round}"))).unwrap();
    assert!(told(1).contains("gate-0:\n- Bound the retry loop\n\nsecurity:\n- A member can read another's policy"), "{}", told(1));
    assert!(told(2).contains("The reason it was sent back:\n\nIt doesn't build."), "{}", told(2));
}

/// ov-2054's architecture review: gate-0 rejects a commit and leaves a new file and an edit behind, uncommitted. Every
/// other review still judges the commit, whether a route or a review comes next, and the ticket goes back once. In the
/// engine's own tree they find it as committed. A named tree may hold a person's files, so there the engine removes nothing.
#[test]
fn a_rejecting_reviewers_leftovers_stop_no_other_review() {
    const EDITED: &str = "crates/store/src/member_login_policy.rs";
    let rows = [("private, routes between", (false, true)), ("private, review after review", (false, false)),
        ("named, routes between", (true, true)), ("named, review after review", (true, false))];
    super::coding_tests::table(rows.map(|(name, row)| (name.to_owned(), row)), |(named, routes): (bool, bool)| async move {
        let (dir, mut runtime, fake, mut d) = fixture().await;
        if !routes { d.stages.retain(|s| !["ui", "arch", "sec"].contains(&s.id.as_str())); d.validate().unwrap(); }
        fake.agents().before("build", step(|agent| async move {
            let round = agent.var("FARCOOLER_ITERATION").unwrap().to_owned();
            let prompt = std::fs::read_to_string(agent.var("TEST_LAUNCHED_PROMPT_FILE").unwrap()).unwrap();
            std::fs::write(agent.shared(&format!("told-{round}")), prompt).unwrap();
            let _ = std::fs::remove_file(agent.path("stray.txt"));
            for file in ["services/web/src/client/glacier/screens/Plan.tsx", EDITED] {
                std::fs::create_dir_all(agent.path(file).parent().unwrap()).unwrap();
                std::fs::write(agent.path(file), format!("round {round}")).unwrap();
                agent.commit(std::path::Path::new(file), &format!("{file} round {round}")).await;
            }
            agent.stop().await;
            Some(0)
        }));
        fake.agents().before("review", step(|agent| async move {
            if agent.var("FARCOOLER_ITERATION") != Some("0") { return None; }
            let model = agent.var("FARCOOLER_WORKFLOW_MODEL").unwrap().to_owned();
            let prompt = std::fs::read_to_string(agent.var("TEST_LAUNCHED_PROMPT_FILE").unwrap()).unwrap();
            let saw = format!("{model} stray={} edit={} warned={}\n", agent.path("stray.txt").exists(),
                std::fs::read_to_string(agent.path(EDITED)).unwrap() == "scribble",
                prompt.contains("Another review has already asked for changes on this commit"));
            let seen = agent.shared("saw");
            std::fs::write(&seen, std::fs::read_to_string(&seen).unwrap_or_default() + &saw).unwrap();
            let finding = match model.as_str() {
                "claude:sonnet" => {
                    std::fs::write(agent.path("stray.txt"), "scratch").unwrap();
                    std::fs::write(agent.path(EDITED), "scribble").unwrap();
                    "- Bound the retry loop"
                }
                "claude:security" => "- A member can read another's policy",
                _ => return None,
            };
            agent.reviewed();
            assert!(agent.rejects(finding, false).await, "the verdict wasn't taken");
            agent.stop().await;
            Some(0)
        }));
        let workspace = if named { start_named(&mut runtime, dir.path(), d) } else { enqueue(&mut runtime, "w", "one", d); "w".into() };
        let state = settled_in(&mut runtime, &workspace).await;
        let item = &state.items["one"];
        assert_eq!(super::gate_tests::at(&state), ("join".into(), Phase::WaitingJoin), "{:?} {:?}", item.failure, item.failed_reason());
        let read = |name: &str| std::fs::read_to_string(dir.path().join(name)).unwrap();
        let all = "claude:sonnet\nclaude:opus\nclaude:architect\nclaude:security\n";
        assert_eq!(read("reviews"), format!("{all}{all}"));
        assert_eq!((item.review_rounds, item.iteration), (1, 1), "one send-back");
        assert_eq!(read("saw"), format!("claude:sonnet stray=false edit=false warned=false\n{}",
            ["claude:opus", "claude:architect", "claude:security"].map(|m| format!("{m} stray={named} edit={named} warned=true\n")).concat()));
        let told = read("told-1");
        assert!(told.contains("gate-0:\n- Bound the retry loop") && told.contains("security:\n- A member can read another's policy")
            && told.contains("stray.txt") && !told.contains("failed without an answer"), "{told}");
    });
}
