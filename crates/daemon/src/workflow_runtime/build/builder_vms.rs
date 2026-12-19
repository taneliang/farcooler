//! A builder's VM ends with its step (ov-1604).
//!
//! A VM leaves the agent's process group, and Lima keeps it under the account's home, so ending the agent
//! left it running and the step waiting on it. A Build or Review gets Lima and Colima homes inside its
//! scratch, and what is running there when the agent has ended is the step's, so the engine stops it. So is
//! a Docker container that mounts the scratch, or the worktree for a Build in a tree of the engine's own.
//! What it can't stop, it names on the ticket with the command. A VM the agent put somewhere else is only
//! named (`native_hold::leftover_reason`): the engine can't tell it from one the owner means to keep.
use super::{Binding, EffectKind, Exec, StageKind};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

const LIMA_ENV: &str = "LIMA_HOME";
const COLIMA_ENV: &str = "COLIMA_HOME";
const LIMA_DIR: &str = "l";
const COLIMA_DIR: &str = "c";
/// A forced stop takes seconds; one that hangs is named for a person instead.
const STOP_WAIT: Duration = Duration::from_secs(60);
const LIST_WAIT: Duration = Duration::from_secs(10);

/// Point a step's VM tools into its scratch, over anything the configured environment says.
pub(in crate::workflow_runtime) fn homes(scratch: &Path, environment: &mut BTreeMap<String, String>) {
    for (key, dir) in [(LIMA_ENV, LIMA_DIR), (COLIMA_ENV, COLIMA_DIR)] {
        environment.insert(key.into(), scratch.join(dir).to_string_lossy().into_owned());
    }
}

impl Exec {
    fn unstopped_path(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.vm-cleanup", super::digest(&binding.effect)))
    }

    /// What the engine couldn't stop for this step, as a sentence for its ticket.
    pub(in crate::workflow_runtime) fn unstopped_machines(&self, binding: &Binding) -> Option<String> {
        std::fs::read_to_string(self.unstopped_path(binding)).ok()
    }

    /// Stop the VMs and containers a Build or Review left running. Call only once its agent has ended.
    /// Returns how many were stopped.
    pub(in crate::workflow_runtime) async fn stop_step_machines(&self, binding: &Binding) -> usize {
        let kind = &binding.effect.kind;
        if !matches!(kind, EffectKind::Execute(StageKind::Build | StageKind::Review(_))) { return 0; }
        let Ok(scratch) = self.step_scratch(binding) else { return 0 };
        // The step's own PATH and HOME find its tools and the Docker context the agent used.
        let environment = self.bound_command(binding, false, true).map(|command| command.environment).unwrap_or_default();
        // A named tree is one people work in, and a Review shares its tree with a check running beside it.
        let tree = (matches!(kind, EffectKind::Execute(StageKind::Build)) && binding.effect.tree.is_none())
            .then(|| self.tree(binding));
        let mut stopped = 0;
        let mut unstopped = Vec::new();
        for home in [scratch.join(LIMA_DIR), scratch.join(COLIMA_DIR).join("_lima")] {
            for name in running_instances(&home) {
                let mut lima = environment.clone();
                lima.insert(LIMA_ENV.into(), home.to_string_lossy().into_owned());
                if run("limactl", &["stop", "--force", &name], &lima, STOP_WAIT).await.is_some() { stopped += 1; }
                else { unstopped.push(crate::native_hold::lima_stop(&home.to_string_lossy(), &name)); }
            }
        }
        // No answer means no Docker here, or no daemon running, so nothing of the step's is running in one.
        let format = "{{.ID}}\t{{.Mounts}}\t{{.Label \"com.docker.compose.project.working_dir\"}}";
        if let Some(listed) = run("docker", &["ps", "--no-trunc", "--format", format], &environment, LIST_WAIT).await {
            let roots: Vec<&Path> = std::iter::once(scratch.as_path()).chain(tree.as_deref()).collect();
            for id in containers_under(&listed, &roots) {
                if run("docker", &["stop", &id], &environment, STOP_WAIT).await.is_some() { stopped += 1; }
                else { unstopped.push(format!("docker stop {id}")); }
            }
        }
        if unstopped.is_empty() {
            // An earlier try may have failed on what this one stopped.
            let _ = std::fs::remove_file(self.unstopped_path(binding));
        } else {
            let reason = format!("The engine couldn't stop what this step left running. To stop it, run: {}", unstopped.join(" ; "));
            tracing::warn!(effect = %binding.effect.id, %reason, "a step's VM is still running");
            if let Err(error) = std::fs::write(self.unstopped_path(binding), &reason) {
                tracing::warn!(effect = %binding.effect.id, %error, "could not keep the VM's stop command");
            }
        }
        stopped
    }

    /// Put what couldn't be stopped on the ticket, for a step with no other cleanup note to carry it.
    pub(in crate::workflow_runtime) fn record_unstopped_machines(&self, binding: &Binding) {
        let Some(reason) = self.unstopped_machines(binding) else { return };
        match self.store.workflow_record_process_cleanup(&binding.workspace, &binding.effect, &reason) {
            Ok(true) => crate::engine_stuck::announce_change(uuid::Uuid::parse_str(&binding.workspace).ok()),
            Ok(false) => {}
            Err(error) => tracing::warn!(effect = %binding.effect.id, %error, "could not record a step's running VM"),
        }
    }
}

/// Lima instances in `home` with a host agent on record. Lima removes the record when the VM stops.
fn running_instances(home: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(home) else { return Vec::new() };
    let mut names: Vec<String> = entries.filter_map(|entry| entry.ok())
        // A link could name a VM outside the step's scratch.
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()) && entry.path().join("ha.pid").exists())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name.starts_with(|c: char| c.is_ascii_alphanumeric())
            && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)))
        .collect();
    names.sort();
    names
}

/// The containers in a `docker ps` listing that mount, or were composed in, one of `roots`.
fn containers_under(listed: &str, roots: &[&Path]) -> Vec<String> {
    let under = |text: &str| {
        // Docker Desktop reports a bind mount's source under /host_mnt, and macOS spells /tmp two ways.
        let text = text.strip_prefix("/host_mnt").unwrap_or(text);
        // Linux has no /private spelling, so the path as reported has to match too (ov-1605).
        let private = (cfg!(target_os = "macos") && (text.starts_with("/tmp/") || text.starts_with("/var/"))) // tmp-exempt: how Docker spells a mount macOS resolves
            .then(|| format!("/private{text}"));
        roots.iter().any(|root| Path::new(text).starts_with(root)
            || private.as_deref().is_some_and(|private| Path::new(private).starts_with(root)))
    };
    listed.lines().filter_map(|line| {
        let mut fields = line.split('\t');
        let id = fields.next().filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric()))?;
        fields.flat_map(|field| field.split(',')).any(under).then(|| id.to_string())
    }).collect()
}

/// Run a VM tool found on the step's PATH, or where Homebrew and Docker put them. Its output when it succeeded.
async fn run(program: &str, args: &[&str], environment: &BTreeMap<String, String>, limit: Duration) -> Option<String> {
    let path = environment.get("PATH").map_or("/usr/bin:/bin", String::as_str);
    let found = path.split(':').chain(["/opt/homebrew/bin", "/usr/local/bin"]).filter(|dir| dir.starts_with('/'))
        .map(|dir| Path::new(dir).join(program)).find(|candidate| candidate.is_file())?;
    let mut command = tokio::process::Command::new(found);
    command.args(args).env_clear().envs(environment).env("PATH", format!("{path}:/opt/homebrew/bin:/usr/local/bin"))
        .stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true);
    let output = tokio::time::timeout(limit, command.output()).await.ok()?.ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(test)]
mod tests;
