# ov-1880: client and CLI on the in-process service

**Source and test changes: tests only.** The client and CLI moves landed with
ov-1801 (`4a4d1c4c8`, `1513e75e4`, proof in `reports/ov-1801/`), an ancestor
of this branch. This ticket then moved more old-runner refusal assertions
into the one table in `crates/cli/src/old_runner_tests.rs` (`905a98ace`, and
`9a44bd642` after the review), and `plan::run_parsed` now also runs
`landing`. Items below are checked against the branch head (`9a44bd642`).

## Acceptance

| Item | State at HEAD |
| --- | --- |
| `client/tests/against_a_real_daemon.rs` on the in-process `Service` | Yes: `test/in_process_daemon.rs`; one test spawns `farcoolerd` |
| `ffi/rows_phone_tests.rs` on the in-process `Service` | Yes; one test (line ~175) spawns `farcoolerd` |
| `session*` | Nothing spawns a daemon: `session/tests.rs` and the `session/*_tests.rs` use stubs, `session/workflow/tests/socket.rs` is in-process |
| `cli/src/daemon_link.rs` | Its tests use stub servers and `daemon_binary` resolution tests; none spawns `farcoolerd` |
| One real-`farcoolerd` smoke test per binary | client: yes (above). cli: the CLI binaries' own `tests/*.rs` (outside this ticket) keep theirs; left alone |
| Old-runner refusals as one table | `cli/src/old_runner_tests.rs`, `client/src/ffi/old_runner_tests.rs` |
| Test proof | Holds: GitHub run https://github.com/taneliang/farcooler/actions/runs/49718793466 (see "Test proof" below) |

## Test proof

`scripts/test-proof.py run` on GitHub, head `98fa5fe53` (the ticket's code at
`9a44bd642` plus this report) against base `b8f2a1ce9`, files
`crates/cli/src/{people,plan_agent,plan_landing,plan,people_access}.rs`, test
args `-p farcooler-cli --bin farcooler`, so the farcooler bin's tests run.
Run: https://github.com/taneliang/farcooler/actions/runs/49718793466

Result: **Holds.** Mutants in the changed lines: none to run (the production
change is the one `landing` arm in `plan::run_parsed`, no viable mutant).
Changed-line coverage `plan.rs` base 0/1, head 1/2; every other file 0/0.
Covered lines base to head: people.rs 229/229, people_access.rs 61/61,
plan.rs 572/573, plan_agent.rs 217/217, plan_landing.rs 129/129. No covered
line lost; the 78 other files lose none. The table is the run's
`test-proof-table` artifact.

Three tests are skipped (`-- --skip`) on both sides: `a_hostile_path_or_ref_is_only_a_name`,
`the_branch_s_own_committers_are_found_and_are_not_suggested` and
`a_runner_on_this_commit_matches_in_every_spelling`. They read the proof
branch's own git history (the first run, 49717273298, failed those three on
base and head alike, so coverage had no result). None of them touch the
refusal tests moved here. Everything else in the bin ran.

## Wall time of the moved suites

Suites: `binary(against_a_real_daemon)`, client `rows_phone_tests`, cli
`daemon_link::`. `cargo nextest run --test-threads 4`, warm build, 3 runs.
Before is `4a4d1c4c8^` (`eae12f350`), after is HEAD.

| | run 1 | run 2 | run 3 | tests |
| --- | --- | --- | --- | --- |
| before | (build failed, run discarded) | 27.5 s | 25.5 s | 53, 4 fail |
| after | 10.9 s | 7.9 s | 8.5 s | 50, all pass |

Before, a fourth run measured by nextest alone: 24.9 s, 49 passed, 4 failed.
The 4 failures (`a_held_ask_reaches_needs_you_*`, `a_permission_*` x3) each
wait 21 s for a real agent in a real tmux pane that this machine doesn't have;
so about 21 s of the before time is those waits, and the like-for-like gain is
smaller than the table suggests. The other 49 before tests ran in roughly
the time the 50 after tests take. After, the stand-in agent
(`test/stand_in_agent.sh`) makes the same tests pass.
(The first before run was discarded: it shared the after tree's target
directory, the build failed, and nothing ran; the other runs used their own.)

## Follow-up: remaining old-runner refusals

Moved into the table in `crates/cli/src/old_runner_tests.rs` (exact sentences kept, matching assertions dropped from the old tests): `agent stop` (AGENT_STOP), `member list` without `representatives` (people_tests.rs), `people approve` without `step_up` (people_access_tests.rs), `member add --account`, `member own-login cursor on`, `member add --if-devices=`, and `landing list` (needs BOARD_LINE; `plan::run_parsed` now also runs `landing`).

Kept: `plan theme move beta --to 1` in plan_move_tests.rs. `plan.get` goes first (to resolve the theme name), so a refusal row needs a runner that answers `plan.get` with themes; the table's runner answers nothing. The test also shares fixtures with the earlier checks in the same test.
Also kept, for the same reason (the plan is read before the capability check, and these runners answer nothing): the `--budget` refusal in plan_tests.rs (`a_budget_is_sent_and_a_runner_without_budgets_is_told`, which also checks the sends), and the `plan ticket set --stage` / `line.order` "refused before the wire" assertions in plan_tests.rs, which are argument checks, not old-runner ones.

Checked: `cargo nextest run -p farcooler-cli --bin farcooler --test-threads 4`: 632 passed. The integration binaries that need a daemon failed in this sandbox and were not touched.
