# The Mac's workspace keys, Back, and a file dropped on the chat (ov-2323)

**All are changed, and no Mac has run the changes yet.** The next `mac` run of native.yml decides. What is said of causes is read from run
53085987046 (71b1669e9), by its public failure lines: this session could not sign in to GitHub for its log or pictures.

| Failed | Cause | How sure | Now |
| --- | --- | --- | --- |
| ⌃⌘↓ and ⌃⌘↑, dimmed in the menu | The system's tab bar has the same keys and is asked before the app. ⌃⌘↓ left the window on Landings, and ⌃⌘↑ took it back to Board | Likely. The app had both on, as it had ⌘1 to ⌘9, which worked, so the keys are all that differs | The app's commands are put on the tab bar itself, before its own |
| Escape after clicking read-only text | The app was told of no key. The words clicked are a text view, with an Escape of its own | Likely. The walk may also have clicked words that were scrolled away | On read-only words, Escape, Return and the arrows are the app's first. The walk clicks only what is on show |
| ⌘[ went to the chat | The app was given `open` and then `back`, and went two steps up. So the page had closed by then, or never opened | **Not proven.** One way to it is found and fixed: where the system had just closed the page, the same press went on to the chat | One press is one step. The app's ⌘[ is also before the system's own |
| A file let go over a row of the chat | A file was taken by the message box's text view, and by nothing over a row, though the chat round it takes files | **Why is not known:** by Apple's documents it should have been | While a file is held over it, the chat answers with a text view of its own, as the box does. It is now as wide as the window |
| Five checks with no list | The walk's: they began on the chat that ⌘[ had left | Certain: the old walk does the same on the stand-in app | Each check starts from the Board or the chat, opened anew if need be |

A dimmed item may also be only how macOS reports a menu never opened. The walk now reports Open Workspace… beside them, which
works: if that is dimmed too, dimming says nothing.

## Seen failing first, on Linux

- **Keys and the drop:** `mac-chain.test.mjs` runs the app's own Keys.swift and MacHand.swift on a stand-in for UIKit that does what the run
  showed. It can't show that UIKit does. KeysAhead.swift, which puts the keys on UIKit's classes, was only typechecked.
- **Back:** `mac-place.test.mjs`. Before, it ended on the chat.
- **The walk:** `mac-hands.test.mjs`. Before, one wrong ⌘[ failed nine more checks.

## The walk

33 checks in place of 31: Escape and ⌘[ are each tried with and without a click on read-only text. A check that needs one that has just
failed is not tried, and not counted. The hands may take 240 seconds in place of 210, for the times the app is opened anew.
