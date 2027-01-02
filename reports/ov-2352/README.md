# Mac: a file dropped on the chat's questions (ov-2352)

**Changed again after a Mac run failed, and no Mac has run this change.** The `mac` run of native.yml decides, by "a file
dropped on the chat is attached" (R-179).

## Run 53218093158

The window took drops and was asked, and said no: `the window asked whether it can take it: false`, and no more. So no item
passed `MacHand.isFile` when it was asked. A file dropped on the message box works; that goes through its text view's own
drop delegate.

What the items were then **is not known**. An Apple developer forum post
([thread 814720](https://developer.apple.com/forums/thread/814720), FB21911058) says that on Mac Catalyst an item provider's
type identifiers are empty in `canHandle` and `sessionDidUpdate` and come in `performDrop`. It asked about
`registeredTypeIdentifiers(fileOptions:)`, and Apple's engineer only asked for a report. It fits; it isn't proof.

So the window now refuses only a drag known to hold no file: one with no items, or with an item of no types, is taken, and
`performDrop` judges it. One that turns out to hold no file changes nothing. The cost: such a drag of something else marks
the chat, and shows the copy pointer over it.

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

The `mac-*`, `held-press` and `files-over` tests, with Swift 6.2. The stand-in UIKit can't show what Apple's does. It covers a
drag with no items, one whose types come with the drop (a file, and words), and `public.file-url`, `public.image` and
`public.utf8-plain-text` known from the start.
