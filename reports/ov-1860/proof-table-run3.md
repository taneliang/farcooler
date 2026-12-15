# Test proof: ov-1860-command-runner-seam

Base `4f9cd12e2`, head `98725f16f`. `cargo test` arguments: `-- workflow_runtime:: --skip workflow_runtime::coding_native --skip workflow_runtime::build_cap::tests::a_target_in_use_with_its_lock_free_is_not_cleared`. 2 mutant shards. Run: https://github.com/taneliang/farcooler/actions/runs/49445085560

## Mutants in the changed lines

Head only, every mutant of the lines `git diff base head` touches in each file, and each must be caught; a timeout counts as caught. cargo-mutants: `--in-diff --in-place --sharding=round-robin --shard k/n`, nextest `--fail-fast`.

| File | Caught | Timed out | Missed | Unviable | Holds |
|---|---|---|---|---|---|
| `crates/daemon/src/workflow_runtime/command_runner.rs` | 4 | 0 | 0 | 1 | yes |
| `crates/daemon/src/workflow_runtime/coding_execute.rs` | 1 | 0 | 0 | 0 | yes |
| `crates/daemon/src/workflow_runtime/coding_verbs.rs` | 1 | 0 | 0 | 1 | yes |

## Coverage

`cargo llvm-cov` over the same packages and arguments. Changed lines: of the lines the diff changes in a named file, those llvm-cov measures, covered on base (the lines it removes) and on head (the lines it adds); head's share must not be lower. Lost: a covered line of base that is unchanged on head and not covered there.

| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|---|---|
| `crates/daemon/src/native_hold.rs` | - | - | 443 | 444 | 0 |
| `crates/daemon/src/proc_table.rs` | - | - | 140 | 141 | 0 |
| `crates/daemon/src/workflow_runtime/coding_execute.rs` | 2/2 | 3/3 | 878 | 879 | 0 |
| `crates/daemon/src/workflow_runtime/coding_inherited_ci.rs` | - | - | 319 | 318 | 0 |
| `crates/daemon/src/workflow_runtime/coding_verbs.rs` | 1/1 | 1/1 | 759 | 759 | 0 |
| `crates/daemon/src/workflow_runtime/command_runner.rs` | 0/0 | 129/129 | absent | 129 | 0 |
| `crates/daemon/src/workflow_runtime/execution.rs` | - | - | 376 | 368 | 8 (lines 63, 64, 65, 67, 68, 72, 75, 256 on head) |
| `crates/daemon/src/workflow_runtime/machine_limits.rs` | - | - | 72 | 74 | 0 |
| `crates/daemon/src/workflow_runtime/scripted_adapter.rs` | - | - | absent | 191 | 0 |

339 other files have the same covered-line count and lose no line.

Lost in `crates/daemon/src/workflow_runtime/execution.rs`:

- head line 63 (base 63): `let mut interval = tokio::time::interval(Duration::from_secs(5));`
- head line 64 (base 64): `interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);`
- head line 65 (base 65): `let mut shown = None;`
- head line 67 (base 67): `interval.tick().await;`
- head line 68 (base 68): `let observed = landing_check(logs).map(|step| {`
- head line 72 (base 72): `if observed != shown {`
- head line 75 (base 75): `}`
- head line 256 (base 256): `}`

## Verdict

**Does not hold, or not shown**: see the rows above marked no, lower, lost or not red, and any missing part.
