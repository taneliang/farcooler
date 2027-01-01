# ov-2310: an iPad's walk that can't take the Mac with it

**This has not run on a Mac yet.** The iPad's walk is rebuilt so that it stops inside ten minutes, says which step hung and keeps a picture.
That is shown on stand-ins, on Linux, since agents can't run GitHub's Macs: the engine keeps the owner's GitHub login from them on purpose
(ov-1943, `agent_github.rs`).

**The iPad still has our own columns.** Its split view itself is ov-2340's, which starts from [the run](#the-run) below.

| Asked | State |
|---|---|
| The walk says which step hangs and stops within ten minutes, with a picture of what was on screen | Done, and shown on stand-ins. Not yet on a Mac |
| The report says so, and that the iPad's split view is ov-2340's | Above |

## What is known of the hangs

| Run | Of | What happened |
|---|---|---|
| 51530649657, Dec 24 | The 13-inch iPad's plain pictures, **a week before the app had a split view** | Cancelled after 55 minutes, nothing uploaded |
| 52969006831, Dec 31 | The trial on the 13-inch iPad | The first walk failed after 15 minutes and its upload failed too. The second began at load 648 and got no Simulator |
| 53034682917, Dec 31 | The app as it ships, on **our** columns | The step has a limit of 20 minutes. GitHub didn't get past it for 36. Nothing uploaded |

- **The system's split view is probably not the cause.** Two of the three weren't using it. What they share is the 13-inch iPad's Simulator.
- **The Mac itself probably stopped answering.** In the third run neither the walk's limit nor GitHub's own was kept. Memory is the likely reason, but
  nothing measured it. The guard that ends an app over 2500 MB came after that run, and no iPad has been walked since.
- iPhone Duo's walks, by the same script, end in 3 to 16 minutes on the same kind of Mac.

These are from GitHub's public page of each run. The logs and artifacts need a login.

## What the iPad's run does now

It has a job of its own, `split-ipad`. The Duo's and the iPhone's job walks what it did before.

| Part | Limit | Says |
|---|---|---|
| The Simulator is started and the app opened, with no UI test | 10 min | Whether the Mac bears the iPad at all |
| The walk on the system's columns | 10 min | ov-2340's question |
| The walk as it ships, on ours | 10 min | What to compare with |

The Simulator stays up from one part to the next, so the walks don't each pay for a boot, which has taken up to 519 seconds. The one exception: if a step of the
second part is cut short, its Simulator is shut down, and the third part may then run out of time booting.

Each part's files are uploaded before the next begins. The script stops itself at 9 minutes, and GitHub's limit is 10.

| When it goes wrong | Now |
|---|---|
| A step hangs | `STUCK: '<step>' passed its limit`, in the log and on the run's public page |
| The Simulator no longer gives a picture | `seen-<size>.png` is its screen from up to 15 seconds or so before, and `stuck-*.txt` says in which step |
| The Mac runs out of memory, or doesn't answer, for a minute | The Simulator is ended by its processes, without asking `simctl`, and the run says so |
| A Simulator won't shut down | It is ended the same way, so the next part doesn't start at load 648 |
| The Mac is lost all the same | The log has had its load, memory and three biggest programs every 15 seconds, as far as GitHub received it |

GitHub's runner is also given priority over the Simulator, so that it keeps its limits and uploads.

## The run

For ov-2340, and for the owner or the coordinator to start, after the Duo's and the Mac's. It is the first of this walk on a Mac. From this branch, pushed:

```
gh workflow run native.yml --ref ov-2310-ipad-split-view -f split_view=ipad-13
```

| It shows | Then |
|---|---|
| `split-ipad-13-system` has a list and a ticket side by side, upright and turned, and the walk passes | In `src/screens/split.ts` change `isPad ? systemColumns` to `isPad`, with the test in `system-split.test.mjs` that keeps every iPad off |
| Its columns are empty or wrong | That picture is why not |
| The first part stops too | The Simulator is too much for that Mac, whatever the app does. `seen-ipad-13.tsv` says what took the memory. Try `split_view=ipad-mini`, which is new |

## Choices I made

- **The iPad isn't switched on unseen.** The code is the Mac's and the Duo's and will probably work. But when it was first seen on those two, every
  column was empty.
- **The system's columns are walked before ours.** It was the other way round, for fear that the system's were what hung. Ours hung too.
- **A Simulator whose boot was cut short in the first part is left up for the second** (`FC_KEEP: '1'`). Stopping `simctl bootstatus` should end the wait and
  not the boot, so a slow one gets the second part's nine minutes too. Shut down, it would begin again, and a boot of 519 seconds leaves that walk about 20.
  The cost: one that is truly hung stops the second part as well, and only the third starts afresh. Its picture and its step are kept both times.
  One that took the Mac's memory is ended whatever this says.
- **A minute without memory, and not less.** A first boot is heavy and may come back. The number is a guess until a run has measured one.

## Checks

On Linux, with Swift 6.2.3 for the UI test:

- `split-view.test.mjs` and `system-split.test.mjs` pass, and so does `ios-frame.test.mjs`. Its new test hangs a boot, which is named and leaves a picture, and runs a Mac out of
  memory, where the Simulator's two processes are ended and another Simulator's would not be.
- The types check and `ci-macos-capacity.py` pass: the workflow still has one Mac job at a time.
- The names that only a Mac has are not proven here: `kern.memorystatus_vm_pressure_level`, `launchd_sim` with the device's id in its command, and `renice` by `sudo`. If the
  first or last is wrong the walk goes on without it. If the second is, the log says "ended by its 0 processes".
- Last run on Jan 1 with no Swift compiler: the same three files gave 20 passes and 5 skips, which are the UI test's own. The new test had failed once before that, because it
  picked its port at random and got one in use. It now asks the system for a free one.
