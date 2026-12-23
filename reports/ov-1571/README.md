# ov-1571 · Canary runner bundle-path audit

Line numbers refer to `origin/main` at `9c5f51691605862b9c251f627af1b13c353839e8`.
The audit searched tracked files for literal, escaped and URL-encoded bundle
names and checked how the runner and its callers construct executable paths.

## Runner operations and cutover dependencies

| Location on main | What uses the bundle path |
| --- | --- |
| `crates/core/src/session_log/projector/literal_operation.rs:8,143` | On main, the transcript projector recognizes literal task and orchestrator-message invocations only through `/Applications/Far Cooler Canary.app/Contents/Resources/farcooler`. This ticket also recognizes the standalone link `~/.local/bin/farcooler-canary` as the first word of the original shell input. The recorded Codex envelope retains the shell script before expansion. |
| `crates/daemon/src/service.rs:53,87–89,3828–3829`, `crates/daemon/src/foreground.rs:264`, `crates/daemon/src/agent_panes.rs:107` | Changes/web pane hosts, agent hosts and task startup prompts can carry the CLI beside the launching daemon. Existing panes or saved commands can therefore retain the bundle path across the handoff. New commands from the standalone daemon resolve against its release. |
| `crates/daemon/src/hook_install.rs:322–323,550,782`, `crates/daemon/src/hook_install/native_host.rs:35–40`, `crates/daemon/src/workflow_runtime/coding_native.rs:296`, `crates/daemon/src/workflow_starter.rs:202`, `crates/daemon/src/claude_mailbox.rs:106` | Agent lifecycle hooks, generated engine Codex hooks and Claude mailbox settings can contain the same CLI path. A process still using settings rendered by the app runner can call the bundled copy. |
| `crates/daemon/src/service.rs:1104–1107`, `crates/daemon/src/skill_install.rs:197`, `crates/daemon/src/runtime_selection.rs:25`, `crates/daemon/src/reps.rs:314–323` | The rep skill and its command gate use the launching runner's CLI path. Reps started by the standalone daemon get its release executable. Existing rep sessions can still carry the old path. |
| `crates/daemon/src/workflow_runtime/ticket_brief.rs:24,107` | Engine ticket prompts can name the bundled CLI for the worktree's commands. Previously delivered prompts can retain it in running conversations. |
| `apps/macos/Sources/FarCooler/CommandLineTools.swift:87–90,138`, `apps/macos/Sources/FarCooler/CLI.swift:23–26`, `apps/macos/Sources/FarCooler/StableCLI.swift:40–52` | The app's channel links and the stable SSH proxy link point inside the bundle. The standalone installer takes over the canary links (`crates/cli/src/standalone_runner.rs:113–118,319–323`). |
| `crates/cli/src/runner_install.rs:583–608`, `apps/macos/build-app.sh:277–293`, `.github/workflows/canary.yml:198–199,316–338` | The app can install Linux runners from its bundled `Contents/Resources/dist/<slug>` binaries. From standalone, the documented route uses the published Linux archives and `runner install --from` (`docs/runners.md:189–225`). |
| `.github/workflows/ci.yml:1234,1247–1250`, `scripts/tunnel-smoke.sh:11` | The macOS tunnel smoke test and build-identity checks currently invoke bundled executables. Those checks need to use standalone executables when the bundle build is retired. |

## Migration and historical references

- The installer uses the old bundle for migration in `crates/cli/src/standalone_runner.rs:258–271,303–305,319–323`. The path is passed in `docs/runners.md:134` and `reports/ov-1489/README.md:22`. The handoff fixture in `scripts/mac-runner-handoff-test.py:31,46–55,165–172` supplies its old binaries and unregister probe from a test bundle.
- Historical command examples are in `archive/reports-2026-12-23:reports/ov-1350/README.md:190` (daemon for the benchmark), `reports/ov-1468/README.md:27` (workflow draft) and `archive/reports-2026-12-23:reports/ov-895/pipeline-states.md:77` (task read). The captured daemon path in `reports/ov-1543/firewall-ci-farcoolerd.txt:17` is evidence from an app-runner test.
- Transcript fixtures retain the old executable in `crates/core/src/session_log/projector/literal_operation_tests.rs:51,56,173,204`, `crates/core/src/session_log/projector/fixtures/native-operations/codex-0.166.0.jsonl:1–2` and `test/fixtures/agent-rows-ov893-producer.json:32,37,52,69`. The app-version and symlink migration fixtures use the bundle in `crates/cli/src/app_update_tests.rs:16` and `crates/cli/src/standalone_runner_tests.rs:61–64`.
- App assembly and signing use the bundle in `apps/macos/build-app.sh:69,169–171,267–269`, `.github/workflows/canary.yml:431–432` and `.github/workflows/release.yml:298–299`. Standalone packaging signs and publishes its own payload from `scripts/package-mac-runner.sh`.

## Verification

- The first landing gate passed the Engine browser fixture and failed three Rust tests. Both CLI checks and the orchestrator integration test searched for a bare `farcooler` prefix, so they missed commands rendered with an installed CLI path. The tests now render and parse the standalone Canary path explicitly, independent of the host’s CLI links.
- After the repair, 109 focused Rust tests passed with the `gate` profile, including all three failures. Another 60 skill-installation, hook and workflow-capture tests passed. The Mac runner packaging fixture passed again.
- `scripts/mac-runner-handoff-test.py` passed on macOS with the installed Canary app as the migration source and canary runner binaries built from `db532b1e6`. The fixture checked that `app version` reported builds 900000 and 900001, `app update --wait` waited for the landing and activated build 900001, and a failing build rolled back with the workspace and tmux pane intact.
- `scripts/mac-runner-package-test.py` passed the signed manifest, version reporting, activation and downgrade checks.
- All 775 active core unit tests and all 130 selected canary CLI and daemon tests passed. The two new regression tests reproduced the failures before the fixes.
