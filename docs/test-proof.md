# The test-refactor proof, on GitHub

A ticket that rewrites, moves or deletes tests owes the proof in section 6 of
[`research/test-architecture.md`](research/test-architecture.md): replay past
fixes, diff coverage file by file, and compare the mutation kill rate before
and after. **Don't run cargo mutants or cargo llvm-cov on carson.** On Dec 13
those runs held build slots for 3 and 4 hours (ov-1801, ov-1794), queued up to
43 minutes for scripts/heavy's lock per batch, and wrote 13 GB of coverage
output. Run them in `.github/workflows/test-proof.yml` (ov-1844) instead.

## Running it

From your worktree, with the work committed:

```sh
scripts/test-proof.py run -f crates/daemon/src/yielding.rs --test-args 'yielding::'
```

- `-f` names a source file whose tests the ticket rewrites. Repeat it for
  more. Name the code under test, not the test file: cargo mutants skips test
  code.
- `--test-args` is passed to `cargo test` (and `cargo llvm-cov`) on both
  sides, after `--package`. Leave it empty to run the package's whole suite.
  A filter is fine when no test outside it changed; say so in the report.
  A test name is moved after `--` (`-- yielding::`), the form cargo llvm-cov
  needs. Don't pass `--lib` for daemon tests: many spawn `farcoolerd`, a bin
  of the same package, and only a build of all its targets makes it, from the
  same mutated source as the tests.
- `--replay SHA` reverts that fix's non-test files on the head and runs the
  tests, which must go red. `--replay 'SHA gate_tests::'` gives a fix its
  own arguments.
- `--replay-patch PATH` applies a patch you wrote on the head that takes a
  fix's behaviour out, and runs the tests, which must go red. Use it for a fix
  whose commit no longer reverts: once code is rewritten after a fix, its old
  diff rarely applies (none of the 19 earlier commits to `yielding.rs` revert on
  ov-1794's head). Write the removal with `git diff > fix.patch` in your
  worktree, then reset. `'PATH args…'` gives it its own arguments. The patches
  ride in the pushed commit; keep them in your report folder.
  There is no partial-revert fallback: reverting only the hunks that still
  apply is a different change, whose green proves nothing.
- `--shards N` (default 8) splits each side's mutants into N jobs. Raise it
  for a file with hundreds of mutants: a shard must finish within 340 minutes.
  At most four mutant shards, two coverage jobs and the replay run at once,
  and one proof at a time (others queue), so a landing's CI still finds its
  runners on GitHub; the rest start as shards finish.
- `--base` defaults to the merge base with `origin/main`, `--head` to `HEAD`.

The command pushes one commit to `proof/<branch>-<hash>`, waits for the run
(polling once a minute; nothing builds here), prints the table, saves
`table.md` and `table.json`, and deletes the branch. It exits 0 when the proof
holds, 3 when it doesn't, and 1 when the run produced no table. `--no-wait`
prints the run's link and leaves the branch for you to delete. The pushed
commit carries this checkout's workflow, so it works for a branch cut before
the workflow landed: run the script from a checkout of main.

By hand: run the **Test proof** workflow from the Actions tab with a pushed
branch, the files and the test arguments.

## What the table says

- **Mutants.** Killed / viable per file on each side: caught plus timed out, of
  caught, missed and timed out. Both sides run cargo-mutants 27.1.0 `--in-place`
  on the same files with the same arguments, and every shard's baseline must
  pass. A mutant missed on the head whose description base caught is listed by
  name: it blocks the ticket even if the rate held.
- **Coverage.** Covered lines per file on each side, for every package that
  holds a named file, and the lines lost: a covered line of base that is
  unchanged on the head (matched by diff) and not covered there. Files with no
  change are counted, not listed.
- **Fix replay.** Each fix: reverted or patched out, then red, green, or why
  it couldn't run. A fix that doesn't revert is not shown, so the verdict fails.
- **Verdict.** Holds only if every part ran. A shard or package with no result
  makes the table say INCOMPLETE.

Paste the table into the ticket's report.
