# Contributing to Far Cooler

Thanks for helping. This file covers building each part, running the tests and
the checks CI runs, and the conventions a change is reviewed against. For what
the product is, start with the [README](README.md).

## Reporting a bug

Open an issue on GitHub. Say which build you're on (`farcooler --version`
prints it), which platform and browser, and what you expected to happen. A runner's state is often the
answer, so include `farcooler status` (or `farcooler runner status you@box`
for a Linux runner) when it's relevant.

## Repository layout

```
crates/
├── protocol     protobuf types, length-delimited framing, wire limits
├── core         resource models, the derivation rule, errors
├── store        SQLite: durable identity and intent only
├── tmux         the private tmux server, control mode, the live runtime inventory
├── transport    Unix socket and SSH stdio adapters, backpressure
├── daemon       farcoolerd: git worktree transactions, the board, domain services
├── cli          the farcooler command
├── vt           the terminal emulator the runner's tests render from, 
├── client       "talk to a runner": SSH, the protocol, and the web client's view models
├── agent-core   the event vocabulary agents' hooks are read into
├── agent-hooks  parsing agents' lifecycle hooks
├── review       diff parsing, and anchoring review comments to a moving diff
├── fence        the fenced block Far Cooler owns in authorized_keys and ssh config
services/relay   sign-in, device approval, Web Push and WebRTC signaling, a Cloudflare Worker
services/web     the web client, a Cloudflare Worker
proto/           the wire protocol's source of truth
scripts/         builds, releases and the CI checks
docs/            design notes; start with farcooler-design.md
```

The logic lives in Rust, once, and the web client renders it.

## Prerequisites

- **Rust**, pinned in `rust-toolchain` for CI and the local landing gate. From
  the repository root, install the pinned compiler and Clippy. The landing
  gate installs the cross-target standard libraries when it runs those checks.
  ```sh
  rustup toolchain install --profile minimal --component clippy "$(cat rust-toolchain)"
  ```
  Put rustup's `~/.cargo/bin` on your `PATH` so Cargo uses the repository pin.
- **tmux 3.x** and **git**, for the daemon and its tests. A few daemon tests
  also want `git-lfs` and `fish`; with `CI` set they fail rather than skip when
  one is missing.
- **musl cross-compilers**, only to build Linux runner binaries on a Mac:
  `brew install FiloSottile/musl-cross/musl-cross`.

## Building

### The CLI and the daemon

```sh
cargo build --release
./target/release/farcooler --help
```

`farcoolerd` doesn't parse flags: run with `--help`, it starts a daemon on
your default runtime directory. Point any daemon you built at a scratch one
first, with a short path, since the daemon's Unix socket path must fit in 104
bytes:

```sh
FARCOOLER_HOME=/tmp/fc-scratch ./target/release/farcoolerd
```

A local build is the `local` channel, so it never shares a database, a tmux
server or a binary name with an installed canary runner.

### Engine builders

While a landing gate (a `Run` step of a landing group) is running, the workflow
engine pauses builders and their compilers and tests with SIGSTOP, including
the commands an agent started in sessions of their own, and a builder that holds
the heavy-job lock. A waiting job passes a holder that is stopped or a test
fixture, and says so; a landing gate passes it ahead of other waiters. A
holder keeps an flock on its ticket, and that flock, not the PID in the
ticket's name, says whether it is alive and (through `/proc/locks`) which
process to check for a stop: under `bwrap --unshare-pid` the name says PID 2,
which on the host is kthreadd. A test of
this lock names its own `test-gate.lock` in a temp folder, never
`lane-gate.lock`, and `scripts/test-leak-check.py` fails a run that leaves an
entry in the real one. A pause lands on whatever is running, so a command
with its own wall-clock limit can time out once it continues. A builder with a
ticket in an older temp-directory queue keeps running until it releases it. A
builder never waits for load while it holds the lock. Paused builders continue
when the last gate ends. A landing gate
that has queued for more than five minutes reports the holder in `workflow get`
and in the Plan's landing row, including whether the holder is paused.
Heavy jobs use `/tmp/lane-gate.lock.queue` regardless of `TMPDIR`. During an
upgrade, already queued jobs in older temp-directory queues run to completion.
The pause is written to `yielding.json` in the engine root, so a
daemon that restarts mid-gate continues what it had paused. Builders also start
at niceness 10. A new build waits while either the engine volume or its
worktree has less than 71 GB free: a Rust landing check needs 61 GB
(`scripts/gate_disk.py`), and 10 GB more leaves room for the builds already
running. The ticket says so while the build waits, spends no attempt, and the
runner looks again about once a minute (ov-1516).

When a run reaches WaitingJoin, Failed or Cancelled, the engine deletes the
`target/` directory in its own worktree, keeping source files and branches. It
never touches named or adopted worktrees, tracked files or symlinks.

Each build and review step gets its own `$FARCOOLER_SCRATCH` folder in `/tmp`
for small files, and its own `$FARCOOLER_BUILD_DIR` folder on the main disk
(under `$XDG_CACHE_HOME` or `~/.cache`, in `farcooler-builds`) for large output:
the engine sets `CARGO_TARGET_DIR` to `$FARCOOLER_BUILD_DIR/target`, so Rust
builds stay off the 16 GB RAM-backed `/tmp` and leave a landing gate its 4 GB
there (ov-1768). The build disk floor counts that volume too. That folder is held to the
workflow's `target_cap_gb` (ov-1776): near it the runner removes finished incremental
caches; over it with nothing using the target it clears the target; over it while cargo
compiles it stops the step, which fails saying so. While a cargo of the step is running
tests or a built program runs from the target, the runner waits to clear it, and stops
the step at a quarter over the cap. Each is noted on the ticket. A new build
starts only with the floor free besides the most its own folder may reach (a quarter over the
cap) and what the running builds may still grow up to that, each from its measured size. So with
the default 61 GB floor, 10 GB margin and a 10 GB cap, one build starts at 83.5 GB free and a
second at 96 GB. Both folders are
recorded by exact path when they are made. The engine deletes it once its step can
no longer write to it: the step settled, or the run ended, failed, was
cancelled or moved on even though its agent's hold never reported. A folder
whose step stays uncertain is deleted a day after it was recorded. Each cleanup
round checks: at runner start, after runs finish, and hourly. Nothing is deleted
while a process has a file open inside it (ov-1516).

At runner start and hourly, the runner also sweeps `/tmp` for empty folders that
no pending record names (ov-1528). A folder goes only if it has the engine's
whole scratch name (`farcooler-scratch-wf1-` and 64 hex digits), is your own real
folder, has been empty and unchanged for a day, and no process works in it or
has it open. It's removed with `rmdir`, which refuses a folder with anything in
it. If `lsof` can't answer, the folders stay.

When the adapter sets `dependency_seed`, scratch doesn't start empty. After each
landing, the engine checks out the landed commit privately and runs that command
with `$FARCOOLER_SEED` set to an empty folder under the engine root, where agents
can't write. Each new scratch folder then starts as an APFS clone of the newest
seed. For this repository, the command is `scripts/dependency-seed.py`. It
uses builder profiles and compiler flags, disables incremental compilation,
and keeps only third-party artifacts after each Cargo invocation. A builder
reuses those artifacts from its `CARGO_TARGET_DIR`, which is `$FARCOOLER_BUILD_DIR/target`
(the clone lands there; on a different volume from the seed it starts cold).
The seed starts at 85 GiB free, covering the landing check's 61 GiB, a 14 GiB
seed budget and the 10 GiB margin. The largest pre-strip target measured
10.6 GiB on main (ov-1560). Plan shows why the seed failed or is waiting for disk.
The engine removes the previous seed by its recorded path once the new one is ready.
The seed command runs with `CARGO_BUILD_JOBS` set as a step's build has it, and
starts only once the 5-minute load average is under `load_limit` (ov-1843).

A Build or Review step also gets `NEXTEST_TEST_THREADS`, `VITEST_MAX_FORKS` and `VITEST_MAX_THREADS` set to the
jobs its compiles get (`build_jobs`, else the machine default), so agents testing side by side don't run every
suite at full width. A check and the landing check get none of them and keep their own settings (ov-1857).

Dev and test builds use `debug = "line-tables-only"` (ov-1516). Backtraces keep
files and lines, and a debugger still steps by line, but a cold full-workspace
test build takes 17.5 GiB instead of 26. To inspect variables in a debugger,
build with `CARGO_PROFILE_DEV_DEBUG=true`. CI and the landing gate build with
`debug=0`, as before.

### A Mac runner

```sh
scripts/build-mac-runner.sh
```

To install the published canary runner instead, run
`scripts/install-mac-runner.sh`. [`docs/releasing.md`](docs/releasing.md)
explains how the runner is packaged and signed.

### A Linux runner

```sh
./scripts/build-linux.sh x86_64      # or aarch64
farcooler runner install you@box
```

[`docs/runners.md`](docs/runners.md) covers what `runner install` does and
how to build on the runner itself instead.

## Testing

| What | Command |
| --- | --- |
| Rust | `cargo nextest run --workspace --no-fail-fast` (CI wraps it in `./scripts/tmux-leak-check.py --`, which fails a test that leaves a tmux server running). Install it once with `cargo install cargo-nextest --locked`; its settings are in `.config/nextest.toml`. Plain `cargo test --workspace --no-fail-fast` still works, but runs the test binaries one after another and is roughly 1.5 to 2 times slower |
| Rust lints | `cargo clippy --workspace --all-targets -- -D warnings` |
| Web client | `cd services/web && npm ci && npm test` |
| Relay | `cd services/relay && npm ci && npm test` |

Per push, the `CI` workflow runs the full Rust workspace suite on Linux, and a
landing waits for it. The `macOS` workflow runs beside it and doesn't hold a
landing: it builds every workspace test target and runs the selection in
`scripts/macos-rust-tests.json` in three shards. Main reports it, and Canary
doesn't publish a commit it failed. Nightly on main runs the full Mac suite.
The local lane gate keeps one full workspace run.

The selection goes file by file. A source file with a macOS cfg needs its own
module (or one above it) selected, or its tests named in `covered_by`; crate
roots and Mac-only dependency crates need the whole package.
`python3 scripts/macos-rust-tests.py --self-test --check` (Python 3.11+) rejects
anything uncovered, and the Mac shards reject a selection that matches no test.

A few things that save time:

- `cargo test --workspace` stops at the first failing test binary unless you
  pass `--no-fail-fast`, so a run with one failure says nothing about the
  crates after it. (`cargo nextest run` reports every failure by default.)
- nextest runs each test in its own process, so a `static Mutex` in a test no
  longer keeps two tests apart. If a test needs the machine to itself (a tty
  number, a slow tmux, file events), add it to a test group in
  `.config/nextest.toml`. nextest does not run doctests; CI runs
  `cargo test --workspace --doc` for those.
- For a full plain `cargo test` run that includes the daemon, pass
  `-- --test-threads=1`. libtest does not read nextest's isolation rules:
  the pane-resize tests need to reacquire a freed tty number, and native
  vanished-review recovery needs its old tty to stay empty. Concurrent PTY
  tests can take those numbers and invalidate either fixture. Prefer nextest
  for parallel runs; its exclusive overrides cover both cases. Avoid running
  another PTY test suite alongside either runner.
- Before a `--lib` run of `farcooler-daemon`, run
  `cargo build -p farcooler-daemon --bin farcoolerd`: `--lib` doesn't build it,
  and on a tmux older than 3.7 the `watch::answer_wake` tests follow a pane
  through it. Without it they fail at once and say so.
- A test that spawns a daemon needs a short temporary directory on macOS,
  for the same socket-path limit as above: `TMPDIR=/tmp/fc-t cargo test …`.

A ticket that rewrites or deletes tests proves the new suite with
`scripts/test-proof.py run`: mutation kill rate, coverage per file and replayed
fixes, run on GitHub rather than on your machine
([`docs/test-proof.md`](docs/test-proof.md)).

### Tests that run real agents

Far Cooler recognizes each agent by what it draws on screen, and that changes
with no changelog. A second suite drives the real `claude`, `codex` and
`cursor-agent` to check the rules still hold:

```sh
FARCOOLER_LIVE_AGENTS=1 cargo test -p farcooler-core --test live_agents -- --ignored --nocapture
```

Every test that starts a real agent is `#[ignore]` and also needs
`FARCOOLER_LIVE_AGENTS=1`, so neither `cargo test` nor `cargo test --
--ignored` starts one by accident. With the switch on, they need the CLIs
installed and signed in, and they cost real tokens. Run them after touching
`crates/core/src/activity.rs` or `title.rs`. A failure writes the captured
screen to `target/live-agents/`; once the rules are fixed it belongs in
`crates/core/captures/`. [`crates/core/tests/live_agents.rs`](crates/core/tests/live_agents.rs)
has the rest, and [`test/live_agents.rs`](test/live_agents.rs) is the switch
every such test asks first.

## The checks CI runs

Each has a `--self-test` that checks the check itself. Run them before you
push:

| Script | What it refuses |
| --- | --- |
| `./scripts/file-size-budget.py` | A source file growing past 1,500 lines. Files already over it are listed in `scripts/file-size-budget.txt` and may only shrink, within a small margin. |
| `./scripts/doc-comment-check.py --base origin/main --head HEAD` | A doc comment left sitting on the wrong item after an insertion. |
| `./scripts/proto-lint.py` | A wire change that would break a client already in the field. See [`docs/releasing.md`](docs/releasing.md#the-wire-has-the-same-rule). |
| `./scripts/copy-lint.py` | A count in parentheses, or a label not in title case, in the copy the Rust client produces. |

To run the CI jobs your change reaches, in one pass, with the same wrappers
(`test-leak-check`, `tmux-leak-check`, `nextest --profile
ci`), use `./scripts/lane-gate.py`. It reads the commands out of
`.github/workflows/ci.yml`, picks the jobs from the paths you changed against
`origin/main`, and prints a table (job, command, result, seconds, test counts)
to paste into a report. `--dry-run` prints the plan, `--only` and `--skip` pick
jobs, and it exits non-zero if any step fails. Its output lists the Linux-only Web
downloads left to CI.

The landing gate uses `FARCOOLER_BASE` under the workflow engine, so selection
covers the combined diff of every folded ticket even if `origin/main` moves.
An explicit `--base` overrides it. CI's path families are the minimum coverage;
shared inputs and unclassified paths select everything. Docs and reports under
`docs/`, `reports/` and `.claude/agent/reports/` run only the cheap checks, without
queuing a build. Site runs for every non-doc change in both CI and the landing
gate; CI uses the shared `non_docs` output to skip it only for
docs/report-only diffs. Rust changes print the ov-1116 reverse crate closure when
metadata is available, while retaining CI's full Rust suites, feature checks and
doctests: the shadow selector's skips remain disabled.

`./scripts/install-git-hooks.sh` installs a `commit-msg` hook that runs the
doc comment check on every commit. A doc comment you moved on purpose takes a
`Doc-Comment-Check: moved` trailer in the commit message.

## Conventions

- **Never run `cargo fmt`.** The Rust tree is formatted by hand, and default
  rustfmt would rewrite much of it; CI skips `fmt --check` on purpose. Match the
  style around your change: about 100 columns, short struct literals on one
  line.
- **Doc comments say why.** Most items carry a comment explaining the decision
  behind them and the failure it prevents. Keep that comment with its item when
  you insert code nearby, and update it when you change what it describes.
- **Tests must be able to fail.** Show a new test failing without your fix, or
  with the fix reverted at its call site. A test that passes on the old code
  isn't testing the change.
- **Copy follows Apple's conventions, in US English.** Buttons and menu items
  in title case, an ellipsis on anything that opens more UI, contractions, no
  counts in parentheses, and never a raw Rust or SSH error on screen. Color is
  for states that need the person's attention.
- **Sign your commits**, and write the subject as `area: what changed`, as
  `git log` shows.
- **No merge commits on `main`.** Pull requests land by squash.
- **Regenerate protocol types** from `proto/` when the wire changes.

## Further reading

- [`docs/farcooler-design.md`](docs/farcooler-design.md): the design, and the
  rule that runtime state is derived from tmux and never stored.
- [`docs/workspaces.md`](docs/workspaces.md): workspaces, the orchestrator and
  the board, as the web client draws them.
- [`docs/app-navigation.md`](docs/app-navigation.md): how the app's screens lead
  to each other: workspaces, chat and work.
- [`docs/mac-app.md`](docs/mac-app.md): the Mac app's spec: its window, menus and
  keys, and every action on every platform.
- [`docs/runners.md`](docs/runners.md): runners, SSH and WebRTC.
- [`docs/releasing.md`](docs/releasing.md): versions, channels, CI and
  updates.
- [`docs/adapters.md`](docs/adapters.md): how a runner recognizes an agent.
- [`docs/agent-session-logs.md`](docs/agent-session-logs.md): what each agent
  writes to disk.
- [`TODOS.md`](TODOS.md): deferred work.
