# ov-2274: Apple's own split view for the columns, a trial

**Not decided yet: the trial is built, and no Mac has run it.** There is no Mac or Swift compiler here, and agents hold
no GitHub login. The Swift has only been read. So none of ov-2216's reasons is answered by what happened yet, there is no
picture of UIKit, and the recommendation below is a lean, not a result.

**The manager has to start one run.** Push this branch, then:

```
gh workflow run native.yml --ref ov-2274-split-view-trial -f split_view=true
```

It is two Mac jobs, one after the other, on the one background Mac: the Mac app, then iPhone Duo, a 13-inch iPad and an
iPhone. The jobs stop themselves at 100 and 120 minutes. It leaves two artifacts, `mac` and `split-ios`. Each has a picture of
every step and `split.md`, a table of what the columns and UIKit said after it. The tables are on the run's summary page too.

**If it hasn't run by Jan 1, ov-2273 goes on with our own columns.** Nothing in it waits for this.

| Acceptance item | State |
|---|---|
| Four columns on `Split.Host` with our real screens, behind a test switch, on Mac, iPad and the open Duo | Written, and drawn in Chrome on a stand-in for `Split.Host`. **Never compiled for a Mac or an iPhone** |
| Each of ov-2216's reasons answered by what happened, with pictures | **Not done.** The run does it (below) |
| What it gives for free, as seen | **Not done.** Each is a step of the run |
| Android and the web keep our columns; how much code is for one platform | Kept, and checked. The size is below |
| One recommendation, with the size of the change | A lean, and the rule that turns the run into an answer |
| A small native view of ours, weighed | Below, from the library's source |

## The trial

`-fcSplit both` or `-fcSplit one` on a test build puts the window on `Split.Host` (`src/test-setup/Split.tsx`). The real app
has none of it: its web bundle doesn't, and the trial's native part is not in the iPhone app's fingerprint.

| Column | Holds |
|---|---|
| Primary | A plain stand-in for the sidebar, which isn't built |
| Supplementary | The list, as the app draws it |
| Secondary | What is opened from it |
| Inspector | The chat |

`both` leaves the library's bar over ours. `one` hides it with a 28-line native view, since the library has no setting for it.

![Four columns, in Chrome on a stand-in, not UIKit](shots/four.png)
![Folded on a ticket, the same; the word Back at the top is the stand-in's](shots/folded-item.png)

## What the run answers

| Question | Look at |
|---|---|
| A second bar over ours | The `Bars` column and pictures, `both` against `one` |
| Knowing which page shows after folding | After "folded", the model and the column on show agree. `heard` in `split.json`, or a `split-said` line on iOS, says "and no event said so" where UIKit folded without telling us |
| Phones | The iPhone's table: it wraps the phone's one page too |
| State kept when it collapses | `Made again` is "no", and the pictures still have the ticket and the typed "half" (iOS) |
| Widths, and dragging an edge | The `Columns` widths after each "edge" step |
| Hiding | Control-Command-S, and "the chat closed" |
| Swipes | "a swipe from the leading edge", and back |
| Keyboard focus between columns | `Focus`, after Tab and the arrows on the Mac |
| The sidebar's look | The pictures at 1920 |
| The fold | On the Duo, `fold` beside the widths: whether a column ends there |

## The lean, and what would change it

**Use it on Mac and iPad, and keep our own columns on the Duo.** Dragging, hiding and the sidebar's look are what we would
otherwise write for the Mac. On the Duo our columns part at the fold, and the library has no way to be told where that is.

- **Not at all**, if any of these happens on the Mac or iPad: the second bar can't be hidden cleanly, a column is made
  again, or what shows after folding differs from the model. An app that crashes or doesn't build says the same.
- **The Duo too**, only if a column ends at the fold by itself, open and half folded, and folding keeps the ticket.

## The size of it

**It removes little of our own code.** Android, the web and the Duo need `columns.tsx` (114 lines), `shell.tsx` (97) and
the sizes in glacier-core, so all of that stays. The owner's best case, our column code gone on Apple's devices, would still leave it in the
repository. What we would save is the code not yet written: dragging, hiding, and focus between columns.

| | Lines, about |
|---|---|
| Only for Apple: the window on `Split.Host` | 110 of the trial's 237; the rest measures, or is a sidebar and chat head we need either way |
| Only for Apple: handing what is opened to its column | 20, in `columns.tsx` |
| Only for Apple: hiding the second bar | 30 of Swift, and its pod |
| Goes, if the Duo moves too | 13 in `ColumnInsets.swift`, and 8 in `TitleEdge.swift` |

Also: the split view is left out of react-native-screens unless it is built with `RNS_GAMMA_ENABLED=1`. Expo's ready-made copy never
has it, so every iOS build would compile that library. The run's `xcodebuild.log` files have what that costs. I'd call it two
reviews: the window, then the sidebar and keys. That is a judgment, not a measurement.

## A native view of our own, instead

| | The library's | Ours over `UISplitViewController` |
|---|---|---|
| Size | Theirs to keep, about 2,000 lines of Objective-C++ | A few hundred lines of Swift, a guess |
| The second bar | Hidden by a workaround | Never made |
| Which column shows | Only that each came or went, and that it folded | UIKit's own callbacks, passed on as we need them |
| The build | Flag, and compiled from source | Neither |
| The risk | "Might change without notice", in its own words | Keeping React Native's layout in step with columns that move, which is most of what theirs does |

**Not now.** It is worth it only if the run shows that columns are right and the bar or the folding is what fails. It couldn't be
ready and tried by January 6.

## Checks here

- The trial in Chrome (`scripts/split-walk.mjs`): folded on a ticket it shows the ticket, Back leads to the list where it
  was, the typed words stay, and each column is made once. The stand-in follows the library's source, so this checks our code and not UIKit.
- The app's own columns are as they were: `nav-walk.mjs` and `duo-shots.mjs` in both looks, and `shell-shots.mjs`, all pass.
- The typecheck passes. 684 of the app's tests pass, 10 are skipped, and 19 fail, all in `sign.test.mjs` and
  `sign-proof.test.mjs`: this machine refuses `bwrap` its namespaces.
- The workflow checks pass, and the Mac budget still has one background Mac. One test in `landing-policy-test.py` fails in
  a checkout with packages installed, as this one, and passes on the base in a clean one.
