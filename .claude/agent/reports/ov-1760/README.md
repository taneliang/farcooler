# ov-1760: the Terminals view and the Engine sheet are gone

## What went, and where its parts are now (ov-1751 §5)

| Gone | Where it is now |
|---|---|
| The Terminals view and its list | Agents in the sidebar. A ticket's agent is its ticket's Terminal tab |
| Its head, ⋯, recovery row | The terminal's own page: crumb, name, ⋯ (Rename, Close), Recover |
| Chat / Raw switch | An agent with no ticket has Activity and Terminal tabs |
| Split pane, side pane | The orchestrator pane. Its terminal opens from its sidebar row |
| The Engine sheet | Already split by ov-1755, ov-1758 and ov-1759. Resolving a ticket's lost step is on its run in Workflow Runs |
| The old ticket detail sheet | Already gone (ov-1757) |
| Banners (update, notifications, copy, link) | One toast at a time |
| Page footer | Settings, the sidebar foot, the palette |
| Commands | The palette, and Keyboard Shortcuts at `?` |

## Choices the ticket left open

- A shell, the orchestrator and an agent with no ticket each get a page (`screens/TerminalPage.tsx`). ov-1751 gives a page only to a ticket, and these have none.
- An agent's page opens on Activity, as a ticket does.
- The orchestrator's row opens its terminal, since its thread is already the pane. A stopped one still opens the pane, which has Start.
- A healthy runner raises no toast. Only trouble does.
- The message box on an agent's page is not read-only while another client writes to its terminal. The old chat's was. A ticket's message box already behaves this way.
- Files dropped anywhere on an agent's Activity wait with its next message.

## The Engine view's Rust (sent back)

- `engine.read`, `engine.act` and `engine.decide` are gone, with `engine_page()`, its titles and drafts reads, `engine_decide()`, and in `engine_page.rs` the page, its words, the draft reading and `Landing::id()`. What the Landings menu presses with stays.
- The daemon's page tests are now `landing_repair_tests.rs`: a landing's commands are made as its ⋯ menu makes them; a ticket's run in no landing has its command built from the run.
- The real-session test decides its drafts in Needs You and closes a failed landing from its ⋯ menu. It no longer cancels a ticket's run over the session: that is the ticket page's `workflow.*` path, not this one.
- The landing is put into the engine's state by the test.
- The send-back note's text after item 3 was cut off in the brief, and could not be read from here. Items 1 to 3 are done, and this section is what item 4 showed of itself.

Checks after this: the client and CLI tests (1,293), the web tests, Clippy on the three crates, the web client's wasm check and the copy, doc-comment, file-size and daemon-layer checks pass. The daemon's tests pass 4,436 of 4,439. The three that fail ran under an agent session and are about who is calling: `a_caller_detached_under_a_claude_neither_removes_nor_assigns`, `outside_the_runner_an_agent_is_still_an_agent` and `a_person_takes_a_real_runner_from_prepare_to_ordinary_service`. None is in a file this change touches. The browser walks were not run again.

## Screenshots

Beside ov-1751's `ticket.html`: [Activity, light](activity-beside-1751-light.png), [Activity, dark](activity-beside-1751-dark.png), [Terminal, light](terminal-beside-1751-light.png), [Terminal, dark](terminal-beside-1751-dark.png).

| | 1280 light | 1280 dark | 390 light | 390 dark |
|---|---|---|---|---|
| A shell's page | [png](shell-light-1280.png) | [png](shell-dark-1280.png) | [png](shell-light-390.png) | [png](shell-dark-390.png) |
| A running orchestrator's page | [png](orchestrator-light-1280.png) | [png](orchestrator-dark-1280.png) | [png](orchestrator-light-390.png) | [png](orchestrator-dark-390.png) |
| Settings | [png](settings-light-1280.png) | [png](settings-dark-1280.png) | [png](settings-light-390.png) | [png](settings-dark-390.png) |
| A toast | [png](toast-light-1280.png) | [png](toast-dark-1280.png) | [png](toast-light-390.png) | [png](toast-dark-390.png) |

The data is the fake daemon's, so ages read as thousands of days.

Provenance: the four beside-1751 composites, the shell, orchestrator and toast shots were all retaken from 955b3cc87's code (the last commit that changed the client; the later commit only adds the walk's agent shots and this README). They come from one run of `node test/browser/walk-ticket.mjs page --part work --shots DIR` against a freshly built wasm module and `work_view_bin`. The 1280 toast is a step that runs only with `--shots`. The composites set that run's `agent-{activity,terminal}-{light,dark}-{1280,390}.png` (an agent with no ticket, `?sidebar&agent`; the sidebar's Agents list is empty there because the harness's terminals carry no ticket data) under ov-1751's `ticket.html` figures (Activity and Terminal tabs, 1280 and phone, with its theme switch set to light or dark). The Settings shots are from `node test/browser/layout-check.mjs page --part shell --shots DIR`, which also takes them only with `--shots`; they were not retaken in this round, and the Settings screen's code is unchanged since they were taken. The 390 toast and Settings pictures show five phone tabs; Settings opens from More on a phone.

## After review

- A toast on a phone sits above the tab bar. At the foot it can still cover a message box until it is dismissed.
- The connection's toast leaves with the work screen. It has no Dismiss and newer toasts wait behind it, as it holds the only Reconnect. So it can cover a message box until the link is back, when nothing could be sent anyway.
- Rename and Close with no link, or while another command runs, say "Not sent" and keep the dialog open.
- A long terminal name shortens, so its ⋯ stays on a phone's screen.

## After the third review (terminal page)

- A running orchestrator's Restart Orchestrator is in the ⋯ menu, with its confirm dialog. The framed card stays only for a lost or exited terminal (`recover.menu` from `work-screen.ts`: a restart that interrupts). A reason it is off, or a refusal, reads as a note under the head.
- The Terminal tab's bar reads `tmux · cols × rows`: the head already names the terminal, so a long name no longer wraps it (`terminalPage.bar` in `glacier_ticket.rs`).
- The crumb says Agents, where the sidebar lists these, and leaving goes back to where the page was opened from, or to the Board with no earlier place. Agents is no screen of its own.
- The shell and orchestrator screenshots above are the real client's, from `walk-ticket.mjs page --part work --shots DIR` (the fake daemon's `work_view_bin` and a built wasm module), light and dark at 1280 and 390. Every terminal page, agents and the orchestrator included, draws its Terminal tab's bar from `terminalPage.bar` (`glacier-host.tsx`), so it reads `tmux · cols × rows` with no name. The ticket page's own Terminal tab keeps the old bar.

## Rebased on ov-1898 (one sign-in for every tab)

ov-1898 fitted the split pane's attached terminals to a login that tabs share. With no split, that is gone:

- `panes.ts` stays deleted, and with it the per-tab pane share (`panesFor`, `onPanes`, a ticket's terminal taking a hidden pane's place).
- A tab is now sure of two channels (`TAB_CHANNELS`), its session's and its terminal's. So five tabs share a login, not three; a sixth signs in for itself. Keeping three would have held a channel for a split that no longer exists. `ov-1898/report.md`'s Limits describe the split client.
- The tabs walk opens seven tabs with a terminal each, against the stand-in and against the runner's real end.

On carson, every walk stage passed but two Chromium cases of `paths`: "UDP blocked, TURN over TLS" and "only TURN over UDP". The landing base c38ba4ba5, built here, fails both with the same messages. The screenshots above were not retaken.

## Rebased on 02a708529 (ov-1900, ov-1901)

Two conflicts, both where ov-1900's late-passkey handling met the split pane's removal:

- `app.ts`: the sign-in keeps `conn.connected()`, so a late passkey dials again. The pane share (`onPanes`) stays gone.
- `shared/hub.ts`: keeps `unlessLate`. The `panes` import stays gone.

Run on the rebased build: the web unit, needs and workflow tests, the crates/web tests, both type checks, the token and Glacier lints, the client's wasm check and tree check, the gate scripts' self-tests, the canary build and size gate, the Glacier budget's counts, and the browser walks. The `page` and `dist` stages, the `daemon` stages, `reconnect engines` (with `slow-passkey` in all three engines, and every `paths` case) and the `runner` stages passed.

`walk-ticket runner` failed once in `local-core`: ⌘K's palette did not show within 30 s. The part then passed twice alone, and the whole stage passed on its next run. The machine's load average was about 8. The cause was not found.

The screenshots were not retaken: neither incoming change touches these screens' layout.

## Second review: the Lost Terminals sheet and the dead code

- A refused Recover: the sheet stays open until the Recover works, and says why when it doesn't. If it was closed by hand in the meantime, a toast says it. Opening the sheet clears the last sentence. Both lost-terminal tests open it as a person does (the sidebar's line; search's command on a phone, which has no sidebar).
- Dead code: the items the review named are gone, and what the sweep found with them (`238494eae` lists it).

Run on this build: tsc, the token and Glacier lints, `npm test`, the budget gate's counts, the size gate, the client and crates/web tests, the client's wasm check and tree check, the copy, shared-core, doc-comment, file-size, daemon-layer and web-gate checks, the `walk-ticket`, `walk-needs-you`, `walk-chat`, `walk-join` and `layout-check` `page` stages, the `daemon` stages (device, chat, needs-you, join, reconnect in Chromium), `walk-device dist` and `walk-ticket runner`. All passed.

- The `runner` stage needs its binaries built with `FARCOOLER_CHANNEL=canary`, and no `FARCOOLER_*` from an agent session.
- `work-part.mjs` run on its own did not exit after its parts passed; under `walk-ticket page` it does. The cause was not looked into.
- The daemon's tests and `reconnect engines` were not run: this round changes neither the daemon nor the transport.

## Checks after the bar fix
`walk-ticket.mjs page --part work` and `--part ticket-glacier`, and `walk-ticket.mjs runner` (the workday part, with `terminals-walk.mjs`, and local-core) pass on a real runner. local-core fails only under an agent session's `FARCOOLER_WORKSPACE`; with `FARCOOLER_*` unset it passes. tsc passes.

## After the fourth review (words and alignment)

- One set of words for Rename and Close. The terminal page's ⋯ menu and dialogs are the ticket page's (`glacier_ticket.rs`): Rename terminal… and Close terminal… in the menu, Rename Terminal with the field Name, and Close Terminal. The close dialog keeps the terminal's own question, since a shell has no ticket. Recommended over changing the ticket page's words: these already had the ellipsis.
- The core's `rename` label is Rename Terminal, which the palette and the key list show, as they do with no terminal open. Its unused `prompt` is gone.
- Change Shortcuts…'s label starts on the key column (x=416 at 1280, 32 at 390, measured in Chromium).
- Restart Orchestrator, which also asks first, is left as it was: this round covers Rename and Close.

| | 1280 light | 1280 dark | 390 light | 390 dark |
|---|---|---|---|---|
| ⋯ menu | [png](term-shell-menu-light-1280.png) | [png](term-shell-menu-dark-1280.png) | [png](term-shell-menu-light-390.png) | [png](term-shell-menu-dark-390.png) |
| Rename | [png](term-shell-rename-light-1280.png) | [png](term-shell-rename-dark-1280.png) | [png](term-shell-rename-light-390.png) | [png](term-shell-rename-dark-390.png) |
| Close | [png](term-shell-close-light-1280.png) | [png](term-shell-close-dark-1280.png) | [png](term-shell-close-light-390.png) | [png](term-shell-close-dark-390.png) |
| Keyboard map | [png](keymap-light-1280.png) | [png](keymap-dark-1280.png) | [png](keymap-light-390.png) | [png](keymap-dark-390.png) |

## A terminal that is gone

A link to a terminal the runner no longer has draws the terminal page's head (the way back, "Terminal") with the core's sentence as its `g-term-note`, rather than an empty state card: it is the same page, saying what became of it. `#work-status`, still shown when no screen is drawn, now runs across the page inside `--page-pad` instead of stretching into a column. Shots: `missing-{light,dark}-{390,1024,1280}.png`, from the work part of walk-ticket (`--shots`), which also checks 768.

## The connection's toast and a refused passkey

- A refused passkey's toast says what the browser said (its error, its message, how long it took and what was asked), as the old banner's Details did (ov-1903). It is there for a Reconnect that failed and for a page that stopped at the passkey by itself. It is plain text after the sentence, as on the runners behind the front one, not a Details to open: the toast has no other room for it. Pictures: `services/web/test/stories/shots/toast/RefusedPasskey.*`, 390 to 1280, light and dark.
- A read that keeps failing is said once: dismissed, its toast stays away until a read succeeds or the words change. The runner's health toast shares that rule (`saidOnce` in `notices.ts`).

## After the fifth review (two gaps and a sentence)

- The Restart, Recover or Reconnect card has the same space over its button as under it: `.g-seat-actions` drops its top margin when nothing comes before it. Recommended over moving the state sentence into the card, since that sentence is also shown with no card.
- A refused Recover's note in the Lost Terminals sheet is as far from the terminal's row as from the sentence above it (16px).
- Once a terminal's connection has ended, the bar no longer says where typing goes, and the writer's own bar stays hidden. Both return when it is attached again. An attach that failed for the last time does the same.

The work part of walk-ticket checks all three, and takes these pictures with `--shots`.

| | 1280 light | 1280 dark | 390 light | 390 dark |
|---|---|---|---|---|
| Connection ended | [png](dropped-light-1280.png) | [png](dropped-dark-1280.png) | [png](dropped-light-390.png) | [png](dropped-dark-390.png) |
| Exited | [png](exited-light-1280.png) | [png](exited-dark-1280.png) | [png](exited-light-390.png) | [png](exited-dark-390.png) |
| Refused Recover | [png](lost-refused-light-1280.png) | [png](lost-refused-dark-1280.png) | [png](lost-refused-light-390.png) | [png](lost-refused-dark-390.png) |

## After the sixth review (three rules removed while still used)

ov-1751 does not draw Workflow Runs, so it keeps its look from before this ticket.

- Workflow Runs fills the page area again. It is a dialog opened in place, and the rule that undid the sheet's width and margin was the split pane's (`.workspace-leaf > .plan-sheet`). It is now `#work > .plan-sheet`.
- Cancel Run is outlined in `--danger-text` again, beside the filled Approve; an action of secondary weight is outlined in `--accent-text`. `workflow-view.ts` builds those class names from the action's weight, so a search for the names found no use.
- Found by comparing every class name the branch dropped from the CSS with the source: `.sr-only` had gone too, and the reconnecting spinner's words, meant for a screen reader, were drawn beside it. It is back in `shell.css`.

`layout-check.mjs page` now checks all three: Workflow Runs, on the core's golden run that awaits approval, at 390, 768, 1024 and 1280 in light and dark (shell part), and the spinner's words at 390, 834 and 1280 (frame part). Each check fails on the CSS as it was sent back. These pictures are from it, with `--shots`.

| Workflow Runs | 390 | 768 | 1024 | 1280 |
|---|---|---|---|---|
| Light | [png](workflow-approval-light-390.png) | [png](workflow-approval-light-768.png) | [png](workflow-approval-light-1024.png) | [png](workflow-approval-light-1280.png) |
| Dark | [png](workflow-approval-dark-390.png) | [png](workflow-approval-dark-768.png) | [png](workflow-approval-dark-1024.png) | [png](workflow-approval-dark-1280.png) |

Reconnecting: [390](reconnecting-390.png), [1280](reconnecting-1280.png).

## After the seventh review (an agent's page with no rows)

An agent's page opens on Activity, which was blank until the agent had said something. It now shows:

- the shared skeleton, named "Loading the conversation", until the thread is first read;
- the shared empty state, "No messages yet. Send one below.", once it is read, has no rows and no call is running. That is the old chat's sentence, kept because it says what to do; the ticket's ("Nothing has happened on this ticket yet.") would name a ticket this agent doesn't have.

Both sit where the ticket's Activity has its empty state (`.g-activity-list`), and the words are the core's (`terminalPage` in `glacier_ticket.rs`). The work part of walk-ticket checks both states, their place, and that neither is there once a row is, at 390, 768, 1024 and 1280. These pictures are from it, with `--shots`.

| | 390 | 768 | 1024 | 1280 |
|---|---|---|---|---|
| Loading, light | [png](agent-loading-light-390.png) | [png](agent-loading-light-768.png) | [png](agent-loading-light-1024.png) | [png](agent-loading-light-1280.png) |
| Loading, dark | [png](agent-loading-dark-390.png) | [png](agent-loading-dark-768.png) | [png](agent-loading-dark-1024.png) | [png](agent-loading-dark-1280.png) |
| Empty, light | [png](agent-empty-light-390.png) | [png](agent-empty-light-768.png) | [png](agent-empty-light-1024.png) | [png](agent-empty-light-1280.png) |
| Empty, dark | [png](agent-empty-dark-390.png) | [png](agent-empty-dark-768.png) | [png](agent-empty-dark-1024.png) | [png](agent-empty-dark-1280.png) |

## After the eighth review (a lost step on a ticket in no landing)

The Engine sheet was the only place a person could resolve a Provision or Build step that lost its receipt while its ticket was in no landing. The Landings menu reads only the tickets a landing holds. The run in Workflow Runs, which already showed the step as uncertain and holds its Cancel, now offers it:

- **Resolve Step**, and **Resolve Cancellation** with what the person checked, each under the sentence that says what it does. They are the engine's own offers (`engine_page::run_repairs`), so they show only where the runner would take them.
- They are sent by a new route, `workflow.repair`, not by the page's journaled actions. The journal answers a second press on an unchanged row with the first answer, so a step the runner once refused to end could never be resolved after what was in the way was cleared. A press is held to its own run, so a busy board does not refuse it, and typed words stay when the board moves.
- What came of it is said in a sentence, with the runner's own words when it refuses.
- Chosen over a menu on the ticket page: the run's page is where its state and its Cancel already are. A landing's ⋯ menu keeps what it had.

A ticket has no push of its own (the workflow allows one only in a landing group), so settling a lost push stays in the Landings menu alone.

Pictures from `layout-check.mjs page --part shell --shots DIR`, on the core's golden run whose step and cancellation both lost their receipts:

| | 390 | 768 | 1024 | 1280 |
|---|---|---|---|---|
| Light | [png](workflow-lost-light-390.png) | [png](workflow-lost-light-768.png) | [png](workflow-lost-light-1024.png) | [png](workflow-lost-light-1280.png) |
| Dark | [png](workflow-lost-dark-390.png) | [png](workflow-lost-dark-768.png) | [png](workflow-lost-dark-1024.png) | [png](workflow-lost-dark-1280.png) |
