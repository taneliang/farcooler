# ov-1557: `runner install` over plain SSH, and what covers each caller

## Answer

`farcooler runner install` works against a test runner over plain `ssh`. No production code changed.

The test is `runner_install_puts_a_working_runner_on_a_bare_host_over_plain_ssh`, in `crates/cli/tests/a_remote_runner_is_reached_over_plain_ssh.rs`.

## The test runner

- A real unprivileged `/usr/sbin/sshd` on loopback, with nothing of Far Cooler on it.
- It answers as a Linux host with systemd, wherever the test runs. A `ForceCommand` puts stand-ins for `uname`, `systemctl`, `loginctl` and `launchctl` ahead on its `PATH`. This also keeps a Mac from loading a real launch agent.
- A `cat` stand-in answers the runner's sshd host key with the test sshd's, so the installer sees two machines.
- `--from` holds the real `farcoolerd` and CLI. The tunnel helper and LFS filter are 70,000-byte stand-ins holding every byte value.

It checks that each file arrives byte for byte, executable, under its channel name; that the unit is written and `enable-linger`, `daemon-reload`, `enable` and `restart` are called; that the installed CLI kept the hash of the first-key code shown; that the installed daemon answers `--runner status`; and that a second install keeps the same code.

## Seen failing

`runner install` already worked, so the test passed on its first run. It was then seen failing with `runner_install.rs` broken one way at a time:

| Break | Failure |
|---|---|
| The upload is never renamed from `.new` | `farcoolerd-local is not on the runner` |
| The service is enabled and not restarted | ``no `systemctl --user restart farcooler-local.service` `` |
| The installed CLI is sent the wrong first-key hash | `no first-key code was shown` |

## Callers listed in reports/ov-1537

Tests named without a file are in `a_remote_runner_is_reached_over_plain_ssh.rs`. "Every caller" is `every_caller_reaches_a_real_runner_over_plain_ssh`; "install" is the new test.

### Callers that remain after the native apps go

| Caller | Covered by |
|---|---|
| `--runner`, request and response | every caller (`root add`, `status`); install (`status` on a runner whose daemon is not yet running) |
| `--runner terminal read`, `screen`, `stream` | every caller. `screen` and `stream` are new here. Each is run for a terminal that does not exist, so a live stream's bytes are **not covered**. |
| `runner install`: upload, `remote_write`, `remote_run`, `remote_capture` | install, on the systemd path |
| `runner status`, `runner probe` | install |
| `remote_run_with_stdin` (`--runner push pair`) | install, which also checks that the token is not in `ssh`'s arguments. `push status` and `push forget` too. |
| The orchestrator's `--runner` | the two `--runner` rows above. **Not covered** from an orchestrator pane: it runs the same CLI command. |
| The engine (`crates/daemon`, `crates/workflow`) | **Not covered**: ov-1537 found no caller. The rep pane's refusal of `--runner` has `rep_pane::tests::a_reps_pane_cannot_route_to_another_runner`. |
| `ssh` and `git` through a `Host` block | every caller |
| Editors through a `Host` block | **Not covered**: no editor runs in a test. They use the same `ssh` and `Host` block. |
| `scripts/mac-runner-handoff-test.py:105` | **Not covered by any gate**: a manual fixture that loads a real launchd job, so it was not run here. |

`runner sign-registration` and `runner claim` with `--runner` were not in that list. Install covers them too.

### The pipe's own callers

| Caller | Covered by |
|---|---|
| The subcommand and its six helpers | `the_tunnel_commands_are_gone` |
| The 3 s keepalive | every caller (`ServerAliveInterval=15`) |
| The CLI's contract tests | replaced by this file |
| The Mac builds and the bundle linkage | `scripts/macos-bundle-native-test.py`, run by CI. **Not run here.** |
| The nightly tunnel tests, the nightly script's CLI build, CI's `tailcat` clippy and `mint-node-key` steps | **Not covered**: removed, so nothing is left to run. |

### Callers that go with the native apps

`SshConfig.swift`, `RunnerRoute.swift`, `SshConfigEntries.swift`, `RemoteReach.swift`, `RunnerCore.swift`, `crates/client` (`pipe.rs`, `ssh.rs`, `ffi.rs`), `Reach::Pipe`, `MacNodeIdentity.swift` and `TunnelRunners.swift`: **not covered**. They call a command that no longer exists and are removed with the native apps.

## Not covered by this ticket

- The launchd path of `runner install` (a macOS runner), and the no-service-manager path.
- A second machine. The runner is this computer, reached over loopback.
- Linux as the host running the test. It was run on macOS only.
