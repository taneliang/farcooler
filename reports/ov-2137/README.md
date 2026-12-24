# ov-2137: iPhone Duo's pictures first, and a stuck Simulator says where

Later: Duo's first run stopped at the install, and `reports/ov-2139` changes the times below.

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
| 18 | iPhone Duo's pictures (then its upload, at most 2) |
| 25 | phone |
| 27 | iPad mini, then the 13-inch iPad, then the turning checks, in what is left |
| 29 | the last upload, at most 2 |

A size that ends early leaves its time to the ones after it. One that is slow is
stopped at its own time, with 40 s kept to ask for its state and shut it down.
Duo's is late enough for the slowest boot that the boot's limit allows.
If every call in those 40 s hangs too, it can run some seconds over.
The checkout, the download (at most 5) and unpacking (at most 3) come before. The
job's limit is 40.

| Step | Limit, s | | Step | Limit, s |
|---|---|---|---|---|
| Find the Simulator, or make one | 30 each | | One turn | 45 |
| Boot | 540 | | One picture | 30 |
| Install | 60 | | Read, scroll or type | 30 |
| Light or dark | 15 | | End of a test | 60 |
| Start the UI test | 120 | | One turning check, whole | 300 |
| Launch the app, each try | 75 | | Ask for the state / shut down | 10 / 20 |

The limits don't add up to 27 minutes; the "by" times are what bound the set.

### How slow a boot fits

ov-1972 recorded six boots, on an older image: 157, 197, 372, 493, 499 and 519 s.
A boot is stopped at 540.

| Size | Gets its 12 pictures when each boot so far took up to | If the size before it used all its time |
|---|---|---|
| iPhone Duo | 540 s, the boot's own limit | It is first |
| phone | 540 s | about 100 s |
| iPad mini | about 360 s | no boot fits |
| 13-inch iPad | about 230 s | no boot fits |

So every one of the six recorded boots leaves Duo and the phone all their pictures.
The iPads fit only at the two fastest, 157 and 197 s; at 372 s the iPad mini gets 9
of 12, and at 493 s and up neither iPad gets any.

These come from replaying the whole set on stand-ins, on a clock 40 times as fast.
**30 s for `xcodebuild` to begin and 8 s a launch are assumed, not measured**, and
turns and pictures cost almost nothing there. A size then needs about 160 s after
its boot. The replay had no upload in it: if Duo's takes its whole 2 minutes, take
120 s off the phone's boot, 40 off the iPad mini's and 30 off the 13-inch iPad's.

Duo has room for a slower Mac than that. With everything before its pictures at its
limit, 365 s are left for them, over twice what the replay needs.

The iPads and the turning checks pay for this. Each turning check boots its device
again, and even four boots of 157 s leave them only about 5 minutes. Expect most of
them to be red, as "NOT CHECKED".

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
- `OUT OF TIME` means that the size's time ended, not that the step hung. Its state
  is in `out-of-time-<size>-<n>.txt` and `.png`, and the size's next look is skipped.
- `steps.tsv` has the time of each step that ended.
- Artifacts: `shell-shots-duo`, then `shell-shots` with everything.

## Choices

- **All three screens are taken in the shape the app opens in, then all three
  turned.** A turn that hangs costs three pictures of a look, not five.
- **After a hang, the next look is still tried** on the same Simulator, if the size
  has time left.
- **A later end for Duo, not a window from the end of its boot.** Both allow the
  slowest boot; a fixed end keeps the total at 30 minutes with nothing else to add up.
- **The later sizes' ends are late too.** Five minutes kept for an iPad would be too
  few to boot it, and at a 519 s boot would have cost the phone 3 pictures.
- **The turning checks come after every size's pictures.** Each needs another boot.
- **One job means one size can't be run again alone.** The whole job can, for three days.

## What was checked

- `test/ios-frame.test.mjs`: a boot that also ignores being told to stop, a turn
  and a picture that never come back. Each is named with the state, the pictures
  before it are kept, and the next size gets all 12. It runs in every `npm test`
  on a stand-in for the UI test, and here on the real UI test's code with Swift 6.4.4.
- The same file: a 540 s boot, on a fast clock, still gets Duo its 12 pictures, and
  fails with Duo's old end of 10 minutes. A size out of time in light is not called
  stuck, and dark is not tried.
- The same file: when the image lists no iPhone Duo, one is made inside the 30 s, gets
  its 12 pictures, and no file has a name that `upload-artifact` refuses. One with a
  colon did, and would have cost the whole upload.
  This last change was checked without a Swift compiler: the three tests that need one were skipped.
- The native tests, the three that need Swift too, the type check,
  `ci-macos-capacity.py`, `proto-lint.py` and `ci-runner-retry-test.py`.
- actionlint 1.7.12 says one thing of `native.yml`: it doesn't know `queue: max`,
  on line 48, which was there before this ticket.
