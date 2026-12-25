# ov-2093: the ticket page and Landings on the same kit

The rule is the owner's, of Dec 24: "I actually just want it to look native on all the platforms". Needs you and the Board got their
native look in [ov-2092](../ov-2092/README.md); this gives it to the last two shared screens.

**In short**

- **Both screens use the shared parts alone.** Their own buttons, spinners and state marks are gone, the question card's too.
- **In the app, both are the system's grouped lists.** Landings' groups, a ticket's calls and notes, and each part of its Brief are cards of rows.
- **The message box sits on the keyboard, also when the app isn't connected.** Before, the "not connected" line pushed the box behind the keyboard by its own height.

**None of this has run on a phone, a Simulator or an emulator.** The pictures are the app's web export in Chrome, with each system's look.
[What only a device can show](#what-only-a-device-can-show) lists what that leaves open.

![iPhone: Landings, a landing opened, and a ticket's Activity, Brief and Terminal](ios.png)
![Android: the same five](android.png)

## The message box and the keyboard

The box that makes room for the keyboard counts how far down the window it starts, and only the header was counted. It is now the page's
outermost box (`screens/above-keyboard.tsx`), with the "not connected" line inside it. The list and the box share the height that is left, so
the last message stays above the box. "Not sent" and its Retry are now over the box in the app, not between it and the keyboard.

A test works out the room with React Native's own code for iOS and Android, and another holds the order of the boxes.

## Choices the ticket left open

- **A phone's landing has its reason under its title.** Beside it, both were cut. Titles have two lines, on the web too.
- **What an agent says stays outside the cards.** Only calls and notes are rows, so the text reads as a conversation.
- **A question's card is the same in the orchestrator's pane.** Both places draw one component, so its large buttons and its state mark are there too. The pane's other lines keep their own mark until ov-2094.
- **A sheet's answers are the same button.** Rename and a repair's reason had their own copy of it.
- **The web keeps its layout.** The agent picker and a repair's reason are now the design system's select and field, so the reason's box has a darker edge.
- **The web's Landings rows are 40 px, as the Board's are.** They were 36, which left a title of two lines no room. A row with such a title is 43, clear of the row or head over it and of what is under it.

## What was checked

- The native and web type checks and unit tests, and the web's style and token checks.
- Every page of the app's web export, in both looks, light and dark, from phone to tablet, and folded.
- The web's ticket, Landings, Board and Needs you pages in Chrome, its layout check and its budget counts.
- The stories. 16 pictures of the repair question changed, by the darker edge alone, and were accepted.

## What only a device can show

- The message box against a real keyboard: while it slides, with iOS's suggestions bar, and with a floating or split iPad keyboard.
- Android's spinner inside a button, which is drawn by Compose, and the ripple within each card's corners.
- How VoiceOver and TalkBack read a Brief's criteria, each said as one item with "Done" or "Not done".
