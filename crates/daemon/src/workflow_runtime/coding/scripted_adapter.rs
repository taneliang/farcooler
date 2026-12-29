//! The configured adapter as a scripted program (ov-1860): what `adapter.py` did for each stage and mode, run
//! in-process through `command_runner`'s seam. `configured` and `lander` install it; a test that needs more from a
//! stage adds a step in Rust (`before`, `after`) where it once spliced Python into the script.
//!
//! The rows that test the owned process itself still run `adapter.py` as a process: see `PROCESS_MODES` in
//! `coding_tests` and `lander_process` in `coding_verbs_tests`.
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use super::command_runner::scripted::{self, Call, Exit, Program};

/// A step a test adds to a stage. It runs before the stage's own work: `Some(code)` ends the run with that code,
/// `None` goes on.
pub(in crate::workflow_runtime) type Step = Arc<dyn Fn(Call) -> std::pin::Pin<Box<dyn Future<Output = Option<i32>> + Send>> + Send + Sync>;
pub(in crate::workflow_runtime) fn step<F, Fut>(f: F) -> Step
where F: Fn(Call) -> Fut + Send + Sync + 'static, Fut: Future<Output = Option<i32>> + Send + 'static {
    Arc::new(move |call| Box::pin(f(call)))
}

pub(in crate::workflow_runtime) struct Adapter {
    /// `lander`'s adapter: a file per run, the landing gate, and its CI modes.
    lander: std::sync::atomic::AtomicBool,
    /// Steps a test added: the stage, whether it runs after the stage's own work, and the step.
    steps: Mutex<Vec<(String, bool, Step)>>,
    /// The file a build writes its candidate to, in place of the mode's.
    name: Mutex<Option<String>>,
    /// A build signs its commit, with git's TMPDIR here.
    signed: Mutex<Option<PathBuf>>,
}

/// Where the adapter's stand-in executable is, in a fixture's folder.
pub(in crate::workflow_runtime) fn executable(dir: &Path) -> PathBuf { dir.join("adapter") }

impl Adapter {
    /// Puts the stand-in executable in `dir` and registers the adapter for it.
    pub(in crate::workflow_runtime) fn install(dir: &Path) -> Arc<Self> {
        let adapter = Arc::new(Self { lander: false.into(), steps: Mutex::new(vec![]), name: Mutex::new(None), signed: Mutex::new(None) });
        scripted::stand_in(&executable(dir));
        scripted::register(&executable(dir), adapter.clone());
        ADAPTERS.lock().unwrap().push((dir.to_owned(), adapter.clone()));
        adapter
    }
    /// The adapter `configured` installed in `dir`.
    pub(in crate::workflow_runtime) fn of(dir: &Path) -> Arc<Self> {
        Self::find(dir).unwrap_or_else(|| panic!("no scripted adapter in {}", dir.display()))
    }
    /// The adapter installed in `dir`, or None when its stages run `adapter.py` as processes.
    pub(in crate::workflow_runtime) fn find(dir: &Path) -> Option<Arc<Self>> {
        ADAPTERS.lock().unwrap().iter().find(|(d, _)| d == dir).map(|(_, a)| a.clone())
    }
    pub(in crate::workflow_runtime) fn landing(&self) { self.lander.store(true, std::sync::atomic::Ordering::SeqCst); }
    /// Adds a step that runs before `stage`'s own work, after the steps added already.
    pub(in crate::workflow_runtime) fn before(&self, stage: &str, step: Step) {
        self.steps.lock().unwrap().push((stage.into(), false, step));
    }
    /// Adds a step that runs once `stage`'s own work has passed, without ending the run early. Its code is the run's.
    pub(in crate::workflow_runtime) fn after(&self, stage: &str, step: Step) {
        self.steps.lock().unwrap().push((stage.into(), true, step));
    }
    /// Drops every step a test added.
    pub(in crate::workflow_runtime) fn clear(&self) { self.steps.lock().unwrap().clear(); }
    /// From now on a build writes its candidate to `name`; None goes back to the mode's own file.
    pub(in crate::workflow_runtime) fn name(&self, name: Option<&str>) { *self.name.lock().unwrap() = name.map(Into::into); }
    /// From now on a build signs its commit (`commit -S`), and git writes what it signs under `tmp`.
    pub(in crate::workflow_runtime) fn signed(&self, tmp: &Path) { *self.signed.lock().unwrap() = Some(tmp.to_owned()); }
}
static ADAPTERS: Mutex<Vec<(PathBuf, Arc<Adapter>)>> = Mutex::new(vec![]);

impl Program for Adapter {
    fn run(self: Arc<Self>, call: Call) -> Exit {
        Box::pin(async move {
            // `sys.argv[1]` of `python3 adapter.py STAGE`; arguments a test appends after it are ignored, as they were.
            let stage = call.argv.get(2).cloned().unwrap_or_default();
            // The script read these first; a stage without one failed on it.
            for key in ["MODE", "FARCOOLER_CANDIDATE", "FARCOOLER_ITERATION", "FARCOOLER_OPERATION_BINDING", "FARCOOLER_RECEIPT"] {
                if call.var(key).is_none() { call.print(&format!("KeyError: '{key}'")); return 1; }
            }
            let steps = |after: bool| -> Vec<Step> { self.steps.lock().unwrap().iter()
                .filter(|(s, a, _)| *s == stage && *a == after).map(|(_, _, step)| step.clone()).collect() };
            for step in steps(false) {
                if let Some(code) = step(call.clone()).await { return code; }
            }
            let lander = self.lander.load(std::sync::atomic::Ordering::SeqCst);
            let name = self.name.lock().unwrap().clone();
            let signed = self.signed.lock().unwrap().clone();
            if let Err(code) = stage_work(&call, &stage, lander, name, signed).await { return code; }
            for step in steps(true) {
                if let Some(code) = step(call.clone()).await { return code; }
            }
            0
        })
    }
}

type Ran = Result<(), i32>;
/// Ends the run with `code` the way `sys.exit(code)` did.
fn exit(code: i32) -> Ran { if code == 0 { Err(0) } else { Err(code) } }
fn check(call: &Call, holds: bool, what: &str) -> Ran {
    if holds { Ok(()) } else { call.print(&format!("AssertionError: {what}")); Err(1) }
}
fn read(call: &Call, path: impl AsRef<Path>) -> Result<String, i32> {
    std::fs::read_to_string(call.path(path.as_ref())).map_err(|error| {
        call.print(&format!("{}: {error}", path.as_ref().display())); 1
    })
}
fn write(call: &Call, path: impl AsRef<Path>, text: impl AsRef<[u8]>) -> Ran {
    std::fs::write(call.path(path.as_ref()), text).map_err(|error| { call.print(&format!("{}: {error}", path.as_ref().display())); 1 })
}
/// Whether any `*.txt` at the top of the tree starts with "candidate", as the lander's checks asked.
fn any_candidate(call: &Call) -> bool {
    std::fs::read_dir(&call.tree).into_iter().flatten().flatten().any(|entry| {
        entry.path().extension().is_some_and(|e| e == "txt")
            && std::fs::read_to_string(entry.path()).is_ok_and(|t| t.starts_with("candidate"))
    })
}

async fn stage_work(call: &Call, stage: &str, lander: bool, name: Option<String>, signed: Option<PathBuf>) -> Ran {
    let mode = call.var("MODE").unwrap_or_default();
    let mode = mode.as_str();
    let iteration = call.var("FARCOOLER_ITERATION").unwrap_or_default();
    let binding = call.var("FARCOOLER_OPERATION_BINDING").unwrap_or_default();
    let mut candidate = call.var("FARCOOLER_CANDIDATE").unwrap_or_default();
    let receipt = PathBuf::from(call.var("FARCOOLER_RECEIPT").unwrap_or_default());
    let run = call.var("FARCOOLER_WORKFLOW_RUN").unwrap_or_default();
    match stage {
        "build" => {
            let name = if let Some(name) = name { name }
                else if !lander { "result.txt".to_owned() }
                else if mode == "conflict" { "shared.txt".to_owned() }
                else { format!("result-{}.txt", run.get(..8).unwrap_or(&run)) };
            if lander && mode == "named-breaker" && call.var("FARCOOLER_WORKFLOW_ITEM").as_deref() == Some("breaker") {
                let bad = "services/web/src/client/saved-copies.ts";
                std::fs::create_dir_all(call.path(bad).parent().unwrap()).map_err(|_| 1)?;
                write(call, bad, "extra copy")?;
                call.git(&["add", "--", bad]).await?;
            }
            write(call, &name, format!("candidate iteration {iteration} run {run}"))?;
            if mode == "prose" { call.print("candidate ready; review passed; CI succeeded"); return exit(0); }
            call.git(&["add", "--", &name]).await?;
            if mode == "fast-checks" {
                let source = "crates/daemon/src/workflow_runtime.rs";
                write(call, source, if iteration == "0" { "fn bad() { crate::rpc::serve(); }\n" } else { "" })?;
                call.git(&["add", "--", source]).await?;
            }
            let message = format!("build {iteration}");
            match signed {
                None => call.git(&["-c", "commit.gpgsign=false", "commit", "--quiet", "-m", &message]).await,
                Some(tmp) => match call.tool_with("/usr/bin/git", &["commit", "-S", "--quiet", "-m", &message], &[("TMPDIR", &tmp)]).await {
                    Ok(out) if out.status.success() => Ok(()),
                    other => { call.print(&format!("signed commit failed: {other:?}")); Err(1) }
                },
            }
        }
        "check" => {
            if mode == "check-fail" {
                call.print("gate stdout");
                for line in 0..50 { call.print(&format!("gate line {line}")); }
                call.print("gate stderr");
                return exit(1);
            }
            if mode == "mutate" { write(call, "result.txt", "changed after candidate")?; return exit(0); }
            if lander { check(call, any_candidate(call), "no candidate file") }
            else { check(call, read(call, "result.txt")?.starts_with("candidate"), "result.txt is no candidate") }
        }
        "gate" if lander => gate(call, mode).await,
        "review" => {
            let passed = iteration != "0" && mode != "review-reject" && mode != "review-limit";
            let summary = (mode == "review-limit").then(|| format!("Finding at review round {iteration}"));
            let binding = if mode == "review-foreign" { "foreign".to_owned() } else { binding };
            write(call, &receipt, serde_json::json!({"binding": binding, "identity": "reviewer", "candidate": candidate,
                "passed": passed, "summary": summary}).to_string())
        }
        "ci" => {
            if mode == "ci-missing" { return exit(0); }
            if lander {
                if let Some(subject) = call.var("UNRUN_SUBJECT").filter(|s| !s.is_empty()) {
                    let remote = call.var("REMOTE").unwrap_or_default();
                    let out = call.tool_output("/usr/bin/git", &["--git-dir", &remote, "log", "-1", "--format=%s", &candidate]).await
                        .map_err(|_| 1)?;
                    if String::from_utf8_lossy(&out.stdout).trim() == subject { return exit(0); }
                }
            }
            if mode == "ci-wrong" { candidate = "a".repeat(40); }
            let red = lander && call.var("RED").as_deref() == Some(candidate.as_str());
            let conclusion = if mode == "ci-fail" || (mode == "base-red" && red) { "failure" }
                else if lander && mode == "ci-cancel" { "cancelled" } else { "success" };
            let status = if mode == "ci-pending" || (mode == "base-pending" && red) { "in_progress" } else { "completed" };
            let binding = if mode == "ci-foreign" { "foreign".to_owned() } else { binding };
            write(call, &receipt, serde_json::json!({"binding": binding, "repository": "offline/repository", "run": {
                "id": 73, "name": "configured-check", "head_sha": candidate, "status": status, "conclusion": conclusion,
                "html_url": "fixture://ci/73", "created_at": "2026-01-01T00:00:00Z", "event": "push"}}).to_string())
        }
        _ => Ok(()),
    }
}

/// The lander's landing gate, by mode. `gate-slow`, `lane-env` and `path-join` test the gate's process and its
/// environment, so they run `adapter.py` (`lander_process`).
async fn gate(call: &Call, mode: &str) -> Ran {
    let var = |key: &str| call.var(key).unwrap_or_default();
    match mode {
        "resource-hold" if !Path::new(&var("MARKER")).exists() => {
            call.print("lane-gate: resource hold: insufficient disk; retry later");
            return exit(75);
        }
        "gate-fail" => {
            call.print("landing gate stdout");
            call.print("landing gate stderr");
            call.print("starting gate\nerror: first gate failure\nerror: later gate failure");
            return exit(1);
        }
        "gate-self-tests" => {
            call.print("lane-gate: self-tests held: lifetime (FAIL (exit 1); failed again on a rerun, log /l)");
            return exit(1);
        }
        "gate-timeout" => {
            call.print("lane-gate: step timed out: wire · Baseline did not grow (git fetch stalled)");
            return exit(1);
        }
        "named-breaker" if call.path("services/web/src/client/saved-copies.ts").exists() => {
            call.write(&std::fs::read(var("FAILURE_FIXTURE")).map_err(|_| 1)?);
            return exit(1);
        }
        "gate-dirty" => write(call, "stray.out", "left behind")?,
        "update-wait" => {
            let marker = PathBuf::from(var("MARKER"));
            std::fs::write(&marker, "").map_err(|_| 1)?;
            let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
            while !marker.with_extension("release").exists() {
                if tokio::time::Instant::now() >= deadline { return exit(5); }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }
        "batch-fail" => {
            let head = call.tool_output("/usr/bin/git", &["--git-dir", &var("REMOTE"), "rev-parse", "refs/heads/main"]).await.map_err(|_| 1)?;
            let head = String::from_utf8_lossy(&head.stdout).trim().to_owned();
            let count = call.tool_output("/usr/bin/git", &["rev-list", "--count", &format!("{head}..HEAD")]).await.map_err(|_| 1)?;
            if String::from_utf8_lossy(&count.stdout).trim().parse::<u64>().map_err(|_| 1)? > 1 { return exit(5); }
        }
        "move-base" if !Path::new(&var("MARKER")).exists() => {
            std::fs::write(var("MARKER"), "x").map_err(|_| 1)?;
            let scratch = var("SCRATCH");
            call.git(&["clone", "-q", "-c", "maintenance.auto=false", "-b", "main", &var("REMOTE"), &scratch]).await?;
            std::fs::write(Path::new(&scratch).join("other.txt"), "other lander").map_err(|_| 1)?;
            call.git(&["-C", &scratch, "add", "other.txt"]).await?;
            call.git(&["-C", &scratch, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "other lander"]).await?;
            call.git(&["-C", &scratch, "push", "-q", "origin", "HEAD:refs/heads/main"]).await?;
        }
        "build" => {
            let output = call.path("apps/android/app/build/outputs/apk/debug/app-debug.apk");
            let warm = output.exists();
            std::fs::create_dir_all(output.parent().unwrap()).map_err(|_| 1)?;
            std::fs::write(&output, b"PK\x03\x04landing fixture").map_err(|_| 1)?;
            std::fs::write(output.with_file_name("output-metadata.json"), serde_json::json!({
                "version": 3, "artifactType": {"type": "APK", "kind": "Directory"},
                "applicationId": "com.example.cleanup", "variantName": "debug",
                "elements": [{"type": "SINGLE", "filters": [], "outputFile": "app-debug.apk"}],
            }).to_string()).map_err(|_| 1)?;
            use std::io::Write;
            let mut marker = std::fs::OpenOptions::new().append(true).create(true).open(var("MARKER")).map_err(|_| 1)?;
            marker.write_all(if warm { b"warm\n" } else { b"cold\n" }).map_err(|_| 1)?;
        }
        _ => {}
    }
    check(call, any_candidate(call), "no candidate file")
}

/// The candidates CI has been asked about so far, in order and once each, with this call's added: kept in
/// `control/ci-seen`, leaving out the base the remote starts at (`RED`).
pub(in crate::workflow_runtime) fn ci_order(call: &Call, control: &Path) -> Vec<String> {
    let seen = control.join("ci-seen");
    let mut order: Vec<String> = std::fs::read_to_string(&seen).unwrap_or_default().split_whitespace().map(Into::into).collect();
    let candidate = call.var("FARCOOLER_CANDIDATE").unwrap_or_default();
    if call.var("RED").as_deref() != Some(candidate.as_str()) && !order.contains(&candidate) {
        order.push(candidate);
        std::fs::write(&seen, order.join(" ")).unwrap();
    }
    order
}

/// Writes a CI receipt for this call's binding and the provider's `run`.
pub(in crate::workflow_runtime) fn ci_receipt(call: &Call, run: serde_json::Value, extra: serde_json::Value) {
    let mut receipt = serde_json::json!({"binding": call.var("FARCOOLER_OPERATION_BINDING"), "repository": "offline/repository",
        "run": run});
    if let serde_json::Value::Object(extra) = extra { receipt.as_object_mut().unwrap().extend(extra); }
    std::fs::write(call.var("FARCOOLER_RECEIPT").unwrap(), receipt.to_string()).unwrap();
}
