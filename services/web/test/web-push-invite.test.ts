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
  // What the offer's toast shows: its words and its two buttons.
  const invite = {
    hidden: true, words: '', accept: null as null | (() => void), dismiss: null as null | (() => void),
    show(words: string, on: (() => void) | null, away: () => void) { Object.assign(this, { hidden: false, words, accept: on, dismiss: away }) },
    close() { this.hidden = true },
  }
  /// Press a button and let what it started finish.
  const press = async (button: (() => void) | null) => {
    button!()
    await vi.advanceTimersByTimeAsync(0)
  }
  const button = { ...control(), hidden: true }
  const mount = async () => {
    mountWebPush(button as unknown as HTMLButtonElement, { hidden: true } as HTMLElement, invite as unknown as Invite)
    // What mounting asked for has answered and been drawn, with no time passing.
    await vi.advanceTimersByTimeAsync(0)
  }
  return { invite, press, button, asked, subscribe, kept, mount }
}

describe('the notification step', () => {
  it('is offered on the Home Screen app’s first open, and asks nothing by itself', async () => {
    const w = world()
    await w.mount()
    expect(w.invite.hidden).toBe(false)
    expect(w.asked).not.toHaveBeenCalled()
  })

  it('asks from the tap itself, turns notifications on, and doesn’t come back', async () => {
    const w = world()
    await w.mount()
    w.invite.accept!()
    // Before anything is awaited, or iOS shows no prompt.
    expect(w.asked).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(0)
    expect(w.subscribe).toHaveBeenCalledOnce()
    expect(w.invite.hidden).toBe(true)
    expect(w.button.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'true')
    const again = world({ kept: w.kept })
    await again.mount()
    expect(again.invite.hidden).toBe(true)
  })

  it('stays away after Not Now', async () => {
    const w = world()
    await w.mount()
    await w.press(w.invite.dismiss)
    expect(w.invite.hidden).toBe(true)
    const again = world({ kept: w.kept })
    await again.mount()
    expect(again.invite.hidden).toBe(true)
  })

  it('after iOS’s Don’t Allow, says where to change it and offers no second ask', async () => {
    const w = world({ answer: 'denied' })
    await w.mount()
    await w.press(w.invite.accept)
    expect(w.invite.words).toContain('in Settings')
    expect(w.invite.accept).toBeNull()
    expect(w.subscribe).not.toHaveBeenCalled()
  })

  it('stays when the prompt was closed unanswered, or the relay refused', async () => {
    const closed = world({ answer: 'default' })
    await closed.mount()
    await closed.press(closed.invite.accept)
    expect(closed.invite.hidden).toBe(false)
    expect(closed.kept.size).toBe(0)
    const refused = world({ addStatus: 500 })
    await refused.mount()
    await refused.press(refused.invite.accept)
    expect(refused.invite.hidden).toBe(false)
    expect(refused.invite.words).toContain('Try again')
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
    expect(w.invite.hidden).toBe(true)
  })
})
