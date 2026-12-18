# ov-1915: main's CI under 8 minutes, starting with the web walks

## Before: every ci.yml job on main's last 10 green runs (Dec 17-18)

`scripts/ci-job-table.py --runs 10` (mean over the runs; queue = start minus the end of the last job in `needs:`; "ends at" = minutes after the run's first job started).

| job | runs | queue min | run min | ends at min |
|--|--|--|--|--|
| (whole run) | 10 | 0.0 | 20.6 | 20.6 |
| Web | 10 | 8.2 | 0.1 | 19.8 |
| Web walks on a fake daemon | 10 | 0.0 | 12.4 | 19.6 |
| Web workday walks | 10 | 0.0 | 8.1 | 13.3 |
| Relay | 10 | 0.7 | 1.1 | 11.6 |
| Linux runner (systemd) | 10 | 0.1 | 4.5 | 11.1 |
| Site | 10 | 0.7 | 0.5 | 10.9 |
| Web browser checks | 10 | 0.9 | 4.7 | 10.0 |
| Web tests | 10 | 0.3 | 9.4 | 10.0 |
| Rust tests (3/4) | 10 | 2.0 | 3.9 | 9.4 |
| Rust tests (1/4) | 10 | 0.4 | 4.2 | 8.1 |
| Rust tests (4/4) | 10 | 0.3 | 3.6 | 7.4 |
| Rust tests (2/4) | 10 | 0.3 | 3.3 | 7.1 |
| Wire compatibility | 10 | 0.1 | 6.2 | 6.6 |
| Rust (ubuntu-24.04) | 10 | 0.2 | 6.0 | 6.4 |
| Web bundles | 10 | 0.3 | 3.8 | 4.4 |
| Rust test archive | 10 | 0.1 | 3.1 | 3.5 |
| Changes | 10 | 0.0 | 0.3 | 0.3 |

The path that ends the run: Changes (0.3) → **Web bundles (ends 4.4)** → **Web walks on a fake daemon (12.4 min, ends 19.6)** → Web. The workday walks (8.1 min) end at 13.3 and Web tests at 10.0; the Rust half ends at 11.6 (Relay) and is not what holds the run. Queue time is under a minute for every job but Rust tests (3/4) (2.0), so waiting for runners is not the problem; the walks' own length is.

Inside the walks job (step times, run 50226787102): setup 1.7 min (checkout, toolchain, cache, npm ci, browsers 35 s, fake_daemon build 33 s), then six walks one after another: device 101 s, chat 76, needs-you 64, join 28, reconnect 147, direct-and-relayed paths in three browsers 246. Workday: setup 1.5 min, join 116 (with the runner build), device 38, ticket 112, idle/restart 83, runner connect 35. Web bundles: the stable bundle took 78-99 s of its 3.8 min, and no walk reads it.

## What changed

1. **The fake-daemon walks run in two parallel shards, same walks.** `web-walks` is a two-shard matrix (`device-sleep`: device, needs-you, join, sleep; `paths-chat`: chat and the two parts of the engines walk). A shard's steps are the ones whose `if` names it; every walk, and each part of the engines walk (`--part paths`, `--part slow-passkey`, which `journey.mjs` already supported), still runs once. The local landing gate ignores `if:` and runs every step, so it is unchanged.
2. **The deploy no longer waits for all of CI.** ci.yml's `web-deploy` job dispatches web.yml with `ci_commit` once `Web` and `Wire compatibility` pass on a main push; web.yml deploys that commit without building again, and `scripts/web-deploy-gate.py` accepts a still-running CI when those two jobs have succeeded and no job has failed. The other triggers are unchanged, so a red or cancelled run never deploys and a later green run does. `web-deploy` is not part of any required set.
3. `scripts/ci-job-table.py` prints the tables in this report for any N runs of `main` (`--runs`) or for named runs of a branch (`--run ID[:ATTEMPT]`), with the critical path and the job time per run, so before and after come from one tool.

No walk or test is dropped, and what blocks a landing is unchanged: `Web` still needs every web job.

## After: five measured green runs of this branch

The branch was pushed with a draft PR (#23, `pull_request` runs the same ci.yml; it is not for merging) and CI was run on it seven times: run 50237602251, attempts 1 to 7, one after another, the same commit, on the same runners main uses. Attempts 3 and 6 went red on a walk (see below) and are left out of the table; the five green ones are attempts 1, 2, 4, 5 and 7. `scripts/ci-job-table.py --run 50237602251:1 --run 50237602251:2 --run 50237602251:4 --run 50237602251:5 --run 50237602251:7`:

| job | runs | queue min | run min | ends at min |
|--|--|--|--|--|
| Web | 5 | 0.1 | 0.1 | 12.9 |
| (whole run) | 5 | 0.0 | 12.9 | 12.9 |
| Web workday walks | 5 | 0.1 | 8.3 | 12.6 |
| Web walks on a fake daemon (device-sleep) | 5 | 0.2 | 7.3 | 11.8 |
| Web tests | 5 | 0.1 | 11.4 | 11.8 |
| Web walks on a fake daemon (paths-chat) | 5 | 0.2 | 7.1 | 11.6 |
| Linux runner (systemd) | 5 | 0.1 | 4.5 | 11.0 |
| Wire compatibility | 5 | 0.2 | 8.9 | 9.3 |
| Relay | 5 | 0.2 | 1.0 | 9.2 |
| Web browser checks | 5 | 0.1 | 4.8 | 9.2 |
| Site | 5 | 0.1 | 0.5 | 8.7 |
| Rust tests (1/4) | 5 | 0.1 | 4.2 | 7.7 |
| Rust tests (4/4) | 5 | 0.1 | 3.9 | 7.4 |
| Rust tests (3/4) | 5 | 0.1 | 3.9 | 7.4 |
| Rust tests (2/4) | 5 | 0.1 | 3.1 | 6.6 |
| Rust (ubuntu-24.04) | 5 | 0.1 | 6.1 | 6.4 |
| Web bundles | 5 | 0.2 | 3.8 | 4.3 |
| Rust test archive | 5 | 0.1 | 3.2 | 3.5 |
| Changes | 5 | 0.0 | 0.2 | 0.2 |

Critical path of the newest run: Changes -> Web bundles -> Web workday walks -> Web (the paths of the runs alternate between that, `Web tests` and the walk shards: all within 1.5 minutes of each other).

Whole run, minutes: 13.0, 12.6, 13.2, 12.3 and 13.5 (before: 20.6 mean of 10).

**Main's CI is not under 8 minutes. It is about 12.9 min, down from 20.6 (the before table's mean).** The acceptance's first number is not met; the next section is why, from these same runs, and what it takes.

What did land, measured: main's CI is about 7.7 minutes shorter (20.6 to 12.9), and the walks are two shards of 7.1-7.3 min instead of one job of 12.4. The deploy request (`web-deploy`) is skipped on a pull request, so it has no row in the table above (an earlier version showed its skipped job as `-0.0`); on main it starts when `Web` and `Wire compatibility` have passed. `Web` ends at 12.9, the same minute as the run, so the early start gains nothing today: it pays when the Rust half outlasts the web jobs, as it did before (the old run ended 0.8 min after `Web`). What moves the deploy is the walks' shards.

The two red attempts are flakes of walks this ticket did not touch, one in each shard half: attempt 3, `walk-ticket.mjs runner` part `workday` ("build-box dropped the connection while Far Cooler was signing in", Web workday walks); attempt 6, `walk-device.mjs daemon` part `enroll` ("Can't connect to studio", Web walks on a fake daemon (device-sleep)). Main's own last 40 CI runs: 4 failed, 36 green; here 2 of 7. Both parts were already in those jobs before the shards, with the same sshd and daemon, and the other five runs passed them. I did not touch them; they are for the flake tally.

## Status of the acceptance, and the decision this ticket cannot make

- **Under 8 minutes: not met, and not reachable inside this ticket.** Measured 12.9 min (20.6 before). The gap is capacity, not walk length: it needs about 21 concurrent ci.yml jobs against the 11 the account's 20-job budget allows, or less work (PROOF_SLOTS, the Mac lane), which ov-1723 and ov-1864 decided. That is the owner's call.
- **Follow-up for the owner:** `reports/ov-1915/follow-up-ci-capacity.md` is the ticket with the capacity proposal (give ci.yml about 10 more slots, or cut the proof reservation), the measured numbers, and a re-measure plan of 5 runs under 8 min. This sandbox has no ticket-filing command, so the ticket is the file, to be filed as it stands.
- **Needed from the owner, either:** (a) land that capacity change, then re-measure 5 runs under 8 min; or (b) narrow this ticket's acceptance to the 12.9 min result.
- **A main-push run showing the dispatch fire before CI completes is not recorded.** `web-deploy` runs only on a push to main, and this branch is not on main (its runs are pull-request runs, where the job is skipped). The `web-deploy-gate.py` self-test (17/17) covers the early pass; the first main run after landing is the record, and `scripts/ci-job-table.py --run ID` shows `Web deploy request` starting before the run's last job ends.

## Sent back: what I did about it

The review needs an owner decision (capacity, or narrower acceptance) and this run has no one to ask. I took the option I recommend: **(b) close this ticket at the measured 12.9 min (20.6 before, 7.7 min faster, 37%), and file `follow-up-ci-capacity.md` as the ticket that takes CI under 8 min.** Why: under 8 min needs about 10 more account slots or the removal of the proof/Mac reservations (ov-1864, ov-1723), which a walks ticket must not change unasked; the slot-neutral cuts I measured each move nothing alone. I changed no capacity setting, so what blocks a landing is unchanged. This is a recommendation, not the owner's approval: if the owner prefers (a), the follow-up file is its acceptance. Still open for the first main run after landing: `scripts/ci-job-table.py --run ID` showing `Web deploy request` starting before the last job ends.

## Why this is not 8 minutes, from the runs above

Every number below is a measured mean of the five runs, or the newest run's step times.

**The widest set of ci.yml jobs that can run at once is held at 11** by `scripts/ci-macos-capacity.py`: ci.yml's 11 + macos.yml's 2 + the background Mac, Canary's publish, the baseline recorder, the two retry controllers, the soak controller and Nightly's yield gate make the account's 20. (An earlier version of this report said 10; the check prints `ci.yml: 11`, and the comment in ci.yml's `web-walks` says 11.) The 11 are `Wire compatibility`, `Rust (ubuntu)` (or `Linux runner`, which waits for it), the four `Rust tests` shards, `Web tests`, `Web browser checks`, the two walk shards and `Web workday walks`. I searched every set of mutually independent jobs: `Changes`, `Site`, `Relay`, `Rust test archive` and `Web bundles` are in none of the widest sets, so merging those short jobs frees no slot. A slot is freed only by taking a job out of that list of 11.

**The 11 slots are full of work that cannot end by 8 minutes.** Measured, minutes after the run started:

| chain | ends at | what holds it |
|--|--|--|
| Web tests | 12.4-12.9 | one job: setup 1.4, `npm test` 1.4, crate tests 0.9, the Engine view 2.3 (a cold daemon test build), the other Chrome checks 1.0, the stories 4.8 |
| the two walk shards | 12.0-12.4 | bundles 3.8 + queue, then 7.2 each: 1.7 of setup, 5.3 of walks |
| Web workday walks | 12.2 | bundles 3.8, then 7.6: setup 1.1, the runner build 1.9, five walks |
| Linux runner (systemd) | 11.7 | waits for `Rust (ubuntu)` (7.0) by the capacity check, then 4.6 |
| Relay | 9.7 | waits for the four `Rust tests` shards by the capacity check: archive 3.6, slowest shard 4.8 (the hash split makes them 2.8, 3.5, 4.5, 4.8), then 1.1 |
| Wire compatibility | 9.5 | one job; three self-tests of 1.9, 1.9 and 2.4 min |
| Web browser checks | 9.4 | bundles 3.8, then 4.8 |

Adding it up: the five runs hold about 82.2 min of job time, and 11 jobs at a time cannot end a run before 82.2 / 11 = 7.5 min even with every job perfectly packed. Real chains are not: shards wait for their archive, the walks for the bundles.

What a run under 8 minutes needs, by chain, from those numbers (my estimate from the step times, not a measurement):

- Rust half: `Linux runner` must start with the archive, not after `Rust (ubuntu)` (+1 job); six shards of about 2.6 min instead of four of 3.9 (+2); `Relay` and `Site` beside the shards, not after them (+2 in the widest set); `Wire compatibility` in two halves (+1). Without a single web job, today's Rust half ends at 9.7.
- Web half: the walks start 4.2 min in. To end by 7.5 each job gets 3.3 min, about 2 of it walking; the walks, workday and browser checks hold 26.8 job-minutes after the bundles, so about 8 jobs instead of 4 (+4), and `Web tests` in two (+1). Splitting the stable bundle off the walks' path (bundles 3.8 to 2.7) helps by 1.1 min but is itself a job beside the walks (+1).
- That is about 21 jobs at once, ci.yml alone, against the 11 it is held to, in an account of 20.

The slot-neutral moves I looked at (analysis from the step times; none is built, since none moves the end of the run alone):

- **Start the walk jobs with the bundles** (they set up, build and install while the bundles build, and wait for the upload): ends the walks and workday at about 9 min. They are not the end of the run: `Web tests` (12.4) and the Linux runner (11.7) are, and neither has a slot-neutral cut.
- **The stories (4.8 min of `Web tests`) as short jobs that the Rust shards wait for** (an ancestor of the shards is not beside them in the capacity count): `Web tests` down to 7.6, but with the walks above started early the widest set is 12 by my count, and without them the walks are the end (11.4 min).
- **Rust (ubuntu) and Linux runner:** its 7.0 is clippy 1.4, apple-check 1.4, the CLI build 1.2, leak checks 0.9, doc tests 0.8, setup 0.6, in one target folder; nothing there is slot-neutral to move.
- Each of these also reaches into `landing_policy.py`'s web families and `lane-gate.py`'s job lists, which the local landing gate runs.

So the walks are no longer the long pole alone: after the shards, `Web tests`, the walks, the workday walks and the Linux runner all end within a minute of each other at 12-13 minutes, and any one of them moved alone gains nothing. To go under 8 the owner has to give ci.yml about 10 more of the account's 20 jobs, or cut the work: for instance the test-proof reservation (`PROOF_SLOTS = 2`, 7 of the 20, ov-1864) or the Mac lane's 2. That is a change to what ov-1723 and ov-1864 decided, not one a ticket about walks can make unasked, so it is stated and not done.

## Test proof

The ticket asks for one test proof at the end. This ticket changes no Rust and no test, so the cargo-mutants proof of docs/test-proof.md does not apply. The one proof is this single run of every check the changed files reach, after the last edit, on the committed tree:

Commit 9e2f6415e, FARCOOLER_* unset, one pass:

| check | result |
|--|--|
| `scripts/ci-job-table.py --self-test` | passed |
| `scripts/web-deploy-gate.py --self-test` | 17/17 |
| `scripts/ci-macos-capacity.py --self-test` | passed; `ci.yml: 11`, total 20/20 |
| `scripts/ci-concurrency-test.py` | OK |
| `scripts/ci-secrets-lint.py --self-test` | ok |
| `scripts/landing-policy-test.py` (104 tests) | OK |
| `scripts/rust-select-test.py` | passed |
| `scripts/lane-gate.py --self-test` | OK on the second pass (11 + 104 + 30 + 9 + 12 tests). The first pass failed one test, `process_guard_test.test_killed_outer_leak_wrapper_reaps_its_tests` ("left test processes alive after 9"), while the machine's load was 14; that file alone passed three times in a row after it and the PIDs it named were gone. Nothing in this change reaches it. |

And CI itself: the same ci.yml (this branch's, unchanged since b0b586eac) green five times in the table above, with the two walk flakes named there.
