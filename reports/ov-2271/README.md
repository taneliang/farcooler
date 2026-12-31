# ov-2271: the chat opens and closes at the display's full rate

**None of this has run on an iPhone, a Simulator, an emulator or a Mac.** The computer it was written on has none of them.
The numbers below are the app's own code in Chromium. The native code is type-checked only: Swift against
stand-ins for UIKit's declarations, Kotlin against Android 16's own classes and React Native's, with stand-ins for Expo's.
The calls that register the views with Expo (`FcDeviceModule`, both systems) are not compiled at all.
The iPhone's and Android's numbers come from the next Native run (below).

| Acceptance item | State |
|---|---|
| Numbers first, by tap and drag, at rest and while writing | Chromium only, below. The branch's first commit times the old slide, so a Native run on it has the iPhone's and Android's |
| After: no frame over 17 ms, and the full rate asked for | Written, and the iPhone's walk fails over 17 ms. **Not measured.** In Chromium frames are still over 17 ms |
| The finger is followed off the JavaScript thread | Written for both systems, not run |
| Nothing is laid out or drawn in the conversation while it moves, and the first frame has it in place | Holds in Chromium, eight ways of moving it |
| Down, it costs nothing | Holds in Chromium: no change while the orchestrator writes. It is hidden, so not read aloud |
| The same on Android, and Reduce Motion as it was | The same native slide and walk, not run. Android's walk judges the rows drawn and only reports its frames |
| The walk keeps the numbers, and required CI is no longer | In `native.yml`, which holds no landing. Nothing was added to required CI but five quick unit tests |

## What was found

1. **`CADisableMinimumFrameDurationOnPhone` was in the app already.** Expo's template puts it in `Info.plist`. It is in `app.json`
   now, so a new template can't drop it. But React Native's animation (`RCTNativeAnimatedNodesManager.mm`) names no rate to
   its display link, so iOS chose one.
2. **The conversation was drawn again by the slide itself.** A turn of the slide redraws the shell, which made the
   conversation's functions anew, and so every line of it: up to 126 rows in one drag, with nothing being written.
3. **It was laid out again at each opening**, from `display: none`, as the ticket says, **and drawn as words came while it was down**: 12 or 13 changes in 0.6 s.

## Before and after, in Chromium

669 × 951, 48 messages and 28 questions, the processor slowed four times, three of each. Frames are the middle one of three, at 60
a second; rows, changes and sizes are the most of three. `scripts/slide-walk.mjs` has the same check.

| | Missed | Longest frame | Rows drawn | Changes in it | New sizes |
|---|---|---|---|---|---|
| At rest, close by tap | 0 → 1 | 18 → 27 ms | 48 → **0** | 0 → 0 | 0 → 0 |
| At rest, open by tap | 2 → 1 | 33 → 29 ms | 0 → 0 | 0 → 0 | 1 → **0** |
| At rest, close by drag | 8 → 8 | 150 → 150 ms | 126 → **0** | 0 → 0 | 0 → 0 |
| At rest, open by drag | 14 → 6 | 200 → 117 ms | 126 → **0** | 0 → 0 | 1 → **0** |
| Writing, close by tap | 1 → 0 | 29 → 17 ms | 52 → **0** | 12 → **0** | 0 → 0 |
| Writing, open by tap | 2 → 0 | 33 → 20 ms | 12 → **0** | 12 → **0** | 1 → **0** |
| Writing, close by drag | 12 → 5 | 150 → 100 ms | 161 → **0** | 33 → **0** | 0 → 0 |
| Writing, open by drag | 10 → 6 | 133 → 117 ms | 159 → **0** | 31 → **0** | 1 → **0** |

The frame times vary by some 20 ms or more from run to run on this shared computer; the counts don't. The long frame left in a drag comes
with JavaScript redrawing the rest of the shell. In a browser that is the thread that moves the chat. On a phone it isn't.

## How it works now

- **The system moves the chat** (`modules/fc-device`: `ChatSlide`, `ChatGrip`). A finger is followed on the main thread. On
  iOS the spring is a Core Animation one, which the render server draws, and it asks for up to 120 a second. On Android it is a
  view's own translation, with the high frame rate asked for from Android 15.
- **It goes on from the finger's own speed**, held under what would take it past its end. Before, it started from rest.
- **The conversation holds still** (`src/wiring/still-words.tsx`). The store goes on taking the runner's words. The conversation
  reads them again as a finger goes down on the strip, or in the step before a tap's slide starts, and once it is up.
- **Down, it is hidden and stays laid out**, so opening lays nothing out.

## Left as they are

- The keyboard. Closing the chat with it up puts it away, and that lays the message box out while the chat goes down.
- A tap's slide starts after the app has redrawn what the turn changes. That wait is not in its frames.
- With a hardware keyboard, what is typed in the half second of a slide shows once the slide is over.

## To get the phone's numbers

Run the Native workflow on this branch's first commit, then on its last. "The native tab bar and list" says a line for each way:
`slides, slide-writing, open by drag: 30 frames at 60, 0 missed, longest 16.7 ms, 0 rows drawn`. Android's are
in `parts-phone.json`.

**Only a phone can show:** that the display does reach 120, since a Simulator has 60; that the glass strip on iOS 26 gives the
finger up to our gesture; and how the let-go feels. The iPhone's count is of the main thread, which the spring doesn't wait for,
so it can only look worse than what is shown.
