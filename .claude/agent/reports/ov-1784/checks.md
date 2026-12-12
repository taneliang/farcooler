# ov-1784: checks on fd27e4f07

Built from the committed tree: wasm with `crates/web/build.sh --channel canary`,
dist with `services/web/build.sh --channel canary`, helper binaries with
`FARCOOLER_CHANNEL=canary`. `FARCOOLER_BASE` (2c1ae6eb2) is an ancestor.

| Check | Result |
| --- | --- |
| tsc (client), token lint | pass |
| vitest / vitest needs | 576 of 576 / 53 of 53 |
| board, chat, chat-files, engine, passkey-keep, pins, plan-render | pass |
| real-refusals-fingerprint, review (with its Rust bridge), shell, split, ticket, work | pass |
| csp-check `--fake-daemon --tunnel-delay 100` | pass |
| sleep-check `--engines chromium --split` | pass |
| rtc-walk (three engines) | pass |
| join-walk (`csp-check --join`), terminals-walk (two-runner workday) | pass on rerun |
| local-workday | pass on rerun |
| idle-check | pass |
| ov-1754's gate: budget, frame, board-glacier, gallery | pass |

The first run of join-walk, terminals-walk and local-workday failed because
`farcoolerd` had not been built beside the CLI (the runner could not open a
terminal). Built as CI's web-workday job builds it, all three passed.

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

Known limit: a tab page that fails is asked for again on a scroll, a reconnect
or reopening the tab, not on a timer. A tab too short to scroll shows its
loading rows until then.
