# ov-1537: the CLI without the Tailcat pipe

## Answer

- **`farcooler runner pipe` is removed.** The CLI reaches a remote runner one way, plain `ssh`, and no longer links Tailcat.
- **Every caller that outlives the native apps already used plain `ssh`.** `--runner` and `runner install` run the system `ssh` with the owner's `~/.ssh/config`. The engine never ran the pipe.
- **The Mac app loses its tunneled runners with this change.** See "What stops working". This includes the Canary app once it updates to a build with this in it.
- **A runner with no address that `ssh` can reach now has no CLI path.** Give it one (LAN, Tailscale, a bastion), or use the web client.

## Why removal and not a WebRTC client

The relay accepts a connecting side only with a signed-in account:

- `open` and `send` take a WorkOS session.
- The device must also be registered to that account in the relay's directory, trusted or certified, with a key on the runner (`services/relay/src/signal.ts`, "Who may signal a runner").

No Rust code signs in to the relay, and `crates/rtc` only answers offers. A client mode in the CLI would first need a new sign-in, a stored refresh token and a CLI device registration. That is a new credential at the CLI, and no remaining caller needs it.

## Callers

Line numbers are at the base commit, `0c75eead5`.

### Callers that remain after the native apps go

| Caller | Where | Reaches a remote runner by |
|---|---|---|
| `--runner`, request and response | `crates/cli/src/daemon_link.rs:89` into `remote::connect` | plain `ssh`, as before. It no longer runs `ssh -G` first. |
| `--runner`, streaming (`terminal stream`, `screen`, `read`) | `crates/cli/src/main.rs:2705`, `:2712` and the `read` arm after them, into `proxy` (`:2772`, `remote::exec`) | the same |
| `runner install` and its probes | `crates/cli/src/runner_install.rs:912`, `:950`, `:966`, `:989`, `:1012` | plain `ssh`, unchanged. These never ran the pipe themselves. |
| The orchestrator's `--runner` | the two `--runner` rows above | the same |
| The engine (`crates/daemon`, `crates/workflow`) | no caller found | nothing to replace. Its only `--runner` code refuses the flag in a rep pane (`rep_gate`). |
| `ssh`, `git` and editors, through a `Host` block | the owner's `~/.ssh/config` | `HostName` and `Port` in place of `ProxyCommand` |
| `scripts/mac-runner-handoff-test.py:105` | `--runner fixture status` | plain `ssh`, unchanged |

### The pipe's own callers in the CLI, scripts and CI

| Caller | Where | Replaced by |
|---|---|---|
| The subcommand | `crates/cli/src/main.rs:1211`, `crates/cli/src/runner_pipe.rs` | removed |
| Its six helpers: `mint-node-key`, `store-node-key`, `store-runners`, `forget-runners`, `pinned-key`, `known-host` | `crates/cli/src/node_key.rs` | removed. `runners.json` has no reader or writer left in the CLI. For `known-host`, use `ssh`'s own known_hosts pin. |
| The 3 s keepalive for a tunneled runner | `crates/cli/src/remote.rs:215-299` (`Route`) | removed. Every runner gets 15 s, and there is one `ssh` per connection instead of two. |
| The CLI's contract tests | `crates/cli/tests/a_tunneled_runner_gets_a_proxy_command.rs`, three tests in `remote.rs` | `crates/cli/tests/a_remote_runner_is_reached_over_plain_ssh.rs` |
| Nightly tunnel tests that ran the pipe | `crates/daemon/tests/a_real_tunnel_carries_the_scope.rs:497`, `:541`, `:624` | removed. The file's tests of the daemon's tunnel stay until Tailcat is deleted. |
| The nightly script's CLI build | `scripts/tunnel-e2e.sh:120` | removed |
| CI: clippy on the CLI's `tailcat` feature | `.github/workflows/ci.yml:696` | removed with the feature |
| CI: `runner mint-node-key` from the bundle | `.github/workflows/ci.yml:1272` | removed |
| The Mac builds | `apps/macos/build-app.sh:152`, `scripts/build-mac-runner.sh:12` | `farcooler-daemon/tailcat` only. `crates/cli/build.rs` is removed. |
| The bundle linkage test | `scripts/macos-bundle-native-test.py:90` | now asserts that the daemon links the archive and the CLI links without it |

### Callers that go with the native apps (not changed here)

| Caller | Where | With this CLI |
|---|---|---|
| Writes `ProxyCommand … runner pipe` and `KnownHostsCommand … runner known-host` | `apps/macos/Sources/FarCooler/SshConfig.swift:120`, `:122`; `Ceremony/RunnerRoute.swift:147-153` | the `Host` block no longer connects |
| Reads that line back | `SshConfigEntries.swift:79` | no effect by itself |
| Follows it for the conversation view | `NativeAgent/RemoteReach.swift:91-96`, `:271`, `:277`; `NativeAgent/RunnerCore.swift:103` | `pinned-key` fails |
| Spawns it | `crates/client/src/pipe.rs`, `ssh.rs:247-251`, `ffi.rs:2338`; `Reach::Pipe` in `crates/ceremony/src/reach.rs` | the child exits at once. Only the Mac app's core reaches this code. |
| Node key | `Ceremony/MacNodeIdentity.swift:230`, `:242` | minting fails and returns no key |
| Granted runners | `Ceremony/TunnelRunners.swift:67`, `:74` | storing and forgetting fail |

**Mac tests removed.** The first landing gate failed in `swift-tests` on two tests in `apps/macos/Tests/CeremonyTests/TunnelJoinTests.swift`: `theBlockTheJoinWritesIsOneRealSshRunsAndTheCLIFindsTheRunnerItStored` and `aRunnerThatWasNeverStoredIsNamedAsUnknownByTheSamePath`. Each had real `ssh` run this CLI's `runner pipe`, so both are removed, with the helpers only they used. Nothing replaces them. The file's tests of the finished sheet, the stable link and the config block stay. The Mac app's Swift sources are unchanged.

The iOS and Android apps never ran the pipe. They dial with Tailcat linked into their own core.

## What stops working

On a Mac whose app carries this CLI:

- Existing `~/.ssh/config` blocks with `runner pipe` fail, in `ssh`, `git`, editors and the app. The error is clap's "unrecognized subcommand".
- The app can't add a tunneled runner or make its tunnel key.
- To keep such a runner, write your own `Host` block under a name the app doesn't use, with a `HostName` and `Port`, and pin its host key in known_hosts. Don't edit or copy the app's block: the app manages it, and it sends the known_hosts files to `/dev/null`.
- `docs/runners.md` now says this too.
- `runners.json` is left on disk and nothing in the CLI reads it. It holds a tunnel private key, and this change doesn't touch it.

This follows "clean cutover, no side-by-side". If the Mac app has to keep tunneled runners until it is removed, hold this change until then.

## Evidence

`crates/cli/tests/a_remote_runner_is_reached_over_plain_ssh.rs` runs against a real unprivileged `/usr/sbin/sshd`, a real `farcoolerd` and the real CLI.

- `--runner root add` shows up in the runner's own daemon, asked on its socket.
- `--runner status` answers, and two commands run `ssh` exactly twice.
- `--runner terminal read` runs the runner's CLI over `ssh`, with the same exit status, stdout and error line as running it on the runner.
- Plain `ssh` runs a command, and `git clone` works through the same `Host` block.
- `ssh -G` shows no `proxycommand` line.
- `runner --help` lists none of the seven commands, and each is an unrecognized subcommand.

**Not exercised:** `runner install` against the test runner. It never ran the pipe, and it runs the same system `ssh` with the same config as the plain `ssh` step. Exercised since: see `reports/ov-1557/report.md`.

**Seen failing.** Before the change, `runner pipe` was still a command, and two commands ran `ssh` four times. With `remote::exec` broken on purpose, it failed with `the runner's CLI never ran`.

**"Real runner" here means one on this Mac**, with `ssh` over loopback. No second machine was used. The test replaces `ssh` on `PATH` only to log its arguments and pass `-F`.

**Linkage.** The shipping command (`cargo build --release -p farcooler-cli -p farcooler-daemon --bins --features farcooler-daemon/tailcat`, with a freshly built archive) links. `farcooler` has no `tailscale.com/` strings; `farcoolerd` has 7,041.

**Checks run** again after rebasing onto `77d5ec65d`, which adds only a report. A last rebase onto `10327971d` (ov-1544) brought no Rust changes, so only the script checks and lints were repeated after it:

- `cargo nextest` on `farcooler-cli`, `-client`, `-tailcat`, `-ceremony` and `-transport`: 1,390 passed, 5 skipped. One passing `farcooler-ceremony` test was flagged leaky.
- Clippy with `-D warnings` on those five, and on the daemon with `--features tailcat`.
- `macos-bundle-native-test.py`, `landing-policy-test.py`, `landing-gate-test.py`, `rust-select-test.py`, `lane-gate.py --self-test`, `actionlint.sh`, and the file size, daemon layer, copy, doc comment, test window, swallowed call, fresh script and shared core lints.
- Run these with the `FARCOOLER_*` variables unset. Inside an engine step they leak into the tests: with them set, 12 of the 1,390 failed (hook and held-permission tests). `landing-policy-test.py` was also seen failing on `FARCOOLER_BASE`.
- Run `macos-bundle-native-test.py` without `CARGO_TARGET_DIR`. It looks for its output under the worktree's `target/`.

**After removing the two Mac tests**, the gate's `swift-tests` job passed at `660dbc6c2`: `apps/macos/test.sh` ran 4,065 Swift Testing tests and 16 XCTest tests.

**Whole landing gate:** `scripts/landing-gate` passed at `dafd3b07f` against base `77d5ec65d`. Only this report changed after it. The first run stopped at the `swift-tests` failure, before several other jobs had finished. In a shell where `node` resolves to the Intel-only nvm Node 20, `web` fails with `Bad CPU type`; the passing run had Node 22 first on `PATH`.

**Not run:**

- `build-app.sh` as a whole (no Swift source changed).
- The Android tests.
- `scripts/tunnel-e2e.sh`. Its test file passes clippy with `--features tailcat`.
- Linux.

## Left for later tickets

- Deleting Tailcat itself (ov-1502 ticket 5): the daemon, the client core, the phone apps and their build scripts.
- Native source comments that still name `runner_pipe.rs`.
