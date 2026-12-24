# ov-2137: iPhone Duo's pictures first, and a stuck Simulator says where

**No Mac has run this.** It was checked on stand-ins, on Linux. The next
`shell_shots` run says whether iPhone Duo's pictures arrive.

| Acceptance item | State |
|---|---|
| iPhone Duo first, one job for what fits | Done. Duo's pictures are uploaded before the next size begins |
| Each step has a limit and says when it passes it; pictures are kept and uploaded | Done, on stand-ins |
| The set fits in 30 minutes on paper | 29 minutes, below. Setup before it is not counted |
| Tests hang a boot, a turn and a picture | Done, with and without a Swift compiler |

## The plan

Minutes from the moment the app is unpacked. `scripts/ios-shoot.mjs` holds them.

| By | What |
|---|---|
| 10 | iPhone Duo's pictures (then its upload, at most 2) |
| 17 | phone |
| 22 | iPad mini |
| 27 | 13-inch iPad, then the turning checks in what is left |
| 29 | the last upload, at most 2 |

A size that ends early leaves its time to the ones after it. One that is slow is
stopped at its own time, with 40 s kept to ask for its state and shut it down.
If every call in those 40 s hangs too, it can run some seconds over.
The checkout, the download (at most 5) and unpacking (at most 3) come before. The
job's limit is 40.

| Step | Limit, s | | Step | Limit, s |
|---|---|---|---|---|
| Find the Simulator | 30 | | One turn | 45 |
| Boot | 540 | | One picture | 30 |
| Install | 60 | | Read, scroll or type | 30 |
| Light or dark | 15 | | End of a test | 60 |
| Start the UI test | 120 | | One turning check, whole | 300 |
| Launch the app, each try | 75 | | Ask for the state / shut down | 10 / 20 |

The limits don't add up to 27 minutes; the "by" times are what bound the set.

**It may not all fit.** A first boot took 157 to 519 s in ov-1972, on an older
image. Run 51361242073 didn't finish its second size in 30 minutes, though it
slept only 72 s for each. On a Mac that slow, expect Duo and little else.
The turning checks come last and are the first thing lost; they are then red, as
"NOT CHECKED".

## What probably hung on ipad-13

**A guess until a run shows it: the boot.** I couldn't read the job's log, since
GitHub refused this computer's login.

1. **`simctl bootstatus -b`**, which waited with no limit. A 13-inch iPad's first
   boot is heavy, and the upload hanging too suggests a Mac that was overloaded,
   not one stuck test.
2. **`xcodebuild` before its first test**, also without a limit.
3. **Nothing hung, it was slow.** The turning check can pull the thread 100 times,
   and XCTest waits for the app to be idle around each.

The old log can settle part of it. If its last line is `ipad-13: booting`, it was
the boot or the install. After `ipad-13: light` or `dark` it was a picture run,
and after `ipad-13: turning`, the turning check.

## Reading the next run

    gh workflow run native.yml --ref main -f shell_shots=true

- The log prints each step's time as it ends, so it is there even if an upload fails.
- `STUCK` names the step that passed its limit, then the Simulator's state, what
  runs on it and the Mac's load. `stuck-<size>-<n>.txt` and `.png` have the same,
  with the busiest processes and the screen.
- `out of time` means that the size's time ended, not that the step hung.
- `steps.tsv` has the time of each step that ended.
- Artifacts: `shell-shots-duo`, then `shell-shots` with everything.

## Choices

- **All three screens are taken in the shape the app opens in, then all three
  turned.** A turn that hangs costs three pictures of a look, not five.
- **After a hang, the next look is still tried** on the same Simulator.
- **The turning checks come after every size's pictures.** Each needs another boot.
- **One job means one size can't be run again alone.** The whole job can, for three days.

## What was checked

- `test/ios-frame.test.mjs`: a boot that also ignores being told to stop, a turn
  and a picture that never come back. Each is named with the state, the pictures
  before it are kept, and the next size gets all 12. It runs in every `npm test`
  on a stand-in for the UI test, and here on the real UI test's code with Swift 6.4.4.
- The native tests (301 passed, 11 skipped), the type check, actionlint,
  `ci-macos-capacity.py`, `proto-lint.py` and `ci-runner-retry-test.py`.
