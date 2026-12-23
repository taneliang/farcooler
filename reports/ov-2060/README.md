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
- **The turn check** scrolls back into an answer, then turns the device four
  times. The same row has to be at the top of the view, within a quarter of its
  height. A second check turns it with text typed. Pictures are taken first, so a
  failed check doesn't lose them.
- The log has the time of each stage, which the old one lacked.

A `shell_shots` run now holds the background Mac for longer: the build, then up
to 50 minutes for each of three sizes. A push or a pull request is unchanged.

## What was checked, without a Mac

- The UI test compiles with Swift 6.2.3 on Linux against hand-written stand-ins
  for XCTest and UIKit. Those are from memory, so Xcode may still object.
- The part that decides which row is at the top was run, on made-up positions and
  on all 48 lines of the stand-in thread.
- The script ran against stand-ins for `xcrun`, `xcodebuild` and `sips`: 36
  pictures, and a failed turn check fails the run.
- The Xcode project parses and has no dangling references. Xcode hasn't opened it.
- `actionlint`, `ci-macos-capacity.py`, the native type check and the native tests
  pass (176 passed, 5 skipped).

## What is left

1. After this lands: `gh workflow run native.yml --ref main -f shell_shots=true`.
   If the UI test doesn't build, the iOS job fails before the app's build starts.
2. Put the three `shell-shots-*` artifacts where an agent can read them: a folder
   on carson, named in the ticket. A run number alone isn't enough.
3. Compare them with `reports/ov-2025/shots`, commit them here, and fix what is
   wrong. Look at the page's title beside "Orchestrator": iOS may center it
   (ov-2025's second round left that open).
