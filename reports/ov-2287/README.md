# ov-2287: the chat's slide check on a CI Mac

**No Mac has run this.** The computer it was written on has none. The Swift tests were run on Linux (Swift 6.2.3)
against the repository's stand-ins, and nothing here says what iOS does.

## What the check does now

- **Judged:** each move ends where it should, and draws no row of the conversation.
- **Printed, and judging nothing:** the frames of all eight moves (at rest and while a reply is written).
- **Printed while a reply is written:** for each of those four moves, what the main thread was busy with in its three
  longest frames, as `main thread, slide-writing, open by drag: …` lines in the job's log.
- The slide check runs in an `xcodebuild` of its own, after the other iPhone parts, so they run and report when it fails.

It no longer fails a late frame, so a move that starts to stutter turns nothing red. The limit of 17 ms could not pass:
run 52911006922 reads 17.7 ms for a move with no frame missed. The ticket's constraint was to hold the limit until the
writing case is explained. Its later acceptance says frame times judge nothing, and this follows the acceptance. A limit
can be chosen once the next run on main has explained that case.

## The readings so far

Run 52911006922, best of three:

| | at rest | while a reply is written |
|---|---|---|
| close by drag | 3 of 81 missed (4%), longest 47.9 ms | 8 of 81 (10%), 64.9 ms |
| close by tap | 4 of 30 (13%), 41.7 ms | 5 of 31 (16%), 38.8 ms |
| open by drag | 0 of 81 (0%), 17.7 ms | 35 of 84 (42%), 50.2 ms |
| open by tap | 0 of 31 (0%), 17.7 ms | 16 of 34 (47%), 48.5 ms |

## Opening while a reply is written: not explained yet

The next run on main is meant to explain it. No speed fix is in this change. What reading the code says:

- No row of the conversation was drawn in any of these moves, and the conversation holds still while it moves.
- About every other frame was late for the whole of a drag (1.4 s), so it is work that keeps coming, not one long step.
- **The strip**, behind the chat, is given the whole first paragraph of the reply being written as its one line and its
  spoken label, again at every change (`stripLine`, `src/pane.ts`). Cutting that line short is a possible fix. It isn't
  shown to be a cause: the strip changes the same way while the chat closes, which missed 10 to 16%, not 42 to 47%.
- **`words.catchUp()`** (`src/wiring/slide.tsx`) is something only an opening does: the held conversation takes in all
  that was written while the chat was down, as the finger goes down or as a tap opens it. It is one render and one
  mount, which doesn't by itself account for late frames all through a drag.
- The test's reply grows without end, 20 words a second, so by these moves it is far longer than most.

## Reading the next run

Each line is one long frame: how long, how many samples were taken in it, and the five places with most of them. A
place is the function on top with its library, then the nearest of the app's own under it (React Native's included).
Compare `open by drag` with `close by drag`. Text layout and drawing (`RCTParagraphComponentView`, TextKit, CoreText)
and mounting are the things to look for.

The samples are the app's own: a thread signals the main one every 2 ms, and the handler walks its stack
(`modules/fc-device/ios/MainStacks.m`). It runs only where frames are counted, which is a test build. It has been built
and run on Linux only, so Apple's branches of it have not been compiled: the first Native run does that. A busy Mac
gives fewer samples than one per 2 ms. It costs some time on the main thread, which is one more reason not to judge
these frames.

## With ov-2271's fix taken out

`scripts/slide-walk.mjs` on web exports of 6bad12049 (the timing, with the old slide) and of 8e01979fb, in Chromium:

| Most rows drawn in one move | old | with the fix |
|---|---|---|
| at rest: close tap, open tap, close drag, open drag | 48, 0, 126, 126 | 0, 0, 0, 0 |
| writing: the same four | 56, 12, 170, 161 | 0, 0, 0, 0 |

The Simulator's check fails for any row drawn, which `services/native/test/ios-frame.test.mjs` shows on the stand-ins
(`drawn`). It has not been run on an old iOS build.
