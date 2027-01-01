# Mac: a file dropped on the chat's questions (ov-2352)

**Changed, and no Mac has run it.** The `mac` run of native.yml decides, by "a file dropped on the chat is attached" (R-179).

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
was asked, and the views under the file with which of them take drops. A failed drop prints them all, and the last five are
in the failure itself. No line at all after the drag began means UIKit asked none of ours.

## Right-click

Nothing lies over the chat's rows, so a right-click on words reaches them again. The run doesn't check that menu: try it.

## Tested on Linux

The `mac-*`, `held-press` and `files-over` tests, with Swift 6.2. The stand-in UIKit can't show what Apple's does.
