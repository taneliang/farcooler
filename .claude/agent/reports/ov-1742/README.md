# The Glacier shell, sidebar and keyboard map · ov-1742

Step 2 of the Glacier UI: the app's frame from ov-1751, built on ov-1741's components and ov-1754's data plan, so each screen ticket only fills its page. The code is `services/web/src/client/glacier/shell/`; how it fits is in `ARCHITECTURE.md` ("The frame").

`node test/browser/frame-check.mjs [DIR]` (in `services/web`) drives it in Chromium over the real stylesheets, under the app's strict style policy, and writes the screenshots below to DIR. It runs in CI's web-tests job after the budget check. Both are green.

## What was built

| Acceptance item | Where |
|---|---|
| Sidebar 232 px; a 72 px rail from 1100 to 1279; the page; the pane at 456 px; the Agents list that replaces Terminals | `shell/Sidebar.tsx`, `shell/Shell.tsx`, `glacier/shell.css`; `select/layout.ts` (the widths) |
| The pane's four modes: docked, folded to a rail (⌘⇧J, remembered), an overlay sheet (⌘J), taking over (first run, phone); a phone tab bar | `shell/Pane.tsx`, `shell/TabBar.tsx`, `paneMode` in `select/layout.ts`; `store.ui` and `Actions` |
| F6 regions, tab stops, G then a key, ⌘K reaching every screen, ⌘[ back | `shell/keys.ts`, `shell/focus.ts`, `shell/commands.ts`, `shell/navigator.ts` |
| The shared store and virtual list, used by the sidebar's Agents list; the gate check passes | an `agent` entity and an `agents:<workspace>` topic in the store; `VirtualList` in the sidebar. `budget-check.mjs`: within budget |
| Runs in the Electron window: a draggable title region, traffic lights centred on the rail, no reload on navigation | `shell/desktop.ts`, `shell/navigator.ts`, `shell.css` |
| Screenshots at 1100, 1280, 1600 and phone, light and dark | `screens/` here |

## Screenshots

Each is the frame at that width over Far Cooler's own board from ov-1751's mock, with the Electron hooks on (so the top strip is empty where the traffic lights go). `frame-1280-pane-folded-light.png`, `frame-1280-sheet-light.png`, `frame-1280-first-run-light.png` and `frame-palette-light.png` show the pane's other modes and the palette.

| | Light | Dark |
|---|---|---|
| 1280 | ![](screens/frame-1280-light.png) | ![](screens/frame-1280-dark.png) |
| 1100 (the rail) | ![](screens/frame-1100-light.png) | ![](screens/frame-1100-dark.png) |
| 1600 | ![](screens/frame-1600-light.png) | ![](screens/frame-1600-dark.png) |
| Phone, 390 | ![](screens/frame-phone-light.png) | ![](screens/frame-phone-dark.png) |

## What the check holds

- **Widths.** Sidebar 232, page 584 and pane 456 at 1280; the sidebar 72 and the page 564 at 1100, 1279 and back; the heads of the sidebar, page and pane all 48 px.
- **Pane.** Folded by ⌘⇧J to 48 px with the orchestrator's one glyph and its question as the tooltip, and still folded after a reload. Below 1100 it starts folded; ⌘J opens a 456 px sheet with a shadow and puts focus in the composer; Esc, or a click on the page, closes it; the dock button appears only where there is room. First run: no page, no head, the thread keeps its 456 px measure.
- **Phone.** Needs you, Board, Home, Landings in a 44 px tab bar at the bottom edge; the orchestrator is Home; the Board tab stays lit under an open ticket.
- **Keyboard.** F6 and ⇧F6 go sidebar → page → pane; Tab has one stop in the sidebar and then goes page head, list, pane head, thread, composer; arrows walk the sidebar's items, the Agents list and the foot; G I / B / P / L go to the screens; ⌘K reaches every screen, agent and workspace; ⌘[ goes back; ⌘J goes to the composer and back to where you were; G typed in the composer is a letter; off a Mac a terminal keeps Ctrl+K and Alt+Shift+K still opens the palette.
- **Lists.** 3,007 agents draw fewer than 60 rows; one agent changing makes at most 12 DOM changes; the page reads nothing from the runner while idle.
- **Electron.** The sidebar's top strip and the page and pane heads are `-webkit-app-region: drag`, their buttons `no-drag`; the frame asks for the lights at x = 16 beside the full sidebar and x = 10 on the rail (x + 26 = 36 = half of 72); no navigation reloads the page.
- No console error and no CSP violation in any of them.

`test/glacier-shell.test.ts` holds the same rules without a browser: the widths and `paneMode`, every key in the map in all three contexts, the palette's commands, the navigator against a fake History API, F6's order, and what is remembered.

## Decisions taken without asking

- **The old shell is not swapped out yet.** `app.ts` still mounts `shell/shell.tsx`, and most of its pages are parked legacy DOM. Replacing it means hosting those in the frame's page slot and moving `app.ts`'s boot onto `mountGlacierShell`. ARCHITECTURE.md's migration table gives that to ov-1760. The frame is a mountable root with its own check; its stylesheet (`glacier.css`, `shell.css`) is in the bundle but draws nothing until it is mounted.
- **The core's projections are not in `crates/client` yet.** ov-1754 expected this ticket to add them. The frame takes every word as `ShellWords` and the agent entity carries the core's flags, so nothing in `glacier/` carries copy or compares a status word (`shared-core-lint` is at zero for it). The words and the agent, ticket and group rows come from the check's harness until the Rust projection exists.
- **Glacier imports the design system.** ov-1754's rule said nothing in `glacier/` imports the rest of the client. The frame needs ov-1741's components, so the lint lets the `shell`, `screens` and `app` layers import `src/client/ui`, and nothing else. It has self-tests.
- **⌘\ at 1280 and up folds the sidebar** to the rail and remembers it; below 1280 it opens the full sidebar over the page, as ov-1751 says. ov-1751 only drew the second.
- **Home is a route** (`?view=home`), the phone's default. A desktop window shows the Board for it, since the pane is already beside it.
- **The pane's urgent glyph is the orchestrator's own row** (`urgent` from the core) rather than something the shell works out from the thread, because the thread is ov-1743's.
- **Esc is heard before the page does** (a capture listener). Base UI's tooltip answers Esc and stops it, so the sheet and the overlaid sidebar would not close with focus on a control that has one. An open dialog or menu still takes Esc first.
- **The Electron wrapper is not in this repository.** The shell only declares what it needs from it (`shell/desktop.ts`: the platform and `setTrafficLights`); `window.farcoolerDesktop` is the contract for ov-1740 §5's follow-up.
- **The dock button is hidden below 1100 px**, where there is no room to dock.

## Not done

- The core's projection of agents, groups and the shell's words in `crates/client` (above).
- Swapping `app.ts` onto the frame (ov-1760).
- The page's own heads and lists are the skeleton's Board and plain placeholders; ov-1755 to ov-1759 fill them. The list's keyboard focus draws ov-1754's ring where ov-1746 draws a selected fill; that is the list's and was left as it is.
