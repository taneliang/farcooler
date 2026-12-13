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
- `frame-check.mjs` and `shell-check.mjs`, whose harnesses now draw this screen. shell-check also covers the status screen on a Needs you URL and the old page held unshown behind Needs you.
- `npx tsc --noEmit` for both configs; token-lint, glacier-lint and shared-core-lint are clean.

- `node test/browser/csp-check.mjs --fake-daemon … --workstation-only` on the real wasm build (crates/web/build.sh, then build.sh), after the review (see below).

Not run here: `local-workday.mjs` and csp-check's workday walk (`--workday-runner`) need the real daemon. Both are retargeted to the new screen.

## After review

- **Runner items are named by their runner.** `frame.connect` and `frame.join` take the runner's label (app.ts passes `target.label`); `runnerLink` sends `{runners: [{id, name, items}]}`, so an item with no ticket or terminal (a Claude sign-in) shows its runner's name in the id column. `glacier-link.test.ts` checks both names reach the projection.
- **csp-check drives Glacier's screen**: `.g-need` rows (the runner from `data-need`), `.g-needs-runner` notes with Connect, every workspace's items on Needs you, Enter on an item to its ticket, the decision answered by the row's own button. The card's sheet is opened from the plan ticket, since Needs you has no Details button.
- Running it found two bugs in the first round, both fixed and covered by `shell-check.mjs`. First, reloading on Needs you before the runner connected hid the status screen's Connect: Needs you now takes the page only on the work screen. Second, Needs you hid the old page's footer, which holds Terminals, Commands, the runner's health and the runner switcher. The footer has since gone altogether (ov-1778, see the last rebase below); the old page keeps its place, unshown, behind the screen.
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

## Rebase onto fdd9c29f2 (Dec 11)

The landing base had gained ov-1778 (only Glacier's frame is drawn). The 19 commits were rebased onto it, and these conflicts were resolved:

- **The footer is gone**, so the earlier fix that showed it under Needs you went with it: `a98540062`'s subject still says "the old page shows its footer", which is no longer true. Needs you takes the page, and the old page stays mounted behind it, unshown (`shell.css`). The runner, Commands and the rest are in the frame's sheets and palette.
- **Only live terminals are agents** (ov-1778). An asking agent's `calm` glyph is therefore always `run`, and `calmUrgent` had nothing left to say, so it was removed.
- `runnerLink` keeps both changes: the shared event feed and `reread` (ov-1778), and the answers written to the runner they came from, with each runner named (this ticket).
- `glacier_shell::words` had passed `json!`'s recursion limit, so the Needs you words are their own function.
- `owner-harness.ts` no longer fills `#bar-count`, which this ticket removes.
- **csp-check's workday walk** waited for `#work` to be visible after Add Runner. A runner just added lands on Needs you, so it now waits for it to be attached.
- **rtc-walk was already failing on the landing base** (checked by building fdd9c29f2 by itself and running the walk there): `connect` waited for a live terminal that nothing opens since ov-1778 made the Board the landing. It now opens one from the Agents list.

The wasm and `dist/` (`--channel canary`) were built, then these ran in the foreground on a 12-core machine at a load average of 13 to 25:

| Check | Result |
|---|---|
| board-check.mjs | pass |
| chat-check.mjs, chat-files-check.mjs | pass |
| csp-check.mjs --fake-daemon --tunnel-delay 100 | pass on the second run. The first failed one limit, keystroke echo under load at 117.8 ms p95 (limit 100) |
| csp-check.mjs --join (join-walk.mjs) | pass |
| csp-check.mjs workday on two Rust runners (terminals-walk.mjs) | pass, after the fix above |
| local-workday.mjs (terminals-walk.mjs), not run in earlier rounds | pass |
| engine-check.mjs | pass |
| passkey-keep-check.mjs, pins-check.mjs | pass |
| plan-render-check.mjs, real-refusals-fingerprint-check.mjs | pass |
| review-check.mjs | pass |
| rtc-walk.mjs, chromium, webkit and firefox | pass, after the fix above |
| shell-check.mjs, frame-check.mjs, needs-check.mjs | pass |
| sleep-check.mjs --engines chromium --split | pass; its two new-network cases are skipped without --turnsrv, as in CI |
| split-check.mjs, ticket-check.mjs | pass |
| work-check.mjs | pass on the third and fourth runs. The first two each failed one case, a different one, waiting 5 s for the palette |
| budget-check.mjs (ov-1754's gate) | within budget |
| idle-check.mjs | within budget: 760 bytes a minute, about 1,860 with SSH (budget 2,048) |

Also: `npx vitest run` (569/569), `npm run test:needs` (53/53), both `tsc --noEmit` configs, `sh scripts/lint-gate.sh`, token-lint, glacier-lint, size-gate, `cargo test -p farcooler-client --lib glacier_shell` (10/10) and `cargo clippy -p farcooler-client --all-targets -D warnings`. The screenshots were drawn again and are pixel for pixel the ones in `screens/`.

## Onto the orchestrator pane (Dec 12)

The branch was rebased onto `origin/main` (c78bd23c3), which holds `FARCOOLER_BASE` (2c1ae6eb2) and the orchestrator pane (ov-1743, ov-1781). 15 files conflicted, and landing would have refused them. It is a rebase, not a merge, because the landing's replay skips merge commits.

- **One question, drawn twice.** ov-1743 gave a need `options` and `via` for the pane's card, and this ticket gave it `answers`, each with its `press`. The pane now draws the answers that send something, so `options` and `via` are gone, and both places write the same press to the runner the item came from.
- **Which button is filled.** The pane fills only a primary that the runner or a draft names (`marked`), as ov-1781 decided. Needs you always recommends one.
- **A draft's card says Approve and Decline** in the pane too.
- **An answer clears both at once**, the agent's live line in the pane included (`calmLine`). ov-1781's read of Needs you right after an answer stays. The item is gone before that read, so nothing waits for it, and a list that still holds the item puts it back.
- **While Needs you shows, every question in the pane is one line.** shell-check now holds the app's own wiring to that. The screenshots' harness had not wired it.
- **A refused answer on Needs you says why** in ov-1781's sentences.

The wasm and `dist/` (`--channel canary`) were built at bc3e9ac61. Later commits change only tests. Each ran in the foreground, at a load average of 4 to 22 on 12 cores:

| Check | Result |
|---|---|
| board-check.mjs | pass |
| chat-check.mjs, chat-files-check.mjs | pass |
| csp-check.mjs --fake-daemon --tunnel-delay 100 | pass |
| csp-check.mjs --join (join-walk.mjs) | pass |
| csp-check.mjs workday on two Rust runners (terminals-walk.mjs) | pass |
| local-workday.mjs | pass |
| engine-check.mjs | pass |
| passkey-keep-check.mjs, pins-check.mjs | pass |
| plan-render-check.mjs, real-refusals-fingerprint-check.mjs | pass |
| review-check.mjs | pass |
| rtc-walk.mjs (chromium, webkit, firefox) | pass |
| shell-check.mjs | pass, with its new case |
| sleep-check.mjs --engines chromium --split | pass; its two new-network cases are skipped without --turnsrv, as in CI |
| split-check.mjs, ticket-check.mjs, work-check.mjs | pass |
| needs-check.mjs, pane-check.mjs | pass, after the harnesses took the shared shape |
| frame-check.mjs, gallery-check.mjs, connect-capture.mjs | pass |
| budget-check.mjs (ov-1754's gate) | within budget |
| idle-check.mjs | within budget, after its stand-in for the core gave a need its `answers`: 760 bytes a minute, about 1,860 with SSH (budget 2,048) |

Also: `npx vitest run` (591/591), `npm run test:needs` (53/53), both `tsc --noEmit` configs, `sh scripts/lint-gate.sh`, glacier-lint, token-lint, size-gate, web-gate-inputs, `cargo test -p farcooler-client --lib` (479 passed with `farcoolerd` built), `cargo test --manifest-path crates/web/Cargo.toml` and `cargo clippy -p farcooler-client --all-targets -D warnings`.

The 1280 px screenshots were drawn again: the pane beside Needs you is now the real thread.

## After the review of 579b5aa24 (Dec 12)

| Finding | Now |
|---|---|
| Enter drew an error page: the route carried the ticket's key, and the Board reads by id | The need carries `task` (the id) and opens it in the item's own workspace, from any workspace. The link's address names the runner and workspace |
| Items on another runner opened on the runner in front | Enter opens the ticket's card, read from the item's runner. Its Open isn't offered and takes no number key. On this runner, Open also reaches a terminal in another workspace |
| A held number key answered items nobody had read | A held key answers once. A held R opens the reply empty; a held Enter opens one ticket |
| Ages went stale | They follow the page's one 5 s tick, and a tick draws only the ages whose words changed. No new timer: glacier-lint allows none |
| Ages didn't line up | Every age is in the last column; needs-check measures it, and the screenshots are redrawn |

csp-check now reads the ticket that was drawn, where it used to read only the URL: from Billing, from Main, and from the second runner. It also opens a blocked agent's terminal from another workspace and watches an age move. The fake daemon has a blocked agent for this.

Not changed, and already on main (from reading the code, not run): clicking an agent in the sidebar, or its line in the pane, while it has a question on a ticket also puts the ticket's key in the route (`Shell.tsx` `openAgent`, `glacier-host.tsx` `onOpenAgent`, from ov-1742 and ov-1743). On the Board that should reach the same error. It needs its own ticket.

The wasm and `dist/` (`--channel canary`) were built at 245165993, the last commit that changes code. Each check ran in the foreground on that build:

| Check | Result |
|---|---|
| board-check.mjs | pass |
| chat-check.mjs, chat-files-check.mjs | pass |
| csp-check.mjs --fake-daemon --tunnel-delay 100 | pass |
| csp-check.mjs --join (join-walk.mjs) | pass. An earlier run failed because the CLI had been built from a tree with uncommitted screenshots, which stamps it `local`; it passed once rebuilt |
| csp-check.mjs workday on two Rust runners (terminals-walk.mjs) | pass, after the same rebuild |
| local-workday.mjs | pass |
| engine-check.mjs | pass |
| passkey-keep-check.mjs, pins-check.mjs | pass |
| plan-render-check.mjs, real-refusals-fingerprint-check.mjs | pass |
| review-check.mjs, with its Rust fixture session | pass |
| rtc-walk.mjs (chromium, webkit, firefox) | pass |
| shell-check.mjs | pass |
| sleep-check.mjs --engines chromium --split | pass; its two new-network cases are skipped without --turnsrv, as in CI |
| split-check.mjs, ticket-check.mjs, work-check.mjs | pass |
| needs-check.mjs, pane-check.mjs, frame-check.mjs, gallery-check.mjs | pass |
| budget-check.mjs (ov-1754's gate) | within budget |
| idle-check.mjs | within budget: 760 bytes a minute, about 1,860 with SSH (budget 2,048) |

Also: `npx vitest run` (592/592), `npm run test:needs` (53/53), both `tsc --noEmit` configs, `sh scripts/lint-gate.sh`, glacier-lint, token-lint, size-gate, `cargo test -p farcooler-client --lib` (479 passed), `cargo test --manifest-path crates/web/Cargo.toml` and `cargo clippy -p farcooler-client --all-targets -D warnings`.

## After the review of 8c6ecca94 (Dec 12)

The full text of the send-back couldn't be read here (`workflow get` answered "scope denied: known caller required"), so this works from the part quoted in the brief, which stops partway through the second finding.

| Finding | Now |
|---|---|
| A higher-ranked arrival took the open item's place: 1 allowed a request that had just appeared, and a reply being written was lost | The open item is stored by its id as it first shows, so no arrival moves it or its reply |
| The open item answered on another device: the first line opened in its place | Nothing opens by itself, and a line says "The item you had open is no longer waiting. Choose another to open it." J, K, Enter or a click opens the row now in its place. Until then the number keys and R do nothing |
| A refused reply lost its words | They are kept in the store (`ui.replies`) by item until the runner takes the answer. Going to another item or another screen keeps them too. Cancel and Esc still discard them |

Decided here, for the same reason as the first finding:

- **A refused answer no longer takes the place of the item opened since.** It comes back to the list, and the note names it as a button that opens it, with the reply field focused if it was a reply. When it was the only item, it comes back open.
- **While a reply is open, number keys press nothing**, because its answers aren't on screen.

Two more faults found while testing, both in `VirtualList`, both fixed:

- J, K and the arrow keys typed in a reply moved the list.
- When one item left as another arrived, the list kept each height at its old place, so the open card was drawn over the rows below it.

`needs-check.mjs` has nine new cases: an arrival before a number key and during a reply, one item leaving as another arrives, the open item leaving (from the list, from under a focused button, and during a reply), the only item refused, a refused reply sent again, and the reply's own keys. `glacier-needs.test.ts` covers the kept words.

The wasm and `dist/` (`--channel canary`) were built at 410ffb8ec, the last commit that changes code. Each check ran once, in the foreground, on that build, at a load average of 1.5 to 8 on 12 cores:

| Check | Result |
|---|---|
| board-check.mjs | pass |
| chat-check.mjs, chat-files-check.mjs | pass |
| csp-check.mjs --fake-daemon --tunnel-delay 100 | pass |
| csp-check.mjs --join (join-walk.mjs) | pass |
| csp-check.mjs workday on two Rust runners (terminals-walk.mjs) | pass |
| local-workday.mjs | pass |
| engine-check.mjs | pass |
| passkey-keep-check.mjs, pins-check.mjs | pass |
| plan-render-check.mjs, real-refusals-fingerprint-check.mjs | pass |
| review-check.mjs, with its Rust fixture session | pass |
| rtc-walk.mjs (chromium, webkit, firefox) | pass |
| shell-check.mjs | pass |
| sleep-check.mjs --engines chromium --split | pass; its new-network cases need --turnsrv and are skipped, as in CI |
| split-check.mjs, ticket-check.mjs, work-check.mjs | pass |
| needs-check.mjs, pane-check.mjs, frame-check.mjs, gallery-check.mjs, connect-capture.mjs | pass |
| budget-check.mjs (ov-1754's gate) | within budget |
| idle-check.mjs | within budget |

Also: `npx vitest run` (593/593), `npm run test:needs` (53/53), both `tsc --noEmit` configs, `sh scripts/lint-gate.sh`, glacier-lint, token-lint, size-gate, `cargo test -p farcooler-client --lib` (479 passed) and `cargo clippy -p farcooler-client --all-targets -D warnings`. The screenshots were drawn again and didn't change.

## After the review of 4dbc31ab9 (Dec 12)

The full text of the send-back still can't be read here (`workflow get` answers "scope denied: known caller required"), so this works from the part quoted in the brief, which stops partway through the second finding.

| Finding | Now |
|---|---|
| The screen's keys did nothing until someone clicked or tabbed into the list | The list takes the focus as it first shows and as it comes back after being empty (`components/list/claim.ts`): on load or reload, by G I, the sidebar, the sidebar opened over the page, and the palette, and when an item arrives after the last was answered. It is never taken from a field, the composer, a terminal, a dialog or the palette |
| A double-click on an answer also answered the next item | The second press in one place does nothing when the open item changed after the first. That holds whether the browser counts a double-click or two quick clicks, and for a double-click on a closed row |

Decided here:

- **Asking for the screen already showing gives its list the focus**, from the sidebar or the palette. Closing the palette does too when nothing had the focus, and so does the way back with ⌘J.
- **The focus ring shows only when someone tabs into the list.** Otherwise it would frame the whole page on every visit. The open card shows where the keys go.
- **Two separate presses of a number key still answer two items**, as before. A held key answers once.

csp-check's walk of the real app found one more: closing a ticket's card opened from Needs you moved the focus to the sidebar's link, so the keys were dead again. Fixed in `app.ts`.

`needs-check.mjs` has twelve new cases, none of which focus the list themselves: load, reload, G I, the sidebar, the sidebar over the page, the palette, an arrival after the last answer, the composer and palette keeping the focus, the ring, and three for double-clicks. With the two fixes taken out, the load, reload, G I, sidebar, arrival and double-click-on-an-answer cases fail. csp-check no longer focuses the list either, and checks J and K in the real app after a reload, G I, the sidebar and a closed card.

The wasm and `dist/` (`--channel canary`) were built at 40bf75042, the last commit that changes code, and every check ran on that build:

| Check | Result |
|---|---|
| board-check.mjs | pass |
| chat-check.mjs, chat-files-check.mjs | pass |
| csp-check.mjs --fake-daemon --tunnel-delay 100 | pass on the second run (see below) |
| csp-check.mjs --join (join-walk.mjs) | pass |
| csp-check.mjs workday on two Rust runners (terminals-walk.mjs) | pass |
| local-workday.mjs | pass on the second run |
| engine-check.mjs | pass |
| passkey-keep-check.mjs, pins-check.mjs | pass |
| plan-render-check.mjs, real-refusals-fingerprint-check.mjs | pass |
| review-check.mjs, with its Rust fixture session | pass |
| rtc-walk.mjs (chromium, webkit, firefox) | pass |
| shell-check.mjs | pass |
| sleep-check.mjs --engines chromium --split | pass; its new-network cases need --turnsrv and are skipped, as in CI |
| split-check.mjs, ticket-check.mjs | pass |
| work-check.mjs, needs-check.mjs | pass on the second run |
| pane-check.mjs, frame-check.mjs, gallery-check.mjs, connect-capture.mjs | pass |
| budget-check.mjs (ov-1754's gate) | within budget |
| idle-check.mjs | within budget |

The four second runs: the first run stalled for about 17 minutes (work-check took 1,125 s where it takes 23 s, and needs-check was ended by a signal), and the calls then ran over each other. Run again one at a time, in the foreground, on the same build, all four passed at their usual speed. What caused the stall wasn't found.

budget-check missed once on the build before this one: the thread's first row, cold, took 21.4 ms of CPU against 20, at a load of 11. This change doesn't touch the thread. The three runs after it were within budget.

Also: `npx vitest run` (593/593), `npm run test:needs` (53/53), both `tsc --noEmit` configs, `sh scripts/lint-gate.sh`, glacier-lint, token-lint and size-gate. The screenshots were drawn again and didn't change.

## After the workflow change (Dec 12)

Sent back because the workflow changed, with nothing to fix. The branch already sits on the base (2c1ae6eb2). ec1b6d009, the pull-request link, changed code after the last full run, so the wasm (`crates/web/build.sh --channel canary`, wasm-bindgen 0.2.129) and `dist/` (`build.sh --channel canary --build ec1b6d009`) were built again at ec1b6d009, and each check ran once, in the foreground, on that build, at a load average of 6 to 13 on 12 cores:

| Check | Result |
|---|---|
| board-check.mjs (work_view_bin) | pass |
| chat-check.mjs, chat-files-check.mjs | pass |
| csp-check.mjs --fake-daemon --tunnel-delay 100 | pass |
| csp-check.mjs --join (join-walk.mjs) | pass |
| csp-check.mjs workday on two Rust runners (terminals-walk.mjs) | pass |
| local-workday.mjs | pass |
| engine-check.mjs (fixture from `ov1486_a_board`) | pass |
| passkey-keep-check.mjs, pins-check.mjs | pass |
| plan-render-check.mjs, real-refusals-fingerprint-check.mjs | pass |
| review-check.mjs, with its Rust fixture session | pass |
| rtc-walk.mjs (chromium, webkit, firefox) | pass |
| shell-check.mjs | pass |
| sleep-check.mjs --engines chromium --split | pass; its new-network cases need --turnsrv and are skipped, as in CI |
| split-check.mjs, ticket-check.mjs, work-check.mjs | pass |
| needs-check.mjs (with the two pull-request cases), pane-check.mjs, frame-check.mjs, gallery-check.mjs, connect-capture.mjs | pass |
| budget-check.mjs (ov-1754's gate) | within budget over 5 runs |
| idle-check.mjs | within budget |

Also: `npx vitest run` (593/593), `npm run test:needs` (53/53), both `tsc --noEmit` configs, `sh scripts/lint-gate.sh`, glacier-lint, token-lint, size-gate, `cargo test -p farcooler-client --lib` (480 passed), `cargo test --manifest-path crates/web/Cargo.toml` (102 passed) and `cargo clippy -p farcooler-client --all-targets -D warnings`. The screenshots were drawn again and didn't change.

## Rebased onto 6224f0b8d (Dec 12)

Sent back to rebase onto the landing base 6224f0b8d, which brought ov-1756 and ov-1784 (the Board as Glacier's own grouped list, the root's minute clock) and ov-1824 (VirtualList draws once per change). Conflicts were in app.ts, glacier-host.tsx, glacier/app.tsx, glacier.css, Thread.tsx, select/thread.ts, ARCHITECTURE.md, VirtualList.tsx, csp-check.mjs and the frame, harness-shell and glacier-link tests. Each kept both sides: the frame's page slot draws the Board through the old page's `screen` prop and Needs you in front of it; the harness runners answer `boardSummary` as well as `answer` and `answerDecision`; VirtualList keeps `keysOf` (rows changed with the count the same) on ov-1824's drawing, whose `placed` flag it no longer needs; csp-check waits with `atWork(..., { state: 'attached' })` where Needs you holds the old page unshown. Needs you keeps the host's clock on the page's 5 s tick rather than moving to the root's minute clock, so "now" still turns to "1m" within seconds; moving it is left for later.

The wasm (`crates/web/build.sh --channel canary`, wasm-bindgen 0.2.129) and `dist/` (`build.sh --channel canary`) were built at 41518b38d, and each check ran once, in the foreground, on that build, at a load average of about 4 on 12 cores:

| Check | Result |
|---|---|
| board-check.mjs, work-check.mjs (work_view_bin) | pass |
| chat-check.mjs, chat-files-check.mjs | pass |
| csp-check.mjs --fake-daemon --tunnel-delay 100 | pass |
| csp-check.mjs --join (join-walk.mjs) | pass |
| csp-check.mjs workday on two Rust runners (terminals-walk.mjs) | pass |
| local-workday.mjs (late-read-walk.mjs, terminals-walk.mjs) | pass |
| engine-check.mjs (fixture from `ov1486_a_board`) | pass |
| passkey-keep-check.mjs, pins-check.mjs | pass |
| plan-render-check.mjs, real-refusals-fingerprint-check.mjs | pass |
| review-check.mjs, with its Rust fixture session | pass |
| rtc-walk.mjs (chromium, webkit, firefox) | pass |
| shell-check.mjs, split-check.mjs, ticket-check.mjs | pass |
| sleep-check.mjs --engines chromium --split | pass; its new-network cases need --turnsrv and are skipped, as in CI |
| needs-check.mjs, pane-check.mjs, frame-check.mjs, board-glacier-check.mjs, gallery-check.mjs, connect-capture.mjs | pass |
| budget-check.mjs (ov-1754's gate) | within budget over 5 runs |
| idle-check.mjs | within budget |

Also: `npm test` (token lint, vitest 631/631, test:needs 53/53), both `tsc --noEmit` configs, glacier-lint, shared-core-lint, copy-lint, test-leak-check --lint, web-client-tree-check, web-gate-inputs, size-gate, `cargo clippy -p farcooler-client --all-targets -D warnings`, and the farcooler-client glacier and work_view lib tests. `cargo clippy` on crates/web fails on `tests/support/mod.rs` (a deprecated `fetch_update` and two complex types), which this branch doesn't touch and CI doesn't lint. The screenshots were drawn again and didn't change.
