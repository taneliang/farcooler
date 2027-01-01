//! The pull request verbs of an item: push its branch, open its one pull request, take it out of draft,
//! and wait for a person to merge it (ov-957).
//!
//! The engine reaches GitHub only through the configured `gh`, run with the environment the
//! configuration pinned and nothing inherited. Every verb here is an Ensure verb or a Read: it reads
//! the fact first and acts only if the fact is absent, so a crash at any point is repaired by running
//! the step again. Pull requests are found by their head branch, whose name the engine derives from the
//! item, so there is never a second one: more than one is a refusal, not a choice.
//!
//! That `gh`, and the git that asks the remote and pushes to it, hold the owner's login. They run in the engine's private
//! repository, never in the shared one, whose config an agent can write (`branch_environment`, ov-2140).
use super::*;
use std::collections::BTreeMap;
use super::coding::{sha, wait_times};
use super::coding_verbs::pause;

/// What `gh pr list` says about one pull request.
#[derive(Clone, Debug, Deserialize)]
struct Pr {
    number: u64,
    state: String,
    #[serde(rename = "isDraft", default)]
    draft: bool,
    #[serde(rename = "headRefName")]
    head: String,
    #[serde(rename = "headRefOid", default)]
    head_sha: String,
    #[serde(rename = "mergeCommit", default)]
    merge: Option<Oid>,
    #[serde(rename = "baseRefName")]
    base: String,
    #[serde(rename = "isCrossRepository")]
    cross: bool,
    reviews: Vec<Review>,
}
#[derive(Clone, Debug, Deserialize)]
struct Oid { oid: String }
#[derive(Clone, Debug, Deserialize)]
struct Review {
    #[serde(default)] author: Option<Author>,
    state: String,
    #[serde(rename = "submittedAt", default)] submitted: Option<String>,
    #[serde(default)] commit: Option<Oid>,
}
#[derive(Clone, Debug, Deserialize)]
struct Author { login: String }

/// `reviews` carries each review's commit; `latestReviews` does not, so it cannot say what a review was of.
const FIELDS: &str = "number,state,isDraft,headRefName,headRefOid,mergeCommit,baseRefName,isCrossRepository,reviews";

/// Whether a reviewer's standing decision, the latest of their approvals, change requests and dismissals,
/// is a change requested of this commit. A comment decides nothing, and a review of an older commit is
/// not a request to change this one.
fn changes_requested_of(reviews: &[Review], candidate: &str) -> bool {
    let mut latest: BTreeMap<&str, &Review> = BTreeMap::new();
    for review in reviews.iter().filter(|r| matches!(r.state.as_str(), "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED")) {
        let who = review.author.as_ref().map_or("", |a| a.login.as_str());
        if latest.get(who).is_none_or(|seen| seen.submitted <= review.submitted) { latest.insert(who, review); }
    }
    latest.values().any(|r| r.state == "CHANGES_REQUESTED" && r.commit.as_ref().is_some_and(|c| c.oid == candidate))
}
/// `gh` may print a notice on stderr, which shares the log with its answer. The answer is a JSON array on a line of its own.
fn parse(out: &[u8]) -> Option<Vec<Pr>> {
    if let Ok(all) = serde_json::from_slice(out) { return Some(all); }
    String::from_utf8_lossy(out).lines().rev().filter(|l| l.starts_with('[')).find_map(|l| serde_json::from_str(l).ok())
}

/// What a remote said about a branch.
#[derive(Debug, PartialEq)]
enum Seen { Unknown, Absent, At(String) }

pub(in crate::workflow_runtime) fn is_pr_verb(kind: &StageKind) -> bool {
    matches!(kind, StageKind::PushBranch | StageKind::OpenPr | StageKind::PrReady | StageKind::AwaitPr)
}

impl Exec {
    fn pull_request(&self) -> Result<&CodingPullRequest> {
        self.coding.as_ref().and_then(|c| c.pull_request.as_ref()).ok_or(Error::Refused("pull request verbs need a pull request identity"))
    }
    /// The head branch of an item's pull request. The same item always has the same one.
    fn head_branch(&self, binding: &Binding) -> String {
        format!("farcooler/{}", &digest(&(&binding.workspace, &binding.effect.item))[4..20])
    }
    fn candidate_of(&self, binding: &Binding) -> Result<String> {
        binding.effect.candidate.clone().filter(|c| sha(c)).ok_or(Error::Refused("missing pull request candidate"))
    }

    pub(in crate::workflow_runtime) async fn execute_pr_verb(&self, binding: &Binding, kind: &StageKind,
        cancel: tokio::sync::watch::Receiver<bool>) -> Result<Outcome>
    {
        self.coding.as_ref().ok_or(Error::Refused("missing coding config"))?.validate()?;
        match kind {
            StageKind::PushBranch => self.push_branch(binding, cancel).await,
            StageKind::OpenPr => self.open_pr(binding, cancel).await,
            StageKind::PrReady => self.pr_ready(binding, cancel).await,
            // A wait that errs has failed for a reason and spends an attempt; only a cut-short wait is `Interrupted`.
            StageKind::AwaitPr => Ok(self.await_pr(binding, cancel).await.unwrap_or_else(|error| {
                tracing::warn!(%error, "await-pr failed"); Outcome::SafeFailure })),
            _ => Err(Error::Refused("not a pull request verb")),
        }
    }

    /// Run `gh` with the pinned environment and read what it printed. `tag` names the call's log.
    async fn gh(&self, binding: &Binding, tag: &str, args: &[&str], cancel: &tokio::sync::watch::Receiver<bool>)
        -> Result<(Option<i32>, Vec<u8>)>
    {
        let pr = self.pull_request()?;
        let mut argv = pr.gh.argv.clone();
        argv.extend(args.iter().map(|a| a.to_string()));
        let log = self.root.join("receipts").join(format!("{}.gh-{tag}.output", digest(&binding.effect)));
        // A poll's log is rewritten by the next poll, so a fortnight of waiting is one file, not thousands.
        if tag == "poll" { let _ = std::fs::remove_file(&log); }
        durable(&log, b"")?;
        // A call that ran out of time has no exit. What it did is read by the lookup that follows, so a
        // hung `gh pr create` that did create the pull request is not a failure.
        // `gh pr create` asks git for its status, and that runs a program the repository's config names.
        let (private, _, pinned) = self.branch_environment("").await?;
        let mut environment = pr.gh.environment.clone();
        environment.extend(pinned.into_iter().filter(|(key, _)| key.starts_with("GIT_") && key != "GIT_DIR"));
        let exit = match crate::effect_runner::configured(&private, &argv, &environment, &log,
            Duration::from_millis(pr.gh.timeout_ms), cancel.clone()).await
        {
            Ok(exit) => exit,
            Err(error) if error.kind() == std::io::ErrorKind::TimedOut => None,
            Err(error) => return Err(error.into()),
        };
        Ok((exit, self.bytes(&log)?))
    }
    /// Every pull request, open or not, whose head is this item's branch. `None` when GitHub gave no answer.
    async fn list(&self, binding: &Binding, tag: &str, cancel: &tokio::sync::watch::Receiver<bool>) -> Result<Option<Vec<Pr>>> {
        let (repo, base, head) = (self.pull_request()?.repository.clone(), self.pull_request()?.base.clone(), self.head_branch(binding));
        let (exit, out) = self.gh(binding, tag, &["pr", "list", "--repo", &repo, "--head", &head, "--state", "all",
            "--limit", "100", "--json", FIELDS], cancel).await?;
        if exit != Some(0) { return Ok(None); }
        let Some(all) = parse(&out) else { return Ok(None) };
        // `--head` takes a bare branch name, so a fork's pull request from a branch of the same name is listed
        // too. It is not ours and is not counted. A pull request of this repository for another base is
        // not a way to land here, and it is not adopted.
        let ours: Vec<Pr> = all.into_iter().filter(|p| p.head == head && !p.cross).collect();
        if ours.iter().any(|p| p.base != base) { return Err(Error::Refused("a pull request for this head branch targets another base")); }
        // The head branch is this item's alone, so a second pull request is something to refuse, never to pick between.
        if ours.len() > 1 { return Err(Error::Refused("more than one pull request has this head branch")); }
        Ok(Some(ours))
    }
    /// Where head branches go and are read back from: the pull request remote, else the landing transport.
    fn remote(&self) -> Result<String> {
        match self.pull_request()?.remote.clone() {
            Some(remote) => Ok(remote),
            None => Ok(self.landing()?.repository.to_string_lossy().into_owned()),
        }
    }
    /// What the remote holds at the item's head branch, asked of the remote itself. A remote that did not
    /// answer is `Unknown` and never read as an empty branch: a lease on "absent" would be wrong.
    async fn head_on_remote(&self, binding: &Binding, tag: &str, cancel: &tokio::sync::watch::Receiver<bool>) -> Result<Seen> {
        let (private, program, environment) = self.branch_environment(&self.remote()?).await?;
        let reference = format!("refs/heads/{}", self.head_branch(binding));
        let argv = vec![program, "ls-remote".into(), "--refs".into(), self.remote()?, reference.clone()];
        let log = self.root.join("receipts").join(format!("{}.remote-{tag}.output", digest(&binding.effect)));
        let _ = std::fs::remove_file(&log);
        durable(&log, b"")?;
        let exit = match self.branch_git(&private, &self.remote()?, false, &argv, &environment, &log, Duration::from_secs(60), cancel.clone()).await {
            Ok(exit) => exit,
            Err(error) if error.kind() == std::io::ErrorKind::TimedOut => return Ok(Seen::Unknown),
            Err(error) => return Err(error.into()),
        };
        if exit != Some(0) { return Ok(Seen::Unknown); }
        let out = self.bytes(&log)?;
        // Notices on stderr share the log: only a line that is exactly `<sha> TAB <ref>` is an answer.
        let found = String::from_utf8_lossy(&out).lines().find_map(|l| l.split_once('\t')
            .filter(|(sha_, name)| *name == reference && sha(sha_)).map(|(sha_, _)| sha_.to_string()));
        Ok(found.map_or(Seen::Absent, Seen::At))
    }
    /// `head_on_remote`, waiting out a remote that doesn't answer (ov-2329): never `Unknown`.
    async fn head_waited(&self, binding: &Binding, tag: &str, cancel: &tokio::sync::watch::Receiver<bool>)
        -> Result<std::result::Result<Seen, super::remote_wait::Stopped>>
    {
        let mut wait = self.remote_wait(binding);
        loop {
            let seen = self.head_on_remote(binding, tag, cancel).await?;
            if seen != Seen::Unknown { return Ok(Ok(seen)); }
            let said = self.bytes(&self.root.join("receipts").join(format!("{}.remote-{tag}.output", digest(&binding.effect)))).unwrap_or_default();
            let unread = super::coding_landing::Unread::remote(format!("Git said: {}", super::coding_landing::said(&said)), &said,
                Error::Refused("the head branch couldn't be read"));
            if let Some(stopped) = wait.after(unread, cancel).await { return Ok(Err(stopped)); }
        }
    }
    fn finish(&self, binding: &Binding, label: &str, candidate: &str, detail: serde_json::Value) -> Result<()> {
        self.write_fact(binding, label, candidate, detail)
    }
    async fn settle(&self, binding: &Binding, kind: &StageKind) -> Result<Outcome> { self.reconcile_verb(binding, kind).await }

    /// Push `candidate`, already in the private landing repository, to `remote` as `reference`, over `before` and nothing else.
    pub(in crate::workflow_runtime) async fn send_branch(&self, remote: &str, reference: &str, candidate: &str, before: Option<&str>, log: &Path,
        cancel: tokio::sync::watch::Receiver<bool>) -> Result<Option<i32>>
    {
        let (private, program, environment) = self.branch_environment(remote).await?;
        let argv = vec![program, "push".into(), "--porcelain".into(), "--no-follow-tags".into(),
            "--recurse-submodules=no".into(), "--signed=false".into(),
            // Only over what was seen: an empty expectation means the branch is not there yet.
            format!("--force-with-lease={reference}:{}", before.unwrap_or("")),
            remote.into(), format!("{candidate}:{reference}")];
        Ok(self.branch_git(&private, remote, true, &argv, &environment, log, Duration::from_secs(60), cancel).await?)
    }
    /// Put the candidate on the remote as the head branch. A branch that already has it is left alone.
    async fn push_branch(&self, binding: &Binding, cancel: tokio::sync::watch::Receiver<bool>) -> Result<Outcome> {
        let candidate = self.candidate_of(binding)?;
        if self.verify_tree(binding).await? != candidate { return Err(Error::Refused("pushed candidate is not the item's tree")); }
        let remote = self.remote()?;
        if std::path::Path::new(&remote).is_absolute() && adapters::git(std::path::Path::new(&remote), &["rev-parse", "--is-bare-repository"]).await? != "true" {
            return Err(Error::Refused("branch transport is not bare"));
        }
        let reference = format!("refs/heads/{}", self.head_branch(binding));
        let before = match self.head_waited(binding, "before", &cancel).await? {
            Err(stopped) => return Ok(stopped.outcome()),
            Ok(Seen::At(sha)) => Some(sha),
            Ok(_) => None,
        };
        // Only a commit this engine pushed (or began to push) may be replaced. Anyone else's push to the
        // head branch, a reviewer's fix for one, is theirs, and the lease is held on exactly what was seen.
        let ledger = |sha: &str| self.root.join("receipts").join(format!("{}.pushed-{sha}", &digest(&(&binding.workspace, &binding.effect.item))[4..20]));
        if let Some(seen) = before.as_deref().filter(|b| *b != candidate.as_str()) {
            if !sha(seen) || !ledger(seen).try_exists()? { return Err(Error::Refused("the head branch holds a commit the engine did not push")); }
        }
        if before.as_deref() != Some(candidate.as_str()) {
            // Recorded before the push, so a crash in between still leaves the commit known as ours.
            match durable(&ledger(&candidate), b"") {
                Ok(()) => {}
                Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
            // Nothing is sent before this, so a copy that couldn't be made is a failure to try again, never an unknown outcome.
            let base = self.pull_request()?.base.clone();
            if let Err(why) = self.stage_for_branch(binding, &candidate, &remote, &base, cancel.clone()).await {
                return Ok(Outcome::SafeFailureBecause(why));
            }
            let log = self.root.join("receipts").join(format!("{}.branch-push.output", digest(&binding.effect)));
            durable(&log, b"")?;
            self.send_branch(&remote, &reference, &candidate, before.as_deref(), &log, cancel.clone()).await?;
        }
        // Pushing a branch is safe to do again, so a push that did not land is a failure to try again.
        match self.head_waited(binding, "after", &cancel).await? {
            Ok(seen) if seen == Seen::At(candidate.clone()) => {}
            Ok(_) => return Ok(Outcome::SafeFailure),
            Err(stopped) => return Ok(stopped.outcome()),
        }
        self.finish(binding, "passed", &candidate, serde_json::json!({ "branch": reference, "pushed": before.as_deref() != Some(candidate.as_str()) }))?;
        self.settle(binding, &StageKind::PushBranch).await
    }

    /// Open the pull request for the head branch, unless it is already open. The pull request is
    /// looked up by its head branch both before and after creating it, so it exists once.
    async fn open_pr(&self, binding: &Binding, cancel: tokio::sync::watch::Receiver<bool>) -> Result<Outcome> {
        let candidate = self.candidate_of(binding)?;
        let (repo, base, head) = {
            let pr = self.pull_request()?;
            (pr.repository.clone(), pr.base.clone(), self.head_branch(binding))
        };
        let draft = binding.effect.operation.arguments.get(1).map(String::as_str) == Some("draft");
        let Some(found) = self.list(binding, "list-0", &cancel).await? else { return Ok(Outcome::SafeFailure) };
        let existing = match found.into_iter().next() {
            Some(existing) => existing,
            None => {
                match self.head_waited(binding, "open", &cancel).await? {
                    Ok(Seen::At(on_remote)) if on_remote == candidate => {}
                    Err(stopped) => return Ok(stopped.outcome()),
                    Ok(_) => return Err(Error::Refused("the head branch does not hold the candidate")),
                }
                let title = self.git_recorded(binding, &self.tree(binding), &["log", "-1", "--format=%s", &candidate]).await?;
                let body = self.git_recorded(binding, &self.tree(binding), &["log", "-1", "--format=%b", &candidate]).await?;
                let title: String = title.chars().take(200).collect();
                let body: String = body.chars().take(8000).collect();
                let mut args = vec!["pr", "create", "--repo", &repo, "--head", &head, "--base", &base, "--title", &title, "--body", &body];
                if draft { args.push("--draft"); }
                // A create that failed may still have made the pull request, so the answer is the lookup that follows.
                if let Err(error) = self.gh(binding, "create", &args, &cancel).await { tracing::warn!(%error, "gh pr create did not finish"); }
                let Some(after) = self.list(binding, "list-1", &cancel).await? else { return Ok(Outcome::SafeFailure) };
                match after.into_iter().next() {
                    Some(created) => created,
                    None => return Ok(Outcome::SafeFailure),
                }
            }
        };
        // A merged one is not closed: the wait after this step reads what became of it.
        let label = if existing.state == "CLOSED" { "closed" } else { "passed" };
        if existing.state == "OPEN" && existing.head_sha != candidate { return Err(Error::Refused("the pull request head is not the pushed candidate")); }
        self.finish(binding, label, &candidate, serde_json::json!({ "number": existing.number, "head": head, "draft": existing.draft }))?;
        self.settle(binding, &StageKind::OpenPr).await
    }

    /// Take the pull request out of draft. One that is already ready is left alone.
    async fn pr_ready(&self, binding: &Binding, cancel: tokio::sync::watch::Receiver<bool>) -> Result<Outcome> {
        let candidate = self.candidate_of(binding)?;
        let repo = self.pull_request()?.repository.clone();
        let Some(found) = self.list(binding, "list-0", &cancel).await? else { return Ok(Outcome::SafeFailure) };
        let Some(existing) = found.into_iter().next() else { return Err(Error::Refused("there is no pull request to make ready")) };
        if existing.state != "OPEN" {
            let label = if existing.state == "CLOSED" { "closed" } else { "passed" };
            self.finish(binding, label, &candidate, serde_json::json!({ "number": existing.number }))?;
            return self.settle(binding, &StageKind::PrReady).await;
        }
        // Only what was pushed is made ready: a commit added since has not been through a gate.
        if existing.head_sha != candidate { return Err(Error::Refused("the pull request head is not the pushed candidate")); }
        if existing.draft {
            if let Err(error) = self.gh(binding, "ready", &["pr", "ready", &existing.number.to_string(), "--repo", &repo], &cancel).await {
                tracing::warn!(%error, "gh pr ready did not finish");
            }
            let Some(after) = self.list(binding, "list-1", &cancel).await? else { return Ok(Outcome::SafeFailure) };
            if after.first().is_none_or(|p| p.draft) { return Ok(Outcome::SafeFailure); }
        }
        self.finish(binding, "passed", &candidate, serde_json::json!({ "number": existing.number }))?;
        self.settle(binding, &StageKind::PrReady).await
    }

    /// Wait for the pull request to be merged, and take the commit GitHub made as the new candidate. A
    /// squash never makes the branch's commit an ancestor of the target, so the branch's SHA is not the answer.
    /// A change requested of the commit that is still the head, or a pull request closed unmerged, are
    /// answers too. Nothing is merged here: a person merges.
    async fn await_pr(&self, binding: &Binding, cancel: tokio::sync::watch::Receiver<bool>) -> Result<Outcome> {
        let (every, patience) = wait_times(&binding.effect.operation).ok_or(Error::Refused("unsound wait times"))?;
        let candidate = self.candidate_of(binding)?;
        let deadline = binding.effect.created_ms.saturating_add(i64::try_from(patience).unwrap_or(i64::MAX));
        for poll in 0u32.. {
            if *cancel.borrow() { return Ok(Outcome::Interrupted); }
            if let Some(found) = self.list(binding, "poll", &cancel).await? {
                if let Some(pr) = found.first() {
                    let polls = serde_json::json!({ "polls": poll + 1, "number": pr.number });
                    match pr.state.as_str() {
                        "MERGED" => {
                            // What was merged must be what was pushed. Anyone may push to a branch.
                            if pr.head_sha != candidate { return Err(Error::Refused("the merged pull request is not the pushed candidate")); }
                            let merged = pr.merge.as_ref().map(|m| m.oid.clone()).filter(|m| sha(m))
                                .ok_or(Error::Refused("a merged pull request names no merge commit"))?;
                            self.finish(binding, "passed", &merged, polls)?;
                            return self.settle(binding, &StageKind::AwaitPr).await;
                        }
                        "CLOSED" => {
                            self.finish(binding, "closed", &candidate, polls)?;
                            return self.settle(binding, &StageKind::AwaitPr).await;
                        }
                        // A review of an older commit does not count: a rework pushes a new head, and the
                        // decision GitHub shows stays until the reviewer looks again.
                        _ if pr.head_sha == candidate && changes_requested_of(&pr.reviews, &candidate) => {
                            self.finish(binding, "changes_requested", &candidate, polls)?;
                            return self.settle(binding, &StageKind::AwaitPr).await;
                        }
                        _ => {}
                    }
                }
            }
            if self.clock_ms() >= deadline {
                self.finish(binding, "timeout", &candidate, serde_json::json!({ "polls": poll + 1 }))?;
                return self.settle(binding, &StageKind::AwaitPr).await;
            }
            if pause(every, &cancel).await { return Ok(Outcome::Interrupted); }
        }
        unreachable!("the poll count is unbounded")
    }
}

/// (number, head sha, from a fork) of each pull request in real bytes.
#[cfg(test)]
pub(in crate::workflow_runtime) fn parse_for_test(out: &[u8]) -> Option<Vec<(u64, String, bool)>> {
    parse(out).map(|all| all.into_iter().map(|p| (p.number, p.head_sha, p.cross)).collect())
}
/// What a git call to `remote` needs beyond the guard pins, which refuse every transport: the one transport
/// the remote uses, and the credentials it signs in with, taken from the pinned `gh` (its token and home)
/// and, for ssh, the agent socket. A path remote needs nothing. Nothing else is ever opened: not `ext::`,
/// not `git://`, not `file:` through a URL.
pub(in crate::workflow_runtime) fn transport(remote: &str, gh: &str, gh_environment: &std::collections::BTreeMap<String, String>, agent: Option<String>)
    -> (Vec<(&'static str, String)>, std::collections::BTreeMap<String, String>)
{
    let signed_in = || gh_environment.iter().filter(|(k, _)| !k.starts_with("GIT_")).map(|(k, v)| (k.clone(), v.clone()));
    if remote.starts_with("https://") {
        // `gh auth git-credential` answers git's request for the token, so a push signs in as `gh` does.
        (vec![("protocol.https.allow", "always".into()), ("credential.helper", String::new()),
            ("credential.helper", format!("!'{gh}' auth git-credential"))], signed_in().collect())
    } else if remote.starts_with("ssh://") {
        let mut env: std::collections::BTreeMap<String, String> = signed_in().collect();
        if let Some(socket) = env.get("SSH_AUTH_SOCK").cloned().or(agent) { env.insert("SSH_AUTH_SOCK".into(), socket); }
        // Never a prompt: no one is there to answer it.
        env.insert("GIT_SSH_COMMAND".into(), "ssh -o BatchMode=yes".into());
        (vec![("protocol.ssh.allow", "always".into())], env)
    } else {
        (Vec::new(), Default::default())
    }
}
#[cfg(test)]
pub(in crate::workflow_runtime) fn changes_requested_for_test(out: &[u8], number: u64, candidate: &str) -> bool {
    parse(out).and_then(|all| all.into_iter().find(|p| p.number == number)).is_some_and(|p| changes_requested_of(&p.reviews, candidate))
}
