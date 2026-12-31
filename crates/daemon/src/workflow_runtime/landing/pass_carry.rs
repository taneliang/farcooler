//! A rebase keeps the owner's pass (ov-1687). A ticket the landing sent back to rebase comes back to its person step
//! with a new commit for the same work. The reducer cannot read git, so it lists what it owes (`State::pass_checks`);
//! here the runtime replays the change the person passed onto the rebuilt commit's base, compares, and records what it
//! saw with `Command::CarryPass`.
//!
//! What the person approved is the change to the paths routed to them (ov-1954). For the step a route's `ask` leads
//! to, those are the files its path rules send to `ask`; any other person step (a gate before the route, which judges
//! the whole change) and a definition without path rules own every file. The pass carries over when each routed file
//! the rebuild touches has the approved change's patch-id against its own base. A file the passed change replays onto
//! without a conflict, to the very tree the rebuild holds, is the approved change on new context, so it is not
//! compared; a file the replay left a conflict in always is, so the lines that resolve it (new lines the person never
//! saw) ask again. A conflict resolved only in unrouted files touches nothing the person judged. Any other change to a
//! routed file, however small, asks the person again, and the card names the files and shows the range-diff.
use super::{coding, Error, Result, Runtime};
use crate::path_routes::PathRules;
use farcooler_core::charter_landing::Route;
use farcooler_workflow::{digest, CarryBases, Command, Definition, Grant, PassCheck, StageKind, Target, MAX_CARRY_CHANGED_PATHS,
    MAX_RANGE_DIFF_BYTES};
use std::collections::BTreeSet;
use std::path::Path;

impl Runtime {
    /// Answer each comparison a waiting ticket is owed. One that can't be read now is looked at again next time.
    pub(in crate::workflow_runtime) async fn check_pass_carries(&self, workspaces: &[String], now_ms: i64) -> Result<()> {
        for workspace in workspaces {
            if self.shutdown.as_ref().is_some_and(|s| *s.borrow()) { break; }
            if self.service_mode && self.store.workflow_board_deleted(workspace)? { continue; }
            let Some(state) = self.state_shared(workspace)? else { continue };
            for check in state.pass_checks() {
                let compared = match self.compare_pass(workspace, &state, &check).await {
                    Ok(compared) => compared,
                    Err(error) => {
                        tracing::debug!(%workspace, item = %check.item, %error, "a rebuilt candidate could not be compared with its pass");
                        continue;
                    }
                };
                let command = Command::CarryPass { item: check.item.clone(), run: check.run, step: check.step,
                    approved: check.approved, candidate: check.candidate, unchanged: compared.unchanged(),
                    range_diff: compared.range_diff, bases: Some(compared.bases), changed: compared.changed };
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
        let routes = Routes::of(&item.definition, &check.step);
        compare(&exec.repository(), &head, &check.approved, &check.candidate, &routes).await
    }
}

/// The paths a person step is asked about (ov-1954). The step a route's `ask` leads to judges the paths that route's
/// rules send to `ask`. Every other person step (a gate before the route, say) judges the whole change, as does one
/// whose route's rules can't be read: then every path is routed.
pub(in crate::workflow_runtime) struct Routes(Vec<PathRules>);
impl Routes {
    pub fn of(definition: &Definition, step: &str) -> Self {
        let mut rules = Vec::new();
        for route in definition.stages.iter().filter(|s| s.kind == StageKind::Route
            && matches!(s.routes.get("ask"), Some(Target::Step(to)) if to == step))
        {
            // Rules that can't be read narrow nothing.
            match route.operation.arguments.get(1).and_then(|a| PathRules::read(a)) {
                Some(read) => rules.push(read),
                None => return Self(Vec::new()),
            }
        }
        Self(rules)
    }
    #[cfg(test)]
    pub fn all() -> Self { Self(Vec::new()) }
    #[cfg(test)]
    pub fn rules(rules: PathRules) -> Self { Self(vec![rules]) }
    fn routed(&self, path: &str) -> bool {
        self.0.is_empty() || self.0.iter().any(|rules| rules.route_of(&[path.to_owned()]) == Route::Ask)
    }
}

/// What the runtime saw: where each change starts, the routed files the rebuild changed beyond the approved change
/// (none: the pass carries over), and the range-diff between the two.
#[derive(Debug, PartialEq, Eq)]
pub(in crate::workflow_runtime) struct Compared { pub bases: CarryBases, pub changed: Vec<String>, pub range_diff: String }
impl Compared {
    pub fn unchanged(&self) -> bool { self.changed.is_empty() }
}

/// Compare the change `approved` makes against its own base with the one `candidate` makes against its own, both
/// bases taken where each meets `head`, over the paths `routes` sends to the person. The passed change is replayed
/// onto the candidate's base; a conflict there is left in the tree with its markers. A routed file is the same when
/// the replay put it, without a conflict, exactly as the candidate holds it, or when its change against its own base
/// has the approved one's patch-id. Nothing else: lines that resolve a conflict in a routed file are new to the person.
pub(in crate::workflow_runtime) async fn compare(repository: &Path, head: &str, approved: &str, candidate: &str, routes: &Routes) -> Result<Compared> {
    for commit in [approved, candidate] {
        git(repository, &["cat-file", "-e", &format!("{commit}^{{commit}}")]).await?;
    }
    let approved_base = git(repository, &["merge-base", head, approved]).await?;
    let candidate_base = git(repository, &["merge-base", head, candidate]).await?;
    let range_diff = range_diff(repository, &approved_base, approved, &candidate_base, candidate).await;
    let mut changed = Vec::new();
    for path in touched(repository, &approved_base, approved, &candidate_base, candidate).await? {
        if !routes.routed(&path) { continue; }
        if patch_id(repository, &approved_base, approved, &path).await? == patch_id(repository, &candidate_base, candidate, &path).await? {
            continue;
        }
        changed.push(path);
        // The card names some; the range-diff shows the rest. One is enough to ask again.
        if changed.len() == MAX_CARRY_CHANGED_PATHS { break; }
    }
    Ok(Compared { bases: CarryBases { approved: approved_base, candidate: candidate_base }, changed, range_diff })
}

/// The files the rebuild may have changed beyond the passed change: where the candidate's tree differs from the passed
/// change replayed onto the candidate's base, and every file that replay left a conflict in, even one the candidate
/// holds with its markers as they are.
async fn touched(repository: &Path, approved_base: &str, approved: &str, candidate_base: &str, candidate: &str)
    -> Result<BTreeSet<String>>
{
    let merge_base = format!("--merge-base={approved_base}");
    let replay = crate::git::git(repository, &["merge-tree", "--write-tree", "--name-only", "-z", "--no-messages",
        &merge_base, candidate_base, approved]).await.map_err(|_| Error::Refused("git merge-tree failed"))?;
    // 0: the passed change replays cleanly; 1: it conflicts, and the tree holds the markers. Anything else is an error.
    if !matches!(replay.code, Some(0 | 1)) { return Err(Error::Refused("git merge-tree refused")); }
    let mut fields = replay.stdout.split('\0').filter(|f| !f.is_empty());
    let replayed = fields.next().ok_or(Error::Refused("git merge-tree wrote no tree"))?.trim().to_owned();
    let mut touched: BTreeSet<String> = fields.map(str::to_owned).collect();
    let rebuilt = git(repository, &["rev-parse", &format!("{candidate}^{{tree}}")]).await?;
    if replayed == rebuilt { return Ok(touched); }
    let differ = crate::git::git(repository, &["diff", "--name-only", "-z", "--no-renames", &replayed, &rebuilt]).await
        .ok().filter(|o| o.ok).ok_or(Error::Refused("git diff failed"))?;
    touched.extend(differ.stdout.split('\0').filter(|p| !p.is_empty()).map(str::to_owned));
    Ok(touched)
}

/// A patch-id for the change `commit` makes to `path` against `base`: its diff without line numbers or blob names, so
/// the same change made on another base has the same one (`git patch-id`, keeping whitespace: a whitespace change is
/// a change). A binary file keeps its blob names, since its diff shows no lines to compare.
async fn patch_id(repository: &Path, base: &str, commit: &str, path: &str) -> Result<String> {
    let diff = crate::git::git(repository, &["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--full-index",
        base, commit, "--", &format!(":(literal){path}")]).await.ok().filter(|o| o.ok).ok_or(Error::Refused("git diff failed"))?;
    Ok(digest(&normalized_patch(&diff.stdout)))
}

/// A file's diff as a patch-id reads it: hunk headers lose their line numbers, and the index line goes unless the
/// file is binary.
pub(in crate::workflow_runtime) fn normalized_patch(diff: &str) -> Vec<&str> {
    let binary = diff.lines().any(|l| l.starts_with("Binary files ") || l == "GIT binary patch");
    diff.lines().filter_map(|line| {
        if line.starts_with("@@ ") { Some("@@") }
        else if line.starts_with("index ") && !binary { None }
        else { Some(line) }
    }).collect()
}

/// `git range-diff` of the passed change and the rebuilt one, as much of it as a card shows.
async fn range_diff(repository: &Path, approved_base: &str, approved: &str, candidate_base: &str, candidate: &str) -> String {
    let (old, new) = (format!("{approved_base}..{approved}"), format!("{candidate_base}..{candidate}"));
    // A creation factor of 100 pairs a small commit with its rebuild even when a line of it changed, so the card shows
    // that line rather than both whole commits (ov-1954).
    let text = match crate::git::git(repository, &["range-diff", "--no-color", "--creation-factor=100", &old, &new]).await {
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
