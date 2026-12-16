# ov-1878: a landing check under 2 minutes

The change behind the ticket's 265 s now takes 105 s. A large daemon change went from 521 s to 241 s, so daemon
changes are **not** under 2 minutes yet. These are replays on carson. The 3 real landing checks the ticket asks
for can only happen after this lands (last section).

## Result

| Run | Change | Recorded check | Replay | What it shows |
| --- | --- | --- | --- | --- |
| r3 | ov-1726: gate scripts | 265 | **105** | web builds taken from the check before it |
| r2 | ov-1875: cli, client, daemon, store | 521 | **241** | no web build kept yet |
| r1 | ov-1873: web and client | 546 | 439, **not comparable** | see below |

The 521 and 546 s checks also ran before ov-1726, which shortened them by itself. So this ticket did not save all
of that difference; only the 265 s check had every earlier fix.

**r1 was set up wrongly.** My replay used a plain clone. The gate drops debug info only in a linked worktree, as the
engine's trees are, so r1 compiled with full debug info and matched none of the cached units. I fixed the replay and
did not repeat r1, because the ticket allows 3 runs. **A change to web and client together has no valid
after-time.**

How r2 and r3 differ from a real landing check:

- They used copies of the compiled-dependency stores, 4 test threads, and no board.
- The Apple check's third-party units were compiled into the copy first, outside the timing (144 s). The last real
  check had dropped them, which is the bug fixed below. The first real check that needs them will start cold.
- r3 left out ov-1726's README and appended a comment to each of its four scripts.

## Before: the critical path of the last 5 full landing checks

All on Dec 15, read from the engine's own `<lane>-timings.jsonl` with `lanes.py`. Seconds. "Start→end" is
from the check's start.

| Check | Change | Wall | Critical path |
| --- | --- | --- | --- |
| da31, 11:13 | ov-1739 and others, 43 files | 549 | quick checks, then the web job in one row: web ended at 499, the gate's self-tests (wire) at 447 |
| 3bd2, 11:45 | ov-1873: web and `farcooler-client`, 27 files | 546 | wire self-tests to 491; web 458 |
| e719, 14:24 | ov-1875: cli, client, daemon, store, 15 files | 521 | web 474 |
| e3bc, 17:08 | ov-1876: gate scripts, 16 files | 489 | web to 489: `npm test` 97, Engine view 72, wasm module 60, ticket-check 53 |
| f36a, 17:30 | ov-1726: gate scripts, 5 files | 265 | quick 27 → web `npm ci` 12 → wasm module 79 → browser checks 130→265 |

The first four ran before ov-1726 split the web job into families, so web in one row decided them. f36a is the
only full check with all three earlier fixes, and the 265 s in the ticket.

### f36a by lane

| Lane | Start→end | Longest jobs |
| --- | --- | --- |
| quick checks | 0→27 | 43 scripts one after another; daemon-layers 6.5 |
| web-bundles | 40→119 | wasm module 79 |
| web-browser-checks | 130→265 | ticket-check 54, work/board build 30, connect 15, shell 10, chat-files 8 |
| web-tests | 55→203 | `npm test` 68, crates/web `cargo test` 26, budget 22, glacier 9, frame 8, pane 7 |
| web-engine | 100→216 | Engine view's page 116 |
| rust-lints | 27→156 | clippy 98, `cargo check --bins` 31 |
| rust | 27→104 | doctests 75 |
| relay, site | 27→104, 27→53 | |

Three families that had only skipped steps still took a turn each in the start queue, 15 s apiece.

### The top 3 jobs, compile against test against setup

| Job | Total | Compile | Test | Setup |
| --- | --- | --- | --- | --- |
| web-tests | 148 | `plan_view_bin` ~56, crates/web 24.7 | vitest ~9, crates/web ~1, browser checks 46, tsc 7 | the rest, waiting |
| web-browser-checks | 135 | work/board example ~30 | ~100; ticket-check alone is 54 | about 5 |
| rust-lints | 130 | 130 | 0 | 0 |
| rust, on a daemon change (e719) | 269 | 60 bins + 140 tests | 55 | the rest |

f36a changed four Python files and a README. None of that Rust could have changed.

## What changed

`docs/landing-check.md` has the rules. ci.yml is untouched, so CI keeps every check. Only `--landing` is narrower.

- **Steps follow the change** (`scripts/landing_reach.py`): compiles, browser checks, relay and site. Unknown paths
  run everything.
- **Web builds are kept by a digest of their source**: the wasm module, `plan_view_bin`, `work_view_bin` and the
  Engine view's page. In r3 that removed a 79 s and a 56 s build.
- **One Cargo command builds the daemon's tests and binaries.** Measured alone at 4 jobs: 109 s before, 78 s after.
- **ticket-check runs its three widths together**: 54 s before, 25 to 27 s after.
- **Quick checks run six at a time**: 27 s before, about 9 s after.
- **More parallel web work**: two more browser families, starts 5 s apart instead of 15, and no turn for a family
  with nothing to run. The Apple check runs beside Clippy.
- **Fixed: a check that compiled nothing in a folder dropped its compiled dependencies.** The next Apple check then
  compiled 428 units instead of 46, 144 to 156 s instead of about 95.

Clippy on affected crates only helps changes the daemon does not depend on, such as the CLI.

## What still takes the time

In r3 the last lane is `web-pages` at 104 s. Its final step, the work and board check, takes 34 s.

In r2 it is the daemon: 132 s to compile, then 87 s for 2,119 tests. One piece of that compile, the daemon's
unit-test binary, takes 64 s alone, and nothing here shortens it. Splitting the `farcooler-daemon` crate is the
change that would. The recorded check ran the same change's tests in 55 s; the 4-thread cap probably explains some
of the gap, but I did not measure that.

## What this can miss

CI runs everything on the landing's candidate, and a miss shows there.

- A browser check that builds a file's path from parts, and never names it whole, won't run for that file. I compared
  the rule with esbuild's own list of inputs for 24 browser checks: no input was missing.
- The wasm module is built with light optimization when none is kept. A fault only in the optimized build is CI's.
- The daemon's Engine view page is checked here only when the engine view's own source changes.

## Reading the 3 real checks after landing

For each of the next 3 full checks, run `python3 reports/ov-1878/lanes.py <output-wf1-... folder>`. It prints every
lane's end and its jobs over 4 s. Compare with 265 s. Two things to expect:

- This ticket's own landing check runs the new gate on a change to the gate and `services/web/scripts`, with nothing
  kept yet. It should be slower than r3.
- The table row "web builds kept from an earlier check" says which builds were taken.

`reports/ov-1878/replay.sh` repeats any of these runs.
