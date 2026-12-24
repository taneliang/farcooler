# ov-2125: native tests, one app export at a time

The native tests and `local/publish.mjs` now run `expo export` through one file, `services/native/scripts/one-export.mjs`. One export runs at a time on a machine,
whatever worktree asked, with `--max-workers 2`. Tests that need the same export of an unchanged tree share it.

## Before and after

The whole of `npm test` on carson, Dec 23. Every run passed.

| | Exports run | Time in exports | Total time | Tests passed / skipped |
|---|---|---|---|---|
| Before, empty Metro cache | 7 | 150 s | 177 s | 241 / 10 |
| After, empty Metro cache | 5 | 140 s | 167 s | 249 / 10 |
| Before, full Metro cache | 7 | 102 s | 154 s | 241 / 10 |
| After, full Metro cache | 5 | 87 s | 114 s | 249 / 10 |
| After, run again with nothing changed | 0 | 0 s | 58 s | 249 / 10 |

- **"Before" is not the old behavior at full speed.** Running that would have been the overload itself. The old tests ran with their exports queued and held to two
  workers by a stand-in `npx`. So the table shows what sharing saves, not what queueing costs.
- **Treat the times as rough.** Other agents were working on carson, and each row is one run. The counts are exact.
- **One more "after" run is left out:** 260 s, all passing. Another worktree still had the old tests, and ran four exports at once beside it. Load reached 66.
- In the runs in the table, the highest 1-minute load was 20 to 30, for the whole machine with the other agents' work.

The same checks still run: every test of before is there by name, and 10 are new (`test/one-export.test.mjs`).

The table is from before the turn moved to `/etc/machine-id` (below), when 8 were new. Run again once after that, with the Metro cache as it was found and two more exports
queued beside it: 5 exports, 167 s, 251 passed, 10 skipped.

## Which exports

| Export | Before | After |
|---|---|---|
| Test build, Android | 3: the page lock's pages, and two publishes in its walk | 1, shared, also with the next row |
| Test build, Android and iOS | 1 | 1, iOS only |
| Normal build, Android and iOS | 1 | 1 |
| The Board list's page | 1 | 1 |
| The tab bar's page | 1 | 1 |

## How it works

- **The turn** is a file lock on `/etc/machine-id`, which is only read. The kernel gives it back when the export ends, even if the test was killed.
- **Agent reviews take the same turn.** Each command of a review has its own empty `/tmp`, home and `/run`, so the first version's lock in `/tmp` was a different
  file in each. `/etc` is the machine's own in all of them. The git common folder would not do: another clone, or the checkout `sign.mjs` makes, has its own.
- **Checked with the real lock:** two commands with a `/tmp` of their own, set up in `bwrap` as a review's are, asked for a turn while `npm test` was exporting.
  Both said they were waiting, then ran one after the other. Their expo was a stand-in that waits 5 s. A test does the same with a lock of its own.
- **A waiting one says so,** at once and every minute, with what it will run next. On Linux it names the export it waits for, its folder and its process.
- **A shared export** is kept by the content of everything Metro can read: the app, `glacier-core`, the web client, `proto`, the core's wasm, and the settings.
  Packages count by size and time. A file changed while an export runs means that export is not shared. Only the last tree's exports are kept.
- **A release never uses a shared export.** `publish.mjs` shares only for a test build, and only when a test asks.

## What it does not cover

- **Which export, from inside a review:** a review sees no process outside it, so a waiting one says only "another export on this machine". So does one on macOS.
- **macOS has no `/etc/machine-id`,** so the turn is on `/etc/hosts` there. That was not run on a Mac.
- **Sharing between a review and the rest:** they wait for each other, but a review keeps its shared exports in its own build or cache folder.
- **Worktrees from before this change** still run the old tests, without a turn, until they take it from main.
- **`npx expo export` typed by hand,** or by an agent for a walk, takes no turn.
