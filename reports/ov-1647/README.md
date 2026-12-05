# ov-1647: The move accepts hooks that call the CLI link

The owner's dry run on Dec 5 refused the move. The engine's pinned hooks run
`~/.local/bin/farcooler-canary`, because the app's runner runs as
`~/.local/bin/farcoolerd-canary` and names the CLI beside it. The move points
that link at the standalone runner's CLI, but the check compared the literal
path and refused it.

## Rehearsal

`scripts/mac-runner-first-move-rehearsal.py` now runs the fixture app's runner
through the daemon link, as on the owner's Mac. Before any phase, that runner
pins Codex's hooks itself (`workflow get --full`, asked from its own pane). The
pinned file runs `$SCRATCH/m/.local/bin/farcooler-canary`.

- **This branch** ([rehearsal.log](rehearsal.log)): all six phases pass with
  that file in place. That covers the dry run, the move, and one
  `runner update` from the standalone CLI.
- **Its parent, fbde60ab3** ([rehearsal-before-fix.log](rehearsal-before-fix.log)):
  the same script stops at phase 1 with the owner's refusal ("The standalone
  runner couldn't run the hooks the engine's agents use …").

Both runs left the real account unchanged: `~/Library/LaunchAgents`, the app
agent's pid, and no real standalone job in either domain.

The rehearsal was stale after ov-1641. It looked for the standalone job in
`user/<uid>` and expected the login helper's plist after a move. It now looks
in `gui/<uid>` and expects no helper.

## An engine step through the link

The rehearsal's agent is a shell loop, so a daemon test covers the engine step:
`ov_1647_a_step_under_the_standalone_runner_hears_hooks_through_the_cli_link`
in `coding_native_tests.rs`. The app's writer pins the settings, run as a
daemon launched through the link. A native build step then runs under a runner
whose own CLI is the standalone runner's `current/` CLI. The step's gating
PreToolUse runs the pinned command through the link and reaches the step. The
step answers with the manager's direction and passes. Without the runtime
change, the step is refused with "native Claude hooks need prompt, stop, and
synchronous gating PreToolUse", as every step was after the Dec 4 move.

## Not shown here

- A real engine step under a launchd-run standalone runner on this Mac. That
  needs the owner's move.
- That the bytes match the owner's live
  `workflow-claude-hooks-2d5cd92f253a424a.json`. That file came from build
  6598. The tests write theirs with this tree's writer, and the command
  grammar the check reads (`'<cli>' hook --agent … --socket …`) is the same in
  both.
