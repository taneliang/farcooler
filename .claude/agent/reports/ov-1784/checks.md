# ov-1784: checks after the rebase onto 79cca0c9a

Built from f818c46a6: wasm with `crates/web/build.sh --channel canary`, dist
with `services/web/build.sh --channel canary` (size gate: 1,590,601 bytes as
brotli, within limits), helper binaries with `FARCOOLER_CHANNEL=canary`.
`FARCOOLER_BASE` (2c1ae6eb2) and the landing base 79cca0c9a are ancestors.
The only change after that build is `test/browser/pane-harness.tsx`.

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
| pane-check (new on main) | pass, after the fix below |
| budget-check in full, timings included | pass |

Also: tsc (both configs), token lint, vitest 610 of 610, `test:needs` 53 of 53,
`cargo test -p farcooler-client --lib` 485 of 485, `cargo test` of crates/web,
and `cargo clippy -p farcooler-client --all-targets`.

pane-check failed first (16 cases): main's `pane-harness.tsx` drew the Board
with the old props (`label`, no `words`), so the page threw on load. The harness
now passes the Board's words.

## The rebase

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
