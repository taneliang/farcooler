# Mac: a file dropped anywhere on the chat (ov-2336)

**Changed, and no Mac has run it.** The next `mac` run of native.yml decides: its check is "a file dropped on the chat is attached".

## The cause, as far as it goes

ov-2323 put a text view of the chat's own under a held file, but only where the system asked which view was there **with** a drag's
event, and only made it then. Mac run 53136250492 still took nothing over a question row. The likely reason is that the Mac asks
with no event. **Not proven**: this session could not read the run's log, and Apple doesn't say.

## What changed (MacHand.swift)

- The chat's text view is there from the start, on top, and answers a drag's event **or no event**. A click, a scroll and the
  pointer come with named events and go to the rows as before.
- The two-finger swipe's own look for what scrolls under it passes the text view by.
- While a file is held over the chat or its message box, the chat has a tinted border. Words held over it don't mark it.

## What could go wrong

If the system asks with no event for a right-click, a chat row's menu or a selectable word's menu would get the text view instead.
The run's menu checks are on Board rows, outside the chat, so they would not show it: try a right-click on words in the chat.

The mark is not checked by the Mac run. Try it by holding a file over the chat.

## Tested on Linux

`mac-chain.test.mjs` has a drop asked with no event, the mark, and the swipe. The old Swift fails it: there is no text view to take
the file. The stand-in UIKit can't show what Apple's does.
