# ov-1757 · Web: one ticket page with Activity, Terminal, Brief and Changes

This builds ov-1751's ticket page (`../ov-1751/ticket.html`). It replaces the board's ticket page, the detail sheet, and the Terminals page for any agent that works a ticket. `board-screen.ts`, `detail.ts` and `detail-view.ts` are deleted.

## Screenshots

Each pair shows ov-1751's drawing on the left and the built page on the right. The built side is the app's own page, terminal and review over a scripted runner.

| | Light | Dark |
|---|---|---|
| Activity, 1280 | [light](compare-ticket-1280-light.png) | [dark](compare-ticket-1280-dark.png) |
| Activity, phone (390) | [light](compare-ticket-phone-light.png) | [dark](compare-ticket-phone-dark.png) |
| Terminal, 1280 | [light](compare-terminal-1280-light.png) | [dark](compare-terminal-1280-dark.png) |
| Terminal, phone | [light](compare-terminal-phone-light.png) | [dark](compare-terminal-phone-dark.png) |
| Brief beside Activity, 1600 | [light](ticket-1600-light.png) | [dark](ticket-1600-dark.png) |

`brief-*` and `changes-*` are the other two tabs, which ov-1751 describes but doesn't draw. `app-ticket-1280-light.png` is the whole app over the fake daemon.

To redraw them, in `services/web`: `WEB_WASM_DIR=<built wasm> node test/browser/walk-ticket.mjs page --part ticket-glacier --shots DIR`.

**Differences from the drawing:**
- **No paperclip in the composer.** It sends text. The orchestrator pane's composer takes files since ov-1895 and shares this one's code (`Composer.tsx`), so the ticket's could take them too; that is left for its own ticket, since a note can't carry files.
- **A failed call has the red glyph**, where the drawing keeps the terminal icon, so a failure shows without reading its output.
- **A call's files are one mono run**, cut with an ellipsis when they don't fit: each call is one line.
- **Stop is in the phone's head too.** The drawing has only ⋯ there.

## Choices the ticket left open

- **The tab is in the URL** (`tab`), so Back, a reload and a copied link return to it. An old `review=changes` link still opens the changes.
- **A ticket with several agents shows one at a time.** `task dispatch --again` starts a second, and failed ones stay listed. The page shows the newest running agent, else the newest stopped one. A row in Agents, a `terminal=` link and a question's Open Terminal each open the agent they name. The choice is in the URL (`agent`), the sidebar marks it, and the thread, Terminal, composer, Stop, Rename, Close and Restart all act on it. Opening the Terminal tab fixes the choice, so a new agent can't take the keyboard.
- **An agent's terminal opens on its ticket.** Agents with no ticket, lost agents, and shells keep the Terminals page until ov-1760.
- **A ticket on a runner behind the one in front** opens the same page with Activity and Brief only. Its agent's thread isn't read from here, so its Activity is its notes and questions.
- **A question on the open ticket is answered on the page**, and is one line in the orchestrator's pane, so it is drawn as a card once.

## How it reads

The topics, and what re-reads each, are in `services/web/src/client/ARCHITECTURE.md`, "A ticket's page". In short: the page and its newest 50 notes on open and on that ticket's own event, older notes 100 at a time, the agent's thread as the pane reads the orchestrator's, and the changed-file count apart. Nothing is read on a clock.

## After the rebase onto ov-1895 and ov-1897

- **A call's answer** is ov-1895's `detail.result`; this ticket's own `output` field, the same text, is gone. The Activity still opens a call to its answer alone, where the pane also shows its input and its diff.
- **The Activity draws replies as Markdown and sent files as files**, with the pane's own parts (`RowBody`). `ticket-glacier` has a case for it.
- **The pane's attachments moved into the shared `Composer`**; only the pane turns them on.

## Checks run

- **ov-1754's gate check**, `budget-check.mjs --counts`: within budget. It measures the Board and the thread, not this page. This page's own counts are in the next line's walk.
- **`walk-ticket.mjs page`**, with the new `ticket-glacier` part: 19 cases, among them two running and two stopped agents on one ticket, fewer than 80 Activity rows in the DOM over a 900-row history, one changed line redrawing only itself, no bytes in 6 idle seconds, and no terminal attached before its tab opens or after it closes.
- **`review-check.mjs`** against a real session: files, diff limits, comments, reviewed marks, reload and approval.
- **Daemon walks**: needs-you, chat, join, device. **Runner walks**: ticket and reconnect, on a real runner. An idle page received 760 bytes a minute (budget 2,048).
- `layout-check`, the needs-you and chat page walks, `npm test`, the workflow tests, the core's and the web crate's Rust tests, and the Glacier, token and shared-core lints.

Not run: the join and device runner walks, the `pins` and `passkey-keep` dist walk, WebKit and Firefox, and the full timed budget run, which the Perf workflow does.

The budget check's `--client today` is removed, since the Board it measured is gone. Its numbers are in ov-1754's report. `board-part.mjs` went with the old page; `ticket-glacier` and `review-check` hold what still applies.
