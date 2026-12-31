# ov-2274: Apple's own split view for the columns, a trial

**For the Mac: keep our own columns, and add edges that drag to them.** Apple's split view ran on a Mac with our real screens in
all four columns. It dragged, hid and remembered its columns well. But in a narrow window it hides the list and leaves no way
back to it, once its own bar is hidden. It chose how many columns to show against our design at three of the four widths tried. And the
keys between columns, which we hoped to get free, didn't come. What it does save is small enough to write ourselves: about one
review.

The iPhone Duo, iPad and iPhone have no answer yet. ov-2285 fills that in, and nothing here waits for it.

## The run

Native run 52937007539, Dec 31, at 3ed503db4. Its Mac job built the app in 23.5 minutes and walked it in under 4. The pictures
and numbers below are from its `mac` artifact.

- **The Mac job is red for one reason, which is a finding:** with one bar, UIKit put the chat away itself at 520 wide, and
  the walk needs it open there. Every one of the 25 steps was taken in both walks, but for the chat's edge.
- **The iOS job gave nothing.** It built the app, and GitHub lost the Mac during the walk, 69 minutes in. No picture and no log
  were saved. Why the Mac was lost isn't known. The jobs are now made so that this can't cost everything (below).
- **That app was in the iPad's idiom, drawn at 77%.** Main has the Mac's idiom since ov-2280. Dragging, hiding and
  narrowing are the split view's own and I expect them to be the same, but the look and the bars may differ, and that wasn't seen.
  Window widths below are the Mac's points. In the walk's own tables the app's are 1.3 times as many.

![Four columns with one bar, after dragging the sidebar and the list wider](shots/mac-one-bar.png)

## ov-2216's reasons, by what happened on the Mac

| Reason in ov-2216 | What happened | Holds on the Mac? |
|---|---|---|
| A second navigation bar over ours | Yes, an empty one over every column, about 42 points high. Our 28 lines of Swift hide it cleanly, and it stayed hidden through every resize. **But the system's sidebar button is in that bar, and goes with it** | Yes. Hiding it costs us a button |
| Collapses without saying which page shows | Worse: it never collapsed. At 520 wide it hid the sidebar, list and chat, and still called itself expanded (`collapsed: false`), so no collapse event came. The ticket stayed on show. **With one bar no button leads to the list.** Control-Command-S may, but wasn't tried there | Yes |
| The same, for the chat | At 520 with both bars, our model said the chat was open while UIKit showed none. With one bar UIKit told us it had hidden it. The same step, two outcomes | Yes |
| Marked experimental | It built with Xcode 27.1 and didn't crash. It needs a build flag, and react-native-screens compiled from source | Yes, but it cost nothing here |
| Wraps every phone | Not a Mac question | ov-2285 |
| Nothing on Android | Still true, so our own columns stay in the app whatever we choose | Yes |

![520 wide: both bars, with the system's button, and one bar, with no way to the list](shots/mac-520.png)

![Both bars: an empty bar over each column, with the sidebar button in the first](shots/mac-both-bars.png)

## What comes free

| What | Seen |
|---|---|
| Edges that drag | Yes. The sidebar's and the list's each moved exactly as far as the mouse: 60 and 80 points. The other columns gave way. The chat's edge wasn't tried (see below) |
| Widths remembered | Yes. The app opened again with the widths dragged before it was closed, and they came back after each narrowing |
| Hiding the sidebar | Yes. Control-Command-S hides and shows it, and the list and ticket take the room |
| Room shared out as the window narrows | Yes. At 1280 with the chat, the chat and the ticket went down to their least widths and the list gave some. At 900 without it, the ticket was at its least again. Nothing was hidden for it, and the sidebar kept nearly all the width it was dragged to |
| State kept | Yes. No column's content was made twice, in 25 steps, and the ticket stayed open throughout |
| Keys between columns | **No.** Tab went into the sidebar, then to the search field. Right arrow did nothing. In Landings, Tab stopped at a sidebar row, and Down and Return then did nothing |
| The sidebar's look | Not much: a plain, lighter gray, with no blur seen. It was the iPad's idiom, so this isn't the last word |

The keys no longer count for it anyway: ov-2262 has since put list keys and shortcuts of our own on main.

![Landings after Tab, Down and Return: the ring is on a sidebar row, and nothing opened](shots/mac-keys.png)

## What looked wrong

Of the split view:

- **How many columns show isn't docs/mac-app.md's.** At 1280 it kept all four, with the ticket at 340 points and its title cut
  off. The design has the chat over the work there. At 900 it kept three, where the design slides the sidebar over two. The library
  has settings for this (`preferredDisplayMode`), so it can be fixed, but then the widths are ours to decide anyway.
- **At 520 there is no list and no way to it**, as above. The design asks for one column with a way back.
- **The list's view reaches under the sidebar, and the ticket's under the chat.** So a column's own width isn't what is seen of
  it: "list 702" in the walk's table is 416 on show. Anything of ours that lays out by width has to take the safe area off.

![1280 wide with the chat: four columns, and the ticket's title cut off](shots/mac-1280.png)

Of our own screens, in it:

- On the Board at launch, the "Needs you" heading lies over its rows. That is the fault ov-2288 found in our own columns.
- With a ticket opened, an empty gap stood between the Board's search field and its tabs until the field had the focus. I don't
  know whose fault that is.
- A line of the chat shows at the very foot of the list in some pictures (900 wide, and Landings).
- "Nothing opened" was on white beside a gray list. That is the trial's own code.

![The Board at launch, with a heading over its rows, and the empty column in white](shots/mac-heads.png)

**Not shown:** whether the chat's edge drags. The ticket's view runs under the chat to the window's edge, so the walk found no edge
there to take. Nor what happens at 520 with no ticket open, nor half-way between 520 and 900.

## The recommendation, and its size

**Our own columns on the Mac, with draggable edges.** The rule written before the run said not to use the split view if what shows after
folding differs from the model, and it does. All of that is at the narrow end, and could be worked around. But each
workaround takes back what made it worth having: we'd draw the sidebar button, choose the columns for each width, and find our own way back.

| | Our own columns | The split view |
|---|---|---|
| Still to write for the Mac | Dragging two or three edges, with least and most widths, and keeping them. Hiding the sidebar | The window on `Split.Host`, hiding its bar, a sidebar button, how many columns at each width, and one column with a way back below about 760 |
| Size, by judgment | About 150 lines, one review | About 300 lines and 30 of Swift, two or three reviews |
| Also on | iPad, and Android if wanted | iPad perhaps |
| What it adds to the builds | Nothing | A flag, and react-native-screens compiled for every iOS build |
| Code it lets us delete | | Next to none: Android, the web and the Duo need `columns.tsx` (122 lines) and `shell.tsx` (102) |

For ov-2273: go on with our own columns. Copy what felt right here: the edge follows the mouse, and the widths last across a
restart and a narrower window.

**It was close, and the owner may reasonably choose the other.** Above 760 points wide it worked, and nobody had to write
the dragging. After January 6 it would be worth another look if Apple's own feel matters more than one set of columns for every device, or if the
library learns to hide its bar and report what it hides. A native view of our own over `UISplitViewController` would solve the
bar, but not the narrow window, so I wouldn't write one.

## What the Duo, iPad and iPhone still have to show

One run for each device, the open Duo first. Each needs a GitHub login, and queues for the repository's one background Mac:

```
gh workflow run native.yml --ref ov-2274-split-view-trial -f split_view=duo
gh workflow run native.yml --ref ov-2274-split-view-trial -f split_view=ipad-13
gh workflow run native.yml --ref ov-2274-split-view-trial -f split_view=phone
```

Once this is on main, use `--ref main`. The pictures and logs are then in two artifacts for each run:

```
gh run download RUN -n split-duo-one-bar -n split-duo-both-bars
```

| Question | Duo, opened and folded | 13-inch iPad, turned | iPhone |
|---|---|---|---|
| Does folding keep the ticket, and does the column on show match the model? | "the ticket, folded or turned", then "opened or turned back" | The same steps | The same |
| Does the system's Back go from ticket to list? | "a swipe back". "our own Back" follows if it did nothing | The same | The same |
| Are we told of a fold? | `heard` in the `.json`: "and no event said so" if not | The same | The same |
| Is the chat kept, with the words typed in it? | "the chat, folded or turned", and the `typed` lines | The same | The same |
| Is a phone's one page wrapped, and with a second bar? | | | The first picture with both bars |
| Do columns drag and hide by touch? | "the list's edge dragged", "a swipe from the leading edge" | The same | |
| Does a column end at the fold? | `fold`, beside the widths. Half folded isn't tried | | |

A red walk can still hold an answer: if it says the chat isn't open, look in that step's `heard` for "the inspector was hidden".

### How the jobs are made now

- **Two jobs, each stopping itself inside 45 minutes:** one builds the app and packs it, and one walks the one device named, on a fresh Mac.
  Every step has a limit of its own, and together they are 44 minutes, so the uploads always have their time.
- **What was seen is saved in parts.** The walk with one bar comes first, being the one we would ship. Its pictures and log are uploaded before the
  walk with both bars begins, and also when it hangs. Uploads happen on the same Mac, so if GitHub loses that Mac, the walk it was
  at is still lost, except for what it had printed.
- **Each step is printed as it starts, with its limit**, and what the columns said is printed as it ends.
- A walk that fails can be run again without the build, by re-running that job, for three days.
- `-f split_view=mac` is the Mac's walk again, now in the Mac's idiom.

## With the switch off

The trial is behind `-fcSplit` in a test build. A normal web bundle holds none of it, and its native part isn't in the iPhone app's
fingerprint. Four files of the app differ: the window is `Shell` unless a test build says otherwise, the columns and tabs
take an option that only the trial sets, and the Board's rows have a name for tests.

## Checks here

No Mac or iOS build was run for this change. That is what ov-2285's runs are for.

On this branch as rebased on c38a1a70c, main of Dec 31. That brought ov-2255: the conversation now runs behind the chat's head and
message box. The trial draws a chat head of its own, so there the conversation stops under it, as before.

- **Run again on c38a1a70c:** the types check. Of 781 native tests 751 pass, 11 are skipped and 19 fail, all in `sign.test.mjs` and `sign-proof.test.mjs`,
  where this machine refuses `bwrap` its namespaces. Seven of the skipped need a Swift compiler, which wasn't here this time: the
  UI test's Swift and its tests are the same as in the run below. `nav-walk.mjs` (1,067 actions), `duo-shots.mjs`, `slide-walk.mjs` and
  the trial's own `split-walk.mjs` pass. A normal web build holds nothing of the trial. No pictures were compared with main's, and
  `shell-shots.mjs` wasn't run again. The workflow checks end as below.

Before that, on ea299aec1:

- **The native tests:** 778, of which 755 pass, 4 are skipped and 19 fail, all in `sign.test.mjs` and `sign-proof.test.mjs`, where this machine refuses
  `bwrap` its namespaces. The UI test was compiled with Swift 6.2.3 and run on stand-ins for XCTest and the split view, on all three devices. New: a
  walk whose fourth picture never comes keeps the three before it, its log and its numbers, and says which step hung; and the
  limits of both jobs' steps are read from the workflow and must add up to less than 45.
- **The workflow checks** pass: actionlint, the Mac budget (still one background Mac), the wire lint and the runner's retry. One test of
  `landing-policy-test.py` fails in this checkout, which has packages installed, and passes in a clean one.
- **With the switch off, against ea299aec1's own web build:** `nav-walk.mjs` passes with 1,067 actions on both, and `duo-shots.mjs` passes. Of the pictures both
  took, those that differ do so in small places; the ones I opened were a clock, an age or a press fading. Four of a message being sent also differed, taken on a busy machine; taken
  again, all 48 of those were the same to the byte. `shell-shots.mjs` fails 17 times here (a failed Stop, the
  conversation, and iPhone Duo's column). Main fails the same 17, and in one run three more that timed out, so this branch didn't cause them. They need a ticket.
- The trial itself in Chrome (`split-walk.mjs`) and the chat's slide (`slide-walk.mjs`, on a test build with the switch off) pass.
