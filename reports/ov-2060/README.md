# ov-2060: the docked orchestrator on the iOS Simulator

**Not finished: no iOS capture has been looked at.** The first run took 11 of
them before its time ran out, and they are in a GitHub artifact that an agent
can't download. This change makes a run that takes all of them and checks
turning the device. That run needs a Mac, so someone with a GitHub login has to
start it.

| Acceptance item | State |
|---|---|
| Captures at three sizes, both orientations, light and dark, checked against `reports/ov-2025` and committed | **Not met.** None checked, none committed |
| Rotation keeps the conversation and its scroll position on iOS | **Not known.** There is now a check for it, which has never run |
| Anything wrong is fixed here | **Not met.** Nothing on iOS has been seen yet. The capture run was wrong and is changed |

## What was wrong with the run

Run 51361242073 gave one step 30 minutes for all sizes. It got through the
iPhone and five of the iPad mini's six pictures. The 13-inch iPad and everything
on its side were never reached. The step's log needs a login, so I don't know
which part was slow.

The old script also could not have met this ticket. It took only the 13-inch
iPad on its side, through a copy of the app that knows only landscape, so
nothing was ever turned.

## What it does now

- **A job for each size,** one after another, each with 45 minutes for its step.
  A size that fails doesn't stop the others, and can be run again alone.
- **A UI test turns the device** (`services/native/scripts/ios-frame`). It takes
  12 pictures on each: Needs you, the Board and the orchestrator, upright and on
  its side, light and dark. It waits for the screen instead of 12 seconds.
- **The turn check** first turns the pane at its newest line, which has to stay
  in view. Then it scrolls back past the questions into an answer and turns the
  device four times. The same row has to be at the top of the view, within a
  quarter of its height. A second check turns it with text typed. Pictures are
  taken first, so a failed check doesn't lose them.
- The log has the time of each stage, which the old one lacked.

A `shell_shots` run now holds the background Mac for longer: the build, then up
to 50 minutes for each of three sizes. A push or a pull request is unchanged.

## Second pass: the turn check would always have failed

There were still no pictures to look at, and no working GitHub login here. So I
checked the harness against `main` as it is now (5edc44477), and found that a Mac
run would have been wasted:

- **The check looked for the conversation where there is none.** The stand-in
  runner has 28 open questions, and the pane draws them all under the
  conversation. It opens on them (`reports/ov-2025/shots/app-390-orchestrator-light.png`),
  so the check stopped at its first reading, at every size, whatever the app did.
- **`main` now draws three landings there too** (ov-2073). The check ignores them.

The check is changed as described above. I ran the old and the new one on a model
of the pane, with the stand-in's 48 rows, three landings and 28 questions, at the
three sizes:

| The modelled pane | Old check | New check |
|---|---|---|
| keeps its place | fails | passes |
| jumps to the newest line when turned | fails | fails, as it should |
| is 160 pt off after a turn | fails | fails, as it should |

The model's sizes and row heights are estimates, and it is not the app: this says
the check can tell those apart, not that iOS keeps the place. The branch merges
into that `main` with no conflicts, and the names the test looks for are still there.

## What was checked, without a Mac

- The UI test compiles with Swift 6.2.3 on Linux against hand-written stand-ins
  for XCTest and UIKit. Those are from memory, so Xcode may still object. The turn
  check also ran on them (second pass, above).
- The script ran against stand-ins for `xcrun`, `xcodebuild` and `sips`: 36
  pictures, and a failed turn check fails the run.
- The Xcode project parses and has no dangling references. Xcode hasn't opened it.
- `actionlint`, `ci-macos-capacity.py`, the native type check and the native tests
  pass (176 passed, 5 skipped).

## What is left

1. Land this, under this ticket or one of its own, and keep ov-2060 open. Then
   `gh workflow run native.yml --ref main -f shell_shots=true`.
   If the UI test doesn't build, the iOS job fails before the app's build starts.
2. Put the three `shell-shots-*` artifacts where an agent can read them: a folder
   on carson, named in the ticket. A run number alone isn't enough.
3. Compare them with `reports/ov-2025/shots`, commit them here, and fix what is
   wrong. Look at the page's title beside "Orchestrator": iOS may center it
   (ov-2025's second round left that open).
