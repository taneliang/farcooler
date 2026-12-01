# ov-1564 landing-tree cleanup

## What build 6357 kept

I read the Canary workflow journal and cleanup outbox, and inspected the cancelled checkout that still existed. The whole-tree refusals below each recorded zero bytes released.

| Ticket | Tree or checkout | Recorded reason |
| --- | --- | --- |
| ov-1532 | `tree-wf1-1e5e51c1fd9e…`, group 9037 | Startup recovery at revision 9277 stopped with “landing tree contains Git metadata.” |
| ov-1529 | `tree-wf1-f27a57816ccf…`, group 9193 | The same revision 9277 whole-tree refusal. |
| ov-1497 | `tree-wf1-4e2e5f05ca0b…`, group 9224 | The same revision 9277 whole-tree refusal. |
| ov-1549 | `tree-wf1-e8ac094c603e…`, group 9044 | Startup recovery at revision 9277 recorded “landing tree contains Git metadata.” The group built and pushed commit `5eb958c981c` (revisions 9066 and 9119), then the CI wait timed out and the group failed (9131). Revision 9215 closed the ticket as landed using that same commit. The separate adopted ticket checkout also had cleanup rows, which refer to its build output. |

The metadata refusal happened during inventory, before the open-file probe. The removed directories could no longer be inspected to identify their nested repositories. The surviving cancelled ov-1560 tree, `tree-wf1-a6804ffb…` (group 9283), recorded the same refusal at revisions 9292 and 9293. Its ignored `apps/macos/.build` held SwiftPM’s Sparkle checkout and bare mirror. The checkout matched the pinned revision with no local changes, and its 368 remote branch and tag refs matched the mirror. A fresh read-only `lsof` check also found three `tmux` processes with working directories in that tree (PIDs 15892, 15984, and 15987). Those processes are a separate reason to retain it while they remain.

The build 6357 startup sweep could remove trees without nested Git metadata. A metadata refusal settled the cleanup row with no retry, and the deterministic recovery ID already existed on the next restart. This change uses a new recovery ID for ended landings and accepts SwiftPM cache pairs after checking their pin, origin, Git refs, and checkout cleanliness. Whole-tree removal remains fenced and uses Git’s normal worktree removal.

A held tree retries after 15, 30, then 40 seconds. While the probe still reports a hold, the retry reuses the measured size and skips the inventory and Git checks. After the probe clears, cleanup inventories the tree again and reruns the ownership, Git and open-file checks before deletion. Plan displays the checkout path, a readable size and the process name and PID observed by `lsof`. Plan JSON retains the exact byte count.

In the first multi-tree replay, the legacy output sweep picked up the two trees whose cleanup had reached a busy repository fence. Its recursive probes delayed both retries past one minute. The legacy sweep now leaves trees with a pending cleanup to the outbox.

## Canary startup replay

I ran a patched Canary-channel daemon on the same Mac with a separate runtime and three ended group records from the Canary workflow database. The failed and cancelled checkouts used their original commits and copies of their retained build output, including the Sparkle checkout and mirror. The original landed checkout had already been removed, so I reconstructed its Git worktree at the recorded pushed commit and used the failed group's retained output to reproduce the disk load.

The clock started when the daemon launched and stopped when the cleanup outbox recorded success and the directory was absent. The byte counts are the engine's inventory of the files removed from the replay checkouts. Physical free-space gains can be smaller because APFS clones share blocks with the originals.

| Canary group | Outcome | Gone after startup | Engine-reported bytes freed |
| --- | --- | ---: | ---: |
| 9037, ov-1532 | Landed | 23.731 s | 6,343,714,374 |
| 9265, ov-1560 | Failed | 8.721 s | 6,305,891,172 |
| 9283, ov-1560 | Cancelled | 43.061 s | 14,222,705,546 |

The cancelled copy had less output after the legacy sweep in the first attempt at the replay. I repeated that case with fresh copies of its build output. The checkout was gone after 23.940 seconds and the engine recorded 35,016,997,970 bytes freed. Git removed the three worktree registrations and kept their branches. Both measurements start from already-ended groups. Fresh terminal transitions on the installed Canary remain unverified.

## Regression tests

The startup test closed the runtime with an ended group, its checkout on disk, and a settled build 6357-style refusal. A reopened runtime removed the checkout and wrote a fresh result. The landing suite also verified live tree locks, open files, Git locks, prior worktree opens in Far Cooler and local work in nested repositories. The cancelled test checks the recorded path, size, process name and PID before file close. The scheduled retry removed the test checkout 15.878 seconds after close and cleared the Plan hold. The 74 cleanup and builder-resource tests, 177 Plan tests and the one-minute idle spawn test passed.
