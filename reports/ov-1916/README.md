# ov-1916: the tests after the plan, what they cost and catch, and the next cut

Research only. No test, gate script or product line changes here.

**Short version.**

- **The count went up, not down.** All 12 items of the test plan
  (`docs/research/test-architecture.md`, section 7) landed between Dec 11 and
  Dec 17. Even so, Rust went from 7,900 tests to 8,205, web vitest from 579 to
  812 and relay from 924 to 937. The folds and deletions were real, but new
  features added more tests than they removed. Rust test time on CI didn't
  move: 2,931 test-seconds then, 2,949 now.
- **Landings got much faster anyway.** A landing's median wait on its landing
  check fell from 23 to 9 minutes, and its wait on main's CI from 30 to 15. The
  landing check now runs only the area a change touches (ov-1856, ov-1867,
  ov-1892), so most of that gain came from selection, not from fewer tests.
  Rerun flakes in the check fell from 221 to 68, and there were none after
  Dec 15.
- **The cheap checks catch the most.** Over two weeks, landing checks
  rejected 136 times. Only 4 of those were product bugs: 3 found by browser
  walks and 1 by a Rust unit test. Lints, budgets and compile rules caught 39
  rule breaks. Main's CI caught no product bug at all. All 11 of its red runs
  came from test or harness faults or from flakes.
- **What a landing now waits for is CI's web walks.** Since ov-1890 one CI
  job, "Web walks on a fake daemon", runs six walks one after another, about
  12.4 minutes. It ends at 16.6 of CI's 16.9 minutes.

**Recommended next cut: A, take the walks off CI's critical path.** Split the
two walk jobs in two, and on each push run the path walk in Chromium only.
WebKit and Firefox move to the nightly run and to changes in the web
transport. Expected result: CI wall time from about 17 to about 11 minutes,
which is about 5 minutes off every landing. It keeps every catch of the last
two weeks, and the only lost check failed zero times in that span. Option B
(Rust fixed waits moved onto the test clock) saves Rust minutes but almost no
landing minutes. Option C (proof-based deletion plus a growth budget) is the
only one aimed at the count, and the data says it won't make the count much
smaller.

---

## 1. Data and windows

- **Main's CI:** the last 200 `ci.yml` runs on `main` (Dec 4 to Dec 18 UTC),
  every attempt of each run (`gh api .../attempts/N/jobs`), and the logs of
  all 126 failed jobs. For per-test times, the four Rust shard logs of 8 green
  runs in each window, plus the web, relay and walk job logs of the same runs.
  - "Dec 10" is the green runs of Dec 7 to 10. That is 21 runs; per-test data
    comes from Dec 8 and 9.
  - "Now" is Dec 15 to 18 (43 runs); per-test data comes from Dec 16 to 18.
  - Both windows ran on the same GitHub runners. The Dec 10 report's numbers
    came from carson's landing check instead, so they aren't comparable and
    the tables below don't mix them.
- **Landing checks:** every landing-check receipt under
  `~/.local/share/farcoolercanary/workflow/receipts` written Dec 3 to 17
  (Pacific). That is 556 receipts, 136 of them rejections. Also each check's
  `output-wf1-*` directory: step timings, nextest logs and `flaky-log.tsv`.
  - Each rejection is matched to the repair commits its tickets made before
    their next check, then labelled by hand. All 136 are in
    [`data/rejections.tsv`](data/rejections.tsv), and the label rules are in
    [`src/labels.py`](src/labels.py).
- **Landing waits:** from `scripts/landing-timing.py --json` over the same
  receipts. "Gate" is the landing-check stage and "CI" is the wait for main's
  CI after the push.
- **No suite was run for this report** (carson's charter: no load runs).
  The scripts that produced the numbers are in [`src/`](src/), see the
  appendix.

## 2. Counts and times by suite, Dec 10 and now

| Suite | Tests, Dec 10 | Tests, now | CI time, Dec 10 | CI time, now | Landing check, Dec 10 | Landing check, now |
| --- | --- | --- | --- | --- | --- | --- |
| Rust unit | 6,148 | 6,447 | 2,931 test-s | 2,949 test-s | rust job 19.2 min (p90 26.2) | rust job 3.7 min (p90 14.2) |
| Rust integration | 1,752 in 175 binaries | 1,758 in 68 binaries | (with unit) | (with unit) | (with unit) | (with unit) |
| Web unit (vitest, both configs) | 579 | 812 | `npm test` 62 s | 71 s | in the 20.1-min web job | web-tests job 2.6 min |
| Walks and browser checks | 18 scripts | 7 walks, 1 layout check, 33 parts | 21.8 job-min | 24.9 job-min | in the 20.1-min web job | spread over 6 small jobs |
| Relay (vitest) | 924 | 937 | 1.3 min | 1.0 min | 3.9 min | 1.3 min |
| Site (vitest) | 339 | 339 | 0.5 min | 0.5 min | 0.5 min | 0.4 min |

Notes on the rows:

- **Rust:**
  - Counts are tests per CI run: both nextest passes, all four shards.
  - Test-seconds are the sum of each test's time in one run, median of 8 runs.
  - The slowest shard went from 4.7 min (p90 7.5) to 4.3 (p90 4.8), and the
    test archive build from 4.6 to 3.9 min.
  - On the landing check, the nextest run itself is now short: median 39 s,
    p90 389 s on 61 runs. The rest of the Rust job is compiling.
- **Walks:**
  - "Job-min" adds the three CI jobs: walks on a fake daemon, workday walks
    and browser checks.
  - ov-1890 measured the browser steps alone falling from 1,384 to 1,186 s.
    The job minutes still rose, because walks were added (join, tabs,
    runner-choice, readable-link) and the path walk grew from 154 to 221 s.
  - Since ov-1919 (Dec 17), CI's Web tests job also draws every story,
    1,248 pictures in 246 s.

**Where the Rust test time is now** (CI, one run's tests at their medians,
2,841 s):

- Spread:
  - 5,444 tests take under 0.1 s and cost 103 s between them.
  - 7,524 take under 1 s and cost 807 s.
  - 221 tests take 3 s or more and cost 1,253 s (44%).
  - 88 of those 221 are steady: their slowest run is within 15% of their
    median, so they are waiting on a fixed clock, not on a busy machine.
    Those 88 cost 575 s.
- By module:
  - `watch::answer_wake`: 474 tests, 465 s (552 s on Dec 9).
  - `a_cutover_survives_every_crash`: 72 tests, 306 s. It kills a real
    `farcoolerd` at every boundary.
  - `workflow_runtime::coding_native`: 95 tests, 223 s.
  - `coding_verbs_tests`: 122 s. `gate_tests`: 99 s.
- 13 of the Dec 10 report's 20 slowest tests take the same time on CI within
  a second. The test clock and the fake runner didn't reach the waits they
  spend their time on (sections 4 and 5).

**Landing waits** (minutes, median and p90, from `landing-timing.py`):

| Stage | Dec 3-10 (214 groups) | Dec 11-17 (141 groups) |
| --- | --- | --- |
| Landing check | 23.1 (p90 39.6) | 9.1 (p90 27.2) |
| Main's CI after the push | 30.2 (p90 60.6) | 15.2 (p90 21.3) |

- **Green landing checks:** wall time from 21.2 to 5.1 min (p90 39.4 to 14.9).
  57 of the 61 green checks since Dec 14 ran an area, not the whole suite.
- **Rejection rate:** 98 of 213 verdicts (46%) in the first week, 38 of 150
  (25%) in the second.
- **Main's CI wall:** 13.6 min (Dec 7 to 10), 14.8 (Dec 15 to 18), and 16.9
  since ov-1890 landed (20 green runs).

**Flakes:**

- `scripts/gate-flaky.py` reran 221 tests in landing checks from Dec 3 to 10
  (60 distinct tests). From Dec 11 to 17 it reran 68 (35 distinct): 55 on
  Dec 11, 10 on Dec 12, 1 on Dec 13, 2 on Dec 15 and none since. Part of that
  drop is selection: fewer checks run the whole daemon suite.
- On main's CI:
  - Rust shard failures that a rerun fixed: 15 (plus 5 macOS) from Dec 4 to
    10, then 9 from Dec 11 to 18. 4 of the 9 were the leak check on leftovers
    alone.
  - Walk failures that a rerun fixed: 13 in each window. That number didn't
    fall.

## 3. What each suite caught, Dec 3 to 17

**Landing checks.** The landing check stops at a job's first failure, so this
counts the first failing check of each rejection. The classes, from the label
file:

- *bug*: a product defect; the repair changed shipped code.
- *rule*: a lint, budget, layer, allow-list or compile rule.
- *update*: a test's expectation went stale after an intended change.
- *test bug*: the test or its fixture was wrong.
- *tooling*: the landing check's own scripts or maps needed a change.
- *flake*: load or timing; the repair raised a limit, or nothing changed.

| Suite | bug | rule | update | test bug | tooling | flake | total |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Rust unit and integration | 1 | 0 | 1 | 3 | 2 | 11 | 18 |
| Web unit | 0 | 1 | 0 | 0 | 0 | 0 | 1 |
| Walks, browser checks, stories | 3 | 0 | 21 | 1 | 1 | 11 | 37 |
| Relay | 0 | 0 | 0 | 0 | 0 | 9 | 9 |
| Wire lints, budgets and self-tests | 0 | 29 | 0 | 0 | 23 | 7 | 59 |
| Compile (clippy, tsc) | 0 | 5 | 0 | 0 | 0 | 0 | 5 |
| Other (Swift floor, disk) | 0 | 4 | 0 | 0 | 0 | 3 | 7 |
| **All** | **4** | **39** | **22** | **4** | **26** | **41** | **136** |

By week: 98 rejections Dec 3 to 10, 38 Dec 11 to 17. In the second week there
was 1 bug, 7 rule breaks, 11 updates, 2 test bugs, 12 tooling and 5 flakes.

**The four product catches:**

- **Walk (csp-check), ov-1742, Dec 9, two rejections.** The first-run pane
  took over the page and hid the terminals, so a person with no orchestrator
  couldn't reach one. Fixed in `4bbfaa3c7` and `5f8b11889`.
- **Walk (csp-check), ov-1719, Dec 14.** The deferred runner's note gave the
  wrong next step. The copy was fixed in `99d768f8e`.
- **Rust unit (`people::tests::a_rep_may_call_only_what_is_listed`), ov-1765,
  Dec 9.** A new RPC, `landing.list`, wasn't classified in the reps'
  allow-list. Fixed in `ab7895168`.

**What the other rejections were:**

- **Updates (22):**
  - 21 are walks: selectors, harness states, a board that moved.
  - 8 of those 21 are one stories picture baseline on Dec 17, which rejected
    four tickets eight times until `40ac000a8` accepted the new pictures.
- **Test bugs (4):** a signing buffer in the machine's `/tmp`, a socket path
  over `SUN_LEN`, a cargo runner override in the gate, and a walk waiting for
  the wrong word.
- **Flakes (41):**
  - Rust 11: all of them the daemon and client tests the Dec 10 report
    listed, all before Dec 12.
  - Walks 11: budget timings and timeouts under load.
  - Relay 9: timeouts and dropped pool connections, Dec 7 to 12. The relay
    caught nothing else.
  - Wire self-tests 7.
- **Tooling (26):** mostly new scripts that had to be registered in the
  landing policy or reader maps. Four rejections on Dec 17 came from one
  landing-policy test that was broken on main.

**Main's CI.** In 200 runs, 11 ended red. None was a product bug:

- Dec 5 to 6: `one_daemon_per_home` failed twice (test fix ov-1671). The
  macOS `native_hold` test raced (ov-1685).
- Dec 6: the lane-gate CPU-budget self-test assumed a machine size (ov-1680).
- Dec 10: a timing assertion in `landing-gate-test.py` failed three attempts
  in a row (ov-1765, ov-1771).
- Dec 14: the Linux runner systemd job failed on the change it was testing
  (ov-1716).
- Dec 16:
  - The fake-daemon walks failed on three pushes in a row; two stayed red
    after reruns. The next push, a docs commit, went green, so this was a
    flake.
  - A self-test found `cargo-nextest` missing (ov-1889).
- Dec 18: stories pictures differed between carson and CI because of fonts
  (ov-1956).

The other 63 failed jobs passed on rerun. All rows are in
[`data/main-ci-failures.tsv`](data/main-ci-failures.tsv).

**What this undercounts.** Builders run the tests of the area they change
before they commit, and those failures are logged nowhere. So the Rust and
vitest suites surely catch more than the one bug above. The catches happen
earlier, inside builds. What the data does show is what the landing check and
main's CI add after a builder believes its change is done. Two weeks of that
is 4 product bugs: 3 from walks, 1 from a Rust allow-list test, and none from
main's CI.

## 4. The 20 slowest tests now

The median and slowest of 8 green CI runs, Dec 16 to 18 (seconds). The
"failed" column counts the test's failures in landing-check logs and reruns
in `flaky-log.tsv`, Dec 3 to 17. All are `farcooler-daemon` unless named. The
first 200 are in [`data/rust-slowest-200.tsv`](data/rust-slowest-200.tsv).

| # | Test | Median (max) | Failed | Keep, cut or merge, and why |
| --- | --- | --- | --- | --- |
| 1 | `gate_tests::a_claude_reviewer_without_a_verdict_settles_when_idle_or_exited_or_at_the_step_deadline` | 31.0 (32.8) | never | **Keep; move it to the test clock.** Its `background-timeout` case waits out a real 20 s process timeout (`gate_tests.rs:16`). **Merge in** `an_agent_that_never_gives_a_verdict_…` (section 5, #9): both are "a reviewer with no verdict" in one table. |
| 2 | cli `a_remote_runner_is_reached_over_plain_ssh::runner_install_puts_a_working_runner_on_a_bare_host_over_plain_ssh` | 19.8 (30.3) | 16 fails, 8 reruns (Dec 9-11, none since) | **Keep.** It's the only end-to-end install of a runner over a real sshd: one journey, one test. |
| 3 | `watch::answer_wake::tests::agent_start_tests::no_enter_where_the_cursor_never_reaches_the_answer` | 19.4 (20.0) | never | **Merge** with #5 into one first-run-prompt table on `FakeRunner` and the test clock. The refusal only comes after `seen_within` gives up in real time (`watch/agent_start.rs:291`). Keep one real-tmux case in `tmux_runner::contract`. |
| 4 | `workflow_runtime::process_logs::tests::workflow_get_with_a_long_history_carries_live_tails_only` | 17.9 (25.7) | 2 fails, 1 rerun | **Keep** (the Nov 16 frame-cap bug, ov-1298). The time goes on seeding 420 runs with 80 KB of log each. Seed them in one transaction, as ov-1883 did for large boards. |
| 5 | `…agent_start_tests::trust_folder_moves_to_yes_on_the_2026_12_prompt` | 16.5 (17.0) | never | **Merge** with #3. |
| 6 | `workflow_runtime::coding_remote_tests::a_download_that_outlasts_its_limit_fails_the_ticket_with_a_sentence` | 16.5 (17.2) | never | **Keep; shorten the wait.** `slow_pack(&r, 30)` makes git outlast a real limit twice, once for the retry. Read the limit from the effect clock, or give the test a 1 s limit. |
| 7 | `workflow_runtime::fold_trees_tests::a_cancelled_group_keeps_its_output_until_the_running_effect_settles` | 16.1 (17.3) | never | **Keep.** Its retry is already on the test clock (ov-1879). The time is `building_group`: real git and a real build step. Seed the built group from a template, as ov-1852 did for git. |
| 8 | `workflow_runtime::coding_native::pane_contract::a_landing_gate_keeps_a_native_builds_pane_until_it_resumes_and_finishes` | 15.0 (15.8) | 36 fails, 15 reruns, all before Dec 12 | **Keep; merge #9 into it.** It was the most-failed test until ov-1882 moved it to the fake runner, and it has been steady since. The remaining 15 s is a real gate step's wait. |
| 9 | `…coding_native::unread_tests::a_native_builder_pauses_and_finishes_during_a_gate_without_probe_injection` | 14.1 (15.0) | 38 fails, 15 reruns, all before Dec 12 | **Merge** with #8: the same scenario, a native build held across a landing check. One table with two rows: the pane is kept, and the build pauses and resumes. |
| 10 | `it agent_rows_over_every_transport::rows_page_follow_and_survive_a_restart_on_every_transport` | 13.9 (14.0) | 2 fails, 1 rerun | **Keep.** It's the one wiring test per transport (the ov-1886 owner map). It restarts a real daemon on each transport. |
| 11 | `…coding_native::idle_tests::an_idle_builder_with_an_unfinished_step_is_told_to_finish_it_and_does` | 13.7 (16.6) | 2 fails, 1 rerun | **Merge** with `an_idle_builder_is_told_to_finish_only_once` (section 5, #7): told once, then finishes. That one waits a real 5 s; put both on the clock. |
| 12 | `…coding_native::review_pause_tests::a_review_that_starts_during_a_gate_waits_for_its_end_and_keeps_its_whole_time` | 13.0 (13.7) | never | **Keep; move it to the test clock.** It runs `sleep(LIMIT + 1 s)` with a real 10 s `LIMIT`. |
| 13 | `gate_tests::a_review_runs_with_the_model_its_changed_paths_earn_and_the_workflows_words` | 12.2 (15.8) | never | **Keep** (routing reviews by path is a product rule). It builds three `three_gates` runtimes, which could be one runtime with three items. **Merge in** `the_review_route_reads_the_real_diff_…` (section 5, #1). |
| 14 | `it a_ticket_shows_its_pr_stage::an_update_that_leaves_the_state_alone_does_not_wake_the_watch` | 11.1 (11.2) | never | **Keep; inject the poll floor.** It sleeps `floor + 2 s` twice, then 3 s and 0.8 s. **Merge in** `the_watch_reads_nothing_until_…` (section 5, #2): same file, same fixture. |
| 15 | rtc `a_network_change_restarts_ice::a_busy_session_held_carries_bytes_at_once_when_moved` | 10.9 (11.5) | never | **Keep.** It runs real ICE timers (3 s and 8 s), and only real WebRTC proves a moved session carries bytes at once. Lower the timers through the test config if the library allows it. |
| 16 | `…answer_wake::tests::notice_wait_tests::a_runner_notice_left_by_a_long_turn_is_sent_when_it_ends` | 10.5 (10.6) | never | **Keep; move it to the test clock** on `FakeRunner`. A stand-in agent turns for about 6 s of real time. ov-1851 moved the compose waits; the notice waits are next. |
| 17 | `tmux_runner::contract::a_steps_launch_takes_only_its_holds_ready` | 10.3 (10.3) | 8 fails, Dec 14 | **Keep.** It's a contract test against real tmux and the fake, and real-time races belong in exactly this kind of test. The failure was a test bug (socket path over `SUN_LEN`, fixed in `4e689e099`). |
| 18 | `it a_read_fills_pr_state_without_waiting_for_github::a_read_answers_from_memory_and_the_fill_arrives_as_an_event` | 9.3 (9.4) | never | **Keep; shorten the stub's delay.** The test is about order: the read answers first and the fill comes later. A shorter GitHub-stub delay proves the same order. |
| 19 | `it a_forced_command_still_streams::twenty_idle_panes_opened_and_closed_on_one_connection_all_open` | 8.7 (8.8) | never | **Keep it here and settle which layer owns the rule.** Twenty panes over a real sshd forced command. The fake-daemon walk also checks that 12 panes hold at most 8 of sshd's 10 channels. Pick one layer in `docs/test-owners.md`, and keep this cheaper, exact one. |
| 20 | `workflow_runtime::process_logs::tests::engine_and_scripts_read_boards_that_exceed_the_frame_without_previews` | 8.6 (12.0) | never | **Keep** (a frame-cap rule). Seed the board in one transaction, as in #4. |

**Summary of the 20:** cut none. Merge #3 with #5, #8 with #9, and #11 with
its pair. Move #1, #6, #12, #14, #16 and #18 off real time. Speed up the
seeding of #4, #7 and #20. These are the most expensive tests, and nearly
every one guards a rule or a past bug. They cost time because of fixed waits,
not because they're redundant.

## 5. The 20 costliest tests that never failed

These are the costliest tests outside section 4 that never failed in a
landing-check log, a `flaky-log.tsv` rerun or main's CI, Dec 3 to 17. The
cutover matrix counts once.

Some numbers for scale: 8,119 of the 8,205 Rust tests never failed in the two
weeks, and they cost 2,595 of the 2,841 test-seconds. "Never failed" can't
pick out the useless tests on its own: most good tests fail rarely. The
question is what each test's failure would protect.

| # | Test | Median (max) | Keep, cut or merge, and why |
| --- | --- | --- | --- |
| 1 | `gate_tests::the_review_route_reads_the_real_diff_and_the_review_and_its_gate_both_decide` | 8.4 (9.6) | **Merge** into section 4 #13's route table, on one runtime. |
| 2 | `it a_ticket_shows_its_pr_stage::the_watch_reads_nothing_until_a_ticket_enters_review_and_a_ticket_kicks_once_in_fifteen_seconds` | 8.1 (8.2) | **Merge** with section 4 #14. It has real 4 s and 3 s sleeps. |
| 3 | `gate_tests::a_reviewer_that_leaves_files_in_the_worktree_never_leaves_its_step_uncertain` | 7.5 (9.3) | **Keep** (an uncertain step blocks a landing). It builds four `three_gates` runtimes; make it one table on one runtime. |
| 4 | `…coding_native::recovery_tests::ov1425_publications_carry_compatible_runs_and_restart_other_runs` | 7.4 (21.9) | **Keep** (the ov-1425 bug). Its slowest run is three times its median, so it waits on load. Move it to the clock. |
| 5 | `it a_cutover_survives_every_crash::*` (72 tests, 306 s together; `commit_after_permit` is 7.2) | ~4 each | **Cut from the per-push run; keep it on change and nightly.** The matrix kills a real `farcoolerd` at every durable boundary of the one-time engine cutover. It never failed. The cutover code changed in 7 commits in two weeks. On push, keep `every_boundary_has_its_tests` and one boundary per stage list (hold, both, lift). Run the whole matrix nightly and whenever `crates/store/src/engine_cutover*`, `crates/daemon/src/cutover_*` or the test changes. That takes 68 tests off each push. |
| 6 | rtc `a_network_change_restarts_ice::a_session_whose_path_failed_is_held_for_the_page_to_move` | 7.2 (7.4) | **Keep** (real ICE, as section 4 #15). It asserts something different from #15. Lower the timers. |
| 7 | `…coding_native::idle_tests::an_idle_builder_is_told_to_finish_only_once` | 7.1 (7.4) | **Merge** with section 4 #11. It sleeps a real 5 s. |
| 8 | `workflow_runtime::coding_tests::review_limit_keeps_the_finding_and_retries_engine_work` | 6.9 (13.4) | **Fold** its family of four `review_limit_keeps_the_…` tests, which share one fixture, into one table. |
| 9 | `gate_tests::an_agent_that_never_gives_a_verdict_fails_the_run_and_one_that_rejects_stops_it` | 6.8 (8.9) | **Merge** with section 4 #1. |
| 10 | `…coding_native::pane_contract::ov_1512_a_long_brief_opens_the_build_and_review_panes` | 6.8 (10.6) | **Keep** (the ov-1512 bug). It's about pasting long input, so it belongs in `tmux_runner::contract`, which runs on both runners. Move it there. |
| 11 | `coding_verbs_tests::a_ci_wait_waits_on_every_workflow_it_names_that_the_push_started` | 6.8 (15.4) | **Keep.** It's the wait every landing goes through. After the clock (ov-1879) the rest of its time is a real push to a bare remote. |
| 12 | `claude_sign_in::tests::a_late_finish_ends_an_expired_sign_in` | 6.8 (7.4) | **Keep; inject the expiry.** It waits for a real 5 to 6 s expiry. |
| 13 | `pr_review::tests::a_read_that_goes_stale_announces_the_drop_once` | 6.7 (6.8) | **Keep; move it to the clock.** It waits out a real `STALE_AFTER_MS`. |
| 14 | `coding_verbs_tests::fold_retries::prelaunch_gate_enospc_retries_boundedly_without_split_or_rework` | 6.6 (16.7) | **Merge** with `enospc_during_cherry_pick_retries_the_fold_…` (4.7 s) into one ENOSPC table. Both test one rule: a bounded retry with no split and no rework. This one took 30 s on Dec 10. |
| 15 | `…answer_wake::tests::mid_turn_tests::a_queue_that_never_shows_the_message_is_unconfirmed` | 6.5 (7.0) | **Keep; move it to the clock.** It waits `QUEUE_SETTLES` (3 s) twice. The `mid_turn` tests weren't part of ov-1851's conversion. |
| 16 | rtc `a_reloaded_page_keeps_its_connection::a_kept_stream_is_not_kept_past_what_ended_it_before` | 6.5 (6.8) | **Keep.** No stream may outlive the thing that ended it. Lower its real 3 s timers. |
| 17 | `landing_templates_tests::a_per_ticket_push_template_lands_each_ticket_on_its_own` | 6.5 (7.4) | **Keep**, one test per template kind. It pushes for real to a bare remote. |
| 18 | `coding_verbs::inherited_ci::tests::a_red_main_only_fails_the_ticket_that_broke_it` | 6.5 (9.2) | **Merge** #18, #19 and #20 with `an_inherited_failure_in_the_linux_rtc_step_still_lands` (4.5 s) into one inherited-CI table on one fake CI run. That's four fixtures and about 24 s now, against one fixture after. |
| 19 | `coding_verbs::inherited_ci::tests::every_failing_test_step_in_a_job_is_named_in_the_landing_note` | 6.4 (8.5) | **Merge**, as #18. |
| 20 | `coding_verbs::inherited_ci::tests::an_inherited_single_test_failure_still_lands` | 6.4 (8.9) | **Merge**, as #18. |

**Across sections 4 and 5:**

- Cut from each push: the cutover matrix, 68 tests, which still run on
  change and nightly.
- Merges: 10 merge groups that remove about 14 tests.
- Off real time: 12 tests.
- Nothing deleted outright.

A sweep for name families finds 28 more groups of three or more tests in one
module that share the first four words. Folding them would remove 74 tests
worth 77 test-seconds.

## 6. Options for the next cut

Today a landing waits a median of 9.1 minutes for its landing check and 15.2
for main's CI. The test runs in the landing check are short (median 39 s), so
the check's minutes are mostly builds. CI's minutes are mostly the walk jobs.
Since ov-1890, CI's critical path is "Web bundles" (ends at 4.0 min), then
"Web walks on a fake daemon" running six walks one after another (ends at
16.6), then "Web" (16.9). Other jobs end at:

- Web workday walks: 12.4
- Linux runner: 10.8
- Relay: 9.5
- Web browser checks: 9.0
- Web tests: 7.9
- Rust tests: 7.4

### A. Take the walks off CI's critical path (recommended)

1. **Split "Web walks on a fake daemon" into two parallel jobs**, balanced by
   time:
   - Job 1: the path walk (221 s), sleeping and reconnecting (138 s) and
     choosing a runner (28 s).
   - Job 2: enrolling a device (97 s), chatting (76 s) and Needs you (63 s).
   - Each job adds about 110 s of setup: browsers, example build, npm,
     cache and toolchain.
2. **Split "Web workday walks" in two:**
   - Joining (130 s), runner connect (38 s) and the device walk (26 s).
   - The ticket walk (112 s) and the idle page and restart walk (82 s).
3. **On each push, run the path walk in Chromium only.** WebKit and Firefox
   move to the nightly run, and run on any change to the web client's
   transport and connection files. Reuse the `web-gate-inputs.py` selection.

- **Minutes saved:**
  - CI wall time from 16.9 to about 11 min. The Linux runner job (10.8)
    becomes the last to end.
  - A landing's CI wait drops by about 5 min from its 15.2-min median. At
    about 20 landings a day, that's roughly 100 landing-minutes a day.
  - It costs about 4 more runner-minutes per CI run for the extra setups,
    less the two browsers dropped from the path walk.
- **Confidence kept:**
  - Every journey still runs on every push.
  - All four product catches of the two weeks were Chromium walks or Rust
    tests, so all four are kept.
  - Lost on push: WebKit and Firefox on one walk. Neither failed once in two
    weeks, at a landing check or on CI, and both still run nightly.
- **Test count:** unchanged, apart from two browser runs of one walk on each
  push.

### B. Move fixed waits onto the test clock, and run the matrix on change (Rust)

1. Move the 88 steady tests of 3 s or more (575 test-s) onto the effect clock
   or `FakeRunner`, starting with the ones in sections 4 and 5. Keep one
   real-time case per kind of wait in `tmux_runner::contract`.
2. Run the cutover crash matrix on change and nightly (section 5, #5).
3. Make the merges in sections 4 and 5, and fold the 28 name families.

- **Minutes saved:**
  - Rust test-seconds from 2,949 to about 2,100 to 2,200 (25 to 30% less).
  - CI's slowest Rust shard from 4.3 to about 3.2 min. That saves no CI wall
    time, because Rust ends at 7.4 min, before the walks.
  - Landing checks that run the daemon area (71% of them since Dec 14):
    nextest p90 from 389 s to about 270 s. The median, 39 s, barely moves.
    That's about 0.5 to 1 min per landing on average.
- **Confidence kept:**
  - The same assertions. The risk is a race that only shows in real time,
    which the contract tests keep.
  - A cutover regression made in cutover code still runs the matrix on that
    push. One that reaches the cutover through other code waits for the
    nightly run, up to 24 h.
- **Test count:** about 170 fewer per push (8,205 to about 8,035).

### C. Prove, then delete, and budget the growth (count)

1. Per-test unique coverage and unique mutant kills, run with
   `scripts/test-proof.py` on GitHub (never on carson). Cover the largest
   Rust modules by count: `answer_wake` (474), the cli binary tests (639),
   `service` (264), `people` (127) and `rpc_over_socket` (91). Delete every
   test that covers no line and kills no mutant on its own (rule (c) of
   ov-1805).
2. A growth budget: when a ticket adds tests to a module over a set size, it
   folds or deletes as many, the way `test-floor-check.py` works but upside
   down.

- **Expected yield, from evidence:**
  - ov-1805 applied the same rule to about 3,000 tests in store, core,
    protocol, ceremony, rtc, web and relay, and deleted 35 of them (1.2%).
  - At three to five times that rate in the daemon, expect 100 to 300 tests.
  - Minutes saved: about 0. The 5,444 Rust tests under 0.1 s cost 103
    test-seconds between them.
- **Confidence kept:** proven, since no unique line or mutant is lost. It
  costs GitHub runner hours.
- **What only C changes:** the trend. Since Dec 9, Rust gained about 36 tests
  a day net and web vitest about 29.

### Recommendation: A

- **A saves the most minutes per landing:** about 5 of the 24 a landing now
  spends waiting on tests. It loses no catch the data shows, and it's two or
  three small CI tickets.
- **B is worth doing next for the tail and for flakes.** Its cheapest part,
  taking the cutover matrix off each push, can land on its own. It barely
  moves a landing's median wait.
- **C is the only option aimed at the count, and the data argues against
  expecting much from it.** The count doesn't cost minutes, the redundancy is
  low (ov-1805), and it has two weeks without a product catch on main to set
  against. If the owner wants the count itself to fall, use C's growth budget:
  a deletion sweep won't give "far fewer".

## 7. Follow-up tickets for A

1. **CI: two walk jobs on a fake daemon.**
   - Split by measured time, as in A.1, and keep `needs:` on Web bundles.
   - Report CI wall time over five green runs before and after.
2. **CI: two workday walk jobs.**
   - Split as in A.2, with the same report.
3. **CI: the path walk in Chromium on push; WebKit and Firefox nightly and
   on transport changes.**
   - Name the files that select the three-browser run, and add the nightly
     job.
   - Show one run of each kind.
4. **(From B, can go any time.) The cutover crash matrix runs on change and
   nightly.**
   - On push, keep `every_boundary_has_its_tests` and one boundary per stage.
   - Path-gate the whole matrix on the cutover files.
5. **(Measurement, for the next review.) Log test failures that happen
   during builds.**
   - Builders' own test runs catch most regressions, and nothing records
     them. Log each failure the way `flaky-log.tsv` does, so the next review
     can count what unit tests catch before a landing check.

## 8. Limits of this data

- Builders' own test runs aren't logged (section 3), so the catch counts
  cover what landing checks and main's CI add, not everything the tests find.
- The logs of 34 rejections from Dec 3 to 6 were written on the Mac runner,
  which has since been removed. Those rows are labelled from the receipt's
  brief and the repair commit.
- The labels are judgement calls. Each row of `data/rejections.tsv` names its
  repair commit, so they can be checked one by one.
- Per-test times are GitHub runner times, 8 runs a side. Landing-check times
  are carson's.
- `landing-timing.py` approximates its stages from receipt times; its notes
  say how.

## Appendix: how the numbers were made

The scripts in [`src/`](src/) are the ones that made this report. They read
the receipts and output directories under
`~/.local/share/farcoolercanary/workflow` read-only. GitHub data was fetched
read-only with `gh api` into a working folder under `$FARCOOLER_BUILD_DIR`.

- `gates.py`: collects the landing-check receipts written since Dec 3.
- `rej.py`: names each rejection's failing step and tests.
- `repair.py`: matches each rejection to its tickets' repair commits.
- `labels.py`: the hand labels.
- `fails.py`: names the failing tests in main's failed CI jobs.
- `failset.py`: makes the set of every Rust test that failed anywhere.
- `rust2.py`: Rust counts and test-seconds per CI run.
- `jobtimes.py`: CI job and step times by window.
- `gatetimes.py`: landing-check wall, job and step times by window.
