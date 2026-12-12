# The orchestrator pane in Glacier · ov-1743

Step 3 of the Glacier UI. This is the pane from ov-1751 in the frame ov-1742 built, using ov-1741's tokens and components and following ov-1754's data plan. The code is `services/web/src/client/glacier/screens/Orchestrator.tsx` and `Thread.tsx`, `select/thread.ts`, `components/composer/`, `glacier/pane.css`, the link's thread topic in `client/glacier-link.ts`, and the core's projection in `crates/client/src/glacier_thread.rs`. `ARCHITECTURE.md` ("The orchestrator pane") explains how the pieces fit together.

`node test/browser/pane-check.mjs [DIR]` (run it in `services/web`) drives the pane in Chromium. It uses the real stylesheets and the app's strict style policy, and it writes the screenshots below to DIR. CI's web-tests job runs it after the frame check. The pane check, the frame check and the budget check all pass.

## What was built

| Acceptance item | Where |
|---|---|
| Talking: your words in a bubble on the right, the orchestrator's prose, its tools on one faint line each | `Thread.tsx` (`Row`), `pane.css`. The core maps transcript rows to turn, prose, tool and notice (`glacier_thread.rs`) |
| An agent working: one live line per agent, updated in place, and the faint last line saying what the orchestrator is doing | `AgentLine` takes its text from the core's `line` on the `agents` topic. `doing` is the newest running tool while the newest turn works |
| A question card with answer buttons, and the window's one primary button | `Question` in `Thread.tsx`. The core sends `who`, `options` (each saying whether it is primary) and `via` (where the answer goes) on each need it can answer |
| A landing line that opens Landings | `LandingLine`. Landings are placed among the rows by time and open `landings` with the ticket |
| First run with three asks | `Orchestrator.tsx` shows the core's `firstRun` words. An ask is sent as the first message. With no orchestrator yet, it waits in the box |
| A question open on Needs you shrinks to one line, and answering in either place clears both | The thread shows one line while the route is Needs you (for that ticket). An answer drops the need from the shared store, and it stays out until a read that began after the runner took it |
| Virtualized; history paged from the newest; reopening reads nothing again; 10,000 rows within budget | `VirtualList` (bottom-anchored). The first read is the newest 100 rows, older pages are 200 each, and the thread follows by `epoch:rev`. The shell holds the thread's topic open. The budget check renders the whole pane over 10,000 rows |
| Composer: text sent as typed, Send becomes Stop while the orchestrator works | `Orchestrator.tsx` sends the text verbatim with its pasted ranges (`Pasted`, ported from ov-1739). Stop sends `interrupt`. A refused send keeps your words and says so |
| Screenshots: desktop and phone, light and dark | `screens/` here |

## Screenshots

The page beside the pane is a stand-in Board, so the screenshots show only the pane's own states.

| | Light | Dark |
|---|---|---|
| Talking | ![](screens/pane-talking-light.png) | ![](screens/pane-talking-dark.png) |
| An agent working | ![](screens/pane-working-light.png) | ![](screens/pane-working-dark.png) |
| A question | ![](screens/pane-question-light.png) | ![](screens/pane-question-dark.png) |
| Landings | ![](screens/pane-landing-light.png) | ![](screens/pane-landing-dark.png) |
| First run | ![](screens/pane-first-light.png) | ![](screens/pane-first-dark.png) |
| Phone (Home) | ![](screens/pane-phone-light.png) | ![](screens/pane-phone-dark.png) |

`pane-question-on-needs-light.png` shows a question open on Needs you, drawn as one line in the thread.

## Decisions

- **Questions come from Needs you, not from the transcript.** A question is a card only while Needs you lists it and can answer it here. Otherwise the transcript's ask is a one-line notice ("Asked: …" / "Answered: …"). Because there is only one source, answering in either place clears both.
- **Send becomes Stop only while the orchestrator works and the box is empty.** If you type while it works, the button is Send again, and the message waits its turn in the runner's queue.
- **The shell holds the thread open, not the pane.** Folding the pane, closing its sheet or switching to the phone's Home reads nothing again. Reloading the app reads only the newest 100 rows, because the runner keeps the projection (ov-1500).
- **A short thread sits at the foot of the pane, next to the composer**, the way a conversation does.
- **The virtual list now carries measured heights by key.** The pane check found that a row added above the thread's live lines and question left heights at the old indices, so the thread fell off the bottom (`Extent.remap`).

- **The window keeps one primary (ov-1781).** When several questions are open, only the newest card's primary answer is filled (ov-1751). While a card holds it, the old page head's New Terminal is secondary; while Reconnect or Recover shows, the card is secondary instead. On the old Needs You page, questions shrink to one line. While an old card is open (it carries the item's own answers), no card in the pane takes the primary.
- **The pane is the workspace's (ov-1781).** The workspace just left stays in the store for 30 s, so the thread, agent lines, landings, the rail's glyph, Stop and the composer all filter by the workspace on show. A landing names its `workspace`, which ov-1765 must fill.
- **The draft outlives the composer (ov-1781).** It is `store.ui.drafts`, by workspace, so folding, the sheet and a switch keep it.
- **Unread is not empty (ov-1781).** Until the Agents list is read, the pane doesn't show first run.
- **A question is in its own workspace's thread (ov-1781).** Needs you covers every workspace and every connected runner; a thread, and the window's primary, take only the questions asked in its workspace. One the runner places in no workspace was asked in no thread, so it stays on Needs you alone. A runner without workspaces shows them all.
- **Any turn turns Send into Stop (ov-1781).** A background task's result or a schedule starts a turn nobody typed; the core marks its notice `turn`, and the newest turn of either kind says whether the orchestrator works. With no words it draws no line.
- **A failed Stop says so (ov-1781),** in the sentences the old chat used (`sendFailure`), and only while that turn runs.
- **The core's primary, or none (ov-1781).** The filled button is the answer the core marks primary. It marks none on the Chrome choice (the person's own browser) and on a decision's options, so those cards have no filled button.
- **An answered item stays out (ov-1781).** The runner's `needs_you_changed` comes 250 ms after it takes an answer, so the push transport keeps the item out of any read that began before the answer was taken, and reads Needs you again at once. A refused answer puts the card back with the reason in the core's words (`crates/client/src/answer_refusal.rs`, which the old Needs You now asks too).
- **A thread read again is a fresh snapshot (ov-1781).** After a follow reset the pane holds the newest 100 rows and where the history above them starts. Older pages go, so a reader scrolled far up returns to the newest. Keeping them would need the runner to say whether anything was skipped.
- **`v` is not an order (ov-1781).** It is a hash of what an entity says; the topic's cursor gives the order, and a history page only adds. The projector's `rev` restarts with each projection, so it could not order anything across one.

## Last full run (ov-1781)

```
Built the wasm (crates/web/test-module.sh --bundle) and dist/ (build.sh
--channel canary --build 1f4ba4b26; size-gate 1575594 bytes brotli, within
limits), then ran each in the foreground, one after another, with this agent
session's FARCOOLER_* variables cleared:

  board-check.mjs                                  PASS
  chat-check.mjs                                   PASS
  chat-files-check.mjs                             PASS
  csp-check.mjs --fake-daemon --tunnel-delay 100   PASS (echo budget too)
  engine-check.mjs (ov1486_a_board fixture)        PASS
  passkey-keep-check.mjs                           PASS
  pins-check.mjs                                   PASS
  plan-render-check.mjs                            PASS
  real-refusals-fingerprint-check.mjs              PASS
  review-check.mjs (web_review_browser_bridge)     PASS
  shell-check.mjs                                  PASS
  sleep-check.mjs --engines chromium --split       PASS (the two new-network
                                                   cases skipped: they need
                                                   --turnsrv, as in CI)
  split-check.mjs                                  PASS
  ticket-check.mjs                                 PASS
  work-check.mjs                                   PASS
  join-walk.mjs (csp-check --join)                 PASS
  terminals-walk.mjs (csp-check workday)           PASS
  rtc-walk.mjs (chromium, webkit, firefox)         PASS
  also: pane-check, budget-check --counts, frame-check, gallery-check,
  connect-capture, local-workday, idle-check (760 bytes a minute): PASS

web npm test 582 + 53, test:needs 53, test:workflow, both tsc configs, token
lint, shared-core-lint, copy-lint, file-size-budget, plan-layer-lint,
web-gate-inputs, web-client-tree-check, crates/web cargo test, the
client's wasm check and cargo test -p farcooler-client (474): PASS.
The branch contains FARCOOLER_BASE (2c1ae6eb2).
```

## Not done here

- **A long turn just after a reload.** If more than 100 rows follow the turn's own row, the first page doesn't hold it, and Send stays Send until the runner next changes that row (its token count, on the agent's next reply). The old chat read the same page. The runner would have to say whether it is working in the page to close this.
- **Landings data.** The `landings:<workspace>` topic and its lines are built, but they read empty from the real runner until it has `landing.list` (ov-1765).
- **ov-1739's runner side.** The composer reports pasted ranges to `compose`. The current runner ignores that argument until ov-1739 lands.
- **Starting an orchestrator.** The web can't start one yet. With none running, first run's asks fill the composer and say so.
- **The old split view.** When an old page opens `LegacyPane`, it still shows the old pane until ov-1760. `chat*.ts` still draws the Orchestrator page and a ticket's terminal, so it can't be deleted yet (ov-1757, ov-1760).
