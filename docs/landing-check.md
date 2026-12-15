# The landing check: what it runs, and what CI runs after it (ov-1856)

The landing check is `scripts/landing-gate`, which runs `scripts/lane-gate.py --landing`. It
reads its commands from `.github/workflows/ci.yml`, as before. The owner moved part of it to CI
on Dec 14: "Move the Rust suite and the walks to CI after landing." A full check took a median
1,089 s, or 2,060 s with the web walks (reports/ov-1849.md). The full Rust suite and the browser
walks were most of that time.

## What the landing check runs

- **Build**: `cargo check --workspace --bins`, and `cargo build --workspace --bins` before the
  area's tests (they start the built binaries). The web job builds its own Rust, and the wasm32
  `cargo check` runs too.
- **Lints**: `cargo clippy --workspace --all-targets -- -D warnings` (this also type-checks every
  test), the wire lints and self-tests, and `scripts/apple-check.sh` when an Apple-facing file
  changed (below).
- **Format**: whatever formatting checks ci.yml runs. There is no `cargo fmt --check`, on purpose.
  ci.yml explains why above its Clippy step.
- **Tests of the changed area**: nextest runs only the crates the change's own files are in, and only
  the changed modules' tests in the daemon (below). A
  file another crate `include!`s also selects that crate, and so does a fixture that
  `scripts/rust-select.py` READERS names. The selector is `changed_area()`. The run uses the same
  wrappers as before: leak checks, `gate-flaky.py` and quarantine. The doctests, relay, site and
  the web job's non-walk browser checks still run. The web job's vitest runs only what the change
  can affect (below).

The gate prints the area as `Rust coverage: the changed area only (...)`. It saves the test
binaries it ran and skipped in `rust-selection.json`, in the log folder.

## Web tests and the Apple check follow the change (ov-1862)

Only a landing check narrows these. CI runs both in full on every push.

**Web vitest.** The check hands `services/web/scripts/run-tests.mjs` the changed paths
(`FARCOOLER_WEB_TESTS`). It runs the test files whose imports reach one of them, which is
`vitest related`'s graph, plus the tests that import a changed file `?raw`. The graph does not
follow `?raw` imports.

- The whole suite runs for shared config or test setup (`WEB_TESTS_ALL` in
  `scripts/landing_policy.py`), for a removed source file or fixture, and for a path the policy
  does not know.
- All of the host run (`vitest.needs.config.ts`) runs when Rust that `plan_view_bin` links
  changed: `farcooler-client` or a crate it depends on, or a manifest. Its dev-dependencies, the
  daemon among them, don't count.
- `plan_view_bin` is built only when the host run has a test to run. In the gate that build, not
  vitest, was most of the step: about 260 s of 271 s in one Dec 14 check.

The gate prints what it chose (`lane-gate: web vitest: ...`), and the step's log names the files.

**Apple check.** `scripts/apple-check.sh` runs when the change has an Apple-facing file: the
check's own scripts, a Cargo manifest or build script, the toolchain, ci.yml, or a Rust file
that names a platform. That is `target_os`, `target_vendor`, `libc::`, `nix::` or
`std::os::<platform>` in its text before or after the change, a platform in its path, or a
platform `cfg` on the `mod` that declares it. `cfg(unix)` doesn't count. A change to an item that
only an unchanged macOS-only file uses is not seen; CI's run turns main red for that.

## A daemon change (ov-1867)

A change to `farcooler-daemon` took 13 to 20 minutes: 250 s to compile from nothing, 160 s to compile
and link the daemon's 78 test binaries, and 385 s to run its 4,400 tests. Three things cut that. They
apply only under `--landing`, and `scripts/landing_area.py` holds the first two.

**Tests by module.** The check runs the daemon's unit tests in each changed file, under each changed
module, beside it by name (`x_tests` for `x`), and in the modules that name it. It also runs the changed
integration tests, those that use a changed top-level module, and always `rpc_over_socket`. Two limits
keep it small. A module with more than 300 tests below it (`workflow_runtime`, `watch`) runs only its
changed files' tests. A module named in more than 8 places doesn't pull those places in. The gate saves
what it chose, and what it left to CI and why, in `rust-selection.json` under `narrowed`. A changed
manifest, build script or file it can't place runs all the daemon's tests.

**Compiled dependencies carry over.** Each landing check gets a fresh checkout, so each compiled about
400 third-party crates in every target folder it used. Now a check leaves those units in `landing-deps`,
beside the engine's landing trees (`<runner>/workflow/landing-deps`), and the next one takes them. It has
to be beside them: units move by rename, which fails between two mounts, even two bind mounts of one disk.
Workspace crates are never kept: every check compiles them. The folder is private to the user, capped at
8 GB, and dropped when the toolchain changes. Delete it at any time; the next check then starts cold. The
`compiled dependencies` rows in the gate's summary say what was taken and kept, or why not. Only a real
gate run in an engine landing tree uses it. The gate's own tests can't, and a person's own checkout keeps
its `target/` whole.

**Steps the daemon can't reach.** The web job is skipped when nothing it builds or reads changed. The
daemon's one reach into it is the Engine view's fixture, which CI still checks. The gate's own
self-tests are skipped when their scripts didn't change.

**The gate's own self-tests run side by side (ov-1876).** When a change does touch the gate's inputs, up
to four of its self-tests run at once, beside the builds (`scripts/gate_self_tests.py`). They used to run
one after another, for about 490 s. None needs to be alone. The limit counts every test running, also
inside `lane-gate.py --self-test`, which is six tests.

- **Which run:** those whose inputs changed, by the lists in `scripts/landing_policy.py`. A path in no list
  runs them all, unless it is in `LANDING_UNREAD`. `reports/ov-1876/unread.sh` proves that list; run it
  when you add to it.
- **Repeats are left to CI.** `lane-gate.py --self-test` ran three times per check, and
  `landing-gate-test.py` a fourth. A landing check runs the whole set once, inside
  `lane-gate-lifetime-test.py`, with 1 GiB of disk and a long `TMPDIR`. That run covers all four steps.
- **A new slow self-test** goes in one of those lists with what it reads. It then runs in the group, so it
  must keep to its own temporary folder, sockets and locks.
- A review (`--quick-only`), the plain gate and CI still run them one by one.

Clippy still covers the workspace: with dependencies compiled, one crate saves 4 s of 68. The Apple check
still reads whole files, not changed lines: neither change that broke macOS (ov-1819, ov-1829) had a
changed line that names a platform.

## What moved to CI after landing

- **The test archive and the full Rust suite.** This includes the reverse closure: crates that
  depend on the changed ones. A change to `farcooler-core` now runs only core's tests in the check,
  not the daemon's. The archive took 360 s and nextest 475 s (medians, ov-1849). A path in no
  crate selects no tests here. That covers `Cargo.lock`, the toolchain, a script or a workflow.
- **The browser walks.** These are the csp-check walks, sleep-check, the local core workday, the
  idle check and the connect walk. The plain `scripts/lane-gate.py` (no `--landing`) still runs
  them for a change under `services/web/`, `crates/web/` or `crates/client/`.

`--full-rust` still runs the whole suite in a landing check, if you ask for it.

ci.yml is unchanged. It runs the full suite, in four shards from one archive, and the walks
(`web-walks`, `web-workday`) on every push to `main` and to the engine's `landing/**` candidate
branches. Nothing loses coverage; the tests only run later.

## Main can go red now, and how a fix jumps the queue

The landing check no longer proves the full suite or the walks. A change that breaks a test
outside its own crates, or breaks a walk, can pass its landing check. CI then catches it.

- If the landing's definition waits for CI on its `landing/**` candidate (`ci: true`, the
  default), CI fails that landing. Main does not move. The engine pushes the candidate as soon as
  the fold succeeds, so CI runs while the local check runs. That wait now holds most of the test
  time, and the local check holds less.
- A commit that reaches main without that wait can turn main red. For example, a definition that
  does not wait for CI, or a hand push. CI's run on main is the proof.

When main is red, the manager marks the fix: `farcooler workflow red-main-fix <workspace>
<ticket> on` (ov-1567). The marked ticket keeps building while landing checks run. Its landing
group then takes the next turn on the target, ahead of groups that were waiting, across boards
too. The mark clears when the ticket finishes, is cancelled, or follows another ticket's run.
`farcooler plan` shows it. A failing test that also fails on the landing base files a `Red main:`
card (docs/ci/gate-flaky.md).

To find which skip let a failure through, read the last landing's `rust-selection.json`. It names
every test binary the check ran and skipped.
