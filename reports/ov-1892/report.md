# ov-1892: a daemon change's landing check

**The target is not shown, and it waits on the owner.** The ticket asks for three daemon changes under 120 s, before and
after. Two were replayed, on an earlier version of this change: 117 s and 142 s, so one was over. A third was not run.
Two cuts made since then should bring the 142 s down, but **neither has been timed**: the replays used 14.4 of the 15
minutes of load the ticket allows, and no later run was made. The owner can allow a second replay set of about 12
minutes, or accept the times of the next 3 daemon-only landings. The last section has the commands for both.

## After: the two replays, before the latest cuts

| Change | Real check | Replay | Build, before and after | Tests run, before and after | Test time in the replay |
| --- | --- | --- | --- | --- | --- |
| ov-1886, its daemon files | 205 (rust lane) | **117** | 123 → 49 | 271 → 240 | 46 |
| ov-1882, a removed script | 542 | **142** | 171 → 69 | 4,432 → 381 | 51 |

Seconds, on carson. Both passed. Highest 1-minute load: 6.4 and 11.7.

How the replays differ from the real checks:

- They ran 4 tests at a time, the cap on an agent's session. The real checks in the table below ran about 10 to 15.
- The real ov-1886 check also had client and web changes, so 205 s is its rust lane, which was also its last to end.
- The ov-1886 replay sits on an older base (dd16a62ad), and ov-1882's leaves out its `rust-select.py` line.
- Each replay rebuilt more than its own change, because the kept checkout held another change's source. Between real
  checks that also happens, when a check that doesn't use the kept checkout lands in between.
- Test times came from one recorded full run, as the gate would read it from the engine's logs.

## Cut since the replays, not timed

- **The time limit on the chosen tests is 120 s in a row, not 240 s.** From the recorded test times, ov-1882's tests
  would take about 30 s at 4 at once, where 240 s would take about 60 s. The replay took 51 s. About 40 more of its
  tests are left to CI, the longest ones.
- **The area's tests are built in a step of their own.** The test step holds half the CPU budget (7 of 15 slots) from
  its start, and its compilers could use none of it. I don't know how many seconds this saves.

Taking only the first, ov-1882 comes to about 120 s at 4 tests at once, too close to call. At a real check's 10 to 15 at
once it would be lower. Both are estimates, not evidence.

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

The replay set took 14.4 minutes: 330 s for the cold start, 264 s for an ov-1882 run I threw out, then the two above.
The thrown-out run had incremental compilation off, because Cargo disables it where `CI` is set. Warming the kept
checkout and timing single builds took about 6 minutes more, outside the replays.

## What would settle it

One more replay set, about 12 minutes of load: a cold start (330 s last time), then three warm runs of about 2 minutes.
It is over the ticket's limit, so it needs the owner's OK.

1. ov-1882 again: base `dd16a62ad`, patch `git diff dd16a62ad 2d75b4ab9 -- crates/daemon .config`.
2. ov-1886's daemon files again: base `dd16a62ad`, patch `git diff 8a910f2bb^ 2b61a98a6 -- crates/daemon`.
3. A third change, not run so far, so it has no "before" of its own. The nearest is ov-1881: 141 s with 132 daemon
   tests, where this one chooses 131. It is a one-file edit, `bash reports/ov-1892/replay.sh <folder> one-file HEAD '' crates/daemon/src/rpc.rs`.

If ov-1882 is still over, lower `TEST_SECONDS` to 60. From the recorded times its tests then take about 15 s at 4 at
once instead of 30. It runs 258 of its 473 chosen tests instead of 333, and 49 of the 75 dropped are in files it changed.
I left it at 120 because no run yet shows that the loss is needed.

Daemon changes from before dd16a62ad can't be replayed: the daemon's integration tests were not one binary yet.

Without that, the next 3 daemon-only landings will show it, after this one lands: run
`python3 reports/ov-1892/breakdown.py <output-wf1-... folder>...` on their log folders. "All lanes" should be under 120,
and the first one will be cold. Its "build" column counts the new step.
