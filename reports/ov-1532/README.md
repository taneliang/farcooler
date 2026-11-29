# ov-1532: CI and the landing check run the Engine view's browser check

## What runs now

CI's "Web bundles and browser checks" job has a new last step, "Check the Engine
view in Chrome". It removes any old page file, runs the daemon test that writes
the 340-item page (`--lib ov1486_a_board`), then runs `engine-check.mjs` over it.
If the test is renamed and writes no page, the step fails.

The landing check reads that step from `ci.yml`, so it runs the same script. Its
path rule is the web job's, not the narrower one for the browser walks, so a
`services/relay` change runs it too. `lane-gate.py --self-test` fails if a web or
relay change would no longer plan it.

## Planted failure

The plant changes the separator in each row's status line
(`engine-view.ts`, `${row.step} · ${row.status}` to a hyphen). It was made in a
scratch clone and isn't on this branch.

- **Landing check:** `lane-gate.py --landing --only web` failed. Every other step
  that ran passed. The new step was `FAIL (exit 1)`.
- **CI's step:** I ran the step's `run:` script, as parsed from `ci.yml`, with
  `bash -eo pipefail` from `services/web`. It exited 1.
- In both, the two "every ticket of a 340-ticket board shows" cases failed (320
  and 1280) and the other 10 passed.
- With the line restored, CI's script exited 0 with all 12 cases passing.

**CI's step was run on this Mac, not on GitHub Actions.** Nothing was pushed.
The planted and restored runs used `ci.yml` as it was before the timeout change
below, which doesn't touch the step.

## On the new base

After rebasing onto `77d5ec65d` (no conflicts), I ran these on this Mac:

- CI's step, as parsed from `ci.yml`: exit 0, all 12 cases passed. It took 306 s
  from an empty target directory (the build was 298 s), with Node 24. The load
  was 76 shortly before it started. This isn't comparable with the times below.
- `lane-gate.py --self-test` and `actionlint` on `ci.yml` passed.
- `ci-job-time-check.py` put this job's slowest of 4 runs, none with the new
  step, at 59% of the 40 minute limit.

I didn't repeat the planted failure or the full landing check after the rebase.
The new base doesn't change the workday walk's runner, so the cancel answer below
wasn't retried.

## Added time

On this M-series Mac:

| Run | Step time |
| --- | --- |
| In the planted landing check (daemon test build not yet compiled; load about 20) | 216 s, of which the compile was 211 s |
| CI's script in the target directory the workday step had just filled, as on CI | 155 s (11 workspace crates compiled, 150 s) |
| CI's script again, everything already compiled | 4 s |

- **Landing check:** expect about 3.5 minutes more when the daemon's test build
  isn't compiled yet. The whole planted `--only web` run took 1839 s. The step
  builds in the shared `target/`, which the Rust family also uses. I didn't
  measure waits on Cargo's lock when both run.
- **CI:** not measured on Linux. My estimate is 2.5 to 3.5 minutes. The basis is
  the 155 s above, and that the workday step takes similar time on CI (360 to
  496 s in five green runs) and here (399 s).

### The job's time limit went from 30 to 40 minutes

In 17 green `main` runs, the job took 18.1 to 27.0 minutes (median 22.5), against
a 30 minute limit. `ci-job-time-check.py` fails a job past 85% of its limit
(25.5 minutes at 30), so the slowest runs were already over before this ticket.
With about 2.6 minutes more, the slowest would be near 29.6 minutes and could be
cancelled with no verdict. The script asks for 25% headroom, which is 37 minutes,
so the limit is now 40.

This stops timeouts. It doesn't make the job fast, and it is well over a 15
minute target. Splitting the job is worth its own ticket.

## Can one press (cancel) run against the workday walk's real runner?

**Yes, with changes to the walk's runner. It can't today.** The check's presses
still answer from a stand-in session.

I tried this with `farcooler workflow cancel` over the runner's local socket, on
throwaway patches to `web_workday_runner.rs` that aren't on this branch.

| Runner | Result |
| --- | --- |
| Unchanged | `workflow get` is refused ("this runner is running an older Far Cooler that can't do this yet"). The example never calls `start_workflows()`. |
| Engine started, a waiting run added, walk's landing seeded as now | Cancel refused: `"Err":"Invalid"`. |
| Same, but without writing the seeded landing | Cancel accepted, actor `owner`; the run ended `Cancelled`. |

What it needs:

1. **Start the engine** (`service.start_workflows()`) before the runner serves
   connections.
2. **Put the cancel on the `studio` runner.** Add a run through the engine's
   `Enqueue` that waits for the owner's approval. While the walk's hand-seeded
   landing was in the state, cancelling that other run was refused. I think it's
   because the landing is a group with no members, but I only tested with and
   without the whole landing. Only `build-box` is ever told to seed it
   (`open-landing`).
3. **Keep the engine off on `build-box`, or rework its landing.** With the engine
   on, the seeded landing read `WaitingSlot`, not the `Running` it was written
   as. With the unwritten-landing patch, the plain item it started from ended
   `Failed`. The walk's Plan step waits for "Checking Here", so I expect it to
   break. I didn't run the walk with the engine on.
4. **Add the walk step:** open Engine, press Cancel, confirm, then check the
   run's state with the CLI.

**Not tested:** a press from the browser. By reading the code, the walk's browser
session reaches the runner with control scope and no device ID, which
`person_of_device` treats as the owner. I also didn't check that the walk's
runner shows the Engine view in the web app, or try the `studio` setup.

## Found on the way

On this shell, `node` was an x86 build that can't run here. The landing check's
first quick `node` step failed with `Bad CPU type in executable`, before the gate
printed which Node 24 it had picked. I reran with Node 24 first on `PATH`, and
unset `FASTLANE_SESSION` for the Go step (see ov-1530's report). I changed
neither behavior.
