# ov-2319: finished worktrees, and what a build really takes

Measured Dec 31, 2026 on the Linux runner, with `du` and the daemon's logs from Dec 26 on. Nothing here changes a
limit or how `node_modules` is installed.

## Why finished worktrees piled up

The engine already removes a finished ticket's worktree a day later (ov-2108), and its logs show 74 removed. The
rest were kept, nearly all for one reason: "the engine has no record of making this folder". Trees made before
ov-2108 have no record, so they stay by design, and only the log said so. The board's Plan (`farcooler plan`) now
lists each kept tree under its reason. Removing those old trees is a one-time job for a person: about 16 GB of the
named worktrees here, plus some of the engine's 50 private ones (26 GB in all).

## What a build grows to

Build folders as they stood:

| Build folder | Size |
| --- | --- |
| Landing's own (`landing-deps/tree/target`) | 18 GB |
| A step with `target` and `basetarget` | 16 + 6 GB |
| Other steps | 12, 11, 8.5, 2.3 GB |

The runner looks at a running build folder every 30 seconds. Past 4/5 of `target_cap_gb` (20 GB at the cap of 25
here) it removes the finished incremental caches. The logs from Dec 26 to 31 hold 16 such trims:

| Ticket | Reached, then after the trim (GB) |
| --- | --- |
| ov-2167 | 20 → 10.1 |
| ov-2162 | 20 → 11, 20.7 → 12.5 |
| ov-1652 | 20.5 → 11.4 |
| ov-2143 | 20.2 → 14.1 |
| ov-2206 | 20 → 11.6 |
| ov-2235 | 20.3 → 9.9, 20.3 → 11.8, 20.5 → 9.6, 20.4 → 12.4, 21.1 → 10.6, 21.7 → 12.4 |
| ov-2239 | 20.3 → 12.1, 21.6 → 12.2, 20.4 → 12 |
| ov-2245 | 21.2 → 10.4 |

The first number is only where the trim caught the folder, not what the build would have grown to. The second is
what stayed: 9.6 to 14.1 GB. The logs show no folder cleared, no wait over the cap and no step stopped for size.

So, as far as this shows, a large build holds about 10 to 14 GB that a trim can't remove, and its incremental
caches take it past 20 GB. One finished step folder stood at 22 GB (16 GB of `target`, 6 GB of `basetarget`). Not
known: how big a build gets with no trim, and the peak between two looks, as the runner records no peak.

Each running build has 31 GB set aside (25 × 5/4) whatever it builds. Four builds and a landing set aside up to
156 GB, less what their folders already hold, on top of the disk floor.

## Recommendations

**Keep `target_cap_gb` at 25 for now.** At 25, nothing in these logs was cleared or stopped. At 20, trims would
start at 16 GB, and the 22 GB folder would have been over the cap: the runner then clears the target if nothing
uses it, and stops the step if cargo is building. Every size left after a trim is under 20, so 20 might well work,
but these numbers don't show it, and it would give back about 6 GB per running build. A better follow-up is to
record each build's peak, then set aside by what a ticket's last builds reached, with the cap still there to stop a
runaway.

**Share `node_modules`, by reflink clone, as a follow-up.** It is most of a worktree's size:

| Service | Copies | Different lockfiles | One copy | All copies |
| --- | --- | --- | --- | --- |
| web | 34 | 4 | 0.5 GB | 17 GB |
| native | 19 | 9 | 0.5 GB | 10 GB |
| relay | 22 | 1 | 0.4 GB | 8 GB |
| site | 15 | 1 | 0.4 GB | 6 GB |

The disk is XFS with reflinks, and the sampled files share no blocks today. One install per lockfile, cloned into
each tree, would take these 40 GB to roughly 7 GB plus what each tree changes (an estimate from the lockfile
counts, not measured). `dependency_seed.rs` already clones this way. Don't use symlinks or hard links: a write in
one tree would reach the others. This matters less once finished trees go after a day, since only live ones are
left.

Also worth a look, outside this ticket: `workflow/receipts` is 7.4 GB and `workflow/dependency-seed` 7.6 GB, of which
5.4 GB is a `.partial` folder.
