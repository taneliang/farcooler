# ov-2060: the Simulator screenshots cover every size and turn the device

**Nothing here has run on a Mac yet.** Xcode has not built the UI test, no
Simulator has run it, and no iOS picture has been taken by it or looked at.
Whether iOS keeps the conversation when the device turns is still unknown: this
adds the run that will say.

| Acceptance item | State |
|---|---|
| `shell_shots=true` captures three sizes, both orientations, light and dark, each inside its own time limit, uploaded with logs | Built, and run on stand-ins |
| The run turns the device and checks the conversation, its place and typed words; a stand-in shows the check failing | Built. The stand-in is a test in this change |
| The normal run is no longer, and uses no more Macs | Yes. `ci-macos-capacity.py` and its self-test pass |
| The report says nothing has run on a Mac | Above |

## What the run does

The first run (51361242073) gave one step 30 minutes for all sizes and ran out
on the iPad mini. It turned nothing: its one landscape size was a copy of the
app that knows only landscape.

- **A job for each size,** one after another on the background Mac: iPhone, iPad
  mini, 13-inch iPad. Each has 45 minutes for its step. One that fails doesn't
  stop the others, and can be run again alone.
- **12 pictures on each:** Needs you, the Board and the orchestrator, upright and
  on its side, light and dark. They go to a `shell-shots-*` artifact with the
  logs, also when the job fails.
- **Then the turn check** (`services/native/scripts/ios-frame`). At its newest
  line, the pane has to stay there. Scrolled back into an answer and turned four
  times, the same row has to be at the top of the view, within a quarter of its
  height. A second test turns it with text typed. The pictures come first, so a
  failed check doesn't lose them.

A `shell_shots` run holds the background Mac for longer: the build, then up to
50 minutes for each size. A push or a pull request skips every added step.

## The check can fail

`services/native/test/ios-frame.test.mjs` runs the real script and the real UI
test's code on stand-ins for Xcode, `simctl` and the pane, at the three sizes.
The modelled pane holds the stand-in runner's own thread and questions.

| The modelled pane, when turned | The run |
|---|---|
| keeps its place and what is typed | passes |
| goes to its newest line | fails |
| is 160 pt off its place | fails |
| keeps its scroll offset while the rows wrap to another width | fails |
| loses the conversation | fails |
| loses what is typed | fails |

Each failure is at every size, names what was lost, and leaves all 36 pictures
and 9 logs. The model's row heights are estimates and the stand-ins are written
by hand, so this shows the check telling these panes apart and nothing about iOS.

It needs a Swift compiler, named in `FC_SWIFTC`. It takes 7 seconds, and in CI it
runs only on a `shell_shots` run, on Linux. Every `npm test` checks that the UI
test still knows the stand-in's thread by its words.

## What was checked

- The stand-in test above, with Swift 6.2.3 on Linux, on this branch and on it
  merged with `main` at 7ec1cd5bc.
- The native type check and tests (177 passed, 6 skipped, one of them the
  stand-in test, which then ran by itself).
- `actionlint` 1.7.12 on `native.yml`: its one complaint is the `queue: max` that
  `main` already has, a key it doesn't know.
- `ci-macos-capacity.py` and its `--self-test`. Without the sizes'
  `max-parallel: 1` it refuses the workflow, so it does count them.

## After it lands

    gh workflow run native.yml --ref main -f shell_shots=true

If Xcode refuses the UI test, the iOS job fails in minutes, before the app is
built. The pictures then need comparing with `reports/ov-2025/shots`. One thing
to look at is the page's title beside "Orchestrator", which iOS may center
(ov-2025's second round left that open).
