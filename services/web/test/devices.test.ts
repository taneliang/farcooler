// When each admitted passkey was last used, per runner, in the Devices sheet (ov-1957).
// The words are Rust's (crates/client `enroll_view`); the stub plays only the ones a row needs.

import { afterEach, expect, it, vi } from 'vitest'

const HOUR = 60 * 60_000

vi.mock('fc-web', () => ({
  sessionKeyNames: (json: string) => JSON.stringify(JSON.parse(json).map((key: { label: string }) => key.label)),
  enrollWords: (json: string) => {
    const said = JSON.parse(json)
    if (said.say === 'device_used') return said.at ? `Last used ${Math.round((said.now - said.at) / HOUR)} hours ago` : 'No use noted yet'
    if (said.say === 'this_browser_row') return `${said.label} (this browser)`
    if (said.say === 'phone_row') return `${said.label}: ${said.opens} used ${said.last_used_at}`
    if (said.say === 'phone_revoked') return JSON.stringify(said)
    return said.say
  },
}))

const { DevicesSheet } = await import('../src/client/devices')
type LiveRunner = import('../src/client/devices').LiveRunner
type DeviceRow = import('../src/client/devices').DeviceRow

class Element {
  text = ''
  className = ''
  hidden = false
  value = ''
  children: Element[] = []
  get textContent(): string { return this.text + this.children.map(c => c.textContent).join('') }
  set textContent(text: string) { this.text = text; this.children = [] }
  append(...nodes: Element[]) { this.children.push(...nodes) }
  replaceChildren(...nodes: Element[]) { this.children = nodes }
  setAttribute() {}
  addEventListener() {}
  showModal() {}
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/// What the sheet says of each device's use, by the device's name.
async function listed(runners: Record<string, DeviceRow[]>): Promise<Record<string, string[]>> {
  vi.stubGlobal('document', { createElement: () => new Element() })
  const made = new Map<string, Element>()
  const $ = (id: string) => made.get(id) ?? made.set(id, new Element()).get(id)!
  const live = Object.entries(runners).map(([label, rows]) => ({
    grant: { id: label, label }, devices: async () => rows, sessionKeys: async () => [],
  })) as unknown as LiveRunner[]
  const sheet = new DevicesSheet(new Element() as unknown as HTMLDialogElement, $ as never, { runners: () => live, offline: () => [] } as never)
  sheet.open()
  await vi.waitFor(() => expect($('devices-list').children.length).toBeGreaterThan(0))
  return Object.fromEntries($('devices-list').children.map(row => [
    row.children[0]!.textContent,
    row.children.filter(c => c.className === 'device-used').map(c => c.textContent),
  ]))
}

it('says when each passkey was last used, on each runner that admits it', async () => {
  vi.useFakeTimers({ now: 1_000 * HOUR, toFake: ['Date'] })
  const row = (clientId: string, label: string, ago: number | null, here = false): DeviceRow =>
    ({ clientId, label, here, lastUsedAt: ago === null ? 0 : (1_000 - ago) * HOUR })
  const mac = row('mac', 'Chrome on Mac', 3, true)
  const old = row('old', 'Safari on iPhone', null)

  expect(await listed({ studio: [mac, old], mini: [row('mac', 'Chrome on Mac', 40, true)] })).toEqual({
    'Chrome on Mac (this browser)': [' · studio: Last used 3 hours ago', ' · mini: Last used 40 hours ago'],
    'Safari on iPhone': [' · studio: No use noted yet'],
  })
  // The one runner there is needs no naming.
  expect(await listed({ studio: [mac] })).toEqual({ 'Chrome on Mac (this browser)': [' · Last used 3 hours ago'] })
})

// ov-2167: a lost phone is one tap from any other device.
it('lists each phone once with one Revoke for every runner it opens, apart from the browsers', async () => {
  vi.stubGlobal('document', { createElement: () => new Element() })
  const made = new Map<string, Element>()
  const $ = (id: string) => made.get(id) ?? made.set(id, new Element()).get(id)!
  const key = (fingerprint: string, phone: string, lastUsedAt: number) =>
    ({ clientId: 'pass', fingerprint, label: phone ? 'iPhone app' : 'Chrome', device: '', expiresAt: 9, createdAt: 1, lastUsedAt, here: false, heldBy: phone && 'ios', phone })
  const on: Record<string, ReturnType<typeof key>[]> = {
    studio: [key('a', 'p1', 5), key('browser', '', 1), key('b', 'p2', 2)],
    mini: [key('c', 'p1', 7)],
    build: [key('d', 'p1', 1)],
  }
  const live = Object.keys(on).map(label => ({
    grant: { id: label, label }, devices: async () => [], sessionKeys: async () => on[label],
    revokeKey: async (row: { fingerprint: string }) => {
      if (label === 'build') throw new Error('No.')
      on[label] = on[label]!.filter(k => k.fingerprint !== row.fingerprint)
    },
  })) as unknown as LiveRunner[]
  const sheet = new DevicesSheet(new Element() as unknown as HTMLDialogElement, $ as never, { runners: () => live, offline: () => ['attic'], failure: (e: Error) => e.message } as never)
  sheet.open()
  const phones = () => $('phones-list').children
  await vi.waitFor(() => expect(phones().map(row => row.children[0]!.textContent)).toEqual(['iPhone app: studio,mini,build used 7', 'iPhone app: studio used 2']))
  expect($('session-keys-list').children).toHaveLength(1)

  ;(phones()[0]!.children[1] as unknown as { onclick: () => void }).onclick()
  // One runner refusing doesn't keep the phone on the others.
  await vi.waitFor(() => expect(phones().map(row => row.children[0]!.textContent)).toEqual(['iPhone app: studio used 2', 'iPhone app: build used 1']))
  expect(JSON.parse($('device-result').textContent)).toEqual({ say: 'phone_revoked', label: 'iPhone app', done: ['studio', 'mini'], failed: ['No.'], offline: ['attic'] })
  expect(on.studio!.map(k => k.fingerprint)).toEqual(['browser', 'b'])
})
