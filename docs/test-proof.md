# The test-refactor proof, on GitHub

A ticket that rewrites, moves or deletes tests owes the proof in section 6 of
[`research/test-architecture.md`](research/test-architecture.md): replay past
fixes, diff coverage file by file, and catch every mutant in the lines the
change touches. **Don't run cargo mutants or cargo llvm-cov on carson.** On Dec 13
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
  code. Only the lines your change touches in these files are mutated
  (`git diff base head`), so name each source file the change edits; a file
  it doesn't edit adds no mutant, only its coverage.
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
- `--shards N` (default 2) splits the head's mutants into N jobs. Two mutant
  shards run at once, beside one runner that does coverage and then the replay,
  so a proof is three runners wide. A third shard waits and pays its own build,
  so more shards rarely help; a shard must finish within 90 minutes, about 100
  mutants after its 8-11 minute baseline at ov-1853's 47 s a mutant. A change
  with more than about 200 mutants in its changed lines won't fit: split it.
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

## The queue

Two proofs run at once (ov-1864). Both, and one queued run, are seven jobs,
which leaves a landing's CI its 12 of GitHub's 20. A third proof waits in the
workflow's **Queue** job until one of the two ends, and `run` says how long it
has waited. Only one Queue job runs at a time; the runs behind it wait for it
without holding a runner, in the order they were pushed.

A new proof of a ticket (the `ov-N` in the label) cancels that ticket's older
one, running or queued, and goes to the back. So don't prove one ticket twice
at once. A dispatch's ticket is its head input, so it replaces only another
dispatch of that head.

Don't use **Re-run failed jobs** on a proof: it skips the Queue job. Push the
proof again, or re-run all jobs. A branch cut before the queue still carries
the old workflow if you run its own copy of the script; run main's.

Coverage then replay run on one runner, and coverage runs the tests four times,
base three and head once. With a 5.4-minute filter (638 daemon tests) coverage
took 33 minutes, about 11 of them base's second and third runs, and the proof,
with no `--replay`, 35 (run 49460995372). A smaller filter costs less; a
replay adds its own time after.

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
  build. Mutants now run on head alone, and the coverage job proves both
  sides, so the head's build is incremental.
  Shards are round-robin (`--sharding=round-robin`), so a run of slow mutants
  in one function is spread over the shards instead of landing in one.

- **Every mutant of whole files, on both sides.** A mutant now costs about
  47 s on a runner, down from 150-180 s: 26 s to build and 20-27 s to test.
  ov-1851's 834 mutants (four files, both sides) still took 2 h 22 min on
  seven runners (run 49272368200), and the daemon's rebuild alone, 834 times,
  exceeds 45 minutes on seven 4-vCPU runners; the linker, codegen units,
  `--jobs` per runner and coverage-skipping don't change that
  (reports/ov-1853.md). The owner set the bar to the changed lines on head
  (Dec 14): 40 mutants for the same change, and the whole proof took
  21 min 43 s (run 49338533034).

## What the table says

- **Mutants.** The head's mutants in the lines `git diff base head` touches in
  each named file (cargo-mutants 27.1.0 `--in-diff --in-place`, nextest
  `--fail-fast`): caught, timed out, missed and unviable. Every viable one
  must be caught; a timeout counts as caught. Each missed mutant is listed by
  name and blocks the ticket. Every shard's baseline must pass. The base's
  mutants don't run: the owner dropped the whole-file kill-rate comparison
  (ov-1853).
- **Coverage.** For each named file, the changed lines llvm-cov measures and
  how many are covered: on base the lines the change removes, on head the
  lines it adds. The head's share must not be lower. Then covered lines per
  file on each side, for every package that holds a named file, and the lines
  lost and unstable (below). Files with no change and neither are counted,
  not listed.
- **Fix replay.** Each fix: reverted or patched out, then red, green, or why
  it couldn't run. A fix that doesn't revert is not shown, so the verdict fails.
- **Verdict.** Holds only if every part ran. A shard or package with no result
  makes the table say INCOMPLETE.

Paste the table into the ticket's report.

## How lost lines are judged

Base's tests run three times on one build and head's once (ov-1865). Every
package's coverage is reported run by run, and each line of base that is
unchanged on head (matched by diff) and not covered there is one of two
things:

- **Lost**: all three base runs cover it. It fails the verdict.
- **Unstable**: only one or two base runs cover it. The table lists it under
  *Unstable lines* and it doesn't fail the verdict.

Run 49455969296 is why: it failed on five lines of `proc_table.rs`,
`yielding.rs` and `yielding/heavy_queue.rs`, files its change didn't touch,
which base covered in one run of three. They are reached only by timing (a
process read as a zombie, a lock found busy).

Three runs tell these apart, but not for certain. A line base covers one run
in three is still counted as lost when all three happen to cover it (about 1
in 27) and head's run misses it. A line base nearly always covers can be
lost because head's one run missed it. If a lost line's file is one the
change doesn't touch, read the line, and prove again before you write a test
for it.

The other numbers are unchanged: the changed lines' bar and the covered-line
counts compare head's run with base's first. Every run must pass its tests,
base's second and third too, or the table says INCOMPLETE.

**Corrupt profiles.** A test that kills a process group can kill an
instrumented child while it writes its `.profraw`. The merge skips such a
file (`--failure-mode all`) instead of merging nothing, and the table names it
under *Corrupt profiles*, with its side and run. It loses one process's
counts, so a line only that process ran reads as not covered in that run: on
base that makes the line unstable, on head it can make it lost.
