# The first hands-on run on a Mac: its eight failures (ov-2311)

**Six were the walk's fault, one was the app's, and one was the walk's with a gap in the app behind it.** All are
changed here. **No Mac has run any of it yet:** the Swift is only typechecked, by Swift 6.1 on Linux against hand-written stand-ins for Apple's frameworks: all of mac-window.swift and Keys.swift, and the changed parts of MacHand.swift, SessionKeys.swift and NoticeKeys.swift. The
next `mac` run of native.yml decides.

From run 53039056040 (dabc451f5). In its order:

| Failed | Whose | Why | Now |
| --- | --- | --- | --- |
| ↓ and Return open a row, in one column | The walk's | It looked for `ov-…` in a row's words. A Mac's row says its title and age only (`ticket:t-1960`, "Native app: the session key in the Keystore, 47m" in mac-board-900.txt), so it found no row and pressed nothing | Rows are found by their identifier |
| Escape goes back | The walk's | The same: no page had opened | The same. A page is now known by its message box, since a covered list may still say it is there |
| Return and ⌘[ | The walk's | The same | The same |
| Right-click opens the menu | The walk's | The same | The same, and tried in one column and in two |
| Control-click opens the menu | The walk's | The same | The same |
| Arrows and Return after read-only text ("a click did not show another row") | The walk's | With no rows found, it never clicked | The same |
| A dropped file | The walk's, and a gap in the app | The step before pressed ⌘V, and a new mouse event keeps the last one's modifiers (ov-2285 saw this in run 53034492277). With ⌘ held a drag offers a move, and this one offers only a copy, so nothing could take it. In the app, only the message box took files, not the chat round it | Mouse events say their own modifiers (ov-2285's fix, taken over). A file dropped anywhere on a chat waits beside its box |
| ⌃⌘↓ and ⌃⌘↑ | The app's, by elimination | See below | Asked for a second way |

Because the walk never touched a row, right-click, control-click and Return on a row are **untried, not proven**. I read their
code and found nothing wrong.

## ⌃⌘↓

The walk pressed it as it pressed ⌃⌘1 and the palette's ↓, and both of those came. The app's log has the workspaces ⌘1 and
⌘3 asked for, and nothing after. What the command does in the app is tested. So the key was lost between macOS and the menu.
macOS has ⌃⌘↓ as a key of its text system's (`makeBaseWritingDirectionNatural:` in StandardKeyBinding.dict), which is the likely
reason and not a proven one. ⌃⌘↑ was never tried, because the step stopped at the first.

The app's last responder now asks for both keys as well as the menu. A press goes to one of them, so it should act once. If it
still fails, the walk says whether the menu bar has the command, with which key, and whether it was dimmed.

## Also changed in the app

A message box whose text view was made, or whose files were turned on, after the box was laid out could have left a dropped file to the
text view. It is now asked as the file is held over it.

## When a check fails now

It says which window was up, what had the keyboard, which commands the app was given since the check began, and which parts were on show,
with a picture (`hands-failed-<n>.png`). A drop says what it was let go over. `wrong.txt`, with the pictures, has every failure.
The hands may take 210 seconds in place of 150, for the five checks added.

From ov-2285 this has mac-window.swift, the Keychain's own words for a refusal, and `wrong.txt`. Its columns and their walk are not here.
