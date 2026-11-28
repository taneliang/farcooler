# ov-1539: macOS engine tests that failed at random

## What was scanned

I scanned the last 100 `ci.yml` runs on `main`, from 2026-11-19 15:13 to 2026-11-28 21:45 UTC. I read every attempt of every run, 172 attempts in all, and took each macOS job that did not succeed. I downloaded its log and read the nextest summary block and each failure's panic. The scripts are in `tools/`: `scan.py`, `fetch.py`, `parse2.py` and `table.py`.

- 60 macOS jobs did not succeed. 11 of them were cancelled, either superseded or the archive build was cancelled. None of the cancelled jobs had test results.
- The other 49 jobs failed. Together they hold 71 failures: 61 test failures and 10 leftover folders that `test-leak-check.py` failed a job on.
- 53 of the 71 passed on another attempt of the same shard in the same run. The other 18 are group H below: three tests that failed on every attempt. That was a regression on `main`, not a random failure.

[`failures.md`](failures.md) lists every failure with its run, attempt, shard, commit, panic location, what the same shard did on the run's other attempts, and its group.

## Cause groups

| Group | Cause | Tests (failures) | Fix |
| --- | --- | --- | --- |
| A | A process read missed its 100–500 ms deadline on a loaded runner. The caller then counts as `Unreadable` or `process_unreadable`. | 9 tests (10) | **This ticket.** A test build gives process reads 20 s. |
| B | The native hold's socket file appeared before the hold listened. A client that saw the file was refused. A real engine race. | 1 (1) | **This ticket**, in the engine: the hold links its socket into place only once it listens. |
| C | A test gave a working process 100 ms or 200 ms of real time to show it was working. | 2 (4) | **This ticket.** Both tests now wait on the write itself, for up to 10 s. |
| D | `git worktree add` raced gits that read every worktree. A real engine race. | 2 (3) | ov-1526 (60f7c8888). |
| E | A test read a native fixture's pid file before it was fully written. | 1 (3) | ov-1533 (2f3d729c0). |
| F | The fixture's first Build overran its 5 s deadline and left a file its retry never committed. | 2 (9) | ov-1506 (64a157ba1, daf2df263, ac2347a78). |
| G | The hold correctly ended on its own before the test's second `end` request got a reply. | 2 (3) | ov-1506 (ac2347a78). |
| H | Not random: three tests failed on every attempt on three commits, Nov 26 02:58–05:49 UTC. | 3 (18) | ov-1478 (83afd84f2). |
| I | A `.tmpXXXXXX` folder (any `tempfile::tempdir()`) was left in TMPDIR. No test is known. | – (10) | **Proposed ticket 2.** This ticket makes the next leftover traceable. |
| J | answer_wake tests whose output gives no cause. The tests wait on a tmux stand-in, and the same process reads as group A are on their path. | 5 (5) | **Proposed ticket 3.** |
| K | Workflow runtime tests whose failures print a state dump and no cause. | 4 (5) | **Proposed ticket 4.** |

Groups D, E, F, G and H were fixed before this ticket. Their last failures came before those fixes landed on `main`:

- F's last failure was in run 45955485637 at Nov 27 07:00 UTC. ov-1506 landed at 07:56 UTC.
- D's last failure was in run 46113901247 at Nov 28 05:50 UTC. ov-1526 landed at 10:10 UTC.
- E's last failure was in run 46146177059, started Nov 28 12:44 UTC. ov-1533 landed on Nov 28 at 21:09 UTC.

I still saw E's failure locally on this branch's old base, 1 run in 12, before I rebased this branch onto ov-1533.

### A: process reads missed their deadline on a loaded runner

**The failure.** `admission_tests.rs:120:9` failed in run 46159235834 attempt 1, macOS shard 2/2, on 900244030, with:

```
left: Unreadable
right: Agent(Some(01a222cb-…))
```

Line 120 is the test's own setup: it checks that the pane it just made is an orchestrator's, before it holds a command.

**The mechanism.** `caller_seat` reads the host's process table through `process_reads::TOPOLOGY`. That lane has 4 worker threads and gives each read **200 ms** from the moment it is asked. The read is one `sysctl(KERN_PROC_ALL)` plus a parse. It answers no data if the deadline passes, whether the read was stuck or only slow (`process_reads.rs`). With no table, `View::read` returns `None`, and the seat is `Unreadable`. The other lanes have shorter deadlines: `DETAILS` and `ARGUMENTS` get 100 ms, and `LABELS` gets 500 ms. `answer_wake::pane_ps` gives a spawned `ps` 500 ms. These deadlines bound a read the kernel holds while another process finishes exec. On GitHub's 3-core macOS runner, the test, its tmux servers and shells, and two other test processes share those cores, so a read that is merely slow can miss the deadline too.

**The same cause in the other eight tests.** Each of these printed `process_unreadable` or "couldn’t read the agent pane’s processes":

- `one_stray_idle_frame_mid_turn_gets_no_enter`
- `a_draft_or_a_dialog_is_refused_untyped` (ov-1531 faked this one test's read)
- `a_draft_drawn_just_before_a_sends_first_paste_refuses_it_untyped`
- `the_screen_is_read_after_the_rollout_check`
- `a_claude_beside_background_shells_takes_a_message_as_its_next_turn`
- `a_turn_begun_beside_background_shells_takes_the_message_under_the_fence`
- `a_runner_notice_left_by_a_long_turn_is_sent_when_it_ends`

`the_kernel_knows_this_process_and_when_it_started` failed at `Kernel.started(me).expect("this process")`, which is a `DETAILS` read with a 100 ms deadline.

**Shown, deterministically.** I set the test budget to 1 ns, so that every read misses. The test then fails exactly as on CI ([`repro-1ns.txt`](repro-1ns.txt)):

```
FAIL … workflow_held_queue_orchestrator_proof_changes_refuse_without_writes
panicked at crates/daemon/src/workflow_runtime/admission_tests.rs:120:9:
  left: Unreadable
 right: Agent(Some(…))
```

**The fix.** In a unit test build, `process_reads::deadline` raises every production lane's deadline to `TEST_DEADLINE`, which is 20 s. `pane_ps` gets the same budget, except when a test stalls `ps` on purpose (`STALLED_PS`), which keeps the real 500 ms. These tests still check deadlines:

- `busy_lane_expires_waiters_without_running_their_reads` and `width_plus_one_concurrent_reads_all_succeed` make their own lanes with `Lane::exact`, which keeps the deadline they set.
- The `STALLED_PS` tests in `compose_tests.rs` keep the 500 ms `ps` deadline.
- `workflow_get_answers_while_another_panes_arguments_are_unreadable` stalls a `LABELS` read with `StalledRead` and never needed it to expire.

Production deadlines are unchanged. Nothing is retried, and no test is ignored.

**The refusal is still checked.** I made `recheck` stop refusing a changed seat or terminal (the `seat != self.seat` check and the terminal comparison). The test then fails at change 0 ([`mutation.txt`](mutation.txt)):

```
panicked at crates/daemon/src/workflow_runtime/admission_tests.rs:47:9:
changed authority committed: Response { … "result":{"Ok":1} … }
```

**Under load.** I ran the 9 group A tests 20 times each, 3 test threads at a time (one per core, as on CI), while this Mac's load average was 18–32. Load was this ticket's builds and other lanes; I started no load processes of my own. All 180 passed ([`stress.txt`](stress.txt)). All 672 tests in the modules the budget reaches passed once.

**What a person sees in production.** It still happens on a loaded Mac. An orchestrator's workflow command is refused as an unknown caller, or a message shows "Not delivered: the runner couldn’t read the agent pane’s processes". The read fails closed, which is safe, but it is wrong when the read was only slow. See proposed ticket 1.

### B: the hold socket existed before it accepted

`a_reviewer_keeps_running_after_its_queued_pause_times_out` panicked at `native_control.rs:215` with `ConnectionRefused` (os error 61). It waits until the hold's socket file exists, then connects.

`UnixListener::bind` makes the file at `bind(2)` and calls `listen(2)` after it. A client that connects in between is refused. The engine's own clients (`native_hold::pause`, `tell`, `ask`) can hit the same moment just after a hold starts.

**The fix** is `native_hold::listen`. It binds a side name in the same folder (`.hold-<pid>`), listens, and hard-links the side name to the socket path, then removes the side name. `link(2)` fails with `EEXIST` when the path is taken, so a socket that is already there is never replaced, just as `bind` refused it. On macOS a hard-linked socket accepts connections; I checked that before relying on it.

The new test `a_hold_socket_accepts_from_the_moment_it_appears` runs 300 rounds. In each, a client spins until the file exists, then connects. It passes with `listen`. With plain `bind` it failed 3 runs out of 3, at rounds 0, 0 and 11 ([`bind-mutation.txt`](bind-mutation.txt)).

### C: fixed sleeps on the clock

- `a_native_pause_freezes_processes_and_the_steps_deadline_then_resumes_the_same_pane` gave a resumed shell loop 100 ms to write another tick.
- `a_killed_hold_refuses_settlement_while_a_detached_command_writes` gave a detached writer 200 ms to grow its file.

On a loaded runner neither process always ran in that window. Both tests now use `wait_until`: they poll every 10 ms, for up to 10 s, for the write they check. The property each test checks is unchanged.

### I: the untraced `.tmpXXXXXX` folder

Ten jobs failed only because a folder named `.tmpXXXXXX` was left in the private TMPDIR. It happened on 8 of shard 1's jobs and 2 of shard 2's. Every `tempfile::tempdir()` makes a folder with that name, so the name says nothing about which test made it. ov-1507, ov-1508 and ov-1517 each met one and could not trace it either. The leak check deletes the folder when it exits, so its contents are lost.

`test-leak-check.py` now prints, before it deletes each leftover:

- when the folder was made (its birth time, to the millisecond, in UTC)
- when it last changed
- up to 20 of the paths inside it

The nextest lines in a GitHub log carry timestamps, and each PASS line gives the test's duration. With the birth time, the leftover narrows to the 3 or fewer tests that were running then. Its contents (a tmux socket, a git repo, a runtime folder) usually narrow it to one. The self-test checks this output, and it fails when the details are missing; I watched it fail.

## Soak on a branch

The branch `landing/ov-1539` (e9deb85d2, this ticket's fixes rebased on 77d5ec65d) ran CI as run 46201901390. Each later round reran only the macOS archive build job and the jobs that depend on it, the two macOS shards, so landings kept their Mac capacity.

SOAK-RESULTS

## Proposed tickets, for the orchestrator to file

1. **Engine: process reads refuse callers under load.** This is group A in production. A slow read on a busy Mac fails closed as if the process were unreadable. That refuses an orchestrator's command, or holds a message with "couldn’t read the agent pane’s processes". Options:
   - Start the deadline when a worker starts the read, not when it is asked.
   - Retry a read that timed out once, before refusing.
   - Tell a slow read (the worker is running) from a stuck one (the read is waiting in exec), and refuse only a stuck one.
2. **Tests: name the test that leaves a .tmp folder.** This is group I. The next leftover now prints its birth time and contents. Tie it to the tests running then, and fix that test. Ten of the 49 failed jobs were this.
3. **Tests: answer_wake stand-in waits fail unexplained.** This is group J, five tests with one failure each:
   - `a_command_is_held_through_a_registry_being_written` (46180652734)
   - `an_answer_is_told_exactly_once_across_a_restart` (45917409495)
   - `a_shell_in_the_pane_is_claude_gone` (46047949168)
   - `an_earlier_or_another_prompt_is_not_it` (45745920454)
   - `a_persons_message_to_a_busy_codex_goes_by_the_queue` (45568814028)

   Their output gives no reason for a held send. The same process reads as group A are on their path, so this ticket's budget may already fix them. Make them print the held reason when they fail, so the next failure names its cause.
4. **Tests: four workflow runtime tests fail unexplained.** This is group K:
   - `ov1425_restarts_reviewed_tickets_in_place_with_one_notice` (45896599358)
   - `published_policy_is_pumped_without_start_commands_and_can_pause_and_resume` (45263849183)
   - `workflow_native_builds_overlap_each_on_its_own_hook_socket` (45875465012, 45745920454)
   - `workflow_work_enqueued_during_a_sweep_starts_without_waiting` (45853106520)

   Each printed a state dump with no cause. Each failed once or twice, before ov-1475, ov-1506 or ov-1526. Check whether any failed after those landed, and add the failure reason to their output.

## Not done

- I did not change any production deadline (proposed ticket 1).
- I did not find the test behind the `.tmpXXXXXX` folder (proposed ticket 2).
- Tests that this Mac cannot run were not run here: `the_native_launch_refuses_the_quarantined_binary_behind_an_npm_codex_launcher` needs Rosetta.
