# ov-1784: checks on 552322d5b

Built from the committed tree: wasm with `crates/web/build.sh --channel canary`,
dist with `services/web/build.sh --channel canary` (size gate passed), helper
binaries with `FARCOOLER_CHANNEL=canary`. `FARCOOLER_BASE` (2c1ae6eb2) is an
ancestor. Every check passed on its first run.

| Check (services/web/test/browser) | Result |
| --- | --- |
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
| budget-check in full, timings included (5 runs) | pass |

Also: tsc (both configs), token lint, vitest 588 of 588, `test:needs` 53 of 53.

Screenshots beside ov-1751's page are in `../ov-1756/`; this change does not
alter the layout, and they were not retaken.

## The review's defects, each with a test seen failing first

- Short Backlog or Done tab never paged: `board-glacier-check.mjs`, the short
  Done and canceled-only cases; `glacier-board-link.test.ts`, "asks for the
  next page when asked again".
- Row ages froze: `board-glacier-check.mjs`, "row ages move on".
- "Landed today" across midnight: `glacier-board-link.test.ts`, "the Board
  across midnight".
- A late tab page undoing a newer delta: `glacier-board-link.test.ts`, "a tab
  read that lands after a newer change".

Found by the next review, fixed in 94b60310d and 552322d5b, each with a test:

- The Board drew tickets of a workspace left a moment ago.
- "Landed today" stopped at the first page of Done, and reading on could loop on
  stale cursors.

Known limit: a tab page that fails is asked for again on a scroll, a reconnect
or reopening the tab, not on a timer. A tab too short to scroll shows its
loading rows until then.
