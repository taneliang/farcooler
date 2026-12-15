# Test proof: ov-1865-rerun-of-ov-1860

Base `4f9cd12e2`, head `aafbae7ab`. `cargo test` arguments: `-- workflow_runtime:: --skip workflow_runtime::coding_native --skip workflow_runtime::build_cap::tests::a_target_in_use_with_its_lock_free_is_not_cleared`. 2 mutant shards. Run: https://github.com/taneliang/farcooler/actions/runs/49460995372

## Mutants in the changed lines

Head only, every mutant of the lines `git diff base head` touches in each file, and each must be caught; a timeout counts as caught. cargo-mutants: `--in-diff --in-place --sharding=round-robin --shard k/n`, nextest `--fail-fast`.

| File | Caught | Timed out | Missed | Unviable | Holds |
|---|---|---|---|---|---|
| `crates/daemon/src/workflow_runtime/command_runner.rs` | 4 | 0 | 0 | 1 | yes |
| `crates/daemon/src/workflow_runtime/coding_execute.rs` | 1 | 0 | 0 | 0 | yes |
| `crates/daemon/src/workflow_runtime/coding_verbs.rs` | 1 | 0 | 0 | 1 | yes |
| `crates/daemon/src/workflow_runtime/execution.rs` | 0 | 0 | 0 | 0 | yes |

## Coverage

`cargo llvm-cov` over the same packages and arguments. Changed lines: of the lines the diff changes in a named file, those llvm-cov measures, covered on base (the lines it removes) and on head (the lines it adds); head's share must not be lower. Base's tests run 3 times and head's once; base's counts here are its first run's. Lost: a line all 3 base runs cover, unchanged on head and not covered there. A line only some base runs cover is unstable: listed below, and it doesn't fail the verdict.

| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|---|---|
| `crates/daemon/src/effect_runner.rs` | - | - | 223 | 220 | 2 (lines 21, 22 on head) |
| `crates/daemon/src/engine_stuck.rs` | - | - | 188 | 191 | 0 |
| `crates/daemon/src/native_hold.rs` | - | - | 446 | 444 | 0 |
| `crates/daemon/src/proc_table.rs` | - | - | 140 | 140 | 0 |
| `crates/daemon/src/proc_table/legacy_git_writers.rs` | - | - | 54 | 55 | 0 |
| `crates/daemon/src/watch/plan_layer.rs` | - | - | 15 | 35 | 0 |
| `crates/daemon/src/watch/plan_revision.rs` | - | - | 114 | 116 | 0 |
| `crates/daemon/src/workflow_runtime.rs` | - | - | 811 | 813 | 0 |
| `crates/daemon/src/workflow_runtime/coding_execute.rs` | 2/2 | 3/3 | 878 | 879 | 0 |
| `crates/daemon/src/workflow_runtime/coding_inherited_ci.rs` | - | - | 319 | 318 | 0 |
| `crates/daemon/src/workflow_runtime/coding_verbs.rs` | 1/1 | 1/1 | 761 | 761 | 0 |
| `crates/daemon/src/workflow_runtime/coding_verbs_tests/automatic_settle.rs` | - | - | 116 | 115 | 1 (lines 125 on head) |
| `crates/daemon/src/workflow_runtime/coding_verbs_tests/heavy_lock.rs` | - | - | 73 | 71 | 0 |
| `crates/daemon/src/workflow_runtime/command_runner.rs` | 0/0 | 130/130 | absent | 130 | 0 |
| `crates/daemon/src/workflow_runtime/execution.rs` | 0/0 | 43/43 | 375 | 424 | 0 |
| `crates/daemon/src/workflow_runtime/machine_limits.rs` | - | - | 72 | 74 | 0 |
| `crates/daemon/src/workflow_runtime/scripted_adapter.rs` | - | - | absent | 191 | 0 |
| `crates/daemon/src/yielding.rs` | - | - | 211 | 211 | 0 |
| `crates/daemon/src/yielding/heavy_queue.rs` | - | - | 99 | 99 | 0 |

329 other files have the same covered-line count and lose no line.

Lost in `crates/daemon/src/effect_runner.rs`:

- head line 21 (base 21): `let error = std::io::Error::last_os_error();`
- head line 22 (base 22): `if error.raw_os_error() != Some(libc::ESRCH) { return Err(error); }`

Lost in `crates/daemon/src/workflow_runtime/coding_verbs_tests/automatic_settle.rs`:

- head line 125 (base 125): `tokio::time::sleep(Duration::from_millis(10)).await;`

### Unstable lines

Not covered on head, and covered by only some of the 3 base runs, so not counted as lost. They don't fail the verdict.

Unstable in `crates/daemon/src/effect_runner.rs`:

- head line 220 (base 220): `Err(error) if error.raw_os_error() == Some(libc::ESRCH) => {}`

Unstable in `crates/daemon/src/native_hold.rs`:

- head line 664 (base 664): `std::thread::sleep(Duration::from_millis(10));`
- head line 666 (base 666): `if look % LOOKS_PER_STOP == 0 && look < 100 {`
- head line 669 (base 669): `}`

Unstable in `crates/daemon/src/proc_table.rs`:

- head line 111 (base 111): `'Z' | 'X' => ProcessState::Gone,`
- head line 389 (base 389): `.any(|value| canonical(Path::new(std::ffi::OsStr::from_bytes(value))).starts_with(&dir))`

Unstable in `crates/daemon/src/workflow_runtime/coding_verbs_tests/heavy_lock.rs`:

- head line 55 (base 55): `assert!(tokio::time::Instant::now() < deadline);`
- head line 56 (base 56): `tokio::time::sleep(Duration::from_millis(10)).await;`

Unstable in `crates/daemon/src/yielding.rs`:

- head line 340 (base 340): `if self.0.clock.now() >= deadline {`
- head line 342 (base 342): `}`
- head line 343 (base 343): `self.0.clock.sleep(RETRY).await;`

Unstable in `crates/daemon/src/yielding/heavy_queue.rs`:

- head line 79 (base 79): `return Err(io::Error::last_os_error());`

### Corrupt profiles

Skipped when merging (`--failure-mode all`). Each loses one process's counts, so a line only that process ran reads as not covered in that run.

- base run 1 (`farcooler-daemon`): `src-121186-17756264646755960638_0.profraw`: invalid instrumentation profile data (file header is corrupt)
- base run 3 (`farcooler-daemon`): `src-379892-17756264646755960638_0.profraw`: invalid instrumentation profile data (file header is corrupt)
- base run 3 (`farcooler-daemon`): `src-379865-17756264646755960638_0.profraw`: invalid instrumentation profile data (file header is corrupt)
- head run 1 (`farcooler-daemon`): `src-511019-17756001874220631870_0.profraw`: invalid instrumentation profile data (file header is corrupt)

## Verdict

**Does not hold, or not shown**: see the rows above marked no, lower, lost or not red, and any missing part.
