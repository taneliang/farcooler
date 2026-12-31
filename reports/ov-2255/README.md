# ov-2255: the conversation runs behind the chat's head and the message box

The conversation's list now reaches from the window's top to the keyboard. The head and the box float over it, and its
content keeps clear of both at rest. What the head says is on plates of its own, as the message box is: glass from iOS 26, and
elsewhere a solid fill. So its words and the conversation's are never read through each other.

With the keyboard up on a short pane, the head is one row and its plates are drawn 12 slimmer. What is pressed stays 44 tall (48
on Android). On a phone or the folded Duo the title goes and the workspace's name, which switches, stays.

## Pictures

[Open iPhone Duo](duo-open.png), [folded](duo-folded.png), [small iPhone](small-iphone.png) and
[Android phone](android-phone.png), each with the keyboard up: before (at rest and read further up), after (the same two),
and after in dark.

These are the app's web export in Chrome on the stand-in runner, with a gray box for the keyboard and a stand-in workspace
name. They show the layout and the scrim. They don't show iOS's Liquid Glass or its scroll edge effect, and they aren't
an Android device: there is no Simulator or Android SDK on the machine that made them.

Lines of conversation in view, measured in each picture's own pixels by the same rule before and after: a line counts if at
least half of it, in one piece, has nothing solid on it, and its letters there have at least 2.5 to 1 contrast. In brackets,
the lines with nothing on any part of them, where that is fewer. "Further up" is the mean over a line's height of scrolling.

| | Before, at rest | After, at rest | Before, further up | After, further up |
| --- | --- | --- | --- | --- |
| Open iPhone Duo (951×669) | 10 | 14 (12) | 11.3 | 14 (12.8) |
| Folded (466×678) | 10 | 12 | 11.5 | 13 |
| Small iPhone (375×667) | 9 | 12 | 10.7 | 13.2 |
| Android phone (411×914) | 17 | 18 | 17.5 | 19.2 |

The earlier version of this report had 5 to 6 on the open Duo: its messages were short, so most of the room was gaps between
bubbles. These are long, as the orchestrator's are. The Android phone gains least. It had the most room, and the lines behind
its status bar are under a heavy scrim, so that the clock can be read, and don't count.

`src/export.sh` and `src/shots.mjs` make the pictures and the counts again.

The scrim is one gradient, from nothing to 0.25 of the page's color, and 0.85 only where there is a status bar to read.

## Still to see on devices

- `modules/fc-device/ios/ScrollEdge.swift` has not been compiled or run. In particular, iOS's scroll edge effect over an
  inverted list (a scroll view drawn upside down) is reported to misbehave; the view asks which way up the list is and
  names the edge to match, which only a device or a Simulator can confirm.
- A tap on the status bar, the swipe that puts the keyboard away, and the scroll bar's ends, on an iPhone.
- Android: the keyboard's insets (the chat now pads for the keyboard there too), and the scrim's gradient.
- iOS before 26: the gradient takes `#f2f2f7` or black for the page, as a gradient can't use a system color by name.

If iOS 26's edge effect turns out to do nothing over the inverted list, the head can still be read, as its plates are glass of
their own. Only the lines beside them would lack the effect.

An iPhone build from before this one has no `ScrollEdge` and draws the scrim, as iOS before 26 does.

## Left as it was

A ticket's conversation keeps its fade (`faded.tsx`): its page has its own title and tabs over it, and the ticket said
other pages keep their bars.
