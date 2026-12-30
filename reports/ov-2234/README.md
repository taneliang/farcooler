# ov-2234: the second set of real iPhone Duo pictures

**Nothing here has run on a Mac, a Simulator or an iPhone Duo.** `TitleEdge.swift` can't be compiled without UIKit, so
it is only parsed. It needs a new iPhone build. This starts from ov-2233.

The pictures are of run 52693488824, at f4e3425aa. The causes marked "inferred" are what fits the pictures; no device
has shown them.

| Fault | Why | What changed |
|---|---|---|
| Folded, the badge 28 is on Home | Inferred: iOS keeps a badge at its index as a tab is added before it, until the badge changes | The badge is taken off as the window or the tabs change, and said again 0.7 s later |
| "Orchestrator" under the clock, the message box 250 points up | Inferred: a size said while the display was changing was kept, and the empty column's bar was made at it. Nothing typed in that run, so no keyboard | What measures the bars is there only in the tab in front, and is made anew once the window is at rest; so is the empty column's header (`src/wiring/settled.ts`) |
| (A keyboard that goes with nothing said) | Not seen. React Native keeps its room until iOS says the keyboard is leaving | With nothing focused, the pane keeps no room: looked at as the window changes and again at rest, on coming back or a tab change, and after the box loses focus (`keyboard-closed.ts`) |
| One title centred, one leading | iOS leads the second column's and centres the first's | Both columns' pages ask UIKit for its `browser` style, whose title leads |
| The search field narrower than the tabs | iOS gives a column the whole window's edges: the list's bar kept clear of the system's column across the display | A column's bar keeps clear only of a side it reaches |
| "Needs you still has a question" | A review has no answer on its line or card | A test build takes `-fcQuiet needs` at launch, and the test answers nothing |
| Files that say upright show a side view | A turn the Simulator takes late, after the pose was found | The pose is looked at again around each picture, and taken again; a hold is given 8 s, not 4 |

## Choices

- **Both titles leading, not both centred.** iOS already leads the second column's on the open display, and has no way
  in this SDK to be told to centre it (`titleAlignment` is iOS 27.2's).
- **The badge is gone for 0.7 s** as the display folds, opens or turns. A badge is redrawn only when its value changes.
- **The test starts with Needs you empty**, rather than tapping 28 questions, one of which can't be answered there.

## Look at first in the next pictures

- Open upright and on its side: whether the list's title leads. UIKit's docs don't promise it of an iPhone.
- The search field on its side. It was not reproduced anywhere off a device.
- Home, open upright, after `open-side`: the title and the message box.

## Checks

- `test/duo-bars.test.mjs` (new): the app's frame in Chrome at the Duo's sizes, under a stand-in for what the pictures
  showed of iOS. On main it fails with the message box 280 points up and the badge on the Board's tab. The stand-in's
  late size and stuck badge are a model of iOS, not iOS. It also runs a fold undone before anything is at rest, a box
  that loses focus after a fold, and a keyboard closing with a tab change.
- `test/ios-frame.test.mjs` with Linux's Swift: the picture test on its stand-ins, with a turn taken late.
