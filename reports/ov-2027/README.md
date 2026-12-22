# ov-2027: the engine cutover scaffolding is gone

The owner ruled on Dec 22 that the cutover is complete (ov-1982, question 3, option a): delete it, with a rehearsed
migration and a data-safety review.

- The `workflow-cutover` command, the `legacy` phase, the recovery daemon, the writer gate and the cutover's grants are deleted.
- Registry 75 drops the seven `engine_cutover_*` tables and the `incarnation` columns, and makes every fence trigger again without its phase condition (`crates/store/src/engine_fences.rs`).
- A database that never finished the cutover is refused with its bytes untouched. The message says to install the previous version and finish there.
- Tests of the legacy path are deleted. Tests of behavior that stays (the fences, bound delivery, tickets at rest) moved to `engine_fences/tests`, without their legacy half.

## What changes for people

**Ten open cards on the ov board stop being special.** The cutover had quarantined ov-1, ov-455, ov-488, ov-542, ov-570,
ov-760, ov-878, ov-898, ov-900 and ov-983, so the engine never tracked them. With its tables gone they follow the rule
every other card does: the engine tracks them at its next start, at rest, and from then on their column moves through
the engine for good. Their notes, blocks, lines and waits stay editable. No run should start, because the only start
policy covers To Do and none of the ten is there. One moved to To Do later can start like any other card.

## Rehearsal, on a copy of the live database

The copy is the runner's own backup from Dec 22, 08:38 (414 MB, schema 74, `released`). The live file was never opened.
`open.rs` opens a copy with `Store::open`, as the daemon does (to run it, put it in `crates/store/examples/`).
`snapshot.py` counts and hashes every row before and after. All of this ran on a debug build of the final store code.

| Check | Result |
|---|---|
| Rows | The 93 tables that stay hold the same 184,395 rows, by count and content (less the dropped columns and `meta`'s versions) |
| Dropped | ledger 569,088, items 1,099, quarantine 547, workspaces 4, attempts 2, authority 1, external 0 |
| Wakes | 3,822 message, 37 answer and 6 hold wakes, with 890, 12 and 6 bound, before and after. None becomes due |
| SQLite | `integrity_check` ok, no foreign key violations, before and after |
| Fences | Compared one by one: each is the live trigger less its phase condition |
| Backup | `farcooler.db.bak-v74` is byte for byte the file from before |
| Killed mid-commit, twice | The next reader gets the original bytes back at schema 74, and the next open migrates |
| Three processes opening at once | All open. One migrates, and the backup is good |
| Time | 6 to 11 s once, on a busy machine; then 2 ms an open |

## Data-safety review

An independent agent reviewed it, without the author's conclusions. Verdict: safe to land, with conditions. It found no
loss, repeated work or lock-out on the copy. What it raised, and what became of it:

1. **The upgrade tests could not run** (the fixture named a column that isn't there). Fixed, and they pass.
2. **Quarantined cards become ordinary.** Kept, as the point of the change: see above.
3. **Two processes opening an old file could both migrate it, and one could copy the file over the good backup while the
   other wrote.** Fixed. The write lock now comes first, and the version check, backup and migration all happen under it.
4. **A backup cut short was left under the backup's name.** Fixed: it gets the name once it is whole.
5. **A file with tables but no version was taken for a new one.** Fixed: it is refused.

The same reviewer then rechecked the fixes and tried to break them: four processes at once, a probe for the write lock
every 10 ms, a kill during the backup, a failed second backup. Verdict: safe to land. Left as they are, all low:

- A file with tables but no `meta` table at all still opens as new. It was never one of ours.
- A file that lost its version gets the message about finishing the cutover, which won't help it. Its bytes are untouched.
- A process that arrives during the final write can still give up after 5 s, and the command line after 30 s. A retry works.
- A crash between the backup's rename and its checksum leaves a good backup with a missing or old checksum.

## Tests

The eight crates this touches: 7,244 run, 7,239 passed, 5 failed, 47 skipped. None of the five comes from this change:

- Two caller-seat tests and `a_build_step_runs_nextest_with_its_build_jobs` fail the same way on the base commit, under
  the same agent session. The first two find the session's own `claude` above them. The third starts a cargo of its own.
- `the_boards_wire_reads_are_the_same_bytes_without_the_layer` compares two reads whose rank counts the item's age in
  seconds, so it fails when a second passes between them. It passed 14 of 15 repeats, and 12 of 15 on the base commit.
- `workflow_service_ordinary_socket_config_pins_rework_restart_and_offline_completion` ran out of time under load. It
  passed when run again.

The cutover test that failed under agent sessions is deleted with the tool.

## For the update

This is one way: the build before this one refuses a schema 75 file.

1. Have about 1 GB free. The migration writes a full backup first.
2. Stop the old daemon before the new build first opens the file. A `--stream` or stdio session started from the new
   build would migrate it under a daemon that still reads the dropped tables; its engine calls would fail until it restarts.
3. After it starts, check for schema 75, compare with the table above, and look at the ten cards: at rest, no new runs.
4. Keep `farcooler.db.bak-v74` and its checksum. Going back means restoring it with the previous build, and losing
   everything written since.
