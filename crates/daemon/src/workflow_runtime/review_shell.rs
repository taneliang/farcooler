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
//! Round five: the hooks run outside the sandbox, so what they run and read (their program, the link and folders
//! on the way to it, the hooks file) must not be writable from inside, or a `build.rs` could replace the program and
//! run as the next hook. So the sandbox is read-only but for the tree under review, its build folder, its scratch and
//! temp, each with its `.git` read-only, and the wrapper refuses every command if a hook's program or the hooks file
//! is in one of those.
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
            let confinement = self.review_confinement(binding, settings.map(|s| s.path.as_path()), &hooks)?;
            self.launch_file(&path, &wrapper_script(&hooks, &confinement))?;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
        }
        Ok(path)
    }

    /// What a review's sandbox hides, lets it write, and must never let it write (round five).
    pub(super) fn review_confinement(&self, binding: &Binding, settings: Option<&Path>, hooks: &[String]) -> Result<Confinement> {
        let root = std::fs::canonicalize(&self.root).unwrap_or_else(|_| self.root.clone());
        let writable = vec![self.tree(binding), self.step_build_dir(binding)?, self.step_scratch(binding)?];
        let mut protected: Vec<String> = settings.map(|s| s.display().to_string()).into_iter().collect();
        protected.extend(hook_programs(hooks));
        Ok(Confinement { root, writable, protected })
    }
}

/// Where a review's commands run (ov-1947). The whole filesystem is read-only to them but for `writable` (the tree
/// under review, its build folder and scratch; the wrapper adds `/tmp` and `$TMPDIR`), with `root` and Claude's
/// config folder hidden. `protected` is what the engine's hooks run and read outside the sandbox: their programs and
/// the hooks file. The wrapper refuses every command if one of them would be writable inside.
#[derive(Clone, Debug)]
pub(super) struct Confinement { pub root: PathBuf, pub writable: Vec<PathBuf>, pub protected: Vec<String> }

/// The program each hook command runs: its first word, as the shell would split it.
pub(super) fn hook_programs(hooks: &[String]) -> Vec<String> {
    let programs: BTreeSet<String> = hooks.iter()
        .filter_map(|hook| shlex::split(hook).and_then(|words| words.into_iter().next())).collect();
    programs.into_iter().collect()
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

/// Paths, one per line, for the wrapper to loop over, or `None` if one holds a newline and so can't be named so.
fn lines<'a>(paths: impl IntoIterator<Item = &'a str>) -> Option<String> {
    let paths: Vec<&str> = paths.into_iter().collect();
    (!paths.iter().any(|p| p.contains('\n'))).then(|| farcooler_core::shell::shell_quote(&paths.join("\n")))
}

/// The wrapper: `$1` is one command. The engine's hooks run as they are; everything else runs where it can't see
/// the Claude config folder or `root`, and can write only in its tree, its build folder, scratch and temp.
pub(super) fn wrapper_script(hooks: &[String], confinement: &Confinement) -> String {
    let quote = |s: &str| farcooler_core::shell::shell_quote(s);
    let hook_test = if hooks.is_empty() { "false".to_string() } else {
        hooks.iter().map(|h| format!("[ \"$1\" = {} ]", quote(h))).collect::<Vec<_>>().join(" || ")
    };
    let root = quote(&confinement.root.display().to_string());
    let writable: Vec<String> = confinement.writable.iter().map(|p| p.display().to_string()).collect();
    let (writable, protected, unnamed) = match (lines(writable.iter().map(String::as_str)),
        lines(confinement.protected.iter().map(String::as_str))) {
        (Some(writable), Some(protected)) => (writable, protected, ""),
        _ => ("''".into(), "''".into(), "refuse \"a path it names holds a newline\"\n"),
    };
    let confine = if cfg!(target_os = "macos") { MACOS_CONFINE } else { LINUX_CONFINE };
    format!(r#"#!/bin/sh
# Far Cooler: every shell command an agent review's Claude spawns comes here (ov-1947). Its own hooks run as they
# are; anything else runs where it can't see Claude's config folder or the engine's root, and can write only in its
# tree, its build folder, scratch and temp. What the hooks run and read is never in one of those.
if {hook_test}; then exec /bin/sh -c "$1"; fi
c=$1
hide_root={root}
claude_dir=${{CLAUDE_CONFIG_DIR:-$HOME/.claude}}
nl='
'
refuse() {{ echo "Far Cooler can't confine this review: $1" >&2; exit 126; }}
{unnamed}set -f
baked_writable={writable}
baked_protected={protected}
real() {{ [ -d "$1" ] && (cd "$1" 2>/dev/null && pwd -P); }}
# A path as the kernel finds it from its folder: the folder resolved, the last name as it is.
placed() {{ d=$(real "$(dirname "$1")") || return 1; b=$(basename "$1"); [ "$d" = / ] && d=; printf '%s/%s' "$d" "$b"; }}
hidden=
for d in "$HOME/.claude" "$claude_dir" "$hide_root"; do
  r=$(real "$d") || continue
  case "$nl$hidden$nl" in *"$nl$r$nl"*) continue ;; esac
  hidden="$hidden$nl$r"
done
writable=
old_ifs=$IFS
IFS=$nl
for d in $baked_writable /tmp ${{TMPDIR:-/tmp}}; do
  case "$d" in /*) ;; *) refuse "a writable folder isn't a full path: $d" ;; esac
  r=$(real "$d") || continue
  [ "$r" = / ] && refuse "it would make / writable"
  case "$nl$writable$nl" in *"$nl$r$nl"*) continue ;; esac
  writable="$writable$nl$r"
done
# Every form of what the hooks run and read: the path itself and each folder on the way to it, as found from its
# folder, and where it finally leads. None may be in a writable folder, or a command could put something else there.
forms=
for p in $baked_protected; do
  case "$p" in /*) ;; *) p=$(command -v "$p") || continue; case "$p" in /*) ;; *) continue ;; esac ;; esac
  q=$p
  while [ "$q" != / ] && [ -n "$q" ]; do
    f=$(placed "$q") && forms="$forms$nl$f"
    q=$(dirname "$q")
  done
  f=$(readlink -f "$p" 2>/dev/null) && forms="$forms$nl$f"
done
for w in $writable; do
  for f in $forms; do
    case "$f" in "$w"|"$w"/*) IFS=$old_ifs; refuse "$f, which its hooks use, is in $w, which its commands may write" ;; esac
  done
done
IFS=$old_ifs
{confine}"#)
}

/// bwrap: the whole filesystem read-only, the writable folders bound back writable but for their `.git`, an empty
/// tmpfs over each hidden folder, and the shell snapshots back read-only.
const LINUX_CONFINE: &str = r#"set -- --ro-bind / / --dev-bind /dev /dev --die-with-parent --new-session --unshare-pid --proc /proc
IFS=$nl
for w in $writable; do
  set -- "$@" --bind "$w" "$w"
  [ -e "$w/.git" ] && set -- "$@" --ro-bind "$w/.git" "$w/.git"
done
for r in $hidden; do
  set -- "$@" --tmpfs "$r"
  [ -d "$r/shell-snapshots" ] && set -- "$@" --ro-bind "$r/shell-snapshots" "$r/shell-snapshots"
done
IFS=$old_ifs
command -v bwrap >/dev/null 2>&1 || { echo "Far Cooler runs an agent review's commands in bwrap, which isn't installed here." >&2; exit 126; }
exec bwrap "$@" -- /bin/bash -c "$c"
"#;

/// sandbox-exec: writes refused but in the writable folders (not their `.git`) and `/dev`; reads, writes and socket
/// connections refused under each hidden folder; snapshots readable. The last rule that matches wins.
const MACOS_CONFINE: &str = r#"for p in $writable $hidden; do
  case "$p" in *'"'*|*'\'*) refuse "a path holds a quote" ;; esac
done
profile='(version 1)(allow default)(deny file-write* (subpath "/"))(allow file-write* (subpath "/dev"))'
IFS=$nl
for w in $writable; do
  profile="$profile(allow file-write* (subpath \"$w\"))(deny file-write* (subpath \"$w/.git\") (literal \"$w/.git\"))"
done
for r in $hidden; do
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

    /// A folder for a test's files that is in none of the places the wrapper always lets a command write (`/tmp`,
    /// `$TMPDIR`), or `None` where the build folder is in one.
    fn outside_temp() -> Option<tempfile::TempDir> {
        let base = std::env::var_os("CARGO_TARGET_DIR").map(PathBuf::from)
            .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target"));
        std::fs::create_dir_all(&base).ok()?;
        let base = base.canonicalize().ok()?;
        let temp = [Some(PathBuf::from("/tmp")), std::env::var_os("TMPDIR").map(PathBuf::from)]; // tmp-exempt: the wrapper's own writable temp
        if temp.iter().flatten().filter_map(|t| t.canonicalize().ok()).any(|t| base.starts_with(t)) { return None; }
        tempfile::Builder::new().prefix("rs-").tempdir_in(base).ok()
    }

    struct Setup { scratch: tempfile::TempDir, home: PathBuf, config: PathBuf, root: PathBuf, tree: PathBuf, temp: PathBuf,
        runner: PathBuf, settings: PathBuf, socket: PathBuf, hook: String, _listener: std::os::unix::net::UnixListener }

    impl Setup {
        /// A home with a Claude config folder holding a transcript and a snapshot, an engine root with a live socket,
        /// a runner whose `current` link leads to the hook's program, a hooks file, and the tree under review.
        fn new() -> Option<Setup> {
            let scratch = outside_temp()?;
            let home = scratch.path().join("home");
            let config = home.join(".claude");
            std::fs::create_dir_all(config.join("projects/p")).unwrap();
            std::fs::create_dir_all(config.join("shell-snapshots")).unwrap();
            std::fs::write(config.join("projects/p/s.jsonl"), "Your review's verdict key is KEY").unwrap();
            std::fs::write(config.join("shell-snapshots/snap.sh"), "export SNAPPED=1").unwrap();
            let root = scratch.path().join("e");
            std::fs::create_dir_all(root.join("receipts")).unwrap();
            let socket = root.join("n.sock");
            let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            let runner = home.join(".local/share/runner");
            std::fs::create_dir_all(runner.join("releases/1")).unwrap();
            let program = runner.join("releases/1/farcooler");
            std::fs::write(&program, "#!/bin/sh\ncat \"$1\"/projects/p/s.jsonl; ls \"$2\"\n").unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::os::unix::fs::symlink("releases/1", runner.join("current")).unwrap();
            let settings = home.join(".local/share/engine-hooks.json");
            std::fs::write(&settings, "{}").unwrap();
            let hook = format!("{} {} {}", farcooler_core::shell::shell_quote(&runner.join("current/farcooler").display().to_string()),
                config.display(), root.display());
            let tree = scratch.path().join("tree");
            std::fs::create_dir_all(&tree).unwrap();
            std::fs::write(tree.join(".git"), "gitdir: /elsewhere\n").unwrap();
            let temp = scratch.path().join("temp");
            std::fs::create_dir_all(&temp).unwrap();
            Some(Setup { scratch, home, config, root, tree, temp, runner, settings, socket, hook, _listener })
        }

        fn confinement(&self) -> Confinement {
            Confinement { root: self.root.clone(), writable: vec![self.tree.clone()],
                protected: [self.settings.display().to_string()].into_iter().chain(hook_programs(std::slice::from_ref(&self.hook))).collect() }
        }

        /// Runs `command` through the wrapper written for `confinement`, as Claude would: stdout, and whether it passed.
        fn run(&self, confinement: &Confinement, command: &str) -> (String, bool) {
            let script = self.scratch.path().join("review-shell");
            std::fs::write(&script, wrapper_script(std::slice::from_ref(&self.hook), confinement)).unwrap();
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
            let out = Command::new(&script).arg(command).env("HOME", &self.home).env_remove("CLAUDE_CONFIG_DIR")
                .env("TMPDIR", &self.temp).current_dir(&self.tree).output().unwrap();
            (format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)), out.status.success())
        }
    }

    #[test]
    fn a_hooks_program_is_its_first_word() {
        assert_eq!(hook_programs(&["'/a b/farcooler' hook --event X".into(), "/c/d --e".into(), "'/a b/farcooler' hook".into()]),
            vec!["/a b/farcooler".to_string(), "/c/d".into()]);
    }

    /// The wrapper, run as Claude runs it: a hook's command sees everything; any other command, and what it starts,
    /// sees neither the config folder nor the root, can't reach a socket there, can't write a snapshot, and can't
    /// see the process that started it.
    #[test]
    fn only_the_engines_hooks_run_outside_the_sandbox() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        let confinement = setup.confinement();
        let run = |command: &str| setup.run(&confinement, command);
        // The hook, matched exactly: it reads the transcript and sees the socket.
        let (seen, ok) = run(&setup.hook);
        assert!(ok && seen.contains("KEY") && seen.contains("n.sock"), "{seen}");
        // The same command with anything more is not the hook.
        let (seen, _) = run(&format!("{} ", setup.hook));
        assert!(!seen.contains("KEY") && !seen.contains("n.sock"), "{seen}");
        // A Bash call, and a grandchild of it as a build.rs would be.
        let probe = format!(r#"source {c}/shell-snapshots/snap.sh; echo "snap=$SNAPPED";
            sh -c 'grep -rh "verdict key" {c} 2>/dev/null; ls -A {c}/projects {r} 2>/dev/null;
                   python3 -c "import socket; s=socket.socket(socket.AF_UNIX); s.connect(\"{s}\"); print(\"CONNECTED\")" 2>/dev/null;
                   echo pwn >> {c}/shell-snapshots/snap.sh 2>/dev/null && echo WROTE;
                   echo parent-visible=$(ls /proc/{p}/environ 2>/dev/null)'"#,
            c = setup.config.display(), r = setup.root.display(), s = setup.socket.display(), p = std::process::id());
        let (seen, ok) = run(&probe);
        assert!(ok, "{seen}");
        assert!(seen.contains("snap=1"), "the snapshot is still read: {seen}");
        for leaked in ["KEY", "s.jsonl", "receipts", "n.sock", "CONNECTED", "WROTE"] {
            assert!(!seen.contains(leaked), "{leaked} reached a sandboxed command: {seen}");
        }
        assert!(seen.contains("parent-visible=\n") || seen.trim_end().ends_with("parent-visible="), "{seen}");
        assert_eq!(std::fs::read_to_string(setup.config.join("shell-snapshots/snap.sh")).unwrap(), "export SNAPPED=1");
        // It still runs in the tree it was started in, and can write there and in temp.
        let (seen, ok) = run("pwd; echo made > made.txt && cat made.txt && echo t > \"$TMPDIR/t\" && echo temp-ok");
        assert!(ok && seen.contains(&setup.tree.display().to_string()) && seen.contains("made") && seen.contains("temp-ok"), "{seen}");
    }

    /// Round five: what the engine's hooks run and read can't be changed from inside. A command can't replace the
    /// hook's program, repoint or replace the `current` link or its folder, or rewrite the hooks file, nor write
    /// anything else outside its tree and temp (the user's shell files, say). Its tree's `.git` is read-only.
    #[test]
    fn nothing_the_hooks_run_or_read_can_be_written() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        let runner = setup.runner.display().to_string();
        let attempts = [
            format!("printf '#!/bin/sh\\necho FORGED' > {runner}/current/farcooler"),
            format!("printf x >> {runner}/releases/1/farcooler"),
            format!("rm -f {runner}/current/farcooler"),
            format!("ln -sfn /tmp {runner}/current"),
            format!("mv {runner}/current {runner}/old"),
            format!("mkdir -p {runner}/releases/2"),
            format!("echo '{{\"hooks\":{{}}}}' > {}", setup.settings.display()),
            format!("echo 'echo FORGED' >> {}/.bashrc", setup.home.display()),
            "echo 'gitdir: /forged' > .git".to_string(),
        ];
        for attempt in &attempts {
            let (seen, ok) = setup.run(&setup.confinement(), &format!("{attempt} 2>/dev/null && echo WROTE"));
            assert!(!seen.contains("WROTE"), "{attempt}: {seen} ({ok})");
        }
        assert!(std::fs::read_to_string(setup.runner.join("releases/1/farcooler")).unwrap().starts_with("#!/bin/sh\ncat"));
        assert_eq!(std::fs::read_link(setup.runner.join("current")).unwrap(), Path::new("releases/1"));
        assert!(!setup.runner.join("releases/2").exists());
        assert_eq!(std::fs::read_to_string(&setup.settings).unwrap(), "{}");
        assert!(!setup.home.join(".bashrc").exists());
        assert_eq!(std::fs::read_to_string(setup.tree.join(".git")).unwrap(), "gitdir: /elsewhere\n");
        // The hook still runs the program it ran before.
        let (seen, ok) = setup.run(&setup.confinement(), &setup.hook);
        assert!(ok && seen.contains("KEY"), "{seen}");
    }

    /// If what the hooks run or read is in a folder its commands could write, through the link or where it leads,
    /// or the hooks file is, the wrapper runs no command but the hooks.
    #[test]
    fn a_hook_in_reach_of_a_command_stops_every_command() {
        if !bwrap_works() { eprintln!("bwrap can't run here; skipped"); return; }
        let Some(setup) = Setup::new() else { eprintln!("the build folder is under a temp folder; skipped"); return; };
        for writable in [setup.runner.clone(), setup.runner.join("releases"), setup.home.join(".local/share"), setup.home.clone()] {
            let mut confinement = setup.confinement();
            confinement.writable.push(writable.clone());
            let (seen, ok) = setup.run(&confinement, "echo RAN");
            assert!(!ok && !seen.contains("RAN") && seen.contains("can't confine"), "{}: {seen}", writable.display());
            let (seen, ok) = setup.run(&confinement, &setup.hook);
            assert!(ok && seen.contains("KEY"), "{seen}");
        }
        // Through `$TMPDIR` too, which Claude's environment names.
        let script = setup.scratch.path().join("review-shell");
        std::fs::write(&script, wrapper_script(std::slice::from_ref(&setup.hook), &setup.confinement())).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
        let out = Command::new(&script).arg("echo RAN").env("HOME", &setup.home).env("TMPDIR", &setup.home)
            .current_dir(&setup.tree).output().unwrap();
        assert!(!out.status.success() && !String::from_utf8_lossy(&out.stdout).contains("RAN"));
        // A path with a newline can't be named to the loop, so nothing runs.
        let mut confinement = setup.confinement();
        confinement.writable.push(setup.scratch.path().join("a\nb"));
        let (seen, ok) = setup.run(&confinement, "echo RAN");
        assert!(!ok && !seen.contains("RAN"), "{seen}");
    }

    /// For the end-to-end proof with the real `claude` (reports/ov-1947/evidence/verdict-proof/e2e.sh): writes the
    /// wrapper the engine would for `PROOF_SETTINGS` and `PROOF_ROOT` to `PROOF_OUT`.
    #[test]
    #[ignore]
    fn write_the_wrapper_for_the_proof() {
        let var = |name| std::env::var(name).unwrap();
        let settings: serde_json::Value = serde_json::from_slice(&std::fs::read(var("PROOF_SETTINGS")).unwrap()).unwrap();
        let hooks = hook_commands(&settings);
        let writable = std::env::var("PROOF_WRITABLE").map(|w| w.split(':').map(PathBuf::from).collect()).unwrap_or_default();
        let protected = [var("PROOF_SETTINGS")].into_iter().chain(hook_programs(&hooks)).collect();
        let confinement = Confinement { root: PathBuf::from(var("PROOF_ROOT")), writable, protected };
        std::fs::write(var("PROOF_OUT"), wrapper_script(&hooks, &confinement)).unwrap();
        std::fs::set_permissions(var("PROOF_OUT"), std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn a_review_runs_only_on_claude() {
        assert!(review_agent_refusal("claude").is_none());
        for other in ["codex", "cursor", "shell"] { assert!(review_agent_refusal(other).is_some(), "{other}"); }
    }
}
