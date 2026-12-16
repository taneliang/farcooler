# ov-1879: coding_verbs_tests and fold_trees_tests on the shared fixture and clock

Base `b8f2a1ce9`, head `d27ced78f` (the last code commit).

## What changed

- Both suites seed from the template repo, run the scripted agent and reopen each lander runtime on a `TestClock`.
  `Runtime::pump` moves that clock as the CI and base waits fall asleep.
- Production reads the system clock as before. The sweep's stamps now come from `Exec::stamps`, on the same clock.
  A test with tokio's time paused now sees those stamps move with the paused time.
- The fixed sleeps and elapsed-time assertions are gone. The ENOSPC tests' git wrappers are `sh`, not Python.

What still uses real time, on purpose (`crates/daemon/src/clock.md`):

- polling for a real file or process, and timeouts around real work, each only as a hang guard;
- fake processes that live until the test kills them (`sleep 600`, the `gate-slow` adapter), and the 10 ms poll in the
  `update-wait` adapter;
- the heavy-job ticket stamp in `heavy_lock.rs`, which is compared across processes and stays on `SystemTime`.

## Test proof

**No single run reports "holds".** The parts, from two runs of the same head:

### Mutants: all caught

[Run 49751001042](https://github.com/taneliang/farcooler/actions/runs/49751001042), filter
`coding_verbs_tests:: fold_trees_tests:: coding_red_base_tests::`. `coding_red_base_tests` is there because it is the
suite that runs the red-main recheck, whose one changed line the other two never reach, on base or head.

| File | Caught | Timed out | Missed | Unviable | Holds |
|---|---|---|---|---|---|
| `crates/daemon/src/workflow_runtime/coding_verbs.rs` | 0 | 2 | 0 | 0 | yes |
| `crates/daemon/src/workflow_runtime.rs` | 5 | 4 | 0 | 1 | yes |
| `crates/daemon/src/workflow_runtime/execution.rs` | 0 | 0 | 0 | 0 | yes |
| `crates/daemon/src/workflow_runtime/service_owner.rs` | 0 | 0 | 0 | 1 | yes |
| `crates/daemon/src/workflow_runtime/coding_main_recheck.rs` | 1 | 0 | 0 | 1 | yes |

### Coverage: changed lines not lower, one unchanged line lost

[Run 49747099188](https://github.com/taneliang/farcooler/actions/runs/49747099188), filter
`coding_verbs_tests:: fold_trees_tests::`.

| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|---|---|
| `crates/daemon/src/clock.rs` | - | - | 3 | 35 | 0 |
| `crates/daemon/src/proc_table/legacy_git_writers.rs` | - | - | 53 | 52 | 1 (lines 62 on head) |
| `crates/daemon/src/workflow_runtime.rs` | 14/14 | 26/26 | 584 | 596 | 0 |
| `crates/daemon/src/workflow_runtime/coding_main_recheck.rs` | 0/1 | 0/1 | 8 | 8 | 0 |
| `crates/daemon/src/workflow_runtime/coding_verbs.rs` | 1/1 | 2/2 | 570 | 571 | 0 |
| `crates/daemon/src/workflow_runtime/coding_verbs_tests/automatic_settle.rs` | - | - | 116 | 117 | 0 |
| `crates/daemon/src/workflow_runtime/coding_verbs_tests/fold_retries.rs` | - | - | 158 | 169 | 0 |
| `crates/daemon/src/workflow_runtime/coding_verbs_tests/heavy_lock.rs` | - | - | 73 | 65 | 0 |
| `crates/daemon/src/workflow_runtime/execution.rs` | 0/1 | 0/1 | 132 | 132 | 0 |
| `crates/daemon/src/workflow_runtime/service_owner.rs` | 0/1 | 0/1 | 18 | 18 | 0 |
| `crates/daemon/src/workflow_runtime/test_waits.rs` | - | - | 0 | 8 | 0 |

344 other files have the same covered-line count and lose no line.

Lost in `crates/daemon/src/proc_table/legacy_git_writers.rs`:

- head line 62 (base 62): `_ if super::read_state(pid) == super::ProcessState::Gone => Some(false),`

### Unstable lines

Not covered on head, and covered by only some of the 3 base runs, so not counted as lost. They don't fail the verdict.

Unstable in `crates/daemon/src/proc_table/legacy_git_writers.rs`:

- head line 96 (base 96): `Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}`

Unstable in `crates/daemon/src/workflow_runtime.rs`:

- head line 779 (base 755): `stopping = true;`
- head line 780 (base 756): `main_look = None;`
- head line 781 (base 757): `scan = false;`
- head line 782 (base 758): `self.runner_interrupted.store(true, std::sync::atomic::Ordering::SeqCst);`
- head line 783 (base 759): `for job in running.iter() { job.cancel.send_replace(true); }`

- The lost line, `legacy_git_writers.rs:62`, runs only when a scanned process exits during the scan. Run 49736778886
  listed its neighbours and it as race-dependent.
- The changed lines at 0/1 in `execution.rs`, `service_owner.rs` and `coding_main_recheck.rs` were not run by these two
  suites before either.
- That run missed one mutant (`main_binding -> Ok(None)`), which run 49751001042 catches.
- Run 49751001042 has no coverage comparison: base's first coverage run failed on the flaky test below.

## Wall time

Seconds per suite, `--test-threads 4`, base and head alternating on one machine (load about 3.5).

| Suite | Base, 3 runs | Head, 3 runs | Median base → head |
|---|---|---|---|
| `coding_verbs_tests` (54) | 80.4, 89.8, 87.3 | 90.4, 84.1, 82.6 | 87.3 → 84.1 |
| `fold_trees_tests` (12) | 19.4, 19.3, 19.5 | 19.5, 19.4, 19.2 | 19.4 → 19.4 |

**The suites are no faster.** The differences are within the run-to-run spread (an earlier round on `e60307255` plus the
zombie fix read 69 to 89 s on both sides). Their time goes on real git and process work, not on the sleeps removed.
The two ENOSPC tests run alone went from 19 s and 17 s to 10 s each (commit `59ce581eb`).

## Checks

- `cargo test -p farcooler-daemon --lib -- --test-threads 4 workflow_runtime::` on `d27ced78f`: 702 passed, 43 failed
  because `farcoolerd` and `farcooler` were not built. With both built, those 43 passed.
- `cargo clippy -p farcooler-daemon --all-targets -- -D warnings`: clean.

## Follow-ups

- **Flaky test, there before this change:** `a_run_gate_restarting_in_a_named_tree_keeps_a_persons_changes` can fail
  with "process start identity query unavailable". `Owner::reap` probes the pid, then reads its start time, and the
  aborted gate can exit in between. It failed on base in run 49751001042 and on head `e60307255` in run 49732863550.
- The race-dependent line in `legacy_git_writers.rs` can fail a later proof that filters on these suites.

## After the landing gate

The gate refused `crates/daemon/src/workflow_runtime.rs` at 1,509 lines (budget 1,500). `Exec`'s clock methods
(`clock_ms`, `stamps`, `on_clock`, `drive_by`) moved unchanged to `workflow_runtime/effect_clock.rs`; the file is now
1,486 lines. The proof above was run before this move, so its line numbers for that file are the old ones. It was not
run again, as the move changes no code path. `workflow_runtime::` at 4 threads: 745 passed, 15 ignored.
