/// The devices on Account in a browser (ov-2206), for devices-page.test.mjs: the section over a stand-in runner that
/// ends a row only when told to, on a page that scrolls as Account does. The question is the web export's sheet; on a phone it is the system's alert.

import { useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ScrollView, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import type { NewKey } from '../../src/notices/shown'
import { keyId, type Listed } from '../../src/runner/devices'
import { Devices, type DevicesProps } from '../../src/screens/Devices'
import { useGoing } from '../../src/screens/going'

const row = (id: string, more: Partial<Listed>): Listed => ({ id, kind: 'iphone', name: id, mine: false, lastUsedAt: Date.now() - 3 * 3_600_000, endsAt: null, clientId: id, keys: [`SHA256:${id}`], ...more })
let rows = [row('Lost', {}), row('Mine', { mine: true }), row('Laptop', { kind: 'computer', keys: [] })]
let link: number | null = 1
let listener = (): void => {}
const ended: string[] = []
const answers = async (): Promise<Listed[]> => [...rows]
let lists: () => Promise<Listed[]> = answers
let settle: { done(): void; fail(e: Error): void } | null = null
const source = {
  get link() { return link },
  onStatus: (heard: () => void) => { listener = heard; return () => {} },
  devices: {
    list: () => lists(),
    end: (at: Listed) => new Promise<void>((done, fail) => { ended.push(at.id); settle = { done: () => { rows = rows.filter(r => r.id !== at.id); done() }, fail } }),
  },
} as unknown as DevicesProps['source']

const found: number[] = []
let want = (_: NewKey | null): void => {}
let renew = (): void => {}
function Page(): ReactNode {
  const [wanted, setWanted] = useState<NewKey | null>(null)
  want = setWanted
  const [over, setOver] = useState(source)
  renew = () => setOver(Object.create(source, { devices: { value: { ...source.devices } } }) as DevicesProps['source'])
  const { scroll, section, onFound, onSaid } = useGoing(0)
  return (
    <View testID="page" style={{ height: 420 }}>
      <ScrollView {...scroll}>
        <View style={{ height: 300 }} />
        <View onLayout={({ nativeEvent }) => { section.current = nativeEvent.layout.y }}>
          <Devices runner="studio" others={['attic']} source={over} wanted={wanted} onFound={y => { found.push(y); onFound(y) }} onSaid={onSaid} />
        </View>
        <View style={{ height: 400 }} />
      </ScrollView>
    </View>
  )
}

const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done))
async function until<T>(what: string, look: () => T | null | undefined | false): Promise<T> {
  for (const end = performance.now() + 30_000; performance.now() < end; await frame()) {
    const at = look()
    if (at) return at
  }
  throw new Error(`never: ${what}; ${document.body.innerText}`)
}
const at = (id: string): HTMLElement | null => document.querySelector(`[data-testid="${id}"]`)
const text = (id: string): string => at(id)?.innerText ?? ''
const box = (id: string): DOMRect => at(id)!.getBoundingClientRect()
const inView = (id: string): boolean => box(id).top >= box('page').top && box(id).bottom <= box('page').bottom
const listed = (): string[] => ['Lost', 'Mine', 'Laptop'].filter(id => at(`device-${id}`))
const button = (words: string): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>('[role="button"], button')].filter(each => each.innerText === words).at(-1)

async function walk(): Promise<object> {
  await until('the list', () => at('device-Lost'))
  const word = [...at('device-Lost')!.querySelectorAll<HTMLElement>('div')].filter(each => !each.children.length)
  const look = { inset: word[0]!.getBoundingClientRect().left - box('device-Lost').left, gap: box('device-end-Lost').top - word[1]!.getBoundingClientRect().bottom }
  const first = { rows: listed(), lost: text('device-Lost'), mine: text('device-Mine'), mineEnds: !!at('device-end-Mine'), label: at('device-end-Lost')!.getAttribute('aria-label') }
  at('device-end-Lost')!.click()
  const asks = await until('the question', () => document.body.innerText.includes('Revoke Lost?') && document.body.innerText)
  const beforeYes = [...ended]
  ;(await until('Cancel', () => button('Cancel'))).click()
  await until('the question gone', () => !document.body.innerText.includes('Revoke Lost?'))
  const afterCancel = [...ended]

  // react-native-web hears that a button is enabled again in an effect, a moment after it is drawn so, and drops a press
  // before that (ov-2231). React runs what effects are due before it draws again. A phone's Pressable hears as it is drawn.
  const press = async (id: string, words: string): Promise<void> => {
    flushSync(draw)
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
  const failed = { rows: listed(), inRow: at('device-Laptop')!.contains(at('devices-said')), overButton: box('devices-said').bottom <= box('device-end-Laptop').top }

  want({ key: keyId('Laptop') })
  await until('the row marked', () => text('device-Laptop').includes('The new key from your notification') && found.length)
  const places = found.length

  // The list on show is from before the key was added: only one read since the tap can say it is gone.
  const tapped = async (what: string, added: string, shows: string, meanwhile: () => void): Promise<string> => {
    want(null)
    await until('the last one put away', () => !at('devices-wanted') && !document.body.innerText.includes('The new key'))
    meanwhile()
    rows = [...rows, row(added, {})]
    want({ key: keyId(`SHA256:${added}`) })
    await until(what, () => document.body.innerText.includes(shows))
    // The read it began, if any, has been heard from by now.
    await new Promise(done => setTimeout(done, 100))
    const says = text('devices-wanted')
    lists = answers
    if (link === null) { link = 1; listener() } else if (at('devices-again')) at('devices-again')!.click()
    else held.splice(0).forEach(answer => answer([...rows]))
    await until(`${what}, then its row`, () => text(`device-${added}`).includes('The new key from your notification'))
    return says
  }
  const held: ((rows: Listed[]) => void)[] = []
  const stale = {
    away: await tapped('no connection', 'Away', 'Connect to studio', () => { link = null; listener() }),
    silent: await tapped('still reading', 'Silent', 'Reading the list…', () => { lists = () => new Promise(done => held.push(done)) }),
    unread: await tapped('unread', 'Unread', 'couldn’t be read', () => { lists = () => Promise.reject(new Error('closed')) }),
  }

  // A row whose button is in view and whose top isn't: what is said in its place is brought into view.
  const page = at('page')!.firstElementChild as HTMLElement
  const under = (): number => box('device-end-Silent').top - box('page').top - 40
  page.scrollTop += under()
  await until('scrolled', () => Math.abs(under()) < 2 && box('device-Silent').top < box('page').top)
  await frame(); await frame()
  await press('Silent', 'Revoke')
  settle!.fail(new Error('failed')); settle = null
  await until('why not', () => at('device-Silent')!.contains(at('devices-said')) && inView('devices-said'))
  await press('Silent', 'Revoke')
  settle!.done(); settle = null
  await until('the row gone', () => !at('device-Silent') && at('devices-said'))
  await until('it in view', () => inView('devices-said'))
  const place = { after: box('device-Away').bottom <= box('devices-said').top, before: box('devices-said').bottom <= box('device-Unread').top }

  want({ key: keyId('SHA256:gone') })
  const gone = await until('that it is gone', () => text('devices-wanted'))
  want({ key: null })
  const unknown = await until('that it is not known', () => text('devices-wanted') !== gone && text('devices-wanted'))
  const about = (): boolean => document.body.innerText.includes('These can open')
  const listedAbout = about()
  link = null
  listener()
  const away = await until('no connection', () => document.body.innerText.includes('Connect to studio') && at('device-end-Laptop')!.getAttribute('aria-disabled'))
  // The line that says why nothing can be ended is clear of the first row's card.
  const why = [...document.querySelectorAll<HTMLElement>('div')].find(each => !each.children.length && each.innerText.startsWith('Connect to studio'))!
  const apart = document.querySelector('[data-testid^="device-"]:not([data-testid^="device-end-"])')!.getBoundingClientRect().top - why.getBoundingClientRect().bottom
  // A connection lost before any list was read.
  lists = () => new Promise(() => {})
  renew()
  await until('no rows', () => !listed().length)
  const bare = { about: about(), away: document.body.innerText.includes('Connect to studio') }
  return { first, asks, beforeYes, afterCancel, working, done, failed, look, stale, place, places, y: found[0], gone, unknown, away, listedAbout, apart, bare }
}

const say = (type: string, data: object): void => (window as unknown as { ReactNativeWebView: { postMessage(m: string): void } }).ReactNativeWebView.postMessage(JSON.stringify({ type, data }))
const root = document.body.appendChild(document.createElement('div'))
const drawn = createRoot(root)
const draw = (): void => drawn.render(<SafeAreaProvider><Page /></SafeAreaProvider>)
draw()
walk().then(said => say('walked', { said }), (e: Error) => say('failed', { why: e.stack }))
