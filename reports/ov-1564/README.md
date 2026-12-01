# ov-1564 landing-tree cleanup

## What build 6357 kept

I read the Canary workflow journal and cleanup outbox, and inspected the cancelled checkout that still existed. The whole-tree refusals below each recorded zero bytes released.

| Ticket | Tree or checkout | Recorded reason |
| --- | --- | --- |
| ov-1532 | `tree-wf1-1e5e51c1fd9e…`, group 9037 | Startup recovery at revision 9277 stopped with “landing tree contains Git metadata.” |
| ov-1529 | `tree-wf1-f27a57816ccf…`, group 9193 | The same revision 9277 whole-tree refusal. |
| ov-1497 | `tree-wf1-4e2e5f05ca0b…`, group 9224 | The same revision 9277 whole-tree refusal. |
| ov-1549 | Named checkout `ov-1549-web-account-devices`; earlier groups 9006 and 9025 | Journal revision 9215 directly marked the ticket landed. Its final run used an adopted checkout with an explicit workspace claim, and the cleanup rows say “adopted worktree has no waiting run.” The records lack a whole-tree refusal that identifies the fourth manually removed directory. Group 9025, which also included ov-1532, released 125,129,607 bytes at revision 9277. |

The metadata refusal happened during inventory, before the open-file probe. The removed directories could no longer be inspected to identify their nested repositories. The surviving cancelled ov-1560 tree, `tree-wf1-a6804ffb…` (group 9283), recorded the same refusal at revisions 9292 and 9293. Its ignored `apps/macos/.build` held SwiftPM’s Sparkle checkout and bare mirror. The checkout matched the pinned revision with no local changes, and its 368 remote branch and tag refs matched the mirror. A fresh read-only `lsof` check also found three `tmux` processes with working directories in that tree (PIDs 15892, 15984, and 15987). Those processes are a separate reason to retain it while they remain.

The build 6357 startup sweep could remove trees without nested Git metadata. A metadata refusal settled the cleanup row with no retry, and the deterministic recovery ID already existed on the next restart. This change uses a new recovery ID for ended landings and accepts SwiftPM cache pairs after checking their pin, origin, Git refs, and checkout cleanliness. Whole-tree removal remains fenced and uses Git’s normal worktree removal. A process holding the tree open triggers another probe after 15 seconds. Plan reports the checkout path, byte count, and the process name and PID observed by `lsof`.

## Measured runs

The macOS integration tests ran the workflow runtime with real Git worktrees, a local bare landing remote, pinned SwiftPM-layout repositories, and the system `lsof`. The landed and failed runs are timed from queueing, so they include the landing itself. The cancelled run is timed from closing the held file and uses the runner’s scheduled retry.

| Outcome | Time until deletion | Engine-reported bytes freed |
| --- | ---: | ---: |
| Landed | 2.593 s | 1,106,292 |
| Failed | 1.875 s | 1,106,061 |
| Cancelled after file close | 15.486 s | 1,106,350 |
| Startup with an already cancelled group | 0.390 s | 1,105,970 |

Before file close, Plan showed 1,106,350 bytes held by the daemon test process at PID 23291. After deletion the hold disappeared. These byte counts describe the files removed from the fixtures. Physical space returned on APFS can differ because of compression and sharing.

The startup test closed the runtime with an ended group, its checkout on disk, and a settled build 6357-style refusal. A reopened runtime removed the checkout and wrote a fresh result. The landing suite also verified that an active tree lock, an open file, and local work in a nested repository each prevented whole-tree removal.
