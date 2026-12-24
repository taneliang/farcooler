# ov-2103: a crash on the phone reaches the runner

**Nothing here has run on an iPhone.** Linux proves everything except iOS's own
part: MetricKit handing the app a crash, React Native's error handler in a
release build, and Hermes's real stacks.

| Acceptance item | State |
|---|---|
| A native crash, a JavaScript error and a failed screen are kept, and sent at the next connection; a repeat is one item | Done for iPhone. Android's native crashes aren't kept yet |
| A failed screen shows a sentence and a way back | Done, for every screen, the orchestrator, the DOM pages and the app itself |
| The last connection failures go too | **Not here.** Split into the second ticket below |
| No message text, title, token or key; only the runner's own connection; the security review passes | The first two are done and tested. The review is the engine's step and hasn't run |
| Account shows what was sent | Done |

## What it does

- The phone keeps up to 10 items in its keychain. Each has a count.
- They go when the app connects to the runner the owner's passkey pinned. A new
  one goes at once if a connection is open. A repeat of a sent one waits for the
  next connection, so an error in a loop isn't a call each time.
- If the runner's answer is lost, the phone sends the same report again under the
  same id, and the runner counts it once. A timeout never drops a report.
- The runner files each as a ticket on Far Cooler's own board, and Account names
  the ticket.
- The runner has to be updated too. An older one is sent nothing, and the phone
  keeps its items.

| Board | Orchestrator | Account | The app itself |
|---|---|---|---|
| ![](shots/board-light.png) | ![](shots/orchestrator-dark.png) | ![](shots/account-light.png) | ![](shots/app.png) |

A docked orchestrator that fails leaves the page beside it alone: [docked](shots/docked.png).

## For the security review

- **What a report holds:** the error's class if it is a known one, offsets into
  the app's code, the screen's name from the app's own list, and the app and
  system versions. A message is never read into one. React Native puts a
  JavaScript error's message in the crash's exception name
  (`RCTFatalException: …`); the Swift reader drops it.
- **Both ends check.** The phone builds a report from allowed values only, and
  the runner refuses any other text.
- **Whose runner:** the Rust core asks the runner whose this phone is
  (`member.list`) and sends nothing to someone else's. The page can't skip that.
  An address opened from a link is never sent one.
- **A DOM page** can tell the app only a class and some numbers.
- **On the phone:** the keychain, this device only, in no backup. Crashes not yet
  read by the app's JavaScript wait in its preferences, as signatures. Signing
  out forgets the kept items, but not a crash iOS tells the app of later.

## What was checked

- The runner took a failed screen and an error over the app's own bridge and a
  real session (`scripts/runner-walk.mjs`), and counted a report once when its
  answer was dropped and it was sent again. That runner has no Far Cooler board,
  so it counted them. Filing the ticket is covered by the daemon's tests.
- The Swift reader ran under Swift 6.0.3 on Linux against a made-up MetricKit
  crash with a marker in every private field; none got through. The MetricKit
  subscriber was only type-checked, against stand-in declarations.
- `scripts/failed-screen-shots.mjs` breaks the Board, the orchestrator and the
  app in Chromium, in light and dark.

## On a phone

This changes native code, so it needs a new TestFlight build, not an
over-the-air update. Then:

1. Make the app crash, open it again and connect. iOS may take a day to report a
   crash. Account should list it as sent, with its ticket.
2. Check that a JavaScript error shows real offsets in its ticket, not `0`.

## The second ticket, drafted

> **Native: the last failed connections on the phone reach the runner**
>
> **Intent:** ov-2103 sends crashes and failed screens. When the app couldn't
> connect, we still learn of it only if the owner describes it.
>
> **Acceptance**
> - The last 10 failed connections are kept on the phone: when, which step
>   (relay, passkey, dialing, sign-in, enrolling, opening the session) and which of the app's own
>   reasons it showed. They go to the owner's runner at the next connection.
> - A run of the same failure is one item with a count and its first and last time.
> - A reason is sent as a fixed code, not its sentence, which can name a runner.
> - They don't file a ticket each: the runner keeps them where an agent can read them.
> - Account shows them with what else was sent.
>
> **Constraints:** use `src/faults/`'s log and sender. The new fields are
> additive and behind their own capability.

Smaller gaps, each its own ticket if wanted: Android's native crashes
(`ApplicationExitInfo`), a web view iOS kills, and errors inside a DOM page that
don't stop it from drawing.
