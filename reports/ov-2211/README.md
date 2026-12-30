# ov-2211: an app change runs the app's own tests at landing

## What runs now

One step in the landing check's `wire` family, in `services/native`, beside the builds: `npm ci`, `tsc`, the token
check, and every `test/*.test.mjs` but six. It replaces the step that ran two of the files (ov-2169). `docs/landing-check.md`
says which changes reach it.

It does not run `services/updates`' tests. Their workflow test already has its own step (ov-2166).

## Time

On carson, Dec 29, packages already in npm's cache, load 15 to 21 on 12 cores, one run each:

| | Wall |
| --- | --- |
| The old step (`npm ci`, `kept-list`, `tab-frame`) | 81 s and 86 s |
| The new step | 147 s |
| **Added** | **about 66 s** |

The 432 tests alone took 117 s and 133 s in two earlier runs; `tsc` took 39 s cold at load 30 and 8 s warm. 13 tests
skip here: they need the core's wasm, a Swift compiler or Java.

## Left to Native, by name

| File | Why |
| --- | --- |
| `lock-walk`, `pane-walk`, `parts-walk` | Walks on stand-in phones: 217, 152 and 324 s each, with everything running at once |
| `ios-frame` | 160 s in that run. Run alone once, it did not end within its 300 s limit and left stand-in `xcodebuild` processes |
| `sign`, `sign-proof` | 19 tests fail here: this machine refuses the release sandbox's `bwrap` |

A new test file runs by default.

## The past repairs

The product review counted ten app repairs since Dec 23 and did not list them, and agents can't read the board's
history here. Git has eleven tickets that fixed a red Native run or a check that failed on main. All are below, with ov-2139,
whose failure was in a picture run started by hand.
`replay.sh` ran today's step on the tree just before each repair, with the tests as they were then, plus today's
`chrome-page.mjs` (Chrome can't start in an agent's step without it).

| Repair | What was wrong | New step on the tree before it |
| --- | --- | --- |
| ov-2120 | Android tab frame died on a turn (emulator) | passes: **not caught** |
| ov-2121 | iOS tab check found no thread (Simulator) | passes: **not caught** |
| ov-2139 | Picture job's install timed out on a loaded Mac | passes: **not caught** |
| ov-2164 | Pod checksums differ by Ruby version (macOS job) | passes: **not caught** |
| ov-2166 | A test still expected the old TestFlight workflow | passes. The test was in `services/updates`; the step ov-2166 added runs it |
| ov-2168 | Conversation lost its line behind a tab (Simulator) | passes: **not caught** |
| ov-2169 | Needs you came back at its first row | **fails**, on the same symptom (`tab-frame`) |
| ov-2170 | Android: the same, mid-questions (emulator) | passes: **not caught** |
| ov-2176 | A turn lost the conversation's place (Simulator, emulator) | passes: **not caught** |
| ov-2177 | A slow phone's check looked too early (emulator) | passes: **not caught** |
| ov-2180 | A scroll no finger made lost the place (Simulator) | passes: **not caught** |
| ov-2192 | Android walk failed on one pixel (emulator) | passes: **not caught** |

**Read this as: the change would have stopped none of these beyond what the landing check already runs.** ov-2169's
test has run at landing since ov-2169, and ov-2166's since ov-2166. The rest showed only on a device, a Simulator or
a Mac, and the stand-in that now catches several of them was written by the repair. What this adds is for the next one:
the type check and 49 test files that no landing ran.

Not replayed: ov-2222 (after the review). Its failing test is `ios-frame`, which is left to Native and needs a Swift
compiler this machine lacks.

## Also changed

Three Chrome test pages gave each thing 8 s to appear. `devices-page` failed on that once in two runs of the set under
load, so the three now allow 30 s (120 s for a whole page, where it was 60). A passing run takes no longer.
`gate-flaky.py` does not rerun `node --test`, so a flaky app test now holds a landing.
