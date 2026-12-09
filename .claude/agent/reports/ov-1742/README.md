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

- **The old shell is swapped out; the old pages stay in the frame's slots.** `app.ts` boots the frame (`client/glacier-host.tsx`) in place of the old sidebar, navigation and page head. The pages Glacier draws no screen for yet (status and enrollment, Needs You, the Board, the Plan, Terminals, the old orchestrator pane, the account's controls) are the frame's page and pane slots' content (`shell/shell.tsx`: `LegacyPage`, `LegacyPane`), and ov-1760 moves each over. Navigation goes through the frame's `Navigator`; the old pages follow with a `follow` handler that replaces rather than pushes.
- **What the old sidebar held that the frame has no place for stays in the page's foot** until ov-1760: the runner's health (`#runner-health`, `#runtime-health`), the runner switch when there are several, the runners this browser is not set up on, Add Runner and Devices, and the Terminals, Engine, Workflow, Commands and Orchestrator buttons. On the Terminals page the old terminal list (its Recover buttons, Unavailable Terminals and the workspace link) is a strip above the terminal. The Agents list is the sidebar's; opening an agent with no ticket opens its terminal.
- **The workspace is switched through the palette** (⌘O), which replaced the old sidebar's select; its options are the workspaces' labels, with no waiting count. The frame says which it shows in `data-workspace` on `.g-shell`.
- **The core's projections are in `crates/client`.** `glacier_shell.rs` projects the frame's words, the agents (from `terminal.list` and Needs You) and Needs you; `crates/web` exports them as `glacierWords`, `glacierAgents` and `glacierNeeds`. `client/glacier-link.ts` is the `PushLink` over the browser's `WebRunner` that reads them, each topic again only on the events that touch it. Nothing in `glacier/` carries copy or compares a status word (`shared-core-lint` is at zero for it).
- **The Needs you count is the browser's, over every runner it is connected to and every workspace**, as the old bar's fleet count was (`runnerLink` takes the runners beside the one in front and reads the union; it hears only their `needs_you_changed`). The Needs You page still lists the picked workspace's rows.
- **On a phone, a page the frame has no screen for is the page, not Home.** A URL with no `view` (Terminals, Engine, Workflow, a card from Needs you or the Plan) shows the old page; the Home tab, which writes `view=home`, shows the orchestrator. The tab bar has no Plan: on a phone it is reached by G then P or the palette.
- **The browser checks drive the mounted frame.** `test/browser/frame-steps.mjs` holds the steps they share: picking a workspace through the palette, going to Needs you, Board and Plan through the frame's links, and reading the Needs you count. `csp-check`, `rtc-walk`, `join-walk`, `local-workday`, `work-check`, `board-check` and `screens-capture` use it.
- **Glacier imports the design system.** ov-1754's rule said nothing in `glacier/` imports the rest of the client. The frame needs ov-1741's components, so the lint lets the `shell`, `screens` and `app` layers import `src/client/ui`, and nothing else. It has self-tests.
- **⌘\ at 1280 and up folds the sidebar** to the rail and remembers it; below 1280 it opens the full sidebar over the page, as ov-1751 says. ov-1751 only drew the second.
- **Home is a route** (`?view=home`), the phone's default. A desktop window shows the Board for it, since the pane is already beside it.
- **The pane's urgent glyph is the orchestrator's own row** (`urgent` from the core) rather than something the shell works out from the thread, because the thread is ov-1743's.
- **Esc is heard before the page does** (a capture listener). Base UI's tooltip answers Esc and stops it, so the sheet and the overlaid sidebar would not close with focus on a control that has one. An open dialog or menu still takes Esc first.
- **The Electron wrapper is not in this repository.** The shell only declares what it needs from it (`shell/desktop.ts`: the platform and `setTrafficLights`); `window.farcoolerDesktop` is the contract for ov-1740 §5's follow-up.
- **The dock button is hidden below 1100 px**, where there is no room to dock.

## Not done

- An agent's ticket comes only from Needs You items, so the ticket page's sidebar highlight (`agentOfTicket`, ov-1751 §4) works only for an agent that is asking. Taking it from the task/terminal link is a screen ticket's (ov-1757), where the ticket page knows its terminal.
- Moving the old pages out of the frame's slots, and the Agents list's groups, are ov-1760 and the screen tickets'. The projection has the orchestrator, agents and shells, not groups.
- The page's own heads and lists are the skeleton's Board and plain placeholders; ov-1755 to ov-1759 fill them. The list's keyboard focus draws ov-1754's ring where ov-1746 draws a selected fill; that is the list's and was left as it is.
- The pane folds to its rail (`Actions.holdPane`) while the old Terminals page is hosted (ov-1751 §4). The ticket page's Terminal tab does the same when ov-1757 builds it; it has no tab to hold on yet.
- **First run in the app is a workspace with nothing in it yet:** no orchestrator and no terminals (`hasTerminals` in the old store, `initFor` in `glacier-host.tsx`). It takes over only the landing (Terminals, no terminal or `view` named). A workspace with terminals and no orchestrator keeps its landing, because the old Terminals page and its foot hold what the frame has no place for yet (the terminals, the runner's health, Commands, Devices). Until the pane draws first run's words and asks, which is ov-1743's thread, an empty workspace's takeover shows the old side pane, and New Terminal is under Commands on any chosen screen (Needs you, Board, Plan).
