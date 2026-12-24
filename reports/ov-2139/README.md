# ov-2139: the picture job waits for the Mac before it installs the app

**No Mac has run this.** It was checked on stand-ins, on Linux. The next
`shell_shots` run says whether iPhone Duo's pictures arrive.

| Acceptance item | State |
|---|---|
| After boot, wait until the Mac is usable, with a limit, and say for what | Done: load and memory, up to 300 s |
| Install's limit suits a busy Mac | 140 s, from 60. A judgement: no install has been timed there |
| The alternatives weighed | Below. Waiting is the simplest |
| Duo first, 30 minutes on paper | Still 29. Duo has until 22 of them, from 18 |
| A failed install is tried once more | Done, after waiting again |
| Tests: a busy Mac that settles, and one that doesn't | Done |

## What happened

Run 51572124906: iPhone Duo booted in 103 s and the install passed its 60 s. Load was
364, 168 and 74 (over 1, 5 and 15 minutes) on 3 cores, so it was still rising.
`simctl` didn't answer anything else either.

## What it does now

After a boot it looks at the Mac every 5 s, and installs the app when both are true:

- **Load of 8 a core or less** (24 on 3 cores), in the 1-minute average. That average
  lags: from 364 it takes 163 s to fall to 24, even if the Mac is idle at once.
- **500 MB of memory to be had**, by `vm_stat`: free pages, purgeable ones and file caches.

The "91 MB free" in the ticket was only the free pages. macOS keeps those few by
filling them with files, so waiting for them could wait for ever on a healthy Mac.
The `stuck-*.txt` files now have the new number too.

If the wait runs out, the app is installed anyway. **Both thresholds are my choice, not
measured.** The log prints the numbers, so the next run can correct them.

## Time

| Duo, seconds | Run 51572124906's boot | The slowest boot allowed |
|---|---|---|
| Find, twice | 9 | 60 |
| Boot | 103 | 540 |
| Wait for the Mac, at most | 300 | 185 |
| Install at its limit, and asking for the state | 155 | 155 |
| Wait again, at most | 300 | 0 |
| Second install at its limit | 140 | 140 |
| Left for light, dark and the pictures | 273 | 200 |

The pictures took about 160 s on ov-2137's stand-ins. The wait is shortened so that
two installs and 200 s always remain.

The other sizes pay. The phone has until 26 minutes and the iPads until 27. If each
size boots as Duo did and waits about 200 s, **expect Duo, the phone and perhaps the iPad
mini, but not the 13-inch iPad or the turning checks**. If Duo uses all its time, no
other size fits.

## The alternatives

- **Taking Duo's pictures in the iPhone job.** What has settled there is the iPhone's
  Simulator. Duo would need its own first boot on the same 3 cores, beside the
  iPhone's and Xcode's build, and its pictures would wait for that job's build. It
  could slow or break the job that every push depends on. Worth another look if the
  next run shows a Mac that doesn't settle in 5 minutes.
- **Turning off first-boot services.** The data migration is part of the boot and I know
  of no supported way to skip it. The others (`homed`, `geod`, `chronod`,
  `corespeechd`) would be a list to keep for each iOS version, could only be turned off
  once the Simulator is up, and the pictures would be of a changed system.
- **Waiting.** One function in `ios-shoot.mjs`, no change to the Simulator. Chosen.

## Reading the next run

- `waiting up to 300 s for load at 24 or less …` is said at once and then every 30 s.
- `the Mac is usable after N s` or `STILL BUSY after N s` ends it. `settle` in
  `steps.tsv` has its time.
- `trying once more` follows a first install that failed.
- `STILL BUSY` and then a quick install: the thresholds are too strict.
- `usable` and then a stuck install: they are too loose, or the load wasn't the cause.
- `unknown MB`: `vm_stat` didn't answer as expected. Only the load is then waited for.

## What was checked

- `test/ios-frame.test.mjs`, with stand-ins for `simctl`, the load and `vm_stat`: a Mac
  that settles, with load and memory each busy alone; one that never does and still gives
  12 pictures; an install that always hangs, tried twice, with the phone then getting its
  12; one that fails once; and the slowest boot on a Mac that is never usable.
- That test fails when the second try is taken out, and when the wait is.
- The native tests, the type check, `ci-macos-capacity.py`, `proto-lint.py` and
  `ci-runner-retry-test.py`.
- Not run: the three tests that need a Swift compiler, which this computer lacks, and
  actionlint. The Swift files are unchanged.
