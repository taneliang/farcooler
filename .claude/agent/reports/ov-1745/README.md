# ov-1745: CI during the gate on a landing candidate

## Why no landing used the candidate

The mechanism from ov-1269 is complete in the engine. The workflow published on
this board predates it: its landing group is `base, fold, gate-0, push, ci`,
with no `candidate` step. No code change alters a published definition, and
publishing takes a person's approval, so this ticket did not publish one.

## What is left to do, in order

1. Land this branch. The retry controller only changes once it is on main.
2. Update the runner, so its CI wait follows retries on `landing/` runs.
3. File the draft and approve it (`docs/ci-reruns.md`, "Changing a published
   workflow to candidate-first"; the filter is `candidate.jq` here). Applied to
   the definition published on 2026-12-08, the result passed the engine's
   validation against that bundle's adapter.
4. Measure the next 5 landings from gate start to green main.

## Acceptance

Neither item is met yet. Item 1 starts with step 3. Item 2 needs step 4.

## Item 2 is unlikely to be met as written

Running both at once saves the shorter of the gate and CI, less main's short
`changes`-only run. It saves a whole CI run only when the gate takes at least as
long as CI. The last 8 landings with both, from the runner's event log, in
minutes (CI is the wait after the push):

| gate | CI | gate start to CI done | projected saving |
|---:|---:|---:|---:|
| 15.4 | 18.2 | 33.7 | 15 |
| 54.0 | 18.2 | 72.3 | 18 |
| 16.0 | 28.3 | 44.5 | 16 |
| 26.9 | 30.4 | 57.4 | 27 |
| 0.5 | 35.4 | 36.0 | 0.5 |
| 19.5 | 20.4 | 40.0 | 20 |
| 0.5 | 20.3 | 20.9 | 0.5 |
| 30.7 | 14.3 | 45.1 | 14 |

The saving reaches the CI time in 2 of the 8. The projection ignores main's
short run and any change in CI's own length.

## Things to watch after the change

- CI caches (not measured). Main's run of a proven commit runs no job, so it
  saves no Rust cache under main. Candidate runs can read main's caches, but what
  they save is visible to their own branch only. CI could get slower after a
  `Cargo.lock` or toolchain change until some push to main runs the jobs.
- The landing place is now held through CI, since the push comes after it.
- The engine records no landing CI verdict for main when CI runs before the
  push, so ov-1465's inherited-failure attribution does not apply to a red
  candidate. The group's base wait still asks for a green base.
- A red candidate splits the group, as a red gate does. A group of one fails and
  its ticket goes back to build.
