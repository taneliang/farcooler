# Mac: a file dropped on the chat's questions (ov-2352)

**Changed again after a second Mac run failed, and no Mac has run this change.** The `mac` run of native.yml decides, by
"a file dropped on the chat is attached" (R-179).

## Run 53255765857

`the window asked whether it can take it: false; 1 items [public.plain-text]`. Before the drop, Finder's `.txt` is offered by
its content's type alone, with no file URL and no name, so it was taken for words. The run before (53218093158) said `false`
and no more; the guess then, that the types were empty (FB21911058,
[thread 814720](https://developer.apple.com/forums/thread/814720)), wasn't the cause here.

Now:

- `canHandle` refuses nothing. Any drag over a chat is taken, marks it and shows the copy pointer.
- `performDrop` alone judges. A file URL, a picture or a name is a file, as before. With none of them, the first type is
  tried as a file (`loadFileRepresentation`), unless it is words or a link.
- **Words are told by `public.utf8-plain-text`** among the types, and a link by its type being a URL. The system would make a
  file of either if asked. Words offered as `public.plain-text` alone, with no name, would be attached as a text file.

Not known until a Mac runs it: what Finder's item is by the drop, and what the system names the copy if it has no name.

## The way it is taken now

One `UIDropInteraction` on the **window**, which finds the chat under the file by a hit test and hands the files to it
(`WindowDrop` in MacHand.swift). The text view that lay over the chat's rows, and the chat view's own interaction, are gone.
The message box is as before.

From:

- Apple, [Making a view into a drop destination](https://developer.apple.com/documentation/uikit/making-a-view-into-a-drop-destination):
  "Any instance or subclass of UIView can act as a drop destination." A window is one.
- Shiny's [file drop](https://shinylib.net/controls/file-drop/) (a third party): on Mac Catalyst it puts the interaction on
  the `UIWindow`, and says UIKit gives a drop to the deepest view willing to take it.

Apple says nothing on nested views or on Catalyst windows, so this is still a choice that only the Mac run can prove.
**Why the chat's own interaction took nothing is not known.**

## If it fails again

The walk launches with `-fcDrops 1`. The app then writes `fc-drop:` lines: the window taking drops, each view of ours that
was asked, and the views under the file with which of them take drops. The window's lines in `canHandle`,
`sessionDidUpdate` and `performDrop` also say how many items the drag has, each one's type identifiers, and whether it has a
name. A failed drop prints them all, and the last five are in the failure itself.

## Right-click

Nothing lies over the chat's rows, so a right-click on words reaches them again. The run doesn't check that menu: try it.

## Tested on Linux

The `mac-*`, `held-press` and `files-over` tests (56), with Swift 6.4.4 downloaded into the build folder. The new case,
`[public.plain-text]` with no name, was seen to fail as the Mac did (`refused`) before the change. The stand-in UIKit can't
show what Apple's does.

## Rebased onto 0ac602e91 (ov-2385)

ov-2385 moved the copying of taken files into `TakenFiles.swift`, which the window's drop now uses through `take`. The
stand-in UIKit keeps ov-2385's type tree, with the types this ticket's cases ask about. Its `window` is the one a view is
under, so `words-room/main.swift` now puts its field in a `UIWindow`.

After the rebase, the `mac*`, `words-room`, `held-press`, `files-over` and `message-field` tests pass (99) with Swift 6.2
on Linux, and `tsc` is clean. Still no Mac has run it.
