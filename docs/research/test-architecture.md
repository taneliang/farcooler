# Test architecture: fewer tests, same confidence (ov-1790)

Research only. This changes no test and no gate script. The owner picks an
option, and the follow-up tickets at the end do the work.

**Short version.** The test count isn't what makes the gate slow or flaky;
one style of test is. `farcooler-daemon` holds 4,370 of the ~8,000 Rust
tests but 88% of the Rust test time. 60 of the 74 tests the gate had
to rerun in the last 14 days are daemon tests. All but one of the 74 start
real tmux, git, child processes, sockets or a `farcoolerd`, or wait on the
wall clock.

**Recommended: option B.** Give the daemon one fake runner and one test
clock, and keep real tmux and real daemons for a small contract suite and
one end-to-end walk per user journey. Fold near-duplicates into tables
while doing it.

Estimate: about 2,000 fewer Rust tests, 4 to 8 minutes off the gate's
23-minute median, and most of today's reruns gone. The proof is to replay
the last 60 fix commits against the new suite, plus a coverage diff per
module.

---

## 1. Where the data comes from

- Gate logs: every `~/.local/share/farcoolercanary/workflow/output-wf1-*/`
  directory changed between Nov 26 and Dec 10 2026. That's 529 directories
  and 287 complete gate runs (a run counts as complete when it has Rust
  timings). Each directory has `<job>-timings.jsonl` (one row per step) and
  the nextest output (`rust-*.log`), with each test's time.
- Flakes: every `flaky-log.tsv` in the directories changed Nov 26 to Dec 10
  (Pacific), plus the history of `.config/quarantine.txt`. This tally
  takes in 18 directories, 10 of them complete runs, that finished late on
  Dec 10 after the timings were read, so it counts 297 runs, not 287.
- Patterns: reading the test code on this branch (`fdd9c29f2`).
- No suite was run for this report.

Times are medians over the runs that ran the step. The *p90* is the 90th
percentile. A step only shows up in a run that selected it, so the counts
differ.

## 2. Inventory

### 2.1 Gate wall time

The Mac app, its Swift tests, tailcat and the Go tunnel were removed on
Dec 5 and 6 (`9881b3eb0`, `2df33f7c0`). The numbers below are for the gate
as it is today: the 91 runs from Dec 7 to Dec 10. The jobs run in
parallel, and the wall time runs from the first job's start to the last
job's end:

- **median 23 min**, p25 16, p75 29, p90 39
- the last job to finish: Web 59 times, Rust 31, rust-lints 1

Over all 14 days, with Swift and tunnel still in the gate, the median was
26 min.

The ticket's 40 to 90 minutes for a landing check includes time these logs
don't measure: waiting for the heavy lock, setting up the tree, and the
review and land steps. Tests can only shrink the jobs below.

Wall time per job (minutes):

| Job | Median | p90 |
| --- | --- | --- |
| rust | 20.6 | 29.4 |
| web | 19.5 | 36.1 |
| wire | 8.2 | 12.7 |
| rust-lints | 6.7 | 8.0 |
| relay | 4.3 | 5.7 |
| site | 0.5 | 0.7 |
| doc-comments | <0.1 | <0.1 |

**A big share of this is compiling, not testing.** The Rust job's test
archive build (`rust-archive.sh`) takes 474 s, against 715 s for running
nextest. Web's wasm `cargo check` takes 491 s. Workspace clippy takes
316 s.

### 2.2 Suites: count and time

**Rust: 7,969 tests in the largest run** (nextest, one process per test,
16 threads in the gate). In total: 8,329 distinct tests ran in 14 days,
6,431 of them unit tests and 1,898 integration tests in 168 test binaries.

| Crate | Tests | Test-seconds |
| --- | --- | --- |
| daemon | 4,370 | 5,943 |
| client | 606 | 324 |
| store | 701 | 152 |
| cli | 790 | 145 |
| rtc | 49 | 52 |
| tmux | 107 | 45 |
| workflow | 307 | 21 |
| core | 794 | 18 |
| 11 others | 405 | 21 |

*Test-seconds* is the sum of each test's mean time in one full run, about
6,700 s, which 16 threads squeeze into the nextest step's **668 s
median** (715 s from Dec 7 on).

- **5,104 tests take under 0.1 s, and 6,729 under 1 s.** The ones under 1 s
  cost 13.5% of the time, and the ones under 0.1 s cost 2%.
- **The 179 tests with a median above 5 s cost 1,883 test-seconds (28%).**
- The slowest 500 tests cost 57%.
- Inside the daemon, `watch::answer_wake` alone is 480 tests and 897 s, and
  `workflow_runtime` (all modules) is about 2,700 s.

The Rust job's other steps (Dec 7 onward, median s):

- build the test archive: 474 (p90 549)
- the leak-check self-tests: 20 + 12
- doc tests: 4

**rust-lints:** workspace clippy 316 s, then `cargo check --workspace --bins`
45 s (see 3.5), and `quarantine-test.py` 53 s. The five clippy runs
with tailcat features went away with tailcat.

**Web** (services/web): 553 vitest tests in 56 files (`npm test` 102 s),
`cargo test` for `crates/web` 61 s, the wasm check 491 s, and two
`test-module.sh` runs (220 + 166 s). Then come the browser checks and
walks, 39 scripts under `services/web/test/browser/`:

- `csp-check.mjs` on the fake daemon, 170 s
- `sleep-check.mjs`, 137 s
- the web-walks (rtc-walk in three browsers, the workday walks, the
  connect walk), 285 s
- `ticket-check.mjs`, 55 s
- `budget-check.mjs`, 22 s
- `frame-check.mjs`, 12 s
- chat, split, shell, gallery and pins checks, 3 to 15 s each

**Relay:** 794 vitest tests in 28 files (`relay.test.ts` alone holds 344).
`npm test` takes 243 s now; it was 27 s before Dec 7.

**Site:** 156 tests in 13 files, about 13 s.

**Wire:** about 50 lints and script self-tests. Most take under 2 s, but
three cost 6.6 minutes between them: `lane-gate-lifetime-test.py` 171 s,
`lane-gate.py --self-test` 118 s and `gate-test-fixture-test.py` 108 s.
`gate-evidence-test.py` 70 s and `engine-gate-test.py` 53 s run when their
inputs change.

**CSP/budget:** `csp-check.mjs` 170 s, `budget-check.mjs` 22 s,
`size-gate.mjs` under 1 s.

### 2.3 The 20 slowest tests

The median over the runs that ran the test (seconds), then the slowest run
in brackets. All are in `farcooler-daemon` unless named.

1. `rpc_task_summaries::tests::a_large_boards_first_read_is_small_and_done_is_paged`
   112 (472)
2. `tests/a_runner_moves_to_a_new_machine`
   `a_moved_runner_starts_reads_its_board_and_lands_a_ticket` 52 (89)
3. `workflow_runtime::coding_verbs_tests::enospc_during_cherry_pick_retries_the_fold_without_split_or_rework`
   34 (114)
4. `watch::plan_layer::landing_changed_tests::an_announce_on_a_board_of_hundreds_of_failed_groups_costs_the_caller_nothing`
   31 (92)
5. `coding_verbs_tests::prelaunch_gate_enospc_retries_boundedly_without_split_or_rework`
   30 (102)
6. cli `tests/a_remote_runner_is_reached_over_plain_ssh`
   `runner_install_puts_a_working_runner_on_a_bare_host_over_plain_ssh`
   27 (59)
7. `watch::answer_wake::tests::agent_start_tests::no_enter_where_the_cursor_never_reaches_the_answer`
   23 (46)
8. `gate_tests::a_claude_reviewer_without_a_verdict_settles_when_idle_or_exited_or_at_the_step_deadline`
   22 (78)
9. `coding_verbs_tests::a_ci_wait_waits_on_every_workflow_it_names_that_the_push_started`
   22 (93)
10. `gate_tests::a_review_runs_with_the_model_its_changed_paths_earn_and_the_workflows_words`
    22 (67)
11. `coding_native::idle_tests::an_idle_builder_with_an_unfinished_step_is_told_to_finish_it_and_does`
    22 (117)
12. `answer_wake::tests::agent_start_tests::trust_folder_moves_to_yes_on_the_2026_12_prompt`
    20 (36)
13. `process_logs::tests::workflow_get_with_a_long_history_carries_live_tails_only`
    20 (95)
14. `gate_tests::a_reviewer_that_leaves_files_in_the_worktree_never_leaves_its_step_uncertain`
    20 (49)
15. `coding_native::unread_tests::a_landing_gate_keeps_a_native_builds_pane_until_it_resumes_and_finishes`
    18 (30)
16. `fold_trees_tests::a_cancelled_group_keeps_its_output_until_the_running_effect_settles`
    18 (43)
17. `coding_native::unread_tests::a_native_builder_pauses_and_finishes_during_a_gate_without_probe_injection`
    18 (29)
18. `coding_red_base_tests::a_real_red_holds_a_gated_group_and_the_marked_fix_passes_it`
    18 (57)
19. `coding_verbs::inherited_ci::tests::an_inherited_failure_in_the_linux_rtc_step_still_lands`
    17 (70)
20. `coding_remote_tests::a_download_that_outlasts_its_limit_fails_the_ticket_with_a_sentence`
    17 (28)

Apart from 2 (a daemon integration test) and 6 (a cli integration test),
all 20 are daemon unit tests. They behave like system tests, though: each
starts real git repositories, tmux panes or child processes. Their slowest
run is 1.6 to 5 times their median, about 3 times in the middle of the
range. A spread like that means the test is waiting on a busy machine, not
computing. Outside the Rust suite,
the slowest single checks are `csp-check.mjs` (170 s), `sleep-check.mjs`
(137 s) and `lane-gate-lifetime-test.py` (171 s).

### 2.4 Retried and quarantined in the last 14 days

**Quarantine.** `.config/quarantine.txt` held two entries during this
window, both removed on Dec 5 (`ed340d5c0`, ov-1670) after renewals on
Nov 29 (`21ba36ca1`):

- `farcooler-daemon workflow_runtime::coding_tests::workflow_coding_two_tickets_start_with_different_models_and_each_build_launches_its_own`
  (ov-1220)
- `farcooler-daemon git_sandbox::alone::a_planted_hook_is_refused_with_the_pins_off`
  (ov-1248)

It is empty today.

**Gate retries.** `scripts/gate-flaky.py` reran a failed test 309 times.
That was 74 distinct tests, in 74 of the 297 complete runs (one run in
four): 23 rerun three times or more, 8 twice and 43 once.
By test, with the number of reruns and the dates of the first and last
(UTC, as the log writes them):

- **41×** (12-08..12-11) daemon `yielding::tests::a_builder_counts_the_time_a_gate_held_it_and_not_its_hand_pause`
- **22×** (12-08..12-11) client `ffi::rows_phone_tests::an_app_pages_follows_and_pages_again_after_a_restart`
- **21×** (12-08..12-11) client `ffi::rows_phone_tests::a_runner_offers_rows_with_no_setting`
- **15×** (12-08..12-11) daemon `coding_native::unread_tests::a_landing_gate_keeps_a_native_builds_pane_until_it_resumes_and_finishes`
- **15×** (12-07..12-10) client `session::workflow::tests::socket::workflow_session_socket_effectful_approval_retry_does_not_reexecute`
- **15×** (12-07..12-10) client `against_a_real_daemon` `a_permission_denied_from_the_mac_says_so_to_the_model`
- **13×** (12-07..12-10) client `against_a_real_daemon` `a_permission_answered_from_a_phone_reaches_the_held_hook`
- **13×** (11-27..12-11) daemon `workflow_service_over_socket` `workflow_service_admitted_ci_recovers_original_bundle_after_reconfiguration`
- **12×** (12-07..12-11) client `against_a_real_daemon` `a_held_ask_reaches_needs_you_as_the_shared_fixture_spells_it`
- **12×** (12-07..12-10) client `against_a_real_daemon` `a_permission_answered_at_the_keyboard_releases_the_held_hook_and_the_phone`
- **12×** (12-08..12-11) daemon `coding_native::unread_tests::a_native_builder_pauses_and_finishes_during_a_gate_without_probe_injection`
- **11×** (12-07..12-11) client `session::workflow::tests::socket::workflow_reasoned_socket_selection_loss_and_reconnect`
- **9×** (12-09..12-11) daemon `answer_wake::tests::compose_held_tests::a_whole_read_between_tears_restarts_the_cap`
- **8×** (12-09..12-11) cli `a_remote_runner_is_reached_over_plain_ssh` `runner_install_puts_a_working_runner_on_a_bare_host_over_plain_ssh`
- **5×** (12-07) daemon `coding_verbs_tests::automatic_settle::an_uncertain_push_settles_automatically_from_the_bare_target`
- **5×** (12-10..12-11) daemon `compose_pending_tests::a_resumed_wait_keeps_the_deadline_it_was_queued_with`
- **3×** (12-02..12-07) daemon `native_control::tests::a_native_pause_freezes_processes_and_the_steps_deadline_then_resumes_the_same_pane`
- **3×** (12-09..12-10) rtc `a_stopping_runner` `the_relay_link_refuses_and_closes_once_the_door_shuts`
- **3×** (12-07..12-10) daemon `build_cleanup_tests::pane_echo_stays_under_100ms_during_cleanup`
- **3×** (12-03..12-10) daemon `coding_setup_rerun_tests::nov16_runner_outage_reruns_2895s_ci_while_2924_lands`
- **3×** (12-07..12-09) daemon `engine_stuck::tests::a_build_on_the_trust_question_is_listed_with_it_before_any_hook`
- **3×** (12-08..12-11) daemon `task_ops::tests::a_long_board_lists_within_the_frame_cap`
- **3×** (12-08..12-10) daemon `yielding::tests::a_native_gate_pauses_only_the_builder_and_preserves_a_manual_pause`

Eight tests were rerun twice:

- the two cli `plan_large_board` tests
- daemon `rpc_task_summaries::tests::a_large_boards_first_read_is_small_and_done_is_paged`
- daemon `plan_layer_over_the_socket`
  `the_boards_wire_reads_are_the_same_bytes_without_the_layer`
- daemon `deliver_tests::workflow_notice_tests::workflow_notice_native_unproved_group_cleanup_keeps_original_unknown`
- daemon `coding_native::tests::workflow_native_steering_continues_the_same_codex_and_claude_session_before_settlement`
- daemon `coding_native::unread_tests::four_native_builders_keep_their_panes_through_a_landing`
- daemon `script_hooks_tests::script_hooks_restart_mid_call_recovers_receipt_or_spends_one_retry`
  (twice on 11-27)

43 tests were rerun once: 41 daemon tests (25 in `workflow_runtime`,
mostly `coding_native`, `build_cleanup_tests` and `script_hooks_tests`;
5 in `watch`; 7 in integration binaries; one or two each in
`effect_runner`, `git_lfs` and `stream_end`), one client
`against_a_real_daemon` test and one `farcooler-tmux` test. They are listed by binary and full path in
the [appendix](#appendix-tests-rerun-once).

Every rerun passed alone, usually in a fraction of its first run's time.
The rerun of `a_runner_offers_rows_with_no_setting` took 0.3 s against a
first run of 10.3 s. **These aren't logic bugs. They are tests that lose a
race with a busy machine.**

**Other failures** (the step failed and wasn't rescued by a rerun), by
count of runs:

- Rust test step 25
- `csp-check.mjs` 13
- `shared-core-lint.py` 12
- relay `npm test` 11
- `daemon-layers.py --self-test` 11
- workspace clippy 11
- `file-size-budget.py --self-test` 10
- `lane-gate.py --self-test` 10

Some of these are real catches. They show where a landing loses time when
it fails.

## 3. The patterns behind the bulk

Five patterns explain most of the count and nearly all of the time and
flakes. They are listed by how much they cost. Paths are under `crates/`
unless they start with `services/` or `scripts/`.

### 3.1 Real tmux, processes and daemons where a fake would prove the same

This is the biggest cost by far. There is no fake runner, no fake agent and
no in-memory process table. Every slow daemon module stacks its own
fixture on fixtures that do the real thing:

- `daemon/src/test_support.rs`: `fixture()`, `short_fixture()` and
  `two_daemons()` `git init` a real repository, open the `Service` and
  start a private tmux server. 103 files use it.
- `daemon/src/workflow_runtime/coding_tests.rs:20`: `configured(review,
  mode)` adds a Python `adapter.py` agent driven by `MODE`. One mode is a
  30 s `time.sleep`. 39 files and about 100 calls use it;
  `configured(false, "pass")` alone appears 73 times.
  Since ov-1860 its stages run in-process through the command-runner seam
  (`command_runner.rs`, `scripted_adapter.rs`); only the modes in
  `PROCESS_MODES` and `LANDER_PROCESS_MODES`, which test the owned
  process itself, still run `adapter.py`.
- `coding_native_tests.rs`: `native_in` added real tmux and an
  `interactive.py` PTY agent on a real Unix socket. Since ov-1859 its steps run
  on `FakeRunner` with one scripted agent (`scripted_agent.rs`), except in tests
  that call `on_tmux`. The hook sockets and git are still real.
- `watch/answer_wake/tests.rs:85`: `board()` runs a Perl stand-in
  (`stand_in.pl`) in tmux panes. This module alone is 480 tests and 897
  test-seconds.
- `yielding/tests.rs:7`: `builder()` spawns `sh -c "sleep 60 & sleep 60"`
  and reads its state with `ps`.

76 `*test*.rs` files under `daemon/src` and 22 under `daemon/tests`
mention tmux.

Outside the daemon, about 45 tests start a real `farcoolerd` through
`test/daemon_binary.rs`:

- `client/tests/against_a_real_daemon.rs` (31 tests)
- `client/src/ffi/rows_phone_tests.rs`
- `client/src/session*.rs`
- `cli/src/daemon_link.rs`
- `cli/tests/a_remote_runner_is_reached_over_plain_ssh.rs`, which also
  needs a real sshd

Those real-daemon files produced 8 of the 74 flaky tests, three of them
in the top seven.

`client/src/session/workflow/tests/socket.rs` builds the daemon's
`Service` in-process instead. It is still flaky: two of its tests were
rerun 26 times between them. It runs the real effect executor and polls
with 10 ms sleeps (lines 152 and 223). So an in-process service alone
doesn't fix flakiness. It needs the test clock and the fake runner too.

Fakes do exist, but there is no shared one. About 25 ad-hoc fakes are
scattered around:

- about 21 files that bind their own `UnixListener` as a stand-in daemon
- `FakeLink` three times, plus `Fake`, `FakeRunner`, `FakeRelay`,
  `FakeHost` and `FakeUdp`
- `daemon/tests/support/in_process.rs`, which cli tests pull in by `#[path]`
- `crates/web/examples/fake_daemon.rs` for the browser walks
- the JS stubs `shell-server.ts`, `fc-web-stub.ts` and `rtc-stub.mjs`

`daemon/tests/` alone has six separate `async fn start` helpers.
`rpc_over_socket.rs:84` has its own `start(scope)` that starts its own tmux
server.

### 3.2 Wall-clock and timing assertions

In `daemon/src`, 599 lines sleep. In the daemon's test files: 63 asserts
on `elapsed()`, 132 `for _ in 0..N` polling loops and 165 `timeout(`
calls. Only 17 files use paused or fake time. Outside the daemon: 149
sleeps and 28 `elapsed` asserts in Rust, and 33 "within N ms" asserts in
TS.

The gate's most-rerun test is a clean example:
`daemon/src/yielding/tests.rs:403`
`a_builder_counts_the_time_a_gate_held_it_and_not_its_hand_pause` sleeps
300 ms of real time with a real child process. It then asserts that the
hold measured `>= 300 ms && < 550 ms`. On a loaded gate that 250 ms window
fails, and it did 41 times in four days.

Others:

- `build_cleanup_tests.rs:1195` `pane_echo_stays_under_100ms_during_cleanup`
- `coding_native_idle_tests.rs:92, 186` (`< 15 s`, `< 20 s`)
- `client/tests/against_a_real_daemon.rs:566` (`< 2000 ms`)
- `cli/src/hook_inbox.rs:291-325`
- `test_support::PANE_PATIENCE`, a 60 s polling ceiling
  (`test_support.rs:151`)
- `answer_wake/tests.rs` `submits()`, which polls 750 times at 20 ms

These tests prove a timing rule with the machine's real clock. A test
clock (tokio's paused time, or a `Clock` passed in) would prove the same
rule exactly, and in milliseconds.

### 3.3 Near-duplicates that differ only in input

Nobody uses `rstest` or `test_case`, so every case is hand-written. The
daemon mostly already uses a helper with one-line wrappers, which removes
the repeated code but not the cost: each wrapper still builds its own git
repo and starts its own agent.

| Cluster | Where | Tests |
| --- | --- | --- |
| `a_crash_after_stage(i, review)` | `daemon/.../coding_tests.rs:426` | 7 |
| `not_success_is_uncertain` and `a_failure_fails` | `coding_tests.rs:382, 393` | 6 |
| `parallel_fixture(fail, parallel)` | `gate_tests.rs:515` | 13 |
| `gradle_reports_cleanup`, `scheduled_cleanup`, `cleanup_lander` | `build_cleanup_tests.rs:567` | 7 |
| Claude/Codex mirror pairs | `answer_wake/compose_tests.rs` and `compose_codex_tests.rs` | 12 |
| `the_migration_is_welcome` | 10 files in `store/src` | 10 |
| `each_rung_narrows_the_one_below_it_*` | `core/src/feed.rs:1582-1674` | 7 |
| an old runner is refused before the wire | cli `plan_tests.rs`, `task_starts_tests.rs` and others; client `ffi/*_tests.rs` | ~19 |
| `engine_cutover_storage_*` and `a_note_cannot_*` | `store/src/engine_cutover/tests/storage_safety.rs`, `migrate.rs:1259` | 10 |
| `an_at_sign_*` | `core/src/redact.rs:676-740` | 4 |

`native(mode)` and `native_agent(mode, agent)` are called 115 times in
`workflow_runtime`, often with the same mode.

### 3.4 The same behaviour asserted at several layers

- **A dirty worktree needs its typed name to be removed.** Tested at the
  service (`daemon/src/service_remove_worktree_tests.rs:30`), the RPC
  (`rpc_scope_tests.rs:171`) and the CLI
  (`cli/tests/removing_asks_for_its_name.rs:152`). The clean case is tested
  twice in the daemon.
- **An adopted tree with changes is refused.** Tested in a unit test
  (`workflow_runtime/named_tree.rs:489`) and over the socket
  (`daemon/tests/workflow_service/adopt.rs:10`). The over-socket file even
  copies the unit fixture (`workflow_service_over_socket.rs:15`
  `configured` is a copy of `coding_tests.rs:20`).
- **A taken named worktree is refused.** Tested in the daemon
  (`workflow_service_over_socket.rs:547`) and in the CLI
  (`cli/src/plan_agent_dispatch_tests.rs:503`).
- **Agent rows.** `client/src/ffi/rows_phone_tests.rs` says in its header
  that the daemon's `tests/agent_rows_over_every_transport.rs` already
  covers the transport. It still starts a real `farcoolerd` and tmux to
  check the FFI's JSON. Its two tests were rerun 43 times in 14 days.
- **A large board.** `cli/tests/workflow_get_large_board.rs` says it is
  "the shape of" a daemon test. `cli/tests/plan_large_board.rs` and
  `daemon/src/task_ops`, `rpc_task_summaries` and `plan_layer` each seed
  hundreds to 1,761 tasks one write at a time. Four of them are in the
  slowest 20 or the flaky list.
- **CSP.** `services/web/test/headers.test.ts` checks the header, and
  `browser/csp-check.mjs` (170 s) checks it again in Chromium. csp-check
  also does the passkey walk, so only the CSP half repeats.
- **Migration order.** Checked by `scripts/migration-lint.py` and its
  self-test, by the ten `the_migration_is_welcome` tests, and by
  `services/relay/test/migrations.test.ts`.

### 3.5 Gate checks that duplicate a test or another check

- `web.yml` runs on every push to main. It repeats `npm test`, the
  `crates/web` `cargo test` and `size-gate.mjs` on the commit that `ci.yml`
  and the landing gate already passed. That costs CI time after landing,
  not landing time.
- `cargo check --workspace --bins` (45 s, `scripts/lane-gate.py:300-315`)
  runs next to `cargo clippy --workspace --all-targets`. It is deliberate
  (ov-1724): it replaced a full build and catches a binary that compiles
  only with dev-dependency features. It is narrow, but it isn't a pure
  duplicate. A `cargo clippy --workspace --bins` in place of the
  `--all-targets` run's bin half could do both.
- `python3 scripts/quarantine-test.py` (53 s, real nextest runs of a
  scratch crate) runs in rust-lints on every landing. That includes the
  ones that touch neither `scripts/quarantine*` nor `.config/`. The list
  has been empty since Dec 5.
- Three gate self-tests run on most landings and cost 6.6 minutes:
  `lane-gate-lifetime-test.py` (171 s), `lane-gate.py --self-test`
  (118 s) and `gate-test-fixture-test.py` (108 s). Other self-tests
  already skip when "nothing it reads changed". These three have input
  sets broad enough that they almost always run.
- `test-leak-check.py --self-test` (20 s) and `tmux-leak-check.py
  --self-test` (12 s) run in the Rust job on every landing.
- `browser/frame-check.mjs` checks some of the same shell layout rules as
  `glacier-shell.test.ts` (21 vitest tests). Exactly how much they overlap
  still needs a case-by-case check.

## 4. Options

Each option gives an estimate of the tests removed, the time saved and the
confidence kept or lost. The time estimates are worked out from the
numbers in section 2, not measured. Each follow-up ticket measures its own
change.

One limit applies to every option. Today the gate's slowest pieces are
compiles, not tests: the test archive (474 s), the wasm check (491 s) and
clippy (316 s). No test refactor touches those, except option B's
integration-binary merge. Web finishes last in two runs out of three, so
cutting only Rust time moves the wall time less than the Rust numbers
suggest.

### Option A: fold near-duplicates into tables

Turn every cluster like the ones in section 3.3 into one test that loops
over named cases, or use `rstest` cases. This is a mechanical change, one
crate at a time.

- **Tests removed:** about 400 to 800 test functions. The clusters found
  so far total about 150; the rest is an extrapolation to the whole
  suite.
- **Gate time saved:** under 1 minute. Each case still pays for its own
  git repo and agent. nextest runs one process per test, so a table runs
  its cases one after another, which can even lengthen the critical path.
- **Confidence:** every case is kept. The loss is in reporting: the first
  failing case hides the ones after it, unless the table reports every
  case by name.
- **Flakes:** unchanged.

A makes the count look smaller, but it doesn't touch what the owner
actually feels: the time and the reruns.

### Option B: one fake runner, a test clock, one walk per journey

**Recommended.** This rebuilds the bottom of the pyramid so that the many
tests are cheap and exact, and keeps real systems for the few tests whose
job is to prove the real system.

1. **A test clock.** The daemon's timers (gate holds, step deadlines,
   parking and compose waits, idle and quiet periods) read a `Clock` the
   test controls, or run on tokio's paused time. An assertion like
   `held < 550ms` becomes `held == 300ms`.
2. **One fake runner.** A single `FakeRunner` sits behind the seams that
   today are tmux panes, the process table (`ps`, freeze and resume) and
   the agent adapters (`adapter.py`, `interactive.py`, `stand_in.pl`). A
   scripted agent replaces all three. Git stays real but starts from a
   shared template repository instead of `git init` and a commit per test.
3. **A contract suite keeps the fake honest.** One set of about 30 to 50
   tests runs against both `FakeRunner` and real tmux and processes. When
   real tmux changes behaviour, that suite fails, not 2,000 scattered
   tests.
4. **Each rule is tested once, at the layer that owns it.** The service
   and RPC layers, the CLI and the FFI each keep one wiring test per call
   (does the call reach the rule and carry its answer back). They stop
   re-proving the rule. Client FFI and session tests use the in-process
   `Service`, as `session/workflow/tests/socket.rs` does, but on the fake
   runner and the test clock.
5. **One end-to-end walk per user journey**, on a real daemon, real tmux
   and a real browser:
   - join a runner
   - start a ticket and land it
   - answer a needs-you from a phone and from the keyboard
   - chat in a terminal pane
   - enrol and revoke a device
   - sleep and reconnect
   - move a runner

   The browser checks and walks that cover the same journey merge into it.
6. **One integration-test binary per crate.** Put the files under
   `tests/it/` with a single `main.rs`. That takes 168 binaries, 108 of
   which hold five tests or fewer, down to about 20. The daemon's 75
   integration binaries alone, each linking the whole daemon, become one.

Estimates:

- **Tests removed:** about 2,000 Rust tests. That is about 300 layer
  repeats, 600 table folds and about 1,000 per-module re-tests of the same
  runtime path once the modules share one fixture. The ~45 real-daemon
  client and cli tests collapse into a few smoke tests. Browser checks
  drop by about a third, from 39 scripts to about 25.
- **Gate time saved:**
  - nextest from 715 s to about 350 to 450 s. The 179 tests over 5 s,
    which are 28% of test-seconds and the whole slow tail, become
    sub-second.
  - the test archive build from 474 s to about 300 to 350 s, from the
    binary merge. This must be measured first; it is the least certain
    number.
  - fewer browser checks: 2 to 4 minutes off Web.
  - **Gate wall time: 4 to 8 minutes off the 23-minute median**, and more
    at p90. The p90 is where the slow tail stretches and where the reruns
    and leak-check failures land.
- **Confidence kept:** every rule keeps an exact test at its owning layer.
  The timing rules become exact instead of approximate.
- **Confidence lost:** tests no longer catch tmux, `ps` and process races
  by accident. The contract suite and the journey walks have to catch them
  on purpose. Two recent fixes show what that means: ov-1504 (a shell
  caught between vfork and exec) and ov-1540 (a slow process read on a
  busy runner). Bugs like these live in the seam the fake replaces, so
  each needs a named contract test.
- **Flakes:** the 74 tests rerun in the last 14 days are almost all in
  the modules this option rewrites. Expect reruns to go from one run in
  four to rare.

### Option C: run less of the suite, and trim the gate

Keep every test. Select tests by module, not by package: daemon changes
select all 4,370 daemon tests today. Use per-test coverage data from a
nightly run to map changed files to the tests that reach them. Drop the
duplicate checks in section 3.5, and gate the three slow lane-gate
self-tests and `quarantine-test.py` on their inputs.

- **Tests removed:** none, apart from about 10 duplicate checks.
- **Gate time saved:**
  - the self-test and duplicate-check changes save about 5 minutes of
    work, which is about 2 to 3 minutes of wall time, because wire and
    rust-lints run beside Rust.
  - module selection saves 0 to 10 minutes, depending on the change. A
    change to a shared module still runs nearly everything.
- **Confidence lost:** a selection map that misses a dependency lets a bug
  land, and it shows up only on main's CI, after the landing. The map
  goes stale between nightly runs.
- **Flakes:** unchanged per test run. There are fewer reruns only because
  fewer tests run.

### Side by side

| | A | B | C |
| --- | --- | --- | --- |
| Tests removed | 400 to 800 | ~2,000 | ~0 |
| Wall time saved | <1 min | 4 to 8 min | 2 to 3 min, up to 10 |
| Flakes | same | mostly gone | same |
| Risk | low | the fake drifts | selection misses |
| Size | 4 to 6 tickets | 12 tickets | 3 tickets |

## 5. Recommendation: B, with A folded in

B is the only option that removes the flake cause and gives a large cut in
both count and time. The owner asked for "much fewer tests" with the same
confidence, and B answers both halves.

A's table folding happens inside B's tickets, module by module, while each
module moves to the shared fixture. Folding first would only rewrite
those tests twice.

C's cheap half goes first, as ticket 1: duplicate checks and
input-gating the slow self-tests. It's independent and saves minutes this
week. C's module-level selection should wait until B has made the daemon
suite fast. After that it may not be needed.

## 6. How to prove confidence held

Every follow-up ticket shows three things in its PR. None of them is a
load run on carson: each runs once per ticket, on CI or on a machine that
isn't landing.

**Run all three with `scripts/test-proof.py run`** (ov-1844), which runs them in
`.github/workflows/test-proof.yml`, sharded across runners, and prints the
comparison table. Don't run cargo mutants or cargo llvm-cov in a build slot.
[`docs/test-proof.md`](../test-proof.md) has the options.

1. **Replay the bugs.** The 60 most recent `main` commits whose message
   names a fix, crash, loss, flake or leak (Dec 2 to Dec 10). Select them
   with:

   ```sh
   git log 2c7bb1868 --no-merges -i -E --format='%h %s' \
     --grep='\bfix|bug|regress|broke|crash|flak|wrong|lost|leak' | head -60
   ```

   The match is loose. A few of the 60 are features whose message happens
   to use one of the words; 14 of the 60 touch no test at all. The 46
   that do touch a test are the replay set.

   - 46 of them added or changed a test, at these layers (some at more
     than one): a Rust unit test in 27, a Rust integration test in 9, a
     browser walk in 9, vitest in 9, a script self-test in 8.
   - 7 of the 60 were fixes to flaky tests themselves: ov-1595, ov-1609,
     ov-1624, ov-1636, ov-1637, ov-1638 and ov-1685.

   For each fix whose test the ticket moves or deletes, revert the fix's
   non-test hunks on top of the new suite. The new suite must go red.
   Record each one in a table in the PR: commit, test that catches it,
   pass or fail.
2. **Diff the coverage.** Run `cargo llvm-cov` on the touched crate before
   and after, file by file. No source file may lose a covered line, except
   test helpers that were deleted. Any loss is named in the PR along with
   the reason it is acceptable. Of the lines the change edits in the named
   files, the share covered after must be at least the share before.
3. **Mutation-test the changed lines.** Run `cargo mutants` on the head,
   limited to the lines the change touches in the files the ticket names
   (`--in-diff` of the diff against the merge base). Every viable mutant
   must be caught; a survivor blocks the ticket. (Until Dec 14 this
   compared whole-file kill rates before and after. For ov-1851's change
   that was 834 mutants, over 2 hours on GitHub's runners, against 40 in
   its changed lines; the owner chose the changed lines, ov-1853.)

The proof as a whole: across B's tickets, all 46 test-carrying fix commits
still go red, no file loses coverage, and every mutant in a changed line is
caught.

## 7. Follow-up tickets (for option B)

In landing order. Each is one builder's work and carries the proof in
section 6 for the tests it touches. A ticket leaves every test it doesn't
touch alone.

1. **Gate: drop duplicate checks and input-gate the slow self-tests.**
   - Gate `quarantine-test.py`, `lane-gate-lifetime-test.py`,
     `lane-gate.py --self-test` and `gate-test-fixture-test.py` on the
     files they read.
   - Decide `cargo check --bins` against a `--bins` clippy.
   - Remove `web.yml`'s repeats of checks ci.yml ran on the same commit.
   - No test changes.
2. **A test clock for `yielding`.** Add the `Clock` seam and convert
   `yielding/tests.rs`. That fixes the gate's most-rerun test (41 reruns),
   and the change becomes the example that later tickets copy.
3. **A test clock for `answer_wake` compose waits.** Convert
   `compose_pending_tests`, `compose_held_tests` and
   `compose_parked_tests` to the test clock, and fold the Claude/Codex
   mirror pairs into one table per behaviour.
4. **`FakeRunner` and its contract suite.** Put a trait over pane I/O, the
   process table and freeze/resume. Write a fake and a real-tmux
   implementation, and one contract suite that runs against both. Put the
   vfork/exec and slow-read races in as named contract tests. No module
   moves yet.
5. **A scripted agent and a template repository.** Replace `adapter.py`,
   `interactive.py` and `stand_in.pl` with one scripted agent on
   `FakeRunner`. Seed git from a template. Move `coding_tests.rs` and
   `gate_tests.rs` onto it, folding `a_crash_after_stage`,
   `not_success_is_uncertain` and `parallel_fixture` into tables.
6. **Move `coding_verbs_tests` and `fold_trees_tests`** onto the shared
   fixture and clock, including the ENOSPC and CI-wait tests in the
   slowest 20.
7. **Move `coding_native/*`** (idle, unread, recovery, delivery) and
   `native_control`. Retire the `native_in` real-tmux path, except for the
   contract tests.
8. **Move `build_cleanup_tests` and the large-board tests.**
   - Move `build_cleanup_tests` onto the clock and fixture.
   - Seed large boards in one transaction from one shared fixture. That
     covers `rpc_task_summaries`, `task_ops`, `plan_layer` and cli
     `plan_large_board`.
   - Drop their nextest slow-timeout overrides.
9. **Client and CLI on the in-process service.**
   - Move `client/tests/against_a_real_daemon.rs`,
     `ffi/rows_phone_tests.rs`, `session*` and `cli/src/daemon_link.rs` to
     the in-process `Service`.
   - Keep one real-`farcoolerd` smoke test per binary.
   - Fold the "an old runner is refused before the wire" tests into one
     table.
10. **Test each rule once, at its own layer.** Write a short owner map
    (rule → layer) in `docs/`. Delete the upper-layer repeats from section
    3.4: worktree removal, the adopted tree, the taken named tree, and the
    copied `configured`. Keep one wiring test per RPC or command.
11. **One integration binary per crate.** Move `crates/*/tests/*.rs` into
    `tests/it/` for the daemon, cli, client and rtc crates. Measure the
    archive build before and after.
12. **One walk per journey.** Map the 39 browser scripts and the web-walks
    to the seven journeys in option B. Merge the overlapping checks and
    keep the layout and CSP header rules in vitest. Do the store/core
    table folds from section 3.3 in the same pass, or as a small 12b.

Tickets 2 and 3 can land in parallel with ticket 1. Tickets 5 to 8 need
ticket 4. Ticket 9 needs only the in-process `Service`, which already
exists, so it can go any time. Ticket 12 is last, because it should know
which journeys the Rust walks still cover.

---

## Appendix: tests rerun once

The 43 tests `scripts/gate-flaky.py` reran exactly once, Nov 26 to Dec
10, from the same `flaky-log.tsv` files as section 2.4. Each line has the
rerun's date (UTC, as the log writes it) and the full test path. The
binary is the crate's unit tests, or `crate::file` for an integration
test binary.

**`farcooler-client::against_a_real_daemon`**

- 12-09 `fleet_news_reaches_a_subscriber_in_a_round_trip_not_a_poll_interval`

**`farcooler-daemon`**

- 12-10 `effect_runner::tests::a_gate_holding_a_build_past_its_limit_does_not_time_it_out`
- 12-11 `effect_runner::tests::workflow_runtime_process_timeout_and_cancel_kill_owned_group`
- 12-10 `git_lfs::tests::a_hydration_that_runs_out_still_leaves_a_worktree`
- 12-10 `stream_end::tests::a_stream_waiting_on_a_dead_pane_ends_when_its_client_hangs_up`
- 12-10 `watch::answer_wake::tests::compose_held_tests::compose_pending_tests::compose_parked_tests::a_dialog_up_at_the_turns_end_gets_no_enter_until_it_goes`
- 12-10 `watch::answer_wake::tests::compose_held_tests::compose_pending_tests::compose_parked_tests::a_message_parked_past_its_limit_is_given_up`
- 12-10 `watch::answer_wake::tests::compose_held_tests::compose_pending_tests::compose_parked_tests::a_message_parked_past_its_limit_is_taken_back_out`
- 12-11 `watch::answer_wake::tests::deliver_tests::workflow_notice_tests::workflow_notice_native_owned_descendant_normal_cancel_timeout_and_drop::drop`
- 12-10 `watch::plan_layer::landing_changed_tests::an_announce_on_a_board_of_hundreds_of_failed_groups_costs_the_caller_nothing`
- 12-10 `workflow_runtime::admission_tests::workflow_held_queue_orchestrator_proof_changes_refuse_without_writes`
- 12-10 `workflow_runtime::build_cleanup_tests::build_cleanup_admits_a_new_start_while_the_open_file_check_is_slow`
- 12-10 `workflow_runtime::build_cleanup_tests::build_cleanup_group_build_to_review_releases_output_and_records_result_once`
- 12-10 `workflow_runtime::build_cleanup_tests::build_cleanup_partial_folder_failure_reports_unknown_bytes`
- 12-10 `workflow_runtime::build_cleanup_tests::build_cleanup_scheduled_retry_while_another_effect_runs`
- 12-10 `workflow_runtime::build_cleanup_tests::build_cleanup_second_run_cannot_claim_between_ownership_check_and_delete`
- 12-10 `workflow_runtime::coding_landing::security_tests::workflow_coding_security_fifo_receipts_are_bounded_and_never_replayed`
- 12-09 `workflow_runtime::coding_native::delivery_tests::accepted_native_claude_delivers_message_and_acceptance_before_turn_ends`
- 12-10 `workflow_runtime::coding_native::recovery_tests::a_completed_builder_releases_its_slot_after_the_detached_grace`
- 12-10 `workflow_runtime::coding_native::recovery_tests::ov_1475_resolve_can_release_a_build_waiting_for_leftovers`
- 12-10 `workflow_runtime::coding_native::recovery_tests::ov_1475_resolve_settles_an_uncertain_build_while_a_leftover_is_alive`
- 12-10 `workflow_runtime::coding_native::tests::ov_1515_an_agent_at_its_limit_fails_the_step_at_once_saying_until_when`
- 12-09 `workflow_runtime::coding_native::tests::workflow_native_builds_overlap_each_on_its_own_hook_socket`
- 12-10 `workflow_runtime::coding_native::tests::workflow_native_startup_model_refusal_fails_promptly_with_reason`
- 12-08 `workflow_runtime::coding_native::tests::workflow_native_stop_reaps_a_paused_agent_without_cancelling_its_run`
- 12-09 `workflow_runtime::coding_native::unread_tests::a_pane_the_runner_cannot_read_for_a_while_leaves_the_build_running_and_a_lost_one_fails_it_with_why`
- 12-10 `workflow_runtime::coding_red_base_tests::a_real_red_holds_a_gated_group_and_the_marked_fix_passes_it`
- 11-27 `workflow_runtime::coding_settle::resolve_build_tests::ov1427_restart_reaps_a_native_owner_that_survived_the_runner`
- 12-10 `workflow_runtime::coding_setup_rerun_tests::a_real_test_failure_in_the_previous_ci_is_not_rerun_after_the_successor_lands`
- 12-10 `workflow_runtime::coding_verbs_tests::enospc_during_cherry_pick_retries_the_fold_without_split_or_rework`
- 12-09 `workflow_runtime::owned_directories::tests::a_landing_gates_tmp_check_passes_while_two_rust_builders_compile`
- 12-11 `workflow_runtime::process_logs::tests::workflow_get_with_a_long_history_carries_live_tails_only`
- 11-27 `workflow_runtime::script_hooks_tests::script_hooks_changed_script_falls_back_and_retry_budget_remains_authoritative`
- 11-27 `workflow_runtime::script_hooks_tests::script_hooks_timeout_and_no_receipt_retry_once_then_fall_back`
- 11-27 `workflow_runtime::script_hooks_tests::spawn_failure_removes_checkout_and_worktree_registration`

**`farcooler-daemon::a_large_sync_keeps_the_remote_link`**

- 12-11 `a_large_first_sync_does_not_disconnect_the_control_session`
- 12-11 `released_app_plan_loads_when_live_items_exceed_the_frame`
- 12-11 `released_app_plan_loads_when_workflow_metadata_exceeds_the_frame`

**`farcooler-daemon::a_runner_moves_to_a_new_machine`**

- 12-11 `a_moved_runner_starts_reads_its_board_and_lands_a_ticket`

**`farcooler-daemon::agent_rows_over_every_transport`**

- 12-08 `rows_page_follow_and_survive_a_restart_on_every_transport`

**`farcooler-daemon::workflow_service_over_socket`**

- 12-11 `adopt::workflow_service_an_adopted_tree_with_only_our_hooks_files_lands_and_one_with_changes_fails_with_a_sentence`
- 12-09 `workflow_service_ordinary_socket_config_pins_rework_restart_and_offline_completion`

**`farcooler-tmux`**

- 11-27 `pane_life::probe_tests::two_failed_probe_clients_leave_the_same_pane_alive_to_finish`
