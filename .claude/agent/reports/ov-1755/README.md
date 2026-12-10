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
- `npx vitest run`: the web suite, 565 tests in 51 files, including `test/glacier-needs.test.ts` (new), `glacier-store`, `glacier-link`, `plan-column`; and `test:needs` (needs, fleet, scope), 53 tests.
- `node test/browser/needs-check.mjs`: rows, keys, answers, a draft, a reply, a refusal, phone sizes, no sideways scroll, no console error or CSP violation, in light and dark.
- `node test/browser/budget-check.mjs`: within budget.
- `frame-check.mjs` and `shell-check.mjs`, whose harnesses now draw this screen.
- `npx tsc --noEmit` for both configs; token-lint, glacier-lint and shared-core-lint are clean.

Not run here: `csp-check.mjs` and `local-workday.mjs` need the wasm build and a real runner. `local-workday` is retargeted to the new screen; `csp-check`'s multi-runner Needs You steps still name the old `#needs .need` list and need retargeting where they run.

## Decisions taken without asking

- **Drafts come from Needs You, not the Engine.** The draft's card is already a Needs You decision, so reading `engine.read` (the whole workflow state) would fetch more for the same item. The core labels it.
- **R replies only where a free answer is taken**: a decision or a review thread, sent as the ticket's answer. An ask takes only its options, and a draft only Approve or Decline.
- **The old fleet stays** for the runners it dials behind the one in front (their "can't reach" notes and Connect buttons now show on the screen) and for a card's answers, read once when a card opens. It goes with the ticket page (ov-1757).
- **Ages refresh when the screen renders**, not on a clock: the Glacier lint forbids timers.
- **The old pages stay mounted, hidden, behind the screen**, so the terminals' DOM they hold is there when you go back.
