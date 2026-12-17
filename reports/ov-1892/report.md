# ov-1892: a daemon change's landing check

**All three replayed daemon changes pass in under 120 s on the final code, with the kept checkout warm:** 93, 93 and
68 s, against 542, 205 and 141 s before. A check that finds it cold takes longer: ov-1882 took 278 s in an earlier run,
because the macOS compile check started from nothing. The manager allowed these replays beyond the ticket's 15 minutes.

## After: the second replay set, on the final code (e129f3768)

| Change | Before | **Whole check** | Rust lane | Build, before and after | Daemon tests run, before and after | Test time, before and after |
| --- | --- | --- | --- | --- | --- | --- |
| ov-1882, a removed script | 542 | **93** | 92 | 171 → 51 | 4,432 → 329 | 347 → 23 |
| ov-1886, its daemon files | 205 (rust lane) | **93** | 91 | 123 → 52 | 271 → 201 | 53 → 23 |
| One-file edit, `rpc.rs` | 141 (rust lane of ov-1881, the nearest) | **68** | 64 | 107 → 34 | 132 → 131 | 16 → 14 |

Seconds, on carson. All three passed. Highest 1-minute load: 4.5, 4.8 and 4.7. The code was e129f3768; only this report
changed between the runs.

**ov-1882 ran twice, and the first run took 278 s.** Its Rust lane ended at 103 s, but `apple-check.sh` took 265 s. That
step runs only for a change that can break the macOS build alone, and it has a build folder of its own. My cold-start run
edited one file that doesn't trigger it, so ov-1882 was the first to fill that folder. In the two later runs that had the
step it took 29 and 30 s. In real use, the first such check after the kept checkout is made or reset pays this once.

How the replays differ from real checks:

- They ran 4 tests at a time, the cap on an agent's session. The real checks below ran about 10 to 15.
- The real ov-1886 check also had client and web changes, so 205 s is its rust lane, which was also its last to end.
- The one-file edit is a comment added to `rpc.rs`, not a change that landed. ov-1881, daemon only and 132 tests, is its
  nearest "before".
- All sit on one older base (dd16a62ad), and ov-1882's leaves out its `rust-select.py` line. I had planned the one-file
  edit on the branch's tip. On the shared base it rebuilt less (9 files written), and it fitted the time left.
- Test times came from one recorded full run, as the gate would read it from the engine's logs.

### The first set, on an earlier version

117 s for ov-1886 and 142 s for ov-1882, with 49 and 69 s of build, 46 and 51 s of tests. Two cuts came after it:

- **The time limit on the chosen tests is 120 s in a row, not 240 s.** ov-1882's tests went from 51 to 23 s.
- **The area's tests are built in a step of their own.** The test step holds half the CPU budget (7 of 15 slots) from
  its start, and its compilers could use none of it. ov-1882's build went from 69 to 51 s.

## Before: where the rust lane's time went

From the engine's logs, with `breakdown.py`. Seconds. "In a row" is the sum of all test times.

| Check, Dec 16 | Change | Rust lane | Build | Test time | Daemon tests run | In a row |
| --- | --- | --- | --- | --- | --- | --- |
| 01:53 | ov-1879, daemon only | 201 | 116 | 66 | 501 | 960 |
| 03:16 | ov-1881, daemon only | 141 | 107 | 16 | 132 | 163 |
| 06:41 | ov-1883, with cli and store | 201 | 113 | 68 | 368 | 1,012, all crates |
| 07:58 | ov-1882, daemon only | 521 | 169 | 336 | **4,432** | 4,851 |
| 08:28 | ov-1884, five crates | 601 | 209 | 366 | **4,426** | 5,129, all crates |
| 09:46 | ov-1882 again | 542 | 171 | 347 | **4,432** | 5,010 |
| 11:19 | ov-1885, four crates | 241 | 162 | 58 | 546 | 759, all crates |
| 13:48 | ov-1886, with client | 205 | 123 | 53 | 271 | 543, all crates |
| 15:51 | ov-1891, six crates | 201 | 126 | 49 | 276 | 730, all crates |

- **Build was at least 107 s every time**, so no choice of tests alone could reach 120 s.
- **A typical change reaches 130 to 550 of the 4,432 daemon tests**, 3 to 12%.
- **The three slow checks ran them all** for one path the test choice could not place: in ov-1882 a removed Perl
  script, in ov-1884 the daemon's `Cargo.toml`.

### The slowest 20 tests (09:46 check, 14 at once)

| s | Test |
| --- | --- |
| 44.8 | process_logs::tests::workflow_get_with_a_long_history_carries_live_tails_only |
| 35.0 | it a_large_sync_keeps_the_remote_link::released_app_plan_loads_when_live_items_exceed_the_frame |
| 34.5 | it a_large_sync_keeps_the_remote_link::a_large_first_sync_does_not_disconnect_the_control_session |
| 34.2 | it a_large_sync_keeps_the_remote_link::released_app_plan_loads_when_workflow_metadata_exceeds_the_frame |
| 32.0 | gate_tests::a_claude_reviewer_without_a_verdict_settles_when_idle_or_exited_or_at_the_step_deadline |
| 22.7 | repin_reply_tests::a_busy_workspaces_get_is_bounded_and_repin_asks_only_for_the_workflow |
| 20.5 | watch::answer_wake::tests::agent_start_tests::no_enter_where_the_cursor_never_reaches_the_answer |
| 19.7 | fold_trees_tests::a_cancelled_group_keeps_its_output_until_the_running_effect_settles |
| 18.5 | build_cleanup_tests::startup_reclaims_unrecorded_private_output_and_keeps_live_group_output |
| 18.1 | coding_native::recovery_tests::ov1425_publications_carry_compatible_runs_and_restart_other_runs |
| 17.7 | coding_native::pane_contract::a_landing_gate_keeps_a_native_builds_pane_until_it_resumes_and_finishes |
| 17.6 | watch::answer_wake::tests::agent_start_tests::trust_folder_moves_to_yes_on_the_2026_12_prompt |
| 17.6 | coding_red_base_tests::a_real_red_holds_a_gated_group_and_the_marked_fix_passes_it |
| 17.6 | gate_tests::a_review_runs_with_the_model_its_changed_paths_earn_and_the_workflows_words |
| 17.5 | tests::workflow_runtime_generated_crash_receipt_and_replay_properties |
| 17.4 | it a_runner_moves_to_a_new_machine::a_moved_runner_starts_reads_its_board_and_lands_a_ticket |
| 17.1 | coding_remote_tests::a_download_that_outlasts_its_limit_fails_the_ticket_with_a_sentence |
| 17.0 | coding_verbs_tests::a_ci_wait_waits_on_every_workflow_it_names_that_the_push_started |
| 16.9 | coding_verbs_tests::fold_retries::enospc_during_cherry_pick_retries_the_fold_without_split_or_rework |
| 16.1 | coding_verbs_tests::automatic_settle::an_uncertain_push_settles_automatically_from_the_bare_target |

Those with no other prefix are in `workflow_runtime`; `it` marks an integration test.

## What changed

Rules and limits: docs/landing-check.md, "A daemon change builds in a kept checkout".

- **The Rust lanes build in a checkout kept between checks**, with incremental compilation. A one-line daemon edit, its
  test build alone: 65 s without it, 14 s with it.
- **The chosen daemon tests have a time limit**, 120 s in a row. The changed files' own tests go first. The longest are
  left to CI, by name in `rust-selection.json`.
- **The area's tests are built in a step of their own**, before the step that runs them.
- **The test filter has a size limit**, 96 KiB. It holds the names of the tests left out, and the whole step is one
  argument to bash, which Linux caps at 128 KiB. A very wide change failed there before any test ran. See the table below.
- **A path the test choice can't place no longer starts every test.** It is named under `left` in `rust-selection.json`.
- **A removed file that isn't Rust runs the tests that still name it**, as a changed one does. An earlier version skipped
  it in silence, so removing `tests/fixtures/fake-claude.pl`, which two modules open at run time, chose neither.
- `scripts/macos-rust-tests.json` no longer starts the whole web job: only the Mac jobs' test picker reads it.

ci.yml is untouched. CI still runs every test on the landing's candidate and on every push to main. Steps still take
their slots from the ov-1887 budget; nothing here sets a job or thread count.

### The filter's size on wide changes

Computed with the last 14 days' test times, no tests run.

| Daemon files changed | Filter before | Filter now | Modules left out whole |
| --- | --- | --- | --- |
| ov-1882's, 24 files | 16,225 bytes | 10,956 | 0 |
| The last 40 commits', 233 files | 128,433 | 83,602 | 0 |
| The last 80 commits', 259 files | 148,289 | 95,802 | 0 |
| Every file, 730 | 247,811 | 97,886 | 57 |

Most of the cut comes from writing a module's name once for all its tests. Only past the limit do whole modules go to
CI, the longest lists first; `rust-selection.json` names them.

## What this can miss

- A changed file's own slowest tests may be left to CI when they don't fit the limit. I chose that over a slower
  check: the ticket's own agent is asked to run them, and CI runs them before main moves.
- A daemon manifest change is compiled and linted here, but selects no tests.
- Only checks where no web step compiles Rust use the kept checkout. A change to the daemon and client together, or to
  the Engine view, builds as before and stays around 200 s.
- The first check to use it is cold: 328 s in my trial, where no third-party crate was built either.

## Load used

- First set, 14.4 minutes: 330 s for the cold start, 264 s for an ov-1882 run I threw out, then the two above. The
  thrown-out run had incremental compilation off, because Cargo disables it where `CI` is set. Warming the kept checkout
  and timing single builds took about 6 minutes more, outside the replays.
- Second set, 14.4 minutes of the 15 the manager allowed: 425 s for the cold start, then 278 s for ov-1882, 93 s for
  ov-1886 and 68 s for the one-file edit.
- The second ov-1882 run, 93 s of the 3 minutes the manager then allowed.

The second cold start failed one self-test, `rust-select-test.py`. The old base still has the Perl script that ov-1882
removed, and this branch's list no longer names it. The four timed runs had no such mismatch, and passed it.

## To repeat it

`bash reports/ov-1892/replay.sh <folder> <name> dd16a62ad <patch> [file]`, after a cold start with an empty patch and
`crates/daemon/src/clock.rs`. Give every run but ov-1882's `BEFORE=`, the patch that puts the script back on the list:
`git show -R --format= 5cd308e89 -- scripts/rust-select.py`.

1. ov-1882: `git diff --binary dd16a62ad 2d75b4ab9 -- . ':!scripts/rust-select.py' ':!reports'`.
2. ov-1886's daemon files: `git diff --binary 8a910f2bb^ 2b61a98a6 -- crates/daemon`.
3. The one-file edit: an empty patch and `crates/daemon/src/rpc.rs`.

For a real landing, run `python3 reports/ov-1892/breakdown.py <output-wf1-... folder>...` on its log folder. "All lanes"
should be under 120 once the kept checkout is warm. Its "build" column counts the new step.
