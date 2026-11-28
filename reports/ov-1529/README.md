# ov-1529: no test leaves a temp folder behind

The landing tests leave folders behind because git runs maintenance in the
background. The fix and the report that names the test are committed in
`d1f559f6d`. **The 50 shard runs weren't done.**

| Acceptance line | State |
| --- | --- |
| 1. Leaking tests named, with how they were found, and fixed | Done for the three tests seen leaking |
| 2. The leak check names the test, shown by planting a leftover | Done |
| 3. 50 runs of the macOS shard leave nothing | **Not done: 0 full-shard runs after the fix** |

The orchestrator asked on this ticket for no more whole-suite loops, so line 3
is still open.

## Which tests left folders

All three are in `workflow_runtime::landing_templates_tests`:

| Test | What the folder still held |
| --- | --- |
| `a_ticket_whose_paths_earn_push_lands_without_a_person` | parts of `private-remote.git` (the listing stopped at 12 entries) |
| `a_failing_command_gate_keeps_the_batch_from_ever_pushing` | `private-remote.git/objects/maintenance.lock` and other parts of the repository |
| `staggered_ready_tickets_join_one_waiter_while_an_active_landing_keeps_its_pin` | an empty `private-remote.git/objects/` and other parts of the repository |

**How they were found.** Each Rust test now gets its own TMPDIR. I repeated the
143 `farcooler-daemon` tests matching
`workflow_runtime::(landing|coding_verbs|coding_remote|coding_pr|group)` under
`test-leak-check.py`, with 12 test threads. Before the fix, the first such loop
left one folder on its first iteration. A second loop left two on its fifth. So
two of six iterations leaked. One earlier run of the whole shard left nothing
(1884 tests, load average about 50).

**The two reported failures.** CI run 46099736693 (`.tmpFm8MJh`) and ov-1508's
`.tmp3LfIjw` can't be tied to a test. Only the names were printed, and the
folders were deleted. These tests are in the macOS shard, so they're the likely
source, but that's an inference.

## Cause

Git runs `git maintenance run --auto --detach` after a commit, a fetch or a
received push. A `GIT_TRACE2_EVENT` trace showed it starting in the fixtures'
working repository, their bare remotes and the runner's `landing.git`.

Two leftovers show a removal that stopped at `objects/`: what was under it was
gone, but the directory, or a new lock file in it, remained. `TempDir` ignores
a failed removal. My conclusion is that background maintenance made the lock
while the folder was being removed.

I didn't capture the git process doing it. In 60 pushes outside the test suite,
the lock was never there after `git push` returned. I also can't explain from
git's side why one lock was still there when the check reported it.

## Fix

- **Fixture repositories:** `no_background_git` sets `maintenance.auto=false`,
  `gc.auto=0` and `receive.autogc=false`. It covers the working repository and
  the bare remotes in the landing, pull request, gate, security and
  `coding_landing` fixtures. Test clones get `maintenance.auto=false`. It has
  to be repository config, because git drops `GIT_CONFIG_COUNT` for the
  receiving side of a local push.
- **The runner's fetch from a network remote:** `landing_environment` pins
  `maintenance.auto=false` in unit test builds only (`#[cfg(test)]`). The pin
  isn't in the repository because the runner refuses a changed `landing.git`
  config. Product behavior doesn't change.

With no concurrent writer, the existing `TempDir` drop removes the folder when
a test returns or panics. A killed test process runs no drop. That's unchanged.

Integration tests under `crates/daemon/tests` that make their own bare remotes
weren't changed. I didn't see any of them leak, and the `cfg(test)` pin doesn't
apply to them.

## The leak check names the test

**ov-1519 didn't do this.** Its two commits (`3a1c325f4` and `667302486`) don't
touch `test-leak-check.py`, and the CI log shows only the bare name.

Cargo and nextest now start each test binary through a small target runner,
which gives it a TMPDIR of its own. Under `cargo test`, the report names the
binary instead of the test. If the caller already set a runner, it's kept and
nothing is named. The ignore list is unchanged.

I planted a leftover in a temporary `farcooler-core` test, ran it with a test
that cleans up, then removed both:

```
        PASS [   0.014s] (1/2) farcooler-core ov1529_planted::plants_a_leftover
        PASS [   0.016s] (2/2) farcooler-core ov1529_planted::cleans_up
test-leak-check: the run left 1 temp entries in TMPDIR:
  .tmpPLANT1  made by test farcooler-core ov1529_planted::plants_a_leftover
    holds: planted-inside
test-leak-check: FAILED on leftovers alone: the command passed (exit 0). ...
```

## Checks run

| Check | Result |
| --- | --- |
| `the_lander_fixtures_repositories_start_no_background_git` | Failed before the fix. With only the repository config fixed, it still failed on the runner's fetch. It passes in the loop below. |
| The 143-test loop after the fix, 20 iterations | **20 of 20 left nothing.** 17 passed every test. Three had four failures between them (below). |
| 177 tests, adding gate, security and `coding_landing` | All passed. This run was for tracing, without the leak check. One test's own fetch still started maintenance. It was fixed afterwards. |
| `test-leak-check.py --self-test` | Passed, both before and after the Rust fix |
| `test-leak-check.py --lint` | Passed after the fix |

**The four failures** were in iterations 4, 9 and 15:

- `an_inherited_single_test_failure_still_lands`
- `a_batch_on_a_base_whose_ci_failed_folds_gates_and_lands_and_ci_after_the_push_decides`
- `an_uncertain_push_settles_automatically_from_the_bare_target`
- `every_failing_test_step_in_a_job_is_named_in_the_landing_note`

Run on their own with four threads, they passed five times each (20 of 20). I
think they're sensitive to load, but I haven't proved it. The six iterations
before the fix had no such failures, which is a small sample. CI runs this shard
with one thread per core, not 12.

The whole-shard run before the fix had seven failures. One was the new test,
before its fix. Four came from this session's `FARCOOLER_*` variables, mainly
`FARCOOLER_NATIVE_HOOK_SOCKET`, and passed once they were unset. The other two,
`pane_echo_stays_under_100ms_during_cleanup` and
`workflow_native_review_vanished_server_keeps_output_and_recorded_verdict`,
passed on their own.

## Writes straight to `/tmp`

**The leak check doesn't see these.** It watches only the run's TMPDIR (and, for
Swift, the system temp folder). This comes from a text search and a listing, not
from tracing tests.

- Many tests use `tempdir_in("/tmp")` to keep socket paths short. `TempDir`
  removes those on drop.
- Some use fixed parent folders that nothing removes. On this Mac, `/tmp/fc-t`
  held 363 entries, `/tmp/fc-phone` 184 and `/tmp/fc-ny` 10. I couldn't tell
  which tests or runs left them, and I didn't delete any. They're used by
  `survey_tests.rs`, the `gh_ci`, `gh_pr`, survey and landing socket tests, the
  client's phone tests and `support/in_process.rs`.
- `removing_asks_for_its_name.rs` makes `/tmp/fcr-<pid>` and removes it on
  drop. None were there.

This needs its own ticket.

## Running tests from an engine session

Unset `FARCOOLER_*` first. The engine sets `FARCOOLER_NATIVE_HOOK_SOCKET`, and
the hook tests inherit it. Before I unset it, some test hook events probably
went to this session's real hook socket.
