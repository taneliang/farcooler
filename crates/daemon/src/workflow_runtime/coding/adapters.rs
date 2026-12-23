//! Closed deterministic adapters. Commands are fixtures, never provider/user scripts.
use super::*;
use farcooler_store::board_ci::CiStatus;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(in crate::workflow_runtime) struct Binding {
    pub workspace: String,
    pub effect: Effect,
    pub generation: u64,
    pub iteration: u8,
    pub base: String,
}
impl Binding {
    pub fn new(workspace: &str, effect: &Effect, generation: u64, iteration: u8, base: &str) -> Self {
        Self { workspace: workspace.into(), effect: effect.clone(), generation, iteration, base: base.into() }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(in crate::workflow_runtime) struct Journal { pub binding: Binding, pub outcome: Outcome }

/// Settings are pinned before enqueue; no mutable command lookup occurs on retry.
pub fn coding_definition(review: bool) -> Definition {
    let mut definition = Definition::coding();
    if !review {
        definition.stages.retain(|s| !matches!(s.kind, StageKind::Review(_)));
        definition.max_reworks = 0;
        definition.rework_target = None;
    }
    for stage in &mut definition.stages { stage.operation = spec(&stage.kind).expect("closed coding stages"); }
    definition
}
fn spec(kind: &StageKind) -> Option<OperationSpec> {
    let (name, args): (&str, Vec<&str>) = match kind {
        StageKind::Provision => ("local-worktree/v1", vec!["pinned-base"]),
        StageKind::Build => ("fixture-harness/v1", vec!["draft", "ready"]),
        StageKind::Check => ("fixture-check/v1", vec!["result.txt"]),
        StageKind::Review(_) => ("fixture-review/v1", vec!["ready"]),
        StageKind::Land => ("local-land/v1", vec!["refs/heads/landed"]),
        StageKind::Ci => ("fixture-ci/v1", vec!["fixture-check"]),
        StageKind::Tracker => ("tracker/v1", vec![]),
        _ => return None,
    };
    Some(OperationSpec { adapter_version: name.into(), arguments: args.into_iter().map(Into::into).collect(),
        environment: Default::default() })
}
pub(in crate::workflow_runtime) fn validate(definition: &Definition) -> Result<()> {
    definition.validate().map_err(|_| Error::Refused("invalid definition"))?;
    for stage in &definition.stages {
        if spec(&stage.kind).as_ref() != Some(&stage.operation) {
            return Err(Error::Refused("unsupported or altered pinned adapter"));
        }
    }
    Ok(())
}

pub(in crate::workflow_runtime) async fn git(tree: &Path, args: &[&str]) -> Result<String> {
    let output = crate::git::git(tree, args).await.map_err(|_| Error::Refused("git invocation failed"))?;
    if !output.ok { return Err(Error::Refused("git refused fixture operation")); }
    Ok(output.stdout.trim().into())
}
/// A digest as part of a folder the engine makes: `wf1-<hex>`, not `wf1:<hex>`. Tools join a tree's folders into
/// PATH, DYLD_FALLBACK_LIBRARY_PATH and lists like them, where `:` splits the entry in two: cargo refused to build
/// and npm couldn't find `node_modules/.bin` in every gate (ov-1081).
pub(in crate::workflow_runtime) fn folder_name(digest: &str) -> String { digest.replace(':', "-") }
impl Exec {
    fn legacy_base_path(&self, workspace: &str, effect: &Effect) -> PathBuf {
        self.root.join(format!("base-{}.json", digest(&(workspace, &effect.item))))
    }
    fn base_provision(&self, workspace: &str, effect: &Effect) -> Result<Option<Effect>> {
        let effects = self.store.workflow_outbox(workspace)?;
        if let EffectKind::Stop { operation } = &effect.kind {
            let original = effects.iter().find(|s| s.effect.id == *operation && matches!(s.effect.kind, EffectKind::Execute(_)))
                .ok_or(Error::Refused("missing original base binding"))?;
            return self.base_provision(workspace, &original.effect);
        }
        // `run` changes at every stage, and can repeat after Reopen resets the fences. The Provision
        // effect's unique id owns the base for all following steps, up to this item's next Provision.
        // The outbox is ordered by revision; an item's next step is always emitted in a later revision.
        let end = effects.iter().position(|s| s.effect.id == effect.id).ok_or(Error::Refused("missing base effect"))?;
        Ok(effects[..=end].iter().rev().find(|s| s.effect.item == effect.item
            && matches!(s.effect.kind, EffectKind::Execute(StageKind::Provision))).map(|s| s.effect.clone()))
    }
    pub(in crate::workflow_runtime) fn base_path(&self, workspace: &str, effect: &Effect) -> Result<PathBuf> {
        Ok(match self.base_provision(workspace, effect)? {
            Some(provision) => self.root.join(format!("base-{}.json", digest(&(workspace, &effect.item, &provision.id)))),
            None => self.legacy_base_path(workspace, effect),
        })
    }
    pub(in crate::workflow_runtime) fn item_base(&self, workspace: &str, effect: &Effect) -> Result<String> {
        // Cancel has its own run id, but stops work bound to the original run's base.
        if let EffectKind::Stop { operation } = &effect.kind {
            let effects = self.store.workflow_outbox(workspace)?;
            let original = effects.iter().find(|s| s.effect.id == *operation && matches!(s.effect.kind, EffectKind::Execute(_)))
                .ok_or(Error::Refused("missing original base binding"))?;
            return self.item_base(workspace, &original.effect);
        }
        let run_path = self.base_path(workspace, effect)?;
        let path = if run_path.try_exists()? { run_path } else { self.legacy_base_path(workspace, effect) };
        let bytes = match self.bytes(&path) {
            Ok(bytes) => bytes,
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => return Ok(self.base.clone()),
            Err(error) => return Err(error),
        };
        let base: String = serde_json::from_slice(&bytes)?;
        if base.len() != 40 || !base.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Error::Refused("invalid item base"));
        }
        Ok(base)
    }
    pub(in crate::workflow_runtime) async fn pin_base(&self, workspace: &str, effect: &Effect) -> Result<String> {
        let mut path = self.base_path(workspace, effect)?;
        let effects = self.store.workflow_outbox(workspace)?;
        let provision = self.base_provision(workspace, effect)?;
        let start = provision.as_ref().and_then(|p| effects.iter().position(|s| s.effect.id == p.id)).unwrap_or(0);
        let end = effects.iter().position(|s| s.effect.id == effect.id).ok_or(Error::Refused("missing base effect"))?;
        let item_effects: Vec<_> = effects[start..=end].iter().filter(|s| s.effect.item == effect.item).collect();
        if !path.try_exists()? && item_effects.iter().any(|s| s.resource_generation.is_some()
            && matches!(s.dispatch_state.as_str(), "admitted" | "settled" | "uncertain")) {
            // Already-admitted runs keep their old bindings and receipts, including legacy pins.
            // A new run never selects that legacy pin just because its ticket has the same name.
            path = self.legacy_base_path(workspace, effect);
            if !path.try_exists()? { return Err(Error::Refused("admitted run base is missing")); }
        }
        let exists = path.try_exists()?;
        let selected = if exists { self.item_base(workspace, effect) } else {
            Err(Error::Refused("base not yet published"))
        };
        if selected.is_err() {
            if exists {
                // Only the original claimed Provision can repair an old interrupted
                // publication. Claimed cannot follow admitted, and outbox history is
                // never erased, so no previously admitted item binding is resampled.
                if item_effects.len() != 1 || item_effects[0].effect != *effect
                    || item_effects[0].dispatch_state != "claimed"
                    || !matches!(effect.kind, EffectKind::Execute(StageKind::Provision))
                { return Err(Error::Refused("cannot repair an admitted or historical base")); }
            }
            let base = if let (EffectKind::Execute(StageKind::Provision), Some(tree)) = (&effect.kind, &effect.tree) {
                // Main as it was at Start, which the run recorded (ov-967).
                tree.base.clone()
            } else if matches!(effect.kind, EffectKind::Execute(StageKind::Provision)) {
                // The landing target as the remote has it now, else (a landing on this machine) the local ref (ov-1059).
                let log = self.root.join("receipts").join(format!("{}.start.fetch.output", digest(effect)));
                match self.start_head(&log).await? {
                    Some(head) => head,
                    None => git(&self.repository(), &["rev-parse", self.landing_ref()]).await?,
                }
            } else { self.base.clone() };
            // A crash while writing leaves only an ignored private temporary file.
            // The exclusive fixture writer makes replacing a proven partial pin safe.
            let temporary = self.root.join(format!("base-publish-{}.tmp", Uuid::now_v7()));
            durable(&temporary, &serde_json::to_vec(&base)?)?;
            std::fs::rename(&temporary, &path)?;
        }
        // Validate and make even a recovered pre-rename/fsync selection durable
        // before the caller can cross the admission boundary.
        let base = self.item_base(workspace, effect)?;
        OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&path)?.sync_all()?;
        File::open(&self.root)?.sync_all()?;
        Ok(base)
    }
    pub(in crate::workflow_runtime) fn journal_path(&self, effect: &Effect) -> PathBuf {
        self.root.join("receipts").join(format!("{}.json", digest(effect)))
    }
    pub(in crate::workflow_runtime) fn read_journal(&self, binding: &Binding) -> Result<Option<Journal>> {
        let path = self.journal_path(&binding.effect);
        let bytes = match self.bytes(&path) {
            Ok(bytes) => bytes,
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let journal: Journal = serde_json::from_slice(&bytes)?;
        if journal.binding != *binding { return Err(Error::Refused("receipt binding mismatch")); }
        Ok(Some(journal))
    }
    pub(in crate::workflow_runtime) fn write_journal(&self, journal: &Journal) -> Result<()> {
        let mut value = serde_json::to_value(journal)?;
        if let Some(path) = self.effect_log(&journal.binding.effect) {
            value["log_path"] = serde_json::json!(path);
        }
        durable(&self.journal_path(&journal.binding.effect), &serde_json::to_vec(&value)?)
    }
    pub(in crate::workflow_runtime) fn tree(&self, binding: &Binding) -> PathBuf {
        self.effect_tree(&binding.workspace, &binding.effect)
    }
    pub(in crate::workflow_runtime) fn effect_tree(&self, workspace: &str, effect: &Effect) -> PathBuf {
        // A worktree the orchestrator named at Start (ov-967), or the run's private one.
        if let Some(tree) = &effect.tree { return PathBuf::from(&tree.path); }
        self.item_tree_for(workspace, &effect.item, effect.restart.as_deref())
    }
    /// A run's private tree, `tree-wf1-<hex>`. One made before ov-1081 as `tree-wf1:<hex>` keeps that name while it
    /// stands: an agent or gate already running there reports and reads that path. A fold makes its tree anew, so a
    /// group's next fold moves it to the new name (`coding_verbs::fold`).
    pub(in crate::workflow_runtime) fn item_tree(&self, workspace: &str, item: &str) -> PathBuf {
        self.item_tree_for(workspace, item, None)
    }
    pub(in crate::workflow_runtime) fn item_tree_for(&self, workspace: &str, item: &str, restart: Option<&str>) -> PathBuf {
        let key = private_tree_key(workspace, item, restart);
        let tree = self.root.join(format!("tree-{}", folder_name(&key)));
        let legacy = self.root.join(format!("tree-{key}"));
        if !tree.exists() && legacy.exists() { legacy } else { tree }
    }
    pub(in crate::workflow_runtime) async fn git_recorded(&self, binding: &Binding, tree: &Path, args: &[&str]) -> Result<String> {
        let result = crate::git::git(tree, args).await;
        let raw = match &result {
            Ok(output) => serde_json::json!({ "args": args, "ok": output.ok,
                "stdout": output.stdout, "stderr": output.stderr }),
            Err(error) => serde_json::json!({ "args": args, "error": error.to_string() }),
        };
        let path = self.root.join("receipts").join(format!("{}.git.jsonl", binding.effect.id));
        let mut file = OpenOptions::new().append(true).create(true).mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
        if !file.metadata()?.is_file() || file.metadata()?.nlink()!=1 { return Err(Error::Refused("aliased or nonregular Git log")); }
        use std::io::Write;
        writeln!(file, "{raw}")?;
        file.sync_all()?;
        let output = result.map_err(|_| Error::Refused("git failed; inspect raw receipt"))?;
        if !output.ok { return Err(Error::Refused("git refused; inspect raw receipt")); }
        Ok(output.stdout.trim().into())
    }
    pub(in crate::workflow_runtime) async fn execute(&self, workspace: &str, binding: &Binding) -> Result<Outcome> {
        let effect = &binding.effect;
        if !self.resource_matches(workspace, effect) || binding.base != self.item_base(workspace, effect)? || binding.workspace != workspace {
            return Err(Error::Refused("foreign execution binding"));
        }
        if let EffectKind::Stop { operation } = &effect.kind {
            return self.stop(workspace, binding, operation);
        }
        let EffectKind::Execute(kind) = &effect.kind else { unreachable!() };
        if spec(kind).as_ref() != Some(&effect.operation) { return Err(Error::Refused("unknown adapter")); }
        let tree = self.tree(binding);
        let repo = self.root.join("repo");
        let log = self.root.join("receipts").join(format!("{}.log", effect.id));
        let mut candidate = effect.candidate.clone().unwrap_or_else(|| binding.base.clone());
        let mut passed = true;
        match kind {
            StageKind::Provision => {
                let branch = private_branch(workspace, effect);
                crate::git::create_worktree_with(&repo, &branch, &binding.base, &tree, true).await
                    .map_err(|_| Error::Refused("worktree provisioning uncertain"))?;
                self.git_recorded(binding, &tree, &["rev-parse", "HEAD"]).await?;
            }
            StageKind::Build => {
                // The fixture harness has the same owned terminal-process lifecycle as
                // the retained gate; it deliberately invokes no signed-in provider.
                let script = if binding.iteration == 0 { "printf 'draft\\n' > result.txt; printf 'draft candidate\\n'" }
                    else { "printf 'ready\\n' > result.txt; printf 'reworked candidate\\n'" };
                if !self.run_fixture(binding, &tree, script, &log).await? {
                    return Err(Error::Refused("harness did not complete safely"));
                }
                self.git_recorded(binding, &tree, &["add", "--", "result.txt"]).await?;
                self.git_recorded(binding, &tree, &["-c", "user.name=Workflow Fixture", "-c",
                    "user.email=fixture@localhost", "-c", "commit.gpgsign=false", "commit", "--quiet",
                    "--allow-empty", "-m", &format!("fixture {}", effect.run)]).await?;
                candidate = self.git_recorded(binding, &tree, &["rev-parse", "HEAD"]).await?;
            }
            StageKind::Check | StageKind::Review(_) => {
                self.verify_candidate(binding, &tree).await?;
                let script = if matches!(kind, StageKind::Check) { "test -s result.txt" }
                    else { "test \"$(cat result.txt)\" = ready" };
                passed = self.run_fixture(binding, &tree, script, &log).await?;
                self.verify_candidate(binding, &tree).await?;
            }
            StageKind::Land => {
                self.verify_candidate(binding, &tree).await?;
                // Local analogue of retained landing's gated-base CAS; no remote push.
                self.git_recorded(binding, &repo, &["update-ref", "refs/heads/landed", &candidate, &binding.base]).await?;
                if self.git_recorded(binding, &repo, &["rev-parse", "refs/heads/landed"]).await? != candidate {
                    return Err(Error::Refused("landing moved after CAS"));
                }
            }
            StageKind::Ci => {
                if self.git_recorded(binding, &repo, &["rev-parse", "refs/heads/landed"]).await? != candidate {
                    return Err(Error::Refused("CI candidate is not landed"));
                }
                let raw = serde_json::to_vec(&serde_json::json!({ "id": binding.generation,
                    "name": "fixture-check", "head_sha": candidate, "status": "completed", "conclusion": "success",
                    "html_url": "fixture://local-ci", "created_at": "2026-01-01T00:00:00Z", "event": "push" }))?;
                durable(&log, &raw)?;
                let run = crate::ci_watch::parse_run(&raw).ok_or(Error::Refused("invalid CI receipt"))?;
                if run.head_sha != candidate || run.name != "fixture-check" || run.event != "push" {
                    return Err(Error::Refused("foreign CI provenance"));
                }
                let read = crate::ci_watch::summarize(&format!("sha:{candidate}"), &[(run, None)]);
                passed = read.sha == candidate && read.status == CiStatus::Passed;
            }
            StageKind::Tracker => {}
            _ => return Err(Error::Refused("unsupported adapter kind")),
        }
        let manifest = digest(&(binding, &candidate, passed));
        let evidence = Evidence { candidate, manifest: manifest.clone(), receipt: digest(&("receipt/v1", manifest)),
            policy_pin: effect.policy_pin.clone() };
        Ok(if passed { Outcome::Passed(evidence) } else { Outcome::Rejected(evidence) })
    }
    async fn run_fixture(&self, binding: &Binding, tree: &Path, script: &str, log: &Path) -> Result<bool> {
        let effect = &binding.effect;
        let generation = binding.generation.to_string();
        let fence = effect.fence.to_string();
        let environment = [("FARCOOLER_WORKFLOW_RUN", effect.run.as_str()),
            ("FARCOOLER_WORKFLOW_FENCE", fence.as_str()), ("FARCOOLER_RESOURCE_GENERATION", generation.as_str()),
            ("FARCOOLER_DEFINITION_PIN", effect.definition_pin.as_str()),
            ("FARCOOLER_CANDIDATE", effect.candidate.as_deref().unwrap_or(""))];
        Ok(crate::effect_runner::fixture(tree, script, log, Duration::from_secs(5), &environment).await?)
    }
    pub(in crate::workflow_runtime) async fn verify_candidate(&self, binding: &Binding, tree: &Path) -> Result<()> {
        let candidate = binding.effect.candidate.as_ref().ok_or(Error::Refused("missing candidate"))?;
        if self.git_recorded(binding, tree, &["rev-parse", "HEAD"]).await? != *candidate
            || !self.tree_changes(binding, tree).await?.is_empty()
        { return Err(Error::Refused("candidate changed or dirty")); }
        Ok(())
    }
    /// `verify_candidate`, before a step starts. Once a review has rejected the commit only the commit counts, since that
    /// reviewer may have left files here and nothing in this tree can land (ov-2054). A private tree is the engine's, and
    /// was clean when the rejecting review began, so it is put back to the commit first. In a named tree the files may be
    /// a person's, so they stay, and the reviewer is told (`review_prompt`). Files that can't be cleared stop nothing.
    pub(in crate::workflow_runtime) async fn ready_for_review(&self, binding: &Binding, tree: &Path) -> Result<()> {
        if !binding.effect.rejected { return self.verify_candidate(binding, tree).await; }
        let candidate = binding.effect.candidate.as_ref().ok_or(Error::Refused("missing candidate"))?;
        if self.git_recorded(binding, tree, &["rev-parse", "HEAD"]).await? != *candidate {
            return Err(Error::Refused("the branch is no longer at the commit under review"));
        }
        if binding.effect.tree.is_none() && !self.tree_changes(binding, tree).await?.is_empty()
            && let Err(error) = self.settle_run_tree(binding, tree).await {
            tracing::warn!(effect = %binding.effect.id, %error, "a rejecting reviewer's leftovers could not be cleared");
        }
        Ok(())
    }
    /// The paths `git status` finds changed in a run's tree, past Far Cooler's own untracked hooks files. The app
    /// writes those into every worktree it opens a pane in, and a commit never holds them, so they say nothing
    /// about the candidate (ov-1074). Anything else is somebody's change.
    ///
    /// Read without `git status`'s optional index refresh: the runner reads a tree while its agent works in it, and
    /// the refresh's `index.lock` refused the agent's own commit, which then stayed uncommitted (ov-1635).
    pub(in crate::workflow_runtime) async fn tree_changes(&self, binding: &Binding, tree: &Path) -> Result<Vec<String>> {
        let status = self.git_recorded(binding, tree, &["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"]).await?;
        // `git_recorded` trims the answer, so the first record may have lost the space its status starts with.
        Ok(status.lines()
            .filter(|line| !line.strip_prefix("?? ").is_some_and(|path| crate::hook_install::PROJECT_HOOK_FILES.contains(&path)
                || crate::hook_install::is_our_leftover(path)))
            .map(|line| line.get(2..).unwrap_or(line).trim().to_string())
            .collect())
    }
    pub(in crate::workflow_runtime) fn stop(&self, workspace: &str, binding: &Binding, operation: &str) -> Result<Outcome> {
        let effects = self.store.workflow_outbox(workspace)?;
        let original = effects.iter().find(|s| s.effect.id == operation)
            .ok_or(Error::Refused("missing original operation"))?;
        // Suppressed pre-admission work has never crossed the external boundary.
        // An admitted operation needs the runner's own quiescent settlement receipt.
        if original.resource_generation.is_some() && original.dispatch_state != "suppressed" {
            let path = self.journal_path(&original.effect);
            let journal: Journal = serde_json::from_slice(&self.bytes(&path)?)?;
            if journal.binding.effect != original.effect || journal.binding.workspace != workspace
                || Some(journal.binding.generation) != original.resource_generation
                || journal.binding.base != binding.base || journal.outcome == Outcome::Uncertain
            { return Err(Error::Refused("original settlement not authenticated")); }
        }
        Ok(Outcome::Stopped { operation: operation.into(), receipt: digest(&("quiescent/v1", binding, operation)) })
    }
}


fn private_tree_key(workspace: &str, item: &str, restart: Option<&str>) -> String {
    match restart {
        Some(start) => digest(&("restart-tree", workspace, item, start)),
        None => digest(&(workspace, item)),
    }
}
pub(in crate::workflow_runtime) fn private_branch(workspace: &str, effect: &Effect) -> String {
    format!("wf-{}", &private_tree_key(workspace, &effect.item, effect.restart.as_deref())[4..])
}
