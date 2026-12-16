# The gate's self-tests: about 490 s one by one, 35 to 115 s side by side (ov-1876)

| Replayed change | Self-tests that ran | Before | After, 3 runs |
| --- | --- | ---: | ---: |
| ov-1860, the ticket's case (30 daemon files and `.config/nextest.toml`) | before 13, now 2 | 490 s | 41, 35, 36 s |
| An edit that reaches every self-test (`process_guard.py` and `version.sh`) | all 15 | 575 to 635 s | 115, 94, 90 s |

- **Where the replays ran:** under the build disk, not `$FARCOOLER_SCRATCH` (a small RAM disk), where the gate refuses for lack of 61 GB.
- **How "after" was measured:** from the first self-test's start to the last one's end, in a full landing
  check replayed in the engine's layout, with the builds and other lanes beside it. Four self-tests ran at
  once. For ov-1860, nextest was held to 3 threads, so that tests stayed near the limit of 4.
- **How "before" was measured:** 490 s is ov-1867's replay of ov-1860. 575 to 635 s is the sum over the
  self-test steps in ten real landing checks on Dec 14 and 15 that ran all 15.
- **The first check with no compiled dependencies kept is over 2 minutes: 150 s.** That happens after a
  toolchain change. Its builds use most of the CPU, so every self-test runs slower.
- **The margin is thin when everything runs.** These tests mostly wait for CPU. Other builders were
  compiling during some of these runs.

`replays.txt` has every run. `replay.sh` makes one, and `times.py` reads any check's log folder.

## Each self-test, and whether it can run beside the others

**None needs to be alone.** I traced the files each one writes, locks and connects to (`strace -f`). Each keeps
to a temporary folder of its own, and ends only processes it started. Three things are shared, all safely:

- **Cargo's package cache lock.** Cargo waits for it, for moments.
- **The machine's CPU.** Several tests have deadlines, so four at once is the limit. It counts tests, not
  steps, however deep they run. The tightest deadlines are 2 s, in `heavy_lock.py`. Nothing timed out.
- **The runner's board.** See "Found, not fixed".

"Before" is the median in real landing checks on Dec 14 and 15.

| Self-test | Before | In "every" run 2 | What it keeps to itself |
| --- | ---: | ---: | --- |
| `lane-gate-lifetime-test.py` | 154 s | 4 steps: 103, 28, 21, 7 s | Follows only its own child processes. Its 4 cases share nothing, so each is a step |
| `lane-gate.py --self-test` | 107 s | in the 103 s | A copy of the repo with its own git history and lock queue |
| `gate-test-fixture-test.py` | 103 s | in the 103 s | The same, under a fake disk size and a long `TMPDIR` |
| `quarantine-test.py` | 43 s | 9 s | A scratch crate; reads the real tree |
| `rust-select-test.py` | 43 s | 46 s | A scratch workspace; reads the real tree |
| `gate-evidence-test.py` | 30 s | 47 s | A scratch repo per test |
| `test-leak-check.py --self-test` | 27 s | 34 s | Its own `TMPDIR` and lock queue |
| `landing-gate-test.py` | 25 s | in the 103 s | Scratch repos, a private socket |
| `engine-gate-test.py` | 16 s | 16 s | A scratch repo per test |
| `heavy_lock.py --self-test` | 16 s | 18 s | Its own lock queue, never the machine's |
| `ci-web-bundle-and-browsers-test.sh` | 14 s | 14 s | Stand-in commands in its own folder |
| `tmux-leak-check.py --self-test` | 13 s | 18 s | Its own tmux servers, in private socket folders |
| `gh-download-test.sh` | 3 s | 4 s | A stand-in `gh` |
| `canary-baseline-test.sh` | 3 s | 7 s | Scratch repos |
| `tmux-stale-sockets.py --self-test` | 0.4 s | 0.4 s | Its own socket folder |

The other wire self-tests take 2 s or less, except `daemon-layers.py` (6 s). They stay in the quick checks
that run before the builds.

## What changed

1. **Four at once** (`scripts/gate_self_tests.py`), beside the builds. Some used to hold up the builds.
2. **One full run, not three.** `lane-gate.py --self-test` ran alone, again in the fixture test and again in the
   lifetime test. `landing-gate-test.py` ran inside each and once more. Four threads could not bring that
   under 2 minutes. A landing check now makes one run, watched for leftovers, with 1 GiB of disk and a long
   `TMPDIR`. Its two halves and the four scripts it calls also run at once.
3. **Eight files no longer wake every self-test**, `.config/nextest.toml` among them (`LANDING_UNREAD`). All
   the wire and leak-check self-tests pass with garbage in all eight (`unread.sh`). A path in no list still
   runs everything.
4. **Slow spots in the tests:**
   - `quarantine.py` read Rust one character at a time. Reading the tree took 38 s and now takes 2 s, with
     the same output for all 1,560 files. CI gets this too.
   - Copying the repo for a self-test synced and compressed 80 MB: 9 s, now 3 s.
   - Two tests sat through waits that they now shorten or overlap.

Of the 115 daemon tickets since Dec 1, 43 touched a file that woke one of these self-tests. `nextest.toml` alone
did it in 4, and the other seven files in more.

## What CI runs

**All of them, as before.** `ci.yml` is untouched, and so are the lists of what wakes a test there. CI still
runs all four repeats as separate steps, one after another. CI's own skip list (ov-1721) also works as it did.

## What this can miss

- A self-test that fails only with a short `TMPDIR` and a normal disk now fails in CI, not in the landing check.
- Four tests at once take CPU from the Rust tests beside them, for up to 2 minutes instead of 8. No Rust
  test failed in the three ov-1860 replays.

## Found, not fixed

`lane-gate.py --self-test` asks the runner's real board for its task list, through the installed
`farcooler-canary` (`limit_self_test`). Here the CLI refuses, because this runner has 4 repositories and none
was named. On a runner with one repository it looks as if it would file cards for made-up flaky tests. It did this
before this ticket. It needs a ticket of its own.
