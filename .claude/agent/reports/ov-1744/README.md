# ov-1744: one compile for the binaries and the tests

State on Dec 14. **The current result is the last section, "Landing checks on
the current head"**. The sections before it record earlier gate shapes.

## Ruling this follows

Owner, Dec 14 08:40, on the manager's question after three send-backs: "Continue
it." Land after **one passing landing check**, with the walk-build reuse (about
−245 s) and the engine-fixture reuse (about −109 s) measured from that check's
timings, by the method of `reports/ov-1849.md`. That replaces the ticket's
"median of 3" item. The owner also decided that the Rust suite and the walks
move from the landing check to CI after landing (ov-1856). The reuse here lives
in `scripts/landing_policy.py`, so it serves wherever those steps run.

## What the gate does now

| Part | Commit | Change |
|---|---|---|
| Doc tests | c5d276add | `cargo test --workspace --doc` uses the archive build's `CARGO_PROFILE_*` and so reuses its units |
| Engine fixture, `work_view_bin`, `plan_view_bin` | 50974a095, 6fa4fbf14, 97560e321 | The web job's three builds in `target/` select `--workspace`, as the archive build does, with its profile. Cargo then resolves the same features and finds every unit fresh. `plan_view_bin` takes its selection from `FARCOOLER_PLAN_VIEW_SELECT` (`services/web/package.json`) |
| Walks' canary binaries | 43a93c074, 4dae96191 | `scripts/seed_target.py` clones the archive's units (`debug/build`, `deps`, `.fingerprint`) into `target/web-walks`. Then one `cargo build --workspace` with the walk's own environment builds the canary binaries. This runs on its own thread (`rust-walks`), which starts when the archive build ends and runs beside the Rust tests. The walk then runs the same command and finds nothing to build. If the archive fails, the thread is skipped |
| Lints | ba7c6fb6a | Clippy, `apple-check.sh` and `cargo check --bins` stay in `target/rust-lints`, on their own thread (see "Not done") |

## The check

`scripts/landing-gate` on carson, run the way the engine runs it:
`CARGO_BUILD_JOBS=4`, `FARCOOLER_BASE` set to the merge base with main, an empty
`CARGO_TARGET_DIR`, as a `systemd-run --user` unit, so the gate's process
ancestors are systemd and not an agent pane. The heartbeat file shows no pause.

| Run | Result | Notes |
|---|---|---|
| check 1 | FAIL | Run under `bwrap --unshare-pid`. 6 tests fail only there: `proc_table` (pid 1 is bwrap, not root) and 5 real-sshd tests (sshd refuses a user namespace's file owners). Dropped bwrap |
| check 2 | stopped | Same target as check 1, so everything was fresh. It measured nothing |
| check 3 | FAIL at the last walk | `idle-check.mjs`: "invalid runtime root". I had passed `FARCOOLER_SCRATCH` (`/tmp/farcooler-scratch-…`) into the unit, the gate's temp folder went under it, and the daemon socket's path ran over the 103-byte limit. The engine doesn't set it. Every build step ran, so its compile figures are below too |
| **check 4** | **PASS** | `landing-gate: PASS`, 1,984 s wall; 395 s of it waiting for the heavy lock behind another agent's replay gate. Logs: `$FARCOOLER_BUILD_DIR/ov1744-check4/` |

"Before" is main's own engine landing checks with ov-1850 and with the walks.
Only two exist: Dec 13 20:31 (`output-wf1-8990f454…`) and Dec 14 06:11
(`output-wf1-62bebd9e…`). All six of these runs compile the same 404 crates (431
units) in the archive build, so they start from the same target state.

## Time

Lock and load waits fall between the quick phase and the families, so the
families' wall time is the comparison. The quick phase takes 67-71 s in all
four.

| | before 8990f454 | before 62bebd9e | after: check 4 |
|---|---:|---:|---:|
| Families (`parallel families wall time`) | 1,781 s | 1,774 s | **1,518 s** |
| Whole check, less lock wait | 1,848 s | 1,842 s | 1,589 s |

**−259 s on a walk check** (median of the two before runs, against one after
run). The web lane is the critical path on both sides, and the Rust lane ends
at 920 s, so it is far off it.

Steps behind it (check 3 in brackets):

| Step | Before (2 runs) | After |
|---|---|---|
| web: engine fixture `cargo test --lib` | 107-112 s; compiling 95-98 s, 16 units | 24 s (21 s); compiling 2 s, **0 units** |
| web: walks' build + `csp-check --join` | 343-349 s; compiling 243 s, 494 units in `target/web-walks` | 106 s (100 s); **0 units** |
| rust-walks thread (new, beside the Rust tests) | n/a | 107 s (76 s), 11 units, after a 0.9 s seed |
| web: vitest (`plan_view_bin` inside) | 411-428 s; 57 units | 360 s (417 s); **0 units**; its build waits on the archive's Cargo lock in both cases |
| rust: doc tests | 26 s; 1 unit | 6 s; **0 units** |
| web: `crates/web` `cargo test` | 45-46 s, 204 units | 103 s (75 s), 204 units; slower because it now runs beside the walk thread's compile |

The fixture saves −86 s and the walks −240 s on the web lane. The walk thread's
CPU slows some web steps that run beside it, which nets out to −259 s.

Checks without the walks (21 of 30 in ov-1849) get only the fixture and the
doc tests. From main's latest such check (`13a3e19d`: web lane 919 s, Rust lane
860 s from the family start), the web lane would drop to about 833 s and the
Rust lane to about 840 s. That makes about **−80 s**, an estimate not measured
in a gate: the Rust lane becomes the limit.

## Each crate compiled once: units per target, check 4

From cargo's `Compiling` lines in each step's log (check 3 is the same):

| Target | Step | Units compiled |
|---|---|---:|
| `target/` | archive build (all 404 crates) | 431 |
| `target/` | engine fixture, `work_view_bin`, `plan_view_bin`, doc tests | **0** each |
| `target/web-walks` | seed, then the walks' build | 11: the workspace crates `FARCOOLER_CHANNEL=canary` compiles differently (ceremony, cli, client, core, daemon, daemon-contracts, fence, protocol, store, tmux, transport) |
| `target/web-walks` | the four walk steps | **0** |
| `target/rust-lints` | Clippy / `apple-check.sh` / `check --bins` | 115 / 112 / 1 |
| `target/web-wasm` | wasm32 `cargo check` (ov-1850) | 72 |
| `crates/web` workspace | its `cargo test`, `test-module.sh` release wasm | 204, 203 |

In the host debug build, every crate compiles once. The walks recompile only
what the canary channel changes. The rest are other compiles, not repeats of
one: Clippy's metadata-only build, Apple targets, wasm32, and a separate
workspace and profile.

## Not done, with numbers

- **Lints in `target/`.** Dec 8 measured 134 shared units (build scripts and
  proc macros) going to 1. But the lints would then wait for the archive's
  Cargo lock and run beside the timed tests. The lints lane ends at 620 s,
  against 1,518 s for the web lane, so on a walk check it would save nothing.
  The manager's Dec 8 ruling (only with a measured net gain) stands, so it is
  left as is.
- **"Median of 3", and ≥2 min on every check.** Replaced by the owner's ruling
  above. On a walk check, −259 s clears 2 minutes in one run. On a check
  without walks, the estimate is about −80 s, below 2 minutes, because the Rust
  lane becomes the limit.

## Found on the way (not changed here)

- `rust-select-test.py` runs `cargo test` in a scratch repo but inherits
  `CARGO_TARGET_DIR`. With that set (builders have it, the engine doesn't), it
  waits about 6 min on the archive's Cargo lock: 381-445 s against 44 s. It is
  on the wire lane, off the critical path.
- With `FARCOOLER_SCRATCH` set, the walks' daemon socket path is too long
  (check 3).

## Rebuild the numbers

`python3 .claude/agent/reports/ov-1744/steps.py <gate log dir> [out.json]`
prints each lane's end and, for every step, its seconds, cargo's `Finished … in`
and its `Compiling` count. It matches logs to steps by mtime, so it misses a few
steps; their counts above come from `grep -c Compiling` on the step's log.

## Tests

`landing-policy-test.py` (41), `lane-gate.py --self-test`,
`landing-gate-test.py` (30) and `gate-evidence-test.py` pass, and the gate's own
wire lane ran them again in check 4.

## Rebased onto ee92d7dcd (ov-1856 landed first)

ov-1856 changed what a landing check runs. It skips the test archive and leaves the browser walks to
CI. It builds the runtime binaries with `cargo build --workspace --bins` and tests only the changed
area's crates (`nextest -p ...`). The archive still runs in the plain lane gate and under `--full-rust`.

### What was wrong after the rebase (sent back, Dec 14)

An earlier version of this section said the web builds "still share units with the area's build".
I had not measured that, and it was wrong. `run()` found the skipped archive step and treated it as
running. Two things followed:

- The web builds were widened to `--workspace` with the archive's stripped profile.
- Every Rust step kept that profile from `share_archive_profile`.

The −259 s above was measured on a gate shape (archive plus walks) that a landing check no longer runs.

### Fix (a9b4244e6 and the commit after it)

- **The archive runs** (plain gate, `--full-rust`): no change. The archive's profile and units are
  shared, and the walks get their own thread.
- **A landing check, archive skipped:**
  - The Rust steps get back ci.yml's own profile (`unshare_archive_profile`), as on main.
  - No walks' thread starts.
  - The web job's three builds still select `--workspace`, with no profile added. They do that only
    when the area's `cargo build --workspace --bins` runs (`AREA_BUILD`).
  - When the area has no crate, that step is skipped, nothing builds the workspace in `target/`,
    and the web builds stay as main's (`-p`).
- **Test:** `test_a_landing_check_without_the_archive_shares_the_area_build_not_the_archives_profile`,
  read from ci.yml, covers both cases.

Against the base (ee92d7dcd, main with ov-1856), the landing plan now differs in three places, and every
step's `CARGO_PROFILE_*` is the same:

- the fixture's `--workspace --lib`
- `work_view_bin`'s `--workspace`
- `FARCOOLER_PLAN_VIEW_SELECT=--workspace` for `plan_view_bin`

### Measured: the web builds after the area's build, on carson

Script: `measure-web-after-area.sh <head|pre|wide>` in this folder. Its output is in `measure-web-after-area.out`, where the `wide` rows are "now".

Each shape starts from an empty target, run the way a landing check orders them:

1. `cargo build --workspace --bins`
2. `cargo nextest run --no-run -p farcooler-vt`
3. the web job's three builds

The environment is `CARGO_PROFILE_DEV_DEBUG=0` and `CARGO_PROFILE_TEST_DEBUG=0`. That is the
landing gate's own (`lane-gate.py` gives every landing job `lean_cargo_env`) plus the Rust job's.
Each count is the `Compiling` lines in the step's output, followed by its wall time. Each shape ran
once.

| Step | main (= base) | before the fix (archive's profile, widened) | **now** (own profile, widened) |
|---|---:|---:|---:|
| area: `cargo build --workspace --bins` | 417 units, 141.2 s | 417, 134.0 s | 417, 140.8 s |
| area: nextest build, `-p farcooler-vt` | 29, 14.3 s | 29, 12.9 s | 29, 12.1 s |
| web: engine fixture `cargo test --lib ov1486_a_board` | 29, 108.5 s | 39, 120.0 s | 39, 116.4 s |
| web: `work_view_bin` | 56, 55.7 s | 1, 1.8 s | 1, 1.1 s |
| web: `plan_view_bin` | 1, 0.5 s | 1, 0.7 s | 1, 0.5 s |
| **web builds, total** | **86 units, 164.7 s** | 41, 122.5 s | **41 units, 118.0 s** |

The reviewer was right that widening the fixture costs more: 10 more units, the other workspace
crates' lib test harnesses, about +8-12 s. But that fixture build also compiles dependencies with the
workspace's features. `work_view_bin` then finds every unit fresh. Narrow, it resolved other features
and compiled 56 units again. Net, the web builds take **−47 s** against main. This is not a full landing
check: I ran no landing check after the rebase. The figure is the web lane's builds, measured
alone.

### What this meant before the end-to-end checks

The −47 s above is the web builds measured alone. The last section replaces it with
whole landing checks.

Tests after this fix: `landing-policy-test.py` (44) and `lane-gate.py --self-test` pass.

The timings in the sections above were measured before ov-1856. They apply to gates that still build
the archive.

## Landing checks on the current head (Dec 14, after the second send-back)

### Ruling

Manager, Dec 14, answering my question with the numbers below: **"land at −91 s. The bar is faster
on today's landing shape, and that's met. Skip --full-rust: the full suite runs in CI now. If head2
confirms within ~30 s, put base, head and head2 in the report and finish for review."** This replaces
the ticket's "≥2 min" item for today's landing shape, as the Dec 14 owner ruling replaced "median of 3".
So no `--full-rust` check was run. Earlier that day the manager had asked for the before and after
checks to run one at a time on a quiet machine (load was 33 against a limit of 20).

### Method

- **Same change on both sides.** One comment line appended to `crates/daemon/src/lib.rs`, committed
  on top of base `ee92d7dcd` (main with ov-1856) and on top of this branch at `c09683ce6`. The commits
  after that are report-only, so the gate code is the same. Each gate's `FARCOOLER_BASE` is the
  change's parent, so both gates see one changed file. Their plans are the same: the wire,
  doc-comments, relay, site, rust and web families, and the area is `farcooler-daemon`.
- **Run the engine's way.** `run-check.sh` starts `scripts/landing-gate` as a `systemd-run --user`
  unit, with no `CARGO_TARGET_DIR`, so each check starts from an empty `target/` and
  `crates/web/target`. `FARCOOLER_SCRATCH` is not set, and `CARGO_BUILD_JOBS` is left to the gate's
  rule, which main and this branch share (3317011e4).
- **One at a time.** Each check started only after the 1-minute load had stayed under 8 for a
  minute. It then sampled the load every 30 s.
- **Cargo's timings.** Every cargo build, check, clippy, test and `nextest run` added `--timings`.
  lane-gate puts `~/.cargo/bin` first on PATH, so the cargo that adds the flag sits in a
  symlinked copy of the pinned toolchain that `RUSTUP_TOOLCHAIN` names. `timings.py` reads the
  reports. Its output for each run is in `landing-base2.txt`, `landing-head1.txt` and
  `landing-head2.txt`.

### Time

| Run | Gate | Result | Families wall | Whole check | Rust lane end | Web lane end | Median 1-min load |
|---|---|---|---:|---:|---:|---:|---:|
| base1 | ee92d7dcd | PASS | 980 s | 1,058 s | | | (not sampled; it ran beside other builds, no timings) |
| base2 | ee92d7dcd | PASS | 979 s | 1,051 s | 1,049 s | 956 s | 20.9 |
| **head1** | this branch | **PASS** | **888 s** | **960 s** | 959 s | 887 s | 19.2 |
| **head2** | this branch | **PASS** | **820 s** | **890 s** | 889 s | 815 s | 14.0 |

**−91 s** families wall, head1 against base2 at about the same load. (base1 came in at the same
980 s.) head2 is 68 s faster again, more than the ~30 s band the manager set. It compiled exactly
the same units as head1 (below), on a quieter machine (median load 14 against 19-21). I take the
68 s as machine load, not this change, and report −91 s. The median of the two head runs, 854 s,
would be −125 s.

The Rust lane is the critical path on both sides. The change shortens it because the web job's
early `plan_view_bin` build compiles 19 units instead of 71. That build runs beside the area build
and the nextest build, so they share the machine with less work. The nextest build for
`-p farcooler-daemon` took 243 s on base2, against 169 s on head1 and 154 s on head2.

### Each crate compiled once: units per target (cargo's timings)

| Target | base2 | head1 | head2 |
|---|---:|---:|---:|
| `target/`: units compiled | 707 | 661 | 661 |
| `target/`: compiled again with the same features | **60** | **18** | **18** |
| web: `plan_view_bin` (beside the area build) | 71 units, 259 cpu-s | 19, 96 | 19, 103 |
| web: engine fixture `cargo test --lib` | 0 (`-p farcooler-daemon`, which nextest had built) | 16, 122 | 16, 93 |
| web: `work_view_bin` | 1 | 1 | 1 |
| all targets: units / compile cpu-s | 2,997 / 4,454 | 2,951 / 4,379 | 2,951 / 3,785 |

What the repeats in `target/` come from (`timings.py` keys a unit by name, version, mode, target
kind and features):

- **base2:** 58 units of `cargo build --workspace --bins` built again by `plan_view_bin`
  (`-p farcooler-client`). The narrow selection resolved other features for the crates they
  depend on. Also the 2 daemon binaries that nextest builds again under the test profile.
- **head:** 15 units built again by `plan_view_bin`. The units themselves have the same features,
  but a dependency below them doesn't. An example's build turns on dev-dependencies, which brings
  tokio `test-util`, `farcooler-store/testing` and russh `default`, and a `--bins` build has none
  of these. Also the same 2 test-profile daemon binaries, and one build script listed twice within
  one command.

So, on a landing check, every unit with the same features compiles once, except two kinds:

- the dev-dependency unification above. Removing it would need the area build to take the test
  features, which changes what ships, so it is outside this ticket.
- the test-profile rebuild of `farcoolerd` and `farcooler-lfs-filter`, which main does too.

`target/rust-lints`, `target/apple-check`, `target/web-wasm` and `crates/web/target` are the same
on both sides. They are other compiles (Clippy, Apple targets, wasm32, another workspace), as
described in "Not done" above.

### Tests

After these runs, all pass: `landing-policy-test.py` (43), `lane-gate.py --self-test` and
`landing-gate-test.py` (30). Each landing check's wire lane also ran and passed
`landing-gate-test.py`, `rust-select-test.py` and the gate's other self-tests.
