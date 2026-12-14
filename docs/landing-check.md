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
- **Tests of the changed area**: nextest runs only the crates the change's own files are in. A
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
