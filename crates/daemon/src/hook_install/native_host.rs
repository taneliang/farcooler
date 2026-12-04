use super::{Path, hook_command, parse_hooks_file, entry_runs};

/// Read-only native-host lifecycle, active-steering and mid-turn context check.
/// Other pinned user hooks/settings need not be ours; no merge is performed.
pub(crate) fn native_completion_targets(text: &str, agent: &str, socket: &Path) -> bool {
    native_completion_targets_for(text, agent, socket, &super::binary_path())
}

/// `native_completion_targets` as a runner whose own CLI is `ours` reads it: what the standalone runner a move
/// installs will accept, asked before the move (`moved_runner_refuses`).
fn native_completion_targets_for(text: &str, agent: &str, socket: &Path, ours: &str) -> bool {
    let Some(mut value) = parse_hooks_file(text) else { return false };
    through_this_cli(&mut value, socket, ours, &super::binary_path());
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

/// `value` with every command of ours that reports to this `socket` and runs `ours` (the runner's own CLI) or another
/// installed CLI of this channel rewritten to run `here`, the CLI `hook_command` names, so the exact comparison that
/// follows reads them as this runner's (ov-1633).
///
/// The published workflow pins its hooks by their bytes, and those name the CLI of the runner that wrote them. A move
/// from the app's runner to the standalone one changes that path while the socket stays: the pinned hooks still run
/// the app's CLI, which reports to this daemon as before. Read exactly, every step the engine took after the 01:00 move
/// on Dec 4 was refused (`native Claude hooks need prompt, stop, and synchronous gating PreToolUse`), ov-1625's push
/// and ov-1626's base fetch included, before git ever ran. Every other part of the check (events, gating, matcher,
/// timeout, socket) is unchanged, and once the CLI a hook names is gone it is refused again, since it would run nothing.
fn through_this_cli(value: &mut serde_json::Value, socket: &Path, ours: &str, here: &str) {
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
        if parsed.binary != ours && !installed_cli_of_this_channel(Path::new(&parsed.binary)) { continue; }
        let from = format!("{} hook ", crate::service::shell_quote(&parsed.binary));
        if let Some(rest) = command.strip_prefix(&from) { *command = format!("{to}{rest}"); }
    }
}

/// An absolute path to a file named as this channel's CLI.
fn installed_cli_of_this_channel(path: &Path) -> bool {
    path.is_absolute() && path.is_file() && path.file_name().and_then(|n| n.to_str())
        .is_some_and(|name| farcooler_protocol::CHANNEL.cli_binary_candidates().contains(&name))
}

/// The engine's own hook files under the runtime root `root` (`workflow-claude-hooks*.json`,
/// `workflow-codex-hooks*.json`) that steer the engine's agents today and that a runner whose own CLI is `cli` would
/// refuse: after a move to it, every step of a workflow that pins one, pushes included, would be refused before it
/// ran (ov-1633). A file that steers nothing today is not the move's to lose.
pub fn moved_runner_refuses(root: &Path, cli: &str) -> Vec<std::path::PathBuf> {
    let Ok(engine) = root.join("workflow").canonicalize() else { return Vec::new() };
    let socket = engine.join("h.sock");
    let Ok(entries) = std::fs::read_dir(root) else { return Vec::new() };
    let mut refused: Vec<_> = entries.filter_map(|e| e.ok()).map(|e| e.path()).filter(|path| {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { return false };
        let agent = if name.starts_with("workflow-claude-hooks") { "claude" }
            else if name.starts_with("workflow-codex-hooks") { "codex" } else { return false };
        let Some(text) = name.ends_with(".json").then(|| std::fs::read_to_string(path).ok()).flatten() else { return false };
        let named = runs(&text, &socket);
        named.is_some_and(|named| Path::new(&named).is_file() && native_completion_targets_for(&text, agent, &socket, &named))
            && !native_completion_targets_for(&text, agent, &socket, cli)
    }).collect();
    refused.sort();
    refused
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
        let socket = Path::new("/tmp/engine/h.sock");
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
                    } else { command.replace("/tmp/engine/h.sock", "/tmp/other.sock") }.into();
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

    /// The hooks a workflow pinned while the app's runner served still steer the standalone runner it moved to,
    /// while the app's CLI is there to run them (ov-1633).
    #[test]
    fn ov_1633_hooks_pinned_through_the_apps_cli_still_steer_after_a_move() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("workflow/h.sock");
        let name = farcooler_protocol::CHANNEL.cli_binary_candidates()[0];
        let app = dir.path().join("Far Cooler.app/Contents/Resources").join(name);
        std::fs::create_dir_all(app.parent().unwrap()).unwrap();
        let (claude, codex) = (super::super::claude_settings(&socket), native_codex_hooks(&socket));
        let (claude, codex) = (through(&claude, &app), through(&codex, &app));
        assert!(!native_completion_targets(&claude, "claude", &socket), "no CLI is installed there yet");
        std::fs::write(&app, "").unwrap();
        assert!(native_completion_targets(&claude, "claude", &socket), "the moved runner refuses the app's pinned hooks");
        assert!(native_completion_targets(&codex, "codex", &socket));
        // Anything but this channel's CLI, or hooks reporting elsewhere, is still refused.
        let other = dir.path().join("not-far-cooler");
        std::fs::write(&other, "").unwrap();
        assert!(!native_completion_targets(&through(&super::super::claude_settings(&socket), &other), "claude", &socket));
        let elsewhere = dir.path().join("elsewhere/h.sock");
        assert!(!native_completion_targets(&through(&super::super::claude_settings(&elsewhere), &app), "claude", &socket));
    }

    /// A move asks, before anything changes, whether the standalone runner would accept the hooks that steer the
    /// engine's agents today; one it would refuse would stop every step, pushes included (ov-1633).
    #[test]
    fn ov_1633_a_move_names_the_pinned_hooks_the_standalone_runner_would_refuse() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(root.join("workflow")).unwrap();
        let socket = root.join("workflow/h.sock");
        let name = farcooler_protocol::CHANNEL.cli_binary_candidates()[0];
        let app = root.join("Far Cooler.app/Contents/Resources").join(name);
        std::fs::create_dir_all(app.parent().unwrap()).unwrap();
        std::fs::write(&app, "").unwrap();
        let standalone = root.join("standalone/current").join(name).display().to_string();
        let write = |file: &str, settings: &serde_json::Value, cli: &Path| std::fs::write(root.join(file), through(settings, cli)).unwrap();
        write("workflow-claude-hooks-0123456789abcdef.json", &super::super::claude_settings(&socket), &app);
        write("workflow-codex-hooks-0123456789abcdef.json", &native_codex_hooks(&socket), &app);
        assert_eq!(moved_runner_refuses(&root, &standalone), Vec::<std::path::PathBuf>::new(), "the app's CLI still runs them");
        // A CLI not named as this channel's steers today only as itself.
        let other = root.join("not-far-cooler");
        std::fs::write(&other, "").unwrap();
        write("workflow-claude-hooks-fedcba9876543210.json", &super::super::claude_settings(&socket), &other);
        // A file whose CLI is gone steers nothing now: not the move's to lose.
        write("workflow-claude-hooks.json", &super::super::claude_settings(&socket), &root.join("gone").join(name));
        assert_eq!(moved_runner_refuses(&root, &standalone), vec![root.join("workflow-claude-hooks-fedcba9876543210.json")]);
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
