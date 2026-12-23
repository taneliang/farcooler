// When each admitted passkey was last used, per runner, in the Devices sheet (ov-1957).
// The words are Rust's (crates/client `enroll_view`); the stub plays only the ones a row needs.

import { afterEach, expect, it, vi } from 'vitest'

const HOUR = 60 * 60_000

vi.mock('fc-web', () => ({
  sessionKeyNames: () => '[]',
  enrollWords: (json: string) => {
    const said = JSON.parse(json)
    if (said.say === 'device_used') return said.at ? `Last used ${Math.round((said.now - said.at) / HOUR)} hours ago` : 'No use noted yet'
    if (said.say === 'this_browser_row') return `${said.label} (this browser)`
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
