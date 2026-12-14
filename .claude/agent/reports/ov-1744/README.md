# ov-1744: one compile for the binaries and the tests

State on Dec 14, branch head after the merge of main at 276f39547 (with ov-1850).
This replaces the Dec 8 report.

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

### What this means for the acceptance items

- **"Each crate compiled once"**: holds for gates that build the archive (check 4 above). In a landing
  check, the web builds now reuse the area's build except for the fixture's lib test harnesses.
- **"≥2 min off the gate"**: met only on the archive-plus-walks shape (−259 s), which landing checks no
  longer run. On today's landing check, this ticket saves about 47 s of web builds, and only when the
  area has a crate. That is below 2 minutes, and no landing check has measured it end to end.
- **CI's archive time**: this ticket changes only the local gate, so CI's archive job is unchanged.

Tests after this fix: `landing-policy-test.py` (44) and `lane-gate.py --self-test` pass.

The timings in the sections above were measured before ov-1856. They apply to gates that still build
the archive.
