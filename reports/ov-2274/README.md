# ov-2274: Apple's own split view for the columns, a trial

**Not decided yet: the trial is written, and no result from a Mac is in.** There is no Mac here, and agents hold
no GitHub login. The iOS walk has been compiled and run on stand-ins for XCTest and the split view. The trial's native view
and the Mac's window tool have only been read. So none of ov-2216's reasons is answered by what happened yet, there is no
picture of UIKit, and the recommendation below is a lean, not a result.

**The run has been started, and has no result yet.** On Dec 30 at about 10:45 pm PST the manager's script pushed this branch as
`mac-try/ov-2274`, at 3efffe907, to run `native.yml` with `split_view`. It deletes that branch when the run is over, and fetches
the artifacts. Only this file has changed since that commit, so what it shows holds for this branch. The last review found no
defect and asked for no code change: the run's result is all that is missing. To start it again, push the branch, then:

```
gh workflow run native.yml --ref ov-2274-split-view-trial -f split_view=true
```

**Don't run an older copy.** 3efffe907 stands on main at 95f908491, and has the fixes for two faults that would have cost the run:

- The Mac app didn't compile before ov-2278, which the branch lacked: Catalyst has neither of the fold's two APIs.
- The trial's own Back used `headerButton`, which ov-2269 took out of the app. It is now in the trial's file.

It is two Mac jobs, one after the other, on the one background Mac: the Mac app, then iPhone Duo, a 13-inch iPad and an
iPhone. The jobs stop themselves at 100 and 120 minutes. Android's walk is skipped, as for the Mac app's own run.
It leaves the artifacts `mac` and `split-ios`, and the Mac app itself in `mac-app`. The first two have a picture of
every step and `split.md`, a table of what the columns and UIKit said after it. The tables are on the run's summary page too.

**A red run can be a run that saw nothing.** It fails when no ticket was opened, when the chat was over the ticket in the
steps that want it closed or gone in the steps that want it open, or when a step had no answer, and says which. If it says
"the chat isn't open", look in that step's `heard` for "the inspector was hidden": then UIKit put the chat away itself, and that
is a finding about UIKit. Anything else that UIKit did never fails it: that is the table.

**Then the ticket has to come back once more**, with the run's number: the table below is filled in from its two artifacts, their
pictures go in `shots/`, and the lean becomes one recommendation.

**If there is no result by Jan 1, this is the answer:** not shown, so not used. ov-2273 goes on with our own columns, on every
device, and nothing in it waits for this. None of ov-2216's reasons is then confirmed or refuted. I'd then leave the trial
unlanded, on its branch, and start it again after January 6.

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

Every walk opens the Board's first ticket by its row's name. These are the steps of each table to look at.

| Question | Mac | Duo, iPad and iPhone |
|---|---|---|
| A second bar over ours | `Bars` and the pictures, `both` against `one` | The same |
| Folding, and which page shows: the model and the column on show agree | "1280 wide" and "520 wide, with the chat", then "1280", "900" and "520 wide" with it closed; after each, "1920 again" | "the ticket, folded or turned", with the ticket open and the chat closed, then "the ticket, opened or turned back"; and "the chat, folded or turned", with the chat open |
| Which ticket is kept | `The model` names it: t-1960 | The same |
| The system's Back, from item to list | Not tried | "a swipe back". If it did nothing with one bar, "our own Back" follows |
| Whether we were told of a fold | `heard` in `split.json`: "and no event said so" where UIKit folded without telling us | The same, in `<size>-split-<bars>.json` |
| Phones | None | The iPhone's table: it wraps the phone's one page too |
| State kept | `Made again` is "no" | The same, and the typed "half" after "the chat, folded or turned" and back: the `typed` lines under each table |
| The chat put away | "the chat closed" and "opened", by the sidebar; "the chat put away", by its own Hide | "the chat put away", on the iPad; "a swipe down on the chat" |
| Widths, and dragging an edge | The lines under the table: where each edge was held, and where it was then. `Columns` has the widths | "the list's edge dragged" |
| Hiding, and swipes | Control-Command-S | "a swipe from the leading edge", and the other way |
| Keyboard focus between columns | `Focus`, after "Tab", "Tab again" and "Right arrow" | Not tried |
| Opening something by the keys alone | "Return, in Landings": `The model` says something is open, or not | Not tried |
| The sidebar's look | The pictures at 1920 | The iPad's |
| The fold | None | On the Duo, `fold` beside the widths. Open flat, no column has to end there (ov-2272) |

Five things to know as you read it:

- **An open chat stays open as the window narrows**, over the ticket, on the Mac and the iPad alike. It goes back to its
  column as the window widens. That is our code's doing, not UIKit's: whether its words last is what the run shows. So each
  walk narrows with the chat open and with it closed, and puts it away by a Hide button in its head.
- **On an iPhone the chat is never over a ticket**, since the way to it is in the list: the walk goes back first. On the open
  Duo it is over one, and folds so.
- **The state on iOS comes from the app's own log**, and not from the screen, where the chat's modal would hide it from the test.
- **What a walk couldn't do is listed under its table**, as "not taken". On the Mac that is an edge that wasn't on show. Half folded isn't tried on the Duo.
- **On the Mac, an edge that stayed is not proof that it can't be dragged.** The mouse goes to the column's right edge as UIKit
  gives it just before, and the step fails if UIKit doesn't say. If the system's handle is some points beside that edge, the
  mouse misses it. So look at the picture before reading "held at 780, then at 780" as a no.

## The lean, and what would change it

**Use it on Mac and iPad, and keep our own columns on the Duo.** Dragging, hiding and the sidebar's look are what we would
otherwise write for the Mac. On a Duo that is partly folded our columns part at the fold,
and the library has no way to be told where that is. Open flat, the list has its own width there too since ov-2272, so the fold no longer
speaks against the split view in that pose.

- **Not at all**, if any of these happens on the Mac or iPad: the second bar can't be hidden cleanly, a column is made
  again, or what shows after folding differs from the model. An app that crashes or doesn't build says the same.
- **The Duo too**, only if folding keeps the ticket, and half folded a column ends at the fold by itself. The run doesn't half fold it, so it can
  rule the Duo out but not in.

## The size of it

**It removes little of our own code.** Android, the web and the Duo need `columns.tsx` (114 lines), `shell.tsx` (99) and
the sizes in glacier-core, so all of that stays. The owner's best case, our column code gone on Apple's devices, would still leave it in the
repository. What we would save is the code not yet written: dragging, hiding, and focus between columns.

| | Lines, about |
|---|---|
| Only for Apple: the window on `Split.Host` | 120 of the trial's 271; the rest measures, or is a sidebar and chat head we need either way |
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
  was, the typed words stay, and each column is made once. An open chat stays open beside a ticket at 1870, 1032 and 466
  wide, and back; the code before this fix fails that at 1032. The stand-in follows the library's source, so this checks our code and not UIKit.
- On the rebased branch, the app's own columns are as they were: `nav-walk.mjs` (1,067 actions against the model) and `duo-shots.mjs`, in both
  looks, and `shell-shots.mjs`, all pass.
- **The iOS walk, compiled with Swift 6.2.3 and run on stand-ins** for XCTest and the split view, as a Duo, an iPad and an iPhone, on the
  branch as last rebased, over ov-2271's chat slide:
  it folds on a ticket with the chat closed, goes back, and then folds with the chat, which on the iPad was beside the ticket. The stand-in's modal hides all else from the
  test. A ticket that doesn't open, and columns that say nothing, each fail it. `test/split-view.test.mjs` has all this. The
  stand-ins are ours, so it says nothing of Xcode or UIKit.
- The Mac's walk on a stand-in for its window: a click that opens nothing fails the run. A column that moves and keeps its
  width is dragged at the edge it has then, and places that are old or still moving fail the step, with no drag.
- The trial's Swift module and the Mac's window tool are still only read, as they need Apple's SDK. The module asks the scene for the keyboard's
  focus: Apple lists the call it had both as a function and as an initializer, and Swift may refuse the first.
- As last rebased, over ov-2271: the typecheck passes, and so do the trial in Chrome, `nav-walk.mjs` (1,067 actions) and `slide-walk.mjs`. The
  other walks above, and the workflow checks below, were run before that rebase and not again. In full: 733 tests, 703 pass, 11 are skipped,
  and 19 fail, all in `sign.test.mjs` and `sign-proof.test.mjs`: this machine refuses `bwrap` its namespaces. The tests that need
  a Swift compiler were skipped in that run, and pass in one of their own.
- The workflow checks pass, and the Mac budget still has one background Mac. One test in `landing-policy-test.py` fails in
  a checkout with packages installed, as this one, and passes on the base in a clean one.
