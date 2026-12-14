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
- `--shards N` (default 6) splits the mutants into N jobs, each proving both
  sides of its shard, base then head. Six mutant shards and one runner for
  coverage, then the replay, run at once, and one proof at a time (others
  queue), so a landing's CI still finds its runners on GitHub. A seventh shard
  waits for a runner and pays its own build, so more shards rarely help; a
  shard must finish within 180 minutes (about 230 mutants a shard at
  ov-1853's 47 s a mutant).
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

## Where the time goes

ov-1851's daemon proof (four files, 834 mutants across both sides, 124 tests
in the filter, five replayed fixes) ran for hours. In its first run every shard
took over 60 minutes. These were the causes, each now fixed in the workflow
(ov-1853, `reports/ov-1853.md`):

- **No cache.** GitHub lets a branch read only its own caches and main's; every
  proof is a new `proof/**` branch, so every job built all dependencies cold.
  A nightly run on main (the workflow's `schedule`) builds the workspace's tests
  and saves the dependency cache; proofs restore it and save nothing.
- **Every test target, every mutant.** A daemon mutant rebuilt the lib, both
  bins and 81 integration-test crates. Before cargo mutants starts, the shard
  lists the package's tests under your filter (`cargo nextest list`, which
  builds but runs nothing) and passes cargo mutants only the targets where the
  filter selects a test (`--cargo-arg=--lib`, `--test NAME`). A target with no
  selected test runs none under a mutant, so the same tests run. When the
  package has bins and no selected target is an integration test, the smallest
  integration test comes along: cargo builds a package's bins only for those,
  and daemon tests spawn `farcoolerd` from the target directory
  (`test/daemon_binary.rs`), so every mutant's bins are built from the mutated
  source. The shard's log says `test tool: …; test targets: …`.
- **Replay built the workspace twice per fix.** It now tests the named files'
  packages, and `FARCOOLER_BUILD_STAMP` is pinned so a `git apply` no longer
  recompiles protocol and everything after it.
- **Every test, every mutant.** Under `cargo test` a caught mutant still ran
  all 124 tests, 80 to 90 s, though in most of them the first test to finish
  had already failed. Mutants now run under nextest (CI's runner) with
  `--fail-fast`: any failure still kills, and the run stops there. nextest
  runs no doc-tests and reads only some libtest flags, so a request stays on
  `cargo test`, every target, as before, when your filter selects a doc-test
  (`cargo test --doc -- --list`), when you pass options before `--`, or when
  you pass a libtest flag after it other than `--exact`, `--skip NAME` (not
  `--skip=NAME`), `--ignored` and `--include-ignored` (`--nocapture`, `--test-threads`,
  `--show-output`, …).
- **A job per side.** Sixteen jobs ran four at a time, each paying a cold
  build; a job now proves both sides and the head's build is incremental.
  Shards are round-robin (`--sharding=round-robin`), so a run of slow mutants
  in one function is spread over the shards instead of landing in one.

A mutant now costs about 47 s on a runner, down from 150-180 s: 26 s to
build and 20-27 s to test. A one-file proof (ov-1794's `yielding.rs`, about
190 mutants) takes about half an hour. ov-1851's 834 mutants took 2 h 22 min
on the proof's seven runners (run 49272368200). The linker, codegen units,
`--jobs` per runner and coverage-skipping were measured and do not change
that (reports/ov-1853.md): the daemon's rebuild alone, 834 times, exceeds
45 minutes on seven 4-vCPU runners.

## What the table says

- **Mutants.** Killed / viable per file on each side: caught plus timed out, of
  caught, missed and timed out. Both sides run cargo-mutants 27.1.0 `--in-place`
  with nextest `--fail-fast` on the same files with the same arguments, and
  every shard's baseline must pass. A mutant missed on the head whose description base caught is listed by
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
