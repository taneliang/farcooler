# ov-2301: the chat closes smoothly while a reply is being written

**Not measured on iOS yet.** The computer this was written on has no Mac, and its GitHub sign-in is refused, so no Native
run was started and run 52986248676's log wasn't read: its figures below are the ticket's. The limit of 5% of frames is
for the next Native run on main to show.

| Acceptance item | State |
|---|---|
| At most 5% of frames missed in `slide-writing`, on a Native run from main | **Open**, until that run |
| Nothing written during the slide is lost, and it shows when the slide ends | Holds in unit tests of the slide and its store (`test/slide.test.mjs`) |
| What was laid out again, and why | Below, from React Native's source and a count in Chromium |

## What was laid out again, and why

**The strip, behind the chat.** It shows one line, but it was given the whole first paragraph of the reply being written,
again at each change. The check's reply is one paragraph that grows 20 times a second. The conversation itself already held still.

Each change to the strip costs the main thread, which is also what follows the finger, two things (React Native 0.88.2):

- `RCTParagraphComponentView updateState`: the strip's text is laid out and drawn again, and VoiceOver is told the layout changed.
  All of the paragraph is handed over to show its start, so the cost grows with the reply.
- `updateClippedSubviewsWithClipRect`: after *any* change on the screen, every scroll view in the app looks through its rows
  again (`RCTScrollViewComponentView mountingTransactionDidMount`), the hidden tabs' and the conversation's too.

These are the two places the ticket's samples name. A drag of 1.4 s has about 28 such changes, and 20 frames were missed.
That the one makes the other is inferred from this, not timed.

## What changed

1. **The work under the chat holds still while the chat moves** (`src/wiring/still-words.tsx`), as the conversation did
   already. The store goes on taking the runner's words, and the work reads them once when the chat is there. This covers
   tickets and counts that change too, not only the strip.
2. **The strip's line is cut at 300 letters** (`src/pane.ts`), more than a line of any window has. A long reply then
   doesn't change it at all, with the chat moving or not. VoiceOver reads the same 300 letters.

Not held: what the person does, and a list or page still being read. A first version held those too, and a ticket opened from
the chat stood empty until the chat was away. `test/tab-frame.test.mjs` caught it.

The chat's own layout and look are unchanged.

## Counted in Chromium

`scripts/slide-walk.mjs`, two of each move, most changes to the strip's words in one move while a reply is written:

| | before | after | after, without the cut |
|---|---|---|---|
| close by tap | 22 | 0 | 0 |
| open by tap | 28 | 0 | 0 |
| close by drag | 56 | 0 | 0 |
| open by drag | 58 | 0 | 0 |

The walk now fails for any. Its frame times varied too much on this shared computer to say anything of speed.

## Reading the next Native run

- Look at `slides, slide-writing, close by drag` and `open by drag`: up to 4 missed of some 83 is within 5%.
- By then the check's reply is past 300 letters, so the cut alone keeps the strip still there. The run can't tell the two
  changes apart; the last column above can.
- If frames are still missed, the `main thread` lines name what is left. One candidate is the last of the conversation's own
  changes, on its way as the finger starts to drag.
