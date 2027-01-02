/// The page's half of coming back to the app (ov-2365): whether a session from before is still there, moved to the
/// network the phone is on now where it has to be.
///
/// iOS freezes the app a few seconds after it leaves the screen, and the runner's end gives the path up 30 s later. That
/// ends the path, not the session: the runner holds the data channel and the SSH inside it for 15 minutes more
/// (crates/rtc's door, `GRACE`), and the web client moves such a connection with an ICE restart (ov-1653). So does this. It
/// saves the whole login, which is about ten trips to the runner and back.
///
/// No React Native and no DOM: the Node tests load this file as it is.

/// What of a `RunnerConn` (services/web tunnel.ts) this asks.
export interface Path {
  connected(): boolean
  quietMs(): number
  restart(): Promise<void>
}
/// What of a `WebRunner`.
export interface Session {
  check(): Promise<boolean>
  hold(on: boolean): void
}

/// Heard from this lately, a session was never frozen: a quiet link is probed every 3 s, and answered a round trip later.
export const FRESH_MS = 5000
/// Quiet for less than this, the path is most likely still there, and is asked rather than moved (reconnect.ts's `ASLEEP_MS`).
export const ASLEEP_MS = 20_000
/// Quiet for longer, the runner has let the session go: its 30 s and its 15 minutes, and a little for the two clocks.
export const HELD_MS = 15.5 * 60_000

/// How far apart the asks after a move are: each its own packet.
const APART_MS = 20

/// Resolves once the runner has answered on this session; rejects with a word when it can't be had back. `path` is null
/// for a runner on this network, whose channel is a socket: there is nothing to move.
export async function comeBack(session: Session, path: Path | null): Promise<void> {
  const ask = async (): Promise<void> => { if (!(await session.check())) throw new Error('silence') }
  if (!path) return await ask()
  const quiet = path.quietMs()
  if (path.connected() && quiet < FRESH_MS) return
  if (quiet >= HELD_MS) throw new Error('no_session')
  if (path.connected() && quiet < ASLEEP_MS) return await ask()
  // The silence rule would end the session while it is being moved: it looks at the clock, and the app was frozen.
  session.hold(true)
  try {
    await path.restart()
    // What the page sent as it woke went to the old path, and SCTP waits up to 3 s to send it again: everything behind it
    // on the channel waits too. Three packets heard after a gap have it sent at once, so the runner is asked three times.
    const asks = [0, 1, 2].map(async n => { await new Promise(done => setTimeout(done, n * APART_MS)); await ask() })
    for (const each of asks) each.catch(() => {})
    await asks[0]
  } finally {
    session.hold(false)
  }
}
