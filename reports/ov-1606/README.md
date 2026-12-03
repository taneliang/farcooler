# ov-1606: This Mac runs the standalone runner

The owner decided on Dec 3 that the builder rehearses the move and the owner
runs it. This lane didn't touch the live app, its tmux servers,
`~/Library/LaunchAgents` or `~/.local/bin`. **None of the three acceptance
lines is met on this Mac yet.** Each one needs the owner's run below.

The log is [rehearsal.log](rehearsal.log). It's from this branch against the
installed Far Cooler Canary app, build 6527 (`fe9b47bf1`). The rehearsal ran
twice in a row and passed both times.

## What changed

- **A dry run.** `install-mac-runner.sh --dry-run --migrate-app …` verifies the
  download and runs every check the move runs. It then prints the build, each
  link's old and new target, which LaunchAgents it would write, and the
  recovery command. It takes no lock, creates no runtime folder, stages no
  release and stops nothing. With the app open, it says to quit the app
  instead of refusing.
- **A race in the move, fixed.** The app's unregister call returns before
  launchd drops the job. Under load (average 22), the move then still saw the
  app's agent listed. It failed with "The app still owns its LaunchAgent" and
  rolled itself back. That happened in two runs in a row, at different phases.
  SMAppService unregisters asynchronously too, so the owner's real move could
  hit it. The move now waits up to 10 seconds for the job to leave launchd.
- **The rehearsal covers more.** It now includes the dry run (phase 4) and one
  `runner update` from the standalone CLI the move linked (phase 6).
- **`scripts/mac-runner-panes.sh`** lists every live pane on this Mac, for the
  before-and-after record. It covers the runner's own tmux server and each
  engine agent's `farcooler-workflow-*` server. Those servers are found from
  running processes, because their socket folder holds 26,316 dead sockets.
  The script is read only.

## Rehearsal results (second run)

| Phase | Result |
| --- | --- |
| 1. Build that would upgrade the database past the app's runner | Refused; nothing changed |
| 2. New runner never answers | App's runner back on by itself; 31.2 s with no runner |
| 3. Installer killed, then the printed command | App's runner answering again |
| 4. Dry run with the app open | Printed the plan and "Quit Far Cooler Canary"; old runner, links, plists, releases, app probes and database unchanged |
| 5. Good move | 1.6 s with no runner; standalone job answers |
| 6. `runner update` once | 900002 to 900003; 1.3 s with no runner; a second run reports it up to date and leaves the runner alone |

- **Panes:** after phases 2, 3, 4, 5 and 6, both tmux panes (`%0` and `%1`)
  had the same IDs and process IDs. The stand-in agent kept its pid and kept
  writing.
- **The real account:** checked at the end of each run, it was unchanged:
  the `~/Library/LaunchAgents` names and times, the app runner's pid, and no
  real standalone job.
- **The one file the dry-run phase added:** `app.sock.lock`. The rehearsal
  creates it to stand in for an open app. The installer doesn't create it.

## What this doesn't show

- **macOS ServiceManagement.** This is the same gap as ov-1572: the fixture
  app loads and unloads a plist with `launchctl`.
- **Engine agents.** The rehearsal's agent is a shell loop in the runner's
  tmux server. On this Mac, engine agents run in their own
  `farcooler-workflow-*` tmux servers, which launchd adopts (parent pid 1).
  They run from the app bundle's `farcoolerd --native-hold`. The move stops
  neither, and their mailbox waiters (`hook wait`) poll files, not the daemon
  socket. The new daemon picks up in-flight engine steps through the same
  restart path as every app update. That restart path wasn't rehearsed here.

## For the owner

**Wait for these to land and publish first.** The dry run and the race fix
are part of the runner build the installer downloads. The canary feed serves
build 6534 today, which has neither. Run this once a build from a commit with
ov-1606 is in the feed.

From an up-to-date checkout of `main` on this Mac:

```sh
# 1. Record the panes.
scripts/mac-runner-panes.sh > ~/ov-1606-panes-before.txt

# 2. See what the move would do. This changes nothing.
./scripts/install-mac-runner.sh --dry-run --migrate-app "/Applications/Far Cooler Canary.app"

# 3. Quit Far Cooler Canary (⌘Q), then move. Keep the command it prints.
./scripts/install-mac-runner.sh --wait --migrate-app "/Applications/Far Cooler Canary.app"
```

**What it changes:**
- It writes `~/Library/LaunchAgents/com.farcooler.daemon.canary.standalone.plist`
  and `com.farcooler.daemon.canary.bootstrap.plist`.
- It points `~/.local/bin/farcooler-canary`, `farcoolerd-canary` and
  `~/.config/farcooler/canary/bin/farcooler` at
  `~/.local/share/farcooler-runner-canary/current/`.
- It unregisters the app's agent.

The database, install ID, tmux server and SSH enrollment stay as they are.
`--wait` lets in-flight landing checks and pushes finish first.

**To undo it:** if the move fails, it undoes itself. Otherwise, run the
command it printed. That command unloads both standalone jobs, removes their
plists, puts the links back and registers the app's agent again. Then open
the app.

**What to check after:**

```sh
launchctl print "user/$(id -u)/com.farcooler.daemon.canary.standalone" | grep -E 'state|pid'
readlink ~/.local/bin/farcooler-canary ~/.local/bin/farcoolerd-canary
~/.local/bin/farcooler-canary status        # daemon build = the standalone build
scripts/mac-runner-panes.sh > ~/ov-1606-panes-after.txt
diff ~/ov-1606-panes-before.txt ~/ov-1606-panes-after.txt && echo "Same panes"
```

The diff can also list engine agents that started or finished on their own
in the meantime. A pane that was there before and after must keep its ID and
pid.

**Then, once a newer build is in the feed:**

```sh
~/.local/bin/farcooler-canary runner update --wait
scripts/mac-runner-panes.sh | diff ~/ov-1606-panes-after.txt - && echo "Same panes"
```

Keep the app bundle on disk. Existing panes and agent hooks still call
`/Applications/Far Cooler Canary.app/Contents/Resources/farcooler`. ov-1547
removes the app later.
