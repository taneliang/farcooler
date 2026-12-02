# ov-1577: the five unexplained workflow test failures

ov-1539's group K had five workflow-runtime failures in 100 `main` runs that it could not tie to a cause. Each is traced here from its CI log. Two causes account for four of them, and the fifth was a test that read a stale revision.

| # | Run (attempt, job) | Commit | Test | What the log shows | Cause | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 45263849183 (3, 138057089419) | 402409c0b | `published_policy_is_pumped_without_start_commands_and_can_pause_and_resume` | Ticket `c` at Provision in `Uncertain`. The other four moved on. | **P**: provision race | Fixed by ov-1526 and ov-1455 |
| 2 | 45745920454 (1, 139666781608) | ebc4b7867 | `workflow_native_builds_overlap_each_on_its_own_hook_socket` | `two` at Provision in `Uncertain`. `one`'s build failed: "the native session was lost without a receipt". | **P**: provision race | Fixed by ov-1526 |
| 3 | 45896599358 (1, 140177874019) | db397387a | `ov1425_restarts_reviewed_tickets_in_place_with_one_notice` | Only the failed `WaitingReview` assertion, after 2.3 s | **P** (most likely, not proven) | Fixed by ov-1526; the assertion now names each ticket's phase, stage and failure |
| 4 | 45875465012 (1, 140109325704) | be640e5e3 | `workflow_native_builds_overlap_each_on_its_own_hook_socket` | `one`'s build failed: "ran past the step's 1-minute time limit". `two` was at stage 3, Running. | **T**: the fixture's turn limit left about 1 s beyond the barrier wait | **Fixed on this branch** |
| 5 | 45853106520 (1, 140031447074) | 82d082f1f | `workflow_work_enqueued_during_a_sweep_starts_without_waiting` | `late.await.unwrap().result.is_ok()` failed. The refusal reason was not printed. | **R**: the test enqueued with a revision read 500 ms in, at a fixed time | Fixed by ov-1539 group S (9afd0657b) |

All five failing commits predate the fixes named above. ov-1526 (`60f7c8888`, committed Nov 28) is an ancestor of none of them. The runs were Nov 23 to Nov 26.

## P: two provisions in one sweep raced `git worktree add` (#1, #2, #3)

**The mechanism.** This is ov-1526's group D. `git worktree add` writes a new worktree's `.git/worktrees/<id>/commondir` a moment after its `gitdir`. In between, the file exists but is empty. A second `worktree add -b` in the same repository checks every worktree's refs, reads that empty file, and dies with `fatal: failed to read .git/worktrees/<id>/commondir`. By then it has already made its branch, so reconciliation correctly refuses to say that nothing was made. The Provision stays `Uncertain`.

**#1, published policy.** One sweep admitted all five tickets' provisions together. Ticket `c` is the one left at stage 0 in `Uncertain`, which is exactly that outcome. ov-1455 had already found this failure. It changed the test to provision one worktree per sweep and to use a fake load sample (541e48047, Nov 26). ov-1526 then removed the race in the daemon.

**#2, overlap, run 45745920454.** `one` and `two` provisioned in the same sweep, and `two` was left at Provision in `Uncertain`. `one`'s build waits at a barrier for `two`'s build to start. `two`'s build never started, so `one`'s fixture gave up and exited without a Stop hook. The engine reports that as "the native session was lost without a receipt". I reproduced that exact message on this branch by making the second build arrive after the barrier's wait ([overlap-no-overlap.txt](overlap-no-overlap.txt)). This failure is a consequence of P, not a native-settlement fault, so ov-1475 does not apply to it.

**#3, ov1425.** Its log prints only `assertion failed: keys.iter().all(|key| state.items[*key].phase == Phase::WaitingReview)`. The test pumps exactly four sweeps (clocks 2 to 5) and expects both tickets to reach a person's review. A plain `pump` starts only the effects that are ready and waits for them, and it does not retry one it skipped. So any ticket that falls a stage behind fails the assertion. Both tickets provision in the first of those sweeps, which is P's shape with two provisions instead of four or five. The test passed in 2.3 s, so nothing in it timed out.

**Proven or inferred.** #1 and #2 print the Provision `Uncertain` state, so the race is shown from their logs. #3 does not, so its cause is inferred from its shape and date, not shown. I tried to reproduce it with ov-1526's lock off. It passed 60 of 60 runs at six test threads ([ov1425-nolock.txt](ov1425-nolock.txt)), and 150 of 150 in the run below. Two provisions race far less often than five, and ov-1526 measured about one in fifty for four on macOS CI. The assertion now prints each ticket's key, stage and failure. If the test fails again, its log will name the cause.

**Reproduced on this branch.** I turned ov-1526's lock off with a temporary environment switch. I also set the published-policy test's work pool back to five, so all five provisions run in one sweep, as at 402409c0b. Each iteration ran that test and ov1425, 150 iterations at 12 test threads ([provision-race.txt](provision-race.txt)):

- With the lock off, published-policy failed 2 times in 150. Each time one ticket (`b`, then `d`) stopped at Provision in `Uncertain`, the same state as #1's log. ov1425 passed all 150.
- With the lock on, both tests passed all 150 iterations.

**Why it cannot recur.** Since ov-1526, a `worktree add` holds `git::worktree_metadata`'s lock exclusively, and every git that walks every worktree holds it shared. A second add can no longer read a half-written `commondir`.

## T: the overlap test's turn limit was the barrier's wait plus about one second (#4)

**The mechanism.** `native("barrier")` gave each build a 5-second turn limit (`process.timeout_ms`, the default arm). The fixture's barrier waits up to 4 s for the other build's session file. After the barrier, the build still runs `git add`, `git commit` and five hook calls. The engine reports any limit up to 60 s as "the step's 1-minute time limit", so the message hides that the real limit was 5 s.

In run 45875465012, `two` passed its build and reached stage 3, so the builds did overlap. `one` launched first and waited at the barrier for `two`'s launch. On a loaded 3-core runner, that wait plus the commit and hooks went past 5 s. The test's subject is the overlap and separate hook sockets, not the time limit.

**Shown.** I made the second build arrive 3.9 s after the first, and slowed the first build's post-barrier work by 1.2 s to stand in for a loaded runner:

- With the old 4 s barrier and 5 s limit, it failed with CI's exact reason, "The agent's turn ran past the step's 1-minute time limit" ([overlap-old-late.txt](overlap-old-late.txt)).
- With this branch's values, the same run passed in 10.2 s ([overlap-new-late.txt](overlap-new-late.txt)).
- With the second build 21 s late, past the new 20 s barrier, it still fails ([overlap-no-overlap.txt](overlap-no-overlap.txt)). The test can still catch builds that do not overlap.

**The fix.** The barrier waits up to 20 s, and a `barrier` turn gets 30 s. A passing run takes the same time as before, because both builds arrive within a second of each other.

## R: the late enqueue read its revision at a fixed 500 ms (#5)

**The mechanism.** At 82d082f1f, the test's late task slept 500 ms. It then asked the sweep for state and sent `Enqueue` with that state's `revision` as `expected_revision`. These were two separate inbox messages. Between them, the sweep could observe `one`'s provision or admit its build. Either commits a new revision, so the enqueue was refused as stale. The log omitted the refusal, so this is the only path in the test that fits `result.is_ok()` failing.

**Why it cannot recur.** ov-1539's group S fix (9afd0657b, on this branch) waits until `one` is at the build barrier before it reads state and enqueues. While `one`'s build waits there, nothing else commits a revision. The test now prints the refusal with `.expect("enqueue during the sweep")`, and it reads archived items as well as live ones.

## Verification

Commands ran with `CARGO_TARGET_DIR=$FARCOOLER_SCRATCH/target`, a short `TMPDIR`, and the engine's `FARCOOLER_*` routing variables cleared. Without that, the native tests inherit this builder's hook socket. The native tests also need `farcoolerd` built beside the test binary.

- **The two changed tests:** `workflow_native_builds_overlap_each_on_its_own_hook_socket` and `ov1425_restarts_reviewed_tickets_in_place_with_one_notice` passed 20 of 20 stress iterations at four test threads.
- **The affected suites:** all `workflow_runtime::coding_native::`, `concurrency_tests::` and `scheduling::` tests ran (100 tests). The first run had 5 failures, all from this Mac's setup, and none in code this branch changed:
  - Four tests need the `farcooler` CLI binary, and they passed once it was built.
  - `the_native_launch_refuses_the_quarantined_binary_behind_an_npm_codex_launcher` found nvm's x86 `node` ("Bad CPU type"). It passed with the arm64 node first on `PATH`.
- **Lint:** `cargo clippy -p farcooler-daemon --lib --tests -- -D warnings` passed.

No test was skipped, quarantined or retried. The temporary lock switch, the injected delays and the widened work pool were removed before the commit.
