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

The canary client at `b0ea2e387` (`dist/` with the real wasm) was walked against the workday runner
(`web_workday_runner` behind a real sshd, app-host's joining mode). The walk is ov-1923's
(`reports/ov-1923/src/flows-part.mjs`), run as `--only orchestrator`: the three devices sign in, then walk flow 4,
which now checks what this ticket asks for.

| Device | Size | What it did | Taps | Extra taps after Send | The device it took from |
|---|---|---|---|---|---|
| laptop | 1280 × 800 | Board, Start Orchestrator, typed, Send | 3 | 0 | — |
| phone | 390 × 844, touch | Home, typed, Send | 2 | **0** | laptop: "Viewer · Another client took over this terminal.", draft kept ([shot](shots/talk-to-the-orchestrator-phone-04-the-laptop-as-viewer.png)) |
| tablet | 820 × 1180, touch | Board, Open the orchestrator, typed, Send | 3 | **0** | phone: the same, draft kept ([shot](shots/talk-to-the-orchestrator-tablet-05-the-phone-as-viewer.png)) |

- **laptop starts it, phone sends, 1 extra tap at most:** 0 extra taps. The phone's message passes the runner's
  input lease and reaches the orchestrator's own gate, just as the laptop's did.
- **The laptop shows it as viewer:** yes, with its draft "a draft on the laptop" still in the box.
- **Walked at 390 and 820:** the phone at 390 and the tablet at 820. The tablet took the orchestrator from the phone,
  and the phone, now at 390, shows Viewer.
- **The phone's Home stays the Glacier pane once the orchestrator runs (ov-1918 P9):** it does, after the laptop
  started the orchestrator and again after Board → Home
  ([shot](shots/talk-to-the-orchestrator-home-again-phone-02-home-in-the-tab-bar.png)).

`flows.json` and `totals.json` hold every step, and `walk-log.txt` is the run's log, with the sign-in screens'
repeated waits left out.

**Not reached: a reply.** As in ov-1923, the fixture's orchestrator is a stub, and the runner's own gate refuses to
type into it: "The orchestrator isn't running in this pane." That is the same answer on every device, including the
laptop that started it. So each message reached the orchestrator's pane past the lease, and the stub took no message.
A fixture agent that the runner proves and types into (a fake `codex` or `claude` with a fake model, as
`compose_live_tests` does with real claude) is still needed for a reply.

## How it works

- **Core** (`services/glacier-core`, shared with the native pane): `Actions.say` sends. If the runner refuses with
  `writer_busy` or `writer_taken_over`, it calls `Transport.takeOver` and sends again. `Actions.watchWriter` keeps
  `ui.viewing` for a terminal, and the Shell watches the orchestrator's terminal as long as it holds its thread.
- **Web link** (`glacier-link.ts`): takeover is the runner's `terminal_writer(…, 'take-over')`. A pane watches the
  lease only once it has written to the terminal, because Watch also claims an empty lease. A message refused for the
  agent's sake counts as written too, since farcoolerd grants the lease before the agent's checks. The runner tells
  every watcher except the device that moved the lease, so after each of its own writes a device reads its own hold
  again.
- **Pane** (`Orchestrator.tsx`): one status line, drawn with the existing `g-doing` style. Per R-160 there is no new
  CSS. The DOM pane is due to be ported, and the native pane can draw `ui.viewing` from the same store.
- Tests: `services/web/test/glacier-writer.test.ts`, two devices over one fake lease through the real link,
  transport, actions and store.
