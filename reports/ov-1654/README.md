# ov-1654 and ov-1655: the web checks split across jobs, and the Rust they build cached

## The short version

- CI's "Web bundles and browser checks" job ran every web browser check one after
  another, and took **27.8 to 33.9 minutes** on the last six green runs on main.
  It finished last in every one of them.
- It is now four jobs, plus one step added to "Web tests". The bundles are built
  once, in **Web bundles**, and the check jobs download them. Each check job builds
  only the Rust binaries its own checks run.
- The Rust those jobs build from the repo's workspace was never cached: the old
  job's rust-cache covered only `crates/web`. Each check job now has a rust-cache
  for the workspace, so a warm run compiles only the repo's own crates.
- Expected result: the web jobs finish **about 14 minutes** after the run starts
  with a warm cache, and about 18 minutes on a cold one (a Cargo.lock change).
  That is under the macOS Rust tests, which end **27 to 32 minutes** in, so they
  now bound CI's wall time.
- **Wall time drops only about 1 to 2 minutes until the macOS Rust path is
  shortened.** In the same six runs, the last non-web job ended 27.3 to 32.0
  minutes in. "Rust native tests (macOS)" waits about 13 minutes for its archive,
  then runs for 15 to 18. That is the next thing to cut for the owner's 50 minutes.
- **No after-times from main yet.** This lane can't push, so there is no run of the
  new jobs. Every "after" number below is an estimate from the old job's steps.
  The command under "Measuring after landing" prints the real numbers from the
  first green runs.

## Before: where the 30 minutes went

The six most recent green push runs of ci.yml on main, Dec 5
(47484960136, 47498246678, 47501671456, 47503938056, 47508255151, 47515390339):

| Run | CI wall | Web bundles and browser checks | Web tests | Last non-web job ends |
|---|---|---|---|---|
| 47484960136 | 28.2 | 27.8 | 3.1 | 27.9 |
| 47498246678 | 34.4 | 33.9 | 3.2 | 31.7 |
| 47501671456 | 28.9 | 28.5 | 2.9 | 27.3 |
| 47503938056 | 28.5 | 27.9 | 3.4 | 28.1 |
| 47508255151 | 33.1 | 32.6 | 3.0 | 32.0 |
| 47515390339 | 33.0 | 32.5 | 3.2 | 28.3 |

Minutes, from the run's creation. The last non-web job was a macOS Rust shard
every time.

The old job's steps, mean and slowest seconds over the same six runs. Where a step
both builds and runs a check, the split comes from run 47515390339's log.

| Step | Mean | Max | Of which: build |
|---|---|---|---|
| Checkout, rustup, rust-cache, setup-go, setup-node, wasm tools | 48 | 62 | |
| npm ci | 13 | 14 | |
| Stable bundle, browsers in parallel (bundle half ~90, browsers ~55) | 98 | 146 | all |
| Size gate, wrangler dry run (stable) | 3 | 3 | |
| Canary wasm (`crates/web/build.sh`) | 65 | 73 | all |
| Canary bundle (`./build.sh`) | 13 | 14 | all |
| Size gate, wrangler dry run (canary) | 3 | 3 | |
| `fake_daemon` (crates/web, cached) | 34 | 64 | all |
| chat, chat-files, split | 15 | 18 | |
| ticket-check | 53 | 54 | |
| plan-render, shell, connect-capture | 21 | 25 | |
| Work and board actions | 340 | 387 | 347 (`work_view_bin`, cold) |
| csp-check, fake daemon | 170 | 172 | |
| passkey-keep, pins | 7 | 9 | |
| sleep-check | 136 | 137 | |
| Direct and relayed paths (rtc-walk) | 92 | 95 | Go build, seconds |
| Workday on two Rust runners | 518 | 577 | 335 (farcoolerd and runner, cold) + 121 (CLI) |
| Workday on a local core | 44 | 48 | |
| Runner connect against a local relay | 42 | 44 | relay npm ci |
| Engine view | 107 | 119 | 110 (daemon lib tests, on the workday step's deps) |

About **14 of the 30 minutes were Rust compiling**, and almost all of it was
dependencies. In the `work_view_bin` build, the first workspace crate started
4.5 minutes in and the build ended 1.3 minutes later. Nothing in the repo's
workspace was ever cached, so every run built those dependencies from nothing.

## After: the jobs

| Job | Needs | Runs | Estimate, warm cache | Cold |
|---|---|---|---|---|
| Web tests | changes | as before, then the browsers and the Engine view | 6 | 11 |
| Web bundles | changes | stable and canary bundles, size gates, dry runs; uploads the canary `dist/` and wasm | 4.5 to 5 | same |
| Web browser checks | bundles | the checks that load the wasm module, `dist/` readers without a daemon, work and board | 6 (ends ~11) | 10 (ends ~15) |
| Web walks on a fake daemon | bundles | csp-check, sleep-check, rtc-walk | 9.5 (ends ~14.5) | same |
| Web workday walks | bundles | the two-runner workday and join, the local core, runner connect | 8.5 (ends ~13.5) | 13 (ends ~18) |

"Ends" is minutes after the run starts, with the bundles job's 5 minutes in front.
"Cold" is a missed rust-cache, which happens once per Cargo.lock or toolchain change.

Why this shape:

- **The Engine view check went into Web tests, not a job of its own.**
  `scripts/ci-macos-capacity.py` holds the landing run, plus the background queue,
  to 20 jobs at once; it was at 18. Five parallel web jobs made 21, and its
  self-test failed. The Engine view reads no bundle, so it runs beside the bundles
  job in Web tests, whose rust-cache already covers the workspace. The total is now
  20 of 20.
- **The bundle is downloaded, not rebuilt.** The check jobs need the job-level
  `needs:` on Web bundles, about 5 minutes. Building the canary bundle again in
  each job would start the checks 2 minutes sooner but repeat the build in three
  jobs, which the ticket rules out.
- **Each Rust binary is built in exactly one job.** `work_view_bin` in browser
  checks, `fake_daemon` in walks, farcoolerd, `web_workday_runner` and farcooler in
  workday, the daemon's lib tests in Web tests. None needs another job's binary, so
  none waits on a binaries job.
- **The browsers are installed where they're used.**
  `scripts/ci-web-bundle-and-browsers.sh` takes `--only bundle` or
  `--only browsers`. The bundles job doesn't install browsers it never starts, and
  each check job keeps the script's limits, retry and named stall (ov-1629).
- The check jobs run only when Web bundles succeeded. Without that, a failed
  bundle would show four more red jobs that only say the download failed.
- The `Web` job still joins them all. It names each job's result and fails if any
  isn't success, as it did for the two jobs before.

## Every old step, and where it runs now

| Old step in "Web bundles and browser checks" | Now in |
|---|---|
| checkout (full history), rustup with wasm32, rust-cache `crates/web`, setup-node | Web bundles; each check job has its own checkout, rustup and setup-node |
| setup-go | Web walks on a fake daemon (rtc-walk's TURN server is the only Go) |
| Cache, install and point at wasm-bindgen and wasm-opt | Web bundles |
| npm ci | every job |
| Make sure there is an sshd | browser checks, walks, workday (the jobs that log in with a passkey) |
| `size-gate.mjs --self-test` | Web bundles |
| Build the stable bundle and provision the browsers | Web bundles (`--only bundle`); browsers in each check job and Web tests (`--only browsers`) |
| size gate, `wrangler deploy --dry-run` (stable) | Web bundles |
| canary wasm, canary bundle, size gate, dry run | Web bundles, then uploaded as `web-canary-wasm` and `web-canary-dist` |
| `cargo build ... --example fake_daemon` | Web walks on a fake daemon |
| chat-check, chat-files-check, split-check, ticket-check | Web browser checks |
| plan-render-check, shell-check, connect-capture | Web browser checks |
| Check work and board actions in Chrome | Web browser checks |
| csp-check `--fake-daemon` | Web walks on a fake daemon |
| passkey-keep-check, pins-check | Web browser checks |
| sleep-check | Web walks on a fake daemon |
| Walk the direct and relayed paths in three browsers | Web walks on a fake daemon |
| Make sure there is tmux | Web workday walks |
| Walk a workday on two isolated Rust runners | Web workday walks |
| Walk a workday on a local core | Web workday walks |
| Walk runner connect against a local relay | Web workday walks |
| Check the Engine view in Chrome | Web tests |

Every command is unchanged, character for character, and so is every env value
the checks read. The checks that read `dist/` get the canary build, as before: it
was the last build to write `dist/` in the old job. `WEB_WASM_DIR` points at the
same `$RUNNER_TEMP/wasm-canary`, now downloaded there.

## The landing check and ci-changes

- **ci-changes routing:** every new job has the old job's
  `needs.changes.outputs.web != 'false'` condition, so the same paths select them.
  `scripts/ci-changes.py` names families, not jobs, and needs no change.
- **The landing check** (`scripts/lane-gate.py`) reads the web job's steps out of
  ci.yml. It now reads the five web jobs, listed in `WEB_CI_JOBS` with the bundles
  before the checks that read them, and runs them in one tree under one name as
  before. The other jobs' `npm ci` steps are skipped as the bundles job's was.
  `--only browsers` doesn't count as a stable bundle producer.
- I compared the landing check's web plan before and after for a web change (with
  the browser walks) and a relay change (without). **Both run the same set of
  commands in the same directories.** Only the order changed (the Engine view now
  comes after Web tests' steps), and the wasm-tool pins no longer appear in the
  check steps' environment. Nothing reads them there: `test-module.sh` reads
  `WASM_BINDGEN`, not the pins.
- `rust-select.py` lists the new jobs as non-Rust, so an edit confined to them
  selects no Rust tests. `gate-evidence-test.py` and `landing-gate-test.py` build
  their fixtures from `WEB_CI_JOBS`.

## Tests run

- `scripts/ci-web-bundle-and-browsers-test.sh`: 33 passed. The 8 new checks cover
  each `--only` and a refused bad flag. With `--only` ignored, 4 of them fail.
- `lane-gate.py --self-test`, `landing-gate-test.py`, `gate-evidence-test.py`,
  `ci-concurrency-test.py` (the 20-job capacity proof), `rust-select-test.py`,
  `landing-policy-test.py`, `web-gate-inputs.py` and its self-test, `actionlint.sh`,
  `ci-job-time-check.py --self-test`, `file-size-budget.py`, `copy-lint.py`: all pass.
- `lane-gate.py --self-test` failed at first ("stable has one CI asset producer"):
  the four `--only browsers` steps counted as stable producers. That is why
  `WEB_STABLE_BUNDLE` now excludes them.
- The landing check's whole web plan, `lane-gate.py --only web`, cold and warm
  in a scratch clone (the tables under ov-1655). Every step passed both times
  except the local core workday, which failed on a socket path too long for the
  scratch folder.
- `npm test` in `services/web` without `-j 2`: 475 and 53 tests passed.
- **The new jobs have not run on GitHub.** The artifact upload and download, and
  the new rust-caches, are proven only by actionlint and by reading. A typo in an
  artifact path would fail every check job on the first run, loudly: download fails
  on a missing artifact, and upload has `if-no-files-found: error`.

## ov-1655: where the build time goes, and what caching buys

### CI, by build and install step

Measured on the six runs above (old job), and run 47515390339's log for the
build inside each step. "Cold" in CI meant every run for the repo's workspace,
since nothing cached it.

| Step | Time now | What it is | Option | Saves |
|---|---|---|---|---|
| `work_view_bin` | 347 s | 4.5 min dependencies, 1.3 min workspace crates | rust-cache on the workspace (**in**) | about 4.5 min, warm |
| farcoolerd, `web_workday_runner` | 335 s | mostly dependencies | rust-cache on the workspace (**in**) | est. 3 to 4 min, warm |
| farcooler (CLI) | 121 s | the CLI's own crates over the step above's deps | none needed | |
| Daemon lib tests for the Engine view | 110 s | the test build, on the workday deps | Web tests' rust-cache, which already covers the workspace (**in**) | cold the first time, then about the same |
| `fake_daemon` | 34 s (max 64) | `crates/web`, already cached | none | |
| Stable bundle (wasm, then `./build.sh`) | ~90 s | release wasm; `crates/web` deps cached | none: the channel is compiled in, so stable and canary are two builds | |
| Canary wasm and bundle | 78 s | as above | none | |
| Browsers (`playwright install-deps`, then `--only-shell`) | ~55 s | apt about 45 s, CDN about 10 s | cache `~/.cache/ms-playwright` | about 10 s; not done, see below |
| npm ci | 13 s | from setup-node's `~/.npm` cache | cache `node_modules` | about 10 s; not done, see below |
| wasm-bindgen, wasm-opt | 2 s | already cached and re-hashed | none | |
| Go TURN server | seconds | `setup-go` cache | none | |

What I put in, and what I left out:

- **rust-cache on the workspace (in).** Web browser checks and Web workday walks
  each have a `Swatinem/rust-cache@v2` for the repo's workspace. Web tests had one
  already and now also holds the Engine view's daemon dependencies.
  - **No stale builds.** The key is the job, the rustc version and host, and a hash
    of every Cargo.lock and Cargo.toml. The cache holds dependencies only: rust-cache
    deletes the workspace's own crates before saving, so those always compile from
    the checkout. Cargo also checks each artifact's fingerprint, so a mismatched
    dependency is rebuilt, not reused.
  - **Budget.** The repo's caches are at 11.2 GB, past GitHub's 10 GB, so the
    oldest are evicted. About 3 GB of that is keys for an older Cargo.lock (the
    `ee2e7198` set), which go first. The two new entries should be 0.5 to 1 GB each,
    like `web-bundles` (482 MB) and `web-tests` (886 MB). If evictions start
    reaching live keys, this is the first thing to check.
- **Build once and share (in).** See the job table above: the bundles are built
  once and downloaded, and each Rust binary is built in one job.
- **sccache (not now).** It would also cache the workspace's own crates, keyed by
  their exact inputs, saving the last 1 to 2 minutes of each Rust build when they
  didn't change. Most landings change a crate in the daemon or client chain, which
  invalidates everything above it. Its GitHub Actions backend writes many small
  entries into a cache that is already over budget. Worth a look only once the
  dependency caches are proven.
- **Playwright and node_modules caches (not done).** About 10 s each per job. The
  45 s apt half of the browser install can't be cached sensibly: it installs
  system packages. The Playwright container image skips both, but pulls about
  2 GB and changes the base the passkey and tmux steps rely on.
- **Turborepo or Nx: no.** The repo has one web package (`services/web`), plus
  the relay and the site, each with its own lockfile and no npm workspace. A task
  runner caches task outputs by their inputs. The slow tasks here are cargo builds,
  which cargo and rust-cache already cache, and browser checks, which must run on
  every push. It would add a tool and save nothing.

### The landing check's web plan, cold and warm

`lane-gate.py --only web` in a scratch clone of this branch, with one line added
under `services/web` so the browser walks run too, and a fresh `CARGO_TARGET_DIR`.
Then the same again with that target kept. Load was 4 to 40 from other lanes.

| Step | Cold | Warm | Of which: building (cold) |
|---|---|---|---|
| `cargo check` (wasm32, client) | 31 | 6 | all |
| npm ci | 3 | 4 | |
| npm test | 248 | 5 | 242 (`plan_view_bin` at `-j 2`) |
| `cargo test` (crates/web) | 28 | 2 | 24 |
| Engine view (daemon lib tests, then engine-check) | 137 | 4 | 132 |
| `test-module.sh --bundle` (release wasm) | 71 | 6 | 65 |
| Canary bundle, dry run | 8 | 8 | |
| chat, chat-files, split, ticket, plan-render, shell, connect-capture | 71 | 71 | |
| work and board (`work_view_bin`, then the checks) | 18 | 18 | 6 (deps came from `plan_view_bin`) |
| `fake_daemon` | 0 | 1 | |
| csp-check, fake daemon | 165 | 165 | |
| sleep-check | 135 | 135 | |
| Two-runner workday and join | 248 | 111 | 137 (separate `web-walks` target) |
| Local core workday | 5 (failed) | 5 (failed) | |
| Runner connect | 38 | 32 | |
| **Total** | **1,208 s, about 20 min** | **576 s, about 10 min** | about 11 min |

- **Warm, the local plan is the checks themselves:** csp-check and sleep-check
  are 5 of its 10 minutes. The engine's landing trees keep their target, so this is
  the usual case.
- **Cold, the biggest single cost was `plan_view_bin` at `-j 2`.** `npm test`'s
  `pretest:needs` capped cargo at two jobs. Past landing gates paid it too:
  `npm test` took 196 s (ov-1642), 197 s (ov-1613) and 331 s (ov-1625), against
  47 s in a warm one (ov-1621). Built alone on a fresh target, under the heavy
  lock, at the same load (about 30):
  - **354 s at `-j 2`, 97 s at cargo's default.**
  - I removed the `-j 2`. The landing check already holds the machine-wide heavy
    lock and waits for the load to fall under 20 before a web job, so it isn't the
    throttle it may once have been. On CI's 4-core runner, Web tests' `npm test`
    builds over a cached workspace, so it should change little there.
- The local core workday failed in both runs with `path must be shorter than
  SUN_LEN`: the scratch clone's temp folder made its socket path too long. Its
  command is unchanged from main, and CI ran it green in 44 s.
- **Not done:** running the local walks side by side, as CI now does. csp-check,
  sleep-check and the workday would take about 4 of the warm 10 minutes off. But they
  start sshd, a relay and daemons on this Mac beside other lanes' gates, so that is
  its own ticket.

## Measuring after landing

The first green run on main with these jobs, against the six above:

```sh
gh run list -R taneliang/farcooler --workflow ci.yml --branch main --status success -L 5 \
  --json databaseId -q '.[].databaseId' | while read -r r; do
  gh run view "$r" -R taneliang/farcooler --json createdAt,jobs -q '
    (.createdAt | fromdate) as $c | .jobs[] | select(.name | startswith("Web"))
    | "\(.name): \(((.completedAt | fromdate) - (.startedAt | fromdate)) / 60 | floor) min, ends \(((.completedAt | fromdate) - $c) / 60 | floor) min in"'
done
```

The second run after landing is the warm one: the first saves the new caches.
`ci-job-time-check.py` fails until a run with the new job names exists, since a
limited job with no timing counts as missing.
