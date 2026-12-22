# ov-2034: talk to the orchestrator from any device

ov-1923's F3: only the device that started the orchestrator could talk to it. On the phone and tablet a message sat
in the composer under "Another client is writing to this terminal.", and Retry was the only action.

**Now.** Sending is writing. When another device holds the terminal, the pane's Send takes it from that device and
sends the message, as `nativeTakeover` does for the Mac's input pipe. There is no extra tap. The device it was taken
from keeps its draft and says **"Viewer · Another client took over this terminal."** under its thread, until its own
Send takes the terminal back.

Of the ticket's two options (take the lease, or offer **Take over here**), this is the first: 0 taps instead of 1.
Both devices belong to one owner, so the second tap would only confirm what Send already says. A runner that keeps no
lease keeps the old refusal, with Retry.

## Acceptance, walked

The canary client at `3e472ca8b` (then `4238cdf7f`, before a rebase; `dist/` with the real wasm) was walked against the workday runner
(`web_workday_runner` behind a real sshd, app-host's joining mode). The walk is ov-1923's
(`reports/ov-1923/src/flows-part.mjs`), run as `--only orchestrator`: the three devices sign in, then walk flow 4,
which now checks what this ticket asks for.

The orchestrator is the real `claude`, started by the runner in its pane, against a stand-in model on this machine
(`reports/ov-1923/src/claude-stand-in.mjs`). It has a scratch config and a made-up key, so nothing is paid for. The
stand-in answers every turn "ok" and says which messages claude sent it.

| Device | Size | What it did | Taps | Extra taps after Send | The device it took from |
|---|---|---|---|---|---|
| laptop | 1280 × 800 | Board, Start Orchestrator, typed, Send | 3 | 0 | — |
| phone | 390 × 844, touch | Home, typed, Send | 2 | **0** | laptop: "Viewer · Another client took over this terminal.", draft kept ([shot](shots/talk-to-the-orchestrator-phone-05-the-laptop-as-viewer.png)) |
| tablet | 820 × 1180, touch | Board, Open the orchestrator, typed, Send | 3 | **0** | phone: the same, draft kept ([shot](shots/talk-to-the-orchestrator-tablet-06-the-phone-as-viewer.png)) |

- **laptop starts it, phone sends, 1 extra tap at most:** 0 extra taps. The phone's message is
  typed into claude, shows in the thread as its own row with claude's reply under it, and is in the request claude sends
  its model. So are the laptop's and the tablet's.
- **The laptop shows it as viewer:** yes, with its draft "a draft on the laptop" still in the box.
- **Also after a split was opened and closed.** Between its Send and the phone's, the laptop opens the orchestrator
  from its Agents row ([shot](shots/talk-to-the-orchestrator-a-split-opened--laptop-01-the-orchestrator-in-agents.png))
  and taps Close Split. It still says Viewer when the phone takes over. The same walk on the client before that fix
  (`b3955c423`) ends with "the laptop doesn't say it only watches".
- **Also after a reconnect.** The laptop's connection is cut twice, and each time it signs in again by itself. Cut as
  the writer, it comes back saying nothing, and says Viewer when the phone then sends. Cut as the viewer, it comes back
  saying "Viewer · Another client is writing to this terminal."
  ([shot](shots/talk-to-the-orchestrator-dropped-as-view-laptop-02-connected-again.png)); the
  words differ because the runner keeps "took over" for the connection it was taken from. The phone still holds the
  terminal either way.
- **Walked at 390 and 820:** the phone at 390 and the tablet at 820. The tablet took the orchestrator from the phone,
  and the phone, now at 390, shows Viewer.
- **The phone's Home stays the Glacier pane once the orchestrator runs (ov-1918 P9):** it does, after the laptop
  started the orchestrator and again after Board → Home
  ([shot](shots/talk-to-the-orchestrator-home-again-phone-02-home-in-the-tab-bar.png)).

**After the rebase onto `5c679bcfc`** (which brought ov-1926's notifications into the same two client files), the walk
was run again on `077f52622`, client and runner both built from it. It passed with the same results: 0 extra taps on
the phone and the tablet, the other device saying Viewer with its draft kept, and both reconnects. The shots and logs
here are the run before the rebase.

`flows.json` and `totals.json` hold every step, and `walk-log.txt` is the run's log, with the sign-in screens'
repeated waits left out.

**What the walk's runner needed.** `web_workday_runner` now runs its watcher when `FARCOOLER_STAND_IN_AGENT` is set. The
runner types only into a pane its watcher has seen idle, so without one it held every message as Queued. Runs without a
stand-in agent, which is every CI walk, are as before.

**The rest of ov-1923's walk** was run once with the stand-in, on the commit before the last change to the client. Every
flow finished, and the run ended in the `refusable` page errors that ov-1923's README explains.

## How it works

- **Core** (`services/glacier-core`, shared with the native pane): `Actions.say` sends. If the runner refuses with
  `writer_busy` or `writer_taken_over`, it calls `Transport.takeOver` and sends again. `Actions.watchWriter` keeps
  `ui.viewing` for a terminal, and the Shell watches the orchestrator's terminal as long as it holds its thread.
- **Web link** (`glacier-link.ts`): takeover is the runner's `terminal_writer(…, 'take-over')`. A pane watches the
  lease only once it has written to the terminal, because Watch also claims an empty lease. The page keeps which
  terminals those are for as long as it is open (`runnerLinks`), so the connection that replaces a lost one watches them
  from the start. Watch never takes a lease another device holds. When nobody holds it, the Viewer line goes, since the
  next Send has it. A watch that failed is tried again after 2 s, then less often. A message refused for the
  agent's sake counts as written too, since farcoolerd grants the lease before the agent's checks. The runner tells
  every watcher except the device that moved the lease, so after each of its own writes the pane sends Watch again,
  which also reads its own hold.
- **One lease per connection** (`runner-events.ts`): the pane, a split and a ticket's Terminal tab share the
  connection, and the runner keeps one lease and one watch for all of them. Each holds the terminal while it shows it
  (the pane, once it has written). `TerminalWriter` sends Release only when nobody else on the connection still
  holds it. When one of them takes the lease, it tells the others, because the runner doesn't.
- **Pane** (`Orchestrator.tsx`): one status line, drawn with the existing `g-doing` style. Per R-160 there is no new
  CSS. The DOM pane is due to be ported, and the native pane can draw `ui.viewing` from the same store.
- Tests: `services/web/test/glacier-writer.test.ts`, two devices over one fake lease through the real link,
  transport, actions and store, and the split's real `TerminalWriter`. The reconnects are there too, among them the
  phone leaving while the laptop is connected again or still away.
