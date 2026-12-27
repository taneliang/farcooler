//! ov-2158: the `sec` route as reports/ov-2158/guard-routes.py publishes it. The Dec 24 security review (E-3) found the
//! engine's guards, the landing and install scripts and the app's signing code skipped.
use farcooler_daemon_contracts::path_routes::PathRules;

const BUNDLE: &str = include_str!("../../../../../reports/ov-2158/workflow-main.json");
const BEFORE: &str = include_str!("../../../../../reports/ov-2087/workflow-main.json");

/// Each path of reports/ov-1953/evidence/reviewer-view/routing.txt.
const FOUND: &[&str] = &[
    ".cargo/config.toml",
    "crates/client/src/session/step_up.rs",
    "crates/daemon/src/git_guard.rs",
    "crates/daemon/src/git_sandbox.rs",
    "crates/daemon/src/step_up.rs",
    "crates/daemon/src/workflow_drafts.rs",
    "crates/daemon/src/workflow_runtime/coding/agent_github.rs",
    "crates/daemon/src/workflow_runtime/coding/review_shell.rs",
    "crates/daemon/src/workflow_runtime/coding/verdict_key.rs",
    "crates/store/src/step_up.rs",
    "deny.toml",
    "scripts/ci-install-tmux.sh",
    "scripts/ci-secrets-lint.py",
    "scripts/install-git-hooks.sh",
    "scripts/install-linux-runner.sh",
    "scripts/install-mac-runner.sh",
    "scripts/landing-gate",
    "scripts/landing_policy.py",
    "scripts/lane-gate.py",
    "scripts/mac-runner-public-keys.txt",
    "services/native/local/protocol.mjs",
    "services/native/local/publish.mjs",
    "services/native/local/server.mjs",
    "services/native/local/sign.mjs",
    "services/native/local/signing.mjs",
    "services/native/local/upload.mjs",
    "services/native/scripts/testflight-sign.sh",
    "services/native/scripts/testflight.mjs",
    "services/updates/src/index.mjs",
];

/// The rules a bundle's `sec` step pins. `read` refuses more than `MAX_RULES`.
fn sec(bundle: &str) -> PathRules {
    let bundle: serde_json::Value = serde_json::from_str(bundle).unwrap();
    let stage = bundle["definition"]["stages"].as_array().unwrap().iter().find(|s| s["id"] == "sec").unwrap();
    PathRules::read(stage["operation"]["arguments"][1].as_str().unwrap()).expect("sound rules")
}

fn answer(rules: &PathRules, path: &str) -> String { rules.answer(&[path.to_owned()]).0 }

#[test]
fn every_path_the_security_review_found_skipped_goes_to_security_by_a_rule_before_the_test_skips() {
    let mut rules = sec(BUNDLE);
    for path in FOUND { assert_eq!(answer(&rules, path), "security", "{path}"); }
    let tests = rules.rules.iter().position(|(glob, _)| glob == "**/*_tests.rs").expect("the test skips");
    // `verdict_key.rs` went to security already, by the key rule, which stays after the skips.
    rules.rules.truncate(tests);
    for path in FOUND.iter().filter(|p| !p.ends_with("/verdict_key.rs")) { assert_eq!(answer(&rules, path), "security", "{path}"); }
}

/// The merged rules widen: what the list before sent to security still goes, and tests elsewhere are still skipped.
#[test]
fn merging_rules_takes_nothing_from_the_security_review() {
    let (before, after) = (sec(BEFORE), sec(BUNDLE));
    let paths = [
        "Cargo.lock", "services/web/package.json", "crates/fence/src/scope.rs", "crates/ceremony/src/lib.rs",
        "services/relay/src/auth-limit.ts", "services/common/session.ts", "crates/web/src/a/b.rs",
        "crates/daemon/src/enrollment/nested/grant.rs", "crates/daemon/src/rpc/enroll.rs", "crates/core/src/claude_keys.rs",
        "services/web/src/client/passkey-ask.ts", "services/web/src/client/session-key.ts",
        "crates/daemon/src/claude_sign_in.rs", "services/web/src/client/sign-out.ts", "services/web/src/headers.ts",
        "crates/cli/src/local_web.rs", "services/relay/wrangler.toml", "crates/daemon/src/rpc/login.rs",
        "crates/daemon/src/person_access.rs", "crates/daemon/src/rpc/scope.rs", "crates/daemon/src/grant.rs",
        "crates/ceremony/src/seal.rs", "crates/client/src/ssh.rs", "services/web/src/client/vault.ts",
        "scripts/ci-secrets-lint.py", "crates/core/src/redact.rs", ".github/workflows/ci.yml",
    ];
    for path in paths {
        assert_eq!((answer(&before, path).as_str(), answer(&after, path).as_str()), ("security", "security"), "{path}");
    }
    for path in ["crates/workflow/src/machine.rs", "crates/fence/tests/a_scope.rs", "crates/daemon/src/runner_key_tests.rs",
        "services/web/test/vault.test.ts", "services/web/src/client/glacier/screens/Plan.tsx", "reports/ov-2158/guard-routes.py"] {
        assert_eq!(answer(&after, path), "skip", "{path}");
    }
}
