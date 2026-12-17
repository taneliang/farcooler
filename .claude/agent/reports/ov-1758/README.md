# ov-1758 · Web: the Plan, redrawn around order

This builds ov-1751's Plan (`../ov-1751/plan.html`). In order, it shows:

- **Running now**: the agent slots in use, and each ticket with who is on it, its step and how long it has run
- **Next, in order**: why each ticket waits
- **Initiatives**: progress, and the Next line, which you change in place
- **Decided for you**: the newest two rulings, with Keep and Keep all

Landings, Needs You, the pipeline and the footer lists are gone from the Plan. They are on Landings, Needs you and the Board.

## Screenshots

Each pair has ov-1751's drawing on the left and the built page on the right. The built side is the real frame, stylesheets and icons over made-up data (`test/browser/plan-fixture.ts`).

| | Light | Dark |
|---|---|---|
| 1280 | [compare-1280-light.png](compare-1280-light.png) | [compare-1280-dark.png](compare-1280-dark.png) |
| Phone (390) | [compare-phone-light.png](compare-phone-light.png) | [compare-phone-dark.png](compare-phone-dark.png) |

Opened rows: [a Next line being changed](plan-1280-next-light.png), [a ruling](plan-1280-ruling-light.png). To redraw them all, run this in `services/web`: `node test/browser/walk-ticket.mjs page --part plan --shots DIR`.

## Where it differs from the drawing

| Drawn | Built | Why |
|---|---|---|
| "2 since yesterday" | The number of rulings still standing | Keep all keeps every one of them, so the count says what it will do |
| "Kept in 6e7f20a86" under a ruling | Why it was decided. Opening it says what would reverse it | A ruling shown here isn't kept yet |
| "Waits on your review, then lands" | "Waits on your review" | What follows the review depends on the workflow |
| "CI on the candidate" | "CI" | The landing's step has only its own name |
| "Designer · step 6 of 8" | "Step 6 of 8" | The runner has builders, reviewers and landers. Other steps name no one |

## How it reads

`plan.get` is the whole board (562 KB on ov's). The Plan now reads a new method, `plan.sections`, which holds these four sections alone.

| Piece | Where |
|---|---|
| The read: each section has a digest, the caller names those it holds, and an unchanged section is left out | `crates/daemon/src/rpc_plan/sections.rs`, `crates/store/src/plan_sections.rs` |
| Every word, glyph and reason (R-112) | `crates/client/src/glacier_plan.rs` |
| A read when the page opens, then one per event for its workspace. Next holds 50 tickets, and **Show more** brings 200 | `services/web/src/client/glacier-plan-link.ts` |
| The page: one virtualized list, each row selecting its own entity | `services/web/src/client/glacier/screens/Plan.tsx` |

The old Plan's five modules (`plan.ts`, `plan-tab.ts`, `plan-view.ts`, `plan-column.ts`, `plan-present.ts`), their styles and tests are deleted. `plan-list.ts` keeps the drag dialog that Reorder opens.

## Decisions taken without asking

- **Next puts what waits on you first**, then work the engine holds or has under way, then To Do in the board's order. Reorder changes that last part.
- **A review or approval that is the orchestrator's** says so, and isn't marked as waiting on you.
- **Finished initiatives are left out.**
- **Reorder is not on a phone**: the dialog needs a mouse. It is also hidden from a browser that may only look.
- **Agent slots are the runner's, not the workspace's.** So a slot taken on another board updates every open Plan.
- **An older runner** gets one sentence asking for an update, not the old Plan.
- **The Mac and phone apps still read `plan.get`**; only the web uses the new read.

## Checks

| Check | Result |
|---|---|
| ov-1754's gate, `budget-check.mjs`: all five runs, and `--counts` again on the final code | Within budget |
| `plan` (new): the sections and their words, opening, changing Next, Keep and Keep all with refusals, the keyboard, Show more on 400 tickets, phone rows of 48 px or more, no sideways scroll, no CSP or console error. A changed row redraws alone, and 3 s idle reads nothing | Pass |
| `walk-ticket runner`, both parts, the built app against a real runner. Tickets queued at the runner came up on the Plan, and a drag in Reorder's dialog changed their order there | Pass |
| `walk-ticket` page and engine; `walk-needs-you`, `walk-chat` and `walk-join`, page and daemon; `layout-check` | Pass |
| vitest | 707 pass |
| `cargo nextest`, store, client and protocol | 1,355 pass |
| `cargo nextest`, daemon tests named plan, landing, places, method or scope | 367 run, 366 pass (see below) |
| clippy with `-D warnings`; `tsc` (both configs); the Glacier, token, shared-core, copy, proto, plan-layer, daemon-layer and file-size lints; `landing-policy-test.py` | Pass |

The last web change, scrolling an opened row into view, came after the `runner`, engine, join, `layout-check` and five-run budget checks. The others were run again after it.

**Two daemon tests failed here:**

- `the_boards_wire_reads_are_the_same_bytes_without_the_layer` failed in both runs of that set and passed 36 of 36 alone. A Needs you rank falls by one for each second of age, so the test fails when its two reads fall either side of a second. ov-1759 met the same failure. This ticket doesn't touch the rank or the test.
- `people::tests::a_caller_detached_under_a_claude_neither_removes_nor_assigns` failed each time it was run, also alone. It checks a caller running under Claude, and these tests ran under one, which may be why. That wasn't confirmed on the base commit.

**Not run:** the whole daemon suite, `walk-device`, `walk-reconnect`, and the Firefox and WebKit walks.
