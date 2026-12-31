# ov-2282: the chat's button to the lists is the system's own

The grey pill that said "Needs you" is now a button with a symbol, as a top bar's are. On iPhone, iPad and Mac it is
SwiftUI's own, in the system's glass from iOS 26 (`screens/head-button.ios.tsx`), which answers a finger as the message box
does. It is 44 by 44 (32 on a Mac). While something waits it shows Needs you's tray in orange with the count beside it. With
nothing waiting it shows the symbol of the list last open, in the text's color. To VoiceOver it says what it said before
("28 need you", "Board"). It goes where it went. Android's button is as it was.

The head's line: the title, the count and the button are on one center line, the workspace's name is set down under 1 point
to the title's baseline, and with the two stacked (a small iPhone, or large text) the button is level with the title. The
stacked plate now sits at the head's foot, clear of the grabber, and that head is 8 points taller.

## Pictures

Before and after, light and dark, with items waiting and none, and at large text:
[small iPhone](small-iphone.png), [iPhone](iphone.png), [Duo folded](duo-folded.png), [Duo open](duo-open.png),
[Duo on its side](duo-side.png), [iPad](ipad.png) and [a Mac-sized window](mac-window.png).

**These are the app's web export in Chrome, not a device.** There is no Mac or Simulator here. So:

- The button in them is the app's drawn stand-in (`head-button-drawn.tsx`), not SwiftUI's. They show no glass and no
  response to touch.
- The Mac-sized picture has a phone's type and a 44 button, not the Mac's 13 and 32.
- Large text is every size drawn at 1.3, the most the head's words grow (`src/large.py`).
- The workspace's name is a stand-in.

`src/shots.mjs` makes them again.

## Still to see on devices

- **The button's size.** SwiftUI has no setting for a top bar's height, so the label is given 44 less what I took the
  system's button to add round it (7 over and under, 12 at each side). If that is wrong for the glass style, the button is
  a few points off 44. `PAD` in `head-button.ios.tsx` is the one place to change.
- **Before iOS 26 and macOS 26**, that a tap anywhere on the plate presses the button, its corners and sides too. The
  plain button's label is the whole 44 by 44 (32 on a Mac) with a rectangle for its shape.
- The glass's response to a finger, and that a drag down which starts on the button still puts the chat away without
  pressing it.
- VoiceOver on the SwiftUI button, and the UI tests that find it by `to-work`.
