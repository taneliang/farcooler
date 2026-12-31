# ov-2256: a tab change never shifts a column's layout

**Nothing here has run on a Mac, a Simulator or an iPhone Duo.** This was done on Linux with no Mac reachable, so the
flash was not reproduced frame by frame, and there are no new frames. The cause is read from the source of the app and
of `react-native-screens` 4.31.0. The test shows what the shell does with a bad report, not that iOS sends one.

## Cause

- `tabs.tsx` makes `Free` anew each time a tab comes on show (`InFront`).
- A new `SafeAreaView` has no insets until the native view gives it some (`RNSSafeAreaViewShadowNode.cpp`,
  `RNSSafeAreaViewComponentView.mm`). Its first layout is the whole tab.
- `shell.tsx` used that layout until the next one came.

The recording is of a build from before ov-2243, where the chat was a column placed by this room's width and height, so
it grew for a frame. On `main` the chat takes the window's insets and the columns are flex boxes. The room still sets
where the list ends (its left edge, half its width in a narrow window, the split of a partly folded display). With the
system's column on the **left**, a bad report said the columns start at 0, not 84, and the list was 84 points narrower
until the next one. With it on the right, on an open Duo, a bad report changes nothing that `main` draws.

## What changed

The shell never uses a room that reaches past the window's own insets (iOS only: Android's tab has left them before it
measures). There is no delay and no fade: the last good room stays, or before there is one, the reckoned room.

`test/shell-room.test.mjs` feeds the shell the whole window, then the right room, and sees one layout. Two of its four
tests fail without the change.

## Not covered

A report with the window's insets but not yet the tab bar's would pass. It could matter where the bar is not inside the
window's insets (an iPad's top bar). Nothing read here says iOS sends one.

## To check on a Simulator

Record the open Duo and go between all four tabs, with nothing open and with a ticket open, with the system's column at
each side, and partly folded. Step through the frames. Also the first showing of each tab, whose pages' own safe areas
are new then: the library applies their insets at once (`unstable_Immediate`), so no frame should show without them.
