# ov-2113: switch workspace in the app

The Board and the orchestrator now show the workspace's name, and tapping it lists the runner's workspaces. From the first workspace's Board to
the second's takes **2 taps**, at 390 px and on iPhone Duo folded and open. Not yet tried on an iPhone.

| The list | The second's Board | Its orchestrator |
|---|---|---|
| ![](shots/390-workspace-13-the-list.png) | ![](shots/390-workspace-15-its-board.png) | ![](shots/390-workspace-17-its-orchestrator-s-pane.png) |

## What was checked, and how

| Asked for | Shown by |
|---|---|
| The name is on both screens and opens a list; a choice changes both | `app-walk.mjs`'s `workspace` flow, from the Board and from the orchestrator |
| Remembered per runner | The same flow opens the app again and lands on the second workspace. `remote.test.mjs` covers two runners, another account and signing out |
| Never "Main, Main" | The walk's two workspaces are both called Main: "Main · workday" and "Main · side-project". Two repositories with one name also get their ticket prefix (a test in crates/client) |
| A tapped notification opens its own workspace | `notices.test.mjs` and `runner.test.mjs`, with a tap before and after the connection. **Not walked:** the browser this runs in gets no notifications |
| 2 taps | The walk counts them |

The walk ran in headless Chromium against a real throwaway runner, with ov-2104's stand-ins for the phone's own parts.

## Worth knowing

- **The runner needs this update too,** for one kind of notification. "The orchestrator is waiting for you" never said which workspace it was from. It does
  now, and until the owner's runner has it, tapping one opens the orchestrator of the workspace the app is on.
- **Landings follows the choice** but doesn't show the name, which the ticket didn't ask for.
- **An open ticket keeps its agent when you switch beside it.** That is ov-2114's work: a ticket finds its agent by its link to the ticket, whatever
  workspace the app is on.
- **A workspace made while the app is connected** is in the list after the next connection.

## Left for a phone

1. Switch from the Board, and from the orchestrator beside a page on the open Duo. Is the name whole, at your text size?
2. With the app closed, tap a notification about another workspace. Does it open that one?
3. VoiceOver on the name, and on the list.
