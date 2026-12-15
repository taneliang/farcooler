# Test proof: ov-1860-command-runner-seam

Base `4f9cd12e2`, head `aafbae7ab`. `cargo test` arguments: `-- workflow_runtime:: --skip workflow_runtime::coding_native --skip workflow_runtime::build_cap::tests::a_target_in_use_with_its_lock_free_is_not_cleared`. 2 mutant shards. Run: https://github.com/taneliang/farcooler/actions/runs/49455969296

## Mutants in the changed lines

Head only, every mutant of the lines `git diff base head` touches in each file, and each must be caught; a timeout counts as caught. cargo-mutants: `--in-diff --in-place --sharding=round-robin --shard k/n`, nextest `--fail-fast`.

| File | Caught | Timed out | Missed | Unviable | Holds |
|---|---|---|---|---|---|
| `crates/daemon/src/workflow_runtime/command_runner.rs` | 4 | 0 | 0 | 1 | yes |
| `crates/daemon/src/workflow_runtime/coding_execute.rs` | 1 | 0 | 0 | 0 | yes |
| `crates/daemon/src/workflow_runtime/coding_verbs.rs` | 1 | 0 | 0 | 1 | yes |
| `crates/daemon/src/workflow_runtime/execution.rs` | 0 | 0 | 0 | 0 | yes |

## Coverage

`cargo llvm-cov` over the same packages and arguments. Changed lines: of the lines the diff changes in a named file, those llvm-cov measures, covered on base (the lines it removes) and on head (the lines it adds); head's share must not be lower. Lost: a covered line of base that is unchanged on head and not covered there.

| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|---|---|
| `crates/daemon/src/engine_stuck.rs` | - | - | 188 | 191 | 0 |
| `crates/daemon/src/proc_table.rs` | - | - | 141 | 140 | 1 (lines 111 on head) |
| `crates/daemon/src/proc_table/legacy_git_writers.rs` | - | - | 54 | 55 | 0 |
| `crates/daemon/src/workflow_runtime/coding_execute.rs` | 2/2 | 3/3 | 878 | 879 | 0 |
| `crates/daemon/src/workflow_runtime/coding_inherited_ci.rs` | - | - | 319 | 318 | 0 |
| `crates/daemon/src/workflow_runtime/coding_verbs.rs` | 1/1 | 1/1 | 761 | 761 | 0 |
| `crates/daemon/src/workflow_runtime/command_runner.rs` | 0/0 | 130/130 | absent | 130 | 0 |
| `crates/daemon/src/workflow_runtime/execution.rs` | 0/0 | 43/43 | 376 | 424 | 0 |
| `crates/daemon/src/workflow_runtime/machine_limits.rs` | - | - | 72 | 74 | 0 |
| `crates/daemon/src/workflow_runtime/scripted_adapter.rs` | - | - | absent | 191 | 0 |
| `crates/daemon/src/yielding.rs` | - | - | 214 | 211 | 3 (lines 340, 342, 343 on head) |
| `crates/daemon/src/yielding/heavy_queue.rs` | - | - | 100 | 99 | 1 (lines 79 on head) |

336 other files have the same covered-line count and lose no line.

Lost in `crates/daemon/src/proc_table.rs`:

- head line 111 (base 111): `'Z' | 'X' => ProcessState::Gone,`

Lost in `crates/daemon/src/yielding.rs`:

- head line 340 (base 340): `if self.0.clock.now() >= deadline {`
- head line 342 (base 342): `}`
- head line 343 (base 343): `self.0.clock.sleep(RETRY).await;`

Lost in `crates/daemon/src/yielding/heavy_queue.rs`:

- head line 79 (base 79): `return Err(io::Error::last_os_error());`

## Verdict

**Does not hold, or not shown**: see the rows above marked no, lower, lost or not red, and any missing part.
