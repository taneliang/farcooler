# ov-1756 · Web: the Board as one grouped list

This builds ov-1751's Board (`../ov-1751/board.html`). It is one list with four groups, in the order you act on them: **Needs you, In progress, Up next, Landed today**. **Backlog** and **Done** (with Canceled) are tabs. Each row shows a status glyph, the ticket's id, its title and its age. The page has no Unread tag, no Mark read, no Refresh and no agent names. The agent's name is in the glyph's tooltip, for example "In progress · Claude".

## Screenshots

Each pair shows ov-1751's drawing on the left and the built Board on the right. The built side is the real frame, stylesheets and sprite, drawn by `test/browser/board-glacier-check.mjs`.

| | Light | Dark |
|---|---|---|
| 1280 | [compare-1280-light.png](compare-1280-light.png) | [compare-1280-dark.png](compare-1280-dark.png) |
| Phone (390) | [compare-phone-light.png](compare-phone-light.png) | [compare-phone-dark.png](compare-phone-dark.png) |

The built screens alone are `board-*.png`, and ov-1751's crops are `ov-1751-*.png`. `board-1280-done-light.png` is the Done tab, read in pages.

To redraw them, run `node test/browser/board-glacier-check.mjs ../../.claude/agent/reports/ov-1756` in `services/web`.

**Differences from the drawing, on purpose or not yet:**
- **In progress glyphs.** They are rings with no fill. The drawing fills them with the agent's progress, but `task.list`'s summary row carries no progress, and the client doesn't invent one.
- **New ticket.** The ghost button is left off. The frame has no create flow yet.
- **Shell chrome around the Board.** The pane's thread and composer are ov-1743's, and the frame is ov-1742's. Both are drawn here only as context.

## How it reads (ov-1754's data plan)

| Piece | Where |
|---|---|
| Groups, glyphs, tooltips, ages, words, and which reads make up each tab (R-112: the client compares no status word) | `crates/client/src/glacier_board.rs`. wasm exports: `glacierBoard`, `glacierBoardReads`, `glacierBoardWords`, `glacierAge` |
| The read: ov-1763's summary form. Returns one page, or every page, or only what changed `since` a revision. An older runner without `board_summary` is read whole and cut to the same shape | `crates/client/src/session/glacier_board.rs`. wasm export: `WebRunner.boardSummary` |
| First tab: read once, then only `since` the board's revision when `task_changed` says this board moved. Only a `readAgain` reply re-reads the whole board | `services/web/src/client/glacier-board-link.ts` |
| Backlog and Done: the first page when the tab opens, then the next page as the list nears its end (`VirtualList.onNearEnd`). Never re-read on an event | same file |
| The screen: `VirtualList` with 36 px rows (48 px without the id on a phone), and ov-1741's `Tabs`, `StatusGlyph`, `Skeleton` and `EmptyState` | `services/web/src/client/glacier/screens/Board.tsx` |
| In the app: the frame's page slot draws this Board for the Board list. The old `board-screen.ts` now reads only an open ticket, so its 5 s full-board poll is gone | `glacier-host.tsx`, `app.ts` |

Each row selects its own ticket, and each ticket's `v` is a hash of what it says. A change to one ticket therefore reaches the store as that one entity and redraws that one row.

## Checks run

- **ov-1754's gate.** `node test/browser/budget-check.mjs` passes on the 1,560-ticket fixture board. The Board's numbers:
  - 33 rows in the DOM
  - first row in 116 ms cold
  - 3.3 ms CPU per frame while sweeping Done
  - one ticket changing: 3 ms CPU and 1 DOM node
  - idle: 0 bytes a minute
  - 418 DOM nodes in all

  The wall-clock frame lines are reported only, not gated. They were over on the baseline run on this loaded machine as well.
- **`node test/browser/board-glacier-check.mjs`** (new, added to CI's web-tests job). It checks:
  - the groups, their order and their counts
  - each row's parts
  - that Unread, Mark, Refresh and agent names are absent
  - Done unread until its tab opens, then paged in as it scrolls
  - one rename touches one row only
  - no bytes over 6 s of idle
  - J / K and Enter open a ticket by the URL, with no reload
  - phone rows are 48 px with no id
  - no sideways scroll
  - no CSP or console errors
- `node test/browser/frame-check.mjs`. It caught the list missing at mount (focus had nowhere to land). That is fixed.
- vitest: 51 files and 563 tests, plus `test/glacier-board-link.test.ts` (new).
- `tsc` for the client, `glacier-lint`, `token-lint`, `shared-core-lint`, `file-size-budget`, and `web-client-tree-check`.
- `cargo test -p farcooler-client` (glacier and event_json) and `cargo check --target wasm32-unknown-unknown` in `crates/web`.
- **Not run:** a build of the wasm module itself, because `wasm-bindgen-cli` isn't installed here. So the real app wasn't driven end to end against a runner.

## Decisions taken without asking

- **Landed today** is every done ticket since the viewer's local midnight. The first tab pages Done, 50 at a time, until a page ends before today. The Done tab holds the earlier ones, so each ticket is in exactly one group.
- **Canceled rows** use ov-1741's `fail` glyph, the only crossed shape, with "Canceled" in its tooltip. No new glyph or token was added.
- **The first tab's revision** is the lowest one its reads returned, so asking `since` it misses nothing.
- **Harnesses of the old pages** give the frame no Board words, so those browser checks keep exercising the old Board's ticket page.

## Fix round 1 (Dec 9)

The ticket was turned back with no reviewer note. Its only new entry is the engine's finding that the last build left a `cargo test` and its shells running. So this round checks everything again from scratch and leaves nothing running.

- **ov-1754's gate.** `budget-check` is within budget (26 s run, load about 35 on 12 cores). At load 66–71 it went over, but only on wall-clock lines (cold first row 426 ms, long tasks while sweeping). The thread screen, which this ticket doesn't touch, went over the same way. The CPU-per-frame lines stayed within budget even then: board 2.6 ms, one ticket 2.5 ms and 1 DOM node.
- **The other checks:**
  - `board-glacier-check` and `frame-check` pass.
  - vitest: 51 files, 563 tests.
  - The client's `tsc` passes.
  - `glacier-lint`, `token-lint`, `shared-core-lint`, `file-size-budget` and `web-client-tree-check` pass.
  - `cargo clippy -p farcooler-client --all-targets -D warnings` passes, as does `crates/web`'s clippy for wasm32. The warnings left are older than this ticket.
  - `cargo test -p farcooler-client --lib`: 466 pass. The 2 `ffi::rows_phone_tests` fail only because they need a built `farcoolerd`.
- **Change: `board-glacier-check` gives the cold boot 120 s.** At load 66, its first case missed the 30 s default waiting for the frame to boot, so the gate would have flaked on a busy host. Only the boot wait changed. Every behaviour the cases check keeps the default timeout.

## ov-1784: restart on Opus (Dec 10)

The reviewed candidate (8e7c47726) was merged with main (2c1ae6eb2, ov-1771's gate repairs; no conflicts) and handed back unchanged. These checks ran against a built canary wasm module (`crates/web/build.sh --channel canary`, wasm-bindgen 0.2.129) and `dist/` (`./build.sh --channel canary`; size-gate passes at 1,574,670 bytes brotli). Each check was invoked as CI's web jobs invoke it.

| Check | Result |
|---|---|
| board-check, chat-check, chat-files-check, engine-check (fixture from `ov1486_a_board`), passkey-keep-check, pins-check, plan-render-check, real-refusals-fingerprint-check, review-check (with the `web_review_browser_bridge` fixture), shell-check, split-check, ticket-check, work-check | pass |
| csp-check `--fake-daemon --tunnel-delay 100` | Run 1 failed on one line only: keystroke echo under load, p95 173.7 ms against a 100 ms limit, at host load ~23 on 12 cores. Every functional step passed. Run 2 passed at load ~11, with p95 88.1 ms |
| join-walk (`csp-check --join`, real runner and CLI) | pass |
| terminals-walk (`csp-check --workday-runner`, real runner and CLI) | pass |
| sleep-check `--engines chromium --split` | pass |
| rtc-walk (Chromium, WebKit, Firefox; turnsrv) | pass |
| budget-check (ov-1754's gate) | within budget in 21 s. One ticket: 2.7 ms CPU and 1 DOM node. Idle: 0 B/min. 418 DOM nodes |
| board-glacier-check, frame-check | pass |

## ov-1784: checks again on the landing base (Dec 10, after the workflow change)

The branch was merged twice more since the table above (cf4e87174, ov-1779's relay retry; b4f5084e5, ov-1765's `landing.list`). Neither merge touches `services/web` or `crates/web`, but ov-1765 adds a capability to `crates/protocol`, which the wasm module compiles in. So the canary wasm module and `dist/` were built again from 8c550d477 (`crates/web/build.sh --channel canary`, wasm-bindgen 0.2.129; `./build.sh --channel canary`), and every check was run again against them, as CI's web jobs invoke it. Host load was 11 to 45 on 12 cores.

| Check | Result |
|---|---|
| board-check, chat-check, chat-files-check, engine-check (fixture from `ov1486_a_board`), passkey-keep-check, plan-render-check, real-refusals-fingerprint-check, review-check (with the `web_review_browser_bridge` fixture), shell-check, split-check, ticket-check, work-check | pass |
| pins-check | Run 1 failed: A's enrollment never showed its compare code in 60 s, and the four later cases need A's passkey. It ran beside work-check and board-check at load ~34. Run 2, alone: every case passed |
| csp-check `--fake-daemon --tunnel-delay 100` | Run 1 stopped at the same step, waiting 60 s for the compare code, while other browser checks ran beside it. Run 2, alone at load ~12: passed, keystroke echo p95 75.4 ms |
| join-walk (`csp-check --join`, real runner and CLI) | pass |
| terminals-walk (`csp-check --workday-runner`, real runner and CLI) | pass |
| sleep-check `--engines chromium --split` | pass |
| rtc-walk (Chromium, WebKit, Firefox; turnsrv) | pass |
| budget-check (ov-1754's gate) | within budget in 21 s. One ticket: 2.9 ms CPU and 1 DOM node. 418 DOM nodes |
| board-glacier-check, frame-check | pass |
