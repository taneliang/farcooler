# ov-2109: sheets, menus, segments and alerts are the system's own

The rule is the owner's, of Dec 24: "I actually just want it to look native on all the platforms". The parts are the ones
[ov-2088's table](../ov-2088/README.md) chose. This is the half of ov-2091 that was split off.

**In short**

- **iPhone, iPad and Android draw their own sheets, menus and alerts.** The three hand-drawn dialogs (two on a ticket's page, one on Landings) are gone.
- **Nothing typed is lost.** Closing a sheet, turning the device, or a notification that opens another tab all leave the words as they were, until they are sent.
- **Each part has a stand-in.** If a system part fails to draw, the app draws ov-2088's fallback and the failure goes in the report to the owner's runner.
- **The web client looks as it did.** It already had its own menus and dialogs. It shares these screens, so its Rename and repair questions now keep typed words too.

**None of this has run on a phone, a Simulator or an emulator.** This computer has none. The iOS and Android JavaScript was bundled, each part was
checked in code for what it asks of the system, and the app's frame was run in Chrome, where a drawn sheet stands in for the system's.
[What only a device can show](#what-only-a-device-can-show) lists what that leaves open.

## What each device is asked for

| | iPhone and iPad | Android | If it fails |
|---|---|---|---|
| **Sheet:** Rename, a repair that needs a reason | The stack's form sheet, as tall as what it holds, with a grabber | The same, as Material's bottom sheet | React Native's `Modal` |
| **Menu:** attach, workspace, the agent to start | SwiftUI's `Menu` | Material's dropdown | A sheet of choices |
| **Menu:** a ticket's ⋯ | The header's own menu | Material's dropdown, under a button in the header | A sheet of choices on Android; the iOS header is the system's |
| **Menu:** a landing's ⋯ | A system sheet of choices | Material's dropdown | A sheet of choices |
| **Segments:** a ticket's tabs, the Board's | SwiftUI's segmented `Picker` | Material's segmented buttons | Drawn by hand |
| **Alert:** Close Terminal, a repair that needs no reason, a runner's link | UIKit's alert | Material's alert dialog | React Native's `Alert` |
| **Switch** | None | None | |

**The app has no switches**, so there was nothing to change. A test fails if someone draws one by hand.

## Choices the ticket left open

- **A landing's ⋯ is a sheet on iOS, not a menu.** Its repairs are asked of the runner as it opens, and SwiftUI never says that a menu opened.
- **Four tabs on an Android phone are still drawn by hand.** Material keeps room for a check in each segment, so "Terminal" would be cut. The app estimates the width and uses the
  system's where every name fits: on tablets, and on iPhones.
- **The agent to start is now a menu, not a row of buttons.** iOS's segments can't be turned off one by one, and an agent that isn't installed must be.
- **What needs words is a sheet, and what needs a yes is an alert.** Rename was a dialog before.
- **A sheet is a page of its own over the one it came from.** The page under it still counts as showing, so its terminal stays attached and what arrives is still read.
- **Rename has no ✕.** Cancel, the grabber, Back and a press outside close it.
- **`Modal` is still imported, in one file.** It is ov-2088's fallback, for the orchestrator's pane, which is on no page and so can't open a system sheet.
- **A repair's way out still says "Don't do it".** One of the repairs is itself called "Cancel Landing". The new word "Cancel" closes the sheet of choices only.

## What was checked, and how

| Check | Result |
|---|---|
| `test/system-sheets.test.mjs`: the part each system is asked for, its stand-in, and a name on every control | Passes |
| The same file: a menu's button has its margins and its place in the row on the system's host, and its size and padding inside it (Attach, and the workspace's name in the orchestrator's head and on the Board) | Passes |
| Those places laid out once with React Native's own layout code (Yoga), the host taken as its button's size: Attach stays level with Send beside a message box 120 tall, and the name is centered at the right of a 340-wide head | As before the menus changed |
| `test/tab-frame.test.mjs`: a name typed in Rename, then another tab, a turn and back, and the sheet closed and opened again, on both systems' rules | Passes: the name is there each time |
| The same two files: a sheet closed by its route, as a swipe, Back or a press outside closes it, counting each sheet drawn on the way | Passes: it isn't drawn again. Before the fix it came back for a moment, and both tests fail on that code |
| `scripts/shell-shots.mjs`: the same for a repair's reason, closed and asked again; every page and size, light and dark | Passes in iOS's look and Android's |
| The rest of the app's tests, and its types | Pass |
| The iOS and Android JavaScript | Both bundle |
| `scripts/pane-shots.mjs`, on a real runner: the question a runner's link asks | Passes. The script pressed Attach where it meant Send, since ov-2112; fixed here |
| The web client: types, its dialogs' pictures, its Landings and ticket walks | Pass, with the pictures unchanged. Its other stories passed before a last change to the ticket kit alone |
| The landing words in the core | Pass |
| The apps themselves, by Xcode and Gradle | Not built here |

## What only a device can show

1. **Every part's look:** the glass and corners of iOS's sheet, menus and segments, and Material's colors with a wallpaper's palette.
2. **A sheet's height:** that it fits what it holds, scrolls with the largest text, and rises with the keyboard. Look at Rename, and at a repair's reason on a phone on its side.
3. **A sheet and the tabs:** Rename open as a notification opens another tab, and back. The sheet should leave and return without a flash. Swiped down, it should go once and stay gone.
4. **From one sheet to the next:** a landing's ⋯ on iOS, then a repair. The sheet should change what it holds, or give way to the alert.
5. **Menus on iOS:** that the button in the page has the right size and place, and opens on the first tap. The app draws that button inside SwiftUI's.
   On Android, look too at a workspace with a very long name beside "Orchestrator": by the library's code Compose measures the button with no limit on its
   width, so the name may run past the edge there instead of wrapping.
6. **An alert left open on iOS** as a notification opens another tab stays over that tab until it is answered. React Native can't take one away. Android's goes with its page.
7. **Segments:** that no name is cut on the narrowest phone each system uses them on.
8. **VoiceOver and TalkBack:** each menu button's name read once, the chosen entry said as chosen, and the tabs' names with their counts.
