# ov-1883: build cleanup and large-board tests on the shared fixture

Base `b301131c1`, head `bafc2fca1` (the last code commit). Item 8 of `docs/research/test-architecture.md` section 7.

## What changed

- **One fixture for large boards.** `farcooler_store::testing::seed_board` writes a board's cards, notes, line rows,
  themes and landings in one transaction. `rpc_task_summaries`, `task_ops`, `plan_layer` (`seed_landing_groups`) and
  cli `plan_large_board` use it. Their three nextest slow-timeout overrides are gone.
- **Build cleanup on the test clock.** The sweep's cleanup deadlines read `Exec::clock` (the system clock in
  production). `build_cleanup_tests` put every runtime on a `TestClock`; the scheduled-retry tests advance it instead
  of sleeping, and the startup test asserts each retry's exact delay.
- One test outside the named modules changed, `fold_trees_tests::a_cancelled_group_keeps_its_output_until_the_running_effect_settles`:
  it waits for a cleanup retry, so it now advances the clock while it waits.

Still on real time, because they measure the host: `pane_echo_stays_under_100ms_during_cleanup`, the Android output's
change-time wait, and the open-file probe pacing (`OpenFileChecks`), whose own tests pause tokio's time.

No test was deleted or moved, so there is no fix replay to do.

## Wall time

Seconds, `--test-threads 4`, three runs each on one machine (load 3 to 16). Head here is `d98923dd2`, before
`bafc2fca1` added one short cleanup test.

| Tests | Base, 3 runs | Head, 3 runs | Median base → head |
|---|---|---|---|
| Large boards (6) | 173.8, 181.8, 140.5 | 6.8, 6.9, 6.7 | 173.8 → 6.8 |
| `build_cleanup_tests` (42, then 43) | 23.8, 32.3, 34.2 | 22.6, 22.3, 22.7 | 32.3 → 22.6 |

The `build_cleanup_tests` base runs vary with load more than the head runs differ from the fastest of them: their time
goes on real git work, so the clock is not a speed-up there.

## Checks

- `cargo nextest run -p farcooler-daemon -p farcooler-store -p farcooler-cli --test-threads 4`, before the
  `fold_trees_tests` fix: 5,804 of 5,816 passed. The 12 failures were that test (fixed, then passed alone); 8 cli hook
  tests, which pass with the agent session's `FARCOOLER_*` and `CLAUDE*` variables unset; and 3 caller-identity tests
  (`outside_the_runner_an_agent_is_still_an_agent`, `a_caller_detached_under_a_claude_neither_removes_nor_assigns`,
  `a_person_takes_a_real_runner_from_prepare_to_ordinary_service`), which fail the same way on `b301131c1` when run
  from an agent session.
- `cargo clippy -p farcooler-daemon -p farcooler-store -p farcooler-cli --all-targets -- -D warnings`: clean.
- On `bafc2fca1`, which the full run above predates: the 70 `build_cleanup`, `fold_trees_tests` and `plan_revision`
  tests passed, and daemon clippy was clean.
- `scripts/file-size-budget.py`, `scripts/daemon-layers.py`, `scripts/copy-lint.py`: ok.

## Test proof

**Holds** on `bafc2fca1`: [run 49805230489](https://github.com/taneliang/farcooler/actions/runs/49805230489).
Every mutant in the changed lines is caught (16 caught, 3 timed out, 7 unviable, none missed), changed-line coverage
is not lower, and no covered line is lost.

The first proof, on `d98923dd2` ([run 49798625298](https://github.com/taneliang/farcooler/actions/runs/49798625298)),
did not hold: one mutant survived in `Runtime::run`'s message drain, and `plan_revision.rs` lost the history-cap line
that only the old `task_ops` seeding had reached. `bafc2fca1` fixes both.

### Mutants in the changed lines

Head only, every mutant of the lines `git diff base head` touches in each file, and each must be caught; a timeout counts as caught. cargo-mutants: `--in-diff --in-place --sharding=round-robin --shard k/n`, nextest `--fail-fast`.

| File | Caught | Timed out | Missed | Unviable | Holds |
|---|---|---|---|---|---|
| `crates/daemon/src/workflow_runtime.rs` | 9 | 2 | 0 | 0 | yes |
| `crates/daemon/src/workflow_runtime/build_cleanup.rs` | 3 | 1 | 0 | 5 | yes |
| `crates/daemon/src/workflow_runtime/effect_clock.rs` | 4 | 0 | 0 | 2 | yes |
| `crates/daemon/src/rpc_task_summaries.rs` | 0 | 0 | 0 | 0 | yes |
| `crates/daemon/src/task_ops.rs` | 0 | 0 | 0 | 0 | yes |
| `crates/daemon/src/watch/plan_layer.rs` | 0 | 0 | 0 | 0 | yes |
| `crates/cli/src/plan.rs` | 0 | 0 | 0 | 0 | yes |

### Coverage

`cargo llvm-cov` over the same packages and arguments. Changed lines: of the lines the diff changes in a named file, those llvm-cov measures, covered on base (the lines it removes) and on head (the lines it adds); head's share must not be lower. Base's tests run 3 times and head's once; base's counts here are its first run's. Lost: a line all 3 base runs cover, unchanged on head and not covered there. A line only some base runs cover is unstable: listed below, and it doesn't fail the verdict.

| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|---|---|
| `crates/cli/src/plan.rs` | 0/0 | 0/0 | 312 | 312 | 0 |
| `crates/daemon/src/clock.rs` | - | - | 25 | 37 | 0 |
| `crates/daemon/src/rpc_task_summaries.rs` | 0/0 | 0/0 | 80 | 80 | 0 |
| `crates/daemon/src/task_ops.rs` | 14/14 | 13/13 | 611 | 610 | 0 |
| `crates/daemon/src/watch/plan_layer.rs` | 0/0 | 0/0 | 43 | 43 | 0 |
| `crates/daemon/src/watch/plan_revision.rs` | - | - | 235 | 247 | 0 |
| `crates/daemon/src/workflow_runtime.rs` | 6/14 | 11/14 | 266 | 270 | 0 |
| `crates/daemon/src/workflow_runtime/build_cleanup.rs` | 8/10 | 8/10 | 583 | 583 | 0 |
| `crates/daemon/src/workflow_runtime/effect_clock.rs` | 0/0 | 2/2 | 13 | 18 | 0 |

434 other files have the same covered-line count and lose no line.

### Unstable lines

Not covered on head, and covered by only some of the 3 base runs, so not counted as lost. They don't fail the verdict.

Unstable in `crates/daemon/src/workflow_runtime.rs`:

- head line 726 (base 725): `Some(time) => tokio::time::sleep(Duration::from_millis(`
- head line 727 (base 726): `time.saturating_sub(now()).max(0) as u64)).await,`

### Verdict

**Holds**: every mutant in the changed lines is caught, changed-line coverage is not lower, no covered line is lost.
