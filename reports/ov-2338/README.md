# ov-2338: the last points of the chat's keyboard movement, and a ticket's box on its side

**Nothing here has run on an iPhone, a Simulator or a Mac.** Native run 53147278397's log couldn't be read from here either: its
numbers are as the ticket gives them. The next Simulator run has to confirm both causes.

## The 1 to 2.6 points were a real difference

Laid out in the middle of a move, as the chat's page is in each one (ov-2333), the page's animation is made anew
(`KeyboardFollow.swift`'s `ride`). It read the clock twice:

1. to ask where the keyboard was, and from that work out the page's whole way, about 600 steps of it
2. after those sums, to say when the animation begins

So the box was where the keyboard had been, late by as long as the sums took, for the rest of the way. The keyboard goes up to
2.2 points a millisecond. The sums alone take 0.3 to 0.6 ms on this computer, built for debugging, and a CI Mac is slower.

The app's own Swift on the stand-ins, with time that goes on during the sums, which the stand-ins didn't have before:

| The sums take | Chat, off, before | Chat, now | Ticket, before and now |
|---|---|---|---|
| 0.5 ms | 0.98 | 0.0 | |
| 1.2 ms | 2.10 | 0.0 | 0.0 |
| 3 ms | 5.07 | 0.0 | |
| The run | 1.0 to 2.6 | | 0.2 |

**Now** the clock is read once, and the way and its beginning are both from that.

**It wasn't the reading.** The same code reads a ticket's box at the same speeds, and was 0.2 off there. A ticket's page isn't laid
out in the middle, so its animation begins with the keyboard's. The limits are as they were.

Not explained: why the first tap was only 0.0 to 0.1 off. A page laid out later in the move, when the keyboard is slow, would read
so, but nothing in the numbers says that it was.

Should a move still part, its lines now say how long that frame's reading took (`read in 0.04 ms`). Times 2.2 points a millisecond, that is the most
the reading can account for. And a box more than 8.5 points from the keyboard now has its lines: the test failed it, and printed none.

## On its side, a ticket's box was cut off whole

This is a fault in the app, and not in the test. With the keyboard up on a phone on its side, in points from the top:

| | |
|---|---|
| The window | 402 |
| Under the header (54) and the state line and tabs (up to 124), the page with the box starts at | about 160 to 178 |
| The keyboard, some 200 to 240 tall (not measured), starts at | about 162 to 202 |
| Left for the box and its margin, which need 52 | about 0 to 42 |

The box goes up with the keyboard and is cut off where its page starts. XCTest finds nothing that is cut off whole. The chat has no
state line or tabs, so its box was found.

**Now** the state line and the tabs are out of sight while the keyboard is up in the Activity, if the window is on its side
and has less than 306 points over the keyboard. They are back as the keyboard goes. Upright nothing changes, nor does how the box
moves. The header, with Back and the menu, stays.

Found on the way: the page under the header was never less than 224 tall. Where the page gives up its height to the keyboard, as on
Android, that put the box behind the keyboard on its side. It is so only with a question or a landing over the tabs now.

In the web export at 874 by 402, over a keyboard said to be 209 tall, which starts at 193: the box was at 236 to 280, and is at 141 to 185.
With ten lines it is still whole.

If the box isn't there, `testTheBoxGrows` now says so, with where the rest of the ticket is.

## What to look for in the Simulator's run

- `the box, chat, ...`: under 0.5 off in every move, and the ticket's still about 0.2.
- `the box grows, ticket, side: [...]`, which it never reached.

## Tests

- `test/keyboard-follow.test.mjs` has sums that take 0.5, 1.2 and 3 ms. It fails on the old code.
- `test/ios-frame.test.mjs` has a ticket whose box is cut off on its side.
- `scripts/shell-shots.mjs` has a ticket on its side with a keyboard. It fails on the old code. Its eight `a failed Stop` checks fail with and
  without this change (two of them were tried without).
