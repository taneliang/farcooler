# ov-1744: one compile for the binaries and the tests

## State on Dec 8, third round (supersedes the sections below)

**Not finished. Do not land on this evidence.** Gate series in progress.

### Why gate after-2 of the second round failed

59 tests failed the first run; 56 passed on rerun and 3 failed twice.

- The 3 (`people::...a_caller_detached_under_a_claude...`,
  `seat_tests::outside_the_runner_an_agent_is_still_an_agent`,
  `a_cutover_survives_every_crash::a_person_takes_a_real_runner...`) come from
  where the benchmark ran, not from this change. They walk the caller's process
  ancestors, and a builder's gate has a Claude pane with a terminal above it.
  Checked with one build: all 3 fail under the pane and pass under
  `bwrap --unshare-pid`. The benchmark now runs the gate that way.
- Most of the 56 hung or timed out in one block starting 10:23:46. Another
  landing gate on carson started at 10:23:49, and two more ran during after-2
  (10:17-10:46, 10:31-10:58, from their `*-timings.jsonl`). So after-2 was not
  a quiet run. Whether the lints beside the tests added to it cannot be told
  from that run.

### `work_view_bin` took 92 s in after-2

It did not compile: cargo finished in 1.42 s. The rest of the step is the two
browser checks it runs (`work-check.mjs`, `board-check.mjs`).

## Second round

**Not finished. Do not land on this evidence.** The run hit its usage limit.

Done:
- Lints build in `target/` after the archive build; the web job's engine fixture
  and `work_view_bin` builds reuse it; 6 build jobs on a 12-thread host.
- Manager's ruling on the ticket: 6 jobs yes (not more); Clippy in `target/` yes
  only if before/after gate timings show a net gain and the disk floor holds.

Cargo timings, carson, one target, cold:

| Step | Codegen units already compiled by the archive, before | after |
|---|---|---|
| Clippy + check | 134 | 1 (`farcooler-protocol` build script under Clippy) |
| Web engine fixture | 18 (81 s wall) | 0 (under 1 s) |
| Web `work_view_bin` | 50 (48 s wall) | 0 (under 1 s) |

The "after" figures for the web builds come from `--lib --no-run` and
`--example work_view_bin`. In gate after-2 the `work_view_bin` step still took
92 s; whether it compiled or was paused or locked out is **not checked**.

Left:
- No green full gate yet, and no "before" gate: neither median exists.
  after-1 failed (a race in the new code, since fixed, and a relay test,
  `pulse-turns`, "Network connection lost"). after-2 exited 1 after 2924 s,
  much of it apparently paused for other landing gates. The failed step was the
  full Rust test run (2282 s, 7863 tests, 56 flaky that passed on rerun). Which
  tests failed, and whether the lints running beside them contributed, is
  **not diagnosed** (`logs/after-2/rust-44322865.log`).
- Run 3 green gates a side on a quiet host and discard paused runs.
- Check the `rustc` logs for compiles across a whole gate.
- Benchmark kit: `~/.cache/fc-tmp/b1744/` (`series.sh`, `gate.sh`, logs).
  Its worktrees were under the session scratchpad and may need recreating
  (`git worktree prune`). Delete the folder when done.

## First round

## Result

| Acceptance item | State |
|---|---|
| A full Rust landing gate compiles each crate once, shown by cargo timings | Partly. True of the gate's `target/`. Not true of the lint target |
| Full gate time on carson drops by at least 2 min, median of 3 | Not met. Expected saving is about 25 s; three full gates were not run |

ov-1724 (landed Dec 7) had already made one build produce both the runtime
binaries and the tests, locally and in CI's archive job. What was left in the
gate's `target/` was the doc test step: it lacked the archive step's
`CARGO_PROFILE_{DEV,TEST}_STRIP=symbols` (from ov-1725), so it built every
workspace crate a second time.

## Cargo timings

carson, same tree, dependencies warm, workspace crates removed before each run,
`CARGO_BUILD_JOBS=4`.

| Step | Units before | Units after | Seconds before | Seconds after |
|---|---|---|---|---|
| Archive build | 216 | 216 | 186 | 137 |
| Doc tests | 19 (18 compiles, 1 build script run) | 0 | 35 | 9 |

The archive command is the same in both runs, so its 49 s difference is host
load, not this change. In recorded landing gates the doc test step took 5 s in
earlier runs and 26-28 s in the latest ones.

## Where the time is

Medians of the six recorded full gates after ov-1724: whole gate 1064 s,
archive build 390 s, test run 520 s. The lints finish inside the archive build.

## What is left

- Clippy and `cargo check --workspace --bins` build in `target/rust-lints`
  (ov-1656), so build scripts and proc macros are built there again. A run to
  measure that cost was stopped before it finished. Sharing `target/` would make
  the lints wait for the archive build and then run beside the timed tests.
- Untested lead for the 2 minutes: the archive build ran with
  `CARGO_BUILD_JOBS=4` on a 12-core host (the machine default). A cold build
  took 447 s for 1621 summed unit seconds, so more jobs in the landing gate
  may shorten it. That changes machine limits, so it is not done here.

## Tests

Passed: `lane-gate.py --self-test`, `landing-policy-test.py`,
`landing-gate-test.py`, `gate-evidence-test.py`, `rust-select-test.py`,
`lane-gate-lifetime-test.py`. The last one failed twice first; the run whose log
was read showed `Disk quota exceeded` on `/tmp`.
