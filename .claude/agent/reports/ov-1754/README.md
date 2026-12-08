# The Glacier client's architecture, state and performance budget · ov-1754

The owner asked for two things on Dec 8. Build the Glacier layouts with performance first, meaning virtualized lists and minimal fetching. And design the frontend architecture so that state management stays extensible. This report has the measurements and the comparisons behind both.

The decisions are in **[services/web/src/client/ARCHITECTURE.md](../../../../services/web/src/client/ARCHITECTURE.md)**: layers, the rendering model, where state lives, optimistic writes, lists, the budget with each number's reason, the data plan, and the migration path. The skeleton ov-1742 builds on is `services/web/src/client/glacier/`.

## 1 · Today's client, measured

**Where.** The ticket asks for measurements "on studio". This step ran on Carson, a Linux runner (12 cores), and studio was not reachable from it. The runner output is real: Carson's own canary daemon, which serves this repository's ov workspace. Its board has **1,761 tickets** (1,428 done, 178 cancelled, 155 open). The orchestrator's transcript has **1,882 rows**. The board is larger than the 1,500 the ticket names, so I used it as it is.

### Bytes per refresh: the wire

`crates/client/examples/glacier_wire_probe.rs` reads the runner through a byte-counting proxy in front of the daemon's socket. The bytes are framed protobuf, which is what the browser's SSH channel carries before its own few percent of overhead. The raw numbers are in `data/wire-today.json`.

| Read | Bytes down | When today's client makes it | Per minute |
|---|---|---|---|
| `task.list` for the ov board (1,761 tickets) | **1,945,710** | Every 5 s while the Board is open | **23.3 MB** |
| `plan.get` for the ov workspace | **562,404** | Every 1.5 s while Plan is open | **22.5 MB** |
| `needs_you.list` (56 items) + `host.health` + work inventory | 32,537 + 409 + 25,125 | Every 5 s on every page | 0.70 MB |
| A ticket: `task.get` + `terminal.list` + `worktree.list` (ov-1739) | 28,725 | Every 5 s while a ticket is open | 0.34 MB |
| `agent.rows`, the newest 100 (the chat opening) | 85,604 | Once | — |
| `agent.rows`, the whole transcript in pages of 500 | 1,663,339 | As you page back | — |
| `agent.rows_follow` with nothing new | 79 | Held up to 25 s | ≈ 0 |

So the Board, left open and idle, costs **24 MB a minute**, and Plan costs 23 MB. On the Board the browser gets 1.95 MB in order to draw rows whose projection is 228 KB of JSON (the probe's `web board` line). The daemon takes 576 to 703 ms to answer `task.list` on its own socket, before any network, and the time to first row today includes that.

### In the browser

`services/web/test/browser/budget-check.mjs --client today` runs today's Board (`board-screen.ts`) and chat (`chat.ts`) in headless Chrome. They are fed what the wasm session would hand them. I ran it twice: on the fixture (1,560 tickets and 10,000 rows, shaped like the ov board and orchestrator) and on the real runner's board and transcript (`--board`, `--rows`). The full output is in `data/budget-today-*.txt`.

| Measure | Today, real (1,761 / 1,882) | Today, fixture (1,560 / 10,000) | Glacier skeleton, real | Glacier skeleton, fixture |
|---|---|---|---|---|
| Board: first row, cold (client only) | 116 ms (+ 576–703 ms of `task.list`) | 86 ms | 28 ms | 29 ms |
| Board: rows in the DOM | **1,761** | **1,560** | 33 | 33 |
| Board: CPU per frame while scrolling | 1.1 ms | 1.0 ms | 2.8 ms | 2.6 ms |
| Board: long tasks while scrolling | 0 | 0 | 0 | 0 |
| One ticket changes: main-thread CPU | **85 ms** | **73 ms** | 3.1 ms | 2.6 ms |
| One ticket changes: DOM nodes replaced | **14,144** | **12,536** | 1 | 1 |
| Thread: rows in the DOM after reading back | **1,459** | **8,801** | 22 | 14 |
| Thread: CPU per frame while scrolling | 3.9 ms | **11.7 ms** | 1.8 ms | 2.2 ms |
| Thread: paging history, CPU per 1,000 rows | 232 ms | 389 ms (3.4 s for all) | 14 ms | 16 ms |
| Idle, bytes per minute (JSON handed to the page) | 2.44 MB | 2.37 MB | 0 | 0 |
| JS heap after GC / DOM nodes | 10.6 MB / **27,281** | 20.2 MB / **60,778** | 4.1 MB / 346 | 5.5 MB / 385 |

**Long tasks while scrolling.** Today has none. Once every row is in the DOM, scrolling a static page is compositor work. Today's cost is elsewhere. Each poll rebuilds the whole Board: 73 to 85 ms of main-thread work, which is a long task every 5 s, and 12,000 to 14,000 nodes replaced whatever changed. The thread keeps every row it has paged in, so its DOM grows with the transcript. At 10,000 rows, scrolling it takes 11.7 ms of main-thread CPU a frame, and paging all of it back in took 3.4 s.

**Memory over 30 minutes.** The harness held the Board (polling every 5 s) and the thread open on the real runner's data for 30 minutes, with a ticket changing each minute (`data/soak-*.txt`):

| | JS heap at start | After 30 min | DOM nodes throughout | JSON handed to the page over the 30 min |
|---|---|---|---|---|
| Today | 10.6 MB | 10.7 MB | 27,281 | 76.7 MB (2.6 MB/min) |
| Glacier skeleton | 4.7 MB | 4.7 MB | 355 | 7.9 KB: the 30 changed tickets, about 270 B each |

Neither leaks. Today's cost is the size it holds from the start, mostly DOM, and the bytes it pulls whether anything changed or not. The bytes are the projected JSON; on the wire the Board's poll is 1.95 MB of protobuf each time (above). The harness holds the Board and the thread only. The real app also runs every other poll in `app.ts`, so its numbers are larger than these.

**Seen failing on today's client.** The budget check fails today on 9 of its lines with the real data and 10 with the fixture. They are rows in the DOM (Board and thread), update cost (CPU, time to frame and DOM nodes), thread paging, idle bytes, and DOM nodes. The fixture run also fails on thread CPU per frame. Glacier's skeleton passes every line on both inputs.

## 2 · The budget

The budget is in ARCHITECTURE.md (the budget section), each number with its reason. The limits are in `services/web/test/browser/budget.json`.

The gate check is `node test/browser/budget-check.mjs`, run in CI's web-tests job and so by the landing gate. It takes 19 to 21 s here, against the ticket's 60 s allowance.

**Frame timing on a shared machine.** Frame time is measured as the main thread's CPU per frame (CDP's `ThreadTime`). Wall-clock p95 and dropped frames are reported but not gated. Here is why. At load 20 to 27 on this 12-core machine, identical runs of the skeleton moved from 17 to 32 ms p95 and from 0 to 10% dropped frames. CPU time held at 2.6 to 2.8 ms. A timing that is over its limit is measured up to three times, and the best one counts. A real regression, such as every row in the DOM, misses all three.

**A bug the check found.** It found one in the skeleton before this report was written. `ResizeObserver` reports a row that was unmounted while scrolling as 0 px, so the thread's measured height collapsed, and a new row no longer kept the thread at the bottom. Rows now stop being observed when they unmount.

## 3 · State management, chosen against two alternatives

The budget check's `--variant context` replaces Glacier's Board with a single subscription at the screen's top, which is what a React context or a top-level `useState` holding the store gives you. The list and selectors stay the same. Three runs each (`data/state-*.json`):

| | One ticket (CPU) | Churn: 50 ticket changes + 50 thread rows (CPU) | Board scroll (CPU/frame) | Thread scroll (CPU/frame) |
|---|---|---|---|---|
| Store + selectors (chosen) | 2.8, 2.4, 2.8 ms | 307, 345, 290 ms | 2.7, 2.8, 2.8 ms | 2.2, 2.3, 2.2 ms |
| One top-level subscription | 3.7, 3.1, 2.9 ms | 357, 351, 422 ms | 3.5, 3.5, 3.5 ms | 2.8, 2.6, 2.9 ms |
| Today's imperative modules | 73–85 ms | — | 1.0 ms | 11.7 ms at 10,000 rows |

With virtualization, the selectors win by 20 to 30%, not by orders of magnitude. The orders of magnitude come from the list and from deltas. The selectors matter for what they isolate: with one top-level subscription, every thread row that arrives renders the Board. Zustand, Redux Toolkit, TanStack Query and signals were weighed on what they do (ARCHITECTURE.md, "Chosen against"). None is a clear win over the shell's own `useSyncExternalStore` pattern with a selector step, which the ticket's constraint prefers.

## 4 · One list, chosen with measurements

`--variant all` puts every Board row in the DOM, and `--variant cv` adds `content-visibility: auto`. The selectors are the same in both (`data/list-*.txt`):

| | First row | DOM nodes | One ticket (CPU) | Scroll (CPU/frame) | Thread paging, CPU per 1,000 rows |
|---|---|---|---|---|---|
| VirtualList (chosen) | 29 ms | 385 | 2.6 ms | 2.6 ms | 16 ms |
| All rows | 166 ms | 12,118 | 19.1 ms | 4.9 ms | 72 ms |
| `content-visibility: auto` | 95 ms | 12,118 | 22.2 ms | 8.5 ms | 69 ms |

The thread paging column shows the cost spreading. With every Board row mounted, each page of thread history renders the Board's 1,500 rows as well.

## 5 · The data plan and its runner tickets

The plan per key screen is in ARCHITECTURE.md (the data plan section). It needs five runner or protocol changes, each filed on the ov board:

| Ticket | What it does | What it saves |
|---|---|---|
| **ov-1762** Web: the browser hears the runner's events | The wasm session subscribes to the `Event` stream the daemon already broadcasts. A push `Transport` replaces `polling.ts` | 0.7 MB/min on every page, and the re-reads themselves |
| **ov-1763** Runner: task.list sends only what changed since a board revision | A summary form, a board revision, and `since=` | 23 MB/min on the Board, down to a few hundred bytes per change |
| **ov-1764** Runner: the plan says what changed instead of being read whole | A plan revision, `plan_changed`, and `since=` | 22 MB/min on Plan |
| **ov-1765** Runner: landings listed by time, a page at a time, with a change event | `landing.list` with a cursor, and `landing_changed` | The Landings page (ov-1759) never reads everything |
| **ov-1766** Runner: a ticket's brief and its notes paged from the newest | `task.notes` with a cursor, and `task_changed` saying which part changed | A ticket stops re-reading every note every 5 s |

The orchestrator pane needs no runner change. `agent.rows` already pages, and `agent.rows_follow` already follows. Needs you needs only ov-1762, because `needs_you_changed` already exists.

## 6 · What was built

| Acceptance item | Where |
|---|---|
| Measurements | §1; `data/` |
| A budget, each number with its reason | ARCHITECTURE.md, the budget; `services/web/test/browser/budget.json` |
| Architecture document | `services/web/src/client/ARCHITECTURE.md` |
| State management: one subscription layer, selectors, no module state or per-screen timers | `glacier/sync/sync.ts`, `glacier/store/store.ts`, `glacier/select/hooks.ts`; §3 |
| A data plan per key screen, with runner tickets filed | ARCHITECTURE.md, data plan; §5 |
| One virtualized list | `glacier/components/list/`; §4 |
| A working skeleton with tests, and lint rules | `glacier/`; `test/glacier-store.test.ts`, `test/glacier-list.test.ts` (19 tests); `scripts/glacier-lint.mjs` with its self-test and a shrink-only baseline of today's 68 module-level mutable bindings and 8 `setInterval`s |
| A browser check in the landing gate, seen failing on today's client | `test/browser/budget-check.mjs` in ci.yml's web-tests; §1 |
| A migration path for ov-1760 | ARCHITECTURE.md, migration |

## 7 · Decisions taken without asking

- **Measured on Carson, not studio.** The runner output is real (Carson's canary daemon and the ov board). Studio wasn't reachable from this step. Numbers that depend on the machine are CPU times, which travel between machines better than wall time.
- **The gate checks Glacier's skeleton, not today's client.** Today's client fails the budget by design (§1). Gating it would block every web landing until ov-1760 is done. `--client today` keeps the comparison runnable (`--wasm DIR` with a built `crates/web`).
- **Frame time is gated as main-thread CPU per frame.** Wall-clock frame time is reported only (§2).
- **Today's Board is fed its projection by a JS port of `web_board::board`** (`budget-fixture.mjs`, `webBoard`). The browser side of today's cost is the DOM work, and that is measured exactly. The wasm decode of 1.95 MB of protobuf isn't counted, so today's real cost is higher than the table shows.
- **Glacier's stylesheet isn't in the shipped bundle yet.** `glacier/glacier.css` is served by the budget check. ov-1742 adds it to `scripts/styles.mjs` when the first Glacier screen ships, so this ticket changes nothing a person sees.
- **Groups, titles and refusals come from the core (R-112).** A ticket carries the `group` the core put it in, and `group` entities carry titles, tabs and order. The skeleton has no copy of its own, so `shared-core-lint` stays at zero for `glacier/`. The fixture stands in for the core's projection until ov-1742 adds it to `crates/client`.
- **The ticket entity is a summary.** Its fields are key, title, group, since, rank and agent. The brief and the notes are their own reads (ov-1766), so the Board never carries intent and acceptance text.
