//! The seam a configured step command runs through (ov-1860). In the daemon every command is an owned process:
//! `effect_runner::owned_yielding`, with its process group, owner receipt, log socket and reaping. A test build can
//! register a scripted program for a command's executable path; that command then runs in this process instead, on
//! the same tree, environment, log, limit and cancel. Rows that test the owned process itself register nothing.
//!
//! The program is found by `argv[0]`, not held by the runtime, because a test reopens its runtime from disk
//! (`Runtime::open`) and the configuration it reads back names the same executable.
use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use crate::effect_runner::{ProcessExit, ProcessFailure};

/// One configured command to run, and what its run is bounded by.
pub(in crate::workflow_runtime) struct CommandRun<'a> {
    pub tree: &'a Path,
    pub argv: &'a [String],
    pub environment: &'a BTreeMap<String, String>,
    pub log: &'a Path,
    pub limit: Duration,
    pub cancel: tokio::sync::watch::Receiver<bool>,
    /// Where the owned process's identity is recorded, so a later run can end it.
    pub owner: Option<&'a Path>,
    /// A builder pauses while a landing gate runs (ov-1214).
    pub builder: Option<crate::yielding::BuilderRegistration<'a>>,
    /// Where it runs without the owner's sign-ins in sight (ov-2140).
    pub view: Option<&'a super::agent_view::AgentView>,
}

/// How often `bwrap` is started for one command before its failure is the step's.
const VIEW_TRIES: u32 = 4;

pub(in crate::workflow_runtime) async fn run(run: CommandRun<'_>) -> Result<ProcessExit, ProcessFailure> {
    #[cfg(test)]
    if let Some(program) = scripted::unwrapped(run.argv).first().and_then(|program| scripted::find(Path::new(program))) {
        if let Some(view) = run.view { view.started_in_process(); }
        return scripted::run(program, run).await;
    }
    let wrapped = run.view.map(|view| view.wrap_watched(run.argv));
    let begun = std::time::Instant::now();
    let mut tries = 0;
    let mut exit = loop {
        let exit = crate::effect_runner::owned_yielding(run.tree, wrapped.as_deref().unwrap_or(run.argv), run.environment, run.log,
            run.limit.saturating_sub(begun.elapsed()), run.cancel.clone(), run.owner, run.builder).await?;
        tries += 1;
        // Another program can remove a folder at the moment `bwrap` mounts it. Nothing of the command has run then, and what
        // is gone is left out the next time.
        if tries == VIEW_TRIES || exit.cancelled || exit.code == Some(0) || !run.view.is_some_and(|view| view.bwrap_failed()) { break exit; }
    };
    // The process waited for was bwrap, which exits with a code where the command was killed. Killed is no answer: a check
    // that ran out of memory hasn't rejected its candidate.
    if exit.code != Some(0) && run.view.is_some_and(|view| view.killed()) { exit.code = None; }
    Ok(exit)
}

/// A configured command that no one else needs to end later, as `effect_runner::configured` runs it: its exit code.
pub(in crate::workflow_runtime) async fn configured(tree: &Path, argv: &[String], environment: &BTreeMap<String, String>, log: &Path,
    limit: Duration, cancel: tokio::sync::watch::Receiver<bool>) -> std::io::Result<Option<i32>> {
    run(CommandRun { tree, argv, environment, log, limit, cancel, owner: None, builder: None, view: None }).await
        .map(|exit| exit.code).map_err(|failure| failure.error)
}

#[cfg(test)]
pub(in crate::workflow_runtime) mod scripted {
    //! A command run in-process. What it prints goes to the step's log; its exit code is the step's.
    use super::*;
    use std::future::Future;
    use std::path::PathBuf;
    use std::pin::Pin;
    use std::sync::{Arc, Mutex};

    pub(crate) type Exit = Pin<Box<dyn Future<Output = i32> + Send>>;
    /// A scripted command: called once per run with what the process would have been given.
    pub(crate) trait Program: Send + Sync {
        fn run(self: Arc<Self>, call: Call) -> Exit;
    }

    /// What a run is given: argv, the pinned environment, the tree it runs in. Output is kept for the log.
    #[derive(Clone)]
    pub(crate) struct Call {
        pub argv: Vec<String>,
        pub environment: BTreeMap<String, String>,
        pub tree: PathBuf,
        output: Arc<Mutex<Vec<u8>>>,
        /// What a step of this run set for the steps after it, as a script's assignment to `mode` did.
        set: Arc<Mutex<BTreeMap<String, String>>>,
    }
    impl Call {
        pub(crate) fn new(argv: Vec<String>, environment: BTreeMap<String, String>, tree: PathBuf) -> Self {
            Self { argv, environment, tree, output: Default::default(), set: Default::default() }
        }
        /// A variable of the pinned environment, as `os.environ[...]` read it, or as a step set it: None when unset.
        pub(crate) fn var(&self, key: &str) -> Option<String> {
            self.set.lock().unwrap().get(key).or_else(|| self.environment.get(key)).cloned()
        }
        /// Sets `key` for the rest of this run only. Tools it starts still get the pinned environment.
        pub(crate) fn set_var(&self, key: &str, value: &str) { self.set.lock().unwrap().insert(key.into(), value.into()); }
        pub(crate) fn path(&self, relative: impl AsRef<Path>) -> PathBuf { self.tree.join(relative) }
        pub(crate) fn write(&self, bytes: &[u8]) { self.output.lock().unwrap().extend_from_slice(bytes); }
        pub(crate) fn print(&self, line: &str) { self.write(line.as_bytes()); self.write(b"\n"); }
        pub(crate) fn output(&self) -> Vec<u8> { self.output.lock().unwrap().clone() }
        /// Runs a tool in the tree with only the pinned environment, as the process's children ran; its output
        /// goes to the log. Ok(code), or the error that kept it from starting.
        pub(crate) async fn tool(&self, program: &str, args: &[&str]) -> std::io::Result<Option<i32>> {
            let out = self.tool_output(program, args).await?;
            self.write(&out.stdout);
            self.write(&out.stderr);
            Ok(out.status.code())
        }
        /// As `tool`, keeping its output for the caller.
        pub(crate) async fn tool_output(&self, program: &str, args: &[&str]) -> std::io::Result<std::process::Output> {
            self.tool_with(program, args, &[]).await
        }
        /// As `tool_output`, with `extra` set over the pinned environment.
        pub(crate) async fn tool_with(&self, program: &str, args: &[&str], extra: &[(&str, &Path)]) -> std::io::Result<std::process::Output> {
            tokio::process::Command::new(program).args(args).current_dir(&self.tree)
                .env_clear().envs(&self.environment).envs(extra.iter().copied()).stdin(std::process::Stdio::null()).output().await
        }
        /// `subprocess.check_call` of git: Err(1) when it fails, as the uncaught error did.
        pub(crate) async fn git(&self, args: &[&str]) -> Result<(), i32> {
            match self.tool("/usr/bin/git", args).await {
                Ok(Some(0)) => Ok(()),
                other => { self.print(&format!("git {args:?} failed: {other:?}")); Err(1) }
            }
        }
    }

    static PROGRAMS: Mutex<BTreeMap<PathBuf, Arc<dyn Program>>> = Mutex::new(BTreeMap::new());

    /// From now on, a configured command whose executable is `executable` runs `program` in-process. The file has to
    /// exist and be executable to pass validation; `stand_in` writes one that fails loudly if it is ever run.
    pub(crate) fn register(executable: &Path, program: Arc<dyn Program>) {
        PROGRAMS.lock().unwrap().insert(executable.to_owned(), program);
    }
    pub(crate) fn stand_in(executable: &Path) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(executable, "#!/bin/sh\necho 'a scripted command ran as a process' >&2\nexit 97\n").unwrap();
        std::fs::set_permissions(executable, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    /// The command under a managed build's `/usr/bin/nice -n N` (`coding_execute`): niceness is the process's, so a
    /// scripted command is looked up, and called, by what nice would have run.
    pub(super) fn unwrapped(argv: &[String]) -> &[String] {
        match argv {
            [nice, n, _, rest @ ..] if nice == "/usr/bin/nice" && n == "-n" => rest,
            _ => argv,
        }
    }
    pub(super) fn find(executable: &Path) -> Option<Arc<dyn Program>> {
        PROGRAMS.lock().unwrap().get(executable).cloned()
    }

    /// Runs the program to its exit, the limit or a cancel, as `owned_yielding` answers each: an exit code, a
    /// TimedOut failure that is safe to retry, or a cancelled exit with no code. The log is the program's output.
    pub(super) async fn run(program: Arc<dyn Program>, run: CommandRun<'_>) -> Result<ProcessExit, ProcessFailure> {
        let call = Call::new(unwrapped(run.argv).to_vec(), run.environment.clone(), run.tree.to_owned());
        let _presence = super::super::execution::in_process();
        let mut cancel = run.cancel;
        let cancelled = async move {
            loop {
                if *cancel.borrow_and_update() { return; }
                if cancel.changed().await.is_err() { return std::future::pending().await; }
            }
        };
        // A failed assertion in a test's step ends the run as a process's uncaught error did, with its message in the
        // log, rather than taking down the task that awaits it.
        let ran = {
            use futures_util::FutureExt;
            let call = call.clone();
            std::panic::AssertUnwindSafe(program.run(call.clone())).catch_unwind().map(move |ran| ran.unwrap_or_else(|panic| {
                let message = panic.downcast_ref::<String>().cloned()
                    .or_else(|| panic.downcast_ref::<&str>().map(|m| (*m).to_owned())).unwrap_or_default();
                call.print(&format!("panicked: {message}"));
                101
            }))
        };
        let exit = tokio::select! {
            code = ran => Ok(ProcessExit { code: Some(code), cancelled: false }),
            () = cancelled => Ok(ProcessExit { code: None, cancelled: true }),
            () = tokio::time::sleep(run.limit) => Err(ProcessFailure { error: std::io::Error::new(std::io::ErrorKind::TimedOut,
                "process deadline exceeded"), retry_safe: true, started: true, timed_out: true, code: None }),
        };
        if let Err(error) = crate::effect_runner::save_tail(run.log, &call.output()) {
            return Err(ProcessFailure { error, retry_safe: false, started: true, timed_out: false, code: None });
        }
        exit
    }
}

#[cfg(test)]
mod tests {
    //! The scripted half's own answers, where it stands in for a process: a step that panics, overruns its limit, fails
    //! a git call, or has nowhere to write its log.
    use super::scripted::{Call, Exit, Program};
    use super::*;
    use std::sync::Arc;

    struct Step(fn(Call) -> Exit);
    impl Program for Step {
        fn run(self: Arc<Self>, call: Call) -> Exit { (self.0)(call) }
    }

    async fn run_step(tree: &Path, log: &Path, limit: Duration, step: fn(Call) -> Exit) -> Result<ProcessExit, ProcessFailure> {
        let (_cancel, cancel) = tokio::sync::watch::channel(false);
        let argv = vec!["/scripted/step".to_owned()];
        let environment = BTreeMap::new();
        scripted::run(Arc::new(Step(step)), CommandRun { tree, argv: &argv, environment: &environment, log, limit, cancel,
            owner: None, builder: None, view: None }).await
    }

    #[tokio::test]
    async fn a_step_that_panics_exits_101_with_its_message_in_the_log() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("log");
        let exit = run_step(dir.path(), &log, Duration::from_secs(30), |call| Box::pin(async move {
            call.print("before");
            panic!("the step's assertion {}", "failed")
        })).await.unwrap();
        assert_eq!((exit.code, exit.cancelled), (Some(101), false));
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "before\npanicked: the step's assertion failed\n");

        // A panic with a literal message, not a formatted one, is a &str payload.
        let exit = run_step(dir.path(), &log, Duration::from_secs(30), |_| Box::pin(async { panic!("plain") })).await.unwrap();
        assert_eq!(exit.code, Some(101));
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "panicked: plain\n");
    }

    #[tokio::test]
    async fn a_step_past_its_limit_is_a_retry_safe_timeout_and_keeps_its_output() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("log");
        let failure = run_step(dir.path(), &log, Duration::from_millis(50), |call| Box::pin(async move {
            call.print("started");
            std::future::pending::<i32>().await
        })).await.unwrap_err();
        assert_eq!(failure.error.kind(), std::io::ErrorKind::TimedOut);
        assert!(failure.retry_safe && failure.started && failure.timed_out && failure.code.is_none());
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "started\n");
    }

    #[tokio::test]
    async fn a_failed_git_call_is_exit_1_and_says_so_in_the_log() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("log");
        let exit = run_step(dir.path(), &log, Duration::from_secs(30), |call| Box::pin(async move {
            match call.git(&["rev-parse", "--verify", "no-such-ref"]).await { Ok(()) => 0, Err(code) => code }
        })).await.unwrap();
        assert_eq!(exit.code, Some(1));
        let text = std::fs::read_to_string(&log).unwrap();
        assert!(text.contains(r#"git ["rev-parse", "--verify", "no-such-ref"] failed: Ok(Some("#), "{text}");
    }

    #[tokio::test]
    async fn a_log_it_cannot_write_is_a_failure_that_is_not_retry_safe() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("missing").join("log");
        let failure = run_step(dir.path(), &log, Duration::from_secs(30), |_| Box::pin(async { 0 })).await.unwrap_err();
        assert_eq!(failure.error.kind(), std::io::ErrorKind::NotFound);
        assert!(!failure.retry_safe && failure.started && !failure.timed_out);
    }
}
