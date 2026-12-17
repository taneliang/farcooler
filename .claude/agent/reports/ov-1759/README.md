# ov-1759 · Web: a Landings page

This builds ov-1751's Landings page (`../ov-1751/landings.html`). In order, it shows:

- the gate's card with its five steps
- **Waiting to land**
- **Failed**, with the reason and Retry
- what reached main, a group a day

It takes over from the Plan's landing cards and the Engine's landing groups, which the web client no longer draws.

## Screenshots

Each pair has ov-1751's drawing on the left and the built page on the right. The built side is the real frame, stylesheets and icon sprite over made-up data (`test/browser/landings-fixture.ts`).

| | Light | Dark |
|---|---|---|
| 1280 | [compare-1280-light.png](compare-1280-light.png) | [compare-1280-dark.png](compare-1280-dark.png) |
| Phone (390) | [compare-phone-light.png](compare-phone-light.png) | [compare-phone-dark.png](compare-phone-dark.png) |

The menu and its question: [landings-1280-menu-light.png](landings-1280-menu-light.png), [landings-1280-close-light.png](landings-1280-close-light.png). To redraw them all, run this in `services/web`: `node test/browser/walk-ticket.mjs page --part landings --shots DIR`.

## Where it differs from the drawing

| Drawn | Built | Why |
|---|---|---|
| Rebase · Build · Tests · CI · Merge | The landing's own steps in their own order: Base · Rebase · Tests · Merge · CI | The engine pushes before it waits on main's CI, and has no separate build step. A workflow with other steps shows those |
| +85 −1 on a landed row | Left out | `landing.list` doesn't carry diff counts |
| View on GitHub | Left out | `landing.list` doesn't carry the repository's address |
| Each commit's own message | The ticket's title | A landing holds one commit per ticket, and the runner keeps no commit message |
| Open changes under several commits | Each commit's line opens its own ticket's changes. A landing of one ticket has the button | Changes are shown per ticket |
| No ⋯ button | On the gate, waiting and failed rows | The acceptance asks for it. A landed row has nothing to repair |

## How it reads

| Piece | Where |
|---|---|
| Groups, glyphs, steps, day names and words (R-112) | `crates/client/src/glacier_landings.rs` |
| What ⋯ offers, and Retry | `crates/client/src/landing_repairs.rs`, `session/landings.rs` |
| One page of 50 when the page opens; then each change from the event that carries it, with no read; older days a page at a time | `services/web/src/client/glacier-landings-link.ts` |
| The page: one virtualized list, each row selecting its own landing | `services/web/src/client/glacier/screens/Landings.tsx` |

Two changes on the runner: `landing.list` names each commit's ticket, and its first page also holds anything older that is still open or stuck, so a failed landing can't fall out of sight behind newer ones. A landing that leaves the board is now announced once, as dropped.

## Decisions taken without asking

- **Retry runs the landing's failed tickets again.** The engine never reruns a failed landing; it hands the tickets back. If none of them failed, Retry says they are already moving again. It isn't offered once the landing's commits are on main.
- **⋯ asks the runner when it opens**, so the page doesn't read the engine's state to draw. Each repair asks before it acts. What came of it is said on the row.
- **A destructive repair's button isn't the filled one**, as in the Engine view.
- **The orchestrator's thread** now gets real landings. It starts with the last three from before its first message, and shows older ones only as their part of the history is read. Landings alone don't end a workspace's first run.
- **The Engine page stays** for capacity, stations and drafts until ov-1760. It is in the palette, and no longer lights Landings in the sidebar.
- **The core still sends the Plan's landing groups**, because the CLI and the other apps draw them.

## Checks

| Check | Result |
|---|---|
| ov-1754's gate, `budget-check.mjs`, all five runs | Within budget |
| `landings` (new): the groups and steps, opening, the menu, Retry, paging, the keyboard, 48 px phone rows, no sideways scroll, no CSP or console error. A step moving in the gate redraws the card alone, and 3 s idle reads nothing | Pass |
| `walk-ticket runner --part local-core`: the built app against a real runner. The landing's step moved from Tests to CI on the page as it happened | Pass |
| `walk-needs-you` page and daemon, `walk-ticket` page and engine, `walk-chat` page, `layout-check` | Pass. `walk-chat`'s `pane` part first failed on landings missing from the thread; fixed, and that part passes |
| vitest | 731 pass |
| `cargo nextest` for the store, client and CLI | 1,978 pass |
| `cargo nextest` for the daemon's landing and Engine unit tests, and its landing, plan and engine socket tests | 149 and 56 pass, after one socket test was updated for the fuller first page |
| clippy with `-D warnings` on the store, client, daemon and CLI; `tsc`; the Glacier, token, shared-core, copy, proto and file-size lints | Pass |

The real-runner and daemon walks used a build from before the last change to the thread's landing lines. The harness checks and vitest cover that change. Retry and the repairs were tested in the core and in the browser over made-up answers, and not pressed against a real engine.

**Not run:** the Firefox and WebKit walks.

## After the rebase onto ov-1757 (fdc2cdd89)

ov-1757 gave tickets one page with tabs, and changed the same seven client files. Both sides are kept. Two things follow from it:

- A landing's commit, and **Open changes**, open the ticket's page at its Changes tab.
- The thread's line for a landing opens that landing on Landings. It no longer also names the ticket in the address.

| Check on the rebased code | Result |
|---|---|
| `tsc` (both configs), clippy with `-D warnings`, and the Glacier, token, copy, shared-core, proto, plan-layer and file-size lints | Pass |
| vitest | 780 pass |
| `cargo nextest`, store, client and CLI | 1,988 run. 11 failed while `farcoolerd` wasn't built yet; with it built they pass |
| `cargo nextest`, daemon tests named landing, engine, plan or glacier | 383 run, 382 pass. `the_boards_wire_reads_are_the_same_bytes_without_the_layer` failed once, on a rank one lower in its second read. It passed 5 of 5 alone |
| Walks: `walk-ticket` page, engine and runner (`workday` and `local-core`); `walk-needs-you` and `walk-chat`, page and daemon; `walk-join` page; `layout-check` | Pass |
| ov-1754's gate, `budget-check.mjs`: `--counts`, and all five runs | Within budget |
| The screenshots here, drawn again | Byte for byte the same |

**Not walked:** pressing a commit on Landings in the built app, because the runner walks' landing has no commits. The `landings` part checks that the press asks for the right ticket, and `runners` walks the same call from Needs you to the Changes tab.
