// The way back from a dead tunnel (src/client/reconnect.ts, ov-772, ov-1653):
// a network change moves the live connection, a connection that can't be
// moved is made again by itself, and Reconnect is offered only when the page
// can't go on alone. Every browser call is played by the test, and time is a
// number the test sets.

import { describe, expect, it, vi } from 'vitest'

import {
  ASLEEP_MS, AUTO_FOR_MS, type Deps, HEARD_WAIT_MS, RESTART_FOR_MS, RESTART_GAPS_MS, type LinkView, type Linked, GOODBYE_MS, PREDIAL_MAX_AGE_MS, RETRY_GAPS_MS, Reconnector, Replacement, cameBack, firstOpening, paneOutput, recheckOnReturn,
} from '../src/client/reconnect'
import { LATE } from '../src/client/passkey-prompt'
import { ENDED_LIMIT } from '../src/client/session-key'
import { LEAVE_HOPS } from '../src/client/page-leave'

class Runner implements Linked {
  freed = false
  answers = true
  /// The wasm client's `onLost`; a closed connection unless a test says.
  onLost: (cause?: string, idleMs?: number) => void
  constructor(lost: (cause: string, idleMs: number) => void, readonly conn: string) {
    this.onLost = (cause = 'socket-close', idleMs = 0) => lost(cause, idleMs)
  }
  /// What the page told the runner over this link, in order.
  said: string[] = []
  /// Each `hold`, in order.
  holds: boolean[] = []
  checks = 0
  signing_out() {
    this.use()
    return 4200
  }
  ending(cause: string) {
    this.use()
    this.said.push(`ending ${cause}`)
    return 3100
  }
  opening(why: string, after: string) {
    this.use()
    this.said.push(`opening ${why} after=${after}`)
  }
  hold(on: boolean) {
    this.use()
    this.holds.push(on)
  }
  async check() {
    this.use()
    this.checks++
    if (!this.answers) this.onLost()
    return this.answers
  }
  /// A wasm-bindgen object throws on any use after `free`.
  free() {
    this.freed = true
  }
  use(): void {
    if (this.freed) throw new Error('null pointer passed to rust')
  }
}

interface Options {
  dialFails?: () => boolean
  /// The sign-in's failure word, if any; `automatic` when no click is behind it.
  connectFails?: (automatic: boolean) => string | Error | null
  /// A restart's failure word, if any.
  restartFails?: () => string | null
  /// Nothing arrives over a connection once it is restarted.
  silentAfterRestart?: boolean
  /// Waits are left pending for the test to end (`t.release`), as a frozen
  /// page's timers are.
  heldWaits?: boolean
  /// The first wait moves the clock this far, as a page frozen through it.
  frozenFor?: number
  /// Something arrives over a restarted connection only after this many waits.
  heardAfterWaits?: number
}

function rig(options: Options = {}) {
  const log: string[] = []
  const views: LinkView[] = []
  const lines: string[] = []
  let clock = 0
  let dials = 0
  const runners: Runner[] = []
  /// Each tunnel's trouble listener, as the reconnector watches it.
  const troubles = new Map<string, () => void>()
  /// Tunnels whose ICE has no path now.
  const pathless = new Set<string>()
  const waits: number[] = []
  const pending: (() => void)[] = []
  const deps: Deps<Runner, string> = {
    dial: async () => {
      const n = ++dials
      log.push(`dial ${n}`)
      if (options.dialFails?.()) throw new Error('no_answer')
      return `tunnel ${n}`
    },
    discard: (conn, why) => void log.push(why ? `discard ${conn} ${why}` : `discard ${conn}`),
    connect: async (conn, onLost, automatic) => {
      log.push(automatic ? `sign in over ${conn} by itself` : `touch over ${conn}`)
      const why = options.connectFails?.(automatic)
      if (why) throw typeof why === 'string' ? new Error(why) : why
      const runner = new Runner(onLost, conn)
      runners.push(runner)
      return runner
    },
    restart: async conn => {
      log.push(`restart ${conn}`)
      clock += 1200
      const why = options.restartFails?.()
      if (why) throw new Error(why)
      pathless.delete(conn)
    },
    watch: (conn, trouble) => void troubles.set(conn, trouble),
    connected: conn => !pathless.has(conn),
    quiet: conn => {
      if (options.silentAfterRestart && t.log.includes(`restart ${conn}`)) return Infinity
      if (options.heardAfterWaits !== undefined && waits.length < options.heardAfterWaits) return Infinity
      return 0
    },
    // Time moves by the wait, and nothing waits for it, unless the test
    // holds it.
    wait: ms => {
      waits.push(ms)
      clock += waits.length === 1 && options.frozenFor ? options.frozenFor : ms
      if (!options.heldWaits) return Promise.resolve()
      return new Promise<void>(go => pending.push(go))
    },
    resume: async r => void log.push(`resume on ${r.conn}`),
    show: v => void views.push(v),
    now: () => clock,
    log: line => void lines.push(line),
  }
  const link = new Reconnector(deps)
  const t = {
    link,
    log,
    lines,
    views,
    runners,
    waits,
    pathless,
    /// End every wait held so far.
    release: () => pending.splice(0).forEach(go => go()),
    /// ICE lost its path under `conn`.
    trouble: (conn: string) => troubles.get(conn)!(),
    at: (ms: number) => void (clock = ms),
    last: () => views[views.length - 1],
    kinds: () => views.map(v => v.kind),
    ended: () => lines.filter(l => l.includes('link ended')),
    settle: () => new Promise<void>(r => setTimeout(r, 0)),
  }
  return t
}

describe('a network change (ov-1653)', () => {
  it('moves the live connection with no click: ICE restarts with the silence rule held, the runner is asked, every pane is kept', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    t.trouble('tunnel 0')
    await t.settle()
    expect(t.log).toEqual(['touch over tunnel 0', 'restart tunnel 0'])
    expect(t.kinds()).toEqual(['up', 'resuming', 'up'])
    expect(first.holds).toEqual([true, false])
    expect(first.checks).toBe(0)
    expect(t.link.current).toBe(first)
    expect(t.lines.at(-1)).toBe('far cooler: link restarted ms=1200')
    expect(t.ended()).toEqual([])
  })

  it('makes a new connection by itself when the restart fails, and puts the panes back', async () => {
    const t = rig({ restartFails: () => 'no_session' })
    const first = await t.link.open('tunnel 0')
    t.trouble('tunnel 0')
    await t.settle()
    expect(t.kinds()).toEqual(['up', 'resuming', 'retrying', 'up'])
    expect(first.holds).toEqual([true, false])
    expect(t.lines).toContain('far cooler: link restart-failed word=no_session ms=1200')
    expect(t.ended()).toEqual(['far cooler: link ended cause=restart-failed idle_ms=3100'])
    expect(t.log.slice(1)).toEqual(['restart tunnel 0', 'discard tunnel 0', 'dial 1', 'sign in over tunnel 1 by itself', 'resume on tunnel 1'])
    expect(t.link.current?.conn).toBe('tunnel 1')
    expect(t.runners[1]!.said).toEqual(['opening reconnect after=restart-failed'])
  })

  it('gives a restarted connection that carries nothing a few probes, still held, then makes a new one', async () => {
    const t = rig({ silentAfterRestart: true })
    const first = await t.link.open('tunnel 0')
    t.trouble('tunnel 0')
    await t.settle()
    expect(first.holds).toEqual([true, false])
    expect(first.checks).toBe(0)
    expect(t.waits.reduce((a, b) => a + b, 0)).toBe(HEARD_WAIT_MS)
    expect(t.lines).toContain(`far cooler: link restart-failed word=silence ms=${1200 + HEARD_WAIT_MS}`)
    expect(t.link.current?.conn).toBe('tunnel 1')
    expect(t.last()).toEqual({ kind: 'up' })
  })

  it('runs one restart at a time', async () => {
    const t = rig()
    await t.link.open('tunnel 0')
    t.trouble('tunnel 0')
    t.trouble('tunnel 0')
    await t.settle()
    expect(t.log.filter(l => l.startsWith('restart'))).toHaveLength(1)
  })

  it('tries a restart again while there is no path yet, and keeps the same connection once one works', async () => {
    let refusals = 2
    const t = rig({ restartFails: () => (refusals-- > 0 ? 'no_path' : null) })
    const first = await t.link.open('tunnel 0')
    t.trouble('tunnel 0')
    await t.settle()
    expect(t.log.filter(l => l.startsWith('restart'))).toHaveLength(3)
    expect(t.waits).toEqual(RESTART_GAPS_MS.slice(0, 2))
    expect(t.lines.filter(l => l.includes('restart-failed word=no_path'))).toHaveLength(2)
    expect(t.lines.at(-1)).toBe(`far cooler: link restarted ms=${3 * 1200 + RESTART_GAPS_MS[0]! + RESTART_GAPS_MS[1]!}`)
    expect(t.kinds()).toEqual(['up', 'resuming', 'up'])
    expect(first.holds).toEqual([true, false])
    expect(t.link.current).toBe(first)
    expect(t.ended()).toEqual([])
    expect(t.log.filter(l => l.startsWith('dial'))).toEqual([])
  })

  it('makes a new connection once restarts with no path have run for a while', async () => {
    const t = rig({ restartFails: () => 'no_path' })
    await t.link.open('tunnel 0')
    t.trouble('tunnel 0')
    await t.settle()
    const tried = t.log.filter(l => l.startsWith('restart')).length
    expect(tried).toBeGreaterThan(3)
    expect(tried * 1200 + t.waits.slice(0, tried - 1).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(RESTART_FOR_MS)
    expect(t.ended()).toEqual(['far cooler: link ended cause=restart-failed idle_ms=3100'])
    expect(t.link.current?.conn).toBe('tunnel 1')
  })

  it('still gives a restarted connection its looks when the page froze while it waited', async () => {
    // The phone locked again during the check: its first wait came back ten
    // minutes on. Read off the clock, the check would already be over.
    const t = rig({ frozenFor: 600_000, heardAfterWaits: 3 })
    const first = await t.link.open('tunnel 0')
    t.trouble('tunnel 0')
    await t.settle()
    expect(t.lines.at(-1)).toMatch(/^far cooler: link restarted ms=/)
    expect(t.link.current).toBe(first)
    expect(t.ended()).toEqual([])
  })

  it('tries again at once, with its whole time again, when the page comes back while restarts wait for a path', async () => {
    let word: string | null = 'no_path'
    const t = rig({ restartFails: () => word, heldWaits: true })
    const first = await t.link.open('tunnel 0')
    t.trouble('tunnel 0')
    await t.settle()
    expect(t.log.filter(l => l.startsWith('restart'))).toHaveLength(1)
    // Locked past the tries' time, then woken: still no path at first.
    t.at(10 * 60_000)
    await t.link.recheck(true)
    await t.settle()
    expect(t.log.filter(l => l.startsWith('restart'))).toHaveLength(2)
    expect(t.link.current).toBe(first)
    // The network comes: the next try moves it, with no new connection.
    word = null
    t.release()
    await t.settle()
    expect(t.log.filter(l => l.startsWith('restart'))).toHaveLength(3)
    expect(t.lines.at(-1)).toMatch(/^far cooler: link restarted ms=/)
    expect(t.link.current).toBe(first)
    expect(t.log.filter(l => l.startsWith('dial'))).toEqual([])
  })

  it('moves a connection the tab comes back to after a sleep, even one whose ICE still says connected', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    await t.link.recheck(true)
    await t.settle()
    expect(t.log).toContain('restart tunnel 0')
    expect(first.checks).toBe(0)
    expect(t.link.current).toBe(first)
    // Back after a moment, with a path: only asked.
    await t.link.recheck(false)
    expect(first.checks).toBe(1)
    expect(t.log.filter(l => l.startsWith('restart'))).toHaveLength(1)
  })

  it('moves a connection the tab comes back to with no path, rather than wait to be told', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    t.pathless.add('tunnel 0')
    await t.link.recheck()
    await t.settle()
    expect(t.log).toContain('restart tunnel 0')
    expect(t.link.current).toBe(first)
  })
})

describe('a connection that is lost', () => {
  it('reconnects by itself at once, on a tunnel dialed straight away, and puts the pane back', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    first.onLost()
    expect(t.last()).toEqual({ kind: 'retrying' })
    expect(t.link.current).toBeNull()
    expect(first.freed).toBe(false)
    expect(t.log).toContain('discard tunnel 0')
    await t.settle()
    expect(t.log.slice(-4)).toEqual(['discard tunnel 0', 'dial 1', 'sign in over tunnel 1 by itself', 'resume on tunnel 1'])
    expect(t.last()).toEqual({ kind: 'up' })
    expect(t.link.current?.conn).toBe('tunnel 1')
  })

  it('keeps trying by itself, spread out, then offers Reconnect saying how long it tried', async () => {
    let failing = true
    const t = rig({ dialFails: () => failing })
    const first = await t.link.open('tunnel 0')
    first.onLost()
    await t.settle()
    expect(t.waits.slice(0, RETRY_GAPS_MS.length - 1)).toEqual(RETRY_GAPS_MS.slice(1))
    expect(t.waits.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(AUTO_FOR_MS)
    const offered = t.views.find(v => v.kind === 'reconnecting')
    expect(offered).toMatchObject({ kind: 'reconnecting', stuck: { why: 'gave_up', seconds: 62 } })
    expect(t.kinds().filter(k => k === 'retrying')).toHaveLength(1)
    // The click tries once more: still nothing, and it says the dial's word.
    await t.link.reconnect()
    expect(t.last()).toEqual({ kind: 'failed', word: 'no_answer' })
    failing = false
    await t.link.reconnect()
    expect(t.last()).toEqual({ kind: 'up' })
  })

  it('tries again by itself when the tab comes back to tries that gave up', async () => {
    let failing = true
    const t = rig({ dialFails: () => failing })
    const first = await t.link.open('tunnel 0')
    first.onLost()
    await t.settle()
    expect(t.last()).toMatchObject({ stuck: { why: 'gave_up' } })
    failing = false
    await t.link.recheck()
    await t.settle()
    expect(t.last()).toEqual({ kind: 'up' })
  })

  it('offers Reconnect at once when the passkey wants a click, with the tunnel dialed, and one touch brings it back', async () => {
    const t = rig({ connectFails: automatic => (automatic ? 'passkey_declined' : null) })
    const first = await t.link.open('tunnel 0')
    first.onLost()
    await t.settle()
    expect(t.views.filter(v => v.kind === 'reconnecting')[0]).toEqual({ kind: 'reconnecting', tunnel: 'dialing', stuck: { why: 'passkey' } })
    expect(t.last()).toEqual({ kind: 'reconnecting', tunnel: 'ready', stuck: { why: 'passkey' } })
    expect(t.waits).toEqual([])
    expect(t.log).toContain('discard tunnel 1')
    t.at(5_000)
    await t.link.reconnect()
    expect(t.log.slice(-2)).toEqual(['touch over tunnel 2', 'resume on tunnel 2'])
    expect(t.log.filter(l => l.startsWith('dial'))).toEqual(['dial 1', 'dial 2'])
    expect(t.last()).toEqual({ kind: 'up' })
  })

  it('dials again at the click when the tunnel dialed ahead has gone stale', async () => {
    const t = rig({ connectFails: automatic => (automatic ? 'passkey_declined' : null) })
    const first = await t.link.open('tunnel 0')
    first.onLost()
    await t.settle()
    t.at(PREDIAL_MAX_AGE_MS + 1)
    await t.link.reconnect()
    expect(t.log).toContain('discard tunnel 2')
    expect(t.log).toContain('touch over tunnel 3')
  })

  it('dials again at the click when the runner closed the tunnel dialed ahead (ov-1900)', async () => {
    const t = rig({ connectFails: automatic => (automatic ? 'passkey_declined' : null) })
    const first = await t.link.open('tunnel 0')
    first.onLost()
    await t.settle()
    t.pathless.add('tunnel 2')
    await t.link.reconnect()
    expect(t.log).toContain('discard tunnel 2')
    expect(t.log).toContain('touch over tunnel 3')
  })

  it('asks for the passkey again at a click the runner stopped waiting for (ov-1900)', async () => {
    let late = 1
    let lost = false
    const t = rig({ connectFails: automatic => (!lost ? null : automatic ? 'passkey_declined' : late-- > 0 ? LATE : null) })
    const first = await t.link.open('tunnel 0')
    lost = true
    first.onLost()
    await t.settle()
    await t.link.reconnect()
    expect(t.log.filter(l => l.startsWith('touch'))).toEqual(['touch over tunnel 0', 'touch over tunnel 2', 'touch over tunnel 3'])
    expect(t.last()).toEqual({ kind: 'up' })
  })

  it('signs in again at a click whose session key signed a login the runner ended, a few times (ov-2144)', async () => {
    const ended = Object.assign(new Error('exec_failed'), { keyEnded: true })
    let ends = 0
    const t = rig({ connectFails: automatic => (automatic ? 'passkey_declined' : ends-- > 0 ? ended : null) })
    const first = await t.link.open('tunnel 0')
    first.onLost()
    await t.settle()
    ends = 1
    await t.link.reconnect()
    expect(t.log.filter(l => l.startsWith('touch'))).toEqual(['touch over tunnel 0', 'touch over tunnel 2', 'touch over tunnel 3'])
    expect(t.last()).toEqual({ kind: 'up' })
    t.runners.at(-1)!.onLost()
    await t.settle()
    ends = Infinity
    const before = t.log.filter(l => l.startsWith('touch')).length
    await t.link.reconnect()
    expect(t.log.filter(l => l.startsWith('touch')).length - before).toBe(1 + ENDED_LIMIT)
    expect(t.last()).toEqual({ kind: 'failed', word: 'exec_failed' })
  })

  it('keeps a tunnel that is exactly as old as the limit', async () => {
    const t = rig({ connectFails: automatic => (automatic ? 'passkey_declined' : null) })
    const first = await t.link.open('tunnel 0')
    first.onLost()
    await t.settle()
    t.at(PREDIAL_MAX_AGE_MS)
    await t.link.reconnect()
    expect(t.log).toContain('touch over tunnel 2')
  })

  it('shows a word no try can mend at once, and Reconnect tries again', async () => {
    let refuse: string | null = null
    const t = rig({ connectFails: () => refuse })
    const first = await t.link.open('tunnel 0')
    refuse = 'key_rejected'
    first.onLost()
    await t.settle()
    expect(t.last()).toEqual({ kind: 'failed', word: 'key_rejected' })
    expect(t.waits).toEqual([])
    expect(t.link.current).toBeNull()
    refuse = null
    await t.link.reconnect()
    expect(t.last()).toEqual({ kind: 'up' })
  })

  it('stops at once when the local bridge is gone, with its word (ov-1653)', async () => {
    // `farcooler web` serves the page from its own port, and a new run takes
    // a new one: a page whose bridge refuses it can't be mended by a retry.
    let refuse: string | null = null
    const t = rig({ connectFails: () => refuse })
    const first = await t.link.open('tunnel 0')
    refuse = 'core_offline'
    first.onLost()
    await t.settle()
    expect(t.last()).toEqual({ kind: 'failed', word: 'core_offline' })
    expect(t.waits).toEqual([])
  })

  it('ignores news from a connection it already replaced', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    first.onLost()
    await t.settle()
    const views = t.views.length
    first.onLost()
    expect(t.views.length).toBe(views)
    expect(t.last()).toEqual({ kind: 'up' })
    expect(t.runners[1].freed).toBe(false)
  })

  it('does not start a second reconnection while one is under way', async () => {
    const t = rig({ connectFails: automatic => (automatic ? 'passkey_declined' : null) })
    const first = await t.link.open('tunnel 0')
    first.onLost()
    await t.settle()
    await Promise.all([t.link.reconnect(), t.link.reconnect()])
    expect(t.log.filter(l => l.startsWith('touch'))).toHaveLength(2)
  })
})

describe('what the page asks after a loss', () => {
  it('remembers a lost runner while views may hold it', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    expect(t.link.hasLost(first)).toBe(false)
    first.onLost()
    expect(t.link.hasLost(first)).toBe(true)
    await t.settle()
    expect(t.link.hasLost(t.runners[1])).toBe(false)
    expect(t.link.current).toBe(t.runners[1])
  })

  it('closes a tunnel the login failed on', async () => {
    let refuse = false
    const t = rig({ connectFails: () => (refuse ? 'key_rejected' : null) })
    const first = await t.link.open('tunnel 0')
    refuse = true
    first.onLost()
    await t.settle()
    expect(t.log).toContain('discard tunnel 1')
  })
})

describe('a tab that comes back', () => {
  it('asks the runner at once, and a silent runner is replaced by itself', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    await t.link.recheck()
    expect(t.last()).toEqual({ kind: 'up' })
    first.answers = false
    await t.link.recheck()
    await t.settle()
    expect(t.kinds()).toContain('retrying')
    expect(t.log).toContain('dial 1')
    expect(t.link.current?.conn).toBe('tunnel 1')
  })

  it('asks nothing while a reconnection is under way', async () => {
    const t = rig({ connectFails: automatic => (automatic ? 'passkey_declined' : null) })
    const first = await t.link.open('tunnel 0')
    first.onLost()
    let asked = 0
    first.check = async () => ++asked > 0
    await t.link.recheck()
    await t.settle()
    await t.link.recheck()
    expect(asked).toBe(0)
  })
})

describe('a pane that comes back after a drop', () => {
  it('keeps what it showed until the replay starts, then clears once', () => {
    const replay = new Replacement(true)
    // Nothing has arrived yet: the old screen and scrollback are still shown.
    expect(replay.first()).toBe(true)
    expect(replay.first()).toBe(false)
    expect(replay.first()).toBe(false)
  })

  it('never clears a pane that was opened fresh', () => {
    expect(new Replacement(false).first()).toBe(false)
  })
})

describe('the pane output wiring', () => {
  const run = (resuming: boolean, live = () => true) => {
    const events: string[] = []
    const out = paneOutput(new Replacement(resuming), live, () => events.push('reset'), b => events.push(`write ${b[0]}`))
    return { events, out }
  }

  it('clears a resumed pane before its first chunk only', () => {
    const { events, out } = run(true)
    out(Uint8Array.of(1))
    out(Uint8Array.of(2))
    expect(events).toEqual(['reset', 'write 1', 'write 2'])
  })

  it('never clears a fresh pane', () => {
    const { events, out } = run(false)
    out(Uint8Array.of(1))
    expect(events).toEqual(['write 1'])
  })

  it('writes nothing, and clears nothing, once the page moved on', () => {
    const { events, out } = run(true, () => false)
    out(Uint8Array.of(1))
    expect(events).toEqual([])
  })
})

describe('why a link ended (ov-1513)', () => {
  it.each([
    ['probe-timeout', 14_003.4, 'far cooler: link ended cause=probe-timeout idle_ms=14003'],
    ['silence', 9000, 'far cooler: link ended cause=silence idle_ms=9000'],
    ['socket-close', 12, 'far cooler: link ended cause=socket-close idle_ms=12'],
  ])('logs one line for %s, with the idle time', async (cause, idle, line) => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    first.onLost(cause, idle)
    first.onLost(cause, idle)
    expect(t.ended()).toEqual([line])
  })

  it('holds a link it gave up on open long enough to tell the runner, and no longer', async () => {
    vi.useFakeTimers()
    try {
      const t = rig()
      const first = await t.link.open('tunnel 0')
      first.onLost('probe-timeout', 14_000)
      await vi.advanceTimersByTimeAsync(GOODBYE_MS - 1)
      expect(t.log).not.toContain('discard tunnel 0')
      await vi.advanceTimersByTimeAsync(1)
      expect(t.log).toContain('discard tunnel 0')
    } finally {
      vi.useRealTimers()
    }
  })

  it('logs a sign-out with the idle time, tells the runner, and calls what follows no loss', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    t.link.signingOut()
    t.link.signingOut()
    first.onLost('socket-close', 5)
    expect(t.ended()).toEqual(['far cooler: link ended cause=sign-out idle_ms=4200'])
    expect(t.log).not.toContain('dial 1')
    expect(t.log).not.toContain('discard tunnel 0')
  })
})

describe('why a link opened, and a link the page lets go (ov-1623)', () => {
  it('tells the runner why each link opened and how the last one ended, and logs it', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0', 'page-reload')
    expect(first.said).toEqual(['opening page-reload after='])
    first.onLost('probe-timeout', 9_000)
    await t.settle()
    expect(t.runners[1]!.said).toEqual(['opening reconnect after=probe-timeout'])
    expect(t.lines).toEqual([
      'far cooler: link opened why=page-reload after=-',
      'far cooler: link ended cause=probe-timeout idle_ms=9000',
      'far cooler: link opened why=reconnect after=probe-timeout',
    ])
  })

  it.each([
    ['navigate', 'page-open'],
    ['reload', 'page-reload'],
    ['back_forward', 'page-back'],
    [undefined, 'page-open'],
  ])('names the first link of a page loaded by %s %s', (type, why) => {
    expect(firstOpening(type)).toBe(why)
  })

  it.each([
    ['its entry is this runner’s', 'r1', 'page-reload', true],
    ['its entry is this runner’s, by Back', 'r1', 'page-back', true],
    ['its entry is another runner’s', 'r2', 'page-reload', false],
    ['a reload lost its entry’s state', undefined, 'page-reload', true],
    ['it was opened afresh', undefined, 'page-open', false],
  ] as const)('knows whether the page came back when %s (ov-1888)', (_when, kept, opening, back) => {
    expect(cameBack(kept, 'r1', opening)).toBe(back)
  })

  it('tells the runner a link was replaced, and gives the word a moment before it closes', async () => {
    vi.useFakeTimers()
    try {
      const t = rig()
      const first = await t.link.open('tunnel 0')
      t.link.stop('replaced')
      expect(first.said.at(-1)).toBe('ending replaced')
      expect(t.ended()).toEqual(['far cooler: link ended cause=replaced idle_ms=3100'])
      expect(t.log).not.toContain('discard tunnel 0 replaced')
      await vi.advanceTimersByTimeAsync(GOODBYE_MS)
      expect(t.log).toContain('discard tunnel 0 replaced')
      first.onLost('socket-close', 0)
      expect(t.ended()).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says nothing when it stops for no reason it names, or over a link already lost', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    first.onLost('silence', 9_000)
    t.link.stop('replaced')
    expect(first.said).not.toContain('ending replaced')
    const u = rig()
    const other = await u.link.open('tunnel 0')
    u.link.stop()
    expect(other.said).not.toContain('ending replaced')
    expect(u.log).toContain('discard tunnel 0')
  })

  // ov-1623 send-back: a page left the closing to the browser, which tears an
  // unloading page's connection down without a goodbye, and the relay's
  // `end` is dropped for a link past its signaling session (5-10 min). The
  // runner then waited out ICE's 30 s consent check for any older link.
  it('tells the runner the page is leaving, then closes the link itself once the word is out', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    t.link.leave()
    expect(first.said.at(-1)).toBe('ending page-leave')
    expect(t.ended()).toEqual(['far cooler: link ended cause=page-leave idle_ms=3100'])
    // Not yet: the wasm client's word needs its microtasks to reach the
    // channel first.
    expect(t.log.filter(l => l.startsWith('discard'))).toEqual([])
    for (let i = 0; i < LEAVE_HOPS - 1; i++) await Promise.resolve()
    expect(t.log.filter(l => l.startsWith('discard'))).toEqual([])
    // Then closed, without a task: an unloading page runs no more of those.
    for (let i = 0; i < 4; i++) await Promise.resolve()
    expect(t.log.filter(l => l.startsWith('discard'))).toEqual(['discard tunnel 0 page-leave'])
    expect(t.link.current).toBeNull()
    expect(t.link.hasLost(first)).toBe(true)
    first.onLost('socket-close', 0)
    expect(t.ended()).toHaveLength(1)
    expect(t.log).not.toContain('dial 1')
  })

  it('closes the link of a page kept in the back-forward cache, and reconnects by itself when it comes back', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    t.link.leave()
    expect(first.said.at(-1)).toBe('ending page-leave')
    await t.settle()
    expect(t.log).toContain('discard tunnel 0 page-leave')
    expect(t.last()).toEqual({ kind: 'retrying' })
    expect(t.log).not.toContain('dial 1')
    await t.link.recheck()
    await t.settle()
    expect(t.log).toContain('dial 1')
    expect(t.last()).toEqual({ kind: 'up' })
    expect(t.runners[1]!.said).toEqual(['opening reconnect after=page-leave'])
  })

  it('tells the runner nothing more after a sign-out, but still lets go', async () => {
    const t = rig()
    const first = await t.link.open('tunnel 0')
    t.link.signingOut()
    t.link.leave()
    expect(first.said).not.toContain('ending page-leave')
    await t.settle()
    expect(t.log).toContain('discard tunnel 0 page-leave')
  })
})

describe('what makes the page ask whether the link answers', () => {
  function page() {
    const window = new EventTarget()
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    const recheck = vi.fn()
    const clock = { now: 0 }
    recheckOnReturn(window, document, recheck, () => clock.now)
    return { window, document, recheck, clock }
  }

  it('says the connection may have moved after a sleep, back online, or restored from the cache', () => {
    const { window, document, recheck, clock } = page()
    const away = (ms: number) => {
      document.visibilityState = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
      clock.now += ms
      document.visibilityState = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
    }
    away(ASLEEP_MS - 1)
    away(ASLEEP_MS)
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
    expect(recheck.mock.calls.map(c => c[0])).toEqual([false, true, true, true, false])
  })

  it('asks when the page is restored, comes online, or becomes visible', () => {
    const { window, document, recheck } = page()
    window.dispatchEvent(new Event('pageshow'))
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(recheck).toHaveBeenCalledTimes(3)
  })

  it('does not ask on window focus, or when the page is hidden', () => {
    const { window, document, recheck } = page()
    window.dispatchEvent(new Event('focus'))
    document.visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(recheck).not.toHaveBeenCalled()
  })

  // The wiring above is only worth its test if app.ts uses it and adds no
  // other: its own focus listener may check the build, never the link.
  it('is the only thing in app.ts that rechecks the link', async () => {
    const app = (await import('../src/client/app.ts?raw')).default
    expect(app).toContain('recheckOnReturn(window, document, recheckLink)')
    expect(app.match(/recheckLink/g)).toHaveLength(2)
  })
})
