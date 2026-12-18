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
2. **The deploy no longer waits for all of CI.** ci.yml's `web-deploy` job dispatches web.yml with `ci_commit` once `Web` and `Wire compatibility` pass on a main push; web.yml deploys that commit without building again, and `scripts/web-deploy-gate.py` now accepts a still-running CI when those two jobs have succeeded and no job has failed. The other triggers are unchanged, so a red or cancelled run never deploys and a later green run does. `web-deploy` is not part of any required set.
3. `scripts/ci-job-table.py` prints the table above for any N runs, so before and after come from one tool.

No walk or test is dropped, and what blocks a landing is unchanged: `Web` still needs every web job.

## Why two shards, and why this is not 8 minutes

`scripts/ci-macos-capacity.py` holds the widest set of ci.yml jobs that can run at once to 10, so that CI beside the background workflows fits GitHub's 20 concurrent jobs. Each job added to that set is a failure of the `wire` job's capacity test: five walk shards plus four workday shards made it 18; the stable bundle split from the canary one (which would start the walks 80 s sooner) made it 11 with nothing else sharded. One extra job is all the budget has, and the walks job, the longest pole, got it.

Expected from the step times above, not measured (this branch was not pushed, and the five runs need the landing): bundles done at 4.4 min, then the fake-daemon walks about 105 s setup plus about 5.5 min of walking, so about 11.8 min, and the workday walks (unsharded, 8.1 min) about 12.5 min. Main's CI should end near 13 min instead of 20, and the deploy starts at that point, not after the Rust half and the Mac-independent jobs. It will not reach 8 min on this budget: Rust tests alone end at about 9.4 min, Relay at 11.6 and Web tests (9.4 min) at 10.

To fill in the after table once this is on main: `scripts/ci-job-table.py --runs 5`, against the 5 newest rows before it.

## What reaches 8 minutes (owner's call)

- Raise the job budget in `ci-macos-capacity.py` (it models the worst case of every background workflow running during a landing), or move a background workflow out of the way; then shard the workday walks four ways and split the stable bundle off (a measured design: bundles at about 3 min, longest shard about 5 min).
- Shard `Web tests` (9.4 min) and the Rust half (archive 3.5 min, then 3-4 min shards, then Relay), which are each over 8 min before the walks start counting.
- Trim each shard's setup: browsers 35 s and the fake_daemon build 33 s repeat in every job.
