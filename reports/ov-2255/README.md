# ov-2255: the conversation runs behind the chat's head and the message box

The conversation's list now reaches from the window's top to the keyboard. The head and the box float over it, and its
content keeps clear of both at rest.

## Pictures

[Open iPhone Duo](duo-open.png), [folded](duo-folded.png), [small iPhone](small-iphone.png) and
[Android phone](android-phone.png), each with the keyboard up: before (at rest and read further up), after (the same two),
and after in dark.

These are the app's web export in Chrome on the stand-in runner, with a gray box for the keyboard and a stand-in workspace
name. They show the layout and the scrim. They don't show iOS's Liquid Glass or its scroll edge effect, and they aren't
an Android device: there is no Simulator or Android SDK on the machine that made them.

Readable lines of conversation, measured in each picture's own pixels: a line counts if it has at least 2.5 to 1 contrast
between its letters and what is round them, and no head label, button or message box lies on it. So a line under a heavy
part of a scrim doesn't count, and neither does one behind a label.

| | Before, at rest | After, at rest | Before, further up | After, further up |
| --- | --- | --- | --- | --- |
| Open iPhone Duo (951×669) | 5 | 6 | 5 | 6 |
| Folded (466×678) | 6 | 7 | 7 | 7 |
| Small iPhone (375×667) | 6 | 7 | 5 | 7 |
| Android phone (411×914) | 10 | 12 | 12 | 13 |

The gain in readable lines is one or two, and none on the folded Duo read further up. On top of that, more words are seen
passing behind the head and round the box, which the count leaves out. The stand-in's messages are white on teal, which
loses contrast under a scrim sooner than plain text on the page does.

The scrim is one gradient. Under the box it goes from nothing to 0.45 of the page's color. Under the head it reaches about
0.6, and 0.85 only where there is a status bar to read.

## Still to see on devices

- `modules/fc-device/ios/ScrollEdge.swift` has not been compiled or run. In particular, iOS's scroll edge effect over an
  inverted list (a scroll view drawn upside down) is reported to misbehave; the view asks which way up the list is and
  names the edge to match, which only a device or a Simulator can confirm.
- A tap on the status bar, the swipe that puts the keyboard away, and the scroll bar's ends, on an iPhone.
- Android: the keyboard's insets (the chat now pads for the keyboard there too), and the scrim's gradient.
- iOS before 26: the gradient takes `#f2f2f7` or black for the page, as a gradient can't use a system color by name.

If iOS 26's edge effect turns out to do nothing over the inverted list, the head has no backdrop there, and the scrim
would have to be drawn there too.

An iPhone build from before this one has no `ScrollEdge` and draws the scrim, as iOS before 26 does.

## Left as it was

A ticket's conversation keeps its fade (`faded.tsx`): its page has its own title and tabs over it, and the ticket said
other pages keep their bars.
