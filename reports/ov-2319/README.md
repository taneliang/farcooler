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

The runner trims a folder as it nears `target_cap_gb` (25 here). The logs hold 16 such trims, at 20 to 21.7 GB,
and no build stopped for going over. So a large Rust build reaches about 20 to 22 GB with trimming, and many take
well under half that.

Each running build has 31 GB set aside (25 × 5/4) whatever it builds. Four builds and a landing set aside up to
156 GB, less what their folders already hold, on top of the disk floor.

## Recommendations

**Keep `target_cap_gb` at 25.** At 20, the builds measured above would be over it. What wastes disk is reserving
the most any build may reach for every build. A better follow-up is to reserve by what the ticket's last builds
reached (a floor of about 10 GB, the cap as before), so the cap still stops a runaway.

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
