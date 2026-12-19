// The service worker a Web Push wakes (ov-1612 review): it shows the relay's
// own account notices, in the relay's words, once each, and the generic Needs
// You line only when there is nothing new. Run in Node, since workerd won't
// evaluate a script from a string.

import { describe, expect, it, vi } from 'vitest'

import { parseRoute } from '../src/client/glacier/route/route'
import { WorkspaceHistory } from '../src/client/workspace-history'
import { pushWorker } from '../src/web-push-worker'
import fixture from '../../../test/fixtures/notice-seal.json'

interface Shown { title: string; options: { body: string; tag: string; renotify?: boolean; data?: { open?: string; items?: unknown[] } } }

/// The page's IndexedDB as the worker reads it: `records` by key, or no
/// database at all.
function fakeDb(records: Record<string, unknown> | null) {
  const request = (result: unknown) => {
    const r: any = {}
    queueMicrotask(() => { r.result = result; r.onsuccess?.() })
    return r
  }
  return {
    created: false,
    open(this: { created: boolean }) {
      const r: any = { transaction: { abort: () => queueMicrotask(() => r.onerror?.()) } }
      queueMicrotask(() => {
        if (!records) {
          r.onupgradeneeded?.()
          return
        }
        r.result = {
          objectStoreNames: { contains: (name: string) => name === 'device' },
          transaction: () => ({ objectStore: () => ({ getAllKeys: () => request(Object.keys(records)), getAll: () => request(Object.values(records)) }) }),
          close() {},
        }
        r.onsuccess?.()
      })
      return r
    },
  }
}

/// The worker, loaded into fakes of what a browser gives it, with `notices`
/// as the relay's answer (or a status, or a thrown fetch), and `records` as
/// the page's IndexedDB.
function load(answer: () => Response, records: Record<string, unknown> | null = null) {
  const listeners: Record<string, (event: any) => void> = {}
  const shown: Shown[] = []
  const opened: string[] = []
  const asked: { url: string; init: RequestInit }[] = []
  const store = new Map<string, Response>()
  const self = {
    addEventListener: (type: string, listener: (event: any) => void) => (listeners[type] = listener),
    registration: { showNotification: async (title: string, options: Shown['options']) => void shown.push({ title, options }) },
    clients: { openWindow: async (url: string) => void opened.push(url) },
  }
  const fetch = async (url: string, init: RequestInit) => {
    asked.push({ url, init })
    return answer()
  }
  const caches = {
    open: async () => ({
      match: async (key: string) => store.get(key),
      put: async (key: string, value: Response) => void store.set(key, value),
    }),
  }
  new Function('self', 'fetch', 'caches', 'indexedDB', pushWorker)(self, fetch, caches, fakeDb(records))
  const push = async () => {
    let done: Promise<unknown> = Promise.resolve()
    listeners.push({ waitUntil: (p: Promise<unknown>) => (done = p) })
    await done
  }
  const click = async (n: Shown) => {
    let done: Promise<unknown> = Promise.resolve()
    listeners.notificationclick({ notification: { data: n.options.data, close() {} }, waitUntil: (p: Promise<unknown>) => (done = p) })
    await done
  }
  return { shown, opened, asked, push, click }
}

const connected = {
  id: 'n-1',
  kind: 'runner_connected',
  title: 'A runner was connected to your account',
  body: 'studio connected from Berlin, DE. If that wasn’t you, open Far Cooler and remove it.',
  createdAt: 1,
}

describe('the Web Push service worker', () => {
  it("shows the relay's connect notice in its own words, not the Needs You line, and only once", async () => {
    const worker = load(() => Response.json({ notices: [connected] }))
    await worker.push()
    expect(worker.shown).toEqual([
      { title: connected.title, options: expect.objectContaining({ body: connected.body, tag: 'notice-n-1' }) },
    ])
    expect(JSON.stringify(worker.shown)).not.toContain('needs your attention')
    // Asked through this origin's API, with the CSRF header the Worker wants.
    expect(worker.asked).toHaveLength(1)
    expect(worker.asked[0].url).toBe('/api/relay/account/notices')
    expect(worker.asked[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'x-fc': '1' } })

    // A later wake with nothing new is a Needs You wake.
    await worker.push()
    expect(worker.shown.map(n => n.options.tag)).toEqual(['notice-n-1', 'needs-you'])
    expect(worker.shown[1]).toEqual({ title: 'Far Cooler', options: expect.objectContaining({ body: 'Something needs your attention.' }) })

    // A tap on the notice opens the app, where the runner can be removed.
    await worker.click(worker.shown[0])
    await worker.click(worker.shown[1])
    expect(worker.opened).toEqual(['/', '/?view=needs'])
  })

  it('says which of the two a runner woke it for, each replacing its own last one out loud (ov-1904)', async () => {
    const finished = { id: 'f-1', kind: 'orchestrator_finished', title: 'Orchestrator finished', body: 'Its turn ended.', createdAt: 1 }
    const needs = { id: 'q-1', kind: 'needs_you', title: 'Far Cooler', body: 'Something needs your attention.', createdAt: 2 }
    let notices = [finished]
    const worker = load(() => Response.json({ notices }))
    await worker.push()
    expect(worker.shown).toEqual([
      { title: 'Orchestrator finished', options: { body: 'Its turn ended.', tag: 'orchestrator-finished', renotify: true, data: { open: '/' } } },
    ])
    notices = [needs, finished]
    await worker.push()
    expect(worker.shown).toHaveLength(2)
    expect(worker.shown[1].options).toMatchObject({ tag: 'needs-you', renotify: true, data: { open: '/?view=needs' } })

    // Two wakes queued while it was off: the first shows both, and the second
    // must not call a finished turn something that needs you.
    const late = load(() => Response.json({ notices: [finished, needs] }))
    await late.push()
    await late.push()
    expect(late.shown.map(n => n.options.tag)).toEqual(['orchestrator-finished', 'needs-you', 'orchestrator-finished'])
    expect(late.shown[2].options).toMatchObject({ renotify: false })
    await late.click(late.shown[2])
    expect(late.opened).toEqual(['/'])
  })

  it('falls back to the Needs You line when the relay cannot be asked', async () => {
    for (const answer of [() => new Response('', { status: 401 }), () => { throw new TypeError('offline') }, () => new Response('not json')]) {
      const worker = load(answer)
      await worker.push()
      expect(worker.shown.map(n => n.options.tag)).toEqual(['needs-you'])
    }
  })

  it('shows nothing malformed from the answer', async () => {
    const worker = load(() => Response.json({ notices: [{ id: 'n-2', title: 7, body: 'x' }, null, 'text'] }))
    await worker.push()
    expect(worker.shown.map(n => n.options.tag)).toEqual(['needs-you'])
  })
})

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'))

/// The browser key the fixture was sealed to, as WebCrypto keeps it: ECDH, non-extractable.
async function fixtureKey(): Promise<CryptoKey> {
  const point = unb64(fixture.point)
  const jwk = { kty: 'EC', crv: 'P-256', d: fixture.d, x: b64(point.slice(1, 33)), y: b64(point.slice(33)) }
  return await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
}

/// What the runner does (crates/daemon `notice_seal::seal`), for summaries the fixture doesn't hold.
async function sealTo(point: string, summary: unknown): Promise<string> {
  const to = await crypto.subtle.importKey('raw', unb64(point), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair
  const ephemeral = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer)
  const x = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: to }, pair.privateKey, 256))
  const material = Buffer.concat([Buffer.from('farcooler-notice-v1'), x, ephemeral, unb64(point)])
  const key = await crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', material), 'AES-GCM', false, ['encrypt'])
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, new TextEncoder().encode(JSON.stringify(summary))))
  return b64(Buffer.concat([ephemeral, nonce, sealed]))
}

const FP = 'SHA256:' + 'A'.repeat(43)
const FP2 = 'SHA256:' + 'B'.repeat(43)
const generic = { title: 'Far Cooler', body: 'Something needs your attention.', createdAt: 2 }

describe('what a sealed notice is about (ov-1926)', () => {
  async function records(runner = 'run-1', fingerprint = FP) {
    return { this: { account: 'user_1' }, [`session:${runner}`]: { fingerprint, notify: await fixtureKey(), notifyPoint: fixture.point } }
  }

  it("groups the runner's three into one notification that opens Needs You and names its items", async () => {
    const needs = { id: 'q-1', kind: 'needs_you', ...generic, sealed: [{ k: FP2, c: 'x'.repeat(130) }, { k: FP, c: fixture.sealed }] }
    const worker = load(() => Response.json({ notices: [needs] }), await records())
    await worker.push()
    expect(worker.shown).toHaveLength(1)
    const [n] = worker.shown
    expect(n.title).toBe('3 things need you')
    expect(n.options.body.split('\n')).toEqual([
      'ov-1899 needs your decision: 7-day session keys',
      'ov-1903 is ready for your review: iPhone passkey fix',
      'Overnight orchestrator is waiting for you: Approve the next batch?',
    ])
    expect(n.options).toMatchObject({ tag: 'needs-you', renotify: true, data: { open: '/?view=needs' } })
    expect(n.options.data!.items).toEqual(JSON.parse(fixture.plain).lines.map((l: { id: string }) => ({ runner: 'run-1', id: l.id })))
    await worker.click(n)
    expect(worker.opened).toEqual(['/?view=needs'])
  })

  const space = '3c0ffee0-0000-4000-8000-0000000000a1'
  it('names one thing and its ask, and a tap opens that ticket; a finished turn opens its pane', async () => {
    const ticket = '6f1c0d1e-0000-4000-8000-000000001899'
    const pane = '0a7e0000-0000-4000-8000-00000000000b'
    const one = { v: 1, kind: 'needs', count: 1, lines: [{ id: `decision:${ticket}`, line: 'ov-1899 needs your decision', about: '7-day session keys', ticket, workspace: space }] }
    const done = { v: 1, kind: 'finished', count: 1, lines: [{ id: `finished:${pane}`, line: 'Overnight orchestrator is waiting for you', about: 'Batch 3 is landed.', terminal: pane }] }
    const notices = [
      { id: 'f-1', kind: 'orchestrator_finished', title: 'Orchestrator finished', body: 'Its turn ended.', createdAt: 3, sealed: [{ k: FP, c: await sealTo(fixture.point, done) }] },
      { id: 'q-1', kind: 'needs_you', ...generic, sealed: [{ k: FP, c: await sealTo(fixture.point, one) }] },
    ]
    const worker = load(() => Response.json({ notices }), await records())
    await worker.push()
    expect(worker.shown.map(n => [n.title, n.options.body, n.options.data!.open])).toEqual([
      ['Overnight orchestrator is waiting for you', 'Batch 3 is landed.', `/?runner=run-1&terminal=${pane}`],
      ['ov-1899 needs your decision', '7-day session keys', `/?runner=run-1&workspace=${space}&view=board&ticket=${ticket}`],
    ])
    await worker.click(worker.shown[0])
    await worker.click(worker.shown[1])
    expect(worker.opened).toEqual([`/?runner=run-1&terminal=${pane}`, `/?runner=run-1&workspace=${space}&view=board&ticket=${ticket}`])
  })

  it("puts every runner's notices in one notification, not a stack", async () => {
    const line = (n: number) => ({ id: `review:${n}`, line: `ov-${n} is ready for your review`, about: '' })
    const notices = [
      { id: 'q-1', kind: 'needs_you', ...generic, sealed: [{ k: FP, c: await sealTo(fixture.point, { v: 1, kind: 'needs', count: 1, lines: [line(1)] }) }] },
      { id: 'q-2', kind: 'needs_you', ...generic, sealed: [{ k: FP2, c: await sealTo(fixture.point, { v: 1, kind: 'needs', count: 7, lines: [line(2), line(3)] }) }] },
    ]
    const both = { ...(await records('run-1', FP)), ...(await records('run-2', FP2)) }
    const worker = load(() => Response.json({ notices }), both)
    await worker.push()
    expect(worker.shown).toHaveLength(1)
    expect(worker.shown[0].title).toBe('8 things need you')
    expect(worker.shown[0].options.body.split('\n')).toEqual(['ov-1 is ready for your review', 'ov-2 is ready for your review', 'ov-3 is ready for your review', 'and 5 more'])
    expect(worker.shown[0].options.data!.items).toEqual([{ runner: 'run-1', id: 'review:1' }, { runner: 'run-2', id: 'review:2' }, { runner: 'run-2', id: 'review:3' }])

    // Nothing new on the next wake: the same group, quietly, not the generic line.
    await worker.push()
    expect(worker.shown[1]).toMatchObject({ title: '8 things need you', options: { renotify: false } })
  })

  it("is the relay's generic line in a browser without the key, or with another key", async () => {
    const needs = { id: 'q-1', kind: 'needs_you', ...generic, sealed: [{ k: FP, c: fixture.sealed }] }
    for (const held of [null, {}, await records('run-1', FP2), { 'session:run-1': { fingerprint: FP, notify: (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']) as CryptoKeyPair).privateKey, notifyPoint: fixture.point } }]) {
      const worker = load(() => Response.json({ notices: [needs] }), held)
      await worker.push()
      expect(worker.shown).toEqual([{ title: 'Far Cooler', options: expect.objectContaining({ body: 'Something needs your attention.', tag: 'needs-you', data: { open: '/?view=needs' } }) }])
    }
  })

  it('opens only a link of its own making', async () => {
    const worker = load(() => Response.json({ notices: [] }))
    const ticket = '6f1c0d1e-0000-4000-8000-000000001899'
    const refused = ['https://evil.example/', '//evil.example', '/?runner=run-1&ticket=../../x', 'javascript:alert(1)',
      `/?runner=run-1&view=board&ticket=${ticket}&next=//evil.example`, `/?runner=run-1&workspace=x&view=board&ticket=${ticket}`]
    for (const open of refused) await worker.click({ title: '', options: { body: '', tag: 'needs-you', data: { open } } })
    expect(worker.opened).toEqual(Array(refused.length).fill('/?view=needs'))
  })

  // The bug this caught: the link named the ticket and no view, so a phone read it as Home and the old pages as
  // their own landing. Followed here the way the app reads it; frame-part.mjs follows it in a phone-sized Chromium.
  it("a tap on one lands on that ticket's page on the Board, on a phone and on the old pages", async () => {
    const ticket = '6f1c0d1e-0000-4000-8000-000000001899'
    const one = { v: 1, kind: 'needs', count: 1, lines: [{ id: `decision:${ticket}`, line: 'ov-1899 needs your decision', about: '7-day session keys', ticket, workspace: space }] }
    const notices = [{ id: 'q-1', kind: 'needs_you', ...generic, sealed: [{ k: FP, c: await sealTo(fixture.point, one) }] }]
    const worker = load(() => Response.json({ notices }), await records())
    await worker.push()
    await worker.click(worker.shown[0])
    const tapped = new URL(worker.opened[0], 'https://app.test')
    // The frame, phone-sized: a URL that names no view is Home.
    expect(parseRoute(tapped, 'home')).toEqual({ workspace: space, screen: 'board', ticket, tab: null, agent: null })
    // The old pages' history (glacier-host's Board route).
    const location = { href: tapped.href }
    const history = { state: null, pushState() {}, replaceState() {} }
    vi.stubGlobal('location', location)
    vi.stubGlobal('history', history)
    vi.stubGlobal('window', { location, history, addEventListener() {}, dispatchEvent() {} })
    try {
      const at = new WorkspaceHistory('s', 'run-1', { space: 'other', page: 'terminals', tab: 'terminals' }, route => route, () => {})
      expect(at.route).toMatchObject({ space, page: 'board', boardTask: ticket })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
