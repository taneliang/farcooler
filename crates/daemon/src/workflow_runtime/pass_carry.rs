//! A rebase keeps the owner's pass (ov-1687). A ticket the landing sent back to rebase comes back to its person step
//! with a new commit for the same work. The reducer cannot read git, so it lists what it owes (`State::pass_checks`);
//! here the runtime replays the change the person passed onto the rebuilt commit's base, compares, and records what it
//! saw with `Command::CarryPass`. The pass carries over only when the rebuilt tree differs from that replay in nothing
//! but the lines between a conflict's markers: the lines that resolve the rebase. A change to the work itself, however
//! small, asks the person again, and the card shows the range-diff in place of the whole change.
use super::{coding, Error, Result, Runtime};
use farcooler_workflow::{digest, Command, Grant, PassCheck, MAX_RANGE_DIFF_BYTES};
use std::collections::BTreeSet;
use std::path::Path;

impl Runtime {
    /// Answer each comparison a waiting ticket is owed. One that can't be read now is looked at again next time.
    pub(super) async fn check_pass_carries(&self, workspaces: &[String], now_ms: i64) -> Result<()> {
        for workspace in workspaces {
            if self.shutdown.as_ref().is_some_and(|s| *s.borrow()) { break; }
            if self.service_mode && self.store.workflow_board_deleted(workspace)? { continue; }
            let Some(state) = self.state(workspace)? else { continue };
            for check in state.pass_checks() {
                let compared = match self.compare_pass(workspace, &state, &check).await {
                    Ok(compared) => compared,
                    Err(error) => {
                        tracing::debug!(%workspace, item = %check.item, %error, "a rebuilt candidate could not be compared with its pass");
                        continue;
                    }
                };
                let command = Command::CarryPass { item: check.item.clone(), run: check.run, step: check.step,
                    approved: check.approved, candidate: check.candidate, unchanged: compared.unchanged,
                    range_diff: compared.range_diff };
                if let Err(refusal) = self.internal(workspace, command, Grant::Controller, now_ms)?.result {
                    tracing::debug!(%workspace, item = %check.item, ?refusal, "a pass comparison was not recorded");
                }
            }
        }
        Ok(())
    }

    async fn compare_pass(&self, workspace: &str, state: &farcooler_workflow::State, check: &PassCheck) -> Result<Compared> {
        let item = state.items.get(&check.item).ok_or(Error::Refused("missing item"))?;
        if !coding::sha(&check.approved) || !coding::sha(&check.candidate) { return Err(Error::Refused("candidate is not a commit")); }
        let config = self.item_configuration(workspace, &check.item, item)?.ok_or(Error::Refused("no coding configuration"))?;
        let target = digest(&(&config.repository, &config.landing_ref, &config.landing));
        let mut exec = self.exec.clone();
        exec.coding = Some(config);
        let head = exec.landing_head_in_repository(&target).await?;
        compare(&exec.repository(), &head, &check.approved, &check.candidate).await
    }
}

/// What the runtime saw: whether the rebuilt change is the passed one, and the range-diff between them.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Compared { pub unchanged: bool, pub range_diff: String }

/// Compare the change `approved` makes against its own base with the one `candidate` makes against its own, both
/// bases taken where each meets `head`. The passed change is replayed onto the candidate's base; a conflict there is
/// left in the tree with its markers. The two are the same when the candidate's tree differs from that replay only
/// in conflicted files, and in them only between the markers.
pub(super) async fn compare(repository: &Path, head: &str, approved: &str, candidate: &str) -> Result<Compared> {
    for commit in [approved, candidate] {
        git(repository, &["cat-file", "-e", &format!("{commit}^{{commit}}")]).await?;
    }
    let approved_base = git(repository, &["merge-base", head, approved]).await?;
    let candidate_base = git(repository, &["merge-base", head, candidate]).await?;
    let range_diff = range_diff(repository, &approved_base, approved, &candidate_base, candidate).await;
    let unchanged = same_change(repository, &approved_base, approved, &candidate_base, candidate).await?;
    Ok(Compared { unchanged, range_diff })
}

async fn same_change(repository: &Path, approved_base: &str, approved: &str, candidate_base: &str, candidate: &str) -> Result<bool> {
    let merge_base = format!("--merge-base={approved_base}");
    let replay = crate::git::git(repository, &["merge-tree", "--write-tree", "--name-only", "-z", "--no-messages",
        &merge_base, candidate_base, approved]).await.map_err(|_| Error::Refused("git merge-tree failed"))?;
    // 0: the passed change replays cleanly; 1: it conflicts, and the tree holds the markers. Anything else is an error.
    if !matches!(replay.code, Some(0 | 1)) { return Err(Error::Refused("git merge-tree refused")); }
    let mut fields = replay.stdout.split('\0').filter(|f| !f.is_empty());
    let replayed = fields.next().ok_or(Error::Refused("git merge-tree wrote no tree"))?.trim().to_owned();
    let conflicted: BTreeSet<&str> = fields.collect();
    let rebuilt = git(repository, &["rev-parse", &format!("{candidate}^{{tree}}")]).await?;
    if replayed == rebuilt { return Ok(true); }
    let changed = crate::git::git(repository, &["diff", "--name-only", "-z", "--no-renames", &replayed, &rebuilt]).await
        .ok().filter(|o| o.ok).ok_or(Error::Refused("git diff failed"))?;
    for path in changed.stdout.split('\0').filter(|p| !p.is_empty()) {
        if !conflicted.contains(path) { return Ok(false); }
        // The replay's file, markers and all. A conflict without markers (a deleted or binary file) has no lines to resolve.
        let blob = crate::git::git(repository, &["cat-file", "blob", &format!("{replayed}:{path}")]).await;
        let Some(text) = blob.ok().filter(|o| o.ok) else { return Ok(false) };
        let regions = marker_regions(&text.stdout);
        let hunks = crate::git::git(repository, &["diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", &replayed, &rebuilt,
            "--", path]).await.ok().filter(|o| o.ok).ok_or(Error::Refused("git diff failed"))?;
        if !hunks_within(&hunks.stdout, &regions) { return Ok(false); }
    }
    Ok(true)
}

/// The 1-based line ranges, markers included, of each conflict in a file the replay left them in.
pub(super) fn marker_regions(text: &str) -> Vec<(u64, u64)> {
    let mut regions = Vec::new();
    let mut open = None;
    for (index, line) in text.lines().enumerate() {
        let number = index as u64 + 1;
        if line.starts_with("<<<<<<<") && open.is_none() { open = Some(number); }
        else if line.starts_with(">>>>>>>") && let Some(start) = open.take() { regions.push((start, number)); }
    }
    regions
}

/// Every hunk of a zero-context diff touches only lines inside a conflict: what it removes lies between the markers,
/// and what it adds goes in among them.
pub(super) fn hunks_within(diff: &str, regions: &[(u64, u64)]) -> bool {
    diff.lines().filter(|l| l.starts_with("@@ ")).all(|header| {
        let Some(old) = header.split_whitespace().nth(1).and_then(|o| o.strip_prefix('-')) else { return false };
        let (start, count) = match old.split_once(',') {
            Some((start, count)) => (start.parse::<u64>(), count.parse::<u64>()),
            None => (old.parse::<u64>(), Ok(1)),
        };
        let (Ok(start), Ok(count)) = (start, count) else { return false };
        regions.iter().any(|&(first, last)| if count == 0 {
            // A pure addition goes after line `start`.
            start + 1 >= first && start <= last
        } else { start >= first && start + count - 1 <= last })
    })
}

/// `git range-diff` of the passed change and the rebuilt one, as much of it as a card shows.
async fn range_diff(repository: &Path, approved_base: &str, approved: &str, candidate_base: &str, candidate: &str) -> String {
    let (old, new) = (format!("{approved_base}..{approved}"), format!("{candidate_base}..{candidate}"));
    let text = match crate::git::git(repository, &["range-diff", "--no-color", &old, &new]).await {
        Ok(output) if output.ok => output.stdout,
        _ => return "The range-diff could not be read.".into(),
    };
    let note = "\n[The range-diff is longer; see the rest with git range-diff.]";
    if text.len() <= MAX_RANGE_DIFF_BYTES { return text; }
    let mut end = MAX_RANGE_DIFF_BYTES - note.len();
    while !text.is_char_boundary(end) { end -= 1; }
    format!("{}{note}", &text[..end])
}

async fn git(repository: &Path, args: &[&str]) -> Result<String> {
    match crate::git::git(repository, args).await {
        Ok(output) if output.ok => Ok(output.stdout.trim().into()),
        _ => Err(Error::Refused("git could not read the candidates")),
    }
}
