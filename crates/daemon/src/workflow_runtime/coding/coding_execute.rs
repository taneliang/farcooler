//! Configured execution and fact-based reconciliation. Nothing here grants wire authority.
use super::*;
use crate::effect_runner::ProcessExit;
use super::coding::FileValidation;
use super::coding::sha;
use super::review_agent::BasePin;
use super::agent_view::Unstarted;
use farcooler_store::board_ci::CiStatus;
use farcooler_protocol::workflow_config::AgentHooks;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProcessFact {
    binding: Binding,
    argv: Vec<String>,
    environment: std::collections::BTreeMap<String, String>,
    exit: Option<i32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    interrupted: bool,
    /// The step's time limit ended the process (ov-1593). A cancel also leaves no exit code, so only this says so.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    timed_out: bool,
    log_digest: String,
    #[serde(default)]
    log_path: Option<PathBuf>,
    /// Old receipts predate the builder resource policy and must still reconcile after an upgrade.
    #[serde(default)]
    managed_build: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct GitSettlement { binding: Binding }

/// A Provision or Build that failed before it started: its binding, and the sentence for the ticket.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct UnstartedFact { binding: Binding, why: String }

/// Why a step whose view couldn't be made didn't start, for its ticket.
fn unhidden(why: &str) -> String {
    format!("The step didn't start, because the engine couldn't hide the owner's sign-ins from it: {}.", why.trim_end_matches('.'))
}

/// The account the runner runs as, from the account database rather than the daemon's own environment, so a
/// recovery rebuilds the same command whoever started the daemon. `None` for a uid with no entry.
pub(in crate::workflow_runtime) fn runner_account() -> Option<String> {
    // SAFETY: every pointer handed to getpwuid_r is to storage owned here and outliving the call; `pw_name` is
    // read only once the return code and `found` both say there is an entry.
    unsafe {
        let mut record: libc::passwd = std::mem::zeroed();
        let mut found: *mut libc::passwd = std::ptr::null_mut();
        let mut buffer = vec![0 as libc::c_char; 4096];
        let code = libc::getpwuid_r(libc::geteuid(), &mut record, buffer.as_mut_ptr(), buffer.len(), &mut found);
        if code != 0 || found.is_null() || record.pw_name.is_null() { return None; }
        std::ffi::CStr::from_ptr(record.pw_name).to_str().ok().filter(|n| !n.is_empty()).map(str::to_string)
    }
}

/// A gate finds the account's own tools first, as a login shell does (ov-1083): `~/.local/bin`, under the gate's
/// pinned HOME, goes to the front of its PATH. That is where a runner's account keeps the `python3` it means,
/// and without it `/usr/bin/python3` (macOS's 3.9, no tomllib) ran the scripts a hand-run lane gate runs on 3.11+.
/// Read from the pinned command alone, so a recovery rebuilds the same PATH.
fn account_tools_first(environment: &mut std::collections::BTreeMap<String, String>) {
    let Some(home) = environment.get("HOME").filter(|h| h.starts_with('/')) else { return };
    let tools = format!("{}/.local/bin", home.trim_end_matches('/'));
    let rest: Vec<&str> = environment.get("PATH").map_or(Vec::new(), |p| p.split(':').filter(|d| !d.is_empty() && *d != tools).collect());
    let path = std::iter::once(tools.as_str()).chain(rest).collect::<Vec<_>>().join(":");
    environment.insert("PATH".into(), path);
}

/// Output of the configured trusted reviewer hook, never parsed from agent prose. An agent's verdict is written by
/// the engine itself and sealed with its review's key (ov-1947): `seal` is absent for a configured reviewer.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CodingReviewReceipt {
    pub binding: String,
    pub identity: String,
    pub candidate: String,
    pub passed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// A rejection that needn't wait for the other reviews: the change doesn't work at all (ov-2054).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub broken: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seal: Option<String>,
}

/// The checks a verdict's words must pass, on both ends: a rejection says what to fix.
pub(in crate::workflow_runtime) fn verdict_words(passed: bool, summary: Option<&str>) -> std::result::Result<(), String> {
    if !passed && summary.is_none() {
        return Err("A rejected verdict requires a nonempty --summary describing the finding.".into());
    }
    if summary.is_some_and(|text| !farcooler_workflow::valid_rework_reason(text)) {
        return Err("A verdict summary must contain text and fit within 4096 bytes.".into());
    }
    Ok(())
}

/// The provider hook must supply a real provider observation (offline tests use
/// deterministic stand-ins). The embedded run is parsed by retained ci_watch.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CodingCiReceipt {
    pub binding: String,
    pub repository: String,
    pub run: serde_json::Value,
    #[serde(default)]
    pub failed_jobs: Option<Vec<String>>,
    /// Where each failed job failed (ov-1280), from the look's jobs and their failed logs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed_steps: Option<Vec<farcooler_workflow::FailedStep>>,
    /// A provider may retain the failed job and its first failed-log line beside the run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<farcooler_workflow::GroupFailure>,
}

impl Exec {
    pub(in crate::workflow_runtime) fn provision_lock_path(&self, effect: &Effect) -> PathBuf {
        self.root.join("receipts").join(format!("{}.provision.lock", digest(effect)))
    }

    /// Persist the lock's identity before admitting the effect. An older
    /// admitted effect without this file may have launched untracked Git.
    pub(in crate::workflow_runtime) fn prepare_provision_lock(&self, effect: &Effect) -> Result<()> {
        if !matches!(effect.kind, EffectKind::Execute(StageKind::Provision)) { return Ok(()); }
        match durable(&self.provision_lock_path(effect), b"") {
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
            result => result,
        }
    }

    pub(in crate::workflow_runtime) fn lock_provision(&self, binding: &Binding) -> std::io::Result<File> {
        crate::git::try_process_lock(&self.provision_lock_path(&binding.effect))
    }

    fn fact_path(&self, binding: &Binding) -> PathBuf { self.effect_fact_path(&binding.effect) }
    fn effect_fact_path(&self, effect: &Effect) -> PathBuf {
        self.root.join("receipts").join(format!("{}.process.json", digest(effect)))
    }
    /// Whether the effect an Uncertain build waits on has nothing running any more (ov-1090): it was never let out,
    /// or its process fact is written, which happens only once the agent or command has ended. Only then may the
    /// orchestrator send the build back; a send-back while the old agent still edits the tree would set two at it.
    pub(in crate::workflow_runtime) fn build_has_ended(&self, workspace: &str, item: &Item) -> Result<bool> {
        let Some(pending) = &item.pending else { return Ok(true) };
        let effects = self.store.workflow_outbox(workspace)?;
        let Some(stored) = effects.iter().find(|s| &s.effect.id == pending) else { return Ok(false) };
        if stored.resource_generation.is_none() || stored.dispatch_state == "suppressed" { return Ok(true); }
        Ok(self.effect_fact_path(&stored.effect).try_exists()?
            || self.root.join("receipts").join(format!("{}.provision-unstarted.json", digest(&stored.effect))).try_exists()?)
    }
    pub(in crate::workflow_runtime) fn owner_path(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.owner.json", digest(&binding.effect)))
    }
    pub(in crate::workflow_runtime) fn provider_path(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.provider.json", digest(&binding.effect)))
    }
    /// The Run gate's ledger of what it changed in a named tree (ov-979). Kept per tree, so the gate that runs
    /// again after a crash, a new effect, finds what the dead one left.
    pub(in crate::workflow_runtime) fn gate_files_path(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.gate-files.json", digest(&(&binding.workspace, &binding.effect.item))))
    }
    /// Why a named tree's Run gate last stopped the run (ov-979), until a clean tree lets it go on.
    pub(in crate::workflow_runtime) fn tree_stop_path(&self, workspace: &str, item: &str) -> PathBuf {
        self.root.join("receipts").join(format!("{}.tree-stop.json", digest(&(workspace, item))))
    }
    pub(in crate::workflow_runtime) fn process_log(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.output", digest(&binding.effect)))
    }
    /// A step that failed before it started, and why.
    fn unstarted_path(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.provision-unstarted.json", digest(&binding.effect)))
    }
    pub(in crate::workflow_runtime) fn unstarted_recorded(&self, binding: &Binding) -> Result<bool> { Ok(self.unstarted_path(binding).try_exists()?) }
    pub(in crate::workflow_runtime) fn process_fact_recorded(&self, binding: &Binding) -> Result<bool> { Ok(self.fact_path(binding).try_exists()?) }
    /// Why this step never started, once that was recorded.
    fn why_unstarted(&self, binding: &Binding) -> Result<Option<String>> {
        if !self.unstarted_recorded(binding)? { return Ok(None); }
        let unstarted: UnstartedFact = serde_json::from_slice(&self.bytes(&self.unstarted_path(binding))?)?;
        if unstarted.binding != *binding { return Err(Error::Refused("foreign unstarted refusal")); }
        Ok(Some(unstarted.why))
    }
    pub(in crate::workflow_runtime) fn refuse_unstarted(&self, binding: &Binding, why: String) -> Result<Outcome> {
        durable(&self.unstarted_path(binding), &serde_json::to_vec(&UnstartedFact { binding: binding.clone(), why: why.clone() })?)?;
        Ok(Outcome::SafeFailureBecause(why))
    }
    /// As [`Self::refuse_unstarted`], for a step that is over. On a full disk it can't be kept, and is still the answer.
    fn keep_unstarted(&self, binding: &Binding, why: String) -> String {
        if let Err(error) = self.refuse_unstarted(binding, why.clone()) {
            tracing::warn!(effect = %binding.effect.id, %error, "why the step didn't start could not be kept");
        }
        why
    }
    /// What `bwrap` printed as it failed. The step's command never ran, so nothing of a candidate's is in the log.
    fn bwraps_reason(&self, binding: &Binding) -> String {
        let log = self.bytes(&self.process_log(binding)).unwrap_or_default();
        let log = String::from_utf8_lossy(&log);
        let said = log.lines().rev().find_map(|line| line.find("bwrap: ").map(|at| &line[at..]));
        said.map_or_else(|| "bubblewrap ended before the step's command started".into(),
            |line| line.chars().filter(|c| !c.is_control()).take(500).collect())
    }
    pub(in crate::workflow_runtime) fn has_verified_process_receipt(&self, binding: &Binding) -> bool {
        self.settled_process(binding).is_ok()
    }
    /// A process fact is written only after its owned writers have ended. Its answer can still be unknown.
    fn settled_process(&self, binding: &Binding) -> Result<(ProcessFact, Vec<u8>)> {
        let raw = self.bytes(&self.fact_path(binding))?;
        let fact: ProcessFact = serde_json::from_slice(&raw)?;
        let command = self.bound_command(binding, false, fact.managed_build)?;
        if fact.binding != *binding || fact.argv != command.argv || fact.environment != command.environment
            || fact.log_digest != digest(&self.bytes(&self.process_log(binding))?) {
            return Err(Error::Refused("configured process receipt mismatch"));
        }
        if self.is_native_agent(binding) { self.verify_native_settlement(binding, fact.exit)?; }
        Ok((fact, raw))
    }
    /// The fact of a process that has ended, read for nothing but that: its binding is checked, not the command it
    /// ran, which a re-pin since may have changed.
    pub(in crate::workflow_runtime) fn ended_process(&self, binding: &Binding) -> Result<Vec<u8>> {
        let raw = self.bytes(&self.fact_path(binding))?;
        let fact: ProcessFact = serde_json::from_slice(&raw)?;
        if fact.binding != *binding { return Err(Error::Refused("foreign process fact")); }
        Ok(raw)
    }
    pub(in crate::workflow_runtime) fn record_git_settlement(&self, binding: &Binding) -> Result<()> {
        durable(&self.git_settlement(binding), &serde_json::to_vec(&GitSettlement { binding: binding.clone() })?)
    }
    pub(in crate::workflow_runtime) fn git_settlement(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.git-settled.json", digest(&binding.effect)))
    }
    pub(in crate::workflow_runtime) fn bytes(&self, path: &Path) -> Result<Vec<u8>> {
        // A producer may leave a FIFO: no-follow alone still blocks in open.
        // Inspect the opened descriptor before any read, as charter_read does.
        let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() > 8 * 1024 * 1024 {
            return Err(Error::Refused("nonregular, aliased or oversized coding receipt"));
        }
        use std::io::Read;
        let mut bytes = Vec::new(); file.take(8 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
        if bytes.len() > 8 * 1024 * 1024 { return Err(Error::Refused("oversized coding receipt")); }
        Ok(bytes)
    }
    pub(in crate::workflow_runtime) fn launch_file(&self, path: &Path, text: &str) -> Result<()> {
        match self.bytes(path) {
            Ok(raw) if raw == text.as_bytes() => Ok(()),
            Ok(_) => Err(Error::Refused("foreign launch file")),
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => durable(path, text.as_bytes()),
            Err(error) => Err(error),
        }
    }
    pub(in crate::workflow_runtime) fn coding_command(&self, binding: &Binding) -> Result<CodingCommand> {
        self.bound_command(binding, true, true)
    }
    // Reconstruct immutable expected argv/environment without reading mutable
    // launch files. Only fresh execution validates those files.
    pub(in crate::workflow_runtime) fn bound_command(&self, binding: &Binding, launch: bool, managed_build: bool) -> Result<CodingCommand> {
        let config = self.coding.as_ref().ok_or(Error::Refused("missing coding config"))?;
        let operation = &binding.effect.operation;
        let EffectKind::Execute(kind) = &binding.effect.kind else { return Err(Error::Refused("not an execution")); };
        let mut command = match kind {
            // A build, or an agent's review gate (ov-969): both start the agent the run picked.
            StageKind::Build | StageKind::Review(Reviewer::Agent) => match &config.harness {
                CodingHarness::Command(command) if matches!(kind, StageKind::Build) => command.clone(),
                CodingHarness::Command(_) => return Err(Error::Refused("an agent's review gate needs a native harness")),
                harness @ CodingHarness::Native { preset, settings, plugin_dir, prompt: _, process, .. } => {
                    // The model the run picked at Start, or the configured preset when the workflow lists none (ov-966).
                    // A review whose options choose by path runs with the model its paths earned (ov-1071).
                    let model = self.run_model(binding);
                    let preset = model.as_deref().unwrap_or(preset);
                    let agent = preset.split(':').next().unwrap_or("");
                    let agent_review = matches!(kind, StageKind::Review(Reviewer::Agent));
                    if launch && agent_review && let Some(why) = super::review_shell::review_agent_refusal(agent)
                        .or_else(|| super::review_shell::review_check_refusal(Self::review_options(binding).as_ref())) {
                        return Err(Error::Refused(why));
                    }
                    // The hooks this agent runs with, as publication judges them (ov-1206).
                    match harness.agent_hooks(agent).filter(|_| launch) {
                        Some(AgentHooks::Settings(settings)) => settings.verify()?,
                        // Codex reads the runner's copy of its hooks from the worktree, where `install_codex_hooks` wrote it (ov-1088).
                        Some(AgentHooks::Codex(hooks)) =>
                            LaunchFile { path: self.tree(binding).join(crate::hook_install::CODEX_HOOKS), digest: hooks.digest.clone() }.verify()?,
                        Some(AgentHooks::Project(hooks)) => {
                            let relative = hooks.path.strip_prefix(&config.repository)
                                .map_err(|_| Error::Refused("foreign native project hooks"))?;
                            LaunchFile { path: self.tree(binding).join(relative), digest: hooks.digest.clone() }.verify()?;
                        }
                        None => {}
                    }
                    // The brief always travels by file, never on the command line (ov-1512). The launch quotes it
                    // three times on its way to tmux (login shell, launch script, hold), and each quoting turns an
                    // apostrophe into four bytes: a review brief under the inline limit once quoted grew past tmux's
                    // 16 KB message ceiling, and its pane was refused with "command too long".
                    let brief = self.root.join("receipts").join(format!("{}.launch-brief", digest(&binding.effect)));
                    if launch { self.launch_file(&brief, &self.native_prompt(binding)?)?; }
                    let extras = crate::service::LaunchExtras { settings: settings.as_ref().map(|s| s.path.clone()),
                        codex_hooks: if let Some(text) = self.codex_hook_override(binding)? {
                            let path = self.root.join("receipts").join(format!("{}.launch-hooks", digest(&binding.effect)));
                            if launch { self.launch_file(&path, &text)?; }
                            Some(path)
                        } else { None },
                        plugin_dir: plugin_dir.clone(), prompt: Some(crate::service::LaunchPrompt::File(brief)),
                        // Codex's sandbox writes the worktree and /tmp only; the build folder is on the main disk (ov-1768). Claude never gets it (ov-1774).
                        writable_dirs: if matches!(binding.effect.kind, EffectKind::Execute(StageKind::Build | StageKind::Review(_))) { vec![self.step_build_dir(binding)?] } else { Vec::new() },
                        // A reviewer loads no settings from the tree it reviews (ov-1947): hooks the candidate committed
                        // there would run before the reviewer's first tool call, when the step gives its key.
                        user_settings_only: matches!(kind, StageKind::Review(Reviewer::Agent)),
                        ..Default::default() };
                    let mut launch_command = crate::service::preset_command_with_hooks(preset, Some(&Self::native_session(binding)), &extras);
                    let mut command = process.clone();
                    // The hold's exec wrappers are launch mechanics. Keep the original
                    // command identity when reconstructing a retained process fact.
                    if launch {
                        launch_command = crate::service::native_preset_command(preset, &Self::native_session(binding), &extras);
                    }
                    command.argv = vec!["/bin/sh".into(), "-c".into(), launch_command];
                    #[cfg(test)]
                    if let Some(argv) = super::coding_native::TEST_ARGV.with(|p| p.borrow().clone()) {
                        command.argv = argv;
                        // The fake agent reports what it was launched with, as a real one would, so the turn check can't drift.
                        if let Some(crate::service::LaunchPrompt::File(path)) = &extras.prompt {
                            command.environment.insert("TEST_LAUNCHED_PROMPT_FILE".into(), path.to_string_lossy().into_owned());
                        }
                    }
                    command.environment.entry("TERM".into()).or_insert_with(|| "xterm-256color".into());
                    command.environment.entry("COLORTERM".into()).or_insert_with(|| "truecolor".into());
                    command.environment.insert("FARCOOLER_NATIVE_SESSION".into(), Self::native_session(binding));
                    command.environment.insert("FARCOOLER_NATIVE_HOOK_SOCKET".into(), self.native_socket(binding).to_string_lossy().into_owned());
                    // Every shell command a reviewer's Claude spawns goes through the engine's wrapper, which keeps all
                    // but the engine's own hooks from Claude's transcript and the engine's root (ov-1947).
                    if agent_review && agent == "claude" {
                        let wrapper = self.review_shell(binding, settings.as_ref(), launch)?;
                        command.environment.insert("CLAUDE_CODE_SHELL_PREFIX".into(), wrapper.to_string_lossy().into_owned());
                        command.environment.insert("CLAUDE_CODE_SHELL".into(), super::review_shell::REVIEW_SHELL.into());
                        // A temp of its own (round seven): the user's shared `claude-$UID` holds other sessions' scripts.
                        let temp = super::review_shell::review_temp(&self.step_scratch(binding)?).to_string_lossy().into_owned();
                        for key in ["TMPDIR", "CLAUDE_CODE_TMPDIR"] { command.environment.insert(key.into(), temp.clone()); }
                    }
                    command
                }
            },
            StageKind::Check | StageKind::Run => {
                let mut command = config.checks.get(operation.arguments.get(1)
                    .and_then(|s| s.parse::<usize>().ok()).ok_or(Error::Refused("missing check index"))?)
                    .ok_or(Error::Refused("foreign check"))?.clone();
                account_tools_first(&mut command.environment);
                command
            }
            StageKind::Review(_) => config.reviewer.as_ref().ok_or(Error::Refused("missing reviewer"))?.command.clone(),
            StageKind::Ci => config.ci.command.clone(),
            _ => return Err(Error::Refused("not a process operation")),
        };
        self.pin_context(&mut command, binding, &binding.effect.candidate.clone().unwrap_or_default(), &self.provider_path(binding))?;
        if managed_build && matches!(kind, StageKind::Build) {
            // Inherited by the agent's compilers and test runners, including native PTY launches. Niceness is the
            // standing bias; while a landing gate runs the agent is also paused (see `yielding.rs`).
            command.argv.splice(0..0, ["/usr/bin/nice".into(), "-n".into(), "10".into()]);
        }
        Ok(command)
    }
    /// What a native agent is launched with: a build's published prompt, or the review brief for an agent's gate.
    pub(in crate::workflow_runtime) fn native_prompt(&self, binding: &Binding) -> Result<String> {
        let Some(CodingConfig { harness: CodingHarness::Native { prompt, .. }, .. }) = &self.coding else {
            return Err(Error::Refused("not a native harness"));
        };
        self.ticket_prompt(binding, prompt)
    }

    /// An agent gate's brief (ov-969). Fixed text, so a recovery rebuilds the same command. It holds no key: the brief
    /// reaches the agent on its command line, which any process it starts can read (ov-1947). The step gives the key
    /// with its answer to the reviewer's first tool call, and takes the verdict from the reviewer's tool call that names
    /// it, before that command runs (`verdict_key`): whatever the agent says in its turn decides nothing.
    pub(in crate::workflow_runtime) fn reviewing(item: &str) -> String {
        let scratch = super::owned_directories::SCRATCH_PROMPT;
        format!("You are reviewing ticket {item}. The ticket is included below. The work under review is \
            the commits from $FARCOOLER_BASE to $FARCOOLER_CANDIDATE in this worktree. Review it against the ticket. Don't \
            change, commit or stage anything here.\n\n{scratch}\n\n{NO_QUESTIONS}\n\nRun builds and tests in the foreground, or keep your turn open until they finish.\n\n\
            When you've decided, record your verdict with \
            `farcooler workflow verdict --key <key> --passed true` or \
            `farcooler workflow verdict --key <key> --passed false --summary \"What needs to change\"`, then end your turn. \
            The step gives you the key, once, when you first use a tool. Give the command as a tool call of its own: the step \
            reads your verdict from that call and stops it before it runs, so the key never reaches a process. Don't put the \
            key anywhere else, in a file, a variable or another command: the code under review runs here too. \
            The rejection summary becomes a finding on the ticket so the next agent knows what to fix. \
            After a rejection the ticket's other reviews still judge this commit, and it goes back once with every \
            finding. Only if the change doesn't work at all, so that reviewing it further is wasted (it doesn't build, or \
            what the ticket asks for fails outright), add `--broken true` to the rejection: it then goes back at once. \
            Only that command's verdict counts, and only the first one you give: it can't be changed after. \
            If the step finishes without a verdict, the review runs again.")
    }
    /// The published prompt, led by the card this run is for. `ticket_prompt` adds the pinned card text,
    /// so learning the job never depends on a CLI lookup.
    /// What the effect itself carries is said: an adopted branch's earlier work, and why the run was sent back (ov-968).
    /// A build a later step turned back is a fix round: a fresh agent, told so and where the reasons are (ov-1071).
    pub(in crate::workflow_runtime) fn briefed(prompt: &str, effect: &farcooler_workflow::Effect, iteration: u8) -> String {
        let item = &effect.item;
        let mut brief = if effect.with.is_empty() {
            format!("You are working on ticket {item}. The ticket is included below; do the work it describes.")
        } else {
            // One run for several tickets (ov-970): one branch, and one pull request, for all of them.
            let all: Vec<&str> = std::iter::once(item.as_str()).chain(effect.with.iter().map(String::as_str)).collect();
            let (last, rest) = all.split_last().expect("at least two");
            format!("You are working on tickets {} and {last}, together, in this one worktree and branch. The tickets are included below; do the work they describe.", rest.join(", "))
        };
        if let Some(tree) = effect.tree.as_ref().filter(|t| t.adopted) {
            brief.push_str(&format!("\n\nThis worktree is on the branch {}, which already has work on it. Read it first with \
                `git log --stat $FARCOOLER_BASE..HEAD`, carry on from it, and bring the branch onto $FARCOOLER_BASE (main as it was when \
                the run started) before you finish. {}", tree.branch, farcooler_workflow::REBASE_NOT_MERGE));
        } else if effect.reuse_checkout {
            // A new publication restarted the run: main as it is now is its base, and its branch was made before that (ov-1872).
            brief.push_str("\n\nThis run started over on a newer main, and kept this worktree and its branch. Rebase to \
                bring the branch onto $FARCOOLER_BASE (main as it was when the run started over) before you finish: the step \
                fails if that commit isn't in the branch. ");
            brief.push_str(farcooler_workflow::REBASE_NOT_MERGE);
        }
        if let Some(reason) = &effect.brief {
            brief.push_str(&format!("\n\nThis ticket was sent back to you. Your earlier work is in this worktree; carry on from it. \
                The reason it was sent back:\n\n{reason}"));
        } else if iteration > 0 {
            brief.push_str(&format!("\n\nThis is fix round {iteration}. A later step turned back this ticket's last build, and you're a \
                fresh agent picking it up. The earlier work is on this branch: read it with `git log --stat $FARCOOLER_BASE..HEAD`. \
                If a review turned it back, the reviewer wrote what must change on the ticket: read its newest notes with \
                `farcooler task show {item}`. Fix that, keep what was right, and commit."));
        }
        format!("{brief}\n\n{}\n\n{NO_QUESTIONS}\n\n{OWN_CHECKS}\n\n{prompt}", super::owned_directories::SCRATCH_PROMPT)
    }
    /// Context wins over command environment and is pinned in the process fact.
    pub(in crate::workflow_runtime) fn pin_context(&self, command: &mut CodingCommand, binding: &Binding, candidate: &str, receipt: &Path) -> Result<()> {
        let effect = &binding.effect;
        // An attached review check uses the check adapter with Run process semantics.
        let review_process = matches!(effect.kind, EffectKind::Execute(StageKind::Review(_)))
            || (effect.kind == EffectKind::Execute(StageKind::Run) && effect.operation.adapter_version == "coding-check/v1");
        let base = if review_process {
            self.review_base(binding)?.unwrap_or_else(|| binding.base.clone())
        } else {
            self.process_base(binding, candidate)?
        };
        for (key, value) in [
            ("FARCOOLER_OPERATION_BINDING", digest(binding)),
            ("FARCOOLER_WORKFLOW_RUN", effect.run.clone()),
            ("FARCOOLER_WORKFLOW_FENCE", effect.fence.to_string()),
            ("FARCOOLER_RESOURCE_GENERATION", binding.generation.to_string()),
            ("FARCOOLER_DEFINITION_PIN", effect.definition_pin.clone()),
            ("FARCOOLER_POLICY_PIN", effect.policy_pin.clone()),
            ("FARCOOLER_CANDIDATE", candidate.to_string()),
            ("FARCOOLER_BASE", base),
            ("FARCOOLER_ITERATION", binding.iteration.to_string()),
            // Which card the run is for (ov-962): the published prompt is the same for every ticket on the board.
            ("FARCOOLER_WORKFLOW_ITEM", effect.item.clone()),
            ("FARCOOLER_WORKSPACE", binding.workspace.clone()),
        ] { command.environment.insert(key.into(), value); }
        // An agent's review is told no receipt path (ov-1947): its verdict goes to the step over the step's socket,
        // with the key only its brief holds, and the step writes the receipt. A path here was one every process the
        // reviewer started could write, and a candidate's `build.rs` did.
        if effect.kind != EffectKind::Execute(StageKind::Review(Reviewer::Agent)) {
            command.environment.insert("FARCOOLER_RECEIPT".into(), receipt.to_string_lossy().into_owned());
        }
        // The machine limits the run's workflow sets (ov-1662) win over the command's own: a gate's environment
        // may still pin an older CARGO_BUILD_JOBS or HEAVY_LOAD_LIMIT, and the workflow is where they are changed.
        command.environment.extend(effect.machine_env.clone());
        if let Some(retry) = &effect.ci_retry {
            command.environment.insert("FARCOOLER_CI_RUN".into(), retry.run.id.to_string());
        }
        // Who the runner is (ov-1083), as a login shell says it: a hand-run lane gate has USER and LOGNAME, and tests
        // that ssh back to this account read them. Only the account name passes, from the account database, never the
        // daemon's environment, which carries the owner's tokens and agent sockets.
        if let Some(account) = runner_account() {
            for key in ["USER", "LOGNAME"] { command.environment.insert(key.into(), account.clone()); }
        }
        // The model the run picked at Start (ov-966); a native harness launches it, a command one is told.
        if let Some(model) = self.run_model(binding) { command.environment.insert("FARCOOLER_WORKFLOW_MODEL".into(), model); }
        Ok(())
    }
    /// A gate that was ended mid-run (a restart, a crash) may have left files in the tree. In a private tree
    /// they are ours and the candidate is a commit, so start the run from exactly the commit. A tree the app
    /// lists is one people edit in: any change there stops the run, and the person keeps or discards it; the run
    /// never removes or puts back a file there itself (ov-967, ov-979).
    pub(in crate::workflow_runtime) async fn settle_run_tree(&self, binding: &Binding, tree: &Path) -> Result<()> {
        if binding.effect.tree.is_some() {
            let stop = self.tree_stop_path(&binding.workspace, &binding.effect.item);
            match named_tree::stop_on_changes(tree, &self.gate_files_path(binding), &binding.effect.run,
                binding.effect.candidate.as_deref()).await {
                // Kept for the app, which shows the person why the run stopped and what changed.
                Err(Error::Kept(text)) => {
                    durable(&stop, &serde_json::to_vec(&named_tree::TreeStop { run: binding.effect.run.clone(), text: text.clone() })?)?;
                    Err(Error::Kept(text))
                }
                Ok(()) => named_tree::end_gate(&stop),
                other => other,
            }
        } else {
            self.git_recorded(binding, tree, &["reset", "--hard", "--quiet"]).await?;
            self.git_recorded(binding, tree, &["clean", "-fdq"]).await?;
            Ok(())
        }
    }
    /// Run the step's process to its end. `Some` says why nothing of it was started.
    async fn run_coding(&self, binding: &Binding, owner: &str, mut command: CodingCommand,
        reserved: Option<super::build_cap::Reservation>, cancel: tokio::sync::watch::Receiver<bool>) -> Result<Option<String>> {
        // Settle the pause before writing launch evidence or starting a landing gate.
        let landing_gate = matches!(binding.effect.kind, EffectKind::Execute(StageKind::Run)) && self.state(&binding.workspace)?
            .is_some_and(|s| s.items.get(&binding.effect.item).is_some_and(|i| i.group_of.is_some()));
        let gate = if landing_gate {
            let gate = self.yielding.admit_gate().await.inspect_err(|error| {
                tracing::warn!(effect = %binding.effect.id, %error, "landing gate could not pause its builders");
            })?;
            if *cancel.borrow() {
                return Err(Error::Io(std::io::Error::new(std::io::ErrorKind::Interrupted, "landing gate cancelled before launch")));
            }
            super::execution::show_gate_notes(gate.notes());
            Some(gate)
        } else { None };
        let log = self.process_log(binding);
        // Each admitted effect is invoked at most once. A preexisting artifact is
        // evidence to reconcile, never permission to append a new invocation.
        if let Err(error) = durable(&log, b"") {
            if matches!(&error, Error::Io(error) if error.kind() == std::io::ErrorKind::AlreadyExists) {
                return Err(Error::Refused("configured process already has launch evidence"));
            }
            return Err(error);
        }
        // These are local launch resources. Receipts still authenticate the pinned command,
        // without requiring local output to survive recovery or an upgrade.
        let pinned_environment = command.environment.clone();
        self.attach_owned_directory(binding, owner, &mut command)?;
        // An agent holds no GitHub credential of the owner's: the engine pushes (ov-1943).
        if matches!(binding.effect.kind, EffectKind::Execute(StageKind::Build | StageKind::Review(_))) {
            super::agent_github::scope_step(&self.root, &mut command.environment)?;
        }
        self.cap_tests(&binding.effect.kind, &binding.effect.machine_env, &mut command.environment);
        if let Err(error) = Self::budget_cargo(&binding.effect.kind, &mut command.environment) {
            tracing::warn!(effect = %binding.effect.id, %error, "the step's cargo runs outside the machine's CPU budget");
        }
        // The seed holds the build output, so it is cloned where that now lives (ov-1768).
        if let Some(scratch) = command.environment.get(super::owned_directories::BUILD_ENV)
            .or_else(|| command.environment.get(super::owned_directories::SCRATCH_ENV)) {
            self.seed_scratch(Path::new(scratch), &binding.base).await;
        }
        // Its processes see none of the owner's sign-ins (ov-2140). Kept until the step has ended. Made before anything
        // watches the step, so one that can't be made leaves no watch running.
        // One that can't be made has started nothing, and says so: the launch log alone would read as a step that may still run.
        let view = match self.step_view(binding, &mut command.environment).await {
            Ok(view) => view,
            Err(error) => {
                let why = match &error { Error::Refused(why) => (*why).to_string(), Error::Kept(why) => why.clone(), other => other.to_string() };
                return Ok(Some(self.keep_unstarted(binding, unhidden(&why))));
            }
        };
        // The build folder is held to target_cap_gb while the step runs (ov-1776). Over it while cargo builds, the
        // watch stops the step as a cancel would, and the step fails saying why.
        let (capped, cancel) = {
            let (stop, stopped) = tokio::sync::watch::channel(*cancel.borrow());
            let mut outer = cancel;
            let forward = stop.clone();
            let forwarding = tokio::spawn(async move {
                while outer.changed().await.is_ok() { if *outer.borrow() { let _ = forward.send(true); return; } }
            });
            let watch = command.environment.get(super::owned_directories::BUILD_ENV)
                .map(|dir| self.watch_build_cap(binding, Path::new(dir), reserved, stop));
            ((watch, forwarding), stopped)
        };
        // A named tree is one people edit in: what a Run gate changes there is noted as it runs, so a crash that
        // stops the run can name what changed while the gate ran (ov-979). They are only named, never cleared.
        let ledger = (binding.effect.tree.is_some() && matches!(binding.effect.kind, EffectKind::Execute(StageKind::Run)))
            .then(|| self.gate_files_path(binding));
        let looking = match &ledger {
            Some(ledger) => {
                named_tree::begin_gate(&self.tree(binding), ledger, &binding.effect.run, binding.effect.candidate.as_deref()).await?;
                let (tree, ledger) = (self.tree(binding), ledger.clone());
                Some(tokio::spawn(async move { loop {
                    tokio::time::sleep(named_tree::GATE_LOOK).await;
                    if let Err(error) = named_tree::note_gate_files(&tree, &ledger).await {
                        tracing::warn!(%error, "the gate's changes could not be noted");
                    }
                }}))
            }
            None => None,
        };
        let mut timed_out = false;
        let exit = async {
            if self.is_native_agent(binding) {
                if let Some(view) = &view { command.argv = view.wrap(&command.argv); }
                return self.run_native(binding, &command, cancel).await;
            }
            let owner = matches!(binding.effect.kind,
                EffectKind::Execute(StageKind::Run | StageKind::Build | StageKind::Review(Reviewer::Dispatch)))
                .then(|| self.owner_path(binding));
            let builder = matches!(binding.effect.kind, EffectKind::Execute(StageKind::Build))
                .then(|| self.yielding.for_ticket(&binding.workspace, &binding.effect.item));
            let tree = self.tree(binding);
            let process = super::command_runner::run(super::command_runner::CommandRun { tree: &tree, argv: &command.argv,
                environment: &command.environment, log: &log, limit: Duration::from_millis(command.timeout_ms), cancel,
                owner: owner.as_deref(), builder, view: view.as_ref() });
            let logs = command.environment.get("FARCOOLER_LANE_GATE_LOG_DIR").filter(|_| landing_gate).map(Path::new);
            let exit = tokio::select! {
                exit = process => exit,
                never = super::execution::watch_landing_progress(&binding.workspace, logs) => match never {},
            };
            match exit {
                Ok(exit) => Ok(exit),
                // The deadline killed a now-quiescent group. Retain that answer so recovery sees a failure.
                Err(failure) if owner.is_some() && failure.retry_safe && failure.error.kind() == std::io::ErrorKind::TimedOut => {
                    timed_out = true;
                    Ok(ProcessExit { code: None, cancelled: false })
                }
                Err(failure) if failure.retry_safe => Err(Error::Io(failure.error)),
                Err(failure) => {
                    tracing::warn!(error = %failure.error, "configured process settlement remains unproved");
                    Err(Error::Refused("configured process settlement remains unproved"))
                }
            }
        }.await;
        // A native agent's VMs are stopped as its hold ends it; a command's, once it has returned.
        if !self.is_native_agent(binding) && exit.is_ok() {
            self.stop_step_machines(binding).await;
            self.record_unstopped_machines(binding);
        }
        capped.1.abort();
        drop(capped.0);
        // However the gate ended, its ledger goes with it; only a crash leaves one behind.
        if let Some(looking) = looking { looking.abort(); let _ = looking.await; }
        if self.unstarted_path(binding).try_exists()? { return Ok(None); }
        // The view is made in the process that was started, so it can fail there too: before the step's command, which then
        // judged nothing. Its exit code is no answer about the candidate (ov-2140). One that ran out of its time
        // says that instead.
        if let Ok(ended) = &exit && !timed_out && !ended.cancelled && ended.code != Some(0)
            && let Some(unstarted) = view.as_ref().and_then(|view| view.unstarted()) {
            let why = match unstarted {
                Unstarted::NoCommand(why) => format!("The step didn't start, because its command couldn't be run: {}.", why.trim_end_matches('.')),
                Unstarted::NoView(why) => unhidden(&if why.is_empty() { self.bwraps_reason(binding) } else { why }),
            };
            if let Some(ledger) = &ledger { named_tree::end_gate(ledger)?; }
            return Ok(Some(self.keep_unstarted(binding, why)));
        }
        if let Err(error @ Error::Refused(_)) = exit { return Err(error); }
        if let Ok(exit) = &exit {
            let interrupted = exit.code.is_none() && exit.cancelled
                && self.runner_interrupted.load(std::sync::atomic::Ordering::SeqCst);
            let (argv, environment) = if self.is_native_agent(binding) {
                let pinned = self.bound_command(binding, false, true)?;
                (pinned.argv, pinned.environment)
            } else { (command.argv, pinned_environment) };
            // In the log before its digest is taken, so the landing's record keeps them.
            let notes = gate.as_ref().map(|gate| gate.notes().read()).unwrap_or_default();
            if !notes.is_empty() {
                let mut kept = self.bytes(&log)?;
                if !kept.is_empty() && !kept.ends_with(b"\n") { kept.push(b'\n'); }
                kept.extend(notes.iter().flat_map(|note| [note.as_bytes(), b"\n"].concat()));
                crate::effect_runner::save_tail(&log, &kept)?;
            }
            self.write_process_fact(binding, argv, environment, exit.code, interrupted, timed_out)?;
        }
        if let Some(ledger) = &ledger { named_tree::end_gate(ledger)?; }
        exit.map(|_| None)
    }
    fn write_process_fact(&self, binding: &Binding, argv: Vec<String>, environment: std::collections::BTreeMap<String, String>,
        exit: Option<i32>, interrupted: bool, timed_out: bool) -> Result<()> {
        let log = self.process_log(binding);
        let fact = ProcessFact { binding: binding.clone(), argv, environment, managed_build: true,
            exit, interrupted, timed_out, log_path: Some(log.clone()), log_digest: digest(&self.bytes(&log)?) };
        durable(&self.fact_path(binding), &serde_json::to_vec(&fact)?)
    }
    pub(in crate::workflow_runtime) fn effect_pending(&self, binding: &Binding) -> Result<bool> {
        Ok(self.state(&binding.workspace)?.is_some_and(|state| state.items.get(&binding.effect.item)
            .is_some_and(|item| item.pending.as_ref() == Some(&binding.effect.id))))
    }
    pub(in crate::workflow_runtime) fn check_binding(&self, workspace: &str, binding: &Binding) -> Result<()> {
        if binding.workspace != workspace || !self.resource_matches(workspace, &binding.effect)
            || binding.base != self.item_base(workspace, &binding.effect)? {
            return Err(Error::Refused("foreign coding binding"));
        }
        let state = self.state(workspace)?.ok_or(Error::Refused("missing workspace"))?;
        let item = state.items.get(&binding.effect.item).ok_or(Error::Refused("missing item"))?;
        self.validate_item_definition(item)?;
        if let EffectKind::Execute(_) = &binding.effect.kind {
            if !item.definition.stages.iter().any(|s| s.operation == binding.effect.operation) {
                return Err(Error::Refused("foreign coding operation"));
            }
        }
        Ok(())
    }
    async fn stop_coding(&self, binding: &Binding, operation: &str) -> Result<Outcome> {
        let effects = self.store.workflow_outbox(&binding.workspace)?;
        let original = effects.iter().find(|s| s.effect.id == operation)
            .ok_or(Error::Refused("missing original coding operation"))?;
        if original.dispatch_state == "suppressed" || original.resource_generation.is_none() {
            return self.stop(&binding.workspace, binding, operation);
        }
        if !matches!(original.effect.kind, EffectKind::Execute(_)) {
            return Err(Error::Refused("stop cannot settle another stop"));
        }
        let original_binding = Binding::new(&binding.workspace, &original.effect,
            original.resource_generation.ok_or(Error::Refused("missing original generation"))?,
            binding.iteration, &binding.base);
        // Provision's settlement proves its bounded Git operation returned. Cancellation only needs
        // that proof: a tree moved or edited afterwards need not still qualify as a candidate (ov-1074).
        // No missing receipt is inferred from the tree, and no worktree or branch is changed here.
        if original.effect.kind == EffectKind::Execute(StageKind::Provision)
            && self.git_settlement(&original_binding).try_exists()? {
            self.check_binding(&binding.workspace, &original_binding)?;
            let settlement: GitSettlement = serde_json::from_slice(&self.bytes(&self.git_settlement(&original_binding))?)?;
            if settlement.binding != original_binding { return Err(Error::Refused("foreign Git settlement")); }
            return Ok(Outcome::Stopped { operation: operation.into(),
                receipt: digest(&("provision-quiescent/v1", binding, &original_binding)) });
        }
        if let Some(check) = self.review_check(&original_binding) {
            if !crate::effect_runner::Owner::reap(&self.owner_path(&check)).await? {
                return Err(Error::Refused("the parallel gate's process could not be ended"));
            }
        }
        if self.is_native_agent(&original_binding) && !self.fact_path(&original_binding).try_exists()?
            && !self.unstarted_path(&original_binding).try_exists()? {
            self.settle_interrupted_native(&original_binding, None, false).await?;
        }
        // A Land or CI step that ended while it waited for the remote left nothing to settle (ov-2329).
        if self.never_began(&original_binding)? {
            return Ok(Outcome::Stopped { operation: operation.into(), receipt: digest(&("never-began/v1", binding, &original_binding)) });
        }
        // Reconcile the original facts even if Cancel fenced its Observe or a
        // crash lost its journal. Never execute it, and never infer that external
        // acceptance was undone. Box breaks the Stop -> original reconciliation
        // recursion; original is required to be Execute above.
        let reconciled = Box::pin(self.reconcile_coding(&original_binding)).await;
        let outcome = match reconciled {
            Ok(outcome) if outcome != Outcome::Uncertain => outcome,
            other => {
                // Cancellation needs quiescence, not a successful answer from CI, a reviewer or a dirty tree.
                // Limit this to process stages: an unknown push/landing acceptance still needs reconciliation.
                if matches!(original.effect.kind, EffectKind::Execute(StageKind::Build | StageKind::Check
                    | StageKind::Run | StageKind::Review(_) | StageKind::Ci)) {
                    let raw = match self.settled_process(&original_binding) {
                        Ok((_, raw)) => raw,
                        // A fact proves the process ended even when the settings it ran under were re-pinned since,
                        // which reads as a mismatch: cancelling needs only that it ended (ov-1301).
                        Err(error) => self.ended_process(&original_binding).map_err(|_| error)?,
                    };
                    return Ok(Outcome::Stopped { operation: operation.into(),
                        receipt: digest(&("coding-quiescent/v1", binding, &original_binding, digest(&raw))) });
                }
                return match other { Err(error) => Err(error), _ => Err(Error::Refused("original coding acceptance remains unknown")) };
            }
        };
        Ok(Outcome::Stopped { operation: operation.into(), receipt: digest(&("coding-quiescent/v1", binding, &original_binding, outcome)) })
    }
    /// End a native agent whose turn was never settled, and write the process fact its settlement implies.
    async fn settle_interrupted_native(&self, binding: &Binding, completed: Option<bool>, restarting: bool) -> Result<()> {
        let completed = self.cancel_interrupted_native(binding, completed).await?;
        self.write_native_fact(binding, completed, restarting)
    }
    pub(in crate::workflow_runtime) fn write_native_fact(&self, binding: &Binding, completed: Option<bool>, restarting: bool) -> Result<()> {
        let command = self.bound_command(binding, false, true)?;
        self.write_process_fact(binding, command.argv, command.environment,
            completed.map(|passed| if passed { 0 } else { 1 }), restarting && completed.is_none(), false)
    }
    async fn provision_checkout(&self, workspace: &str, binding: &Binding, tree: &Path) -> Result<Option<String>> {
        if binding.effect.reuse_checkout {
            self.verify_tree_identity(binding).await?;
        } else {
            match &binding.effect.tree {
                Some(named) => match self.provision_named(workspace, binding, named).await {
                    // A refusal said as a sentence comes before anything is made (an adopted tree with changes, or
                    // a pane still in it): the step fails with it, kept so a restart reads it (ov-1074).
                    Err(Error::Domain(refused)) => {
                        return Ok(Some(refused.to_string()));
                    }
                    Ok(false) => {}
                    Ok(true) => self.note_made(workspace, &binding.effect, tree).await,
                    Err(error) => return Err(error),
                },
                None => {
                    let branch = adapters::private_branch(workspace, &binding.effect);
                    if let Err(error) = crate::git::create_worktree_with(&self.repository(), &branch, &binding.base, tree, true).await {
                        // Nothing made fails the step with a sentence (ov-1220); git's own reason is in the warning just above.
                        tracing::warn!(item = %binding.effect.item, %error, "worktree provisioning failed");
                        return match named_tree::unmade(&self.repository(), tree, Some(&branch), error, "configured worktree provisioning uncertain").await {
                            Error::Domain(refused) => Ok(Some(refused.to_string())),
                            uncertain => Err(uncertain),
                        };
                    }
                    self.note_made(workspace, &binding.effect, tree).await;
                }
            }
        }
        spotlight::exclude_builds(tree).await;
        Ok(None)
    }

    pub(in crate::workflow_runtime) async fn execute_coding(&self, workspace: &str, binding: &Binding,
        cancel: tokio::sync::watch::Receiver<bool>) -> Result<Outcome> {
        self.check_binding(workspace, binding)?;
        if let EffectKind::Stop { operation } = &binding.effect.kind { return self.stop_coding(binding, operation).await; }
        let done = self.execute_stage(workspace, binding, cancel).await;
        if done.is_err() { self.note_refused_unbegun(binding); }
        done
    }
    async fn execute_stage(&self, workspace: &str, binding: &Binding, cancel: tokio::sync::watch::Receiver<bool>) -> Result<Outcome> {
        self.coding.as_ref().ok_or(Error::Refused("missing coding config"))?.validate()?;
        self.validate_item_definition(&self.state(workspace)?.ok_or(Error::Refused("missing workspace"))?.items[&binding.effect.item])?;
        let tree = self.tree(binding);
        let EffectKind::Execute(kind) = &binding.effect.kind else { unreachable!() };
        let waiting = cancel.clone();
        match kind {
            StageKind::Provision => {
                // The pinned base is a hash the remote answered at Start; its objects are fetched here, in the effect (ov-1058).
                // A download that fails has made nothing: the step fails with the sentence, kept so a restart reads it.
                let log = self.root.join("receipts").join(format!("{}.provision.fetch.output", digest(&binding.effect)));
                if let Err(why) = self.ensure_start_objects(&binding.base, &log).await {
                    return self.refuse_unstarted(binding, why);
                }
                let provisioned = crate::git::PROVISION_WRITERS.scope(self.provision_lock_path(&binding.effect),
                    self.provision_checkout(workspace, binding, &tree)).await?;
                let _quiescent = crate::git::wait_provision_lock(&self.provision_lock_path(&binding.effect),
                    tokio::time::Instant::now() + crate::git::timeout()).await?;
                if let Some(why) = provisioned {
                    return self.refuse_unstarted(binding, why);
                }
                self.record_git_settlement(binding)?;
            },
            StageKind::AwaitBase | StageKind::Fold | StageKind::Push | StageKind::AwaitCi | StageKind::RerunCi | StageKind::Route
                | StageKind::PushCandidate => return self.execute_verb(binding, kind, cancel).await,
            StageKind::PushBranch | StageKind::OpenPr | StageKind::PrReady | StageKind::AwaitPr =>
                return self.execute_pr_verb(binding, kind, cancel).await,
            StageKind::Build | StageKind::Check | StageKind::Run | StageKind::Review(_) | StageKind::Ci => {
                if matches!(kind, StageKind::Review(_)) {
                    match self.pin_review_base(binding, &cancel).await {
                        Ok(BasePin::Pinned) => {}
                        Ok(BasePin::Cancelled) => return Ok(Outcome::Interrupted),
                        Ok(BasePin::Unread(why)) => return self.refuse_unstarted(binding, why),
                        Err(error) => {
                            tracing::warn!(effect = %binding.effect.id, %error, "review base could not be pinned");
                            return self.refuse_unstarted(binding, format!("Could not determine the review base from the landing target: {error}."));
                        }
                    }
                }
                // Nothing has launched, so a remote that stays away fails the step, and a stop only interrupts it (ov-2329).
                if matches!(kind, StageKind::Ci) && let Err(stopped) = self.verify_landing(binding, Some(&cancel)).await? {
                    return Ok(stopped.outcome());
                }
                // A repeated Run may still have a writer. Check before touching its tree:
                // even a preparation failure cannot authorize a retry of that invocation.
                if matches!(kind, StageKind::Run) && self.process_log(binding).try_exists()? {
                    return Err(Error::Refused("configured process already has launch evidence"));
                }
                // Nothing in preparation launches a gate process. A group's private tree can
                // safely retry these failures; errors after launch still need ownership settlement.
                let prepared = async {
                    // A missing engine tree is infrastructure damage. Restore the exact folded commit,
                    // never re-fold members against a newer base or recreate a person's named tree.
                    // An empty folder is a missing tree: the daemon makes one just before `worktree add` starts, for git to
                    // be let write there, and may end in between (`crate::git_writes`).
                    let group_gate = matches!(kind, StageKind::Run) && !binding.effect.members.is_empty();
                    if group_gate && binding.effect.tree.is_none() && std::fs::remove_dir(&tree).is_ok() {
                        tracing::warn!(tree = %tree.display(), "a landing gate's tree was an empty folder; restoring it");
                    }
                    if group_gate && !tree.try_exists()? {
                        let candidate = binding.effect.candidate.as_deref().filter(|c| sha(c))
                            .ok_or(Error::Refused("missing gate candidate"))?;
                        self.git_recorded(binding, &self.repository(), &["worktree", "prune"]).await?;
                        let branch = adapters::private_branch(&binding.workspace, &binding.effect);
                        let exists = self.try_git(binding, &self.repository(),
                            &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).await?.0;
                        if exists {
                            self.git_recorded(binding, &self.repository(),
                                &["worktree", "add", &tree.to_string_lossy(), &branch]).await?;
                        } else {
                            self.git_recorded(binding, &self.repository(),
                                &["worktree", "add", "-b", &branch, &tree.to_string_lossy(), candidate]).await?;
                        }
                    }
                    spotlight::exclude_builds(&tree).await;
                    if matches!(kind, StageKind::Run) && tree.try_exists()? { self.settle_run_tree(binding, &tree).await?; }
                    if !matches!(kind, StageKind::Build) { self.ready_for_review(binding, &tree).await?; }
                    if matches!(kind, StageKind::Review(Reviewer::Agent)) {
                        self.choose_review_model(binding, &tree).await?;
                        self.new_review_launch(binding)?;
                    }
                    if matches!(kind, StageKind::Build | StageKind::Review(Reviewer::Agent)) { self.install_codex_hooks(binding, &tree).await?; }
                    self.coding_command(binding)
                }.await;
                let command = match prepared {
                    Ok(command) => command,
                    Err(error) if matches!(kind, StageKind::Run) && !binding.effect.members.is_empty()
                        && binding.effect.tree.is_none() => {
                        tracing::warn!(%error, "landing gate preparation failed");
                        return Ok(Outcome::SafeFailure);
                    }
                    // A review the engine can't confine (another agent, or a check beside it) fails with the reason,
                    // once (ov-1947).
                    Err(Error::Refused(why)) if super::review_shell::is_review_refusal(why) =>
                        return Ok(Outcome::SafeFailureBecause(why.into())),
                    Err(error) => return Err(error),
                };
                // Nothing has launched: the build waits on the ticket, and the runner offers it again (ov-1516).
                // Nor may anything launch that would see the owner's GitHub login (ov-2140).
                if let Some(why) = self.view_refusal(kind).await? { return Ok(Outcome::SafeFailureBecause(why.into())); }
                // Its target_cap_gb is set aside as the space is checked, so builds dispatched together see each other
                // (ov-1776). Any return before the step runs gives it back.
                let reserved = if matches!(kind, StageKind::Build) {
                    match self.reserve_build(&self.step_build_dir(binding)?, &tree)? {
                        Ok(reserved) => Some(reserved),
                        Err(free) => return Ok(Outcome::ResourceHold(self.low_disk(free))),
                    }
                } else { None };
                // Nor while this user is near its process limit, where tmux and git would fail to start (ov-1501). A
                // landing check is its group's gate; other steps can't be held, so they start as before.
                let holdable = matches!(kind, StageKind::Build | StageKind::Check)
                    || (matches!(kind, StageKind::Run) && !binding.effect.members.is_empty());
                if holdable && let Some(headroom) = self.short_of_processes() {
                    return Ok(Outcome::ResourceHold(builder_resources::few_processes(headroom)));
                }
                if let Some(check) = self.review_check(binding) {
                    self.pin_review_check_base(binding, &check)?;
                    let check_command = self.coding_command(&check)?;
                    // No cleanup while the reviewer reads: both see the same candidate. Both futures are
                    // drained even on failure, so neither writer survives the stage's result.
                    let (review, gate) = tokio::join!(
                        self.run_coding(binding, &binding.effect.id, command, reserved, cancel.clone()),
                        self.run_coding(&check, &binding.effect.id, check_command, None, cancel));
                    if let Some(why) = review?.or(gate?) { return Ok(Outcome::SafeFailureBecause(why)); }
                } else {
                    match self.run_coding(binding, &binding.effect.id, command, reserved, cancel).await {
                        Ok(None) => {}
                        Ok(Some(why)) => return Ok(Outcome::SafeFailureBecause(why)),
                        // run_coding exposes I/O as retryable only before launch or after quiescence.
                        Err(Error::Io(_)) if matches!(kind, StageKind::Run) => return Ok(Outcome::SafeFailure),
                        Err(error) => return Err(error),
                    }
                }
            }
            StageKind::Land => {
                self.record_land_unsent(binding)?;
                self.verify_candidate(binding, &tree).await?;
                let candidate = binding.effect.candidate.as_deref().ok_or(Error::Refused("missing landing candidate"))?;
                // A direct land on this machine records itself by moving the local landing ref on from the base. A network
                // landing writes no ref in the shared repository, whose main is its owner's (ov-1058 review).
                let local = self.coding.as_ref().and_then(|c| c.landing.as_ref()).is_none_or(|l| super::coding::landing_url(l).is_none());
                if local && adapters::git(&self.repository(), &["rev-parse", self.landing_ref()]).await? != binding.base {
                    return Err(Error::Refused("the local landing branch isn't at the ticket's base"));
                }
                if let Some(unsent) = self.land_remote(binding, cancel).await? { return Ok(unsent); }
                if local {
                    self.git_recorded(binding, &self.repository(), &["update-ref", "-m", &format!("workflow:{}", digest(binding)),
                        self.landing_ref(), candidate, &binding.base]).await?;
                }
            }
            _ => return Err(Error::Refused("unsupported configured stage")),
        }
        if matches!(kind, StageKind::Land) {
            self.record_git_settlement(binding)?;
        }
        self.reconcile_waiting(binding, Some(&waiting)).await
    }
    /// A gate's answer. It judges the candidate commit: a nonzero exit, or a tree the gate changed, is
    /// the candidate failing (`rejected`, which the definition routes: retry, split or fail). It is never
    /// a reason to leave the target stuck. With no fact the gate died with the daemon: whatever of it
    /// still runs is ended, and the step runs anew on a clean tree.
    async fn reconcile_run(&self, binding: &Binding, resume_review: bool) -> Result<Outcome> {
        if let Some(why) = self.why_unstarted(binding)? { return Ok(Outcome::SafeFailureBecause(why)); }
        let raw = match self.bytes(&self.fact_path(binding)) {
            Ok(raw) => raw,
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                // The log is created before spawn. Without an owner record, a crash or failed
                // owner write may have left a process we cannot identify; absence is no proof.
                if self.process_log(binding).try_exists()? && !self.owner_path(binding).try_exists()? {
                    return Err(Error::Refused("the gate launch has no ownership receipt"));
                }
                if !crate::effect_runner::Owner::reap(&self.owner_path(binding)).await? {
                    return Err(Error::Refused("the gate's process could not be ended"));
                }
                return Ok(if resume_review { Outcome::Interrupted } else { Outcome::SafeFailure });
            }
            Err(error) => return Err(error),
        };
        let fact: ProcessFact = serde_json::from_slice(&raw)?;
        let command = self.bound_command(binding, false, fact.managed_build)?;
        if fact.binding != *binding || fact.argv != command.argv || fact.environment != command.environment
            || fact.log_digest != digest(&self.bytes(&self.process_log(binding))?) {
            return Err(Error::Refused("configured process receipt mismatch"));
        }
        if resume_review && fact.interrupted && fact.exit.is_none() {
            return Ok(Outcome::Interrupted);
        }
        // Killed, timed out or cancelled: no verdict on the candidate.
        let Some(code) = fact.exit else { return Ok(Outcome::SafeFailure); };
        let candidate = binding.effect.candidate.clone().filter(|c| sha(c)).ok_or(Error::Refused("missing candidate"))?;
        let log = self.bytes(&self.process_log(binding))?;
        let log = String::from_utf8_lossy(&log);
        if !self.tree(binding).try_exists()?
            || (code != 0 && (log.contains("No space left on device") || log.contains("ENOSPC"))) {
            return Ok(Outcome::SafeFailure);
        }
        if code == 75 && !binding.effect.members.is_empty() {
            let reason = log.lines().find(|line| line.contains("resource hold:"))
                .unwrap_or("resource hold: gate resources are temporarily unavailable.");
            let reason: String = reason.chars().filter(|c| !c.is_control()).take(1000).collect();
            return Ok(Outcome::ResourceHold(format!("resource hold: {reason}")));
        }
        if code != 0 && !binding.effect.members.is_empty()
            && let Some(said) = log.lines().find_map(|line| line.strip_prefix("lane-gate: self-tests held: ")) {
            return Ok(Outcome::SelfTestsHeld(said.chars().filter(|c| !c.is_control()).take(500).collect()));
        }
        if code != 0 && !binding.effect.members.is_empty()
            && let Some(reason) = log.lines().find_map(|line| line.strip_prefix("lane-gate: step timed out: ")) {
            let reason: String = reason.chars().filter(|c| !c.is_control()).take(500).collect();
            return Ok(Outcome::SafeFailureBecause(format!("{} {reason}", farcooler_workflow::LANDING_CHECK_TIMEOUT)));
        }
        let unchanged = code == 0 && self.verify_candidate(binding, &self.tree(binding)).await.is_ok();
        let manifest = digest(&(binding, &candidate, &raw, unchanged));
        let receipt = if unchanged { digest(&("coding-receipt/v1", &manifest)) }
            else { format!("{}.json", digest(&binding.effect)) };
        let evidence = Evidence { candidate, manifest, receipt, policy_pin: binding.effect.policy_pin.clone() };
        Ok(if unchanged { Outcome::Passed(evidence) } else {
            // Read the digest-verified log, never a renderer's guess at a receipt path. The command
            // gate is the job; the failing step, else the earliest error line, is its failure context.
            let log = self.bytes(&self.process_log(binding))?;
            let output = String::from_utf8_lossy(&log);
            let step = super::gate_failure::failing_step(&output, &self.process_log(binding));
            let said = || output.lines().filter(|l| !super::gate_failure::preamble(l));
            let first = step.as_deref().or_else(|| said().find(|line| {
                let lower = line.to_ascii_lowercase();
                lower.contains("error") || lower.contains("failed") || lower.contains("failure")
            })).or_else(|| said().find(|l| !l.trim().is_empty()))
                .unwrap_or("The gate changed its candidate or exited unsuccessfully.");
            let plain = |s: &str, limit| s.chars().filter(|c| !c.is_control()).take(limit).collect::<String>();
            let failure = farcooler_workflow::GroupFailure {
                job: plain(&command.argv.join(" "), 256), first_line: plain(first, 1000), split: false,
            };
            if binding.effect.members.is_empty() {
                return Ok(Outcome::RejectedWithDetails(evidence, failure));
            }
            let diagnostics = gate_diagnostics(&output);
            let mut members = Vec::new();
            let effects = self.store.workflow_outbox(&binding.workspace)?;
            for member in &binding.effect.members {
                // Compare with the member's own pinned provision base, never with another ticket's
                // candidate or the folded result. Reconciliation uses the same immutable outbox.
                let Some(original) = effects.iter().rev().find(|s| s.effect.item == member.item
                    && s.effect.candidate.as_ref() == Some(&member.candidate)) else { continue };
                let base = self.item_base(&binding.workspace, &original.effect)?;
                let paths = self.git_recorded(binding, &self.repository(), &["-c", "core.quotepath=off", "diff",
                    "--name-only", "--no-renames", "-z", &base, &member.candidate]).await?;
                if paths.split('\0').filter(|p| !p.is_empty()).any(|p| diagnostic_names(&diagnostics, p)) {
                    members.push(member.item.clone());
                }
            }
            let brief = bounded_gate_brief(&format!("Landing gate failed: {}", failure.job), &diagnostics);
            Outcome::GateRejected { evidence, members, brief, failure }
        })
    }
    pub(in crate::workflow_runtime) async fn verify_tree(&self, binding: &Binding) -> Result<String> {
        let candidate = self.verify_tree_identity(binding).await?;
        let tree = self.tree(binding);
        let changed = self.tree_changes(binding, &tree).await?;
        if !changed.is_empty() {
            let shown = changed.iter().take(3).map(String::as_str).collect::<Vec<_>>().join(", ");
            let more = if changed.len() > 3 { format!(" and {} more", changed.len() - 3) } else { String::new() };
            return Err(Error::Domain(farcooler_core::error::DomainError::refused(format!(
                "The worktree has changes that aren't committed: {shown}{more}. Commit them to its branch or discard them, then start the run again."))));
        }
        Ok(candidate)
    }
    pub(in crate::workflow_runtime) async fn verify_tree_identity(&self, binding: &Binding) -> Result<String> {
        let tree = self.tree(binding);
        let common = self.git_recorded(binding, &tree, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).await?;
        if Path::new(&common).canonicalize()? != self.repository().join(".git").canonicalize()? {
            return Err(Error::Refused("worktree belongs to another repository"));
        }
        let candidate = self.git_recorded(binding, &tree, &["rev-parse", "HEAD"]).await?;
        if !sha(&candidate) { return Err(Error::Refused("invalid candidate SHA")); }
        let branch = self.git_recorded(binding, &tree, &["symbolic-ref", "HEAD"]).await?;
        let owned = binding.effect.tree.as_ref().map_or_else(|| adapters::private_branch(&binding.workspace, &binding.effect), |t| t.branch.clone());
        if branch != format!("refs/heads/{owned}") {
            return Err(Error::Refused("worktree branch is not owned by this item"));
        }
        Ok(candidate)
    }
    /// Whether `commit` has `ancestor` in its history. Git says no with exit 1; any other failure answers nothing.
    async fn is_ancestor(&self, binding: &Binding, tree: &Path, ancestor: &str, commit: &str) -> Result<bool> {
        match self.try_git_output(binding, tree, &["merge-base", "--is-ancestor", ancestor, commit]).await?.code {
            Some(0) => Ok(true),
            Some(1) => Ok(false),
            _ => Err(Error::Refused("git refused; inspect raw receipt")),
        }
    }
    /// A build must leave a clean tree with a commit beyond the run's base. Work committed by an interrupted
    /// attempt remains valid when a retry has nothing further to commit.
    pub(in crate::workflow_runtime) async fn unfinished_build(&self, binding: &Binding, tree: &Path) -> Result<Option<String>> {
        let changed = self.tree_changes(binding, tree).await?;
        // Counted, not compared: an adopted branch can sit behind the base, with a different HEAD and nothing beyond it.
        let beyond = self.git_recorded(binding, tree, &["rev-list", "--count", &format!("{}..HEAD", binding.base)]).await?;
        let mut reasons = Vec::new();
        if beyond == "0" {
            reasons.push("The build ended without changes: it made no new commit.".to_string());
        }
        if !changed.is_empty() {
            let shown = changed.iter().take(3).map(String::as_str).collect::<Vec<_>>().join(", ");
            let (shown, _) = cut_at(&shown, 1000);
            let more = if changed.len() > 3 { format!(" and {} more", changed.len() - 3) } else { String::new() };
            reasons.push(format!("The build ended its turn with changes it hadn't committed: {shown}{more}. \
                They're still in its worktree, and the build carries on from them."));
        }
        Ok((!reasons.is_empty()).then(|| reasons.join("\n\n")))
    }
    async fn verify_landing(&self, binding: &Binding, waiting: Option<&tokio::sync::watch::Receiver<bool>>)
        -> Result<std::result::Result<(), super::remote_wait::Stopped>>
    {
        if let Err(stopped) = self.verify_remote_landing(binding, waiting).await? { return Ok(Err(stopped)); }
        // A network landing is read at the remote, which `verify_remote_landing` just did. The shared repository's
        // own main is its owner's and is not moved by a landing, so it says nothing about this one (ov-1058 review).
        if self.coding.as_ref().and_then(|c| c.landing.as_ref()).is_some_and(|l| super::coding::landing_url(l).is_some()) { return Ok(Ok(())); }
        // Another item may have landed on top since; this item's candidate only has to be in
        // the ref's history, not be its tip.
        let candidate = binding.effect.candidate.as_deref().unwrap_or("");
        if !sha(candidate) || self.git_recorded(binding, &self.repository(),
            &["merge-base", "--is-ancestor", candidate, self.landing_ref()]).await.is_err() {
            return Err(Error::Refused("landed SHA differs from CI candidate"));
        }
        Ok(Ok(()))
    }
    /// Reconcile facts only. This function can never spawn an adapter command.
    pub(in crate::workflow_runtime) async fn reconcile_coding(&self, binding: &Binding) -> Result<Outcome> {
        self.reconcile_waiting(binding, None).await
    }
    /// `reconcile_coding` at the end of a step's own run, which waits out a remote that doesn't answer until `waiting` stops.
    async fn reconcile_waiting(&self, binding: &Binding, waiting: Option<&tokio::sync::watch::Receiver<bool>>) -> Result<Outcome> {
        self.check_binding(&binding.workspace, binding)?;
        if let Some(check) = self.review_check(binding) {
            let pending = self.effect_pending(binding)?;
            let (review, gate) = tokio::join!(self.reconcile_coding_single(binding, waiting), self.reconcile_run(&check, pending));
            let (review, gate) = (review?, gate?);
            return Ok(match (review, gate) {
                (Outcome::Passed(mut evidence), Outcome::Passed(gate)) => {
                    evidence.manifest = digest(&("parallel-review/v1", &evidence, gate));
                    evidence.receipt = digest(&("coding-receipt/v1", &evidence.manifest));
                    Outcome::Passed(evidence)
                }
                (Outcome::Passed(_), other) => other,
                (other, _) => other,
            });
        }
        self.reconcile_coding_single(binding, waiting).await
    }
    async fn reconcile_coding_single(&self, binding: &Binding, waiting: Option<&tokio::sync::watch::Receiver<bool>>) -> Result<Outcome> {
        if let EffectKind::Stop { operation } = &binding.effect.kind { return self.stop_coding(binding, operation).await; }
        let EffectKind::Execute(kind) = &binding.effect.kind else { unreachable!() };
        if super::coding_verbs::is_verb(kind) { return self.reconcile_verb(binding, kind).await; }
        if matches!(kind, StageKind::Run) { return self.reconcile_run(binding, false).await; }
        let mut facts = Vec::new();
        let mut check_rejection = None;
        if matches!(kind, StageKind::Provision | StageKind::Build | StageKind::Check | StageKind::Review(_))
            && let Some(why) = self.why_unstarted(binding)? { return Ok(Outcome::SafeFailureBecause(why)); }
        // The runner stopped, or the step was cancelled, while the review's base was being read (ov-1787).
        // So for a Land or CI step during its wait for the remote (ov-2329).
        if self.review_never_launched(binding)? || self.cut_short_unbegun(binding)? { return Ok(Outcome::Interrupted); }
        if matches!(kind, StageKind::Provision) && !self.git_settlement(binding).try_exists()? {
            if let Some(tree) = &binding.effect.tree {
                // Older daemons refused this before touching the tree, but left no Unstarted receipt (ov-1122).
                // Recover the exact refusal without running Provision, even when its Stop is already Uncertain.
                if let Err(Error::Domain(refused)) = named_tree::check_base(binding, tree) {
                    return self.refuse_unstarted(binding, refused.to_string());
                }
            }
        }
        if matches!(kind, StageKind::Provision | StageKind::Land) {
            let raw = self.bytes(&self.git_settlement(binding))?;
            let settlement: GitSettlement = serde_json::from_slice(&raw)?;
            if settlement.binding != *binding { return Err(Error::Refused("foreign Git settlement")); }
            facts.extend(raw);
        }
        if matches!(kind, StageKind::Build | StageKind::Check | StageKind::Run | StageKind::Review(_) | StageKind::Ci) {
            if kind.resumes_after_runner_restart() && !self.fact_path(binding).try_exists()? {
                if self.is_native_agent(binding) {
                    if !self.recover_native_result(binding).await? {
                        // A recorded verdict or a retained native settlement takes precedence over a restart.
                        let verdict = self.recorded_verdict(binding);
                        let pending = self.effect_pending(binding)?;
                        self.settle_interrupted_native(binding, verdict.then_some(true), pending).await?;
                    }
                } else if self.owner_path(binding).try_exists()? {
                    if !crate::effect_runner::Owner::reap(&self.owner_path(binding)).await? {
                        return Err(Error::Refused("the interrupted process could not be ended"));
                    }
                    let command = self.bound_command(binding, false, true)?;
                    self.write_process_fact(binding, command.argv, command.environment, None, true, false)?;
                }
            }
            let (fact, raw) = self.settled_process(binding)?;
            if kind.resumes_after_runner_restart() && fact.interrupted && fact.exit.is_none() && self.effect_pending(binding)? {
                return Ok(Outcome::Interrupted);
            }
            if self.is_native_agent(binding) {
                if let Some(reason) = self.verify_native_settlement(binding, fact.exit)? {
                    return Ok(if reason == super::coding_native::BUILD_STARTUP_TIMEOUT && *kind == StageKind::Build {
                        Outcome::BuildStartupTimeout
                    } else { Outcome::SafeFailureBecause(reason) });
                }
            }
            if fact.exit != Some(0) {
                // A routed ticket check can reject a candidate using its settled diagnostic.
                // Interruptions and legacy checks keep their existing retry behavior.
                let routed_check = fact.exit.is_some() && matches!(kind, StageKind::Check)
                    && self.state(&binding.workspace)?.is_some_and(|state| {
                        state.items.get(&binding.effect.item)
                            .filter(|item| item.group_of.is_none() && item.pending.as_ref() == Some(&binding.effect.id))
                            .and_then(|item| item.definition.stages.get(item.stage))
                            .is_some_and(|stage| stage.routes.contains_key("rejected"))
                    });
                // A bare failure told the orchestrator nothing (ov-1593): say how the process ended.
                if !routed_check {
                    return Ok(match self.exit_reason(binding, fact.exit, fact.timed_out) {
                        Some(reason) => Outcome::SafeFailureBecause(reason),
                        None => Outcome::SafeFailure,
                    });
                }
                let output = self.bytes(&self.process_log(binding))?;
                let command = fact.argv.join(" ");
                let (job, _) = cut_at(&command, 256);
                check_rejection = Some(bounded_gate_brief(&format!("Check failed: {job}"),
                    &String::from_utf8_lossy(&output)));
            }
            facts.extend(raw);
        }
        let tree = self.tree(binding);
        // A build that ended its turn without committing has answered: it made no candidate (ov-1090). Its work stays
        // in the tree, and the step runs again there, so the next agent carries on from it. Never Uncertain: nothing
        // is unknown about a turn that has ended, and Uncertain held ov-1076's and ov-1084's work where no command reached.
        if matches!(kind, StageKind::Build) {
            if let Some(mut why) = self.unfinished_build(binding, &tree).await? {
                if self.is_native_agent(binding) {
                    if let Some(note) = self.last_message_note(binding)? { why.push_str(&format!("\n\n{note}")); }
                }
                return Ok(Outcome::SafeFailureBecause(why));
            }
        }
        let reused = matches!(kind, StageKind::Provision) && binding.effect.reuse_checkout;
        // An agent's verdict is about the candidate commit, and files its turn left beside it don't change that commit.
        // So they never stop the verdict being read: refusing it left ov-1585's and ov-1620's reviews Uncertain with no
        // reason, where neither retry nor send-back could reach them (ov-1626). What they are is said below instead.
        let agent_review = matches!(kind, StageKind::Review(Reviewer::Agent));
        let verified = if reused || agent_review { self.verify_tree_identity(binding).await } else { self.verify_tree(binding).await };
        let mut candidate = match verified {
            // A provisioned tree with someone's changes in it fails the step with the sentence, never Uncertain (ov-1074).
            Err(Error::Domain(refused)) if matches!(kind, StageKind::Provision) =>
                return Ok(Outcome::SafeFailureBecause(refused.to_string())),
            other => other?,
        };
        let leftovers = if agent_review { self.tree_changes(binding, &tree).await? } else { Vec::new() };
        let mut review_rejection = None;
        let mut passed = check_rejection.is_none();
        match kind {
            StageKind::Provision => {
                // An adopted branch starts at its own work (ov-968); the build brings it onto the base.
                let adopted = binding.effect.tree.as_ref().is_some_and(|t| t.adopted);
                if candidate != binding.base && !adopted && !reused { return Err(Error::Refused("provisioned base changed")); }
            }
            StageKind::Land => {
                self.verify_candidate(binding, &tree).await?;
                if let Err(stopped) = self.verify_landing(binding, waiting).await? { return Err(stopped.after_send("The landing couldn’t be confirmed.")); }
                if self.coding.as_ref().and_then(|c| c.landing.as_ref()).is_some_and(|l| super::coding::landing_url(l).is_some()) {
                    // A network landing's acceptance fact is its settlement file, which `verify_landing` just matched
                    // to this binding. No ref in the shared repository records it (ov-1058 review).
                    facts = self.bytes(&self.remote_fact(binding))?;
                } else {
                    let receipt = self.git_recorded(binding, &self.repository(), &["reflog", "show", "-1", "--format=%H:%gs", self.landing_ref()]).await?;
                    if receipt != format!("{}:workflow:{}", candidate, digest(binding)) {
                        return Err(Error::Refused("landing lacks matching Git acceptance fact"));
                    }
                    facts = receipt.into_bytes();
                }
            }
            StageKind::Build | StageKind::Check | StageKind::Run | StageKind::Review(_) | StageKind::Ci => {
                if matches!(kind, StageKind::Build) {
                    if candidate == binding.base || binding.effect.candidate.as_ref() == Some(&candidate) {
                        return Err(Error::Refused("harness did not produce a new candidate commit"));
                    }
                    // Git's "no" is an answer, the same at every look, so the step fails and runs again. Read as a failed
                    // command it left ov-1739 Uncertain for good (ov-1872).
                    if !self.is_ancestor(binding, &tree, &binding.base, &candidate).await? {
                        return Ok(Outcome::SafeFailureBecause(format!("The run's base {} isn't in the build's branch, so its \
                            commits can't be taken yet. They're still on the branch, and the next build carries on from them: \
                            it has to bring the branch onto that base.", binding.base)));
                    }
                    if let Some(previous) = &binding.effect.candidate
                        && !self.is_ancestor(binding, &tree, previous, &candidate).await? {
                        return Ok(Outcome::SafeFailureBecause(format!("The candidate {previous}, which this build was to carry \
                            on from, isn't in the build's branch any more, so its commits can't be taken. They're still on \
                            the branch.")));
                    }
                } else {
                    // An agent's review checks only its commit: its leftovers are named below, not refused.
                    if !agent_review { self.verify_candidate(binding, &tree).await?; }
                    else if let Some(reviewed) = binding.effect.candidate.as_ref().filter(|reviewed| **reviewed != candidate) {
                        // Its verdict was for a commit the branch no longer ends at, so it isn't taken.
                        return Ok(Outcome::LaunchRefused(with_leftovers(format!("The reviewing agent moved the branch: it \
                            ended its turn at {candidate}, not at {reviewed}, the commit it was reviewing, so its verdict \
                            isn't taken. Put the branch back and run the review again with `workflow retry`, or send the \
                            ticket back to its build with `workflow send-back` to carry on from the new commit."), &leftovers)));
                    }
                    candidate = binding.effect.candidate.clone().ok_or(Error::Refused("missing candidate"))?;
                }
                if matches!(kind, StageKind::Review(_) | StageKind::Ci) {
                    let agent = matches!(kind, StageKind::Review(Reviewer::Agent));
                    let path = self.provider_path(binding);
                    let raw = match self.bytes(&path) {
                        // An agent that ended its turn without a verdict gave none: it never passes, and it runs again (ov-969).
                        Err(Error::Io(error)) if agent && error.kind() == std::io::ErrorKind::NotFound =>
                            return Ok(Outcome::SafeFailureBecause(with_leftovers(
                                "The reviewing agent ended without recording a verdict.".into(), &leftovers))),
                        raw => raw?,
                    };
                    let config = self.coding.as_ref().ok_or(Error::Refused("missing config"))?;
                    if matches!(kind, StageKind::Review(_)) {
                        let receipt: CodingReviewReceipt = serde_json::from_slice(&raw)?;
                        let identity = if agent { Some(AGENT_REVIEWER) } else { config.reviewer.as_ref().map(|r| r.identity.as_str()) };
                        // An agent's verdict counts only as its step wrote it, for the key its brief gave (ov-1947).
                        if receipt.binding != digest(binding) || receipt.candidate != candidate
                            || Some(receipt.identity.as_str()) != identity || (agent && !self.sealed_verdict(binding, &receipt)) {
                            return Err(Error::Refused("foreign review receipt"));
                        }
                        passed = receipt.passed;
                        if !passed {
                            let summary = receipt.summary.filter(|text| farcooler_workflow::valid_rework_reason(text))
                                .unwrap_or_else(|| "The reviewer rejected the candidate.".into());
                            let name = path.file_name().expect("provider receipt filename").to_string_lossy().into_owned();
                            review_rejection = Some((with_leftovers(summary, &leftovers), name, receipt.broken));
                        } else if !leftovers.is_empty() && !binding.effect.rejected {
                            // A pass would carry them on toward landing, where a person meets them with no context. Another
                            // review would end the same way while they're there, so it fails now and spends no attempt.
                            return Ok(Outcome::LaunchRefused(format!("The reviewer passed the candidate, but its turn \
                                left changes that aren't committed in the worktree: {}. The pass isn't taken while they're \
                                there. Discard them, or commit them if they belong to the work; then run the review again \
                                with `workflow retry`, or send the ticket back to its build with `workflow send-back`.",
                                shown_changes(&leftovers))));
                        }
                    } else {
                        if let Err(stopped) = self.verify_landing(binding, waiting).await? { return Err(stopped.after_send("The landing couldn’t be confirmed.")); }
                        let receipt: CodingCiReceipt = serde_json::from_slice(&raw)?;
                        if receipt.binding != digest(binding) || receipt.repository != config.ci.repository {
                            return Err(Error::Refused("foreign CI provider identity"));
                        }
                        let run = crate::ci_watch::parse_run(&serde_json::to_vec(&receipt.run)?)
                            .ok_or(Error::Refused("invalid CI receipt"))?;
                        if run.id == 0 || run.head_sha != candidate || run.name != config.ci.workflow || run.event != config.ci.event {
                            return Err(Error::Refused("foreign CI run provenance"));
                        }
                        let read = crate::ci_watch::summarize(&format!("sha:{candidate}"), &[(run, None)]);
                        if !matches!(read.status, CiStatus::Passed | CiStatus::Failed) { return Ok(Outcome::Uncertain); }
                        passed = read.sha == candidate && read.status == CiStatus::Passed;
                    }
                    facts.extend(raw);
                }
            }
            _ => return Err(Error::Refused("unsupported configured reconciliation")),
        }
        let manifest = digest(&(binding, &candidate, &facts, passed));
        let evidence = Evidence { candidate, manifest: manifest.clone(), receipt: digest(&("coding-receipt/v1", manifest)),
            policy_pin: binding.effect.policy_pin.clone() };
        Ok(match (review_rejection, check_rejection) {
            (Some((summary, receipt, broken)), _) => Outcome::ReviewRejected { evidence, summary, receipt, broken: Some(broken) },
            (None, Some(brief)) => Outcome::RejectedWithBrief(evidence, brief),
            (None, None) if passed => Outcome::Passed(evidence),
            (None, None) => Outcome::Rejected(evidence),
        })
    }
}

/// `text`, with a note naming the uncommitted changes an agent's review left in its worktree, if it left any (ov-1626).
/// The note goes to the next build with a rejection, so it is kept within a rework reason's length.
fn with_leftovers(text: String, leftovers: &[String]) -> String {
    if leftovers.is_empty() { return text; }
    let note = format!("\n\nAfter this review the worktree had changes that aren't committed: {}. They aren't part of the \
        candidate; if they're still there, remove them unless the work needs them.", shown_changes(leftovers));
    let (text, _) = cut_at(&text, farcooler_workflow::MAX_REWORK_REASON_BYTES.saturating_sub(note.len()));
    format!("{text}{note}")
}
/// Up to three changed paths, and how many more.
pub(in crate::workflow_runtime) fn shown_changes(changed: &[String]) -> String {
    let shown = changed.iter().take(3).map(String::as_str).collect::<Vec<_>>().join(", ");
    let (shown, _) = cut_at(&shown, 1000);
    let more = if changed.len() > 3 { format!(" and {} more", changed.len() - 3) } else { String::new() };
    format!("{shown}{more}")
}
/// Every build is told this, whatever prompt its workflow published (ov-1730).
pub(in crate::workflow_runtime) const OWN_CHECKS: &str = "Run every check yourself and commit the work yourself before you end your turn. \
    No one will run a check or make a commit for you, so never end your turn with either listed as still to do. \
    Run tests in the foreground and wait for them to finish, not in the background, and commit before your turn ends.";
/// Every engine agent is told not to ask in its terminal (ov-1580): no one is watching it, and a question there
/// holds the run until the orchestrator finds it. The engine still shows one that is asked (`engine_question`).
pub(in crate::workflow_runtime) const NO_QUESTIONS: &str = "No one watches your terminal, so don't ask questions in it, and don't use a tool \
    that asks the user something: the run stops there until someone notices. Where the ticket leaves a choice open, take \
    the option you'd recommend, say which and why in your commit message, and carry on.";
/// `text` cut to at most `max` bytes on a character boundary, and whether it was cut.
fn cut_at(text: &str, max: usize) -> (&str, bool) {
    if text.len() <= max { return (text, false); }
    let end = (0..=max).rev().find(|&i| text.is_char_boundary(i)).unwrap_or(0);
    (&text[..end], true)
}

/// Lane-gate prints changed-file summaries and passing commands too. Only failed command blocks
/// are evidence of breakage; attributing its header would eject innocent members of every job.
pub(in crate::workflow_runtime) fn gate_diagnostics(output: &str) -> String {
    let mut failed = false;
    let mut command = "";
    let mut lines = Vec::new();
    for line in output.lines() {
        if line.starts_with("  run  ") { command = line.trim(); failed = false; }
        else if line.starts_with("  FAILED, log ") {
            failed = true; lines.push(command); lines.push(line.trim());
        } else if failed && line.starts_with("    ") { lines.push(line.trim()); }
        else { failed = false; }
    }
    if lines.is_empty() {
        let all: Vec<_> = output.lines().filter(|l| !super::gate_failure::preamble(l)).collect();
        for (n, line) in all.iter().enumerate() {
            let lower = line.to_ascii_lowercase();
            if lower.contains("error") || lower.contains("failed") || lower.contains("failure") {
                lines.extend(all[n..all.len().min(n + 3)].iter().copied());
            }
        }
    }
    lines.join("\n")
}
pub(in crate::workflow_runtime) fn diagnostic_names(diagnostics: &str, path: &str) -> bool {
    let path_char = |c: char| c.is_alphanumeric() || "_./-".contains(c);
    diagnostics.match_indices(path).any(|(n, _)| {
        let prefix = &diagnostics[..n];
        let rooted = prefix.ends_with('/') && prefix.rsplit(|c| !path_char(c)).next().is_some_and(|p| p.starts_with('/') || p == "./");
        (rooted || prefix.chars().next_back().is_none_or(|c| !path_char(c)))
            && diagnostics[n + path.len()..].chars().next().is_none_or(|c| !path_char(c))
    })
}
pub(in crate::workflow_runtime) fn bounded_gate_brief(heading: &str, diagnostics: &str) -> String {
    let text = format!("{heading}\nRepair the failing checks, run the affected tests and commit the result.\n{diagnostics}");
    let mut brief = String::new();
    for c in text.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')) {
        if brief.len() + c.len_utf8() > farcooler_workflow::MAX_REWORK_REASON_BYTES { break; }
        brief.push(c);
    }
    brief
}
