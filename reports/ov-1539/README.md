# ov-1539: macOS engine tests that failed at random

## What was scanned

The scan covers the ticket's 100-run `ci.yml` snapshot on `main`, from run 44552281642 (2026-11-19 15:13 UTC) through run 46193195831 (2026-11-28 21:45 UTC). That window contains 172 attempts. The inventory uses the nextest summaries and panics from the unsuccessful macOS jobs. The scan scripts are in `tools/`.

- Across 504 macOS jobs, 49 failed and 11 were cancelled. All 49 failed jobs had complete nextest summaries, with 61 test failures and 10 leftover-folder failures from `test-leak-check.py`.
- 39 failures passed on a later attempt of the same shard in the same run, including 30 failures across 22 distinct tests and 9 leftover-folder failures. Another 12 passed only before their failure. The remaining 20 failed on every observed attempt, including 18 in group H and two occurrences of the same group F test in run 45752091206.

[`failures.md`](failures.md) lists every failure with its run, attempt, shard, commit, panic location, and cause group. Rerun results use the recorded job conclusions and completed nextest summaries for that shard. Missing, skipped and cancelled jobs contribute no pass.

A second scan of the snapshot fetched all 49 failed job logs and reproduced the committed table byte for byte.

To reproduce the snapshot, run the following from the repository root with GitHub Actions read access.

```sh
gh run list --workflow ci.yml --branch main --created '<=2026-11-28T21:45:59Z' \
  --limit 100 --json databaseId,attempt,conclusion,headSha,createdAt \
  > "$FARCOOLER_SCRATCH/runs.json"
python3 reports/ov-1539/tools/scan.py
python3 reports/ov-1539/tools/fetch.py
python3 reports/ov-1539/tools/parse2.py
python3 reports/ov-1539/tools/table.py
```

## Cause groups

| Group | Cause | Tests (failures) | Fix |
| --- | --- | --- | --- |
| A | A process read missed its 100–500 ms deadline on a loaded runner. The caller then counts as `Unreadable` or `process_unreadable`. | 9 tests (10) | **This ticket.** The held-queue admission test waits for the real topology read. Other unit tests get a 20 s process-read budget. |
| B | The native hold's socket file appeared before the hold listened. A client that saw the file was refused. A real engine race. | 1 (1) | **This ticket**, in the engine: the hold links its socket into place only once it listens. |
| C | A test gave a working process 100 ms or 200 ms of real time to show it was working. | 2 (4) | **This ticket.** Both tests now wait on the write itself, for up to 10 s. |
| D | `git worktree add` raced gits that read every worktree. A real engine race. | 2 (3) | ov-1526 (60f7c8888). |
| E | A test read a native fixture's pid file before it was fully written. | 1 (3) | ov-1533 (2f3d729c0). |
| F | The fixture's first Build overran its 5 s deadline and left a file its retry never committed. | 2 (9) | ov-1506 (64a157ba1, daf2df263, ac2347a78). |
| G | The hold correctly ended on its own before the test's second `end` request got a reply. | 2 (3) | ov-1506 (ac2347a78). |
| H | Not random: three tests failed on every attempt on three commits, Nov 26 02:58–05:49 UTC. | 3 (18) | ov-1478 (83afd84f2). |
| I | A `.tmpXXXXXX` folder was left in TMPDIR. Found during the soak: a grouped landing test ended while the engine was still deleting a candidate branch with `git push` into the fixture's bare remote. | 2 found (10 on `main`, 2 in the soak) | **This ticket.** The tests' `until` waits for those deletions. |
| J | answer_wake tests whose output gives no cause. The tests wait on a tmux stand-in, and the same process reads as group A are on their path. | 5 (5) | **Proposed ticket 2.** |
| K | Workflow scheduling and native completion failures. The logs show the resulting states and sometimes a failure reason, but the sequence that caused each failure is unconfirmed. | 4 (5) | **Proposed ticket 3.** |
| L | Quarantined (ov-1220): provisioning ran out of git's 10 s budget on a loaded runner. | 1 (quarantined) | **This ticket.** The test waits 60 s for git. Its quarantine line stays, as ov-1544 set it on `main`. |
| M | Quarantined (ov-1248): the landing gate's `GIT_` variables leaked into the test's control arm. | 1 (quarantined) | ov-1250 (b101a33ae) fixed it. Its quarantine line stays, as ov-1544 set it on `main`. |
| N | Linux, seen in this branch's run: the native gate test's own `tmux` wrapper miscounted the probe failures it injects when two probes of one pane overlapped. | 1 (1) | **This ticket**, in the test's wrapper. |
| O | macOS, seen in this branch's soak: a test made a git budget run out midway by timing alone, a 0.4 s `ls-files` against 0.7 s. | 1 (1) | **This ticket.** The second file's git hangs, so the budget always runs out there. |
| P | macOS, seen in this branch's soak: a stdio test tears down its runtime directory while its detached runner can still write to it. | 1 leftover | **This ticket.** The fixture waits for the runner to release its ownership lock before reaping tmux and removing the directory. |
| Q | macOS, seen on `main` after the scan window: the stopped tmux server's PID was still observable after the test's 300 ms post-SIGKILL grace. | 1 (1) | **This ticket.** The test waits for PID disappearance with a longer post-SIGKILL bound. |
| R | macOS, seen in this branch's soak: the native build fixture raced the shortened unfinished-turn settlement deadline. | 1 (1) | **This ticket.** The engine's entry into the unfinished-turn wait releases the fixture's second turn. |
| S | macOS, seen in this branch's soak: the sweep test looks only for live items, but a build that finishes early can be archived before the sweep returns. | 1 (1) | **This ticket.** The test checks candidates in live state and the archive and enqueues after the first build reaches the barrier. |
| T | macOS, seen in this branch's soak: the client's enrollment fixture depends on live process attribution to recognize the test as a person. | 1 (1) | **This ticket.** The fixture supplies a local-owner connection to the real daemon RPCs. |
| U | Fixture readiness raced a process-table snapshot in Linux Wire compatibility (finding `927e546a`, commits `fc43d18c5` and `d48528f94`). | `FixtureProcessGroups` (2 reported runs) | **This ticket.** Read the ready marker first, then wait for the stopped worker and all announced fixture PIDs to appear live in the same snapshot. |
| V | A cancellation fixture exposed its `STARTED` PID file before the PID was fully written (finding `5c08bbfb`). | Workflow cancellation fixtures (review finding) | **This ticket.** Stage the PID beside `STARTED` and publish it with `os.replace` in both workflow fixtures. |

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

**The fix.** The held-queue admission test reads live topology directly within its test future. Both admission and the commit-time recheck still read the real process table and current authority, and the topology lane's clock can no longer turn that test's setup into `Unreadable`. Other tests and runtime tasks keep using the lane. In a unit test build, `process_reads::deadline` raises the ordinary process-read budgets to `TEST_DEADLINE`, which is 20 s. `pane_ps` gets the same budget, except when a test stalls `ps` on purpose (`STALLED_PS`), which keeps the real 500 ms. These tests still check deadlines:

- `busy_lane_expires_waiters_without_running_their_reads` and `width_plus_one_concurrent_reads_all_succeed` make their own lanes with `Lane::exact`, which keeps the deadline they set.
- The `STALLED_PS` tests in `compose_tests.rs` keep the 500 ms `ps` deadline.
- `workflow_get_answers_while_another_panes_arguments_are_unreadable` stalls a `LABELS` read with `StalledRead` and never needed it to expire.

Production deadlines are unchanged. Nothing is retried, and no test is ignored.

**The refusal is still checked.** I made `recheck` stop refusing a changed seat or terminal (the `seat != self.seat` check and the terminal comparison). The test then fails at change 0 ([`mutation.txt`](mutation.txt)):

```
panicked at crates/daemon/src/workflow_runtime/admission_tests.rs:47:9:
changed authority committed: Response { … "result":{"Ok":1} … }
```

With the scoped topology read in place, the same mutation failed once in nextest run `555635f5-16b6-444b-97c3-a3d13eb27736`. At change 0, the test panicked at `admission_tests.rs:47:9` with `changed authority committed`. After restoring the refusal checks, the admission test and both process-read lane tests passed in run `8367fa5c-6308-4ff6-a4a1-32464253ab0c`.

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

### I: the `.tmpXXXXXX` folder, traced

Ten jobs on `main` failed only because a folder named `.tmpXXXXXX` was left in the private TMPDIR: 8 on shard 1 and 2 on shard 2. Every `tempfile::tempdir()` makes a folder with that name. The leak check deleted it on exit, so nobody could tell which test made it (ov-1507, ov-1508 and ov-1517 each tried).

**Made traceable.** `test-leak-check.py` now prints, before it deletes each leftover, its birth time and last change (UTC, to the millisecond) and up to 20 paths inside it. The self-test checks this output and fails when the details are missing; I watched it fail.

**Traced.** Soak round 4 (run 46201901390, attempt 4) failed both shards on this alone, and the new details named the test:

| Shard (job) | Leftover made, last changed | Test that ran exactly then |
| --- | --- | --- |
| 1/2 (141177924198) | 01:03:26.550, 01:03:32.920 | `a_batched_push_template_sends_tickets_that_queue_together_in_one_push`, 01:03:26.539–01:03:32.928 |
| 2/2 (141177924190) | 01:09:28.041, 01:09:37.122 | `published_unlimited_batch_merges_old_waiters_on_restart_and_lands_once`, 01:09:28.029–01:09:37.134 |

Both leftovers held only `private-remote.git`, the bare repository that `lander()` uses as the remote. Everything else in the TempDir had been removed.

**The mechanism.** A grouped landing pushes its candidate to a `landing/…` branch on the remote. When the group ends, `sweep_candidate_branches` deletes that branch in a `tokio::spawn`ed task, so a slow remote never holds up the dispatch loop (ov-1269). The tests' `until` returned as soon as every ticket was Done. The test then dropped its TempDir inside its own async body, before the tokio runtime shut down, so the deletion's `git push` could still be writing refs into `private-remote.git`. `remove_dir_all` then failed on that directory with "not empty", and `TempDir` ignores that error. Only grouped landings push candidate branches, which is why only the batched tests leaked. In production the daemon outlives the push, so nothing leaks there. This is a test fixture ending under the engine's background work, not an engine race.

**The fix.** `until` now ends with `settle_candidate_deletions`: it starts the sweep for ended groups and waits until none of this runtime's deletions is running. The candidate-branch tests already waited this way with their own `until_deleted`.

**Shown, deterministically.** The new test `until_returns_only_once_an_ended_groups_branch_deletion_has_finished` holds the remote's `packed-refs.lock`. git takes that lock to delete a ref and retries for one second, so the deletion is certain to still be running when the ticket reaches Done. With the wait, the test passed 3 of 3. Without it, the test failed 3 of 3 with "a deletion was still pushing into the remote" ([`sweep-mutation.txt`](sweep-mutation.txt)). I did not reproduce the leftover itself locally: 8 plain runs of the batched test left nothing, because the window is a few milliseconds.

Whether all ten leftovers on `main` were this cause can't be shown, because their contents were deleted unread. Shard 1 runs `a_batched_push_template…` and shard 2 runs `published_unlimited_batch…`, and 8 of the 10 were on shard 1.

### L: the quarantined two-tickets test (ov-1220)

`workflow_coding_two_tickets_start_with_different_models_and_each_build_launches_its_own` was quarantined on Nov 15 (ov-1252) after it failed with "the build effect for ov-8 could not be claimed. It is Execute(Provision); the run is Uncertain". The test calls `pump` once and expects both runs to be provisioned. Provisioning runs git under `git::timeout()`, which is 10 s. On a loaded runner a git that ran past that was killed, and the provision did not finish. ov-1220 (67627cab8) later made such a provision fail with a reason instead of going Uncertain, but one pump still does not provision both runs.

**Shown.** With this test's git budget set to 1 ms, it fails at "both builds are ready" ([`git-budget-1ms.txt`](git-budget-1ms.txt)).

**The fix.** The test sets its thread's git budget (`git::TIMEOUT`, the per-thread override tests already use) to 60 s. The daemon keeps 10 s, and `git_keeps_its_ten_seconds` still checks that. It passed 40 runs of 40 while this Mac's load average rose to 17.

### M: the quarantined planted-hook test (ov-1248)

`a_planted_hook_is_refused_with_the_pins_off` failed every time under the landing gate, never at random. ov-1250 found the cause: the gate exported `GIT_OPTIONAL_LOCKS=0` and a `GIT_CONFIG_*` pin, and they reached the test's unguarded control arm, so the planted hook never ran. It fixed that on Nov 15 (b101a33ae) and added the regression check `the_control_ignores_the_runners_git_environment`, which runs the test under those variables. The quarantine line was simply never removed. The test and its check each passed 40 of 40 under the same load.

### The quarantine lines stay

This branch first removed the ov-1220 and ov-1248 lines from `.config/quarantine.txt`. ov-1544 then changed the same lines on `main` (10327971d moved both expiries to 2026-12-06), and the orchestrator asked this branch to leave that file as `main` has it. It now matches `origin/main` exactly. The fixes above stay; removing the lines is ov-1544's to do.

### N: the native gate test's probe counter (Linux)

Run 46216774384, the soak's first run on 06084189a, failed Linux shard 2/4 (job 141203741252):

```
panicked at crates/daemon/src/workflow_runtime/coding_native_unread_tests.rs:123:9:
both pane probes failed in all four native gate scenarios
  left: 7
 right: 8
```

`a_landing_gate_keeps_a_native_builds_pane_until_it_resumes_and_finishes` puts a `tmux` wrapper on `PATH`. The wrapper fails the first two `#{pane_dead}` probes of each scenario's server, and the test checks that it failed 8 in all. It counted with a file: `n=$(cat count)`, then `echo $((n + 1)) > count`. Two probes of one pane can overlap, because the engine's turn loop, `native_control` and the test's own `pane_life` each probe. A probe that read the file while the other was rewriting it read an empty `n`. Then `[ "" -lt 2 ]` is false, and that probe went through to tmux uninjected. If no third probe came, the scenario failed only once. This is the test's fixture, not the engine.

**Shown.** I ran the wrapper's logic on its own, with `true` in place of tmux ([`probe-counter.txt`](probe-counter.txt)):

| Probes of one server | Load average | Trials | Old counter: injections | `mkdir` slots: injections |
| --- | --- | --- | --- | --- |
| 2 at once | about 20 | 300 | **1 in 3 trials**, 2 in 297 | 2 in all |
| 2 at once | about 7 | 300 | 2 in all | 2 in all |
| 2 at once | about 5 | 1500 | **1 in 1 trial**, 2 in 1499 | 2 in all |
| 3 at once, then 1 | about 20 | 300 | **3 in 209, 4 in 45**, 2 in 46 | 2 in all |
| 3 at once, then 1 | about 7 | 300 | **3 in 225, 4 in 63**, 2 in 12 | 2 in all |

A single injection is CI's `left: 7`. Over-injection fails the same check the other way.

**The fix.** The wrapper takes one of two failure slots with `mkdir`, which is atomic, so each server is failed exactly twice however its probes overlap. The test passed 20 of 21 local runs while this Mac's load average was 20–24, each with exactly 8 injections. The other run failed at line 121, where the child test exited unsuccessfully. I did not keep that run's output, and 18 more runs did not repeat it.

`a_landing_gate_keeps…` failed again locally in nextest `629eef4b-e7cb-4d91-994c-f8915c15c20e`. The child failed at line 161 with `TmuxUnavailable` while the test read the paused builder's pane. The assertion sent the same `display-message` liveness query as the engine from the same process, so it could consume an outstanding injection if the engine had yet to make both probes. The assertion now checks the same pane ID, terminal tag and live state through the tagged pane inventory. The wrapper still injects two liveness failures per scenario and the test still checks for eight total.

The injected gate test, its uninstrumented companion and 15 related daemon tests passed under both leak guards (nextest `4c69bf07-6484-4bf2-9eff-2858f00fe389`).

`a_landing_gate_keeps…` never failed in the 49 failed Linux test jobs of the last 60 `main` runs, so this is rare.

### The leak check's self-test on Linux

The same run failed the `Rust (ubuntu-24.04)` job (141204614398) in `test-leak-check.py --self-test`, a check this branch added: "a leftover's contents and times are reported". Linux's `os.lstat` has no `st_birthtime`, so the line says "made at an unknown time", and the self-test demanded a time. It now demands a birth time only where the platform's `stat` has one. It passes on this Mac, and with `st_birthtime` hidden as on Linux.

The run's third failure, `Swift (AgentKit + Mac tests)` (141202636397: `KeyRefusedMacTests.swift:673` and a 120 s time limit in `CancelledReadTests`), is in Mac app tests this branch does not touch.

### O: a git budget that ran out midway by timing alone (macOS)

The soak on 3eab65231 passed 7 rounds, then failed round 8 (run 46229044853 attempt 8, macOS shard 1/2, job 141286072844) on one test:

```
service::hook_file_tests::a_budget_that_runs_out_midway_never_leaves_the_skill_without_its_policy
panicked at crates/daemon/src/service.rs:9163:9:
the budget covered one file, and that file was the policy: policy false, skill false
```

A codex launch installs two skill files, the policy first, under one git budget. The test checks that when the budget runs out between them, the skill is never left without its policy. It made the budget run out there with timing alone. Each file's tracked check is four `/bin/sh` stand-ins, and its `ls-files` slept 0.4 s, against a 0.7 s budget. That left 0.3 s for the first file's four spawns. On a loaded runner they took longer, the budget ran out before the first file, and neither file was written. This is the same class as group C: a test giving work a fixed slice of real time. It never failed in the 100 `main` runs.

**The fix.** The first `ls-files` answers at once after taking an atomic `mkdir answered` slot. Later invocations hang (`exec sleep 30`) until the budget kills them. The 5 s budget gives the first file's quick Git invocations room to finish. The stand-in selects which file stalls by invocation order. The test takes 5 s.

**Shown** ([`budget-midway.txt`](budget-midway.txt)): the fixed test passed 20 runs of 20 back to back while this Mac's load average rose from 17 to 46, and no stand-in `sleep` was left running. With `install_project_skill` sorting the policy last instead of first, it fails with "policy false, skill true".

## Soak on a branch

The branch `landing/ov-1539` (e9deb85d2, this ticket's fixes rebased on 77d5ec65d) ran CI as run 46201901390. Each later round reran only the macOS archive build job and the jobs that depend on it, the two macOS shards, so landings kept their Mac capacity.

Each round waits for both shards, then reruns. The driver stops when an attempt fails or is cancelled. The JSONL records include UTC timestamps for the shards. [Soak driver](tools/soak.py) · [Attempt records](soak-46201901390.jsonl)

| Run | Attempt | Archive job | Shard 1/2 job | Shard 2/2 job | Consecutive passes |
| --- | --- | --- | --- | --- | --- |
| 46201901390 | 1 | pass (141155863807) | pass (141158044227) | pass (141158044146) | 1 |
| 46201901390 | 2 | pass (141161230261) | pass (141163894945) | pass (141163894960) | 2 |
| 46201901390 | 3 | pass (141168071731) | pass (141170433657) | pass (141170433643) | 3 |
| 46201901390 | 4 | pass (141174937009) | fail (141177924198) | fail (141177924190) | 0 |

Every test passed in all four rounds. Round 4 failed both shards only on a leftover `.tmpXXXXXX` folder, which is group I. The new leak-check details traced it, and this ticket now fixes it.

The first run on the group I fix, 46216774384 (06084189a), passed the archive (job 141202636399) and both macOS shards (jobs 141205864303 and 141205864312) in attempt 1. Its Linux failures led to group N and the leak-check self-test fix, so the next revision started a new streak. [Attempt record](soak-46216774384.jsonl)

Run 46229044853 on 3eab65231 then passed seven rounds before group O failed in round eight. The job IDs are in [`soak-46229044853.jsonl`](soak-46229044853.jsonl).

| Run | Attempt | Archive job | Shard 1/2 job | Shard 2/2 job | Consecutive passes |
| --- | --- | --- | --- | --- | --- |
| 46229044853 | 1 | pass (141240553989) | pass (141243949782) | pass (141243949763) | 1 |
| 46229044853 | 2 | pass (141246772128) | pass (141249137189) | pass (141249137123) | 2 |
| 46229044853 | 3 | pass (141253986381) | pass (141256835324) | pass (141256835341) | 3 |
| 46229044853 | 4 | pass (141260245407) | pass (141262137737) | pass (141262137677) | 4 |
| 46229044853 | 5 | pass (141265774747) | pass (141268573547) | pass (141268573526) | 5 |
| 46229044853 | 6 | pass (141272182184) | pass (141274037833) | pass (141274037843) | 6 |
| 46229044853 | 7 | pass (141277788868) | pass (141280316932) | pass (141280316927) | 7 |
| 46229044853 | 8 | pass (141284513587) | fail (141286072844) | pass (141286072874) | 0 |

Run 46274303848 on `landing/ov-1539` at ce6f2b54a includes all fixes through group O. GitHub cancelled shard 1/2 on attempt 2 because a macOS arm64 runner did not pick it up. In attempt 4, all 1,904 tests passed on shard 1/2 and the leak check failed on one leftover. [Attempt records](soak-46274303848.jsonl) · [Cancelled shard job](https://github.com/taneliang/farcooler/actions/runs/46274303848/job/142047089121)

| Run | Attempt | Archive job | Shard 1/2 job | Shard 2/2 job | Consecutive passes |
| --- | --- | --- | --- | --- | --- |
| 46274303848 | 1 | pass (141382066346) | pass (141385616735) | pass (141385616742) | 1 |
| 46274303848 | 2 | pass (142027571600) | cancelled (142047089121) | pass (142047089184) | 0 |
| 46274303848 | 3 | pass (142092335254) | pass (142099984738) | pass (142099984712) | 1 |
| 46274303848 | 4 | pass (142117767928) | fail (142129549973) | pass (142129549912) | 0 |

### P. Detached stdio runner outlives its fixture

The leftover in attempt 4 contained only `tmux.conf`. The directory was created at 20:03:21.378 UTC, within 12 ms of the inferred start of `stdio_sessions_share_the_writer_when_the_runner_starts_without_a_daemon`. Its last change was at 20:03:22.462 UTC, within 3 ms of that test's pass line. Two other stdio tests overlapped its start and finished at least 700 ms before the last change. The job log supports the attribution by timing and contents. It does not record which process wrote the file. [GitHub Actions job 142129549973](https://github.com/taneliang/farcooler/actions/runs/46274303848/job/142129549973)

The stdio relay launches the runner in a separate session. Dropping the test's relay children kills the relays, and the runner's five-second idle period still gives its watcher time to call tmux. Each tmux call can write the managed config if it is missing, including after temp-directory removal has unlinked it and while the directory still exists. The stdio fixture now waits on the runner's exclusive `farcoolerd.lock` after the relay children have been dropped. Once it has the lock it reaps the private tmux server and explicitly closes the temporary directory, reporting a cleanup error in the test.

Linux Clippy flagged the fixture's `File::try_lock` in run 46564599724, attempt 3, because it requires a newer standard library than the workspace's Rust 1.85 minimum. The fixture now uses `rustix::fs::flock` with a nonblocking exclusive lock, matching the runner's lock operation. [Linux job 142395034283](https://github.com/taneliang/farcooler/actions/runs/46564599724/job/142395034283)

### Soak with the group P fix

`landing/ov-1539` advanced to `13df1400c`, which has the same tree as the tested group P commit `50df50c2c` on the assigned base and retains the earlier landing tip as a parent. [CI run 46520700880](https://github.com/taneliang/farcooler/actions/runs/46520700880)

The completed rounds are in [`soak-46520700880.jsonl`](soak-46520700880.jsonl).

| Run | Attempt | Archive job | Shard 1/2 job | Shard 2/2 job | Consecutive passes |
| --- | --- | --- | --- | --- | --- |
| 46520700880 | 1 | pass (142208554918) | pass (142221587839) | cancelled (142221588061) | 0 |
| 46520700880 | 2 | pass (142233619878) | pass (142240758732) | pass (142240758797) | 1 |
| 46520700880 | 3 | pass (142257362637) | pass (142262178473) | pass (142262178757) | 2 |

GitHub cancelled shard 2/2 of attempt 1 while it was queued. The job had no runner or steps. GitHub's annotations say a hosted runner did not acquire the job after multiple attempts and identify macOS arm64 capacity constraints. The soak restarted at zero on the same commit. [Cancelled shard job 142221588061](https://github.com/taneliang/farcooler/actions/runs/46520700880/job/142221588061)

Both shards passed attempts 2 and 3 with the group P fix. The next soak starts at zero because it includes the group Q fix and the native-gate fixture update.

### Q. The stopped tmux server's post-SIGKILL wait

Main run 46504686610, attempt 6, failed macOS shard 2/2 on `reap::tests::a_server_that_ignores_kill_server_is_ended_by_pid`. The test took 2.481 seconds and panicked with `tmux server 67573 on reap-stopped-67570 survived SIGKILL`. The other 1,887 tests passed and the guards found no leftover. The same test passed in 2.309 seconds on attempt 7. [Failed job 142240485336](https://github.com/taneliang/farcooler/actions/runs/46504686610/job/142240485336) · [Passing job 142258606641](https://github.com/taneliang/farcooler/actions/runs/46504686610/job/142258606641)

The test stops a real tmux server and exercises fallback PID discovery and SIGKILL. It gave each signal a 300 ms grace. The panic shows the PID was still observable at the end of that grace. The log cannot distinguish delayed signal handling from delayed PID reaping. The test now gives PID disappearance up to 10 seconds after SIGKILL and returns as soon as the PID is gone. Its shortened waits before SIGKILL and the 20-second overall assertion still exercise bounded teardown. The production reaper uses its existing two-second grace for each signal.

All 107 tmux tests passed under both leak guards (nextest `b7b9cae1-58c1-4ffc-b5ba-171511ea4108`). The stopped-server test completed in 1.814 seconds. It passed 20 of 20 local repetitions with eight load processes as the one-minute load average rose from 7.06 to 23.63 (nextest `684ec932-9d4b-4c28-9667-2c7ee6136e72`). The guards reported no leaks and all eight load processes were stopped by PID.

### Soak with the group Q and native-gate fixes

`landing/ov-1539` advanced to `e8e4f0757`. The count on that revision starts at zero. [CI run 46539372131](https://github.com/taneliang/farcooler/actions/runs/46539372131)

The completed rounds are in [`soak-46539372131.jsonl`](soak-46539372131.jsonl).

| Run | Attempt | Archive job | Shard 1/2 job | Shard 2/2 job | Consecutive passes |
| --- | --- | --- | --- | --- | --- |
| 46539372131 | 1 | pass (142273866024) | pass (142280534775) | pass (142280534791) | 1 |
| 46539372131 | 2 | pass (142291511078) | pass (142296743429) | pass (142296743492) | 2 |
| 46539372131 | 3 | pass (142305356901) | pass (142311030286) | pass (142311030236) | 3 |
| 46539372131 | 4 | pass (142319164436) | fail (142324227019) | pass (142324226935) | 0 |

### R. The native background-turn fixture races settlement

Attempt 4 failed only `workflow_native_build_that_ends_its_turn_uncommitted_is_kept_for_its_next_turn`. After 3.212 seconds the test observed `Failed` with an uncommitted `result.txt` and no new commit. The leak check passed. [Failed shard job 142324227019](https://github.com/taneliang/farcooler/actions/runs/46539372131/job/142324227019)

The stand-in slept for half a second after its first Stop and then attempted the Git commit. The daemon's unit-test build can settle an unfinished turn after two seconds of quiet. The fixture had no synchronization with the first Stop's worktree check and no guarantee that the commit would beat the shortened quiet period. The CI output records the missing commit at settlement, but does not contain the stand-in's Git output.

The stand-in now waits for an explicit release. The test releases it after the engine reaches the unfinished-turn wait, and the stand-in checks that it still has the first turn's work before committing it. This test uses the production quiet period with a 30-second overall turn limit. The abandoned-turn test still uses the two-second quiet period and checks that an agent which never resumes fails with its edits preserved.

The first version of this fix stored the release notification in a Tokio task-local on `finish`. The workflow loop moves the effect into its own task, so the wait saw no notification and fell back to the two-second quiet period. A guarded local run reproduced the original missing-commit failure in 3.839 seconds (nextest `87448cc7-4209-46d0-bc66-d35bb7e6cda1`). The notification now lives on the test's `Exec` and travels with the effect's copy into the spawned task.

All 62 native coding tests passed with three test threads under the CI leak and tmux guards (nextest `f27c6b9d-8f8e-4fe8-9b9d-30729bf6fe2a`). The resumed-turn and abandoned-turn tests passed in 3.724 and 4.077 seconds respectively. The guards reported no leaks. The leak-check lint and self-test passed.

### Soak with the initial group R change

`landing/ov-1539` advanced to `e5393fe92`, which included the task-local implementation. [CI run 46562746336](https://github.com/taneliang/farcooler/actions/runs/46562746336)

The corrected revision superseded attempt 1 while the macOS archive was running. The archive job `142354200200` was cancelled before either shard was scheduled. The streak is zero. [Attempt record](soak-46562746336.jsonl)

### Soak with the corrected group R change

`landing/ov-1539` advanced to `803100e31` with the effect-scoped signal. The streak starts at zero on this revision. [CI run 46564599724](https://github.com/taneliang/farcooler/actions/runs/46564599724)

The completed rounds are in [`soak-46564599724.jsonl`](soak-46564599724.jsonl).

| Run | Attempt | Archive job | Shard 1/2 job | Shard 2/2 job | Consecutive passes |
| --- | --- | --- | --- | --- | --- |
| 46564599724 | 1 | pass (142360591648) | pass (142372407481) | pass (142372407535) | 1 |
| 46564599724 | 2 | pass (142379416472) | pass (142384301429) | pass (142384301433) | 2 |
| 46564599724 | 3 | pass (142390174139) | pass (142395034286) | pass (142395034363) | 3 |
| 46564599724 | 4 | cancelled (142410227776) | — | — | 0 |

The push with the stdio compatibility fix superseded attempt 4. GitHub cancelled the archive and the unexpanded shard matrix job `142411640925` before either shard ran.

On this revision, all 13 stdio transport tests plus the held-queue admission and mid-install Git budget tests passed under both local leak guards (nextest `b31092bb-e121-4f7f-9000-3238c140841d`). The stdio writer-sharing test passed in 5.679 seconds and the guards reported no leaks.

### Soak with the Rust 1.85-compatible stdio lock

`landing/ov-1539` advanced to `334f3cd12`, which includes the group P compatibility fix and the corrected group R change. The streak restarts at zero. [CI run 46579889239](https://github.com/taneliang/farcooler/actions/runs/46579889239)

All 13 stdio transport tests passed locally with three threads under both CI leak guards (nextest `54bf2d0e-0524-4648-9b4f-4f5f070c89d4`). The writer-sharing test passed in 5.789 seconds and the guards reported no leaks. `cargo clippy -p farcooler-daemon --test stdio_transport -- -D warnings` also passed.

The Linux Rust checks passed on attempt 1. The separate Wire compatibility job failed its Swift localization ratchet. [Linux job 142418509911](https://github.com/taneliang/farcooler/actions/runs/46579889239/job/142418509911) · [Wire compatibility job 142411758340](https://github.com/taneliang/farcooler/actions/runs/46579889239/job/142411758340)

The completed rounds are in [`soak-46579889239.jsonl`](soak-46579889239.jsonl).

| Run | Attempt | Archive job | Shard 1/2 job | Shard 2/2 job | Consecutive passes |
| --- | --- | --- | --- | --- | --- |
| 46579889239 | 1 | pass (142411758253) | pass (142418509819) | pass (142418509835) | 1 |
| 46579889239 | 2 | pass (142428259001) | pass (142432033118) | pass (142432033174) | 2 |
| 46579889239 | 3 | pass (142438972580) | pass (142443604646) | pass (142443604648) | 3 |
| 46579889239 | 4 | pass (142452011690) | pass (142457028321) | fail (142457028202) | 0 |

Attempt 4 failed on `workflow_work_enqueued_during_a_sweep_starts_without_waiting`. The enqueue receipt succeeded, then indexing the live item map panicked at `concurrency_tests.rs:140` with `no entry found for key`. The shard passed 1,889 other tests and both guards found no leaks. [Failed shard job 142457028202](https://github.com/taneliang/farcooler/actions/runs/46579889239/job/142457028202)

### S. The late-enqueue sweep test misses a completed item in the archive

The continuous sweep can run both items past their Build stages. Each subsequent reducer step moves items that were already `Done` to the archive, retaining their candidates. If item one finishes earlier, a step for item two can archive item one before the test reads state. Delaying item two's checks after both builds started reproduced the missing live entry locally. The diagnostic showed item one in `Done` in the archive with a candidate (nextest `6ed19a11-bd7d-4d1f-8fbb-460d80ce90b3`). The CI panic did not identify which key was missing.

The test now accepts a candidate from either live state or the archive. It also observes the first build's barrier before enqueuing item two, replacing the 500 ms sleep. The two builds still have to reach the barrier before either can commit its candidate. This fixture has a 20-second barrier and a 30-second build limit. The separate tests using the four-second barrier keep that bound.

With the same diagnostic delay and an explicit assertion that item one was archived as `Done`, the fixed test passed under both leak guards (nextest `69a2f207-c7cb-4841-9acd-d514e2cdca1a`). The diagnostic delay and assertion were removed after that check.

All 59 concurrency and coding tests passed with three test threads under both leak guards on the final fixture (nextest `ff077ddc-797f-4611-b115-4e91fe6f4ff5`). The late-enqueue test passed in 2.261 seconds.

### Soak with the late-enqueue sweep fix

`landing/ov-1539` advanced to `a524bfda8`, which includes group S and the earlier fixes. The streak restarts at zero. [CI run 46596992883](https://github.com/taneliang/farcooler/actions/runs/46596992883)

The completed rounds are in [`soak-46596992883.jsonl`](soak-46596992883.jsonl).

| Run | Attempt | Archive job | Shard 1/2 job | Shard 2/2 job | Consecutive passes |
| --- | --- | --- | --- | --- | --- |
| 46596992883 | 1 | pass (142468627852) | pass (142475438171) | pass (142475438299) | 1 |
| 46596992883 | 2 | pass (142483625282) | pass (142490104015) | pass (142490103756) | 2 |
| 46596992883 | 3 | pass (142498474570) | pass (142503025344) | fail (142503025287) | 0 |

### T. The enrollment fixture depends on attributing the test process

`a_mac_enrolls_twice_and_gets_a_line_with_a_shell_behind_it` enrolled Key A, then the same session got `person_only` for Key B. Both calls reach the same caller gate before the daemon evaluates the key's scope or shell-access fields. With the old subprocess fixture, that gate identified the test through the real Unix peer PID and live process topology. The log confirms the refusal from the caller gate. It does not distinguish a timed-out process read from another failure to attribute that caller. [Failed shard job 142503025287](https://github.com/taneliang/farcooler/actions/runs/46596992883/job/142503025287)

The six client enrollment tests now use a private listener with an explicit local-owner peer, following the daemon's `rpc_over_socket` fixture. They still exercise the real client session, socket transport, daemon enrollment and revoke RPCs, and scratch key file. The shell-scope test also checks the exact refusal so that a caller-attribution failure cannot satisfy it. The daemon retains its separate live caller-seat and admin-from-pane tests.

All 34 client integration tests and 36 daemon caller-seat, person-access and held-queue admission tests passed locally with three test threads under both CI leak guards. The guards reported no leaks. The leak-check lint also passed. An initial full client run inherited the workflow's private hook socket and four unrelated permission-hook tests failed. Running with that workflow context cleared reproduced the CI fixture environment.

### Soak with the enrollment fixture fix

`landing/ov-1539` advanced to `8eb1ac045` with the group T fixture and all earlier fixes. The streak starts at zero on this revision. [CI run 46616973824](https://github.com/taneliang/farcooler/actions/runs/46616973824)

The completed attempts are in [`soak-46616973824.jsonl`](soak-46616973824.jsonl).

| Run | Attempt | Archive job | Shard 1/2 job | Shard 2/2 job | Consecutive passes |
| --- | --- | --- | --- | --- | --- |
| 46616973824 | 1 | pass (142536668429) | pass (142547024924) | cancelled (142547024831) | 0 |
| 46616973824 | 2 | cancelled (142559957563) | — | — | 0 |
| 46616973824 | 3 | pass (142601570421) | pass (142608565000) | pass (142608564988) | 1 |
| 46616973824 | 4 | pass (142617923690) | pass (142624588970) | pass (142624589078) | 2 |
| 46616973824 | 5 | pass (142634351756) | pass (142636638563) | cancelled (142636638640) | 0 |

GitHub cancelled shard 2/2 without assigning a runner or starting any steps. Its annotations cite macOS arm64 runner capacity. The archive and both shards were requested again on the same revision, with a streak of zero. [Cancelled shard job 142547024831](https://github.com/taneliang/farcooler/actions/runs/46616973824/job/142547024831)

In attempt 2, GitHub reported the same capacity issue for the archive. The shard matrix was skipped before expansion (job `142568726652`). Attempt 3 starts at zero on the same revision. [Cancelled archive job 142559957563](https://github.com/taneliang/farcooler/actions/runs/46616973824/job/142559957563)

In attempt 5, GitHub again reported insufficient macOS arm64 runner capacity. Shard 2/2 had runner ID 0 and no steps, so the cancellation reset the streak to zero. [Cancelled shard job 142636638640](https://github.com/taneliang/farcooler/actions/runs/46616973824/job/142636638640)

### Soak restarted on the ticket head

`landing/ov-1539` advanced to `09cf0049d`. The diff from `8eb1ac045` contains only soak evidence. The new run starts at zero. [CI run 46658681554](https://github.com/taneliang/farcooler/actions/runs/46658681554)

The completed attempts are in [`soak-46658681554.jsonl`](soak-46658681554.jsonl).

| Run | Attempt | Archive job | Shard 1/2 job | Shard 2/2 job | Consecutive passes |
| --- | --- | --- | --- | --- | --- |
| 46658681554 | 1 | cancelled (142682191463) | — | — | 0 |
| 46658681554 | 2 | cancelled (142701612239) | — | — | 0 |

GitHub cancelled the archive before assigning it a macOS arm64 runner. The shard matrix (job `142701338340`) was skipped before expansion. GitHub accepted a rerun of the archive and its dependents on the same revision after attempt 1 completed. [Cancelled archive job 142682191463](https://github.com/taneliang/farcooler/actions/runs/46658681554/job/142682191463)

The orchestrator moved acceptance item 4, the 20 consecutive macOS passes, to **ov-1568**. The soak driver was stopped and attempt 2 was cancelled while the archive was still queued. The archive acquired no runner, and neither shard ran. The longest recorded streak remains seven in run 46229044853. [Cancelled archive job 142701612239](https://github.com/taneliang/farcooler/actions/runs/46658681554/job/142701612239)

## Proposed tickets, for the orchestrator to file

1. **Engine: process reads refuse callers under load.** This is group A in production. A slow read on a busy Mac fails closed as if the process were unreadable. That refuses an orchestrator's command, or holds a message with "couldn’t read the agent pane’s processes". Options:
   - Start the deadline when a worker starts the read, not when it is asked.
   - Retry a read that timed out once, before refusing.
   - Tell a slow read (the worker is running) from a stuck one (the read is waiting in exec), and refuse only a stuck one.
2. **Tests: answer_wake stand-in waits fail unexplained.** This is group J, five tests with one failure each:
   - `a_command_is_held_through_a_registry_being_written` (46180652734)
   - `an_answer_is_told_exactly_once_across_a_restart` (45917409495)
   - `a_shell_in_the_pane_is_claude_gone` (46047949168)
   - `an_earlier_or_another_prompt_is_not_it` (45745920454)
   - `a_persons_message_to_a_busy_codex_goes_by_the_queue` (45568814028)

   The same process reads as group A are on their path. Log the held reason so a future failure can distinguish an unreadable process from the other send outcomes. `a_shell_in_the_pane_is_claude_gone` measured 6.398 s against a 6 s assertion and an 8 s torn-read cap. It panicked before checking the final notice. Capture the notice and the timer outcome so scheduling delay can be distinguished from taking the torn-read path.
3. **Tests: workflow runtime failures still needing investigation.** These are the remaining group K tests:
   - `ov1425_restarts_reviewed_tickets_in_place_with_one_notice` (45896599358)
   - `published_policy_is_pumped_without_start_commands_and_can_pause_and_resume` (45263849183)
   - `workflow_native_builds_overlap_each_on_its_own_hook_socket` (45875465012, 45745920454)

   The overlap test reports a one-minute build timeout in 45875465012 and a native session lost without a receipt in 45745920454. Check the first against its step deadline and the second against ov-1475's exit settlement fix. The published-policy test left one provision `Uncertain`. The reviewed-ticket test only printed its failed `WaitingReview` assertion. Run 45853106520 also failed the late-enqueue test at the receipt assertion. That older log omitted the refusal reason. The group S fix now reports the receipt error and holds the first build at the barrier while sending the enqueue.

## Verification on the assigned base

The ticket branch was rebased onto `4ebf81f2c`. The rebase resolved a conflict in `.config/quarantine.txt` by preserving the assigned base's entries. The 1,713 selected daemon unit tests passed on macOS under the CI leak and tmux guards, with no reported leaks (nextest run `94c4c069-7d7f-4115-9dcc-0cddd5e7595d`). This includes the admission proof, native socket publication, candidate branch cleanup, and Git budget tests. The leak-check lint and self-test also passed.

After the stdio fixture and scoped topology changes, all 13 stdio tests and the four regression tests above passed with three test threads under both guards (nextest run `43e60214-5e5f-47f3-969d-7ea0c370f232`). The guards reported no leaks. The writer-sharing test took 5.576 seconds, including the runner's idle shutdown. The leak-check lint and self-test passed again.

The tree pushed for the group P soak passed 44 targeted tests under both guards with three test threads. The stdio, native hold, admission, native gate and git budget checks passed in nextest run `a5a76816-4459-4d99-9a55-2597f7b88382`. The process-read and candidate cleanup checks passed in `e148c65c-53f2-4d71-bab8-7973cb595726`. Both runs were leak-free. The leak-check lint and self-test passed. A direct invocation with the long engine scratch path as `TMPDIR` exceeded the Unix socket path limit. The guarded runs used the prebuilt binaries and the guard's short test fixture path.

Cargo outputs stayed in `$FARCOOLER_SCRATCH/target`. The CI wrapper gave tests a short real temporary path for macOS Unix sockets. Its SwiftPM cleanup fixture compiled a small package in that temporary directory and the wrapper removed it. The fixture also ran separately with its build output in `$FARCOOLER_SCRATCH`.

On the enrollment-fix revision, 900 selected daemon and tmux tests passed locally at three test threads (nextest `1a1acb73-4669-471c-a66b-3e856796f79f`). Four client integration tests in that run needed the standalone CLI binary. After building it in the assigned scratch directory, all 34 client integration tests passed (nextest `4774c0fc-3a59-4a11-8963-9743afb661f8`). Both runs used the CI leak guards and reported no leaks. The leak-check lint and self-test passed.

## Rebase onto landing base `9a9647a86`

The leak checker uses the base's per-test TMPDIR attribution and includes creation and modification timestamps in the same report. Creation time appears as unknown when the filesystem stat has no birth time. The Rust conflict resolutions retain the base's landing regressions, zero-token scenario and workflow store wiring alongside the ticket's branch-deletion and resumed-turn fixtures.

The leak-check lint and self-test, tmux leak-check self-test, all ten process-guard tests and macOS Rust selection check passed. A simulated stat result without a birth time also exercised the timestamp fallback.

The initial broad nextest run inherited the builder's native hook socket, which redirected four client permission-hook fixtures away from their own sockets. I stopped that run and cleared the builder's workflow routing variables for the verification run. The four fixtures then passed. The local landing gate already clears the native hook socket.

All 4,309 selected Rust tests passed at three test threads under both leak guards in nextest run `ab33b97e-cbc0-4474-8252-3b4ba0e55615`. This covered daemon unit tests, the stdio, RPC and landing socket integrations, and the client and tmux suites. Both guards reported no leaks. The SwiftPM cleanup fixture passed separately with its build output in `$FARCOOLER_SCRATCH` (nextest `f6c28424-7741-4979-b29a-841c8c902493`).

The remaining 168 daemon integration tests selected by the macOS CI filter passed at three test threads under both leak guards (nextest `62dd7b43-6e1c-4290-a265-a1c4469fae55`). Both guards reported no leaks.

The macOS soak remains assigned to ov-1568. Its workflow takes the landed ov-1539 commit as an input. [Soak workflow and run records](../ov-1568/README.md)

## Review findings

### U. Fixture readiness raced the process snapshot

`FixtureProcessGroups` in `scripts/lane-gate-lifetime-test.py` took its `ps` snapshot before reading the ready marker. The worker could publish the marker and stop while `ps` was collecting rows, so the test could see the stopped worker alongside an incomplete list of its fixtures and fail at `assertIn(pid, rows)`. The worker publishes the PID list atomically and then stops itself. The test now reads that list before taking the snapshot and polls for the worker's stopped state and every announced fixture's live state. It records the fixture group IDs before resuming the worker or signaling the owner, then checks those groups after the owner exits.

All four `lane-gate-lifetime-test.py` tests passed on macOS with the native Python first in `PATH`. The initial run passed both `FixtureProcessGroups` tests and failed the normal lane self-test because a subprocess found an x86-only `python3`. On a Linux VM, the same `FixtureProcessGroups.exercise` method used two real child process groups and recovered from one deliberately incomplete `ps` snapshot in each outcome (pass, fail, SIGTERM, and SIGKILL). The original test failed at `assertIn(pid, rows)` with the same injected snapshot. The Linux check used small process fixtures in place of the full Wire job's Cargo and tmux fixtures.

For the negative check, `end_session` in a scratch copy of the process guard skipped PIDs whose group was the tmux worker's group (`os.getpgid(pid) == child.pid`). Running the tmux fixture with a SIGKILLed owner exited 1 at the final assertion, `self-test left process groups alive: [16360, 16368]`. The test's teardown killed the surviving groups, and a process listing confirmed both groups had no live members.

### V. The cancellation PID file appeared before the write finished

The cancel fixture in `crates/daemon/src/workflow_runtime/coding_tests.rs` uses the existence of `STARTED` to submit a cancellation. A direct write creates an empty file first. Cancellation can kill the writer in that window, leaving the test to parse an empty PID after the run settles. Following ov-1533, the fixture now writes to a PID-specific sibling and calls `os.replace` before the reader can see `STARTED`. The matching fixture in `crates/daemon/tests/workflow_service_over_socket.rs` uses the same publication protocol.

All 69 selected macOS Rust tests passed (nextest `e2d8020d-40df-4f73-8078-8ae949775414`). The selection covered the workflow coding unit module and the full workflow service socket integration suite, including cancellation and shutdown/restart.

The PID-file audit found these other publishers using direct writes. The lane gate readiness marker in `process_guard.py` and the benchmark marker in `landing-benchmark-test.py` already stage and replace their files.

- `scripts/process_guard_test.py` publishes the fake runner and leaf PIDs and the real cargo fixture's `FC_TEST_PID`. The readers wait for nonempty leaf or test PID files.
- `coding_native_tests.rs` publishes child PIDs to `leftover`. Its `STARTED` publisher already stages and replaces the file. `coding_native_unread_tests.rs` publishes per-builder PID files, and `wire_commands.rs` publishes per-run markers for the 15-build benchmark.
- `watch/answer_wake/workflow_notice_tests.rs` writes a backend PID and JSON receipts containing process and group IDs.
- The shell fixtures with direct PID writes are in `crates/core/src/programs.rs`, `crates/tmux/src/server.rs`, and the daemon's `effect_runner.rs`, `native_hold_tests.rs`, `claude_key_exports_tests.rs`, `workflow_runtime/coding_native_quiesce_tests.rs`, `watch/answer_wake.rs`, and `watch/answer_wake/codex_turn.rs`.
- The standalone manager skill pressure runner (`scripts/manager-skill-pressure/run-claude.py`) writes its Claude child PID directly.

## Not done

- I did not change any production deadline (proposed ticket 1).
- The orchestrator still needs to file the follow-ups for groups J and K.
- Linux shard 2/4's `a_landing_gate_keeps…` failed 1 of 21 local runs at line 121, with output I did not keep (group N).
- I did not check how often the two quarantined tests failed on Linux CI, where `quarantine.py` reruns them and reports a pass after a failure as flaky. The scan covers 648 Linux jobs and was too slow to finish here. Neither test is among the macOS failures, where CI runs them without the quarantine.
- I could not show that all ten `.tmpXXXXXX` leftovers on `main` were group I's cause, because they were deleted unread.
