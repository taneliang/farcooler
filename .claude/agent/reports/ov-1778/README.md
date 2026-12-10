# Glacier shows only Glacier · ov-1778

The owner's screenshot of `#page=terminals` (Dec 9) showed the old app inside and under Glacier's frame. These are
the same page before and after, on a state like the owner's runner: ten orchestrator terminals in the workspace
(four running, six exited), fifteen lost agents, two old tickets that failed (ov-788, ov-1021), one live agent, one
shell, and 60 items waiting.

`services/web/test/browser/owner-capture.mjs` makes them. The Agents list and the frame's words are the built
core's own answers for that state (`glacierAgents`, `glacierWords`), so "before" was captured in a checkout of
5f8b11889 (ov-1742's last commit) against that commit's wasm, and "after" in this branch against its own.

| | Light | Dark |
|---|---|---|
| Before, 1280 | [before-1280-light.png](before-1280-light.png) | [before-1280-dark.png](before-1280-dark.png) |
| After, 1280 | [after-1280-light.png](after-1280-light.png) | [after-1280-dark.png](after-1280-dark.png) |
| Before, 390 | [before-390-light.png](before-390-light.png) | [before-390-dark.png](before-390-dark.png) |
| After, 390 | [after-390-light.png](after-390-light.png) | [after-390-dark.png](after-390-dark.png) |

Where the old footer's controls went, at 1280 light: [the runner's sheet](after-1280-light-runner.png),
[Settings](after-1280-light-settings.png), [the lost terminals](after-1280-light-lost.png) and
[the palette](after-1280-light-palette.png).

The lost terminals' sheet above is the owner harness's state, which fills the list itself. The same sheet filled by
the app on a real runner (csp-check's workday walk, `--screenshots`): 1280 [light](after-1280-light-lost-real-runner.png)
and [dark](after-1280-dark-lost-real-runner.png), 320 [light](after-320-light-lost-real-runner.png) and
[dark](after-320-dark-lost-real-runner.png). Recover closes the sheet, and so does the last lost terminal coming back.

## What changed, by the owner's five points

1. **The sidebar lights the page shown.** `#page=terminals` (the landing, and every old link to it) is the Board
   now, so Board is lit because the Board is shown. A terminal opened from Agents lights its row and no screen; the
   Engine lights Landings; Workflow Runs and a card light nothing.
2. **The Agents list.** One row per live agent, by its name (the terminal's title, which carries its ticket key);
   one orchestrator. Exited, failed and lost terminals are not agents. `crates/client/src/glacier_shell.rs`.
3. **Lost terminals** are one line at the foot of Agents ("15 lost terminals"), which opens their sheet with
   Recover on each. On a phone, the palette's "Lost Terminals".
4. **The old Terminals page chrome is gone**: no Workspace Link, no terminal strip, no page head over a terminal.
   A terminal opened from Agents still shows with its own bar (name, state, Rename, Close, Chat / Raw Terminal),
   which is where its raw terminal is. The orchestrator pane is ov-1743's and was not touched.
5. **The footer is gone.** Runner picker, health, Not in This Browser, Add Runner and Devices are in the runner's
   sheet (the runner at the sidebar's foot, ov-1751 §5); the account, Web Push, Account, Saved Copies and Sign Out
   in Settings (⌘,); the Needs you count stays on the sidebar item; Engine is Landings; Workflow Runs, Commands,
   New Terminal, Orchestrator, Add Runner, Devices and the runner are in the palette (⌘K, and Search on a phone).
