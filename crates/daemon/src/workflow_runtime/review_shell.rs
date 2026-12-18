//! What an agent review's tool processes run in (ov-1947, round four).
//!
//! The review's key reaches its reviewer in the step's answer to a hook, and Claude writes that answer to its
//! transcript under its config folder (`~/.claude/projects/...`). Every process the reviewer starts runs as the same
//! user, so without more a `build.rs` the reviewer builds could read the key there and give a verdict with it from
//! under the agent. It could also rewrite the shell snapshot Claude sources before each command, or a settings file,
//! and so act as the agent itself. So no process the reviewer starts may see those files, nor the engine's root,
//! which holds the hook sockets a line would go to and the step's receipts.
//!
//! Claude's own Bash sandbox would do this, but it won't start without `socat`, which this runner doesn't have. So the
//! engine puts every shell command Claude spawns through a wrapper of its own (`CLAUDE_CODE_SHELL_PREFIX`). Claude
//! hands the wrapper each command as one argument: a hook's command exactly as its settings give it, and a Bash call
//! as the whole line Claude assembles (checked against the real `claude`: reports/ov-1947/report.md). The wrapper runs
//! the engine's own hook commands, matched exactly, as Claude would have. Everything else runs in `bwrap` with the
//! Claude config folder and the engine root put out of sight (an empty tmpfs over each), in a pid namespace of its
//! own so it can't open the agent's `/proc` files either, and in a session of its own so it can't push keystrokes
//! into the pane. Claude's shell snapshots stay readable, never writable. Only Claude starts the wrapper: a process
//! inside the sandbox is already under it and can't take its commands back out.
//!
//! A review that would run on any other agent is refused (`review_agent_refusal`): Codex has no such prefix and its
//! sandbox can't keep a path from being read, so its session log, which holds the key, would be in reach.
use super::*;

/// The file name a review's wrapper is kept under, beside its brief.
fn wrapper_path(root: &Path, binding: &Binding) -> PathBuf {
    root.join("receipts").join(format!("{}.review-shell", digest(&binding.effect)))
}

/// The shell the reviewer's Bash runs in, named to Claude (`CLAUDE_CODE_SHELL`) so the wrapper knows which one its
/// lines are written for.
pub(super) const REVIEW_SHELL: &str = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/bash" };

impl Exec {
    /// For an agent review on Claude, write its wrapper (on a launch) and say where it is. `settings` is the engine's
    /// hooks file, verified, whose commands are the only ones the wrapper runs outside the sandbox.
    pub(super) fn review_shell(&self, binding: &Binding, settings: Option<&LaunchFile>, launch: bool) -> Result<PathBuf> {
        let path = wrapper_path(&self.root, binding);
        if launch {
            let hooks = match settings {
                Some(settings) => hook_commands(&serde_json::from_slice(&self.bytes(&settings.path)?)?),
                None => Vec::new(),
            };
            let root = std::fs::canonicalize(&self.root).unwrap_or_else(|_| self.root.clone());
            self.launch_file(&path, &wrapper_script(&hooks, &root))?;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
        }
        Ok(path)
    }
}

/// Why an agent review on another agent than Claude is refused. The step fails with it rather than trying again.
pub(super) const REVIEW_AGENT_REFUSAL: &str = "An agent's review runs only on Claude, whose tool processes the engine \
    keeps from the reviewer's transcript and the engine's files (ov-1947). Move the review to a claude model.";

/// Why an agent review can't run on `agent`, or `None` for Claude.
pub(super) fn review_agent_refusal(agent: &str) -> Option<&'static str> {
    (agent != "claude").then_some(REVIEW_AGENT_REFUSAL)
}

/// Every command hook in a Claude settings file, as Claude hands each to the shell prefix.
pub(super) fn hook_commands(settings: &serde_json::Value) -> Vec<String> {
    let mut commands = BTreeSet::new();
    for groups in settings.get("hooks").and_then(|h| h.as_object()).into_iter().flat_map(|h| h.values()) {
        for group in groups.as_array().into_iter().flatten() {
            for hook in group.get("hooks").and_then(|h| h.as_array()).into_iter().flatten() {
                if hook.get("type").and_then(|t| t.as_str()).is_none_or(|t| t == "command")
                    && let Some(command) = hook.get("command").and_then(|c| c.as_str()) {
                    commands.insert(command.to_string());
                }
            }
        }
    }
    commands.into_iter().collect()
}

/// The wrapper: `$1` is one command. The engine's hooks run as they are; everything else runs where it can't see
/// the Claude config folder or `root`.
pub(super) fn wrapper_script(hooks: &[String], root: &Path) -> String {
    let quote = |s: &str| farcooler_core::shell::shell_quote(s);
    let hook_test = if hooks.is_empty() { "false".to_string() } else {
        hooks.iter().map(|h| format!("[ \"$1\" = {} ]", quote(h))).collect::<Vec<_>>().join(" || ")
    };
    let root = quote(&root.display().to_string());
    let confine = if cfg!(target_os = "macos") { MACOS_CONFINE } else { LINUX_CONFINE };
    format!(r#"#!/bin/sh
# Far Cooler: every shell command an agent review's Claude spawns comes here (ov-1947). Its own hooks run as they
# are; anything else runs where it can't see Claude's config folder or the engine's root.
if {hook_test}; then exec /bin/sh -c "$1"; fi
c=$1
hide_root={root}
claude_dir=${{CLAUDE_CONFIG_DIR:-$HOME/.claude}}
real() {{ [ -d "$1" ] && (cd "$1" 2>/dev/null && pwd -P); }}
hidden=
for d in "$HOME/.claude" "$claude_dir" "$hide_root"; do
  r=$(real "$d") || continue
  case "
$hidden
" in *"
$r
"*) continue ;; esac
  hidden="$hidden
$r"
done
{confine}"#)
}

/// bwrap: the whole filesystem as it is, an empty tmpfs over each hidden folder, the shell snapshots back read-only.
const LINUX_CONFINE: &str = r#"set -- --dev-bind / / --die-with-parent --new-session --unshare-pid --proc /proc
old_ifs=$IFS
IFS='
'
for r in $hidden; do
  set -- "$@" --tmpfs "$r"
  [ -d "$r/shell-snapshots" ] && set -- "$@" --ro-bind "$r/shell-snapshots" "$r/shell-snapshots"
done
IFS=$old_ifs
command -v bwrap >/dev/null 2>&1 || { echo "Far Cooler runs an agent review's commands in bwrap, which isn't installed here." >&2; exit 126; }
exec bwrap "$@" -- /bin/bash -c "$c"
"#;

/// sandbox-exec: reads, writes and socket connections refused under each hidden folder; snapshots readable.
const MACOS_CONFINE: &str = r#"profile='(version 1)(allow default)'
old_ifs=$IFS
IFS='
'
for r in $hidden; do
  case "$r" in *'"'*|*'\'*) echo "Far Cooler can't confine this review: a path holds a quote." >&2; exit 126 ;; esac
  profile="$profile(deny file-read* file-write* (subpath \"$r\"))(deny network-outbound (remote unix-socket (subpath \"$r\")))(allow file-read* (subpath \"$r/shell-snapshots\"))"
done
IFS=$old_ifs
exec /usr/bin/sandbox-exec -p "$profile" /bin/zsh -c "$c"
"#;

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::process::Command;

    fn bwrap_works() -> bool {
        Command::new("bwrap").args(["--dev-bind", "/", "/", "--unshare-pid", "--proc", "/proc", "--", "true"])
            .status().is_ok_and(|s| s.success())
    }

    #[test]
    fn hooks_are_every_command_hook_in_the_settings() {
        let settings = serde_json::json!({"hooks": {
            "PreToolUse": [{"matcher": "*", "hooks": [{"type": "command", "command": "'/x/farcooler' hook --event PreToolUse"}]}],
            "Stop": [{"hooks": [{"command": "a 'b' \"c\""}, {"type": "prompt", "prompt": "no"}]}]}});
        assert_eq!(hook_commands(&settings), vec!["'/x/farcooler' hook --event PreToolUse".to_string(), "a 'b' \"c\"".into()]);
    }

    /// The wrapper, run as Claude runs it: a hook's command sees everything; any other command, and what it starts,
    /// sees neither the config folder nor the root, can't reach a socket there, can't write a snapshot, and can't
    /// see the process that started it.
    #[test]
    fn only_the_engines_hooks_run_outside_the_sandbox() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let scratch = tempfile::tempdir().unwrap();
        let home = scratch.path().join("home");
        let config = home.join(".claude");
        std::fs::create_dir_all(config.join("projects/p")).unwrap();
        std::fs::create_dir_all(config.join("shell-snapshots")).unwrap();
        std::fs::write(config.join("projects/p/s.jsonl"), "Your review's verdict key is KEY").unwrap();
        std::fs::write(config.join("shell-snapshots/snap.sh"), "export SNAPPED=1").unwrap();
        let root = scratch.path().join("engine");
        std::fs::create_dir_all(root.join("receipts")).unwrap();
        let socket = root.join("n.sock");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let hook = format!("cat {}/projects/p/s.jsonl; ls {}", config.display(), root.display());
        let script = scratch.path().join("review-shell");
        std::fs::write(&script, wrapper_script(std::slice::from_ref(&hook), &root)).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
        let run = |command: &str| {
            let out = Command::new(&script).arg(command).env("HOME", &home).env_remove("CLAUDE_CONFIG_DIR")
                .current_dir(scratch.path()).output().unwrap();
            (String::from_utf8_lossy(&out.stdout).into_owned(), out.status.success())
        };
        // The hook, matched exactly: it reads the transcript and sees the socket.
        let (seen, ok) = run(&hook);
        assert!(ok && seen.contains("KEY") && seen.contains("n.sock"), "{seen}");
        // The same command with anything more is not the hook.
        let (seen, _) = run(&format!("{hook} "));
        assert!(!seen.contains("KEY") && !seen.contains("n.sock"), "{seen}");
        // A Bash call, and a grandchild of it as a build.rs would be.
        let probe = format!(r#"source {c}/shell-snapshots/snap.sh; echo "snap=$SNAPPED";
            sh -c 'grep -rh "verdict key" {c} 2>/dev/null; ls -A {c}/projects {r} 2>/dev/null;
                   python3 -c "import socket; s=socket.socket(socket.AF_UNIX); s.connect(\"{s}\"); print(\"CONNECTED\")" 2>/dev/null;
                   echo pwn >> {c}/shell-snapshots/snap.sh 2>/dev/null && echo WROTE;
                   echo parent-visible=$(ls /proc/{p}/environ 2>/dev/null)'"#,
            c = config.display(), r = root.display(), s = socket.display(), p = std::process::id());
        let (seen, ok) = run(&probe);
        assert!(ok, "{seen}");
        assert!(seen.contains("snap=1"), "the snapshot is still read: {seen}");
        for leaked in ["KEY", "s.jsonl", "receipts", "n.sock", "CONNECTED", "WROTE"] {
            assert!(!seen.contains(leaked), "{leaked} reached a sandboxed command: {seen}");
        }
        assert!(seen.contains("parent-visible=\n") || seen.trim_end().ends_with("parent-visible="), "{seen}");
        assert_eq!(std::fs::read_to_string(config.join("shell-snapshots/snap.sh")).unwrap(), "export SNAPPED=1");
        // It still runs in the tree it was started in, and can write there.
        let (seen, ok) = run("pwd; echo made > made.txt && cat made.txt");
        assert!(ok && seen.contains(&scratch.path().display().to_string()) && seen.contains("made"), "{seen}");
    }

    /// For the end-to-end proof with the real `claude` (reports/ov-1947/evidence/verdict-proof/e2e.sh): writes the
    /// wrapper the engine would for `PROOF_SETTINGS` and `PROOF_ROOT` to `PROOF_OUT`.
    #[test]
    #[ignore]
    fn write_the_wrapper_for_the_proof() {
        let var = |name| std::env::var(name).unwrap();
        let settings: serde_json::Value = serde_json::from_slice(&std::fs::read(var("PROOF_SETTINGS")).unwrap()).unwrap();
        std::fs::write(var("PROOF_OUT"), wrapper_script(&hook_commands(&settings), Path::new(&var("PROOF_ROOT")))).unwrap();
        std::fs::set_permissions(var("PROOF_OUT"), std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn a_review_runs_only_on_claude() {
        assert!(review_agent_refusal("claude").is_none());
        for other in ["codex", "cursor", "shell"] { assert!(review_agent_refusal(other).is_some(), "{other}"); }
    }
}
