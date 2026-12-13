# ov-1784: checks on 393b3fe6a

Built from 393b3fe6a: wasm with `crates/web/build.sh --channel canary`, dist
with `services/web/build.sh --channel canary` (size gate: 1,593,465 bytes as
brotli, within limits), helper binaries with `FARCOOLER_CHANNEL=canary`.
`FARCOOLER_BASE` (2c1ae6eb2) and the landing base 79cca0c9a are ancestors.

| Check (services/web) | Result |
| --- | --- |
| `node scripts/glacier-lint.mjs`, and `--self-test` | pass (was 3 problems, see below) |
| tsc (both configs), copy lint, shared-core lint, web-client tree check, web-gate inputs | pass |
| `npm test`: token lint, vitest 618 of 618, needs 53 of 53 | pass |
| board-check, chat-check, chat-files-check | pass |
| engine-check (fixture from `ov1486_a_board`), passkey-keep-check, pins-check | pass |
| plan-render-check, real-refusals-fingerprint-check | pass |
| review-check (with the `web_review_browser_bridge` fixture) | pass |
| shell-check, split-check, ticket-check, work-check | pass |
| csp-check `--fake-daemon --tunnel-delay 100` | pass |
| sleep-check `--engines chromium --split` | pass |
| rtc-walk.mjs (three engines) | pass |
| join-walk.mjs (`csp-check --join`), terminals-walk.mjs (`csp-check` two-runner workday) | pass |
| local-workday, idle-check, connect-capture | pass |
| ov-1754's gate: budget-check `--counts`, frame-check, board-glacier-check, gallery-check | pass |
| pane-check | pass |
| budget-check in full, timings included | pass |

Also `cargo test -p farcooler-client --lib`, 485 of 485. No Rust changed since
f818c46a6, so crates/web's tests and clippy were not run again.

## What this round fixed

- **glacier-lint**: `select/clock.ts` held a `Set`, a `let` and a `setInterval`
  at module level. `mountGlacier` now makes one `Clock` (`sync/clock.ts`) and the
  screens reach it through the Glacier context. The lint and its baseline are
  unchanged.
- **A ticket moved between workspaces vanished from the Board on screen** when
  the old board's reply landed last. The store keeps what each topic last said
  of an entity, so one board's drop leaves the ticket as the other board has it.
  `test/glacier-board-link.test.ts` ("a ticket moved to another workspace") runs
  `runnerLink`, `PushTransport`, `Sync` and `Store` with the reads landing in
  each order, with a read from before the move landing late, with the old board
  read whole again, and after missed events.
- **The same loss in the new board's Done tab**, found while fixing it: a page
  left out a ticket the old board dropped while the page was on its way.

Five of those move tests and one store test fail on the code before this round.

## The rebase onto 79cca0c9a

Where main had already solved what the Board's commits solved, main's way was
kept:

- `applyChanges` takes a changed `v` either way: main's wording, same code.
- A history page only adds: `Store.page`, not the Board's `add` flag. It now
  also holds the page's whole contents for the topic, and leaves alone what
  deltas touched since it was asked.
- A late page is dropped after a new snapshot (main) or a new connection (the
  Board).
- Thread rows are styled by `pane.css`; the Board's copy of the old rules went.

`boardView` and `countsView` were added so a thread's rows don't sort the board
again. `boardView` has ov-1824's shape, which also changes these two files.

Screenshots beside ov-1751's page are in `../ov-1756/`. They were not retaken
for the report: the Board's layout is unchanged, and the pane beside it in them
is the one from before ov-1743.
