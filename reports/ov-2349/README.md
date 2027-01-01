# ov-2349: a device walk on a Mac that is still busy

**This has not run on a Mac.** It is shown on stand-ins, on Linux. Two of the ticket's three items need a run to close them.

| Asked | State |
|---|---|
| What is busy after the first boot is named from a run's log, and what a walk doesn't need is kept from running | **Not named yet.** The walk now says it, and stops 47 services by a list from other projects, unproven here |
| A walk that finds the Mac over its load waits or starts again on the same Simulator before it says STUCK | Done, on stand-ins |
| On main, a Duo run opens the app as it ships and walks it to the end | **Needs the run below** |

## Why nothing is named yet

Runs 53171735884 (Duo) and 53169641246 (iPad) say only which step was stuck, to anyone who isn't signed in. Their logs answer 403 to agents.
The Duo's artifact has the eight busiest programs at the moment it stuck, so someone signed in can read them now:

```
gh run download 53171735884 -n split-duo-app -D duo-app && cat duo-app/stuck-duo-1.txt
```

## What the walk does now, on a CI Mac

- After the boot it says the load and the six programs with the most CPU, as a notice on the run's public page. A Mac still busy after its wait says them
  again, as a warning. So the next run names them where an agent can read them.
- It turns off the Mac's own indexing (`mdutil -a -i off`), and disables and stops the Simulator's services in `UNNEEDED` (`scripts/ios-shoot.mjs`):
  Spotlight, widgets, wallpaper, Siri and on-device intelligence, photo analysis, health, news, weather, maps and tips. It says how many it stopped,
  which the Simulator refused, which were disabled from an earlier walk on a kept Simulator ("off already"), which the 60 s didn't reach ("not done")
  and which names it doesn't have. If the services can't be listed it says that, and stops none. This has 60 s and fails nothing.
- A step of a walk that sticks while the Mac is over its load doesn't fail it. The walk waits for the Mac, then starts once more on the same
  Simulator. It needs 240 s left for that; with less it says STUCK, as before. A second stuck step says STUCK.

The workflow's limits are as they were, so no run can hold a Mac longer than before. One that would have failed early may now use more of its own time.

## The run

Once this is on main, for the manager to start:

```
gh workflow run native.yml --ref main -f split_view=duo
```

| It shows | Then |
|---|---|
| "The split view's trial on one device" passes | Items 2 and 3 are met. Put its notice's names here, for item 1 |
| `the Mac is busy: …; trying once more`, then passes | The same: the second try is what got it through |
| STUCK | Its notice and warning name what was busy. Add that to `UNNEEDED` if the Simulator runs it |
| `not there:` lists most of the names, on a first walk | The runtime calls them something else: `duo-services.log` in the artifact has its names |
| The same, on a walk of a kept Simulator | `launchctl print-disabled` didn't say what the first walk turned off (its form is unproven): read the first walk's line |
| `weren't listed`, or `not done in 60 s` | `launchctl` was slow or failed on that Mac. It says nothing about the names |

## Choices

- **Stopped after the boot, with no second boot.** Disabling and then rebooting stops more from ever starting, and costs a boot of up to 519 s.
- **Only on a CI Mac** (`CI` set), because a Simulator remembers what was disabled.
- **Left running:** `apsd`, `assetsd`, `assistantd`, `gamed`, `liveactivitiesd`, `mobileassetd` and `sharingd`, which the app, XCTest or a share sheet
  may ask for.
- **A slow first boot can still leave no room to try again.** The Duo's walk has 1140 s in all.

Sources for the names: [simslim](https://github.com/MobAI-App/simslim), [bajutsu #3137](https://github.com/bajutsu-e2e/bajutsu/pull/3137).
