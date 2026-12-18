# ov-1966: main's CI under 8 minutes (after ov-1915's 12.9)

## Status: every cut the review asked for is in. The forecast is about 8.5 to 9 min. The 5-run measurement is ov-1983's.

- **Under 8 minutes, median of 5 runs: not measured here, by the manager's decision (Dec 18).** No agent holds a
  GitHub token, by design (ov-1943), so this branch cannot push or start a run. The manager's decision note on
  ov-1966 moves the five-run measurement to ov-1983, after landing. It reads this branch's own `landing/` run and
  main's next five with `scripts/ci-job-table.py --runs 5`, which reads the public API with no token. The
  estimate below comes from recent main runs' step times plus each cut's effect. It is a forecast, not a
  measurement.
- **Forecast after both rounds: about 8.5 to 9 min.** The first round's forecast was 11.5 to 12.5. Five chains
  now end within about a minute of each other, between 8 and 8.6. On this forecast, 8 is not reached yet. The
  last section names each chain and the move it still needs.
- **Every check still runs once in CI**, with the same command it had. Steps that now run beside others report
  their output and their result in a later step of the same job. The widest set of ci.yml jobs that can run at
  once is still 11 (`ci-macos-capacity.py`: `ci.yml: (11, 0)`).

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

## First round: what changed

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

## Second round (after the review): what changed

The review asked for four more cuts. All four are in, plus the Linux runner's edge, which the first cut made
possible. They rest on one new script, `scripts/ci-beside.sh`:

- `ci-beside.sh start NAME [--after EARLIER] <<'STEP' … STEP` starts a step's own commands in the background. It
  keeps the step's environment and folder and runs them as a `run:` step does (`bash -eo pipefail`), then returns
  at once. `--after` chains two such steps, so a job runs two lanes of walks and not five walks at once.
  `ci-beside.sh wait NAME…` (with `if: !cancelled()`) prints each one's output and fails if any of them failed. A
  name that starts with `ahead-` is a build that a later foreground step repeats: Cargo's lock makes the
  foreground build wait, find everything built and report any error, so it needs no wait step. The script's
  self-test (13 cases, run in Wire every time) covers start, the step's env and folder, pipefail, side by side,
  `--after` (also after a failure), a step never started, a start that outlives its step, and nothing left running.
- **The local gate reads a started step as its own commands, in its place.** It drops `wait` steps and `ahead-`
  builds (`lane-gate.py beside_in_place`; it already builds ahead in its own way). A ci-beside shape it cannot read
  is an error, so nothing ever runs as written. A landing check therefore plans, skips and selects every step by
  the same text as before. The plan diff, before and after, shows only these changes: the order of the moved
  steps, `--workers 2` on the sleep walk, the workday's build lines in a step of their own, and the rust job's
  lines below.

The cuts:

1. **Web workday walks.** `ahead-workday` starts the canary `farcoolerd`/runner and `farcooler` builds right
   after the cache restore, beside `npm ci`, the downloads and the browsers. "Build the workday binaries" runs
   the same two commands in the foreground. The walks then run in two lanes: the ticket walk, then runner
   connect, beside joining, then a device, then an idle page and a restart. Sequential walk time was 316 s; the
   lanes are 154 s and 162 s.
2. **Web tests.** The browsers are provisioned right after `npm ci`, and the stories check (218 s) starts beside
   the rest of the job. The Engine view starts beside the rest once `npm test` has finished, because `npm test`
   builds plan_view_bin in the same target. Their results come at the end, before the stories' pictures upload.
   *Not done: feeding the Engine view from the Rust test archive.* That would have made Web tests need the
   archive job (ends at 3.6 to 4.1) and download the whole test bundle, to save about 95 s. Run beside the other
   steps, the whole 109 s leaves the job's path without a new edge, so I chose that.
3. **Rust (ubuntu).** The bins build (58 s) is now `cargo check --workspace --bins`: nothing in this job starts a
   binary, and the shards link the archive's CLI themselves. The git-lfs, fish and sshd installs are gone: their
   tests run in rust-tests, which installs them. The Apple check (own target) and the three leak-check self-tests
   start beside Clippy. Locally, `archive_builds_the_binaries` now adds the alias and PATH step after that check,
   because the local suite still needs it. The local plan has the same steps as before.
4. **Walks on a fake daemon.** The fake daemon and, in paths-chat, the TURN server build from the start
   (`ahead-`). The sleep walk runs its two parts side by side (`--workers 2`). The walks run in two lanes: in
   device-sleep, enrolling then a Needs you (156 s), beside choosing a runner then sleep (about 127 s); in
   paths-chat, chatting then the slow passkey (149 s), beside the paths (171 s). Sequential: 348 s and 320 s.
5. **Linux runner** needs `[changes, rust]`, no longer `rust-build`: it reads nothing from the archive, and
   `rust` now ends before the archive does. The width stays 11: it still takes `rust`'s slot.
   `ci-macos-capacity.py`'s self-test mutation for this edge follows.

Risk to watch in ov-1983's runs: the lanes put two to four browsers on a 4-CPU runner. The local gate already
runs these walk families side by side, but both walk shards have flaked once in seven runs before (ov-1915). A
lane that flakes is a reason to give it its own job, not to drop the lanes.

## After both rounds: forecast (not measured; ov-1983 measures)

From the newest run's step times (50328749130). Steps that now run side by side are counted at 1.25 times their
sequential time, for the shared CPUs.

| job | ends at min, forecast | before (mean of 4 runs) |
|--|--|--|
| Changes | 0.3 | 0.3 |
| Web bundles / Web stable bundle | ~2.8 / ~3.3 | 4.5 / – |
| Rust test archive | 3.6-4.1 | 4.1 |
| Rust (ubuntu-24.04) | ~4.3-4.6 | 6.0 |
| Wire compatibility | ~4.2-5.5 | 8.8 |
| Rust tests (1/4 … 4/4) | 7.6-8.5 (unchanged) | 7.6-8.5 |
| Web tests | ~7.4 | 10.8 |
| Web walks (device-sleep, paths-chat) | ~8.0 each | 12.5 / 11.7 |
| Web browser checks | ~8.1 | 9.3 |
| Relay, Site | ~8.5-9 (unchanged: after the shards) | 10.4 / 9.7 |
| Web workday walks | ~8.4 | 13.1 |
| Linux runner (systemd) | ~8.5 | 10.8 |
| Web, Web deploy request | ~8.5-9, plus any wait for a runner | 15.0 |

Critical path, forecast: Changes → Rust (ubuntu) → Linux runner, and Changes → Rust test archive → shard 1/4 →
Relay, about even. The web chain (Web bundles → Web workday walks → Web) is half a minute behind.

## What is still between about 8.5 and 8 (for ov-1983 or a follow-up)

- **Linux runner, 8.5:** a 105 s canary build, then the 99 s systemd test, after `rust`. The next move is the
  canary build as an `ahead-` step in `rust`, beside Clippy, in its own target, with the runner job downloading it.
- **Workday, 8.4, and the walk shards, 8.0:** each waits for the canary bundle (2.8). Without that `needs:`, and
  with the artifact polled for, each would do its setup beside the bundle build (about 1.5 min). Width check by
  hand: this is safe only for the workday job (11 stays 11); the two walk shards would make it 12.
- **Rust tests and Relay/Site, up to 9:** shard 1/4 runs 203 s of tests plus the Ubuntu defaults run (14 s).
  Relay and Site wait for the shards only for capacity. Rebalancing the partitions is the next try.
- **Browser checks, 8.1:** the ticket pages (91 s) and the device passkey walk (59 s) could run as two lanes, as
  the walks now do.

## First round: forecast (not measured)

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

## First round: what was between about 11.5 and 8 (the second round took most of it)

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
reach, on the final tree of the second round, with `FARCOOLER_*` unset and `FC_SELF_TEST_SLOTS` set, as Wire does:

| check | result |
|--|--|
| `./scripts/ci-beside.sh --self-test` (new) | 13 passed |
| `HEAVY_LOCK_HELD=1 ./scripts/lane-gate.py --self-test` (new cases: ci-beside shapes; no plan step runs ci-beside) | ok (45 s) |
| `python3 scripts/gate-test-fixture-test.py` | OK (51 s) |
| `python3 scripts/lane-gate-lifetime-test.py` | OK (102 s) |
| `python3 scripts/landing-policy-test.py` (104 tests; three follow the new step order) | OK |
| `python3 scripts/landing-gate-test.py`, `gate-evidence-test.py`, `engine-gate-test.py` | OK |
| `python3 scripts/ci-macos-capacity.py --self-test` (the Linux runner's mutation follows its new edge) | passed; `ci.yml: (11, 0)` |
| `python3 scripts/ci-concurrency-test.py` | OK |
| `python3 scripts/rust-select-test.py`, `rust-shards.py --self-test` | passed |
| `ci-job-table.py`, `ci-job-time-check.py`, `ci-secrets-lint.py`, `ci-changes.py`, `web-gate-inputs.py`, `proto-lint.py` self-tests | ok |
| `./scripts/ci-web-bundle-and-browsers-test.sh` | 38 passed |
| `./scripts/web-gate-inputs.py`, `./scripts/file-size-budget.py` | ok |
| `./scripts/actionlint.sh` | ok |
| The local gate's rust and web plans, before against after | only the changes listed under "Second round" |
| ci.yml's commands, before against after (started steps read as their own commands) | the same, each as often, except the dropped installs, the bins build that became a check, the sleep walk's `--workers 2` and the workday's build lines in a step of their own |

Not run here: the walks themselves and CI. The charter forbids load runs on carson, and the measurement is
ov-1983's (see Status).
