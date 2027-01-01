# ov-2314: the message box rises with the keyboard, as one

**This has not run on an iPhone, a Simulator or a Mac.** There is none here. The new Swift was type-checked against
stand-ins for UIKit, so Xcode has still to compile it. `testTheBoxRises` ran against a model of the app. What the box
really does is first measured by the Native run's Simulator job, and seen in the next TestFlight build.

## Why it was late and jerky

From the code. Nothing was timed on a phone.

**Late.** When the keyboard started, React Native sent its notification to JavaScript. `KeyboardAvoidingView` worked out a
height there, waited for another turn of the event loop, and drew the page again. React Native then laid the page out
shorter, and only after that did the box start to move. The keyboard was already on its way. While a reply is written
JavaScript is busy with each new word, so the box waited longer still.

**Jerky**, for four reasons:

1. The box ran the keyboard's animation from its own later start, so the gap between them changed all the way up.
2. React Native's `LayoutAnimation` works out each frame on the main thread, where the page was being laid out and the reply
   drawn. A busy frame was a missed one. The keyboard has no such wait.
3. The list got shorter as the box moved. Read back in the conversation, it then put its top line back where it had been, so
   the words went up with the box and came down again.
4. Under a finger the box did follow in Swift, and then went back to its place by a second animation while the page was laid
   out by a first. The two only added up if they began together.

A reply on Needs you moved in two steps: React Native's scroll view brought the text over the keyboard, and 350 ms later
JavaScript scrolled by the rest of the box, with no animation.

## What it does now

- **UIKit moves the box and the conversation, as one view.** The view keeps its foot on the window's keyboard layout guide
  (`KeyboardLine.swift`, `KeyboardFollow.swift`). UIKit moves that guide inside the keyboard's own animation, so the box is
  in the same one: coming, going, changing height, and under a finger.
  (That let the two part on the way, which ov-2322 found and changed.)
- **Nothing is laid out for the move.** The conversation stays as tall as it was, and its far end goes up out of sight.
- **The page catches up once all is still.** React Native finds what a finger is on by its own layout, so with the move
  alone it could have let go of a press on Send. So the page is then laid out that much higher, and the view is moved that
  much less, in one step that shows nothing.
- **What is centred where the conversation goes** is kept in the part left over the keyboard: the chat's first page and its
  spinner, and a ticket with no lines yet. JavaScript moves it there, from the top of the page to what is left of it, over
  about the keyboard's own time. The box doesn't wait for that. With
  Reduce Motion it is there at once.
- **A ticket's box** is the same view, cut off under the tabs. Its Terminal and Changes tabs make room as before.
- **A reply on Needs you** is scrolled over the keyboard whole, in the keyboard's animation.
- **The Duo's poses** need no cases of their own: the view asks where its own foot and the keyboard are in the window.
- **A floating or split keyboard** leaves the guide, and so the box, at the foot. So does a hardware keyboard on an iPhone.
  On an iPad with one, if iOS docks its bar of shortcuts at the foot, the box stays over that bar and not behind it.

## How it is measured

`testTheBoxRises` (`scripts/ios-frame/FrameTests.swift`) runs in the Native run's Simulator job. It taps in the box, taps the
thread, taps in the box again and drags the keyboard away: in the chat at rest, in the chat while a reply is written, and
on a ticket. At every frame the app reads where the keyboard, the box and the conversation are drawn, until all have been
still for 0.6 s, so a late start or a jump at the end counts.

What is measured is the message box itself (`pane-field`, `ticket-field`), not the text in it (`pane-box`, `ticket-box`),
which is what the test taps and which ends higher. By its own margin the box rests 8 points over the keyboard. For each move
the test fails if:

- the box rests behind the keyboard, or more than 8 points over it
- its foot is ever more than 8 points from the keyboard's top, over or behind, while the keyboard has it up
- it is ever more than 8 points from where it should be, which also counts a late start, before the keyboard has reached it
- it goes back by more than 1 point
- it parts from the conversation by more than 1 point, except under a finger, which scrolls that too
- no keyboard came or went

Half a point is allowed on the first two, for the screen's rounding.

On the model it passes a good box. It fails one that lags by 3 frames, wavers, leaps at the end or leaves the conversation,
and one that moves well but rests 50 points behind the keyboard or 200 over it.

## Still to check

- **On the Duo:** open, folded, half folded and on its side. The Simulator job measures a phone upright only.
- **A reply on Needs you**, which the test doesn't measure.
- **An iPad** with a floating, a split and a hardware keyboard.
- **The chat's first page and a ticket with no lines**, with the keyboard up: their words in the middle of what is left.
- **Send with the keyboard up**, with a finger that moves a little.

## Android

It keeps what it has. Its fault is another one: React Native reports the keyboard there with no duration, so the box jumps to
its place and isn't animated at all. That needs Android's own inset animation, and a ticket of its own.
