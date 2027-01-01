# ov-2335: a ticket stays at the note being read when its width changes

**Fixed in the code and measured in Chrome. Not yet run on a Mac or an iPhone Duo.** Agents have no GitHub login that works, so those runs are
the manager's to start, from this commit:

```
gh workflow run native.yml --ref ov-2335-keep-place -f mac=true
gh workflow run native.yml --ref ov-2335-keep-place -f split_view=duo
```

## The cause

**A press of the tab already on show sent the open ticket to its newest note, and it then had no place to come back to.**

On iOS the system doesn't take a list in a split view to its top, so the app does (`ListTop`). That was told to everything in the tab. With two columns that
is the ticket beside the list too, though `docs/app-navigation.md` says "The list goes to its top. The item stays". The ticket stayed open, at its newest
note, and each width after that kept it there.

| | First note, before | 700 wide | 1280 | 600 |
|---|---|---|---|---|
| The Mac, run 53136250492 | 37 | 55 | 52 | 55 |
| Chrome, after one such press, before the fix | 48 | 59 | 56 | 59 |
| Chrome, after one such press, now | 48 | 48 | 48 | 48 |

The Mac's numbers fit a ticket at its newest note: which note is first there depends only on how many fit.

**What is not proven: that the Mac got such a press.** The walk presses no tab. The likely sender is the system: react-native-screens reports it as a person's press
whenever UIKit asks to choose the tab that is already chosen, and UIKit may do that as the window changes shape. Three things point there:

- Run 53108116404, at 7384812d0, kept the place. Nothing between it and 4e96725fa changes the list or how a place is kept, so it is something that happens in some runs.
- Without the press Chrome keeps the place at every width, also with the processor slowed 6, 20 and 40 times.
- I found no other way in the code to lose the place for good while the ticket stays open.

The next Mac run says which it was. The app now logs each such press, and the walk prints
`columns: <step>, the system pressed the tab on show again: 1`. If a note is lost with no such line, the cause is another one.

## What changed

| | |
|---|---|
| `src/wiring/columns.tsx` | What is opened beside a list no longer hears of its tab's press. The list still goes to its top |
| `src/screens/kept-list.tsx` | A list that is made again is out of sight until it is at its place, for 0.6 s at most |
| `scripts/mac-columns.mjs` | Measures more, below, and the first note must be the same one. It allowed one note either way |

The second is for "no visible jump". Crossing 760 points makes the ticket's page again. In Chrome it was drawn at its newest notes for about 100 ms and then jumped. Now
nothing is drawn in its place for 16 to 30 ms, and then the right note.

## What is measured

| The first note, before and after | Chrome | The Mac's run | The Duo's run |
|---|---|---|---|
| 700, 1280 and 600 wide | 48, 48. At 700 tall, as a browser's window has two columns from 744 tall | Checked | |
| 760 wide, two columns | 48, 48 | Checked, new | |
| The sidebar hidden and back | The list hidden and back: 48, 48. Chrome has no sidebar | Checked, new | |
| The list dragged | The window dragged by 1 and by 7 points a step, which the ticket can't tell apart: 48, 48 | Checked, new: 60 wider, 60 narrower | Not measured |
| Folded and opened | At all its sizes, within one note | | Checked already, within one note |

- **The Duo was not run here.** Its walk has read the ticket folded and opened since ov-2285. It has no step that reads a ticket as the list is dragged:
  ov-2285 never found a point where the Duo's divider drags.
- The Mac's walk starts from a note with a line or more in view. One with only its last points there gives way to the next as its words wrap anew, which is no fault.

## Still open

If the system does send that press, **the list itself still goes to its top** when the window is resized: the app can't tell it from a person's. The new line in the log says
whether that is worth a ticket.

## Checks here

- `nav-walk.mjs`: 1266 actions on the stand-in for the system's split view at every size, and 357 on our own columns (the two walks this touches). Its walk of a long ticket now presses the same tab and looks at
  every frame of a fold. On the code as it was it fails at 7 of 11 sizes.
- `tab-frame`, `mac`, `mac-hands`, `split-view` (one skipped here), `kept-list`, `kept-list-page`, `page-place`, `mac-place`, `system-bars`, `system-split`, `navigation` and `test-build` tests pass, and so does the types check.
  The rest of the native tests were not run.
- No Swift changed, so this needs no new native build.
