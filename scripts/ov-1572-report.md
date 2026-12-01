# ov-1572: A first move off the app can be undone

The log is [ov-1572-rehearsal.log](ov-1572-rehearsal.log), from build
`b3f8912d5` against the installed Far Cooler Canary app, build 6370
(`babd2d2d5`).

## What was wrong

The installer stops the app's daemon and then unregisters its agent. With no
earlier standalone release, any failure after the stop began returned an error
and left no runner.

## What the installer does now on a first move

1. **Before any change:** it refuses a build whose database upgrade the app's
   runner couldn't open. Otherwise it prints one recovery command.
2. **After a failure:** it unloads the standalone jobs, removes their plists,
   puts the links back, registers the app's agent again (up to three tries),
   and requires the app's own build to answer.
3. **If it's killed:** the printed command does the same by hand.

## Results

| Measure | Result |
| --- | --- |
| New runner never answers | Old runner answered again with no person involved |
| Time with no runner, failed move | 30.7 s |
| Time with no runner, successful move | 1.0 s |
| tmux panes and a stand-in agent | Same pane and process IDs, still writing, after all three moves |
| Installer killed, then the printed command | Old runner answered again |
| Database | Same inode throughout; schema and floor 71 |
| Failed new runner's effect on the database | None: bytes and SQL dump identical |

- **File count:** 9 before the first attempt and 11 after it. The two added
  files are the installer's `landing-update.lock` and
  `landing-update-waiters.lock`. It stayed 11 after that.
- **Database checksum:** it differs between a serving runner before a move and
  one after it. The only table with changed rows is `check_in_instance`, which
  records the daemon instance that's running. The log has both checksums for
  each move.

## Database migrations

**None exists between the app's build and the build tested.** Both use schema
71. The migration sources don't differ between `babd2d2d5` and this branch, and
the new daemon served the app build's database without moving its schema.

That says nothing about a later published build, so the installer checks every
first move. It takes the database's schema to be the app runner's. The
rehearsal's first phase lowers that number by one, and the installer refuses
with the app's runner untouched. It refuses rather than warns, because no
recovery command could undo such an upgrade.

## What this doesn't show

- **macOS ServiceManagement.** The fixture's app executable loads and unloads a
  plist with `launchctl`. Nothing here shows that the real app's second
  registration is accepted without approval in System Settings. If macOS asks
  for approval, automatic recovery fails and says so. The printed command ends
  in the same registration, so it would need that approval too.
- **A real agent.** The agent is a shell loop in a tmux pane.
- **A copy of the live data folder.** The app build's own daemon made the
  rehearsal's data folder in the scratch home. The live folder wasn't read.
- **Release binaries.** The new runner is a debug build with scratch labels,
  compiled in. A build without those variables keeps the real labels.

## Other checks

- `cargo test -p farcooler-cli standalone_`: 13 passed.
- `cargo test -p farcooler-store compat`: 7 passed.
- Clippy on the three changed crates exits 0.
- `mac-runner-package-test.py` passes.
- `mac-runner-handoff-test.py` (update and rollback) passes. It ran with its
  labels replaced by scratch ones in memory, because as committed it uses the
  real labels.
- One existing test could fail when another test spawned a process while it
  held a lock. It now unlocks explicitly.
