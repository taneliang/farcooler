# The web client's architecture

This is how the Glacier client is built (ov-1754). It covers the layers and what each may import, the one rendering model, where each kind of state lives, how writes roll back, the lists, the performance budget, what each key screen fetches, and how the old screens move over. The measurements behind every choice are in `.claude/agent/reports/ov-1754/README.md`.

Today the client is written in two styles. One is a small React shell (`shell/`). The other is about 80 imperative DOM modules. Their state lives in module-level variables: 68 bindings, 32 of them in `app.ts`. Each screen polls on its own timer, 8 `setInterval`s in all. On the ov board (1,761 tickets) the Board reads 1.95 MB every 5 s and redraws all 1,761 rows. Plan reads 562 KB every 1.5 s. Every new screen is written the way this document describes. `scripts/glacier-lint.mjs` enforces the rules that a parser can check.

## Layers

The code is in `glacier/` and, for the model, in `services/glacier-core/src/` (ov-1961). Each directory there is one layer. A module may import only from the layers its row allows.

The model is the four layers that touch no screen: `protocol/`, `store/`, `sync/` and `select/`. They live in `services/glacier-core`, a package of its own with no DOM (nothing but `globalThis.document?` guarded for a visibility event) and no `react-dom`, so `services/web` and `services/native` import the same files. Both name them `@farcooler/glacier-core/<layer>/<file>`. That name is mapped by `tsconfig.json`'s `paths` (tsc, esbuild), `scripts/glacier-core.mjs` (the build and vitest) and `services/native/metro.config.js`. The core has no `node_modules`: its `react` is the host app's, so there is one React. `glacier-lint` checks its layers and its imports like the rest, and fails on an import of anything outside `services/glacier-core`. The web layers below it import it by that name, never by a relative path.

| Layer | What it holds | Values from | Types also from | Packages |
|---|---|---|---|---|
| `protocol/` | The messages (`messages.ts`: entities, topics, snapshot, delta, reset, page). `Transport`, the one seam to a runner. `MemoryRunner`, used by tests and the budget check. `PushTransport`, over a runner's event stream | — | — | — |
| `store/` | `Store`: entities normalized by kind and id, UI state, each topic's sync state, and optimistic layers | protocol | — | — |
| `sync/` | `Sync`, the subscription layer, `Actions`, the writes and their optimistic patches, `Files`, the bytes of what a thread draws, and `Clock`, the minute that ages and midnight follow. The only code that talks to a `Transport`, and the only code with a timer | protocol, store | — | — |
| `select/` | `useSelector`, `useTopic`, `GlacierContext`, and the selectors themselves (pure functions of `State`) | protocol, store | — | react |
| `route/` | URL state: `parseRoute` and `routeUrl` | — | — | — |
| `components/` | Presentational pieces that know nothing of the store. `VirtualList` and `Extent`; `prose/`, an agent's Markdown as React elements | — | — | react, markdown-it (it parses; its HTML renderer is never used) |
| `screens/` | One component per screen or pane. They read through selectors, write through actions, and draw with components | select, components, route | store, protocol, sync | react |
| `shell/` | The frame (ov-1742): sidebar, panel, the pane's four modes, the phone's tab bar, the keyboard map, the palette's commands, navigation, focus regions and the Electron hooks. It hosts the screens | select, components, route | store, protocol, sync | react |
| `app.tsx` | `mountGlacier`: makes the store, sync and actions for a transport, and renders screens in `GlacierContext` | everything | everything | react, react-dom |

Two more rules:

- The rest of the client may import only `glacier/app.tsx`, and not the model by its package name either.
- Nothing in `glacier/` imports the rest of the client, with one exception: the `shell`, `screens` and `app` layers draw with the design system, `src/client/ui` (ov-1741), which holds no state and imports nothing else of the client. Anything else it needs from there is moved into a layer.

A screen never calls the runner. It never reads `Store` except through a selector. It gets `sync` and `actions` from `useGlacier()`, so it names their types and never imports their code.

### Screens shared with the native app

A screen ported to React Native is one screen for the web, Android and iOS (ov-2005; the owner's "one codebase", Dec 18). It lives in `services/native/src/shared/`, draws with React Native's primitives, and on the web runs through react-native-web. Needs you is the first (`services/native/src/shared/Needs.tsx`) the Board the second (`Board.tsx`, ov-2071) and Landings the third (`Landings.tsx`, ov-2073), with the same store, selectors, actions and words as every screen here. What a platform draws its own way it takes as a kit from its host. The web's are `screens/needs-kit.tsx`, `screens/board-kit.tsx` and `screens/landings-kit.tsx`: `VirtualList` (one tab stop, J / K, `listbox`), the status glyph from the sprite, the tabs, the menu and dialog, and the skeleton. The app's are a `FlatList`, a dot, a segmented control, sheets and a spinner.

- The web imports it as `@farcooler/screens/<file>`, from the `screens` layer, and from `shell` for the one frame (`Frame.tsx`, ov-2025). `tsconfig.json`'s `paths` (tsc, esbuild), `scripts/glacier-core.mjs` (the build and vitest) and `services/native/metro.config.js` map it. When the web bundles it, its own `react` and `react-native` come from `services/web`'s `node_modules`: the folder's `tsconfig.json` says so to esbuild. The web's type check reads `react-native` as `src/client/react-native.d.ts`; `services/native`'s `npm run typecheck` checks the screen against React Native's own types.
- A ticket's page is another (ov-2072, `shared/Ticket.tsx`, with `screens/ticket-kit.tsx`). Its Activity is a screenful of rows drawn again on every switch, so their parts are `plain.ts`'s `box` and `words`: plain elements on the web, React Native's in the app.
- `web.ts` says whether a bundle is the web client. Metro's never is, so it gets `web.app.ts`: the app's own web export (for screenshots) draws natively.
- On the web each element carries the classes `glacier.css` and `components.css` draw, and its `data-` attributes, so the page looks as the rest of Glacier does. Natively it takes the system's own colors, type and corners (`theme.ios.ts`, `theme.android.ts`), with our accent, amber, green, diffs and spacing from the same tokens (`tokens.ts`).
- react-native-web would write its CSS into a `<style>` element, which the page's `style-src` refuses. `components/rnw/sheet.ts` gives it a constructed sheet instead, which the policy doesn't cover, with every rule in a layer under ours. `glacier.css` reverts its element resets (React Native's flex column, the system font in black) inside a shared screen (`.g-rn`).
- Its cost for Needs you, against the DOM screen it replaced (ov-2005's report): 23 KB more of `app.js` as brotli, about 10 ms more main-thread CPU at boot, 9 ms more for the first switch to Needs you (27 ms) and 3.5 ms more for a switch back with the data held (15 ms), against the 50 ms and 16 ms of the budget below.
- A row drawn by the screenful is not made of react-native-web's elements. The Board draws 34 rows on each switch, and with a `View` and three `Text`s in each it switched back in about 17 ms of main-thread CPU, over the 16 ms (ov-2071's report). So the parts of its rows are `box` and `words` (`shared/plain.ts`): a plain `<div>` and `<span>` on the web, a `View` and a `Text` in the app. It then switches back in 11 to 12 ms, against the DOM screen's 10 to 10.5. Landings' rows are made the same way, with a plain `<button>` for what is pressed.

## Copy and decisions come from the core

Ruling R-112 holds here as in the rest of the client, and `scripts/shared-core-lint.py` checks it: the web client doesn't map a runner's words to copy or decide what they mean. So entities are view models made by the shared core (`crates/client`, through the wasm module), not the runner's records:

- A ticket names its `group`. The client never switches on a status word.
- Each `group` entity carries its title, its tab, the tab's name and its order. The Board lays out what it is sent.
- A screen's title and list label are props, in the core's words.
- A refused write is stored as `{ action, error, need?, code?, what? }`. The core words it: a question's card shows `answerRefusal` (crates/client answer_refusal.rs, by way of the app layer), as the old Needs You does.

The frame's projections are in `crates/client/src/glacier_shell.rs` (ov-1742): `words` (every label of `ShellWords`), `agents` (`terminal.list` and Needs You into the Agents list, with the glyph and the `orchestrator`, `urgent` and `shell` flags the core chose, the `stopped` state and Restart of a failed or exited agent, and the orchestrator's `seat` while nothing runs in it) and `needs` (`needs_you.list` into the Needs you rows). Each entity's `v` is a hash of what it says (the thread's rows too), so the push transport hands the store only the rows that changed. It says nothing about order. `fc-web` exports them as `glacierWords`, `glacierAgents` and `glacierNeeds`. The Board's are in `crates/client/src/glacier_board.rs` (ov-1756): `groups`, `tickets` (summary rows into ticket entities, each with its group, glyph and tooltip), `reads` (which `task.list` reads make up each tab), `words` and `age`, exported as `glacierBoard`, `glacierBoardReads`, `glacierBoardWords` and `glacierAge`. A ticket's page is still to come (ov-1757); the budget check's fixture (`test/browser/budget-fixture.mjs`) stands in for the core there. The frame draws no word of its own: the client never compares a status word.

## One rendering model

Every new screen is a React function component.

- A component reads with `useSelector(selector, equal)`, which is `useSyncExternalStore` plus a selector step. It renders again only when its selector's result changes by `equal`.
- A list selector returns ids, compared with `sameItems`. A row component selects its own entity by id and is wrapped in `memo`.
- So when the runner changes one ticket, the store replaces that ticket's object and keeps every other one. One row renders. The list doesn't render, and neither do the other screens.
- Every list of rows (Board, Needs you, Plan, Landings, a thread, a ticket's Activity) is a `VirtualList`. No screen puts an unbounded number of rows into the DOM.
- No component touches the DOM directly, except `VirtualList` for its own scroll position and measurements.
- The old `ShellStore` (`shell/store.ts`) is the same `useSyncExternalStore` pattern without the selector step. `app.ts` writes it, and `glacier-host.tsx` reads it to say which page the frame (`shell/`, ov-1742) shows. The frame itself is built on Glacier's store.

## Where state lives

| State | Where | Why there |
|---|---|---|
| Server data: tickets, the Board's groups, thread rows, Needs you items, and later landings, plan entries and notes | `store.server`, one collection per kind, keyed by id, each entity with a version `v` | One copy, whichever screens show it. `v` says whether it changed, not which is newer: a snapshot or delta replaces what is held, a history page only adds |
| Each topic's sync state: opening, live or resyncing; its cursor; where older history starts | `store.topics` | Screens show loading and "load older" from it. The sync layer resumes from it |
| Restarts and starts asked for, by terminal or workspace id | `store.ui.launches` | A refusal outlasts the button's row, and a second press while one is on its way does nothing |
| What is open: the screen, the workspace, the ticket open on top, the Board's tab (by the core's id) | The URL (`route/route.ts`) | A reload, a link and Back all land on the same thing. The store never copies it |
| The keyboard's row in each list (the J / K "selection") | `store.ui.active[list]`, as the row's key (the line or row id `keyOf` gives), never its index | It survives the list scrolling the row out of the DOM, a screen switch and back, and the list changing around it: a ticket moving into a group above it, a row added or dropped, history paged in at the top. The list finds the key's index each render (`components/list/active.ts`); if the row has gone, the row now at its place is active. Unit tests and the budget check's keyboard line hold it |
| The pane's mode: docked, collapsed, overlay, takeover | Three fields in `store.ui`: `paneHome` (docked or collapsed, null until chosen), `sheet` (open over the page) and `paneHold` (a screen needs the width). What is drawn is `paneMode(ui, layout, firstRun)` in `select/layout.ts`, a pure function with the window's width and the first run. `paneHome` and `sidebarFolded` are saved in `localStorage` by `mountGlacierShell`, a per-viewer convenience | ov-1751: "⌘⇧J, remembered". Takeover and the widths follow from the window, so they are never stored |
| The sidebar's fold, and the full sidebar opened over the page | `store.ui.sidebarFolded` (remembered) and `sidebarOver` | ⌘\\ at 1280 px and up folds it to the rail; below, it opens over the page |
| Writes the runner refused | `store.ui.refused`, for the one toast | A rollback has to say why |
| A composer's words, what of them was pasted, and whether a send is on its way or was refused | `store.ui.drafts`, by workspace, and `ticket:<id>` for a ticket's | Folding the pane or closing its sheet unmounts the composer; the words stay, and one workspace's never show in another |
| The same words through a reload | `localStorage`, `farcooler.glacier.drafts`, by the same keys (`app.tsx`) | Written as they change and gone once sent. Files waiting beside them (`Draft.files`) are in memory alone, so a reload drops those |
| Which calls in a thread are open | `store.ui.opened`, by row id | A row scrolled away is unmounted; it comes back as it was left |
| The reply being written to a Needs you item | `store.ui.replies`, by the item's id | It outlasts the row: an item that leaves the list, a refusal or another screen loses none of it. It goes when the runner takes the answer, or on Cancel |
| Which Needs you item is open | `store.ui.active.needs`, set as the item first shows | Held by its id, so an arrival ranked above it moves nothing. If it leaves without an answer from this page, no item is open until the person opens one, so no key answers an item nobody has read. The second press of a double-click is dropped for the same reason |
| Who has the keyboard on a list screen | The browser's focus. `claimFocus` (components/list/claim.ts) gives it to the list as the list first shows or comes back after being empty, except from a field, a dialog or the palette. Today only Needs you calls it | Its keys work with no click or Tab |
| The agent a ticket shows | The URL's `agent`, a terminal, when one was chosen: its row in Agents, a `terminal=` link, a question's Open Terminal. None, or one no longer on the ticket, is the newest running agent, else the newest stopped (`agentOfTicket`) | A ticket can have several agents. The thread, the Terminal tab, the composer, Stop, Rename, Close and Restart all act on the one shown, and the sidebar marks it |
| A ticket's tab | The URL's `tab`; none is Activity, and `files` is Changes at its file browser. A ticket opened with no board of this page's behind it keeps it in component state | Back and a reload come to the same tab |
| Where a ticket's review stands: the file, the comparison, the line | `history.state.review`, on the history entry | Back steps through the files, and a reload returns to the same one |
| A menu that is open, a hover | Component state (`useState`) | Nothing else reads it |

Nothing is kept in a module-level variable. The lint fails on a top-level `let` or `var` in `glacier/`. It also fails on a top-level `const` that holds a new object, array, `Map`, `Set` or instance, unless the value is `Object.freeze`d.

## The frame

`shell/Shell.tsx` is the app's frame (ov-1751 §2 and §4). `mountGlacierShell` in `app.tsx` mounts it, and `app.ts` boots it through `glacier-host.tsx` (`mountFrame`): the real app, in the browser and the Electron window, runs the frame, and every move goes through `Navigator`. Until a workspace is shown (sign-in, enrollment, status) the frame is `bare`: only the page. A screen ticket fills `page(route, at)` and the pane ticket fills `pane(mode)`; neither touches the frame.

| Part | Where | What it does |
|---|---|---|
| Widths | `select/layout.ts`, the shared `Frame` (`services/native/src/shared/Frame.tsx`), `glacier/shell.css` | Five bands (ov-1910, ov-2025), one table for the web and the app: tabs at the foot under 744 px, a 72 px rail from 744, the 232 px sidebar from 1280. The app alone also docks the orchestrator beside the page, over tabs, on iPhone Duo's inner display upright (`appLayoutOf`, ov-2098). A phone on its side (560 px and wider, under 480 tall) has the rail in place of the tabs. `Frame` puts the navigation, the page and the pane in their places, `shell.css` draws them. Turning the window changes only their styles, so the page and the conversation are never made again. A list's rows are 48 px where the page is under 560 px, 44 under a finger, else 36 (`rowHeight`), or 40 on the Board and Landings, whose titles have two lines (`boardRowHeight`). The panel is one white surface inset 8 px from the window, holding the page and the pane |
| The pane's four modes | `paneMode`, the shared `Frame`, `shell/Pane.tsx` | Docked beside every screen from 744 px, both ways up: 340 px wide, 360 from 952, 400 from 1100, 456 from 1280. A 48 px rail with the orchestrator's one glyph when folded (⌘⇧J, remembered) or while a ticket's Terminal tab has the width. An overlay sheet from there (⌘J, a click on the rail) with a dock button, closed by Esc, by a press anywhere outside it, which still lands, or by going anywhere (ov-2038). Taking over at first run and under 744 px, where the pane is the Home tab; while a page shows there it is kept, hidden |
| Where you are | `route/route.ts`, `shell/navigator.ts` | The URL. `Navigator` moves with `history.pushState` and tells its readers, so nothing reloads. ⌘[ goes back inside the app, or closes a ticket opened straight onto |
| The sidebar | `shell/Sidebar.tsx` | The workspace switcher, Search, Needs you (with its count), Board, Plan, Landings; the Agents list, a `VirtualList` over the `agent` entities of the `agents:<workspace>` topic; the runner and Settings. It is one tab stop with the arrows inside it. Under an open ticket it marks the ticket's agent, not Board |
| The keyboard | `shell/keys.ts`, `shell/focus.ts` | `Keymap.handle` is a pure function of a key press and where it came from (a page, a text field, a terminal). F6 cycles the three regions; ⌘K, ⌘J, ⌘⇧J, ⌘\\, ⌘O, ⌘[, ⌘,; G then I, B, P or L (its clock is the key event's time stamp, so there is no timer); ? shows the map. Bare keys do nothing in a text field or a terminal, and off a Mac a terminal keeps its Ctrl keys. The Alt+Shift layer still works from a terminal |
| The palette | `shell/commands.ts`, `shell/Palette.tsx`, `select/search.ts` | Every screen with its G key, every agent, every workspace, and the window's commands with their keys; once something is typed, the workspace's tickets it finds by key (exact, then prefix) or by words of the title, at most 30. It reads them on the `search:<workspace>` topic, open while the palette is: the whole board in summary form the first time, then what changed. ⌘O is the same palette on workspaces only |
| Electron | `shell/desktop.ts`, `glacier/shell.css` | The sidebar's top strip and every page head drag (`-webkit-app-region`), and what is clickable inside them does not. The frame tells the wrapper where the macOS traffic lights belong (`window.farcoolerDesktop.setTrafficLights`): x = 16 beside the full sidebar and x = 10 on the 72 px rail, which centres their 52 px |

The frame renders on the route, the width, the pane's mode and the palette. A list scrolling, an agent changing or a ticket changing renders none of it; `test/browser/frame-part.mjs` holds that to one row's DOM. It runs in CI's web-tests job beside the budget check.

## A ticket's page

`services/native/src/shared/Ticket.tsx` (ov-1757, one screen for the web and the app since ov-2072) draws one ticket and the agent on it, with every word from the core's `glacier_ticket`. It reads four topics, each only on its own event:

| Topic | Holds | Read |
|---|---|---|
| `ticket:<id>` | One `page` entity (head, tabs, Brief) and the newest 50 `note`s | On open and on `task_changed` for this ticket. Older notes come 100 at a time through `older`, and a re-read of the newest keeps them (`keepOlder`) |
| `thread:<terminal>` | The agent's rows, as the orchestrator's thread has them | Open whatever the tab, so switching tabs reads nothing |
| `changed:<id>:<worktree>` | How many files it changes | Apart from the page, for git can be slow |
| `ticketAgents:<id>` | The agents on this ticket, by their terminals' link to it, whatever workspace each is in (ov-2114): a ticket that moved leaves its agent in the workspace it was opened in. Each is the same row as in that workspace's `agents` | On open and on what `agents` is read again on; one event reads the runner once for both. Until it is live the Terminal tab says the agents haven't been read, and offers no Start agent |

- **Activity** is one virtualized list of lines (`VirtualList`; a `FlatList` in the app), worked out by `select/ticket.ts`: rows and notes in the order they happened, then the open questions. The two histories reach back to different times, so lines older than the nearer one's start are held back until it has been paged past them. History only ever arrives above what is drawn.
- **Terminal** is made when its tab opens and disposed when it closes. The page asks for the pane's width meanwhile (`holdPane`), so the pane is its rail, and leaving gives it back.
- **Changes** is today's review, unchanged.
- This layer never touches xterm or the review: `glacier-ticket.tsx` gives the page hosts to put them in, and `app.ts` mounts them (`mountTerminal`, `mountChanges`). The app embeds the same two in locked pages (`services/native/src/dom/GlacierTerminal.tsx`, `GlacierChanges.tsx`), which reach the runner only through `services/native/src/runner/pages.ts`. So `terminal.ts` takes the core's decisions on typing from its host, and `review-screen.ts` may be given its storage.
- The message box, a question's card and a reply's Markdown stay DOM (`Composer.tsx`, `Thread.tsx`), in the page's kit: the orchestrator's pane draws the same ones, until it is ported. The app's are `services/native/src/screens/thread-parts.tsx`, in each system's own message style, and a question's answers are Needs you's button there (`shared/Action.tsx`) and Needs you's rule here (ov-2094).
- The message box grows by CSS (`field-sizing`); in a browser without it, `Composer.tsx` sets its height.
- A question on the open ticket is answered on its page, so the pane says it in one line.

## Sync: one subscription layer

A screen says what it reads with `useTopic({ kind: 'board', workspace })`. `Sync`:

- **Opens each topic once**, however many screens read it. When the last reader goes, the topic stays open for `linger` (30 s by default), so switching away and back costs nothing.
- **Snapshot**: replaces what the topic held. Entities that were only in that topic and are missing from the snapshot are dropped.
- **Delta**: applied when its `from` is the cursor the layer holds. Otherwise something was lost in between, and the layer opens the topic again from a snapshot.
- **Two boards, one ticket**: a ticket moved between workspaces is in both boards' topics while the one left lingers, and their reads land in either order. The store keeps what each topic last said of an entity. When one topic drops it, the entity is as the other says; it goes only when no topic holds it. A board's tabs speak together (`scopeOf`), so what the first tab drops leaves Backlog and Done too.
- **Reset**: covers a runner restart, `events_missed` and a new projection epoch. The layer reads the topic again.
- **Batches**: messages that arrive in the same task are applied in one store batch, so subscribers are told once.
- **History**: `sync.older(topic)` asks for the page before the topic's `more` cursor. Calls made while that page is on its way share it.

### The clock

What moves with the time and not with the runner (a row's age, and "Landed today" at midnight) follows `Clock` (`sync/clock.ts`). `mountGlacier` makes one per root. Screens reach it through `GlacierContext`, and the host through `mounted.clock`. A list listens once (`Minutes` in `select/clock.ts`) and its rows' ages read the beat from there (`useAge`), so a row mounts with no listener of its own (ov-1834). It beats once a minute, only while something listens, and once more when a hidden page shows again. Nothing is read on it.

### The push transport

`PushTransport` (`protocol/push.ts`) is a `Transport` over the runner's event stream (ov-1762). Nothing is read on a clock.

`WebRunner.subscribe` holds one listener, so the page takes the events through `eventFeed(runner)` (`runner-events.ts`), the one caller of it, and every consumer (one push link per runner it hears) listens on that. It hands the page every `Event` its connection receives, as `crates/client`'s `event_json` writes it: `kind` is the proto field's name, beside the ids that say what moved. It says `lost` when no more will come. The app layer wraps each `WebRunner` in a `PushLink` and gives it to `connect`, on the first connection and on every reconnection.

- A topic is read when it is opened, and again only on its own event: Needs you on `needs_you_changed`; a board on `task_changed` for that board, one it left, or one that names no board; the Plan on `plan_changed` or `task_changed` for its board. What changed since the last read goes to `Sync` as a delta.
- Events that arrive during a read are answered by one more read after it.
- A thread has no event. It is followed with `agent.rows_follow`, which the runner holds open while nothing changes. When the runner can't say what changed (a new projection, or more than 500 changes) or the follow fails, the newest page is read again and delivered as a snapshot with its own `more`: older pages go, so no rows are left out of reach between them and the new page.
- An answer or an approval the runner took keeps its item out of Needs you. The runner's event comes a quarter second later, so a read that began before the answer was taken has the item removed from it; the transport reads again at once, and a read that began after is the runner's word.
- `events_missed`, and a connection that replaces a lost one, reset every open topic.
- A failed read is tried again after 1 s, doubling to 30 s. The delay is passed in, so `protocol/` still has no timer of its own.

A read is still the whole topic: the Board's `task.list since=<rev>` and the rest of the data plan's runner changes (ov-1763 to ov-1766) shrink what an event costs.

An idle link still carries its liveness probe, every 3 quiet seconds (`Liveness::TUNNEL`). The probe is `link.ping`, whose answer is empty. A runner without the `link_ping` capability is asked `daemon.version`, whose answer carries the whole capability list, and an idle page there receives more than the budget allows.

`test/browser/idle-part.mjs` measures the idle budget against a real runner: the Board, Needs you and the orchestrator over the real wasm session and `farcooler web`. CI's web-workday job runs it. On 2026-12-08 it measured 760 bytes a minute at the browser's WebSockets, and about 1,860 estimated with SSH around each frame, against 2,048.

The frame's two topics, `agents:<workspace>` and `needs`, are read from the real runner (`client/glacier-link.ts`, a `PushLink` over `WebRunner`): `terminal.list` and Needs You when the topic opens, again on `terminal_changed`, `fleet_changed`, `task_changed` or `needs_you_changed`, and nothing on a clock. The orchestrator's thread (ov-1743) is read the same way: `agent.rows` for its newest 100 rows when the topic opens, `agent.rows_follow` held open from the cursor it returns (`epoch:rev`), and `agent.rows` before the oldest `ord`, 200 at a time, as you scroll up. The core projects the rows (`glacierRows`, `glacierRowsFollow`). Needs you is Glacier's screen (ov-1755), shared with the native app (`services/native/src/shared/Needs.tsx`, ov-2005): each runner's list goes through `glacierNeeds` (`glacier_shell::needs`) into rows that carry their group, their words and each answer's press, and an answer, there or on the pane's question card, is written to the runner it came from (`answer` or `answerDecision`). A row also carries its ticket's id (`task`) and workspace: Enter opens that ticket on that workspace's Board, or as its card when it is on a runner behind the one in front, and an Open is offered only for a terminal the runner in front lists (`ShellState.places`, the core's). Ages read a clock the host gives the screen, which moves on the page's one 5 s tick. The Engine's drafts waiting for approval are decisions in that list, so nothing else is read for them. `landings:<workspace>` is `glacier-landings-link.ts`'s (ov-1759): one page of `landing.list` when it opens, then each landing from the `landing_changed` event that carries it, with no read; of two copies the higher `version` stands. Older days are read a page at a time as the list nears its end, and only a repair made here or missed events read the newest page again. The Board's topics are `client/glacier-board-link.ts`'s (ov-1756): `board:<workspace>` reads the core's first-tab reads in `task.list`'s summary form once, then only `since` the board's revision on `task_changed` (a `readAgain` reply is the only whole re-read); `board:<workspace>:<tab>` (Backlog, Done) reads a page as the list nears its end and is never read again on an event, only when a `readAgain` reply reads the board again. A page starts after the last ticket of the one before that is still where it was, else at the column's start. The old Board reads only an open ticket now. The other old screens don't use Glacier yet, and still poll until each moves over (see Migration).

### The orchestrator pane

`screens/Orchestrator.tsx` is the pane: the thread (`screens/Thread.tsx`), the faint line saying what the orchestrator is doing, and the composer. `select/thread.ts` makes the thread's lines: the rows by `ord`, landings placed among them by time, then one live line per working agent (from the `agents` topic, the core's `line`, updated in place), then the questions Needs you can answer here (the `needs` topic: the item's answers that send something, each with its `press`) that were asked in this workspace (the need's `workspace`; one the runner places in none is only on Needs you). While Needs you is on screen each question is one line in the thread; answering it in either place drops the need, so both clear. The shell, not the pane, holds the thread's and landings' topics open, so folding the pane or closing its sheet reads nothing again. While nothing runs as the orchestrator, the `seat` entity (by workspace) says why and what the core offers (`screens/Seat.tsx`, ov-1896): an ended one is restarted, or left for a new one; a workspace with none is started with the agent picked; one the runner can't vouch for gets neither. Its thread stays and nothing can be sent. Restarts and starts go through `work_intent`, as the old pages' do, and `store.ui.launches` holds the ones on their way or refused. The composer sends the words as typed, with the ranges that were pasted (ov-1739), and Send becomes Stop while the orchestrator works and the box is empty. It works while the newest turn does, whoever started it: the core marks a turn nobody typed (`turn` on a `notice` row) apart from a plain notice. A Stop that fails says why under the composer, for that turn only. Before the workspace has said anything, the pane is first run: two sentences and three asks from the core. Until the `agents` topic is live the pane is opening, not first run. Every selector takes the workspace on show, because the one just left keeps its topics open for `linger`: its orchestrator, agent lines and landings (a `landing` names its `workspace`), and every other workspace's questions, are in the store but not drawn or written to. The draft is in `store.ui.drafts`, by workspace.

What it reads and sends beyond plain words (ov-1895):

- A reply is Markdown. `components/prose/markdown.ts` holds the one parser, and `link.ts` beside it the one rule for links (`safeLink`: https, http and mailto) and for the host a link shows (`hostNote`), which the app reads too; the old chat uses the same rules. HTML an agent wrote shows as written. No address it names is ever loaded: an image is drawn only when it names a file the agent sent, from the runner's bytes.
- A call with something behind it (`detail` on its row) is a button that opens its input, its diff and its answer. In a thread at its bottom, `VirtualList` brings what opened into view but never pushes the pressed line past the top.
- Files are named by a row and a place on it (`RowFile`), never by a path, and fetched through `Transport.file`. `sync/files.ts` asks for at most three at once, asks once however many rows draw a picture, skips those that scrolled away before their turn, and keeps 64 MB. What isn't a picture is only ever an octet stream to save.
- Files chosen, pasted or dropped wait in `Draft.files` and go with `say`. `sync/attach.ts` holds them to the runner's own limits (`Transport.limits`). A refusal is a word; its sentence is the core's (`ThreadWords.refused`, from `conversation_words.rs`).

## Optimistic writes

`Actions` owns every write (`answer`, `approve`, `retry`, and later move and reorder). Each write comes with the smallest patch that will certainly be true afterwards. An answered item leaves Needs you. A retried ticket is marked `pending: 'retry'` until the runner says where it went; the client doesn't guess its new group.

1. `store.optimistic(patch)` adds a layer. What the screens see is the server's state with every pending layer applied in order. The patch shows at once.
2. Server patches that arrive meanwhile apply under the layers, so a layer never hides a change it didn't make.
3. When the runner takes the write, `store.settle(token, answer)` drops the layer and applies the runner's answer to the truth, with one notification, so the screen doesn't flicker.
4. When the runner refuses, or the link drops, `store.rollback(token, why)` drops the layer. The screen shows the truth again, and `ui.refused` records which action failed and the runner's refusal. The toast's sentence is the core's (below).

The tests in `test/glacier-store.test.ts` cover a layer surviving a server patch, rollback, and settle.

## Lists

`components/list/VirtualList.tsx` is the one list. `extent.ts` does its geometry and has no DOM.

- **Fixed rows**: Board rows are 40 px on desktop, 44 px under a finger and 48 px on the phone, each with room for two lines of its title (ov-2092). With a fixed height, positions are arithmetic and nothing is measured.
- **Measured rows**: thread and Activity rows vary in height, and so do Needs you's and Plan's, and Landings' (40 px closed, 48 px on the phone; a title of two lines, the gate's card and an opened landing are taller). Each is drawn at an estimate, then measured and put in its place in the same commit, so the first frame that shows a row has every row where it belongs. The list writes the rows' positions and its own height to the DOM itself, because a second render to place them would double the task that draws a scroll step (ov-1824). One `ResizeObserver` hears the drawn rows that change later. A prefix sum is rebuilt from the first row that changed. A row measured above the view moves the scroll position by the same amount, so the text you are reading doesn't jump. Rows that scroll out are unobserved. Without that, the observer reports them as 0 px and the thread's height collapses; the budget check caught this.
- **Bottom anchoring**: a thread opens at its newest row. It stays at the bottom while rows arrive, unless you have scrolled up. Older rows paged in at the top (`onNearStart`) keep the view where it was.
- **One draw per change**: when rows arrive at the bottom or page in above, the list draws for the position it is about to scroll to, not for the old one. Drawing for the old one first cost a second layout per page of history, 3,381 rows drawn and thrown away while 9,800 paged in (ov-1824). The budget check counts them. A scroll is drawn for where the list is when React gets to it, not for where the event said: React runs that render in a later task, and a fast scroll has moved on by then. The view and a quarter of its overscan are filled at once, and the rest in the next task.
- **Keyboard**: the list is one tab stop (`role="listbox"`). J / K, the arrows, Home, End, Page Up and Page Down move the active row through all rows, drawn or not. The list scrolls to the active row and always draws it, and `aria-activedescendant` names it. Enter opens it. The list takes the active row as a key (`activeKey`) and reports moves as keys, so Enter opens the entity you are on, whatever was pushed in above it.
- **A first draw**: a list with no rows reads no layout, so a screen showing before its rows (behind its loading rows) forces none of its own. A fixed-row list not yet laid out draws for the window's height, which it can't be taller than, so its first rows fill the view in one render; the few past the view go with the next draw (ov-1834).
- **Overscan**: 400 px above and below the view. That is about 11 fixed rows each way, enough for a flick between two frames.

## The budget

`services/web/test/browser/budget.json` holds the limits. `test/browser/budget-check.mjs` measures them in headless Chrome over a 1,560-ticket board (1,500 Done) and a 10,000-row thread, and fails when one is broken.

No timing gates a landing (ov-1773). The landing gate shares a Mac with builds at loads of 30 to 66, where a timing measures the queue: on 2026-12-09 it read the thread's cold first row at 555 ms at load 50, where the board measured 56 ms, and on 2026-12-11 timings failed four landings unrelated to speed. Even the main thread's CPU time moves with SMT, frequency and cache contention. So:

- CI's web-tests job, and so the landing gate, runs `budget-check.mjs --counts`: one fresh page, failing only on what load can't move (rows in the DOM, rows drawn again while history pages in, DOM nodes a one-ticket change touches, bytes while idle, heap and DOM nodes, the keyboard, staying at the bottom, page errors). It prints the timings and judges none. About 20 s.
- The Perf workflow (`.github/workflows/perf.yml`) runs the timings on a CI runner on every push to main that touches the web client, nightly, and on a push to a `perf/**` branch. Each timing is taken in 5 fresh pages and judged on its median against `budget.json`, and `test/browser/perf-compare.mjs` judges every median against its stored baseline in `test/browser/perf-baseline.json`. GitHub's runners differ in speed by more than 15%, so each run also times a reference on its own runner (ov-1841): the Board's first row, cold, built from the commit `perf-baseline.json`'s `_runner` pins (050df7893, the code the Board's 16.6 ms baseline was measured on). Every timing marked `scaled` is judged against its baseline times that reference's median over its own 16.6 ms baseline (ov-1842): the main-thread CPU timings, the one-ticket update's message to DOM and keystroke echo under load (`terminals-part.mjs`). The rest say in `_unscaled` why not: a wall clock to a painted frame waits on the display's 16.7 ms frame, which a slower runner doesn't lengthen (its CPU twin is scaled), and a baseline of 0 scales to 0. The reference's page goes through the same steps as the measured page as far as the thread's sweep, and five short-burst checks (`"scaled": "own"`: the Board switched back, CPU per frame while sweeping, the thread's longest task, one ticket's CPU) are scaled by their own twin there, over the twin's baseline in `_runner.own`: one runner ran short tasks at about 2x where the Board's first row read 1.48x. A median past 1.5 times its baseline (and 2 ms over it) fails the workflow, naming the check, the baseline and the measurement, as an annotation and in the run's summary.
- The main thread's CPU time is judged whatever the runner's load. A wall-clock timing with a CPU twin is judged while the machine is quiet (1-minute load under its core count) and only reported while it is busy.
- `--slow-board 3` makes the Board's first render three times as long. The workflow's `slow_board_render` input runs it, and the Perf run must then fail on the Board's first row. `--slow-thread MS` adds MS of CPU work to the thread's first render.

| Budget | Limit | Reason |
|---|---|---|
| Screen switch to first rows, data held (warm) | ≤ 100 ms; ≤ 16 ms main-thread CPU | About 100 ms is where a response stops feeling instant (RAIL's "response" target). The data is in the store, so only rendering is left: one frame of script. The CPU limit is the gate (8 ms measured) |
| Screen switch to first rows, cold, excluding the network | ≤ 250 ms; ≤ 50 ms main-thread CPU for the Board, ≤ 20 ms for the thread | Applying one snapshot and drawing one screen of rows. The network part is limited by bytes instead: a screen's first page is at most 64 KB (data plan). The CPU limits are the gate, about twice what was measured (24.5 ms for 1,560 tickets, 10 ms for a 200-row page), so a render three times slower fails |
| Frame while scrolling 1,500 rows and a 10,000-row thread: the main thread's CPU per frame | ≤ 8 ms | Half of a 60 Hz frame, which leaves the rest for style, compositing and the OS. This is the gate, because CPU time doesn't change when the machine is busy |
| The same, by the wall clock: p95 frame, frames dropped | ≤ 25 ms; ≤ 5% | p95 within one vsync of 16.7 ms; at most 1 in 20 frames late. Reported but not gated: on a shared machine at load 20 to 27, identical runs moved from 17 to 32 ms |
| Long tasks while scrolling | ≤ 1, none over 100 ms | A task over 50 ms is a stutter you can see. One is allowed for a GC or compile; over 100 ms is a hitch every time. Gated on each task's CPU time; at load 56 the wall clock read up to 37 long tasks where the CPU time had none over 9 ms |
| Layouts the Board's script forces before its first row paints, cold and switched back | ≤ 1 | The commit that brings the rows lays the Board out once, and the frame paints it. ov-1784's Board forced 3 and 2: base-ui's tabs measured their strip, and the list read its height before it had rows and again after drawing for a height it guessed short. Each commit that reads what it just changed forces one, so the count follows the code and not the machine (ov-1834) |
| Rows in the DOM | ≤ 120 | The view and its overscan at 40 px, with room to spare. It doesn't grow with the list, which is what keeps memory and style cost flat |
| Update cost: one ticket changes | ≤ 8 ms main-thread CPU, ≤ 12 DOM nodes changed, painted within 33 ms | In proportion to the change: one row's text, not the list. Within two frames of the message |
| Update cost: a hundred tickets change | ≤ 16 ms CPU | One frame's worth. Off-screen tickets cost a store write and nothing in the DOM |
| The orchestrator's pane mounting, before its thread | ≤ 10 ms main-thread CPU | About twice what was measured (4.5 ms, ov-1824). The frame keeps the pane on the page, so its thread's first row is timed in a pane already there, as the stored baseline's was |
| Paging thread history | ≤ 165 ms CPU per 1,000 rows | A 200-row page applies within two frames (33 ms) |
| Rows drawn again while history pages in at the bottom | ≤ 12 | Nothing on screen changes, so none should be (0 measured). 12 is one view's worth |
| A new row while at the bottom | Stays at the bottom | ov-1751: the thread is anchored at the newest line |
| Bytes per minute while idle | ≤ 2 KB | Nothing changed, so nothing should cross. Heartbeats only. Today it is 0.7 MB/min on any page and 24 MB/min on the Board |
| Memory | JS heap ≤ 60 MB and ≤ 5,000 DOM nodes with Board and thread open; growth ≤ 5 MB over 30 minutes | Leaves room for xterm, the wasm module and the shell in a tab that stays light. Flat over a working session: the store holds only open topics |

## Data plan per key screen

A **topic** is what a screen keeps open. **First** is what opening the screen reads. **Then** is how updates arrive. **History** is how older entries arrive. Today's bytes were measured on the ov workspace's runner (report, §1).

| Screen | Topic | First | Then | History | Today | Runner change |
|---|---|---|---|---|---|---|
| Sidebar | `agents:<ws>` and `needs` | The agents (terminals) in the core's order, a row each: its words, its glyph, the ticket it works. The Needs you count is the `needs` topic's size | `terminal_changed`, `fleet_changed` or `task_changed` for the workspace; then re-read the list. It is a handful of rows (the terminals), so a read is small | None | Part of the sidebar's terminal list, polled with every page | None since ov-1762 |
| The app's engine steps | part of `agents:<ws>` | `plan.agents`: the steps at work and their tickets' cards. Not `plan.get`, and not the web's sidebar | `plan_changed` for the workspace; `plan.agents` with the digest held, which answers the digest alone when nothing moved. The terminals are read again only when it did. The list never waits for it, and is `partial` until it is read, or while none are held from before news no open list followed (closed, or events missed) | None | None | ov-2237 |
| Needs you | `needs` | `needs_you.list` (32 KB, 56 items) | `needs_you_changed`, which already exists and is debounced to 250 ms; then re-read the list. It is ranked as a whole and small | None | Polled every 5 s on every page, with host health and the inventory: 58 KB per 5 s | None since ov-1762 (the browser hears events) |
| Board | `board:<ws>` | The summary form of `task.list`: id, key, title, status, since, rank, agent. Under 400 KB for 1,761 tickets, then Done a page at a time | `task_changed` with the board revision; `task.list since=<rev>` | Done and Backlog paged on scroll | `task.list` whole every 5 s: 1.95 MB, which is 23 MB/min | ov-1762, ov-1763 |
| A ticket | `ticket:<id>`, `ticketAgents:<id>` and `thread:<agent terminal>` | The brief; the newest notes; the agent's newest 100 rows (`agent.rows`, already paged) | `task_changed` says brief, status or notes; `agent.rows_follow` (exists) | Notes and rows before a cursor | `task.get`, `terminal.list` and `worktree.list` every 5 s (29 KB), with every note | ov-1762, ov-1766 |
| Plan | `plan:<ws>` | `plan.sections`: the agent slots and the tickets in them, the first 50 of Next, the initiatives, the newest two rulings. Not `plan.get`, which is the whole board | `plan_changed` or `task_changed` for the workspace; `plan.sections` with the digest of each section held, which answers only the sections that moved | More of Next, 200 at a time, when **Show more** is pressed | `plan.get` every 1.5 s: 562 KB, which is 22 MB/min | ov-1764, ov-1758 |
| Landings | `landings:<ws>` | The newest 50 of `landing.list`, with whatever older is still open or stuck (≤ 48 KB) | `landing_changed` carries the landing; nothing is read | Older days before a cursor, 50 at a time, on scroll. A row's ⋯ menu reads `workflow.get` when it opens | Parts were in `plan.get` and `workflow.get` | ov-1765, ov-1759 |
| The orchestrator pane | `thread:<seat>` | Newest 100 rows (86 KB on the ov orchestrator) | `agent.rows_follow`, held open up to 25 s (79 B when nothing changed) | `agent.rows` before the first `ord`, 200 at a time, as you scroll up | The same reads, but every page stays in the DOM: 1,459 nodes for 1,882 rows | None: the runner already pages and follows |

Every topic reads again after a reconnect and on `events_missed`. Resuming from a cursor instead needs the runner changes above.

## Adding a screen or an entity

**A new entity.** Its fields are a `#[typeshare]` view model in crates/client's `glacier_*.rs`, which
`scripts/gen-wire-types.sh` generates into `protocol/wire-types.ts` (ov-1997). Add the model there, run the script, then
name it in `Entities` in `protocol/messages.ts` and add its name to `KINDS` beside it. A new field of an entity is
one edit, to its Rust model, and the script: TypeScript fails to compile where the two sides drift. The store, the sync layer and optimistic writes handle every kind the same way. Then add its selectors in `select/`. If its source is new, add a `Topic` variant and its `topicKey` case in the same file, and give the transports a reader for it.

**A new screen.** Write `screens/<Name>.tsx`. It calls `useTopic` for what it reads, uses `useSelector` with selectors from `select/`, writes through `useGlacier().actions`, and draws its rows with `VirtualList`. If it has its own URL, add its name to `Screen` in `route/route.ts`. It needs no timer, fetch or module state, and the lint rejects all three.

**A new write.** Add a method to `Actions` with its optimistic patch, and a variant to `Write` in `protocol/transport.ts`.

## Chosen against

**State.** Measured with the budget check's `--variant` flag on the 1,560-ticket board and 10,000-row thread (report, §3). All variants used the same list and the same selector functions, so only the state model differed.

| Model | One ticket changes (CPU) | 50 ticket changes + 50 new rows (CPU) | Scrolling (CPU per frame, Board / thread) | Trade-offs |
|---|---|---|---|---|
| **Store + selectors (chosen)** | 2.4–2.8 ms | 290–345 ms | 2.7–2.8 / 2.2–2.3 ms | One copy of each entity. A row renders only for its own entity. No dependency: it is the shell's `useSyncExternalStore` pattern plus a selector step |
| One subscription at the screen's top: a React context, or `useState` holding the store | 2.9–3.7 ms | 351–422 ms (20% more) | 3.5 / 2.6–2.9 ms (25% more) | Simpler to write. Every change renders the screen and every drawn row, including a thread row arriving while the Board is open. The cost grows with what is on screen and with how many screens share the store |
| Today: imperative modules, module-level state, a timer per screen | 72–85 ms | — | 1.0 ms (the DOM is static; each update rebuilds it) | No framework. Each poll redraws the whole list (14,144 DOM nodes for one changed ticket). State can't be shared or tested without the DOM, and each screen fetches its own copy |

Libraries were judged from what they do, not measured.

- **Zustand**: its `useStore(selector)` is `useSyncExternalStore` with a selector. That is the same runtime as ours, so there is nothing to gain from adding it.
- **Redux Toolkit**: the same subscription model, plus reducers, actions and Immer (about 13 KB). RTK Query caches by request, not by entity.
- **TanStack Query**: caches per request and is built around refetching, which is the per-screen polling being removed here. It has no normalized entities, so a ticket shown on Needs you and on the Board would be two copies.
- **Signals and atoms** (Preact Signals, Jotai): fine-grained, but a second reactive model beside React's.

None beat the comparison above by enough to add a dependency. The ticket asked for exactly that test.

**Lists.** Measured the same way on the Board, with the same selectors:

| List | First row, cold | DOM nodes | One ticket changes (CPU) | Scrolling (CPU per frame) | J / K through every row |
|---|---|---|---|---|---|
| **VirtualList (chosen)** | 29 ms | 385 | 2.6 ms | 2.6 ms | Yes, rows not drawn included |
| Every row in the DOM | 166 ms | 12,118 | 19.1 ms | 4.9 ms | Only through drawn rows: they all are, at that cost |
| Every row with `content-visibility: auto` | 95 ms | 12,118 | 22.2 ms | 8.5 ms | As above |

`content-visibility` saves the first paint, but not the DOM, the memory, the reconciliation of 1,500 children on each update, or the cost of style recalculation while scrolling. Libraries such as react-window and TanStack Virtual do what `VirtualList` does. Neither anchors a thread at the bottom while keeping the view in place as history pages in at the top, and that is the hard part. The list is about 300 lines with tests and no dependency.

## Migration from the old screens

ov-1760 follows this. The lint's baseline (`scripts/glacier-lint-baseline.json`) holds each old file's count of module-level mutable bindings and `setInterval`s. A count can only go down, so the old client shrinks as screens move and never grows back.

**Replaced by Glacier screens.** The old module is deleted when its Glacier screen ships, and its baseline entry goes with it.

| Old | Replaced by | Ticket |
|---|---|---|
| `shell/shell.tsx`'s sidebar, nav and `mountShell`; the sidebar's workspace picker, Runner and Terminals list | Glacier's frame (`glacier/shell/`), mounted by `app.ts` through `glacier-host.tsx`. Done: the frame's `navigate` goes through `Navigator`, and `follow` (`app.ts`, `followFrame`) tells `app.ts` what it moved to. The workspace picker is ⌘O. The old footer's Keyboard Shortcuts are in the palette | ov-1742, ov-1760 |
| The host in `shell/shell.tsx` for the old pages, and the pages | `glacier-host.tsx`'s page slot. Done: all are deleted. `shell/shell.tsx` keeps the sign-in and enrollment screens, the toasts and the runner's sheet | ov-1760, ov-1993 |
| The orchestrator side pane, `chat*.ts`, `agent-pane.ts`, `panes.ts`, `workspace-panes.ts`, `workspace-layout.ts` | `screens/Orchestrator.tsx` in the pane. Done: all are deleted, with the split and the Chat / Raw switch. `shortcuts.ts` draws the key map. The banners became toasts (`notices.ts`) | ov-1743, ov-1760 |
| The old Needs You list, its poll, the Plan's Needs You section and the footer count | Needs you. Done: all are deleted. `fleet.ts` keeps the notes about runners that can't be reached, and `needs-present.ts` a refused answer's words and `needs.ts` an item's age | ov-1755 (ov-1760, ov-1992) |
| `ticket-book.ts`, `ticket-cards.ts` (the Board's part) | Board (`services/native/src/shared/Board.tsx`) | ov-1756 |
| `detail.ts`, `detail-view.ts`, `board-screen.ts` | A ticket's page (the shared `Ticket.tsx`, ov-2072). Done: the three are deleted | ov-1757 |
| `work-screen.ts` as the Terminals view | Agents in the sidebar; a ticket's agent is its ticket's Terminal tab, and a shell, the orchestrator and an agent with no ticket have a page of their own (`screens/TerminalPage.tsx`). Done: `work-screen.ts` keeps the reads, Start Work and the lost terminals' sheet, and draws no list | ov-1760 |
| `plan.ts`, `plan-tab.ts`, `plan-view.ts`, `plan-list.ts`, `plan-column.ts`, `plan-present.ts` | Plan (`services/native/src/shared/Plan.tsx`, `glacier-plan-link.ts`). Done: all are deleted | ov-1758, ov-2074 |
| The Plan's landing cards, `engine-view.ts`'s landing groups and earlier landings | Landings (`services/native/src/shared/Landings.tsx`). Done: the Plan and the Engine draw no landing. `plan.get`'s view still carries the groups, for the CLI and the other apps | ov-1759 |
| The rest of `engine-view.ts`: capacity, stations, drafts | Plan's Running now; Needs you. Done: the Engine sheet is deleted, and with it the core's `engine.*` routes and the page they built | ov-1760 |

**Moved onto the store later.** These keep their DOM and work as they are, and become store-backed when they are next changed. Until then the lint stops them from adding state.

| Old | Moves how |
|---|---|
| `reconnect.ts`, `tunnel.ts`, `runner-dial.ts`, `connect.ts`, `session.ts` (the connection) | Stays outside the store. It produces the `Transport` that `mountGlacier` takes. Connection health becomes one `ui` field that the shell reads |
| `terminal.ts`, `terminal-writer.ts` (xterm) | Stays imperative inside one component. xterm owns its own DOM. The Terminal tab mounts it in a `useEffect` (`glacier-ticket.tsx`, `ticket-terminal.ts`) |
| `review-screen.ts` (Changes) | Is the ticket's Changes tab (`ticket-review.ts` mounts it) and keeps its layout. Its file list moves to `VirtualList` when it is next changed |
| `workflow-session.ts` (the Changes tab's Approve) | Stays as it is: a journal of unconfirmed approvals, holding no state the shell draws |
| `account.ts`, `devices.ts`, `live-runners.ts`, `saved-copies.ts`, `vault.ts`, `enrolling.ts`, `register-screen.ts`, `add-runner.ts`, `invitations.ts` (dialogs and onboarding) | Rarely open and not on the budget's paths. They become Settings dialogs with component state when they are redesigned. They don't need the store |
| `app.ts` | Shrinks as each screen above moves. What remains is boot: sign-in, choosing a runner, and `mountGlacier` |
