//! The coding workflow's fixture, shared by the engine's tests (`coding_tests.rs`) and the over-socket tests
//! (`workflow_service_over_socket.rs`). Each includes it, and has the config types in scope.
use super::{CodingCi, CodingCommand, CodingConfig, CodingHarness, CodingReviewer};
use std::path::Path;

/// The scripted stages, chosen by `MODE`.
pub const ADAPTER_PY: &str = include_str!("coding_adapter.py");

/// A configuration on `repository` at `base`, its stages run by `argv(stage)`. A build writes `dir/started` in
/// the modes that stop part way.
pub fn coding_config(dir: &Path, repository: &Path, base: String, mode: &str, review: bool,
    argv: &dyn Fn(&str) -> Vec<String>) -> CodingConfig {
    let command = |stage: &str| CodingCommand { argv: argv(stage),
        environment: [("PATH", "/usr/bin:/bin"), ("MODE", mode), ("GIT_AUTHOR_NAME", "Test"),
            ("GIT_AUTHOR_EMAIL", "test@localhost"), ("GIT_COMMITTER_NAME", "Test"), ("GIT_COMMITTER_EMAIL", "test@localhost")]
            .into_iter().map(|(k,v)| (k.into(), v.into())).collect(), timeout_ms: 5000 };
    let mut build = command("build");
    build.environment.insert("STARTED".into(), dir.join("started").to_string_lossy().into_owned());
    CodingConfig { dependency_seed: None, security_reviews: vec![], repository: repository.canonicalize().unwrap(), base,
        landing_ref: "refs/heads/workflow-target".into(), landing: None, pull_request: None, harness: CodingHarness::Command(build),
        checks: vec![command("check"), command("check")],
        reviewer: review.then(|| CodingReviewer { identity: "reviewer".into(), command: command("review") }),
        ci: CodingCi { repository: "offline/repository".into(), workflow: "configured-check".into(),
            event: "push".into(), command: command("ci"), unrun: None } }
}
