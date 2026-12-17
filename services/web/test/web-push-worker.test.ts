// The service worker a Web Push wakes (ov-1612 review): it shows the relay's
// own account notices, in the relay's words, once each, and the generic Needs
// You line only when there is nothing new. Run in Node, since workerd won't
// evaluate a script from a string.

import { describe, expect, it } from 'vitest'

import { pushWorker } from '../src/web-push-worker'

interface Shown { title: string; options: { body: string; tag: string; data?: { open?: string } } }

/// The worker, loaded into fakes of what a browser gives it, with `notices`
/// as the relay's answer (or a status, or a thrown fetch).
function load(answer: () => Response) {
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
  new Function('self', 'fetch', 'caches', pushWorker)(self, fetch, caches)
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
