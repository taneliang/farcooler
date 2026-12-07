use std::path::PathBuf;

use super::{Path, hook_command, parse_hooks_file, entry_runs};

/// Read-only native-host lifecycle, active-steering and mid-turn context check.
/// Other pinned user hooks/settings need not be ours; no merge is performed.
pub(crate) fn native_completion_targets(text: &str, agent: &str, socket: &Path) -> bool {
    native_completion_targets_for(text, agent, socket, &super::binary_path(), &installed_clis_of_this_channel())
}

/// `native_completion_targets` as a runner whose own CLI is `ours` reads it: what the standalone runner a move
/// installs will accept, asked before the move (`moved_runner_refuses`). `installed` is this channel's known install
/// locations of its CLI (`installed_clis_of_this_channel`).
pub(crate) fn native_completion_targets_for(text: &str, agent: &str, socket: &Path, ours: &str, installed: &[PathBuf]) -> bool {
    let Some(mut value) = parse_hooks_file(text) else { return false };
    through_this_cli(&mut value, socket, ours, installed, &super::binary_path());
    if agent == "claude" && value.get("disableAllHooks").is_some_and(|v| v != false) { return false; }
    let events: &[(&str, bool)] = match agent {
        "claude" => &[("UserPromptSubmit", false), ("Stop", false), ("PreToolUse", true)],
        "codex" => &[("SessionStart", false), ("UserPromptSubmit", false), ("Stop", false)],
        "cursor" => &[("sessionStart", false), ("beforeSubmitPrompt", false), ("stop", true)],
        _ => return false,
    };
    if matches!(agent, "claude" | "codex") {
        // Lifecycle-only settings cannot steer active work. Require the exact all-tools, waiting
        // registration we install: a narrowed matcher, async hook, missing --gating or changed
        // endpoint can silently defer direction until after a tool has changed the candidate.
        let expected = if agent == "claude" { super::claude_settings(socket) } else { native_codex_hooks(socket) };
        if value["disableAllHooks"] == true || !value["hooks"]["PreToolUse"].as_array().is_some_and(|entries|
            entries.iter().any(|entry| entry == &expected["hooks"]["PreToolUse"][0])) {
            return false;
        }
    }
    events.iter().all(|(event, gating)| {
        let ours = hook_command(agent, event, socket, *gating);
        value["hooks"][event].as_array().is_some_and(|entries| entries.iter().any(|entry| {
            if agent == "claude" && *event == "PreToolUse" { context_entry_runs(entry, &ours) }
            else { entry_runs(entry, &ours, agent != "cursor") }
        }))
    })
}

/// `value` with every command of ours that reports to this `socket` and runs `ours` (the runner's own CLI) or the CLI at
/// one of this channel's known install locations (`installed`) rewritten to run `here`, the CLI `hook_command` names,
/// so the exact comparison that follows reads them as this runner's (ov-1633).
///
/// The published workflow pins its hooks by their bytes, and those name the CLI of the runner that wrote them. A move
/// from the app's runner to the standalone one changes that path while the socket stays: the pinned hooks still run
/// the app's CLI, which reports to this daemon as before. Read exactly, every step the engine took after the 01:00 move
/// on Dec 4 was refused (`native Claude hooks need prompt, stop, and synchronous gating PreToolUse`), ov-1625's push
/// and ov-1626's base fetch included, before git ever ran. Every other part of the check (events, gating, matcher,
/// timeout, socket) is unchanged, and once the CLI a hook names is gone it is refused again, since it would run nothing.
///
/// Only those exact locations, and the standalone runner's own releases (`is_a_release_of`, ov-1702), never any file
/// with the CLI's name: the gating PreToolUse hook is what makes an agent's
/// tools wait for Far Cooler, so a CLI an agent could write (`<worktree>/tools/farcooler-canary … --gating`) would hand
/// that agent the gate.
fn through_this_cli(value: &mut serde_json::Value, socket: &Path, ours: &str, installed: &[PathBuf], here: &str) {
    fn strings<'a>(value: &'a mut serde_json::Value, out: &mut Vec<&'a mut String>) {
        match value {
            serde_json::Value::String(s) => out.push(s),
            serde_json::Value::Array(items) => items.iter_mut().for_each(|v| strings(v, out)),
            serde_json::Value::Object(map) => map.values_mut().for_each(|v| strings(v, out)),
            _ => {}
        }
    }
    let socket = socket.display().to_string();
    let mut commands = Vec::new();
    strings(value, &mut commands);
    let to = format!("{} hook ", crate::service::shell_quote(here));
    for command in commands {
        let Some(parsed) = super::parse_our_command(command) else { continue };
        if parsed.socket != socket || parsed.binary == here || !command.starts_with(&parsed.rendered) { continue; }
        let installed_here = installed.iter().any(|cli| cli.as_path() == Path::new(&parsed.binary) && cli.is_file()
            || is_a_release_of(Path::new(&parsed.binary), cli));
        if parsed.binary != ours && !installed_here { continue; }
        let from = format!("{} hook ", crate::service::shell_quote(&parsed.binary));
        if let Some(rest) = command.strip_prefix(&from) { *command = format!("{to}{rest}"); }
    }
}

/// Whether `cli` is the CLI in one of the releases of the standalone runner whose `current/` CLI is `current`:
/// `<root>/releases/<build>-…/<name>`, a file that is really there and not a link out of it. On Linux a runner before
/// ov-1702 pinned its hooks under the release it ran from, and an update keeps that release, so those hooks still run.
/// Nothing else under the root counts, and a path that only resolves into a release doesn't either.
fn is_a_release_of(cli: &Path, current: &Path) -> bool {
    let (Some(name), Some(pointer)) = (current.file_name(), current.parent()) else { return false };
    if pointer.file_name().is_none_or(|n| n != "current") { return false }
    let Some(releases) = pointer.parent().map(|root| root.join("releases")) else { return false };
    let Some(release) = cli.parent().filter(|release| release.parent() == Some(releases.as_path())) else { return false };
    let numbered = release.file_name().and_then(|n| n.to_str()).and_then(|n| n.split_once('-'))
        .is_some_and(|(build, _)| build.parse::<u64>().is_ok());
    numbered && cli.file_name() == Some(name) && cli.is_file()
        && releases.canonicalize().is_ok_and(|real| cli.canonicalize().ok()
            == release.file_name().map(|release| real.join(release).join(name)))
}

/// `cli` as the hooks this runner writes name it: `current/`'s CLI when `cli` is in one of this runner's releases and
/// `current/` has one. Linux resolves the daemon's own path through `current`, so without this every update changed the
/// hook files, and the workflow that pins them was refused until someone re-pinned it (ov-1702).
pub(super) fn through_current(cli: String) -> String {
    installed_clis_of_this_channel().iter()
        .find(|current| is_a_release_of_resolved(Path::new(&cli), current) && current.is_file())
        .map_or(cli, |current| current.display().to_string())
}

/// `is_a_release_of`, for a path the system has resolved: a home reached through a link reads differently there.
fn is_a_release_of_resolved(cli: &Path, current: &Path) -> bool {
    let Some(root) = current.parent().and_then(Path::parent) else { return false };
    let Ok(real) = root.canonicalize() else { return false };
    is_a_release_of(cli, &real.join("current").join(current.file_name().unwrap_or_default()))
}

/// Where this channel installs its CLI on this account: the Canary app bundle's CLI in /Applications and the
/// standalone runner's `current/` CLI, and the link to the CLI in `~/.local/bin` while it resolves to one of those
/// (`with_cli_link`). Only canary has a standalone runner, so every other channel has none and reads pinned hooks
/// exactly, as before ov-1633. The standalone install records no app path (`--migrate-app` checks the one it is given
/// and keeps nothing), so the app is the one in /Applications.
fn installed_clis_of_this_channel() -> Vec<PathBuf> {
    #[cfg(test)]
    if let Some((applications, home)) = INSTALLS_UNDER.with(|under| under.borrow().clone()) {
        return with_cli_link(canary_clis(&applications, &home), &cli_link(&home));
    }
    let Some(home) = canary_home() else { return Vec::new() };
    with_cli_link(canary_clis(Path::new("/Applications"), &home), &cli_link(&home))
}

#[cfg(test)]
thread_local! {
    /// The `/Applications` and home this test thread's runner finds this channel's installs under, whatever channel
    /// the test binary was built for (ov-1647).
    pub(crate) static INSTALLS_UNDER: std::cell::RefCell<Option<(PathBuf, PathBuf)>> = const { std::cell::RefCell::new(None) };
}

/// This account's home, on the one channel with a standalone runner.
fn canary_home() -> Option<PathBuf> {
    if farcooler_protocol::CHANNEL != farcooler_protocol::Channel::Canary { return None }
    std::env::var_os("HOME").map(PathBuf::from).filter(|home| home.is_absolute())
}

/// The Canary CLIs under `applications` and `home`.
pub(crate) fn canary_clis(applications: &Path, home: &Path) -> Vec<PathBuf> {
    vec![
        applications.join("Far Cooler Canary.app/Contents/Resources/farcooler"),
        farcooler_daemon_contracts::standalone_macos::install_root(home).join("current/farcooler-canary"),
    ]
}

/// The link to this channel's CLI that both runners keep on the account's PATH: the app points it at its bundle and a
/// move to the standalone runner points it at `current/` (`standalone_runner::Install::links`).
fn cli_link(home: &Path) -> PathBuf {
    home.join(".local/bin").join(farcooler_protocol::CHANNEL.cli_binary_name())
}

/// `installed`, and `link` when it resolves to one of them. The app's runner runs as the daemon link beside it
/// (`~/.local/bin/farcoolerd-canary`), and `service::cli_binary` names the CLI beside the daemon's path as launched,
/// so every hook it pins runs `link` (ov-1647). It counts only while it leads to an install location: pointed
/// anywhere else, it's any other file with the CLI's name.
pub(crate) fn with_cli_link(mut installed: Vec<PathBuf>, link: &Path) -> Vec<PathBuf> {
    let leads_to_one = link.canonicalize().is_ok_and(|to| installed.iter()
        .any(|cli| cli.as_path() != link && cli.canonicalize().is_ok_and(|cli| cli == to)));
    if leads_to_one { installed.push(link.to_owned()) }
    installed
}

/// The engine's own hook files under the runtime root `root` (`workflow-claude-hooks*.json`,
/// `workflow-codex-hooks*.json`) that steer the engine's agents today and that a runner whose own CLI is `cli` would
/// refuse: after a move to it, every step of a workflow that pins one, pushes included, would be refused before it
/// ran (ov-1633). A file that steers nothing today is not the move's to lose.
///
/// `repointed` are the links the move points at `cli`. When the CLI link (`cli_link`) is one, a hook that runs it runs
/// `cli` after the move and is read as `cli`'s (ov-1647). No other link or path is.
pub fn moved_runner_refuses(root: &Path, cli: &str, repointed: &[PathBuf]) -> Vec<PathBuf> {
    let link = canary_home().map(|home| cli_link(&home)).filter(|link| repointed.contains(link));
    moved_runner_refuses_with(root, cli, link.as_deref(), &installed_clis_of_this_channel())
}

/// `moved_runner_refuses` with `installed` as this channel's known CLI locations, before and after the move alike, and
/// `link`, when the move points it at `cli`.
pub(crate) fn moved_runner_refuses_with(root: &Path, cli: &str, link: Option<&Path>, installed: &[PathBuf]) -> Vec<PathBuf> {
    steering_refused(root, installed, |text, agent, socket|
        !native_completion_targets_for(&after_the_move(text, socket, link, cli), agent, socket, cli, installed))
}

/// The engine's own hook files under the runtime root `root` that steer its agents today and that the app's runner
/// would refuse once a failed first move is undone (ov-1665).
///
/// The undo registers the app's LaunchAgent again, and launchd runs the daemon in the bundle: that runner's own CLI is
/// the bundle's `app_cli`, whatever it ran as before the move. The undo also points the CLI link back at `app_cli`. An
/// app build that reads the link as its own CLI (ov-1647) passes it as `link`, and runs hooks that call it; an older
/// one passes `None`, and refuses them. On Dec 5 the undo restarted build 6598, which refused every engine step after
/// it: the hooks the app's runner had pinned while it ran as the link call the link.
pub fn undone_runner_refuses(root: &Path, app_cli: &Path, link: Option<&Path>) -> Vec<PathBuf> {
    let app = app_cli.to_string_lossy();
    let after: Vec<PathBuf> = std::iter::once(app_cli.to_owned()).chain(link.map(Path::to_owned)).collect();
    steering_refused(root, &installed_clis_of_this_channel(), |text, agent, socket|
        !native_completion_targets_for(text, agent, socket, &app, &after))
}

/// The engine's hook files under `root` (`workflow-claude-hooks*.json`, `workflow-codex-hooks*.json`) that steer its
/// agents today, as a runner whose own CLI is the one they name reads them with `installed`, and that `refused` says
/// another runner would refuse. A file that steers nothing today is not a move's to lose.
fn steering_refused(root: &Path, installed: &[PathBuf], refused: impl Fn(&str, &str, &Path) -> bool) -> Vec<PathBuf> {
    let Ok(engine) = root.join("workflow").canonicalize() else { return Vec::new() };
    let socket = engine.join("h.sock");
    let Ok(entries) = std::fs::read_dir(root) else { return Vec::new() };
    let mut found: Vec<_> = entries.filter_map(|e| e.ok()).map(|e| e.path()).filter(|path| {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { return false };
        let agent = if name.starts_with("workflow-claude-hooks") { "claude" }
            else if name.starts_with("workflow-codex-hooks") { "codex" } else { return false };
        let Some(text) = name.ends_with(".json").then(|| std::fs::read_to_string(path).ok()).flatten() else { return false };
        let named = runs(&text, &socket);
        named.is_some_and(|named| Path::new(&named).is_file()
            && native_completion_targets_for(&text, agent, &socket, &named, installed))
            && refused(&text, agent, &socket)
    }).collect();
    found.sort();
    found
}

/// `text` as it reads once the move has pointed `link` at `cli`: every command of ours that reports to `socket` through
/// `link` runs `cli`.
fn after_the_move(text: &str, socket: &Path, link: Option<&Path>, cli: &str) -> String {
    let Some(link) = link else { return text.to_owned() };
    let Some(mut value) = parse_hooks_file(text) else { return text.to_owned() };
    through_this_cli(&mut value, socket, &link.to_string_lossy(), &[], cli);
    value.to_string()
}

/// The CLI the first command of ours in `text` that reports to `socket` runs.
fn runs(text: &str, socket: &Path) -> Option<String> {
    let socket = socket.display().to_string();
    let value = parse_hooks_file(text)?;
    let mut found = None;
    fn walk(value: &serde_json::Value, socket: &str, found: &mut Option<String>) {
        match value {
            serde_json::Value::String(s) if found.is_none() => if let Some(c) = super::parse_our_command(s)
                && c.socket == socket { *found = Some(c.binary) },
            serde_json::Value::Array(items) => items.iter().for_each(|v| walk(v, socket, found)),
            serde_json::Value::Object(map) => map.values().for_each(|v| walk(v, socket, found)),
            _ => {}
        }
    }
    walk(&value, &socket, &mut found);
    found
}

/// Engine-only Codex hooks. Ordinary panes retain their existing lifecycle registrations.
/// Codex 0.167.2 reads PreToolUse denial in the same shape as Claude (live probe, ov-1205).
pub(crate) fn native_codex_hooks(socket: &Path) -> serde_json::Value {
    let mut value = parse_hooks_file(&super::merge_codex("", socket)).expect("generated Codex hooks");
    value["hooks"]["PreToolUse"] = serde_json::json!([{
        "matcher": "*",
        "hooks": [{ "type": "command", "command": hook_command("codex", "PreToolUse", socket, true),
            "timeout": super::CLAUDE_GATE_TIMEOUT_S }]
    }]);
    value
}

/// A context reply needs stdout from a waiting hook on every tool. The lifecycle grammar deliberately
/// rejects matchers and timeouts; here accept the engine's wildcard and hold timeout, but no async,
/// narrowed matcher, or shell suffix that could discard the context before Claude reads it.
fn context_entry_runs(entry: &serde_json::Value, ours: &str) -> bool {
    let Some(entry) = entry.as_object() else { return false };
    if entry.keys().any(|k| k != "matcher" && k != "hooks")
        || entry.get("matcher").is_some_and(|v| v != "*") { return false; }
    entry.get("hooks").and_then(serde_json::Value::as_array).is_some_and(|hooks| hooks.iter().any(|hook| {
        let Some(hook) = hook.as_object() else { return false };
        hook.keys().all(|k| matches!(k.as_str(), "type" | "command" | "timeout" | "async"))
            && hook.get("type").is_some_and(|v| v == "command")
            && hook.get("command").is_some_and(|v| v == ours)
            && hook.get("async").is_none_or(|v| v == false)
            && hook.get("timeout").is_none_or(|v| v.as_u64().is_some_and(|s| s >= super::CLAUDE_GATE_TIMEOUT_S))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_codex_requires_the_installed_all_tools_waiting_hook() {
        let socket = Path::new("/fixture/engine/h.sock");
        let original = native_codex_hooks(socket);
        let accepts = |v: &serde_json::Value| native_completion_targets(&v.to_string(), "codex", socket);
        assert!(accepts(&original));
        assert!(!native_completion_targets(&super::super::merge_codex("", socket), "codex", socket),
            "ordinary lifecycle-only panes are not an engine steering configuration");
        for fault in ["missing", "not-gating", "foreign-socket", "narrow-matcher", "async", "disabled", "short-timeout"] {
            let mut value = original.clone();
            match fault {
                "missing" => { value["hooks"].as_object_mut().unwrap().remove("PreToolUse"); }
                "not-gating" | "foreign-socket" => {
                    let command = value["hooks"]["PreToolUse"][0]["hooks"][0]["command"].as_str().unwrap();
                    value["hooks"]["PreToolUse"][0]["hooks"][0]["command"] = if fault == "not-gating" {
                        command.replace(" --gating", "")
                    } else { command.replace("/fixture/engine/h.sock", "/fixture/other.sock") }.into();
                }
                "narrow-matcher" => value["hooks"]["PreToolUse"][0]["matcher"] = "Bash".into(),
                "async" => value["hooks"]["PreToolUse"][0]["hooks"][0]["async"] = true.into(),
                "disabled" => value["disableAllHooks"] = true.into(),
                _ => value["hooks"]["PreToolUse"][0]["hooks"][0]["timeout"] = 0.into(),
            }
            assert!(!accepts(&value), "accepted inactive Codex steering: {fault}");
        }
        let mut coexist = original;
        coexist["hooks"]["PreToolUse"].as_array_mut().unwrap().push(serde_json::json!({
            "matcher": "Bash", "hooks": [{"type": "command", "command": "owners-own-hook"}]
        }));
        assert!(accepts(&coexist), "other pinned hooks may coexist");
    }
}

#[cfg(test)]
mod moved_runner_tests {
    use super::*;

    /// `settings` with every command of ours running `cli` instead of this daemon's own.
    fn through(settings: &serde_json::Value, cli: &Path) -> String {
        fn swap(value: &mut serde_json::Value, from: &str, to: &str) {
            match value {
                serde_json::Value::String(s) => if let Some(rest) = s.strip_prefix(from) { *s = format!("{to}{rest}") },
                serde_json::Value::Array(items) => items.iter_mut().for_each(|v| swap(v, from, to)),
                serde_json::Value::Object(map) => map.values_mut().for_each(|v| swap(v, from, to)),
                _ => {}
            }
        }
        let mut value = settings.clone();
        swap(&mut value, &format!("{} hook ", crate::service::shell_quote(&super::super::binary_path())),
            &format!("{} hook ", crate::service::shell_quote(&cli.display().to_string())));
        value.to_string()
    }

    /// This channel's install locations under `dir`, laid out as on a Mac: the app in `dir/Applications`, the
    /// standalone runner under `dir/home`. Returned with the app's CLI and the standalone runner's.
    fn installs(dir: &Path) -> (Vec<PathBuf>, PathBuf, PathBuf) {
        let installed = canary_clis(&dir.join("Applications"), &dir.join("home"));
        for cli in &installed { std::fs::create_dir_all(cli.parent().unwrap()).unwrap(); }
        (installed.clone(), installed[0].clone(), installed[1].clone())
    }

    fn accepts(text: &str, agent: &str, socket: &Path, installed: &[PathBuf]) -> bool {
        native_completion_targets_for(text, agent, socket, &super::super::binary_path(), installed)
    }

    /// The hooks a workflow pinned while the app's runner served still steer the standalone runner it moved to,
    /// while the app's CLI is there to run them (ov-1633).
    #[test]
    fn ov_1633_hooks_pinned_through_the_apps_cli_still_steer_after_a_move() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("workflow/h.sock");
        let (installed, app, standalone) = installs(dir.path());
        let (claude, codex) = (super::super::claude_settings(&socket), native_codex_hooks(&socket));
        let (claude, codex) = (through(&claude, &app), through(&codex, &app));
        assert!(!accepts(&claude, "claude", &socket, &installed), "no CLI is installed there yet");
        std::fs::write(&app, "").unwrap();
        assert!(accepts(&claude, "claude", &socket, &installed), "the moved runner refuses the app's pinned hooks");
        assert!(accepts(&codex, "codex", &socket, &installed));
        std::fs::write(&standalone, "").unwrap();
        assert!(accepts(&through(&super::super::claude_settings(&socket), &standalone), "claude", &socket, &installed));
        // Hooks reporting elsewhere are still refused.
        let elsewhere = dir.path().join("elsewhere/h.sock");
        assert!(!accepts(&through(&super::super::claude_settings(&elsewhere), &app), "claude", &socket, &installed));
    }

    /// A file with the CLI's name anywhere but this channel's install locations doesn't pass for the runner's CLI:
    /// the gating PreToolUse hook is what makes an agent's tools wait for Far Cooler, and an agent that can write
    /// `<worktree>/tools/farcooler-canary` would own it (ov-1633 review).
    #[test]
    fn ov_1633_a_cli_named_file_outside_the_install_locations_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("workflow/h.sock");
        let (installed, app, standalone) = installs(dir.path());
        std::fs::write(&app, "").unwrap();
        std::fs::write(&standalone, "").unwrap();
        let tools = dir.path().join("worktree/tools");
        std::fs::create_dir_all(&tools).unwrap();
        let names = farcooler_protocol::Channel::Canary.cli_binary_candidates().iter()
            .chain(farcooler_protocol::Channel::Stable.cli_binary_candidates())
            .chain(farcooler_protocol::CHANNEL.cli_binary_candidates());
        for name in names {
            let planted = tools.join(name);
            std::fs::write(&planted, "").unwrap();
            for (agent, settings) in [("claude", super::super::claude_settings(&socket)), ("codex", native_codex_hooks(&socket))] {
                assert!(!accepts(&through(&settings, &planted), agent, &socket, &installed), "{agent} through {planted:?}");
            }
            // Nor a copy of the app's bundle somewhere else.
            let copy = dir.path().join("worktree/Far Cooler Canary.app/Contents/Resources/farcooler");
            std::fs::create_dir_all(copy.parent().unwrap()).unwrap();
            std::fs::write(&copy, "").unwrap();
            assert!(!accepts(&through(&super::super::claude_settings(&socket), &copy), "claude", &socket, &installed));
        }
    }

    /// A move asks, before anything changes, whether the standalone runner would accept the hooks that steer the
    /// engine's agents today; one it would refuse would stop every step, pushes included (ov-1633).
    #[test]
    fn ov_1633_a_move_names_the_pinned_hooks_the_standalone_runner_would_refuse() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(root.join("workflow")).unwrap();
        let socket = root.join("workflow/h.sock");
        let (installed, app, standalone) = installs(&root);
        std::fs::write(&app, "").unwrap();
        let standalone = standalone.display().to_string();
        let write = |file: &str, settings: &serde_json::Value, cli: &Path| std::fs::write(root.join(file), through(settings, cli)).unwrap();
        write("workflow-claude-hooks-0123456789abcdef.json", &super::super::claude_settings(&socket), &app);
        write("workflow-codex-hooks-0123456789abcdef.json", &native_codex_hooks(&socket), &app);
        let refused = |installed: &[PathBuf]| moved_runner_refuses_with(&root, &standalone, None, installed);
        assert_eq!(refused(&installed), Vec::<PathBuf>::new(), "the app's CLI still runs them");
        // A CLI outside the install locations steers today only as itself, even named as every channel's CLI is.
        let planted = root.join("worktree/tools/farcooler");
        std::fs::create_dir_all(planted.parent().unwrap()).unwrap();
        std::fs::write(&planted, "").unwrap();
        write("workflow-claude-hooks-fedcba9876543210.json", &super::super::claude_settings(&socket), &planted);
        // A file whose CLI is gone steers nothing now: not the move's to lose.
        write("workflow-claude-hooks.json", &super::super::claude_settings(&socket), &root.join("gone/farcooler-canary"));
        assert_eq!(refused(&installed), vec![root.join("workflow-claude-hooks-fedcba9876543210.json")]);
    }
}

#[cfg(test)]
mod claude_context_tests {
    use super::*;

    #[test]
    fn native_claude_requires_synchronous_context_hooks_for_every_tool() {
        let socket = Path::new("/private/engine/h.sock");
        let settings = super::super::claude_settings(socket);
        let accepts = |value: &serde_json::Value| native_completion_targets(&value.to_string(), "claude", socket);
        assert!(accepts(&settings), "the settings the engine supplies must work");
        for mode in ["missing", "non-gating", "async", "matcher", "timeout", "disabled", "redirected"] {
            let mut broken = settings.clone();
            match mode {
                "missing" => { broken["hooks"].as_object_mut().unwrap().remove("PreToolUse"); }
                "non-gating" => broken["hooks"]["PreToolUse"][0]["hooks"][0]["command"] =
                    hook_command("claude", "PreToolUse", socket, false).into(),
                "async" => broken["hooks"]["PreToolUse"][0]["hooks"][0]["async"] = true.into(),
                "matcher" => broken["hooks"]["PreToolUse"][0]["matcher"] = "Bash".into(),
                "timeout" => broken["hooks"]["PreToolUse"][0]["hooks"][0]["timeout"] = 0.into(),
                "disabled" => broken["disableAllHooks"] = true.into(),
                "redirected" => {
                    let command = hook_command("claude", "PreToolUse", socket, true);
                    broken["hooks"]["PreToolUse"][0]["hooks"][0]["command"] = format!("{command} | cat >/dev/null").into();
                }
                _ => unreachable!(),
            }
            assert!(!accepts(&broken), "accepted {mode} context hook");
        }
    }
}
