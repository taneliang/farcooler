# A test that fails only by flake, or on main too, does not fail a landing (ov-1285, ov-1807)

The local lane gate and the landing gate run the Rust suite (nextest's `gate` profile; the landing gate only the
changed area's crates, docs/landing-check.md) and the vitest suites of
`services/relay` and `services/web` (`npm test`) through `scripts/gate-flaky.py`. CI on main is unchanged:
profile `ci`, no reruns, so a real flake still shows there.

The owner's rule (Dec 11): a landing fails only on a test the change caused, decided mechanically, not by
judgement. On Dec 11 ov-1776 lost two landings and ov-1770 one to load flakes (yielding, rows_phone,
coding_native unread, tmux reap, relay `directory.test.ts`). After the suite's whole run
(`scripts/gate_verdict.py`):

| Failing tests in the whole gate | Each rerun alone, sequentially, 3 times on the candidate | Verdict | Gate |
| --- | --- | --- | --- |
| more than 5 | not rerun | `not rerun` | fails, as before |
| up to 5 | all 3 pass | `flake` | passes it; files or bumps a `Flaky test: ...` card |
| up to 5 | all 3 fail, then run on the landing base: fails there too | `fails on base` | passes it; files or bumps a `Red main: ...` card |
| up to 5 | all 3 fail, passes on the base, then passes once more on the candidate | `flake` | passes it; files or bumps a `Flaky test: ...` card |
| up to 5 | all 3 fail, passes on the base, then fails once more on the candidate | `caused by change` | fails, naming the test |
| up to 5 | all 3 fail, then is not there on the base, or cannot run there | `caused by change` | fails, naming the test |
| up to 5 | some pass, some fail | `mixed` | fails, as before |

- The run after the base (ov-1827) is there because the reruns and the base run can be under different loads. In
  ov-1805's gate the reruns ran while another ticket's review compiled (load 20 to 34), the base ran after it went
  quiet, and a load flake was called `caused by change`. It is one run per test, only when the base passed. Its
  verdict line ends `; rerun after the base passed 1.0s` (or `failed`), and a flake's `FLAKY:` line says
  `(passed 1 of 4)`.
- The limit of 5 is the whole gate's, over the Rust, relay and web suites together. The families run in parallel and
  each suite judges its own failing tests as soon as its run ends, so each first adds them, under a lock, to
  `failing-tests.tsv` in the gate's log directory (`GATE_FAILING_TALLY`, emptied when a gate starts). The suite that
  takes the total past 5 reruns none of its tests, gives each the verdict `not rerun`, names the count per suite, and
  fails, and the gate with it. A v2 evidence run that resumes another counts the failing tests of the jobs it reuses.
- A rerun names its one test (nextest: a filter and `--test-threads 1`; vitest: `vitest run <config> <file> -t
  <name>`). The base run is from a detached worktree of the base (`GATE_BASE`, the gate's resolved base) under
  `FARCOOLER_BUILD_DIR`, built apart from the candidate's target (Rust) or after `npm ci` there (vitest), and
  removed after. A vitest run on the base also runs the pre-hook of the npm script that is that run (web's
  `pretest:needs`, which builds `plan_view_bin` for the needs tests), with `CARGO_TARGET_DIR` the base's own
  target, so the base's tests never exec the candidate's binary. Web's `npm test` (`scripts/run-tests.mjs`) runs
  that same build before its vitest runs. The base run's `TMPDIR` is a folder of its own under the root
  `scripts/test-leak-check.py` picks for the candidate's run (`FC_TEST_TMP_ROOT`, else `~/.cache/fct` where
  `/tmp` is in memory, else `/tmp`), removed after: below the worktree's deep folder no Unix socket fits, so every
  socket test would fail on the base and a regression in one would pass as `fails on base`. Its `PATH` starts with the
  base's own `target/debug` and leaves out the candidate's, which the rust job puts first, so the base never runs the
  candidate's `farcooler-local`. No load or soak run: only the failing tests run, one after another.
- A run that failed without naming every failure is never forgiven: a build error, a crash, a vitest file that
  did not load, an unhandled error, or any failure outside the suite's tests. For vitest each service's
  `scripts/run-tests.mjs` hands the gate every run's exit code, JSON report and run facts through
  `GATE_VITEST_DIR` (`scripts/gate-vitest-record.mjs`); both runs of each service always run.
- Each failing test is printed as one line with its verdict and the reruns behind it:
  `VERDICT: flake: rust <binary> <test>: first 1.2s (failed); reruns passed 1.0s, passed 0.9s, passed 1.1s`
  (and `; base <sha> passed` after a base run). The lane-gate summary lists them under `### Failing tests and
  their verdicts`, the Result cell counts them, and the v2 gate evidence keeps them (the receipt's `verdicts`).
- A flake is also printed as `FLAKY: rust <binary> <test>: first 1.2s (failed), rerun 1.0s (passed 3 of 3)`,
  which lands in the `### FLAKY tests` section, the receipt's `flaky` list and `flaky-log.tsv` in the gate's own
  log directory (`GATE_FLAKY_LOG`). Nothing in the gated tree is written: a gate that changes a tracked file
  fails (`tracked files unchanged` row, naming the file) (ov-1295).
- Only the landing gate files cards. The wrapper writes down the ones it wants (`GATE_CARD_FILE`, set for the
  suites' own steps, never a self-test's), each naming the test, the candidate and the step's log; once the step is
  over `scripts/lane-gate.py` files them with `farcooler-canary task`. It never files them from inside the step: the
  rust job puts the candidate's own debug build first on the suite's PATH under that name, which dials the local
  channel's board and starts a `farcoolerd` that `tmux-leak-check.py` then fails the run on. The CLI is the one on the
  gate's own PATH, else `~/.local/bin`, and never one in the gated tree or its target folder. It runs in the gate's
  own environment, whose `FARCOOLER_WORKSPACE` names the board; a gate run by hand without it, on a runner with
  several repositories, files nothing and says so. What a call starts itself ends with it (an installed runner
  service it wakes stays up).
- A card of the same title that is not done or cancelled gets a note instead. A board that can't be read gets no
  card, since an open one could be there already. What became of each card is said at the end of the step's log, and
  a card that cannot be filed never fails the gate.
- A gate that a builder runs is stopped with the builder (SIGSTOP) while another ticket's landing gate runs
  (CONTRIBUTING.md, "Engine builders"). Clocks run on, so a test caught halfway fails on its own deadline when it
  continues: on Dec 19 ov-1760's builder was stopped for the 11 minutes of ov-2003's landing check, and three
  `farcooler-rtc` tests failed at 664 to 667 s and got a `Flaky test:` card each (ov-2019 to ov-2021). The wrapper is
  stopped along with the suite, so it notices (`Stops` in `scripts/gate_verdict.py`: its clock jumps 10 s or more) and
  compares that with when the test ran. If such a test passes its 3 reruns, it's a flake and passes as before, its lines
  say `(failed, stopped for 650s of it)` or so, and no card is filed. The limit of 5 still counts it.
- A FLAKY line never fails a step, but a wrapper outside this one can. `scripts/test-leak-check.py` fails a
  run that left files in its private `TMPDIR`, even when every test passed in the end, except what a test the
  gate passed left in its own folder when it failed (ov-1779, ov-1807). For a flake that is the main run: its reruns
  passed, so a rerun's own leftovers still fail. A test that fails on the base too failed every rerun, so what its
  reruns left is excused as well, and likewise for a flake that passed only after the base, though not what that
  passing run left. What those same runs left running (a child, a tmux server, a `farcoolerd`) would
  fail the run in `tmux-leak-check.py` and the process guard, so `gate-flaky.py` ends it first and names it; it finds
  each by its `TMPDIR`, which is that test's own folder, and does the same after a run on the base. A process
  started without that `TMPDIR` is not found, and still fails the run. It then prints
  `test-leak-check: FAILED on leftovers alone` after the FLAKY lines, and the step's Result column in the
  gate summary says `failed by test-leak-check alone`. Fix the leftover. A test that fails may be the one
  that leaves it, but the check doesn't say which test made a file (ov-1517).
- The gate profile stops a hung test after 120 s (60 s period, terminate after 2) instead of 600 s. A test
  known to be slow keeps an explicit `[[profile.gate.overrides]]` in `.config/nextest.toml`; the live tmux
  stress tests in `live_tmux` have one (10 minutes).

## The three tests that failed the landings of Nov 16

All in `farcooler-daemon`, `workflow_runtime`, each failing one landing and passing normally:

| Test | Normal | Failed run |
| --- | --- | --- |
| `script_hooks_tests::script_hooks_good_bad_and_illegal_decisions_are_logged_and_replayed` | about 1 s | FAIL at 1.2 s |
| `gate_tests::cancelling_parallel_review_ends_the_owned_gate_before_returning` | 2.1 s | FAIL at 5.4 s |
| `concurrency_tests::workflow_get_shows_an_effect_waiting_for_a_place` | 1.0 s | TIMEOUT at 600 s (120 s now) |

Normal durations are from passing runs in the group-2895 gate outputs; the first test has no passing line
there, so its normal time is the ticket's "about a second".

Tests: `python3 scripts/gate-flaky.py --self-test` feeds recorded failures from `scripts/fixtures/gate-verdicts/`
(Dec 10's yielding flake, a relay `directory.test.ts` timeout, a real failure that passes on the base, six at
once, a run with an unhandled error) through fake `cargo`, `vitest`, `npm` and board CLI, and checks each
verdict, the reruns, the base run and the cards. The flake and a failure with no base go through a real gate
step in `scripts/lane-gate.py --self-test`, which also runs a landing's flaky Rust step under the real leak checks
with the candidate's CLI first on its PATH, and checks that the installed CLI gets the card and the step passes.
A self-test that runs a landing's step files cards as a landing does, so it must put a stand-in board of its own
first on the gate's PATH. `lane-gate.py`'s self-test fails on any call that reaches the installed CLI's place, where a
spy stands while it runs (ov-1986: the limit test had filed its made-up tests on the real board).
