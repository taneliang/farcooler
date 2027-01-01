# ov-2322: one line once sent, and level with the keyboard all the way

**Nothing here has run on an iPhone, a Simulator or a Mac.** The causes come from the code, and from native run 53085040581's
numbers as the ticket gives them: its log couldn't be read from here. The new Swift was type-checked against stand-ins for
UIKit. The Simulator job has still to show that both are fixed.

## The box stayed four lines tall

**Cause: React Native measures a text view by its old words.** When the app changes the words, as Send does,
`BaseTextInputShadowNode.h` measures the view by what is in its state, and puts the new words there only after
(`attributedStringBoxToMeasure`, then `layout`). So the emptied box was measured with the four lines that had just gone. Nothing
measured it again, as none of its props changed after that.

It isn't ov-2314's: that changed nothing here. It was so for any words the app puts there, such as a message that failed and goes
back in the box, or another workspace's draft.

**Now** a change that didn't come from the keyboard has the view measured a second time at once, by which time the state has
the new words (`useMeasured`, `message-field.tsx`). What makes it do so is a change of `nativeID`, which nothing reads. React Native
comes prebuilt, so its own file can't be changed here.

**Deleting took 3.0 s, most likely because keys waited in a line.** This part is not proved. Each key drew the whole page and its
conversation, in turn, and the box was as tall as the key being drawn. Two things follow from the code:

- Each key now draws the box alone. The page is told of the last of the keys that wait (`useTyped`).
- A box whose keys waited could be measured by words already deleted, as above. It is measured once more 100 ms after the last key.

Whether that gets a Simulator from 3.0 s to 0.5 s, only the run can say.

## The box parted from the keyboard

**It was the box, and not the measurement.** The page's foot is over the screen's foot: by the home indicator's 34 points in the
chat, and on a ticket by the tab bar and the strip too, about 139. So the keyboard goes that far before it reaches the page, and
the page's way is that much shorter. Both had the same animation, so the page left before the keyboard reached it, and closed
in on it only at the end.

With a 328-point keyboard, which the thread's y of -294 gives in the chat, the sums agree with the run:

| | The most it can part | Measured |
|---|---|---|
| Chat | 30.5 | 29.9, 29.1 |
| Ticket | 80.1 | 76.8, 79.7 |
| Under a finger | 0 | 0.0 |

The 139 is worked out from the bars, and fits; the run didn't measure it. The first tap up read only 4.0 and 24.6, and was
most likely no better: the app measures on its main thread, which is busy as the first keyboard loads, and misses the early frames.

**Now** the app reads the keyboard's own animation and works out the page's way from it: still until the keyboard is there, then
on it (`KeyboardCurve.swift`). The system draws every frame of it, as before. If the keyboard is in an animation that the app doesn't
know, or iOS is older than 17, the box moves as it did.

## The tests

- `test/message-field.test.mjs` has a model of React Native's order, with real Yoga. It fails on the old code, where the sent box
  keeps its height. It also reads React Native's source, so a release that changes the order is noticed.
- `test/keyboard-curve.test.mjs` runs the app's own sums, judged by the Simulator test's own judge. The old way parts by what the
  run measured, and the new one by less than 1 point.
- `testTheBoxGrows` now fails a box that isn't one line half a second after deleting or sending.
- `testTheBoxRises` keeps its limits. It also says which animations the keyboard was in.
- `testTabsKeepWhatIsTyped` wants the conversation as tall as it was and gone up whole, with its newest line still over the box,
  then back in its place once the keyboard goes and after another tab.

## What to look for in the Simulator's run

- `the box, pane, upright, deleted:` and `sent:`, each with its time. Half a second is the limit.
- `the box, chat, up by a tap:` and the rest. All should be under 8. If some are near 30 and 80 again, the end of the line says
  which animation the keyboard was in, and `not known` there means that the app couldn't read it.
- Still unmeasured: a reply on Needs you, an iPad, and the Duo. The reply is scrolled by other code, which this leaves alone.
