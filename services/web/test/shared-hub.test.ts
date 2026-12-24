// Which tabs share a login, and when one is asked for (ov-1898): hub.ts and
// page.ts's tab over real MessagePorts, with SSH and the runner played here.

import { describe, expect, it, vi } from 'vitest'

vi.mock('fc-web', () => ({ connect: vi.fn(), connectLocal: vi.fn(async (conn: unknown) => ({ conn })) }))

import { CHANNELS, Hub, type LinkKey, TAB_CHANNELS } from '../src/client/shared/hub'
import { LATE } from '../src/client/passkey-prompt'
import { SharedTab, signInOver } from '../src/client/shared/page'
import type { SessionSigner } from '../src/client/session-key'
import type { RunnerConn, TunnelConn } from '../src/client/tunnel'

const KEY: LinkKey = { account: 'a', keyLine: 'k', grant: 'g', hostKey: 'h', user: 'u' }
const TARGET = { runner: 'r', device: 'd' }
const soon = (ms = 20) => new Promise(r => setTimeout(r, ms))

/// A runner that keeps streams, by the frames of crates/rtc's keep.rs.
/// Its sshd takes `sessions` channels on a login.
function world({ keeps = true, sessions = CHANNELS } = {}) {
  const dials: string[] = []
  const tunnels: { protocol: string; conn: RunnerConn; end(): void; closed?: string }[] = []
  const gone = new Map<string, () => void>()
  let logins = 0
  let touches = 0
  /// `takes`: the session keys its sshd admits. `named`: what each login said it would enroll.
  const net = { path: true, full: false, takes: new Set<string>(), named: [] as (string | undefined)[] }
  /// The runner's end of each channel.
  const channels: { close(): void }[] = []
  const hub = new Hub({
    async openLink(conn, _key, sign, _wasm, sessionKey, enrolls) {
      net.named.push(enrolls)
      const signed = sessionKey && new Uint8Array(await sessionKey.sign(new Uint8Array([7])))
      if (signed?.[0] !== 7 || !net.takes.has(sessionKey!.line)) await sign(new Uint8Array([1]))
      // SSH gets nothing from a runner that hung up.
      if ((conn as unknown as { over: boolean }).over) throw new Error('closed')
      logins++
      let open = 0
      const take = async (conn: TunnelConn) => {
        if (net.full || open >= sessions) throw new Error('exec_failed')
        open++
        channels.push(conn)
        // As crates/web's `share::carry`: either end closing ends both.
        void (async () => {
          while (await conn.read());
          conn.close()
          open--
        })()
      }
      return { channel: take, room: async want => Math.min(want, sessions - open), free() {} }
    },
    gone: name => new Promise(done => gone.set(name, done)),
  })
  const dial = async (_target: unknown, protocol: string) => {
    dials.push(protocol)
    if (!net.path) throw new Error('no_path')
    const queue: (Uint8Array | null)[] = []
    let take: ((b: Uint8Array | null) => void) | null = null
    const push = (b: Uint8Array | null) => (take ? (take(b), (take = null)) : queue.push(b))
    const row = { protocol, end: () => push(null) } as (typeof tunnels)[number]
    row.conn = {
      read: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise(r => (take = r))),
      write(b) {
        if (b[0] === 0x11) push(keeps ? Uint8Array.of(0x12, 0, 0, 0, 0, 0, 0, 0, 0) : Uint8Array.of(0x13))
      },
      close(why) {
        row.closed = why ?? 'closed'
        push(null)
      },
      restart: async () => {}, connected: () => true, watch() {}, quietMs: () => 0, path: async () => 'direct',
    }
    tunnels.push(row)
    if (protocol === 'fc-keep.1') push(keeps ? Uint8Array.of(0x10, ...new Uint8Array(32)) : new TextEncoder().encode('SSH-'))
    return row.conn
  }
  let n = 0
  async function tab() {
    const { port1, port2 } = new MessageChannel()
    hub.add(port1)
    const t = new SharedTab({ port: port2, dial, wasm: async () => new ArrayBuffer(0) })
    const lock = `tab-${++n}`
    expect(await t.hello(lock, 1_000)).toBe(true)
    return Object.assign(t, { crash: () => gone.get(lock)!() })
  }
  const assert = async () => {
    touches++
    const b = new ArrayBuffer(1)
    return { authenticatorData: b, clientDataJSON: b, signature: b }
  }
  /// Sign in as a page does: join, or dial and log in.
  async function signIn(t: SharedTab, { key = KEY, automatic = false, sign = assert, sessionKey = undefined as undefined | SessionSigner, enrolls = undefined as undefined | string } = {}) {
    const conn = (await t.join(key)) ?? (await t.offer(await dial(TARGET, 'fc-keep.1'), TARGET))
    const runner = await signInOver(conn, key, { assert: sign, sessionKey, enrolls, onLost() {}, automatic })
    return Object.assign(conn, { open: () => (conn as unknown as { channel(): Promise<TunnelConn> }).channel(), session: { conn: (runner as unknown as { conn: TunnelConn }).conn, shared: conn } })
  }
  return { net, channels, hub, tab, signIn, assert, dial, dials, tunnels, counts: () => ({ logins, touches }) }
}

describe('a tab the worker takes for gone', () => {
  // Clearing this site's storage takes the tab's lock with it (ov-2036).
  it('hears so at once, and stops waiting on the worker', async () => {
    const w = world()
    const t = await w.tab()
    const waiting = t.offer(await w.dial(TARGET, 'fc-1'), TARGET)
    t.crash()
    await expect(waiting).rejects.toThrow('closed')
    expect([t.over, t.dropped]).toEqual([true, true])
    expect(await t.join(KEY)).toBeNull()
  })
})

describe('one login for every tab', () => {
  it('costs a second tab no dial, no login and no touch', async () => {
    const w = world()
    await w.signIn(await w.tab())
    await w.signIn(await w.tab())
    expect(w.counts()).toEqual({ logins: 1, touches: 1 })
    expect(w.dials).toEqual(['fc-keep.1'])
  })

  it('is signed with the tab’s session key, at no touch, and with the passkey once the runner refuses it', async () => {
    const w = world()
    w.net.takes.add('key-1')
    const sessionKey = { line: 'key-1', sign: vi.fn(async (data: Uint8Array) => data.slice().buffer as ArrayBuffer) }
    const a = await w.tab()
    await w.signIn(a, { sessionKey })
    expect(w.counts()).toEqual({ logins: 1, touches: 0 })
    // A tab that joins signs nothing.
    await w.signIn(await w.tab(), { sessionKey })
    expect(sessionKey.sign).toHaveBeenCalledTimes(1)
    w.net.takes.clear()
    await w.signIn(await w.tab(), { key: { ...KEY, grant: 'other' }, sessionKey })
    expect(w.counts()).toEqual({ logins: 2, touches: 1 })
  })

  it('names the key the signing tab will enroll, and is shared by tabs that would each enroll another (ov-2148)', async () => {
    const w = world()
    await w.signIn(await w.tab(), { enrolls: 'next-1' })
    await w.signIn(await w.tab(), { enrolls: 'next-2' })
    expect(w.net.named).toEqual(['next-1'])
    expect(w.counts()).toEqual({ logins: 1, touches: 1 })
  })

  it('is late when the runner refused its session key and hung up before the passkey answered', async () => {
    const w = world()
    const sessionKey = { line: 'key-1', sign: vi.fn(async (data: Uint8Array) => data.slice().buffer as ArrayBuffer) }
    const slow = async (c: Uint8Array) => {
      w.tunnels.at(-1)!.end()
      await soon()
      return await w.assert(c)
    }
    await expect(w.signIn(await w.tab(), { sessionKey, sign: slow })).rejects.toThrow(LATE)
    expect(sessionKey.sign).toHaveBeenCalledTimes(1)
  })

  it('is taken up by the next page after a reload', async () => {
    const w = world()
    const first = await w.tab()
    await w.signIn(first)
    first.bye()
    await soon()
    await w.signIn(await w.tab())
    expect(w.counts().touches).toBe(1)
    expect(w.dials).toEqual(['fc-keep.1', 'fc-resume.1'])
  })

  it('moves to another tab at once when the one carrying it crashes', async () => {
    const w = world()
    const [a, b] = [await w.tab(), await w.tab()]
    await w.signIn(a)
    const conn = await w.signIn(b)
    const trouble = vi.fn()
    conn.watch(trouble)
    a.crash()
    await soon(50)
    expect(w.dials).toEqual(['fc-keep.1', 'fc-resume.1'])
    expect(trouble).not.toHaveBeenCalled()
    expect(conn.connected()).toBe(true)
  })

  it('is never joined again once the runner ended a tab’s session, as it does to a removed device', async () => {
    const w = world()
    const [a, b] = [await w.tab(), await w.tab()]
    const { session } = await w.signIn(a)
    const read = session.conn.read()
    w.channels[0]!.close()
    expect(await read).toBeNull()
    await soon()
    expect(await b.join(KEY)).toBeNull()
    expect(w.tunnels[0]!.closed).toBeUndefined()
    // Its last tab lets go, and it ends then, not after the wait for a reload.
    session.shared.close()
    await soon(1_500)
    expect(w.tunnels[0]!.closed).toBeDefined()
  })

  it('stays when a tab ends its own session', async () => {
    const w = world()
    const { session } = await w.signIn(await w.tab())
    const read = session.conn.read()
    session.conn.close()
    expect(await read).toBeNull()
    await soon()
    expect(await (await w.tab()).join(KEY)).not.toBeNull()
  })

  it('says so when nothing reaches its runner, and is there once something does', async () => {
    const w = world()
    const first = await w.tab()
    await w.signIn(first)
    first.bye()
    await soon()
    const next = await w.tab()
    w.net.path = false
    await expect(next.join(KEY)).rejects.toThrow('no_path')
    w.net.path = true
    await w.signIn(next)
    expect(w.counts()).toEqual({ logins: 1, touches: 1 })
  })

  it('is each tab’s own when the runner keeps nothing, as before', async () => {
    const w = world({ keeps: false })
    const first = await w.tab()
    await w.signIn(first)
    await w.signIn(await w.tab())
    expect(w.counts()).toEqual({ logins: 2, touches: 2 })
    first.bye()
    await soon()
    expect(w.tunnels[1]!.closed).toBeUndefined()
    expect(await (await w.tab()).join(KEY)).toBeNull()
  })

  it('is not joined once it went silent in use over a path that works', async () => {
    const w = world()
    const [a, b] = [await w.tab(), await w.tab()]
    await w.signIn(a)
    const later = Date.now() + 7_000
    vi.useFakeTimers({ toFake: ['Date'], now: later })
    try {
      expect(await b.join(KEY)).toBeNull()
      await w.signIn(b)
      expect(w.counts().logins).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('is joined however long it was quiet when nobody was using it', async () => {
    const w = world()
    const [a, b] = [await w.tab(), await w.tab()]
    ;(await w.signIn(a)).close()
    await soon()
    const later = Date.now() + 7_000
    vi.useFakeTimers({ toFake: ['Date'], now: later })
    try {
      expect(await b.join(KEY)).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('is only for the same account, key, grant, host key and login name', async () => {
    const w = world()
    const t = await w.tab()
    await w.signIn(t)
    for (const part of Object.keys(KEY)) expect(await t.join({ ...KEY, [part]: 'other' }), part).toBeNull()
    expect(await t.join(KEY)).not.toBeNull()
  })

  it('asks one tab to sign in when every tab lost the connection', async () => {
    const w = world()
    const tabs = [await w.tab(), await w.tab(), await w.tab()]
    const slow = async () => {
      await soon(50)
      const b = new ArrayBuffer(1)
      return { authenticatorData: b, clientDataJSON: b, signature: b }
    }
    const asked = vi.fn(slow)
    await Promise.all(tabs.map(t => w.signIn(t, { automatic: true, sign: asked })))
    expect(asked).toHaveBeenCalledTimes(1)
    // The tunnels the others dialed are let go, once the runner was told.
    await soon(1_100)
    expect(w.tunnels.filter(t => t.closed)).toHaveLength(2)
  })

  it('lets the next tab ask when the first one’s passkey was declined', async () => {
    const w = world()
    const [a, b] = [await w.tab(), await w.tab()]
    const declined = w.signIn(a, { automatic: true, sign: async () => { await soon(50); throw new Error('passkey_declined') } })
    const second = w.signIn(b, { automatic: true })
    await expect(declined).rejects.toThrow('passkey_declined')
    await second
    expect(w.counts()).toEqual({ logins: 1, touches: 1 })
  })

  it('never makes a click wait for another tab’s prompt', async () => {
    const w = world()
    const [a, b] = [await w.tab(), await w.tab()]
    void w.signIn(a, { automatic: true, sign: () => new Promise(() => {}) })
    await soon()
    await w.signIn(b)
    expect(w.counts().logins).toBe(1)
  })

  it('ends at Sign Out, and no open tab joins it again', async () => {
    const w = world()
    const [a, b] = [await w.tab(), await w.tab()]
    await w.signIn(a)
    await w.signIn(b)
    await a.signOut(KEY.account)
    await soon()
    expect(w.tunnels[0]!.closed).toBeDefined()
    expect(await b.join(KEY)).toBeNull()
    await expect(w.signIn(b, { automatic: true })).rejects.toThrow('signed_out')
    expect(w.counts().touches).toBe(1)
  })

  it('gives a tab a login of its own when the one there has no channel left, and never the full one again', async () => {
    // Every size sshd may be set to: a session each, and a terminal beside it.
    for (const sessions of [2, 3]) {
      const w = world({ sessions })
      const a = await w.signIn(await w.tab())
      await a.open()
      const second = await w.tab()
      expect(await second.join(KEY), `${sessions}`).toBeNull()
      const b = await w.signIn(second)
      await b.open()
      expect(w.counts(), `${sessions}`).toEqual({ logins: 2, touches: 2 })
    }
  })

  it('asks the passkey of a tab the login refused a session, however the room went', async () => {
    const w = world()
    const [a, b] = [await w.tab(), await w.tab()]
    await w.signIn(a)
    const conn = await b.join(KEY)
    expect(conn).not.toBeNull()
    w.net.full = true
    await expect(signInOver(conn!, KEY, { assert: w.assert, onLost() {}, automatic: false })).rejects.toThrow('exec_failed')
    conn!.close()
    w.net.full = false
    expect(await b.join(KEY)).toBeNull()
    await w.signIn(b)
    expect(w.counts()).toEqual({ logins: 2, touches: 2 })
  })

  it('has a channel for every tab’s session and terminal, at any limit it shares', async () => {
    for (const sessions of [4, 5, 6, 7, 8, 9, 10]) {
      const w = world({ sessions })
      const conns = []
      for (let i = 0; i < 5; i++) conns.push(await w.signIn(await w.tab()))
      for (const conn of conns) for (let extra = 1; extra < TAB_CHANNELS; extra++) await conn.open()
      expect(w.counts().logins, `${sessions}`).toBe(Math.ceil(5 / Math.floor(sessions / TAB_CHANNELS)))
    }
  })

  it('tells a tab alone on a full login at once', async () => {
    const w = world({ sessions: 2 })
    const a = await w.signIn(await w.tab())
    await a.open()
    const at = Date.now()
    await expect(a.open()).rejects.toThrow('exec_failed')
    expect(Date.now() - at).toBeLessThan(200)
  })

  it('waits for the channels a tab is still giving back', async () => {
    const w = world()
    const a = await w.signIn(await w.tab())
    const held: TunnelConn[] = []
    // All ten, with its session's.
    for (let i = 1; i < CHANNELS; i++) held.push(await a.open())
    setTimeout(() => held.forEach(c => c.close()), 300)
    const b = await w.signIn(await w.tab())
    for (let extra = 1; extra < TAB_CHANNELS; extra++) await b.open()
    expect(w.counts().touches).toBe(1)
  })

  it('takes no tab past what sshd’s ten channels hold', async () => {
    const w = world()
    for (let i = 0; i < CHANNELS / TAB_CHANNELS; i++) await w.signIn(await w.tab())
    expect(w.counts()).toEqual({ logins: 1, touches: 1 })
    expect(await (await w.tab()).join(KEY)).toBeNull()
  })
})
