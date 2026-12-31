# ov-2255: the conversation runs behind the chat's head and the message box

The conversation's list now reaches from the window's top to the keyboard. The head and the box float over it, and its
content keeps clear of both at rest.

## Pictures

[Open iPhone Duo](duo-open.png), [folded](duo-folded.png), [small iPhone](small-iphone.png) and
[Android phone](android-phone.png), each with the keyboard up: before, after at rest, after read further up, and dark.

These are the app's web export in Chrome on the stand-in runner, with a gray box for the keyboard and a stand-in workspace
name. They show the layout and the scrim. They don't show iOS's Liquid Glass or its scroll edge effect, and they aren't
an Android device: there is no Simulator or Android SDK on the machine that made them.

Lines of conversation in view, counted by the script in the page. "In view" includes lines that show through a bar.

| | Before, at rest | After, at rest | Before, further up | After, further up |
| --- | --- | --- | --- | --- |
| Open iPhone Duo (951×669) | 8 | 10 | 9 | 11 |
| Folded (466×678) | 9 | 11 | 10 | 14 |
| Small iPhone (375×667) | 8 | 12 | 9 | 14 |
| Android phone (411×914) | 14 | 16 | 13 | 17 |

These counts overstate what can be read. They include lines under a bar, where the scrim has 0.9 of the page's color and
words can hardly be made out. On the open Duo at rest, the lines that are clearly readable are about the same before and
after in these pictures. The real gain has to be checked on a device, with the system's scroll edge effect.

## Still to see on devices

- `modules/fc-device/ios/ScrollEdge.swift` has not been compiled or run. In particular, iOS's scroll edge effect over an
  inverted list (a scroll view drawn upside down) is reported to misbehave; the view asks which way up the list is and
  names the edge to match, which only a device or a Simulator can confirm.
- A tap on the status bar, the swipe that puts the keyboard away, and the scroll bar's ends, on an iPhone.
- Android: the keyboard's insets (the chat now pads for the keyboard there too), and the scrim.

An iPhone build from before this one has no `ScrollEdge` and draws the scrim, as iOS before 26 does.

## Left as it was

A ticket's conversation keeps its fade (`faded.tsx`): its page has its own title and tabs over it, and the ticket said
other pages keep their bars.
