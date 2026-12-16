# ov-1880: client and CLI on the in-process service

**No source or test file changes in this ticket.** Everything it asks for
landed with ov-1801 (`4a4d1c4c8`, `1513e75e4`, proof in `reports/ov-1801/`),
which is an ancestor of this branch. This report checks each item against
HEAD (`b8f2a1ce9`) and records the timings.

## Acceptance

| Item | State at HEAD |
| --- | --- |
| `client/tests/against_a_real_daemon.rs` on the in-process `Service` | Yes: `test/in_process_daemon.rs`; one test spawns `farcoolerd` |
| `ffi/rows_phone_tests.rs` on the in-process `Service` | Yes; one test (line ~175) spawns `farcoolerd` |
| `session*` | Nothing spawns a daemon: `session/tests.rs` and the `session/*_tests.rs` use stubs, `session/workflow/tests/socket.rs` is in-process |
| `cli/src/daemon_link.rs` | Its tests use stub servers and `daemon_binary` resolution tests; none spawns `farcoolerd` |
| One real-`farcoolerd` smoke test per binary | client: yes (above). cli: the CLI binaries' own `tests/*.rs` (outside this ticket) keep theirs; left alone |
| Old-runner refusals as one table | `cli/src/old_runner_tests.rs`, `client/src/ffi/old_runner_tests.rs` |
| Test proof | The branch changes no line, so there is nothing for `scripts/test-proof.py` to compare; ov-1801's GitHub proof (mutants 125/199 vs 124/199, no covered line lost, fix replay red) covers these same files and stands: `reports/ov-1801/report.md` |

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

Moved into the table in `crates/cli/src/old_runner_tests.rs` (exact sentences kept, matching assertions dropped from the old tests): `agent stop` (AGENT_STOP), `member add --account`, `member own-login cursor on`, `member add --if-devices=`, and `landing list` (needs BOARD_LINE; `plan::run_parsed` now also runs `landing`).

Kept: `plan theme move beta --to 1` in plan_move_tests.rs. `plan.get` goes first (to resolve the theme name), so a refusal row needs a runner that answers `plan.get` with themes; the table's runner answers nothing. The test also shares fixtures with the earlier checks in the same test.

Checked: `cargo nextest run -p farcooler-cli --bin farcooler --test-threads 4`: 632 passed. The integration binaries that need a daemon failed in this sandbox and were not touched.
