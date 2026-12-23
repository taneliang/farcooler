//! The range a review sees, plus the agent's brief and changed-path model selection (ov-1071).
use super::*;
use super::coding::sha;
use super::coding_landing::{refusal, unanswered, Unread};
use crate::review_agent::ReviewOptions;

/// How long a review keeps trying to read its base before the step fails.
const BASE_PATIENCE: Duration = Duration::from_secs(120);
/// The wait after the first failed read. Each one after is twice as long, up to `BASE_LONGEST_WAIT`.
const BASE_FIRST_WAIT: Duration = Duration::from_secs(2);
const BASE_LONGEST_WAIT: Duration = Duration::from_secs(30);
/// How long one call to the landing remote may take here. The queue's check allows 5 seconds, which a machine under
/// load can spend starting ssh.
const BASE_READ: Duration = Duration::from_secs(30);

/// What came of reading a review's base.
#[derive(Debug, PartialEq)]
pub(in crate::workflow_runtime) enum BasePin {
    Pinned,
    /// The step was stopped, or the runner is stopping. Nothing has launched.
    Cancelled,
    /// It couldn't be read: the sentence for the ticket.
    Unread(String),
}

/// The model a review chose by its paths, written once before the reviewer starts, so every later read of the
/// launch (a settlement, a recovery) names the same one.
#[derive(Debug, Serialize, Deserialize)]
struct ChosenModel { binding: String, model: Option<String>, paths: usize }

#[derive(Serialize, Deserialize)]
struct ReviewBase { binding: String, base: String }

impl Exec {
    fn review_base_path(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.review-base.json", digest(&binding.effect)))
    }

    pub(in crate::workflow_runtime) fn review_base(&self, binding: &Binding) -> Result<Option<String>> {
        match self.bytes(&self.review_base_path(binding)) {
            Ok(raw) => {
                let pin: ReviewBase = serde_json::from_slice(&raw)?;
                if pin.binding != digest(binding) || !sha(&pin.base) {
                    return Err(Error::Refused("invalid review base receipt"));
                }
                Ok(Some(pin.base))
            }
            // Processes launched before their pin existed still reconcile against their original binding.
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Pin the common ancestor of the candidate and the landing target before launch. The target may
    /// have advanced again after the rebase, so its tip is only an input to this calculation.
    ///
    /// A read that fails is tried again, waiting longer each time, until `BASE_PATIENCE` has passed: on a busy
    /// machine the remote didn't answer in time for four attempts running, and a person had to retry (ov-1787).
    pub(in crate::workflow_runtime) async fn pin_review_base(&self, binding: &Binding, cancel: &tokio::sync::watch::Receiver<bool>) -> Result<BasePin> {
        if self.review_base(binding)?.is_some() { return Ok(BasePin::Pinned); }
        let candidate = binding.effect.candidate.as_deref().filter(|c| sha(c))
            .ok_or(Error::Refused("missing review candidate"))?;
        let (started, patience) = (self.clock.now(), self.due_in(BASE_PATIENCE));
        let mut wait = BASE_FIRST_WAIT;
        for tries in 1u32.. {
            let unread = match self.read_review_base(binding, candidate, cancel).await {
                Ok(base) => {
                    self.write_review_base(binding, base)?;
                    return Ok(BasePin::Pinned);
                }
                Err(unread) => unread,
            };
            if *cancel.borrow() { return Ok(BasePin::Cancelled); }
            let last = !unread.again || self.is_due(patience);
            tracing::warn!(effect = %binding.effect.id, tries, last, error = %unread.error, why = %unread.why, "review base could not be read");
            if last {
                let tried = if tries == 1 { String::new() } else {
                    format!(" after {tries} tries in {} seconds", self.clock.now().duration_since(started).as_secs())
                };
                return Ok(BasePin::Unread(format!("Could not determine the review base from the landing target{tried}. {}", unread.why)));
            }
            if super::coding_verbs::pause(wait.as_millis() as u64, cancel).await { return Ok(BasePin::Cancelled); }
            wait = (wait * 2).min(BASE_LONGEST_WAIT);
        }
        unreachable!("the loop ends by returning")
    }

    /// One try at the review base: the landing target's head, and its common ancestor with the candidate.
    async fn read_review_base(&self, binding: &Binding, candidate: &str, cancel: &tokio::sync::watch::Receiver<bool>)
        -> std::result::Result<String, Unread>
    {
        let head = self.landing_head_said(&binding.effect.id, BASE_READ, cancel.clone()).await?;
        let args = ["--no-replace-objects", "merge-base", "--all", &head, candidate];
        let output = self.try_git_output(binding, &self.repository(), &args).await
            .map_err(|error| Unread { why: unanswered(&args), error, again: true })?;
        if !output.ok {
            return Err(Unread { why: refusal(&args, &output), error: Error::Refused("the review's common ancestor could not be read"), again: false });
        }
        let base = output.stdout.trim();
        if !sha(base) { return Err(Unread { again: false, ..Error::Refused("review needs a single common ancestor").into() }); }
        Ok(base.into())
    }

    /// Whether a configured reviewer's step ended before anything ran: its base is pinned, then its log made, before
    /// its process starts. A runner that stopped while the base was being read leaves neither.
    pub(in crate::workflow_runtime) fn review_never_launched(&self, binding: &Binding) -> Result<bool> {
        Ok(matches!(binding.effect.kind, EffectKind::Execute(StageKind::Review(Reviewer::Dispatch))) && self.review_base(binding)?.is_none()
            && !self.process_log(binding).try_exists()? && !self.process_fact_recorded(binding)? && !self.owner_path(binding).try_exists()?)
    }

    /// Record the same base for the child before launch so its process fact can be verified on recovery.
    /// An older child without this record keeps the launch context it originally used.
    pub(in crate::workflow_runtime) fn pin_review_check_base(&self, review: &Binding, check: &Binding) -> Result<()> {
        let base = self.review_base(review)?.ok_or(Error::Refused("missing parent review base"))?;
        match self.review_base(check)? {
            Some(pinned) if pinned == base => Ok(()),
            Some(_) => Err(Error::Refused("parallel check base differs from review base")),
            None if self.process_log(check).try_exists()? || self.process_fact_recorded(check)? => {
                Err(Error::Refused("parallel check already has launch evidence"))
            }
            None => self.write_review_base(check, base),
        }
    }

    fn write_review_base(&self, binding: &Binding, base: String) -> Result<()> {
        let receipts = self.root.join("receipts");
        let mut draft = tempfile::NamedTempFile::new_in(&receipts)?;
        serde_json::to_writer(draft.as_file_mut(), &ReviewBase { binding: digest(binding), base })?;
        draft.as_file().sync_all()?;
        draft.persist_noclobber(self.review_base_path(binding)).map_err(|error| error.error)?;
        std::fs::File::open(receipts)?.sync_all()?;
        Ok(())
    }

    /// A deterministic child operation owns its own process, log and receipt. It is derived only from
    /// the admitted review's pinned options, and never admitted as a separate engine effect.
    pub(in crate::workflow_runtime) fn review_check(&self, binding: &Binding) -> Option<Binding> {
        let index = Self::review_options(binding)?.check?;
        let mut check = binding.clone();
        check.effect.id = format!("{}-check", binding.effect.id);
        check.effect.kind = EffectKind::Execute(StageKind::Run);
        check.effect.operation = self.coding.as_ref()?.operation("coding-check/v1", &index.to_string());
        Some(check)
    }

    /// The options an agent's review gate pinned, if it pinned any.
    pub(in crate::workflow_runtime) fn review_options(binding: &Binding) -> Option<ReviewOptions> {
        if !matches!(binding.effect.kind, EffectKind::Execute(StageKind::Review(Reviewer::Agent))) { return None; }
        binding.effect.operation.arguments.get(2).and_then(|a| ReviewOptions::read(a))
    }
    fn chosen_model_path(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.review-model.json", digest(&binding.effect)))
    }
    /// The model this step's agent runs with: for a review whose options choose by path, the one chosen before it
    /// started; otherwise the run's pick at Start (ov-966). `None` is the configured preset.
    pub(in crate::workflow_runtime) fn run_model(&self, binding: &Binding) -> Option<String> {
        // A move to another model, or a fallback, holds over a review's pick by path (ov-1515).
        if !binding.effect.model_chosen && Self::review_options(binding).is_some_and(|o| !o.models.is_empty()) {
            let chosen = self.bytes(&self.chosen_model_path(binding)).ok()
                .and_then(|raw| serde_json::from_slice::<ChosenModel>(&raw).ok())
                .filter(|c| c.binding == digest(binding));
            if let Some(chosen) = chosen { return chosen.model; }
        }
        binding.effect.model.clone()
    }
    /// Before a review whose options choose by path starts: read the paths the ticket changed, from its base to the
    /// candidate under review, and write down the model they earn. The earliest rule any file takes wins; with none,
    /// the run's pick stands. Written once: a retry of the same effect keeps the first answer.
    pub(in crate::workflow_runtime) async fn choose_review_model(&self, binding: &Binding, tree: &Path) -> Result<()> {
        let Some(options) = Self::review_options(binding).filter(|o| !o.models.is_empty()) else { return Ok(()) };
        let path = self.chosen_model_path(binding);
        if path.try_exists()? { return Ok(()); }
        let candidate = binding.effect.candidate.clone().filter(|c| sha(c)).ok_or(Error::Refused("missing candidate"))?;
        let base = self.review_base(binding)?.unwrap_or_else(|| binding.base.clone());
        let changed = self.git_recorded(binding, tree, &["-c", "core.quotepath=off", "diff", "--name-only", "--no-renames", "-z", &base, &candidate]).await?;
        let paths: Vec<String> = changed.split('\0').filter(|p| !p.is_empty()).map(String::from).collect();
        let model = options.model_for(&paths).map(String::from).or_else(|| binding.effect.model.clone());
        durable(&path, &serde_json::to_vec(&ChosenModel { binding: digest(binding), model, paths: paths.len() })?)
    }
    /// An agent gate's brief, and the workflow's own words for its reviewer after it.
    pub(in crate::workflow_runtime) fn review_prompt(&self, binding: &Binding) -> Result<String> {
        let mut brief = Self::reviewing(&binding.effect.item);
        if let Some(base) = self.review_base(binding)? {
            let candidate = binding.effect.candidate.as_deref().ok_or(Error::Refused("missing review candidate"))?;
            brief.push_str(&format!("\n\nThe engine gave you review range `{base}..{candidate}`. Include this range in a rejection summary."));
        }
        // Fixed text, not a list of the files, so a recovery rebuilds the same command.
        if binding.effect.rejected {
            brief.push_str("\n\nAnother review has already asked for changes on this commit, and it goes back once you've reported. \
                This worktree may hold uncommitted files that aren't part of the commit (see `git status`). Judge the commit \
                alone, and leave those files as they are.");
        }
        Ok(match Self::review_options(binding).and_then(|o| o.prompt) {
            Some(prompt) => format!("{brief}\n\n{prompt}"),
            None => brief,
        })
    }
}
