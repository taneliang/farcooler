/// The page's half of keeping a session whose path went (ov-2365, ov-2382): whether it is still there, moved to the
/// network the phone is on now where it has to be.
///
/// iOS freezes the app a few seconds after it leaves the screen, and the runner's end gives the path up 30 s later. That
/// ends the path, not the session: the runner holds the data channel and the SSH inside it for 15 minutes more
/// (crates/rtc's door, `GRACE`), and the web client moves such a connection with an ICE restart (ov-1653). So does this. It
/// saves the whole login, which is about ten trips to the runner and back. A path that goes while the app is in front is
/// moved the same way.
///
/// No React Native and no DOM: the Node tests load this file as it is.

/// What of a `RunnerConn` (services/web tunnel.ts) this asks.
export interface Path {
  connected(): boolean
  quietMs(): number
  restart(held?: () => void): Promise<void>
}
/// What of a `WebRunner`.
export interface Session {
  check(): Promise<boolean>
  look(): void
  hold(on: boolean): void
}

/// Heard from this lately, a session was never frozen: a quiet link is probed every 3 s, and answered a round trip later.
export const FRESH_MS = 5000
/// Quiet for less than this, the path may still be there, and is asked before it is moved (reconnect.ts's `ASLEEP_MS`).
export const ASLEEP_MS = 20_000
/// How long that answer may take. The path's own round trip was 0.3 to 0.85 s in the runner's log. One that is slower is
/// moved for nothing, which costs two calls to the relay and ends nothing.
export const ASK_MS = 2000
/// Quiet for longer, the runner has let the session go: its 30 s and its 15 minutes, and a little for the two clocks.
export const HELD_MS = 15.5 * 60_000
/// How long a move that found no way through is tried again. The runner holds the session far longer, but by then the
/// person has been told, and the connection's own tries take over.
export const MOVE_FOR_MS = 40_000

/// How far apart the asks after a move are: each its own packet.
const APART_MS = 20
/// How often an answer is looked for, and how long after a failed move the next is begun.
const LOOK_MS = 50
const AGAIN_MS = 1000
/// What a move fails with when another can't do better: the runner has no such session, or won't have this phone.
const FINAL = new Set(['no_session', 'not_enrolled', 'signed_out', 'closed', 'busy'])

const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))

/// Who holds a session's silence rule off now: the last to ask lets it go again.
const holders = new WeakMap<Session, object>()
/// The app is leaving (`away`), or the path has just gone: silence ends nothing until `comeBack` has had its say. The rule
/// looks at the clock, and would end a session the runner still holds (ov-2382). A `comeBack` under way as the app leaves
/// doesn't let it go either: another follows as the app returns.
export function keep(session: Session, away = false): void {
  if (away) holders.set(session, {})
  session.hold(true)
}

/// Resolves once the runner has answered on this session; rejects with a word when it can't be had back. `path` is null
/// for a runner on this network, whose channel is a socket: there is nothing to move. `lost`: the path is known to have
/// gone. `held` is told once the runner has said that it has the session, which leaves only the path to wait for.
export async function comeBack(session: Session, path: Path | null, { lost = false, held }: { lost?: boolean; held?: () => void } = {}): Promise<void> {
  const mine = {}
  holders.set(session, mine)
  session.hold(true)
  try {
    const ask = async (): Promise<void> => { if (!(await session.check())) throw new Error('silence') }
    if (!path) return await ask()
    const quiet = path.quietMs()
    if (!lost && path.connected()) {
      if (quiet < FRESH_MS) return
      // Asked by the session's own probe, and not by `check`, which ends the session when nothing answers it.
      if (quiet < ASLEEP_MS) {
        const from = Date.now()
        session.look()
        while (Date.now() - from < ASK_MS) {
          await sleep(LOOK_MS)
          if (path.quietMs() < Date.now() - from) return
        }
      }
    }
    if (quiet >= HELD_MS) throw new Error('no_session')
    await move(path, held)
    // What the page sent as it woke went to the old path, and SCTP waits up to 3 s to send it again: everything behind it
    // on the channel waits too. Three packets heard after a gap have it sent at once, so the runner is asked three times.
    const asks = [0, 1, 2].map(async n => { await sleep(n * APART_MS); await ask() })
    for (const each of asks) each.catch(() => {})
    await asks[0]
  } finally {
    if (holders.get(session) === mine) session.hold(false)
  }
}

/// Move `path`, trying again while only the network is in the way.
async function move(path: Path, held?: () => void): Promise<void> {
  const until = Date.now() + MOVE_FOR_MS
  for (;;) {
    try {
      return await path.restart(held)
    } catch (e) {
      if (FINAL.has((e as Error).message) || Date.now() + AGAIN_MS >= until) throw e
    }
    await sleep(AGAIN_MS)
  }
}
