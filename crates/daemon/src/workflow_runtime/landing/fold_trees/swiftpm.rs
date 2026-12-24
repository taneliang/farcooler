//! A SwiftPM scratch directory contains Git repositories that can be regenerated from its pins.
use super::*;
use serde_json::Value;

/// Every repository found by inventory must belong to a pinned SwiftPM checkout/mirror pair.
/// An unrelated repository under an ignored directory is still user data.
pub(in crate::workflow_runtime) async fn check_nested_repositories(nested: &[PathBuf]) -> std::result::Result<(), String> {
    let mut remaining: BTreeSet<_> = nested.iter().map(PathBuf::as_path).collect();
    for checkout in remaining.clone() {
        let Some(cache) = checkout.parent().filter(|p| p.ends_with(".build/checkouts")).and_then(Path::parent) else {
            continue;
        };
        if let Some(mirror) = verified_pair(cache, checkout, &remaining).await {
            remaining.remove(checkout);
            remaining.remove(mirror);
        }
    }
    match remaining.first() {
        Some(path) => Err(format!("landing tree contains unverified Git metadata at {}", path.display())),
        None => Ok(()),
    }
}

async fn verified_pair<'a>(cache: &Path, checkout: &Path, nested: &BTreeSet<&'a Path>) -> Option<&'a Path> {
    let name = checkout.file_name()?.to_str()?;
    let state: Value = serde_json::from_slice(&std::fs::read(cache.join("workspace-state.json")).ok()?).ok()?;
    let dependency = state["object"]["dependencies"].as_array()?.iter().find(|dependency|
        dependency["subpath"] == name && dependency["packageRef"]["kind"] == "remoteSourceControl"
            && dependency["state"]["name"] == "sourceControlCheckout")?;
    let location = dependency["packageRef"]["location"].as_str()?;
    if !location.starts_with("https://") { return None; }
    let revision = dependency["state"]["checkoutState"]["revision"].as_str()?;
    let pins: Value = serde_json::from_slice(&std::fs::read(cache.parent()?.join("Package.resolved")).ok()?).ok()?;
    if !pins["pins"].as_array()?.iter().any(|pin| pin["identity"] == dependency["packageRef"]["identity"]
        && pin["location"] == location && pin["state"]["revision"] == revision) { return None; }

    let git_dir = checkout.join(".git");
    if !git_dir.symlink_metadata().ok()?.is_dir() || git_dir.join("worktrees").try_exists().ok()? {
        return None;
    }
    let origin = read_git(checkout, &["config", "--local", "--get", "remote.origin.url"]).await?;
    let mirror = *nested.get(Path::new(&origin))?;
    let suffix = mirror.file_name()?.to_str()?.strip_prefix(name)?.strip_prefix('-')?;
    if mirror.parent()? != cache.join("repositories") || suffix.len() != 8
        || !suffix.bytes().all(|b| b.is_ascii_hexdigit())
        || mirror.join("worktrees").try_exists().ok()? {
        return None;
    }
    if read_git(mirror, &["rev-parse", "--is-bare-repository"]).await? != "true"
        || read_git(mirror, &["config", "--local", "--get", "remote.origin.url"]).await? != location
        || read_git(mirror, &["config", "--local", "--get", "remote.origin.fetch"]).await? != "+refs/*:refs/*"
        || read_git(mirror, &["config", "--local", "--get", "remote.origin.mirror"]).await? != "true"
        || read_git(checkout, &["rev-parse", "HEAD"]).await? != revision
        || !read_git(checkout, &["status", "--porcelain", "--untracked-files=all", "--ignored", "--ignore-submodules=none"]).await?.is_empty()
        || !read_git(checkout, &["rev-list", "--max-count=1", "HEAD", "--all", "--reflog", "--not", "--remotes=origin", "--tags"]).await?.is_empty()
        || !matching_refs(checkout, mirror).await? {
        return None;
    }
    Some(mirror)
}

/// SwiftPM checks the mirror out through origin. Preserve a pair with divergent
/// branches or tags. GitHub's pull refs are present only in its source mirror.
async fn matching_refs(checkout: &Path, mirror: &Path) -> Option<bool> {
    let format = "--format=%(refname) %(objectname)";
    let refs = read_git(mirror, &["for-each-ref", format]).await?;
    let mut expected = BTreeSet::new();
    for line in refs.lines() {
        if let Some(branch) = line.strip_prefix("refs/heads/") {
            expected.insert(format!("refs/remotes/origin/{branch}"));
        } else if line.starts_with("refs/tags/") {
            expected.insert(line.to_owned());
        } else if !line.starts_with("refs/pull/") {
            return Some(false);
        }
    }
    let refs = read_git(checkout, &["for-each-ref", format, "refs/remotes/origin", "refs/tags"]).await?;
    let observed = refs.lines().filter(|line| !line.starts_with("refs/remotes/origin/HEAD ")).map(str::to_owned).collect();
    Some(expected == observed)
}

async fn read_git(path: &Path, args: &[&str]) -> Option<String> {
    let output = crate::git::git(path, args).await.ok()?;
    output.ok.then(|| output.stdout.trim_end().into())
}
