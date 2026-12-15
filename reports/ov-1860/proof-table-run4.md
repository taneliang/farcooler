# Test proof: ov-1860-command-runner-seam

Base `4f9cd12e2`, head `0f4006418`. `cargo test` arguments: `-- workflow_runtime:: --skip workflow_runtime::coding_native --skip workflow_runtime::build_cap::tests::a_target_in_use_with_its_lock_free_is_not_cleared`. 2 mutant shards. Run: https://github.com/taneliang/farcooler/actions/runs/49452267261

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
| `crates/daemon/src/workflow_runtime/coding_execute.rs` | 2/2 | 3/3 | 878 | 879 | 0 |
| `crates/daemon/src/workflow_runtime/coding_inherited_ci.rs` | - | - | 319 | 318 | 0 |
| `crates/daemon/src/workflow_runtime/coding_verbs.rs` | 1/1 | 1/1 | 761 | 759 | 2 (lines 781, 782 on head) |
| `crates/daemon/src/workflow_runtime/coding_verbs_tests/heavy_lock.rs` | - | - | 71 | 73 | 0 |
| `crates/daemon/src/workflow_runtime/command_runner.rs` | 0/0 | 130/130 | absent | 130 | 0 |
| `crates/daemon/src/workflow_runtime/execution.rs` | 0/0 | 43/43 | 375 | 424 | 0 |
| `crates/daemon/src/workflow_runtime/machine_limits.rs` | - | - | 72 | 74 | 0 |
| `crates/daemon/src/workflow_runtime/scripted_adapter.rs` | - | - | absent | 191 | 0 |

339 other files have the same covered-line count and lose no line.

Lost in `crates/daemon/src/workflow_runtime/coding_verbs.rs`:

- head line 781 (base 781): `Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::AlreadyExists`
- head line 782 (base 782): `&& self.bytes(&self.fold_index(binding, &folded))? == index => {}`

## Verdict

**Does not hold, or not shown**: see the rows above marked no, lower, lost or not red, and any missing part.
