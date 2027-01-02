# The landing check: what it runs, and what CI runs after it (ov-1856)

The landing check is `scripts/landing-gate`, which runs `scripts/lane-gate.py --landing`. It
reads its commands from `.github/workflows/ci.yml`, as before. The owner moved part of it to CI
on Dec 14: "Move the Rust suite and the walks to CI after landing." A full check took a median
1,089 s, or 2,060 s with the web walks (reports/ov-1849.md). The full Rust suite and the browser
walks were most of that time.

## What the landing check runs

- **Build**: `cargo check --workspace --bins`, and `cargo build --workspace --bins` before the
  area's tests (they start the built binaries). A daemon change builds both with one command (ov-1878,
  below). The web job builds its own Rust, and the wasm32 `cargo check` runs too.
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
  the web job's non-walk browser checks run when the change reaches them (ov-1878, below), and so do the
  build and lints above. The web job's vitest runs only what the change can affect (below).

The gate prints the area as `Rust coverage: the changed area only (...)`. It saves the test
binaries it ran and skipped in `rust-selection.json`, in the log folder.

## The quick checks before the reviews (ov-2087)

`scripts/lane-gate.py --quick-only` runs the landing check's lints, type checks and file budgets, and no build or
test suite. The workflow's `quick-checks` step runs it on each finished build, before any review starts. A failure
sends the ticket back to its build with the output, and spends no review round. The landing check still runs all of
them again.

- **Same rules.** Both read ci.yml, and both skip what the change doesn't reach with the same code. A review's
  checks are the landing check's own steps, picked by `split_quick()` and `review_checks()` in
  `scripts/landing_policy.py`.
- **A new ci.yml step** in the wire, web, relay or site job must be a quick check or be named as left out.
  `ReviewChecksTests` in `scripts/landing-policy-test.py` fails until it is one or the other.
- **Every failure is reported**, not only the first. Six checks run at a time. Web, relay and site checks wait for one
  `npm ci` in their service, unless the builder's packages already match the lock. If that can't reach the network,
  they are left to the landing check.
- **Left out:** Clippy and the Apple check, which compile, and the gate's own slow self-tests. The other scripts' self-tests run
  only when a script or workflow changed.
- **Files the crates read (ov-2248).** When a file was added, moved or removed, or a crate or the map changed,
  both checks run `rust-select-test.py --check-map`. It fails on a file a crate reads that `READERS` in
  `scripts/rust-select.py` doesn't list, and names it, so at landing the ticket goes back. What the base has too
  passes here; the full self-test then fails on it and holds the landing group.
- **The base differs.** It compares with the commit the ticket started from, and the landing check with main as it is
  then. So a budget that only main's newer commits push over is still found at landing.

## The app's own tests (ov-2211)

A change to the app (`services/native`, its Markdown aside), the shared core (`services/glacier-core`), the web client it
imports (`services/web/src`) or a file its tests open, `native.yml` and `testflight.yml` among them, runs in
`services/native`: `npm ci`, the type check, the token check, and every `test/*.test.mjs` but six. `NATIVE_TEST_READS` in
`scripts/landing_policy.py` has the paths. `landing-policy-test.py` fails on a `../` path named in a
test that the list leaves out. It takes two to three minutes beside the builds, so it is not run before a
review. These run only in Native, after landing (`NATIVE_ONLY_TESTS`):

- `lock-walk`, `pane-walk`, `parts-walk`: walks on stand-in phones, 100 s to 300 s each.
- `ios-frame`: the picture and frame jobs' stand-ins.
- `sign`, `sign-proof`: the release sandbox, which the landing machine's `bwrap` may not make.

A change to the UI test (`services/native/scripts/ios-frame`), its stand-ins (`services/native/test/frame-check`) or
the two Swift files compiled with them also type-checks them together, with `test/frame-check/compile.sh typecheck`
(ov-2356). It takes seconds and runs before the reviews too. It needs `FC_SWIFTC` or `swiftc` on PATH: **with
neither it says `NOT CHECKED` and passes**, and the first compile is Native's, after landing.

A test that needs the core's wasm or a Swift compiler skips where there is none. Numbers, and which past red mains
this would have stopped: reports/ov-2211/README.md.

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
keep it small. A module with more than 300 tests below it (`watch`) runs only its changed files' tests;
`workflow_runtime` has a rule of its own (ov-2124, below). The daemon's integration tests are modules of one binary, `it` (ov-1884), so the
check links that one and filters to the modules it chose. A module named in more than 8 places doesn't pull those places in. The gate saves
what it chose, and what it left to CI and why, in `rust-selection.json` under `narrowed`. A changed
manifest, build script or file it can't place selects no tests itself, and `left` names it (ov-1892, below).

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
gate's own self-tests are skipped when their scripts didn't change.

**The gate's own self-tests run side by side (ov-1876).** When a change does touch the gate's inputs, up
to four of its self-tests run at once, beside the builds (`scripts/gate_self_tests.py`). They used to run
one after another, for about 490 s. None needs to be alone. The limit counts every test running, also
inside `lane-gate.py --self-test`, which is seven tests.

- **Which run:** those whose inputs changed, by the lists in `scripts/landing_policy.py`. A path in no list
  runs them all, unless it is in `LANDING_UNREAD`. `reports/ov-1876/unread.sh` proves that list; run it
  when you add to it.
- **Repeats are left to CI.** `lane-gate.py --self-test` ran three times per check, and
  `landing-gate-test.py` a fourth. A landing check runs the whole set once, inside
  `lane-gate-lifetime-test.py`, with 1 GiB of disk and a long `TMPDIR`. That run covers all four steps.
- **A new slow self-test** goes in one of those lists with what it reads. It then runs in the group, so it
  must keep to its own temporary folder, sockets and locks.
- The plain gate and CI still run them one by one. The quick checks before a review leave them out (below).

The Apple check still reads whole files, not changed lines: neither change that broke macOS (ov-1819, ov-1829) had a
changed line that names a platform.

## Only what the change reaches, and builds kept between checks (ov-1878)

A full check took 265 s on Dec 15, most of it compiling Rust for changes with no Rust in them, and running
every browser check for any web change. `scripts/landing_reach.py` holds the rules. They apply only under
`--landing`; CI still runs every step on every push. A path the rules don't know runs everything.

**Steps skipped.** Each skip is in the gate's table with its reason.

| Step | Runs when |
| --- | --- |
| Clippy, `cargo check`, doctests | a Rust input changed: anything outside `services/`, `docs/`, `reports/`, `scripts/`, `.github/`, `.config/` and `.claude/`, or a file there that a crate includes or a test reads |
| A browser check | a file it loads changed, or the Rust behind the wasm module or view example it uses. Shared web setup, a removed web source file or a script nobody has listed runs them all |
| The wasm module | a browser check that loads it runs |
| relay, site | the service, `services/common/`, a fixture, or a script or workflow that may run them changed |

What a browser check loads is every quoted path, followed from file to file, that names a file in the
repository. A check that builds a path from parts must also name the file whole, or a change to that file
won't run it here.

**Clippy** covers the changed crates and those that depend on them. A change the daemon depends on still lints
the workspace, since the daemon is most of the time.

**One build for the daemon's tests.** `cargo build --workspace --bins` and then nextest compiled many crates
twice, because the tests turn on more Cargo features. One nextest command now builds both.

**Web builds are kept by their source** in `~/.cache/farcooler-gate/kept`: the wasm module and the two view
examples. Each is filed under a digest of everything its build can read, so other
source never matches. The last six of each stay. When the module has to be built, it is built with light
optimization: no check here judges its size or speed, and CI builds the shipped one. Delete the folder at
any time.

**Quick checks** run six at a time, and `git fetch` steps one after another.

## One CPU budget for the whole machine (ov-1887)

Families used to size themselves alone: each Cargo ran as many compilers as the machine's whole share, and
nextest 16 threads, whatever ran beside them. A second check doubled that. Now every step of a landing check
holds slots from one machine-wide set (`scripts/machine_budget.py`), and so does a cargo command under
`scripts/heavy`.

- **Size:** three quarters of `load_limit`, and at least `build_jobs`: 15 on carson. A slot is about one busy core.
- **Compilers:** all of a gate's Cargos share one jobserver. Its tokens are slots, lent while a compiler wants them.
  Lints, which run niced, take a fixed half of `build_jobs` instead, so the builds the gate waits for go first.
- **Tests:** a nextest run takes up to half the slots, and its thread count follows from what it got.
- **Two gates:** each may use everything the other doesn't want. When one is short, the one over an even share
  gives slots back as its compilers end.
- **Builders (ov-1925):** the runner puts a `cargo` of its own first on every Build and Review's PATH, in the
  step's build folder. In this repo it runs `scripts/cargo_budget.py`, so a cargo the agent runs that compiles
  holds slots and takes tokens like a gate's. However many slots are busy, builders compile no more at once than the
  budget has, and one alone may use all of it. `cargo metadata`, `cargo fmt` and the like run as they did.
- **A share at any load:** each process at work (a gate, a builder's cargo) lends up to an even share of the slots
  whatever the load, all of them when it is alone. So load from outside the budget never drops a builder to one job.
- **Beyond the share,** a process lends one more token a second at most, and only below 70% of the load limit. Past
  that point it hands back at once what it lent beyond its share and nobody took. A token a compiler already holds
  comes back when that compiler ends. At 80% a gate starts a step only when it has none running.

A slot is a file lock, so a killed gate leaves none behind, and a gate the engine stopped isn't counted. The
wait for slots is inside a step's time in the summary's timings file, not in its `Secs`. Run
`scripts/machine_budget.py` to see who holds what. CI has no budget: its jobs have machines of their own.

## A daemon change builds in a kept checkout, within a time limit (ov-1892)

Two things made a daemon-only check slow: compiling the daemon from nothing (107 to 171 s), and sometimes running all
4,432 of its tests (about 340 s). Numbers: reports/ov-1892/report.md. Both changes below are for `--landing` alone.

**The kept checkout** (`scripts/landing_tree.py`). The Rust lanes build in `landing-deps/tree`, beside the engine's
landing trees. Each check copies its source over the last one's and writes only the files whose content differs, so
Cargo and rustc's incremental cache recompile what those reach. A changed file always gets a new time, so Cargo can't
reuse a unit built from its old content.

- It is used when no web step compiles Rust, as for a daemon-only change. Other checks build as before.
- One check uses it at a time. A second one builds in its own checkout.
- Its `target/` starts again from nothing after a toolchain change, over 30 GB, or when the compiler crashed. The next
  check is then cold, 5 to 7 minutes. The first one after that to compile for macOS takes about 4 minutes more than a
  warm one. Delete the folder at any time.
- `CARGO_INCREMENTAL=1` is set there, because Cargo turns incremental builds off where `CI` is set. The build stamp is
  constant there, because the commit's own would recompile every crate.
- The `compiled dependencies` rows in the summary say whether it was warm, and how many files were written.

**The time limit** (`over_budget()` in `scripts/landing_area.py`). The chosen daemon tests may add up to 120 s, about
10 s side by side, by their times in the last two weeks' landing logs. Tests in the changed files come first, then the
shortest. A test over 10 s runs only when its own file changed. A test with no known time always runs. What is left
out is named in `rust-selection.json` under `spared`, and the gate prints how many. The engine's tests have a limit of
their own (below). A test the logs name but the tree no longer has takes none of the time.

Those names go into nextest's filter, and the filter into one `bash -c` argument, which Linux caps at 128 KiB. The
filter is kept to 96 KiB (`FILTER_BYTES`). Past that, the modules with the longest lists of names run none of their own
tests here, and `left` names them. No single change so far comes near it; an edit to every daemon file does.

**The tests are built in a step of their own**, before the step that runs them. A test run holds half the CPU budget
from its start, and its compilers could use none of that half.

**All the daemon's tests never run here now**, unless you pass `--full-rust`. A changed manifest or build script used to
start all of them. A removed file that isn't Rust runs the tests that still name it, as a changed one does, because the
compiler doesn't miss a file that is opened at run time. If nothing names it, `left` says so. CI runs every test on the landing's candidate and on every push to main, so a wrong skip
fails there.

## An engine change runs the engine tests that use it (ov-2124)

`workflow_runtime` is one module of about 860 tests that call each other's code through `Runtime`. Until ov-2124 a
change in it ran only its changed files' tests. ov-1787 changed `coding/` and `landing/`, broke a test in `wire/`, and
turned main red for over an hour. Running all 860 takes about 275 s at 16 threads, so the check picks
(`engine_users()` in `scripts/landing_area.py`):

- **Who uses a change.** An engine module uses another when it names it, when it has the name of a `pub` item only that
  one declares (methods of `Runtime` are called without their module's name), or when it is inside it. Users of users
  count too, one step further away.
- **How much runs.** Up to 1,100 s of test time one after another (`ENGINE_SECONDS`), about 75 s at 16 threads. The changed
  files' tests come first, then the nearest modules. Modules as near get equal shares, so most run whole and the few
  with minutes of tests lose their longest.

What it can still miss, and CI then finds:

- **A test over 10 s** outside the changed files, and what is past the limit. `spared` names each.
- **A module where no use is seen**: through a macro, a trait impl, a name two modules declare, or a file opened at run
  time. `left` names those that have tests.
- **A change to a test file alone** runs that file and what uses it, as before.
- **An engine change that breaks a test outside the engine**, unless that module names the changed one.

After a move or rename no test has a time under its new name, so one check runs all it picks: up to 275 s. A second
gate at the same time halves the threads. Numbers, and how to repeat them: reports/ov-2124/README.md.

## What moved to CI after landing

- **The test archive and the full Rust suite.** This includes the reverse closure: crates that
  depend on the changed ones. A change to `farcooler-core` now runs only core's tests in the check,
  not the daemon's. The archive took 360 s and nextest 475 s (medians, ov-1849). A path in no
  crate selects no tests here. That covers `Cargo.lock`, the toolchain, a script or a workflow.
- **The browser walks a change does not reach.** These are the journeys' `daemon`, `engines` and `runner` stages
  (docs/browser-walks.md) and the connect walk. Since ov-1974 the check runs those the change reaches (below);
  `engines` stays CI's. The plain `scripts/lane-gate.py` (no `--landing`) runs them all, but for `engines`, for a
  change under `services/web/`, `crates/web/` or `crates/client/`.

`--full-rust` still runs the whole suite in a landing check, if you ask for it.

ci.yml is unchanged. It runs the full suite, in four shards from one archive, and the walks
(`web-walks`, `web-workday`) on every push to `main` and to the engine's `landing/**` candidate
branches. Nothing loses coverage; the tests only run later.

## The walks a change reaches (ov-1974)

Main went red three times on Dec 17 and 18 on walks the check had left to CI. CI failed walk-device's `runner`
stage on ov-1948 (an expired key cost two touches) and on ov-1933 and ov-1944 (the revoke part), and walk-reconnect's
`daemon` stage, sleep, on the last two. Each changed the web client or the Rust in its wasm module. Every landing was
held for hours. So a landing check now runs the walks the change reaches. `walk_reach()` in
`scripts/landing_reach.py` decides, and the gate prints what it chose and the path that reached each one
(`lane-gate: browser walks the change reaches (ov-1974): walk-device runner (crates/daemon/src/rpc.rs), ...`).

| Walk | Reached by |
| --- | --- |
| Every `daemon` and `runner` stage | The client every walk serves: `services/web/src/`, the web build's own files, `services/common/`, the Rust the wasm module is built from (not its `_tests.rs`), `proto/`, `Cargo.toml`, `Cargo.lock`, the toolchain. A removed web source file |
| One stage | A file its parts load, followed as for the browser checks (`check_loads`) |
| A `runner` stage | Also the runner's side of the walks (`RUNNER_DOOR`): the daemon's RPC, enrollment, session keys, step-up, sessions, web door and panes, pushes, and the CLI's join, clients and connect |
| The connect walk | `services/relay/`, `services/common/`, `test/fixtures/` and `RUNNER_DOOR` |

Markdown and test-only Rust reach no walk. A change to the workday's ticket runtime alone leaves
walk-ticket's runner stage to CI, as do `.github/workflows/ci.yml` and the gate's own scripts. A walk that isn't
reached is skipped with its reason. A skipped `runner` step that builds farcoolerd and farcooler for the walks
after it keeps its builds and drops its walk. The module is then built with `--bundle` and `dist/` with
`build.sh --channel canary`, as the plain gate does, and a change the rest of the web job doesn't reach (a
daemon RPC change) still runs those, `npm ci` and the walks.

**Time.** A change that reaches no walk plans exactly as before (`LandingWalkTests` checks the plan is the same
step for step), so its check takes what it took. A change that reaches the client runs nine walks: the five
`daemon` stages and the four `runner` stages with the connect walk, in the `web-walks`, `web-sleep` and
`web-workday` families beside the rest. Their steps' times are in the gate's summary table, as every step's
are. reports/ov-1974/report.md has the times of one check that ran them.

**ov-1919** was not a walk. Its story pictures failed in CI because CI's fonts differed from carson's, and the
landing check had run the story check. ov-1956 checked the fonts in, so both now draw the same pictures.

## Main can go red now, and how a fix jumps the queue

The landing check no longer proves the full suite or every walk. A change that breaks a test
outside its own crates, or breaks a walk it doesn't reach, can pass its landing check. CI then catches it.

- If the landing's definition waits for CI on its `landing/**` candidate (`ci: true`, the
  default), CI fails that landing. Main does not move. The engine pushes the candidate as soon as
  the fold succeeds, so CI runs while the local check runs. That wait now holds most of the test
  time, and the local check holds less.
- A commit that reaches main without that wait can turn main red. For example, a definition that
  does not wait for CI, or a hand push. CI's run on main is the proof.

When main is red, the manager marks the fix: `farcooler workflow red-main-fix <workspace>
<ticket> on` (ov-1567). The marked ticket takes the next free slot, ahead of all
other waiting work (ov-2070), and keeps building while landing checks run. Its landing
group then takes the next turn on the target, ahead of groups that were waiting, across boards
too. The mark clears when the ticket finishes, is cancelled, or follows another ticket's run.
`farcooler plan` shows it. A failing test that also fails on the landing base files a `Red main:`
card (docs/ci/gate-flaky.md).

To find which skip let a failure through, read the last landing's `rust-selection.json`. It names
every test binary the check ran and skipped.
