// The Home Screen app's one notification step (src/client/web-push.ts,
// ov-1614): offered on the first open, asking iOS from the tap itself.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type Invite, mountWebPush } from '../src/client/web-push'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

interface World {
  standalone?: boolean
  permission?: NotificationPermission
  answer?: NotificationPermission
  enrolled?: boolean
  key?: string | null
  addStatus?: number
  kept?: Map<string, string>
}

function world({ standalone = true, permission = 'default', answer = 'granted', enrolled = false, key = 'public-key', addStatus = 200, kept = new Map() }: World = {}) {
  const sub = { endpoint: 'https://web.push.apple.com/abc', unsubscribe: vi.fn(async () => true) }
  const subscribe = vi.fn(async () => sub)
  const registration = { pushManager: { getSubscription: async () => (enrolled ? sub : null), subscribe } }
  const asked = vi.fn(async () => answer)
  vi.stubGlobal('navigator', { standalone, serviceWorker: { getRegistration: async () => registration, register: async () => registration, ready: Promise.resolve(registration) } })
  vi.stubGlobal('window', { PushManager: true, Notification: true })
  vi.stubGlobal('Notification', { permission, requestPermission: asked })
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) })
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    url.endsWith('/key') ? Response.json({ key, enrolled }) : Response.json({}, { status: addStatus })))
  const control = () => ({ hidden: false, disabled: false, textContent: '', onclick: null as null | (() => Promise<void> | void), setAttribute: vi.fn() })
  const invite = { box: { hidden: true }, words: { textContent: 'the offer' }, accept: control(), dismiss: control() }
  const button = { ...control(), hidden: true }
  const mount = async () => {
    mountWebPush(button as unknown as HTMLButtonElement, { hidden: true } as HTMLElement, invite as unknown as Invite)
    // What mounting asked for has answered and been drawn, with no time passing.
    await vi.advanceTimersByTimeAsync(0)
  }
  return { invite, button, asked, subscribe, kept, mount }
}

describe('the notification step', () => {
  it('is offered on the Home Screen app’s first open, and asks nothing by itself', async () => {
    const w = world()
    await w.mount()
    expect(w.invite.box.hidden).toBe(false)
    expect(w.asked).not.toHaveBeenCalled()
  })

  it('asks from the tap itself, turns notifications on, and doesn’t come back', async () => {
    const w = world()
    await w.mount()
    const done = w.invite.accept.onclick!()
    // Before anything is awaited, or iOS shows no prompt.
    expect(w.asked).toHaveBeenCalledOnce()
    await done
    expect(w.subscribe).toHaveBeenCalledOnce()
    expect(w.invite.box.hidden).toBe(true)
    expect(w.button.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'true')
    const again = world({ kept: w.kept })
    await again.mount()
    expect(again.invite.box.hidden).toBe(true)
  })

  it('stays away after Not Now', async () => {
    const w = world()
    await w.mount()
    await w.invite.dismiss.onclick!()
    expect(w.invite.box.hidden).toBe(true)
    const again = world({ kept: w.kept })
    await again.mount()
    expect(again.invite.box.hidden).toBe(true)
  })

  it('after iOS’s Don’t Allow, says where to change it and offers no second ask', async () => {
    const w = world({ answer: 'denied' })
    await w.mount()
    await w.invite.accept.onclick!()
    expect(w.invite.words.textContent).toContain('in Settings')
    expect(w.invite.accept.hidden).toBe(true)
    expect(w.invite.dismiss.textContent).toBe('OK')
    expect(w.subscribe).not.toHaveBeenCalled()
  })

  it('stays when the prompt was closed unanswered, or the relay refused', async () => {
    const closed = world({ answer: 'default' })
    await closed.mount()
    await closed.invite.accept.onclick!()
    expect(closed.invite.box.hidden).toBe(false)
    expect(closed.kept.size).toBe(0)
    const refused = world({ addStatus: 500 })
    await refused.mount()
    await refused.invite.accept.onclick!()
    expect(refused.invite.box.hidden).toBe(false)
    expect(refused.invite.words.textContent).toContain('Try again')
    expect(refused.kept.size).toBe(0)
  })

  it.each([
    ['in a browser tab', { standalone: false }],
    ['once iOS was answered', { permission: 'granted' as const }],
    ['once notifications are on', { enrolled: true }],
    ['where the relay sends none', { key: null }],
  ])('isn’t offered %s', async (_, from) => {
    const w = world(from)
    await w.mount()
    expect(w.invite.box.hidden).toBe(true)
  })
})
