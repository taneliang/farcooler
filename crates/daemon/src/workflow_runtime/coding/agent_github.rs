//! An engine agent holds no GitHub credential of the owner's (ov-1943, ov-1927 finding C-1).
//!
//! Agents run as the owner's Unix user. Before this change, a build's `gh` read the owner's login
//! (`~/.config/gh`, scopes `repo, workflow, gist`), and its `git push` signed in through it: the owner's global
//! git config names `gh auth git-credential` as GitHub's credential helper. A prompt-injected agent could push a
//! workflow file, or `main`. An agent needs no GitHub write: the engine pushes, from its private landing
//! repository (`coding_landing::landing_environment`).
//!
//! So every Build and Review step's process gets a GitHub environment of its own, as a local launch resource
//! (like its scratch, never part of the pinned command, so a process fact from an older build still matches):
//! - `GH_CONFIG_DIR` is the engine's `agent-gh` folder, which holds no login. The owner may sign a *read-only*
//!   fine-grained token in there (`GH_CONFIG_DIR=<engine root>/agent-gh gh auth login --insecure-storage
//!   --with-token`), and then agents read with it. Nothing else in it is ever written by the engine.
//! - Without such a token, `GH_TOKEN` is a placeholder that is no credential. Otherwise gh, finding no token in
//!   its config, asks the system keyring (the macOS keychain), where the owner's own login is kept.
//! - Every token variable the command carried is taken away.
//! - git's credential helpers are reset (`credential.helper=` as an env config entry, which outranks every
//!   config file and clears the helpers they named); with a read-only token, gh's helper answers with that.
//!   No prompt can be shown, so a push to an `https://` origin fails at sign-in.
//! - git's ssh uses no ssh config, no agent and no key file, so a push to an `ssh://` or `git@` origin fails at
//!   sign-in too.
//!
//! This scopes the environment the engine hands an agent; it is not a wall. The wall is the view the agent's
//! processes run in, where `~/.config/gh` and the owner's other sign-ins are empty (`agent_view`, ov-2140).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The engine's own gh configuration folder for agents, under the engine root.
pub(in crate::workflow_runtime) const FOLDER: &str = "agent-gh";
/// What `GH_TOKEN` holds when the agents' folder has no token: not a credential, and it says why.
pub(in crate::workflow_runtime) const NO_TOKEN: &str = "farcooler-agents-hold-no-github-token";
/// Every variable gh or git would take a GitHub token from.
const TOKEN_VARIABLES: [&str; 4] = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
/// Programs git or ssh would ask for a password with.
const ASKERS: [&str; 3] = ["GIT_ASKPASS", "SSH_ASKPASS", "GIT_SSH"];
/// git's ssh for an agent: no config (so no `IdentityFile` from it), no agent, no key file, never a prompt.
pub(in crate::workflow_runtime) const AGENT_SSH: &str =
    "ssh -F /dev/null -o IdentitiesOnly=yes -o IdentityAgent=none -o IdentityFile=none -o BatchMode=yes";

/// Make the agents' gh folder under `root`, owner-only, and refuse one that is a link.
pub(in crate::workflow_runtime) fn prepare(root: &Path) -> std::io::Result<PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    let folder = root.join(FOLDER);
    match std::fs::DirBuilder::new().mode(0o700).create(&folder) {
        Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => return Err(error),
        _ => {}
    }
    if !folder.symlink_metadata()?.file_type().is_dir() {
        return Err(std::io::Error::other("the agents' gh folder is not a folder"));
    }
    Ok(folder)
}

/// Whether the owner signed a token into the agents' folder, kept in its `hosts.yml` (not the keyring, whose
/// entry for github.com is the owner's own login).
pub(in crate::workflow_runtime) fn holds_token(folder: &Path) -> bool {
    std::fs::read_to_string(folder.join("hosts.yml")).is_ok_and(|text| text.lines().any(|l| l.trim_start().starts_with("oauth_token:")))
}

/// Scope `environment` to the agents' gh `folder`. `gh` answers git's credential requests when the folder
/// `holds_token`; otherwise nothing does.
pub(in crate::workflow_runtime) fn scope(environment: &mut BTreeMap<String, String>, folder: &Path, holds_token: bool, gh: Option<&Path>) {
    for key in TOKEN_VARIABLES.iter().chain(ASKERS.iter()) { environment.remove(*key); }
    environment.insert("GH_CONFIG_DIR".into(), folder.to_string_lossy().into_owned());
    environment.insert("GH_NO_UPDATE_NOTIFIER".into(), "1".into());
    if !holds_token { environment.insert("GH_TOKEN".into(), NO_TOKEN.into()); }
    environment.insert("GIT_TERMINAL_PROMPT".into(), "0".into());
    environment.insert("GCM_INTERACTIVE".into(), "never".into());
    environment.insert("GIT_SSH_COMMAND".into(), AGENT_SSH.into());
    let mut pins = vec![("credential.helper".to_string(), String::new())];
    if let (true, Some(gh)) = (holds_token, gh) {
        pins.push(("credential.helper".into(), format!("!'{}' auth git-credential", gh.display())));
    }
    let pins: Vec<(&str, &str)> = pins.iter().map(|(key, value)| (key.as_str(), value.as_str())).collect();
    pin_git(environment, &pins);
}

/// Add git configuration to `environment`, after what is pinned there already. It outranks every config file.
pub(in crate::workflow_runtime) fn pin_git(environment: &mut BTreeMap<String, String>, pins: &[(&str, &str)]) {
    let count: usize = environment.get("GIT_CONFIG_COUNT").and_then(|c| c.parse().ok()).unwrap_or(0);
    for (i, (key, value)) in pins.iter().enumerate() {
        environment.insert(format!("GIT_CONFIG_KEY_{}", count + i), (*key).into());
        environment.insert(format!("GIT_CONFIG_VALUE_{}", count + i), (*value).into());
    }
    environment.insert("GIT_CONFIG_COUNT".into(), (count + pins.len()).to_string());
}

/// Scope a Build or Review step's `environment`, with the agents' folder under the engine `root`.
pub(in crate::workflow_runtime) fn scope_step(root: &Path, environment: &mut BTreeMap<String, String>) -> std::io::Result<()> {
    let folder = prepare(root)?;
    let holds = holds_token(&folder);
    let gh = farcooler_core::programs::find("gh");
    scope(environment, &folder, holds, gh.as_deref());
    Ok(())
}

#[cfg(test)]
#[path = "agent_github_tests.rs"]
mod tests;
