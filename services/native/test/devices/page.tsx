/// The devices on Account in a browser (ov-2206), for devices-page.test.mjs: the section over a stand-in runner that
/// ends a row only when told to. The question is the web export's sheet; on a phone it is the system's alert.

import { useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ScrollView } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import type { NewKey } from '../../src/notices/shown'
import { keyId, type Listed } from '../../src/runner/devices'
import { Devices, type DevicesProps } from '../../src/screens/Devices'

const row = (id: string, more: Partial<Listed>): Listed => ({ id, kind: 'iphone', name: id, mine: false, lastUsedAt: Date.now() - 3 * 3_600_000, endsAt: null, clientId: id, keys: [`SHA256:${id}`], ...more })
let rows = [row('Lost', {}), row('Mine', { mine: true }), row('Laptop', { kind: 'computer', keys: [] })]
let link: number | null = 1
let listener = (): void => {}
const ended: string[] = []
let settle: { done(): void; fail(e: Error): void } | null = null
const source = {
  get link() { return link },
  onStatus: (heard: () => void) => { listener = heard; return () => {} },
  devices: {
    list: async () => [...rows],
    end: (at: Listed) => new Promise<void>((done, fail) => { ended.push(at.id); settle = { done: () => { rows = rows.filter(r => r.id !== at.id); done() }, fail } }),
  },
} as unknown as DevicesProps['source']

const found: number[] = []
let want = (_: NewKey | null): void => {}
function Page(): ReactNode {
  const [wanted, setWanted] = useState<NewKey | null>(null)
  want = setWanted
  return <ScrollView><Devices runner="studio" others={['attic']} source={source} wanted={wanted} onFound={y => found.push(y)} /></ScrollView>
}

const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done))
async function until<T>(what: string, look: () => T | null | undefined | false): Promise<T> {
  for (const end = performance.now() + 8000; performance.now() < end; await frame()) {
    const at = look()
    if (at) return at
  }
  throw new Error(`never: ${what}; ${document.body.innerText}`)
}
const at = (id: string): HTMLElement | null => document.querySelector(`[data-testid="${id}"]`)
const text = (id: string): string => at(id)?.innerText ?? ''
const listed = (): string[] => ['Lost', 'Mine', 'Laptop'].filter(id => at(`device-${id}`))
const button = (words: string): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>('[role="button"], button')].filter(each => each.innerText === words).at(-1)

async function walk(): Promise<object> {
  await until('the list', () => at('device-Lost'))
  const first = { rows: listed(), lost: text('device-Lost'), mine: text('device-Mine'), mineEnds: !!at('device-end-Mine'), label: at('device-end-Lost')!.getAttribute('aria-label') }
  at('device-end-Lost')!.click()
  const asks = await until('the question', () => document.body.innerText.includes('Revoke Lost?') && document.body.innerText)
  const beforeYes = [...ended]
  ;(await until('Cancel', () => button('Cancel'))).click()
  await until('the question gone', () => !document.body.innerText.includes('Revoke Lost?'))
  const afterCancel = [...ended]

  const press = async (id: string, words: string): Promise<void> => {
    at(`device-end-${id}`)!.click()
    await until('the question', () => document.body.innerText.includes(`${words} ${id}?`))
    ;(await until(words, () => button(words)))!.click()
    await until('the runner asked', () => settle)
  }
  await press('Lost', 'Revoke')
  await until('at work', () => text('device-Lost').includes('Revoking…'))
  const working = { rows: listed(), ended: [...ended] }
  settle!.done(); settle = null
  await until('the row gone', () => !at('device-Lost'))
  const done = { rows: listed(), said: text('devices-said') }

  await press('Laptop', 'Remove')
  settle!.fail(new Error('declined')); settle = null
  await until('why not', () => text('devices-said').includes('nothing changed'))
  const failed = listed()

  want({ key: keyId('Laptop') })
  await until('the row marked', () => text('device-Laptop').includes('The new key from your notification') && found.length)
  const places = found.length
  want({ key: keyId('SHA256:gone') })
  const gone = await until('that it is gone', () => text('devices-wanted'))
  want({ key: null })
  const unknown = await until('that it is not known', () => text('devices-wanted') !== gone && text('devices-wanted'))
  link = null
  listener()
  const away = await until('no connection', () => document.body.innerText.includes('Connect to studio') && at('device-end-Laptop')!.getAttribute('aria-disabled'))
  return { first, asks, beforeYes, afterCancel, working, done, failed, places, y: found[0], gone, unknown, away }
}

const say = (type: string, data: object): void => (window as unknown as { ReactNativeWebView: { postMessage(m: string): void } }).ReactNativeWebView.postMessage(JSON.stringify({ type, data }))
const root = document.body.appendChild(document.createElement('div'))
createRoot(root).render(<SafeAreaProvider><Page /></SafeAreaProvider>)
walk().then(said => say('walked', { said }), (e: Error) => say('failed', { why: e.stack }))
