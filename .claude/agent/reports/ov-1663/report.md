# ov-1663: Release builds publish minutes after CI

## What changed

- `canary.yml` now starts on the push to main, beside CI, instead of after CI finishes (`workflow_run`).
- `plan` checks that the commit is on main. It no longer decides whether to build.
- `wire` runs the wire lint, then the Linux archives (x86_64, aarch64) and the signed, notarized Mac runner binaries build while CI's tests run. The build jobs write nothing to R2; the Mac job leaves its signed binaries as a workflow artifact.
- `gate` is a Linux job that runs `scripts/canary-gate.py`. Its `publish` output is the only thing the two publish jobs act on, and neither names a status function:
  - It waits (up to 100 min) for CI's newest run on the same commit.
  - Only `completed` plus `success` passes. A failed, cancelled, timed-out, missing or unreadable run never counts as a pass.
  - A failed or cancelled attempt is not final while CI's automatic retry (`ci-runner-retry.yml`, up to 8 attempts) may still start another. The gate keeps waiting until the `Retry CI <id> attempt <n>` controller for that attempt has finished and a minute has passed with no new attempt, or until the deadline. A green attempt 2 therefore publishes. With no retry coming it refuses. If the controller never appears, it refuses after 15 minutes. The self-test covers a red attempt 1 then green attempt 2, a red attempt with no retry, and an attempt at the ceiling.
  - It steps aside when a newer commit on main has already passed CI. That commit publishes its own build.
  - After CI is fixed and re-run, "Re-run failed jobs" on the Canary run publishes the kept builds.
- `gate` needs `linux`, so the poller is not a third hosted runner beside the builds. `publish-mac` runs in the `canary-runner-manifest` queue, outside `background-macos`, and needs `publish-linux`, so the two never write the manifest at once for one commit. A Linux failure therefore holds the Mac line back; a Mac failure never holds Linux back. A Mac publish still running when the next commit's Linux publish starts could overlap it; the next push repairs a stale line.
- `publish-linux` and `publish-mac` are the only jobs that upload. They follow the independent-manifest design that landed in ov-1660: each reads the live manifest, verifies it against the pinned key (`merge-runner-manifest.sh`), replaces only its own platform's lines, signs, and uploads archives first and `latest` last, one at a time in the `canary-runner-manifest` group. The Mac job holds a Mac only for packaging, never for the wait on CI.
- The old `publish-canary-runner.sh` is gone: the package scripts now verify the live manifest and the one they sign inside the same job as the upload, so there is no job boundary left for it to guard. The signature is not weakened.
- `proto-lint.py` self-tests that both publish jobs need `gate` and run only on its output, that nothing uploads before its package script, that they share one manifest group, that there is no `always()` or `continue-on-error` on that path, and that no other job can write to R2.
- `ci-macos-capacity.py` models the new shape. Canary's two Linux builds stay out of the 20-job total, like the other short Ubuntu workflows (ov-1644), and are capped at two. Without that rule the total is 21.
- CI now runs the `canary-gate.py` self-test before merge.

## Before and after

Before: CI pass to Canary run end, from the last four finished main pushes (2026-12-06).

| Commit | CI passed | Canary run ended | Lag |
|---|---|---|---|
| 2959135a | 02:54:11 | 03:34:47 | 40 min 36 s |
| d04840a9 | 06:57:10 | 07:28:05 | 30 min 55 s |
| 13fc96f9 | 07:22:30 | 08:28:53 | 66 min 23 s |
| 5f54c322 | 09:30:42 | still running at 10:03 | over 33 min |

The old shape started after CI, then waited for CI to go quiet, then built Linux (about 10 min) and Mac (about 20 min).

After: **not measured.** This worktree cannot push to main, so the three real pushes are still owed.

- The publish step can start as soon as CI passes and the build is done.
- The build path is `wire` (about 1 min), then Linux (8-10 min), then the Mac job (about 20 min with notarization). That is about 30 min from the push.
- The last four main CIs took 27 to 58 min (27, 28, 29 and 58). The lag should be 0 to about 4 min, plus up to 30 s of gate polling.
- When CI is faster than about 30 min, the Mac chain is the limit.

Follow-up if the measured lag is more than a few minutes: let the Mac job build without waiting for Linux. It only needs the Linux archives at its packaging step, so it would poll for them there. That was left out because it cannot be tested without a real run.

## What Canary still does

1. Checks the commit is on main (`plan`).
2. Lints the wire against the baseline and every proto since it (`wire`).
3. Builds the static Linux x86_64 and aarch64 runner archives.
4. Builds, signs and notarizes the Mac standalone runner. It packages all three under one signed manifest.
5. Publishes to the runner feed in R2, once CI has passed on that commit.
6. `canary-baseline.yml` records the shipped wire as the baseline when a run ends.

## Removed because it only served the apps

- The wait for CI to go quiet (the `workflow_run` trigger and the quiet check) that kept Canary's Mac build off CI's runners.
- The Mac app's `.app` build, disk image, Sparkle appcast and its signing step.
- Canary's own Mac concurrency group (`canary-macos`). The Mac build (`mac-runner`) now shares `background-macos`; `publish-mac` queues in `canary-runner-manifest`. `ci-macos-capacity.py` counts `publish-mac` as a Mac outside the lock: the peak is landing 3 + background 1 + publish-mac 1 = 5, exactly the limit, and the total-job bound is 20 of 20.
- The skip of commits that changed only the site or docs. The runner build number is the commit count, so every commit publishes a runner.
- The app's jobs in `canary-shipped.py`'s ship list. Only `Publish the Linux runner` and `Publish the Mac runner` count as a ship now.
- `canary.yml` in `macos-entitlements-test.sh`'s signing-path list, since it no longer builds the app.
- Stale comments in `canary-baseline.yml` about a `workflow_run` Canary and cancel-on-next-push.

## Checks run

- `canary-plan.py`, `canary-gate.py`, `canary-shipped.py` and `proto-lint.py` `--self-test`: all pass.
- `ci-macos-capacity.py`, `ci-macos-capacity.py --self-test`, `actionlint.sh`, `copy-lint.py` and `macos-entitlements-test.sh`: all pass.
- No real workflow run was possible from here.

- After the rebase onto 2b1a84253: `mac-runner-package-test.py` passes; `linux-runner-package-test.py` cannot run on this Mac (its x86 node fails with Bad CPU type), so CI runs it.
