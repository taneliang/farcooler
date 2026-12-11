# Needs you in Glacier · ov-1755

ov-1751's Needs you screen (needs.html), built in Glacier: the one place that lists everything waiting on the owner.

## Screenshots

`screens/`: ours (`needs-*`), ov-1751's page at the same size (`ov-1751-*`), and each pair side by side (`pair-*`: ours on the left). 1280 × 800 and 390 × 844, light and dark. They are drawn by `services/web/test/browser/needs-check.mjs screens/` over `frame-harness.tsx`, which holds ov-1751's content as the core would project it.

## What was built

| Acceptance item | Where |
|---|---|
| 36 px rows, one item open inline with its answers; J/K move, 1–9 answer, R replies, Enter opens the ticket | `glacier/screens/Needs.tsx`, `glacier/select/needs.ts`, `glacier.css`. Phone: 48 px rows without the id, 40 px answers |
| Engine drafts merged in, Approve the primary | A draft's card is already a decision in `needs_you.list` (`workflow_drafts` puts it in Needs Decision). The core recognises it by the Engine's own test (options exactly `approve <code>` and `decline`, the code shown in the question) and names its answers Approve (primary) and Decline (`glacier_shell::needs`) |
| The runner's own items under Runner | Items with no ticket and no terminal, and Claude sign-in, are the Runner group, whose head always shows. Yours / Everyone else / On other runners show heads only when the list splits |
| The Plan's Needs You section and the footer count go | `plan-view.ts` (the section, and the "N need you" and "N tickets need you" facts), `plan-tab.ts` (`setNeeds`), `index.html` and `app.ts` (`#bar-count`). The count stays on the sidebar item and in the tab title (`glacier-host.tsx`, from the store) |
| Fetches only open items, updates by item | The `needs` topic is each runner's `needs_you.list` (open items only), read again only on `needs_you_changed`; the push transport sends the store only rows whose `v` changed. The old 5 s Needs You poll is gone |
| An answer clears the item here and in the pane without a refetch | `Actions.answer`: an optimistic drop, then the drop as the write's truth. Agents carry a `calm` glyph (and `calmUrgent`), so the asking agent's sidebar glyph and the pane rail's urgent mark clear at once. `PushTransport.write` forgets the item, so if the runner asks again it comes back. `needs-check.mjs` asserts no topic reopens and no byte arrives |
| ov-1754's gate check passes | `node test/browser/budget-check.mjs`: within budget |

## Checks run

- `cargo test -p farcooler-client --lib glacier_shell`: 8 passed.
- `npx vitest run`: the web suite, 566 tests in 51 files, including `test/glacier-needs.test.ts` (new), `glacier-store`, `glacier-link`, `plan-column`; and `test:needs` (needs, fleet, scope), 53 tests.
- `node test/browser/needs-check.mjs`: rows, keys, answers, a draft, a reply, a refusal, phone sizes, no sideways scroll, no console error or CSP violation, in light and dark.
- `node test/browser/budget-check.mjs`: within budget. Under a load average of 50 to 80 on this 12-core machine (other worktrees building), its wall-clock sweep timings on the Board and thread miss. Those screens are untouched here. At normal load it is within budget.
- `frame-check.mjs` and `shell-check.mjs`, whose harnesses now draw this screen. shell-check also covers the status screen on a Needs you URL and the footer kept under Needs you.
- `npx tsc --noEmit` for both configs; token-lint, glacier-lint and shared-core-lint are clean.

- `node test/browser/csp-check.mjs --fake-daemon … --workstation-only` on the real wasm build (crates/web/build.sh, then build.sh), after the review (see below).

Not run here: `local-workday.mjs` and csp-check's workday walk (`--workday-runner`) need the real daemon. Both are retargeted to the new screen.

## After review

- **Runner items are named by their runner.** `frame.connect` and `frame.join` take the runner's label (app.ts passes `target.label`); `runnerLink` sends `{runners: [{id, name, items}]}`, so an item with no ticket or terminal (a Claude sign-in) shows its runner's name in the id column. `glacier-link.test.ts` checks both names reach the projection.
- **csp-check drives Glacier's screen**: `.g-need` rows (the runner from `data-need`), `.g-needs-runner` notes with Connect, every workspace's items on Needs you, Enter on an item to its ticket, the decision answered by the row's own button. The card's sheet is opened from the plan ticket, since Needs you has no Details button.
- Running it found two bugs in the first round, both fixed and covered by `shell-check.mjs`. First, reloading on Needs you before the runner connected hid the status screen's Connect: Needs you now takes the page only on the work screen. Second, Needs you hid the old page's footer, which holds Terminals, Commands, the runner's health and the runner switcher. The old page now keeps its place and shows only its footer under the screen.
- **The workspace picker counts nothing.** Its per-workspace counts came from the fleet's Needs You poll, which went in the first round. ov-1751 keeps the count on the Needs you item and in the tab title, and counting per workspace would mean polling again.

## Decisions taken without asking

- **Drafts come from Needs You, not the Engine.** The draft's card is already a Needs You decision, so reading `engine.read` (the whole workflow state) would fetch more for the same item. The core labels it.
- **R replies only where a free answer is taken**: a decision or a review thread, sent as the ticket's answer. An ask takes only its options, and a draft only Approve or Decline.
- **The old fleet stays** for the runners it dials behind the one in front (their "can't reach" notes and Connect buttons now show on the screen) and for a card's answers, read once when a card opens. It goes with the ticket page (ov-1757).
- **Ages refresh when the screen renders**, not on a clock: the Glacier lint forbids timers.
- **The old pages stay mounted, hidden, behind the screen**, so the terminals' DOM they hold is there when you go back.

## Rebase onto 4d5c0b69c (Dec 10)

The 12 commits were rebased onto landing base 4d5c0b69c. The rebase applied without conflicts: the six commits between the old base (5f8b11889) and 4d5c0b69c (ov-1766, ov-1775) change Rust crates, the proto and gate scripts, but nothing under `services/web`. The listed files (app.ts, glacier-host.tsx, glacier-link.ts, glacier/app.tsx, glacier.css, frame-harness.tsx, harness-shell.ts, glacier-link.test.ts) carry this branch's changes unchanged.

Checks run after the rebase:
- `npm run lint:tokens`: passes
- `npx tsc --noEmit`: clean
- `npx vitest run`: 98 of 101 tests passed in the full run. The one failure was `tunnel.test.ts` "a runner that ends the session with timeout is no_path", a vitest worker timeout ("Timeout calling onTaskUpdate") on a loaded host. This branch does not touch the tunnel code. Run again on its own with `glacier-link.test.ts`: 59 of 59 pass.
- `npm run test:needs`: 53 of 53 pass.

## Restart as ov-1782 (Dec 11)

The last three landings failed on test-leak-check leftovers from load-timed-out tests (ov-1771 and ov-1779's leak-check gap), not on this change. The branch was rebased onto 2c1ae6eb2, which holds ov-1771's repairs. The rebase applied without conflicts, because those commits touch no file under `services/web`.

The wasm (`crates/web/build.sh --channel canary`, wasm-bindgen 0.2.129 as `crates/web/Cargo.lock` holds) and `dist/` (`services/web/build.sh --channel canary`) were built, then every browser check ran in the foreground:

| Check | Result |
|---|---|
| board-check.mjs (work_view_bin) | pass |
| chat-check.mjs | pass |
| chat-files-check.mjs | pass |
| csp-check.mjs --fake-daemon --tunnel-delay 100 | pass, after one fix (below) |
| csp-check.mjs --join (join-walk.mjs) | pass |
| csp-check.mjs workday on two Rust runners (terminals-walk.mjs) | pass |
| engine-check.mjs (fixture from `ov1486_a_board`) | pass |
| passkey-keep-check.mjs | pass |
| pins-check.mjs | pass on the second run. The first run timed out at 60 s while a cargo build had the load at 24 |
| plan-render-check.mjs | pass |
| real-refusals-fingerprint-check.mjs | pass |
| review-check.mjs (`web_review_browser_bridge` fixture) | pass |
| rtc-walk.mjs | pass |
| shell-check.mjs | pass |
| sleep-check.mjs --engines chromium --split | pass |
| split-check.mjs | pass |
| ticket-check.mjs | pass |
| work-check.mjs | pass |
| budget-check.mjs (ov-1754's gate) | within budget |
| frame-check.mjs, needs-check.mjs | pass |

Also: `npx vitest run` (566/566), `npm run test:needs` (53/53), both `tsc --noEmit` configs, token-lint, glacier-lint, `cargo test -p farcooler-client --lib glacier_shell` (8/8), and `cargo clippy -p farcooler-client --all-targets -D warnings` (clean).

**The fix.** The full fake-daemon csp-check had never run on this branch, because the earlier rounds ran `--workstation-only`. It failed with "build-box was answered []". Needs you drops a row as the answer is sent, so the row is gone before the fake daemon writes its answers file. The walk now waits up to 30 s for that write before it reads the file.
