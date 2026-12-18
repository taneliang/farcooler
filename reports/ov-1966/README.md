# ov-1966: main's CI under 8 minutes (after ov-1915's 12.9)

## Status: not met; two slot-neutral cuts are in, and their effect on main is not yet measured

- **Under 8 minutes, median of 5 runs: not met, and not measured.** This session could not push a branch or start a
  CI run: the `GH_TOKEN` it was given is rejected by GitHub (`gh auth status`: "The token in GH_TOKEN is invalid")
  and `git push` has no credentials. The "after" below is a forecast from step times, not a measurement. The first
  measurement is this commit's own CI run on its `landing/` branch, then main's next five:
  `scripts/ci-job-table.py --run <id>` and `scripts/ci-job-table.py --runs 5`.
- **Forecast: about 11.5 to 12.5 min**, down about 1.6 from main's current runs. That is because the walks and
  the workday start about 1.6 minutes sooner. Wire stops being one of the long jobs (8.1 to about 4 to 5 min), but
  it was not the end of any run.
- **Every check still runs once in CI.** Across ci.yml the `run:`/`uses:` steps are the same, each as often as
  before. The only additions are the new job's setup steps (checkout, toolchain, caches, `npm ci`, the wasm
  tools). The widest set of ci.yml jobs that can run at once is still 11 (`scripts/ci-macos-capacity.py`:
  `ci.yml: (11, 0)`, total 20/20).
- **Why 8 is not in reach with these two:** three more chains end at 10.4 to 11.4 min, and no single cut moves
  the run's end alone. The last section has each one's numbers and the move it needs.

## Before: main's last four green first-attempt runs (Dec 18, after ov-1915 landed)

`scripts/ci-job-table.py --run 50328749130:1 --run 50318668391:1 --run 50295405313:1 --run 50257379704:1` (the
same tool and definitions as ov-1915's report; read through the public API). These are the four
first-attempt green runs since ov-1915's shards landed. The other three green runs in that window are re-runs,
whose job times span two attempts. Means:

| job | runs | queue min | run min | ends at min |
|--|--|--|--|--|
| Web deploy request | 4 | 0.9 | 0.1 | 15.0 |
| (whole run) | 4 | 0.0 | 15.0 | 15.0 |
| Web | 4 | 0.9 | 0.1 | 14.1 |
| Web workday walks | 4 | 0.2 | 8.4 | 13.1 |
| Web walks on a fake daemon (device-sleep) | 4 | 0.3 | 7.7 | 12.5 |
| Web walks on a fake daemon (paths-chat) | 4 | 0.1 | 7.1 | 11.7 |
| Web tests | 4 | 0.5 | 10.0 | 10.8 |
| Linux runner (systemd) | 4 | 0.1 | 4.6 | 10.8 |
| Relay | 4 | 0.8 | 1.0 | 10.4 |
| Site | 4 | 0.5 | 0.5 | 9.7 |
| Web browser checks | 4 | 0.2 | 4.6 | 9.3 |
| Wire compatibility | 4 | 0.5 | 8.1 | 8.8 |
| Rust tests (1/4) | 4 | 0.1 | 4.3 | 8.5 |
| Rust tests (3/4) | 4 | 0.2 | 3.9 | 8.2 |
| Rust tests (4/4) | 4 | 0.2 | 3.7 | 8.0 |
| Rust tests (2/4) | 4 | 0.3 | 3.2 | 7.6 |
| Rust (ubuntu-24.04) | 4 | 0.3 | 5.4 | 6.0 |
| Web bundles | 4 | 0.4 | 3.8 | 4.5 |
| Rust test archive | 4 | 0.3 | 3.5 | 4.1 |
| Changes | 4 | 0.0 | 0.3 | 0.3 |

Critical path of the newest run: Changes → **Web bundles (3.9)** → **Web workday walks (8.0)** → Web → Web deploy request.
The last check ends at 12.6, 13.9, 15.1 and 14.7 min (mean 14.1). The 15.1 run's last job ended at 11.6, and then
`Web`, a 5-second job, waited 3.4 min for a runner. Job time is 80.3 min per run. Over 11 jobs at once, no
schedule ends a run before 7.3 min. ov-1915's own five runs of the same ci.yml (its report's after table) ended at
12.9.

Where the minutes go, from the newest run's steps (50328749130):

- **Web bundles, 3.9:** the stable bundle took 84 s, and no check reads it. The canary wasm took 64 s and the
  canary dist 14 s. Every walk, the workday and the browser checks wait for all of it.
- **Wire, 9.5:** three steps were 464 s of it, one after another: the gate's self-test 149 s,
  `gate-test-fixture-test.py` 138 s and `lane-gate-lifetime-test.py` 177 s. The landing check has run their parts
  side by side since ov-1876; CI ran them one at a time.
- **Web workday walks, 8.0:** setup 1.1, browsers 35 s, then the join step 129 s (most of it the runner builds),
  device 35, ticket 113, idle/restart 83, runner connect 41.
- **Web tests, 10.6:** stories 218 s, the Engine view 109 s (a daemon test build), `npm test` 72 s, browsers 49 s,
  `cargo test` of crates/web 42 s, rust-cache 33 s.
- **Rust (ubuntu) 5.6 → Linux runner 4.0:** clippy 72 s, apple-check 67 s, the bins build 58 s, the leak-check
  self-tests 51 s, doc tests 40 s; then the canary build 105 s and the systemd test 99 s.

## What changed

1. **Wire runs the gate's three slow self-tests side by side, as a landing check does.** The three steps keep
   their commands and their `if:`, and get `FC_SELF_TEST_SLOTS: ${{ runner.temp }}/self-test-slots`.
   `scripts/gate_self_tests.py` now makes that folder of four places when it is missing. The parts of
   `lane-gate.py --self-test` (seven tests and two halves of its own) then run four at a time. Each of the three
   steps does this, one step after another. The setup mirrors the landing check's (`gate_self_tests.take`): the
   self-test and the fixture test run side by side, and in the lifetime test only the normal run does.
   `lane-gate-lifetime-test.py` drops the variable for its killed run and its process-group cases, which run one
   after another as before. The local gate's `take` drops CI's folder from a step that holds a place of its own,
   so a landing check runs these exactly as it did. Measured on carson, same tree:

   | step | one after another | side by side |
   |--|--|--|
   | `HEAVY_LOCK_HELD=1 ./scripts/lane-gate.py --self-test` | 163 s | 59 s |
   | `python3 scripts/gate-test-fixture-test.py` | 159 s | 57 s |
   | `python3 scripts/lane-gate-lifetime-test.py` | 217 s | 93 s |
   | total | 539 s | 209 s (39%) |

   At that ratio CI's 464 s becomes about 180 s, so Wire goes from 8.1 to about 4 to 5 min.

2. **The stable bundle is its own job, `web-stable` ("Web stable bundle"), and `web-bundles` builds only the
   canary bundle the checks read.** `web-stable` starts with the run (needs `changes`). It runs the size gate's
   self-test, the stable build (`ci-web-bundle-and-browsers.sh --only bundle`, unchanged), its size gate and its
   `wrangler` dry run. `Web browser checks` now needs it as well as the canary bundles. That edge is what keeps the
   width at 11: `web-stable` and the browser checks never run at the same time, so the widest set is
   still {Wire, Rust, the 4 shards, Web tests, the browser checks or web-stable, the 2 walk shards, the workday}.
   `ci-macos-capacity.py` now requires that edge, and its self-test rejects a ci.yml without it ("the stable
   bundle beside the browser checks"). The browser checks still run when the stable job fails: their `if:` reads
   only `web-bundles`. `Web` needs and reports `web-stable`.
   In the local gate nothing runs differently: `lane-gate.py` lists `web-stable` before `web-bundles`
   (`WEB_CI_JOBS`, `CI_JOB_ALIASES`), and `landing_policy.web_families` puts its steps first in the web-bundles
   family. The stable build writes dist/ and the canary build then replaces it, as when one job built both. The
   step plan of that family is the same steps, run or skipped for the same reasons, as before (checked by printing
   it). `rust-select.py` knows the new job never runs Rust, and `docs/releasing.md` names it.

No walk, test, lint or build was dropped or moved between the local gate's families. What blocks a landing is
unchanged, except that `Web` now also fails when the stable build fails, which used to fail `Web bundles` anyway.

## After: forecast for the five runs this ticket asks for (not measured)

From the before table's means and the newest run's step times. Wire saves 0.61 of its three steps. Web bundles
loses the stable build and its two checks (about 1.7 min). Web stable bundle is its setup (about 0.9) plus that.
The other jobs keep their means and start when their `needs:` end.

| job | run min | ends at min (forecast) | before |
|--|--|--|--|
| Changes | 0.3 | 0.3 | 0.3 |
| Web bundles | ~2.1 | ~2.8 | 4.5 |
| Web stable bundle (new) | ~2.6 warm; its first runs build the wasm dependencies cold | ~3.3 | – |
| Rust test archive | 3.5 | 4.1 | 4.1 |
| Wire compatibility | ~3.5-4.8 | ~4.2-5.5 | 8.8 |
| Rust (ubuntu-24.04) | 5.4 | 6.0 | 6.0 |
| Rust tests (1/4 … 4/4) | 3.2-4.3 | 7.6-8.5 | 7.6-8.5 |
| Web browser checks | 4.6 | ~8.1 | 9.3 |
| Site | 0.5 | 9.7 | 9.7 |
| Web walks (paths-chat) | 7.1 | ~10.0 | 11.7 |
| Relay | 1.0 | 10.4 | 10.4 |
| Web walks (device-sleep) | 7.7 | ~10.8 | 12.5 |
| Web tests | 10.0 | 10.8 | 10.8 |
| Linux runner (systemd) | 4.6 | 10.8 | 10.8 |
| Web workday walks | 8.4 | ~11.4 | 13.1 |
| Web | 0.1 | ~11.5, plus however long it waits for a runner (0 to 3.4 min in the four runs) | 14.1 |

Critical path, forecast: Changes → Web bundles → Web workday walks → Web, as before, but about 1.6 min shorter.
Web tests and the Linux runner come next, 0.6 behind.

## What is between about 11.5 and 8 (for the next ticket)

Each of these has to be under about 7.5 by itself, since `Web` and `Changes` take the rest. None moves the end of
the run alone, because the others are within a minute of it:

| chain | ends (forecast) | the move, with the numbers it rests on |
|--|--|--|
| Web workday walks | 11.4 | Starts at 2.9, then 1.1 of setup, 35 s of browsers, about 85 s of runner builds and about 316 s of walks. The builds read no bundle: started beside the setup and download (an in-step `&`/`wait`, which the local gate's process guard has to allow), they save about 1.4. The walks need a third of their time cut: the runner stages already run two parts at once, so the next step is walks side by side. |
| Web tests | 10.8 | Stories 218 s (already four workers), Engine view 109 s, of which about 95 s is a cold daemon test build. The fixture that build writes could come from the Rust test archive, which already holds that test binary. That needs a cross-family download in the local gate. |
| Linux runner (systemd) | 10.8 | Waits for Rust (5.4) only for capacity. In Rust, the bins build (58 s) could be the `cargo check --workspace --bins` the local gate already runs instead (`archive_builds_the_binaries`). The fish, git-lfs and sshd installs serve no test there any more, and the leak-check self-tests (51 s) mostly wait. Together about 2 min, which brings this to about 8.8. Below that, the systemd test (99 s) has to run beside clippy. |
| Web walks (device-sleep / paths-chat) | 10.8 / 10.0 | `walk-reconnect.mjs daemon` runs sleep and tabs one at a time (165 s), and the two engines parts are two steps (171 + 73 s). The local gate already runs the sleep walk beside the other walk families, so `--workers 2` for those stages is the next try. It has to be measured on a 4-CPU runner, because both shards' walks have flaked once in seven runs before (ov-1915). |
| Relay, Site | 10.4, 9.7 | They wait for the four shards by the capacity rule, then for a runner (0.5 to 0.8 min of queue). |
| `Web` | +0 to 3.4 | A 5-second job that waits for a runner after the last web job. Account-wide queueing, not ci.yml's. |

The 80.3 job-minutes over 11 jobs give a floor of 7.3 min. Under 8 therefore needs both of these: the minutes
cut (the moves above, mostly running more inside each job, which costs no slot), and the jobs packed within a
minute of each other.

## Test proof

The ticket asks for one test proof at the end. This change touches no Rust and no product test, so the
cargo-mutants proof of docs/test-proof.md does not apply. The proof is one run of every check the changed files
reach, on the final tree, with `FARCOOLER_*` unset:

| check | result |
|--|--|
| `HEAVY_LOCK_HELD=1 ./scripts/lane-gate.py --self-test`, with and without `FC_SELF_TEST_SLOTS` | ok (59 s, 163 s) |
| `python3 scripts/gate-test-fixture-test.py`, with and without | OK (57 s, 159 s) |
| `python3 scripts/lane-gate-lifetime-test.py`, with and without | OK (93 s, 217 s) |
| `python3 scripts/landing-policy-test.py` (104 tests; one changed to cover the stable job's place in the family) | OK |
| `python3 scripts/landing-gate-test.py` | OK |
| `python3 scripts/gate-evidence-test.py` | OK |
| `python3 scripts/engine-gate-test.py` | OK |
| `python3 scripts/rust-select-test.py` | passed |
| `python3 scripts/ci-macos-capacity.py --self-test` | passed; `ci.yml: (11, 0)`, total 20/20 |
| `python3 scripts/ci-job-table.py --self-test` | passed |
| `./scripts/ci-job-time-check.py --self-test` | passed |
| `python3 scripts/ci-concurrency-test.py` | OK |
| `./scripts/ci-secrets-lint.py --self-test` | ok |
| `./scripts/ci-changes.py --self-test` | ok |
| `./scripts/web-gate-inputs.py --self-test` and the tree | ok |
| `./scripts/file-size-budget.py` | ok |
| `python3 scripts/rust-shards.py --self-test` | OK |
| ci.yml parses (PyYAML), and its steps are the same as before, each as often, plus web-stable's setup | yes |

CI itself, the one thing that measures this ticket, has not run on this commit (see Status).
