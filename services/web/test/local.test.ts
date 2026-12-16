// This computer's own core through `farcooler web` (src/client/local.ts,
// ov-1471): the page's half of the launch-token trade and its WebSocket
// channels, against a scripted bridge. The real bridge, daemon and Chromium
// run in test/browser/local-core-part.mjs.

import { describe, expect, it } from 'vitest'

import { localLabel, localSession, localSessionFor, openWire, PROTOCOL, SESSION_KEY, type SessionDeps, type Socket } from '../src/client/local'

const LAUNCH = 'ab'.repeat(32)
const SESSION = 'cd'.repeat(32)

function page(hash: string, kept: Record<string, string> = {}, answers: Record<string, string | null> = {}) {
  const asked: unknown[] = []
  const storage = new Map(Object.entries(kept))
  const replaced: string[] = []
  const deps: SessionDeps = {
    async fetch(url, init) {
      expect(url).toBe('/local/session')
      expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
      const body = JSON.parse(String(init.body))
      asked.push(body)
      const key = body.launch ?? body.session
      const token = answers[key]
      return token ? { status: 200, json: async () => ({ session: token }) } : { status: 403, json: async () => ({ error: 'expired' }) }
    },
    storage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v), removeItem: k => void storage.delete(k) },
    location: { hash, pathname: '/', search: '?terminal=t' },
    replace: url => void replaced.push(url),
  }
  return { deps, asked, storage, replaced }
}

describe('the session token', () => {
  it('trades the launch token, takes it off the address and keeps the session', async () => {
    const { deps, asked, storage, replaced } = page(`#launch=${LAUNCH}`, {}, { [LAUNCH]: SESSION })
    expect(await localSession(deps)).toBe(SESSION)
    expect(asked).toEqual([{ launch: LAUNCH }])
    expect(replaced).toEqual(['/?terminal=t'])
    expect(storage.get(SESSION_KEY)).toBe(SESSION)
  })

  it('uses a kept session the bridge still holds, and forgets one it does not', async () => {
    const held = page('', { [SESSION_KEY]: SESSION }, { [SESSION]: SESSION })
    expect(await localSession(held.deps)).toBe(SESSION)
    expect(held.asked).toEqual([{ session: SESSION }])

    const gone = page('', { [SESSION_KEY]: SESSION })
    expect(await localSession(gone.deps)).toBeNull()
    expect(gone.storage.has(SESSION_KEY)).toBe(false)
  })

  it('falls back to the kept session when the launch token was already used', async () => {
    const { deps, asked } = page(`#launch=${LAUNCH}`, { [SESSION_KEY]: SESSION }, { [SESSION]: SESSION })
    expect(await localSession(deps)).toBe(SESSION)
    expect(asked).toEqual([{ launch: LAUNCH }, { session: SESSION }])
  })

  it('has none on a first visit without a launch token', async () => {
    const { deps, asked } = page('#launch=not hex')
    expect(await localSession(deps)).toBeNull()
    expect(asked).toEqual([])
  })
})

class FakeSocket implements Socket {
  binaryType = 'blob'
  readyState = 0
  onopen: ((e: unknown) => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: unknown) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  sent: Uint8Array[] = []
  closed = false
  constructor(readonly url: string, readonly protocols: string[]) {}
  send(data: Uint8Array) { this.sent.push(data) }
  close() { this.closed = true }
  open() { this.readyState = 1; this.onopen?.({}) }
  deliver(bytes: number[]) { this.onmessage?.({ data: new Uint8Array(bytes).buffer }) }
  end() { this.readyState = 3; this.onclose?.({}) }
}

describe('a channel', () => {
  it('offers the token beside the protocol, and reads and writes bytes in order', async () => {
    let socket!: FakeSocket
    const opening = openWire('ws://127.0.0.1:4000/wire', SESSION, (url, protocols) => (socket = new FakeSocket(url, protocols)))
    expect(socket.protocols).toEqual([PROTOCOL, `fc.${SESSION}`])
    expect(socket.binaryType).toBe('arraybuffer')
    socket.open()
    const conn = await opening
    expect(await conn.path()).toBe('direct')

    // Queued before it is read, and waited for when it hasn't come yet.
    socket.deliver([1, 2])
    expect([...(await conn.read())!]).toEqual([1, 2])
    const waiting = conn.read()
    socket.deliver([3])
    expect([...(await waiting)!]).toEqual([3])

    conn.write(new Uint8Array([9]))
    expect(socket.sent.map(b => [...b])).toEqual([[9]])
    socket.end()
    expect(await conn.read()).toBeNull()
    conn.close()
    expect(socket.closed).toBe(true)
  })

  it('has no path to move: an open socket restarts as is, a closed one is closed (ov-1653)', async () => {
    let socket!: FakeSocket
    const opening = openWire('ws://127.0.0.1:4000/wire', SESSION, (url, protocols) => (socket = new FakeSocket(url, protocols)))
    socket.open()
    const conn = await opening
    expect(conn.connected()).toBe(true)
    await expect(conn.restart()).resolves.toBeUndefined()
    socket.deliver([1])
    expect(conn.quietMs()).toBeLessThan(1_000)
    socket.end()
    expect(conn.connected()).toBe(false)
    await expect(conn.restart()).rejects.toThrow('closed')
  })

  it('a bridge that refuses or is gone is the core being offline', async () => {
    let socket!: FakeSocket
    const opening = openWire('ws://127.0.0.1:4000/wire', SESSION, (url, protocols) => (socket = new FakeSocket(url, protocols)))
    socket.end()
    await expect(opening).rejects.toThrow('core_offline')
  })
})

describe('the page', () => {
  it('is local only when the bridge marked it', () => {
    const doc = (content: string | null) => ({ querySelector: () => (content === null ? null : { content }) }) as unknown as Document
    expect(localLabel(doc(null))).toBeNull()
    expect(localLabel(doc('studio'))).toBe('studio')
    expect(localLabel(doc(''))).toBe('This Computer')
  })

  it('has one runner, this computer, whose dial opens a channel', async () => {
    let opened = 0
    const conn = { read: async () => null, write() {}, close() {}, path: async () => 'direct' as const }
    const session = localSessionFor('studio', async () => { opened++; return conn })
    expect(session.device.runners).toEqual([{ id: 'local', label: 'studio', user: '', host_key: '', token: '', why: '' }])
    const { value } = await session.dialer.open({ id: 'local', label: 'studio' }, async c => c === conn)
    expect(value).toBe(true)
    expect(opened).toBe(1)
  })
})
