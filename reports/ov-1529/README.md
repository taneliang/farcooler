# ov-1529: no test leaves a temp folder behind

The landing tests left folders behind because git runs maintenance in the
background. The fix and the report that names the test are committed in
`94923bb59`. **After the fix, 50 runs of the affected tests on macOS left
nothing.**

| Acceptance line | State |
| --- | --- |
| 1. Leaking tests named, with how they were found, and fixed | Done for the three tests seen leaking |
| 2. The leak check names the test, shown by planting a leftover | Done |
| 3. 50 runs of the affected shard leave nothing | 50 of 50 left nothing. Each run was the 237 affected tests, not a whole CI shard |

## The 50 runs

Each run was this command, on an Apple silicon Mac with 10 cores, with the
session's `FARCOOLER_*` variables unset and `FARCOOLER_TEST_SHELL=/bin/sh`:

```
./scripts/test-leak-check.py -- cargo nextest run --profile ci --no-fail-fast \
  --workspace --locked -E 'package(farcooler-daemon) and test(/^workflow_runtime::(landing|coding_verbs|coding_remote|coding_pr|group|gate|coding_security|coding_landing|coding_tests)/)'
```

That's the set the review asked for, plus `coding_tests`, which holds the
shared fixture. The security tests are under `coding_landing::security_tests`.
Many other `workflow_runtime` modules use the fixtures too. The two whole shard
runs below ran them once.

| Result over 50 runs | Count |
| --- | ---: |
| Runs where the leak check reported nothing left | 50 |
| Runs that exited 0 | 50 |
| Tests run (237 each) | 11,850 |
| Failed or flaky tests | 0 |
| Entries ignored as build tool scratch | 0 |

Runs took 145 to 259 s. The 1-minute load average after each was 7 to 58. The
`ci` profile ran 10 tests at once. The leaks before the fix were seen with 12
threads and a smaller set of tests. I didn't measure how often this set leaked
before the fix.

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

## Whole macOS shard runs with the per-test TMPDIR

I ran both halves of CI's macOS selection once, through
`test-leak-check.py` (so with its runner) and `tmux-leak-check.py`. The one
difference from CI is that cargo built from the workspace, not from an archive.

| Shard | Tests | Passed | Failed | Leak check |
| --- | ---: | ---: | ---: | --- |
| 1 of 2 | 1,905 | 1,902 | 3 | Nothing left |
| 2 of 2 | 1,903 | 1,896 | 7 | Nothing left. It ignored 10 SwiftPM scratch and lock entries under the existing list |

Neither log has a socket path length error. This doesn't cover CI's macOS
runner or Linux, where the new runner hasn't run yet.

**The 10 failures.** I reran them by themselves three times with plain nextest
and three times under the leak check:

| Failed in the shard | Reruns |
| --- | --- |
| 7 `watch::answer_wake` compose tests | Passed all 6 |
| `the_native_launch_refuses_the_quarantined_binary_behind_an_npm_codex_launcher` | Failed all 6, with and without the runner: `Bad CPU type in executable` from this Mac's `node`, as ov-1528 reported |
| `full_review_route_and_reviewer_rejection_remain_effective` | Passed all 6 |
| `a_recorded_verdict_settles_a_turn_whose_end_never_arrives` | Failed 1 of 6, under the leak check: it took 11.4 s against a 4 s limit, at load about 37 |

I then ran the two `gate_tests` 10 more times each way. All 20 runs passed. So
none of the 10 is broken by the runner or the longer paths. The timing limits
suggest the compose and `gate_tests` failures come from load, but I haven't
proved it. I didn't run a whole shard without the runner, so I can't compare
failure rates under full load.

## Checks run

These are from before the 50 runs, except the last two rows.

| Check | Result |
| --- | --- |
| `the_lander_fixtures_repositories_start_no_background_git` | Failed before the fix. With only the repository config fixed, it still failed on the runner's fetch. It passes now |
| The 143-test loop after the fix, 20 iterations, 12 threads | 20 of 20 left nothing. 17 passed every test. Three had four failures between them (below) |
| 177 tests, adding gate, security and `coding_landing` | All passed. This run was for tracing, without the leak check. One test's own fetch still started maintenance. It was fixed afterwards |
| All integration and binary tests (`kind(test) or kind(bin)`) under the leak check | 1,750 passed, 22 skipped, nothing left. Run with the temporary logging described below |
| `test-leak-check.py --self-test` and `--lint` | Passed |

**The four failures** in the 143-test loop were in iterations 4, 9 and 15:

- `an_inherited_single_test_failure_still_lands`
- `a_batch_on_a_base_whose_ci_failed_folds_gates_and_lands_and_ci_after_the_push_decides`
- `an_uncertain_push_settles_automatically_from_the_bare_target`
- `every_failing_test_step_in_a_job_is_named_in_the_landing_note`

Run on their own with four threads, they passed five times each. They didn't
fail in any of the 50 runs.

An earlier whole-shard run, before the fix, had seven failures. One was the new
test, before its fix. Four came from this session's `FARCOOLER_*` variables,
mainly `FARCOOLER_NATIVE_HOOK_SOCKET`, and passed once they were unset. The
other two, `pane_echo_stays_under_100ms_during_cleanup` and
`workflow_native_review_vanished_server_keeps_output_and_recorded_verdict`,
passed on their own.

## Tests that make `/private/tmp/farcooler-scratch-wf1-*`

**These need a follow-up ticket. I didn't change them.** The daemon's unit
tests keep engine scratch beside their temporary engine root. Integration tests
link the daemon without `cfg(test)`, and so does the `farcoolerd` they start,
so `scratch_base()` in `owned_directories.rs` returns the real `/tmp`.

**How they were found.** I temporarily logged the nextest test name, binary,
engine root and path each time the daemon made a scratch folder, then ran all
integration and binary tests in the workspace. They made 25 folders, from 12
tests in two files under `crates/daemon/tests/`. The logging isn't committed.

| Test | Folders |
| --- | ---: |
| `engine_flow_per_skill`: `a_ticket_goes_from_draft_to_landed_on_the_commands_the_skill_teaches` | 1 |
| `workflow_service_over_socket`: `workflow_service_ordinary_socket_config_pins_rework_restart_and_offline_completion` | 10 |
| …`workflow_service_process_bootstrap_restart_coding_offline_and_joined_shutdown` | 4 |
| …`a_legacy_runner_joins_a_non_landing_build_while_landing_admissions_are_fenced` (at least one from the `farcoolerd` it starts) | 2 |
| …`adopt::workflow_service_an_adopted_tree_with_only_our_hooks_files_lands_and_one_with_changes_fails_with_a_sentence` | 1 |
| …`workflow_service_a_start_adopts_a_branch_with_work_and_a_closed_ticket_reopens` | 1 |
| …`workflow_service_a_started_ticket_runs_in_a_named_worktree_from_main_at_start` | 1 |
| …`workflow_service_admitted_ci_recovers_original_bundle_after_reconfiguration` | 1 |
| …`workflow_service_adopt_refuses_the_landing_branch_and_trees_that_are_not_the_works` | 1 |
| …`workflow_service_fast_ship_without_checks_or_review` | 1 |
| …`workflow_service_one_run_carries_three_tickets_on_one_branch` | 1 |
| …`workflow_service_shutdown_reaps_active_command_and_resumes_it_after_restart` | 1 |

22 of the 25 were still there after the run, all empty. I removed those 22 with
`rmdir`. ov-1528's sweep removes empty ones after a day. The macOS CI selection
includes neither file. These tests aren't the only source of the 7,397 folders
ov-1528 counted. The comment on `scratch_base()` puts 6,568 down to the unit
tests, which ov-1516 fixed.

Pointing these tests elsewhere isn't a small change. The only override is a
`cfg(test)` field, so it would take a new switch in product code that moves
where agents' scratch goes, which Codex's sandbox has to be able to write.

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

## After the landing check sent this back

**The failure was the file size budget.** `coding_verbs_tests.rs` had 1,501
lines. `b62a44b74` moved five tests, unchanged, to
`coding_verbs_tests/gate_ownership.rs`. It has 1,367 lines now.

**The full gate then found a bug in the runner.** The system reuses process ids.
When a test's folder name was taken, the runner added `+`. The daemon takes only
letters, digits and `/._-` in a stand-in agent's path. Where
`CARGO_TARGET_TMPDIR` has a space, as in this worktree, the stand-in lives under
TMPDIR. So these two tests in `an_orchestrator_starts_from_its_home` failed in
the gate's main run and passed on its rerun:

- `a_restarted_daemon_still_finds_the_orchestrator`
- `the_stand_in_is_one_file_not_one_per_run`

The runner adds `_` now. A new self-test case takes the folder name before the
runner starts. It failed before the fix and passes after it.

**Gate run.** `scripts/landing-gate` passed on `b62a44b74`, before this
one-character fix, with 7,759 Rust tests, 4,067 Swift Testing tests and 16
XCTests. I didn't run the whole gate again after the fix. I ran the leak check's
`--self-test` and `--lint`, the size budget, and the 13 tests in that file under
the leak check. All passed, and nothing was left.

The gate's third flaky test,
`quiesce_order_tests::a_killed_hold_refuses_settlement_while_a_detached_command_writes`,
failed with "and the detached command was still writing" and passed on its
rerun. This branch doesn't change that code. I didn't look into it further.

**That run needed a temporary change.** At this branch's base, `77d5ec65d`, two
lines in `.config/quarantine.txt` expired on 2026-11-29. That fails
`quarantine.py --lint` and `quarantine-test.py`. For the run only, I used
`origin/main`'s copy of the file (`5eb958c98`), which has both renewed to
2026-12-06. It isn't committed. The gate will keep failing on this base alone.
A trial merge with that `origin/main` had no conflicts.

The shell's default `node` was an Intel build that this Mac couldn't run, so the
gate used Node 22.23.2.
