# ov-2333: in the chat the box keeps to the keyboard too

**Nothing here has run on an iPhone, a Simulator or a Mac.** The cause is in the code, and the app's own Swift shows it on
stand-ins for UIKit, with the sizes that native run 53113443602 measured. The next Simulator run has to confirm it.

## What the chat has that a ticket hasn't

**Its head gets shorter while the keyboard is up.** With less than 600 points left over the keyboard, the chat's head goes from
54 points to 44 (`compact`, `src/wiring/chat.tsx`, ov-2255). The head's height is the page's top margin, so React Native lays the
page out again in the middle of every move, up and down. Nothing lays a ticket's page out while the keyboard moves.

It isn't the page being a sheet, nor its glass, nor the 34 points under its foot.

## Why ov-2322 made that worse

- **Before,** the page moved in UIKit's own animation. Laid out in the middle, that animation kept the time it had begun at.
- **Since ov-2322** the app works out the page's way itself, and each layout begins it again from where the keyboard is now. An
  animation that doesn't say when it begins starts only as that turn of the main thread ends. The keyboard had gone on for all
  of that turn, so the box was that much behind for the rest of the way.

The keyboard goes up to about 2,200 points a second, so 16 ms of work is 31 points. While a reply is written the turns are
longer, and the box is further off. Under a finger there is no animation, which is why that read 0.0.

| A turn takes | Off, before | Back, before | Off, now |
|---|---|---|---|
| 0 ms | 0.0 | 0.0 | 0.0 |
| 16 ms | 30.9 | 0.0 | under 0.5 |
| 20 ms | 40.1 | 7.0 | under 0.5 |
| 30 ms | 64.2 | 29.3 | under 0.5 |
| The run, chat | 37.7 to 59.6 | up to 27.1 | |
| A ticket, 30 ms | 0.0 | 0.0 | under 0.5 |

**Second fault, same cause:** laid out in the middle, the page also said after 0.2 s that the keyboard was at rest, when it had
as long again to go. So the page was laid out once more on the way.

## What changed

- The page's animation now says when it begins, so a slow turn can't put it behind (`KeyboardFollow.swift`).
- It says that it rests only once the keyboard's animation is over.
- The page's way has finer steps. Where the keyboard meets the page, the old ones could be 1.1 points off for a frame, and the
  test allows 0.5. Now it is 0.3 at most (`KeyboardCurve.swift`).

Not changed: a keyboard that turns back before it has arrived. There, one animation is new and another under way, and the box can
still be behind by one turn. The run doesn't measure that.

## Deleting took 1.8 s

**Whose time that was can't be told from the code or from that run.** The test's clock started when XCTest's `typeText` was done.
That can be before the app has all the keys, and each look at the box takes time too. So nothing in the message box was changed.

The app now measures it, from the last key it was given until the box is back at the height it had when it was last at rest
and empty (`TypedLook.swift`). The limit is still half a second, which is inside the ticket's 0.9. If the box itself is slow,
the test fails: the app says nothing while the box is still tall, and after 5 s says that it took all of that.

As first written it didn't. It took a box that had been still for 0.6 s as done, so one that began to shrink later than that was
said to have taken 0.00 s, and passed. The review found this.

| The box is one line after the last key by | Said at first | Said now | The test |
|---|---|---|---|
| 0.2 s | 0.20 | 0.20 | passes |
| 0.55 s | 0.55 | 0.55 | fails |
| 0.8 s | 0.00 | 0.80 | fails |
| 1.8 s | 0.00 | 1.80 | fails |
| never | 0.00 | over 5 | fails |

## What to look for in the Simulator's run

- `the box, chat, up by a tap:` and the rest: under 8 points off and 0 back, and the ticket's still 0.0.
- `the box, chat, ..., parted at 0.117 s ...`: only if a move parts. One line for each frame that does, with the keyboard's top, the
  box's foot, and each animation on the box and on every view over it, with when it began. It also has where the page was laid
  out. An animation begun again shows as a new time.
- `the box, pane, upright, deleted: 49 keys in 0.80 s, and still 0.20 s after the last, and typeText was 1.9 s` (numbers made up).
  A small middle number means that the 1.8 s was typing and looking. A large one means that the box is slow.

## Tests

- `test/keyboard-follow.test.mjs` runs the app's own `KeyboardFollow.swift`, with turns of 0 to 60 ms, in the chat and on a ticket.
  It was seen failing on the old code.
- `test/typed-look.test.mjs` runs the app's own `TypedLook.swift`, the timing of deleting, with the boxes in the table above. It was
  seen failing on the first logic. The stand-in app in `test/frame-check` is timed by the same file, and no more by numbers put there.
- `test/ios-frame.test.mjs` has a box that is slow after its last key, which fails, and one whose keys came late, which passes. It also
  checks the lines for frames that part.
- `RiseCheck.swift` and the view's other new Swift were type-checked against stand-ins. Xcode has still to compile them.
