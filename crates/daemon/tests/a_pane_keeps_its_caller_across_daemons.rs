//! ov-1682: a pane made under one daemon is still a known caller to the next.
//! A runner move stops the app's runner and starts the standalone one on the
//! same runtime directory and tmux server, and a plain restart does the same:
//! the orchestrator's pane, made by the first, must be able to run a workflow
//! command against the second as soon as it answers, as the orchestrator's own
//! `farcooler workflow get` would. A command that pane left behind, detached
//! from it (`(cmd &)`, as `nohup … &` does), is still refused.
//!
//! "Admitted" alone can't tell the pane was recognized: a caller in a pane the
//! daemon doesn't know reads as a person, by its terminal, and a person may
//! read any workspace. So the pane also asks about a workspace that isn't its
//! own, which only a caller seated as the orchestrator is refused.
//!
//! Its own binary because of the stand-in, which the daemon reads once per
//! process (`an_orchestrator_starts_from_its_home.rs`). The stand-in is the
//! orchestrator's "agent": it waits for an ask file and runs this binary again
//! (`pane_entry`) as its child, or detached from itself, so every request comes
//! from inside the pane over the real socket.
mod common;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use farcooler_protocol::v1::{self as pb, request, result};
use farcooler_transport::Client;
use tokio::process::Command;

const WORKSPACE: &str = "FARCOOLER_TEST_OV1682_WORKSPACE";
const ANSWER: &str = "FARCOOLER_TEST_OV1682_ANSWER";

/// One `workflow get` over the real socket from wherever this runs, and the
/// reply written to `ANSWER`.
#[test]
fn pane_entry() {
    let Ok(workspace) = std::env::var(WORKSPACE) else { return };
    let socket = PathBuf::from(std::env::var_os("FARCOOLER_HOME").unwrap()).join("farcoolerd.sock");
    let answer = PathBuf::from(std::env::var_os(ANSWER).unwrap());
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let reply = runtime.block_on(async {
        let mut client = Client::connect(&socket, "orchestrator", "0").await.map_err(|e| format!("{e:?}"))?;
        client.call(workflow_get(workspace.parse().unwrap())).await.map(|r| format!("{r:?}")).map_err(|e| format!("{e}"))
    });
    std::fs::write(answer.with_extension("tmp"), match &reply { Ok(text) => format!("ok {text}"), Err(text) => format!("err {text}") }).unwrap();
    std::fs::rename(answer.with_extension("tmp"), answer).unwrap();
    std::process::exit(0);
}

/// `farcooler workflow get <workspace>`, as the CLI sends it.
fn workflow_get(workspace: uuid::Uuid) -> pb::Request {
    let action = farcooler_protocol::workflow_commands::Action::Get;
    let mut req = farcooler_transport::request(action.method());
    req.target_resource_id = Some(bytes::Bytes::copy_from_slice(workspace.as_bytes()));
    req.payload = Some(request::Payload::WorkflowCommand(pb::WorkflowCommand { schema: 1, json: serde_json::to_string(&action).unwrap() }));
    req.required_capabilities.push(farcooler_protocol::capability::WORKFLOW_COMMANDS.into());
    req.accepts.push("workflow_summary_v1".into());
    req
}

/// A scratch runner under a short, plain path (the stand-in's path must be
/// letters, digits and `/._-`), with one registered repository.
/// `other` is another repository's workspace, which the orchestrator doesn't lead.
struct Runner { _dir: tempfile::TempDir, home: PathBuf, tmux: PathBuf, claude: PathBuf, talk: PathBuf, stand_in: PathBuf, workspace: uuid::Uuid, other: uuid::Uuid }
impl Runner {
    async fn new() -> Self {
        // In /tmp: tmux's socket, under `TMUX_TMPDIR`, must fit a socket path.
        let dir = tempfile::Builder::new().prefix("fc1682").tempdir_in("/tmp").unwrap();
        let (home, tmux, claude, talk) = (dir.path().join("h"), dir.path().join("t"), dir.path().join("c"), dir.path().join("k"));
        for path in [&tmux, &claude, &talk] { std::fs::create_dir(path).unwrap(); }
        let (repo, other) = (dir.path().join("r").join("demo"), dir.path().join("r").join("other"));
        for repo in [&repo, &other] {
            std::fs::create_dir_all(repo).unwrap();
            for args in [vec!["init", "-q", "."], vec!["config", "user.email", "t@example.com"], vec!["config", "user.name", "t"],
                vec!["config", "commit.gpgsign", "false"], vec!["commit", "-q", "--allow-empty", "-m", "base"]] {
                assert!(std::process::Command::new("git").args(&args).current_dir(repo).status().unwrap().success());
            }
        }
        farcooler_daemon::service::stub_agents_in_this_process();
        let service = farcooler_daemon::service::Service::open_in(home.clone()).await.expect("service");
        service.add_root(repo.parent().unwrap()).await.expect("root");
        let repository = service.register_repository(&repo).await.expect("registered").id;
        let workspace = service.store.ensure_main_workspace(repository).unwrap().id;
        let other = service.store.ensure_main_workspace(service.register_repository(&other).await.expect("registered").id).unwrap().id;
        drop(service);
        let stand_in = dir.path().join("agent");
        let exe = std::env::current_exe().unwrap();
        let quote = |p: &Path| format!("'{}'", p.display().to_string().replace('\'', "'\\''"));
        // `ask` runs the entry as the stand-in's child; `detached` runs it in a
        // subshell that exits at once, so it is left to pid 1 with the pane's
        // terminal, as `nohup … &` from an agent's tool shell leaves a script.
        std::fs::write(&stand_in, format!(
            "#!/bin/sh\n\
             k={talk}\n\
             touch \"$k/ready\"\n\
             while :; do\n\
               if [ -f \"$k/ask\" ]; then\n\
                 ws=$(cat \"$k/ask\"); rm -f \"$k/ask\"\n\
                 FARCOOLER_HOME={home} {WORKSPACE}=\"$ws\" {ANSWER}=\"$k/answer\" {exe} --exact pane_entry --nocapture --test-threads=1 >/dev/null 2>&1\n\
               fi\n\
               if [ -f \"$k/detached\" ]; then\n\
                 ws=$(cat \"$k/detached\"); rm -f \"$k/detached\"\n\
                 (FARCOOLER_HOME={home} {WORKSPACE}=\"$ws\" {ANSWER}=\"$k/answer\" {exe} --exact pane_entry --nocapture --test-threads=1 >/dev/null 2>&1 </dev/null &)\n\
               fi\n\
               sleep 0.05\n\
             done\n", talk = quote(&talk), home = quote(&home), exe = quote(&exe))).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&stand_in, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(stand_in.to_str().unwrap().chars().all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c)), "{stand_in:?}");
        Self { _dir: dir, home, tmux, claude, talk, stand_in, workspace, other }
    }
    fn socket(&self) -> PathBuf { self.home.join("farcoolerd.sock") }
    fn daemon(&self) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_farcoolerd"));
        command.env("FARCOOLER_HOME", &self.home).env("FARCOOLER_CONFIG", self.home.join("config.toml")).env("CLAUDE_CONFIG_DIR", &self.claude)
            .env("TMUX_TMPDIR", &self.tmux).env("FARCOOLER_TEST_STUB_AGENTS", "1").env("FARCOOLER_STAND_IN_AGENT", &self.stand_in)
            .stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
        command
    }
    /// `workflow get` for `workspace` from inside the orchestrator's pane
    /// (`file` is `ask` or `detached`), and the reply.
    async fn ask(&self, file: &str, workspace: uuid::Uuid) -> Result<String, String> {
        let answer = self.talk.join("answer");
        let _ = std::fs::remove_file(&answer);
        std::fs::write(self.talk.join("ask.tmp"), workspace.to_string()).unwrap();
        std::fs::rename(self.talk.join("ask.tmp"), self.talk.join(file)).unwrap();
        let deadline = Instant::now() + Duration::from_secs(90);
        loop {
            if let Ok(text) = std::fs::read_to_string(&answer) {
                return match text.split_once(' ') { Some(("ok", rest)) => Ok(rest.into()), Some((_, rest)) => Err(rest.into()), None => Err(text) };
            }
            assert!(Instant::now() < deadline, "the pane never answered {file}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

impl Runner {
    /// The pane is seated as its workspace's orchestrator, not taken for a
    /// person: it may not read a workspace that isn't its own.
    async fn seated_as_the_orchestrator(&self, daemon: &str) {
        let other = self.ask("ask", self.other).await;
        assert!(matches!(&other, Err(e) if e.contains("workspace orchestrator")), "{daemon} didn't seat the pane as the orchestrator: {other:?}");
    }
}

async fn answering(socket: &Path) {
    let deadline = Instant::now() + Duration::from_secs(60);
    while tokio::net::UnixStream::connect(socket).await.is_err() {
        assert!(Instant::now() < deadline, "nothing answered on {}", socket.display());
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Stop `daemon` as launchd and a move stop it, by SIGTERM, and wait for it.
async fn stop(daemon: &mut tokio::process::Child) {
    let pid = daemon.id().expect("running");
    assert!(std::process::Command::new("kill").args(["-TERM", &pid.to_string()]).status().unwrap().success());
    tokio::time::timeout(Duration::from_secs(60), daemon.wait()).await.expect("it stops").unwrap();
}

/// The first daemon's pane asks the second within 30 s of its start, with
/// nothing else asking it to read tmux first, and is admitted; the same pane's
/// detached command is refused by both.
#[tokio::test(flavor = "multi_thread")]
async fn a_pane_from_the_last_daemon_runs_a_workflow_command_on_the_next() {
    let runner = Runner::new().await;
    let _reaper = common::TmuxReaper::in_tmux_dir(&runner.home, &runner.tmux);
    let mut first = runner.daemon().spawn().unwrap();
    answering(&runner.socket()).await;

    let mut client = Client::connect(&runner.socket(), "setup", "0").await.expect("a hello");
    let mut start = farcooler_transport::request("workspace.start_orchestrator");
    start.target_resource_id = Some(bytes::Bytes::copy_from_slice(runner.workspace.as_bytes()));
    start.payload = Some(request::Payload::WorkspaceStartOrchestrator(pb::WorkspaceStartOrchestrator { harness: "claude".into(), replace: false, handoff_task: String::new() }));
    let Some(result::Value::Terminal(_)) = client.call(start).await.expect("the orchestrator starts").value else { panic!("not a terminal") };
    let deadline = Instant::now() + Duration::from_secs(90);
    while !runner.talk.join("ready").exists() {
        assert!(Instant::now() < deadline, "the stand-in never started in the pane");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    // The inventory reads the new pane before the caller is walked.
    client.call(farcooler_transport::request("host.get")).await.expect("host.get");
    drop(client);
    runner.ask("ask", runner.workspace).await.expect("the first daemon admits its orchestrator's pane");
    runner.seated_as_the_orchestrator("the first daemon").await;
    let refused = runner.ask("detached", runner.workspace).await.expect_err("the first daemon refuses a command detached from the pane");
    assert!(refused.contains("known caller"), "{refused}");

    // The move: the first stops, the second takes the same runtime directory
    // and tmux server, and the pane lives on.
    stop(&mut first).await;
    let started = Instant::now();
    let _second = runner.daemon().spawn().unwrap();
    answering(&runner.socket()).await;
    let reply = runner.ask("ask", runner.workspace).await;
    assert!(reply.is_ok(), "the second daemon refused the first's orchestrator pane: {reply:?}");
    runner.seated_as_the_orchestrator("the second daemon").await;
    assert!(started.elapsed() < Duration::from_secs(30), "admitted only after {:?}", started.elapsed());
    let refused = runner.ask("detached", runner.workspace).await.expect_err("the second daemon refuses a command detached from the pane");
    assert!(refused.contains("known caller"), "{refused}");
}
