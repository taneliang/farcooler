/// The app's own Board in a browser under a stand-in for iOS's large title, for title-apart.test.mjs (ov-2233).
///
/// The stand-in has what the iPhone Duo Simulator showed (run 52657162051): the list starts under the header, so at rest it
/// is scrolled to the header's height above its content. As the window turns, the header changes height and iOS moves a list
/// at rest with it, but the list hears of the new height only 100 ms later, as React Navigation says it. A finger's scroll
/// shrinks the title, and one back to the start makes it large. Being scrolled by the app does neither.

import { runs } from '../tab-frame/platform'

import { HeaderHeightContext } from '@react-navigation/elements'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { View } from 'react-native'

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { nativeGlacier } from '../../src/glacier'
import { boardKit } from '../../src/screens/board-kit'
import { Board, type BoardWords } from '../../src/shared/Board'
import { PaneShows } from '../../src/shared/shows'

interface Size { width: number; height: number; header: number }
type Step = { turn: Size; heard?: 'before' | 'after' } | { finger: number } | { away: true; turn?: Size }

const group = (id: string, title: string, tab: string, tabTitle: string, order: number): object => ({ id, v: 1, title, tab, tabTitle, order })
const runner = new MemoryRunner()
runner.push({ kind: 'board', workspace: 'w' }, {
  group: { put: [group('todo', 'Up next', 'active', 'Active', 0), group('later', 'Backlog', 'backlog', 'Backlog', 1)] },
  ticket: { put: Array.from({ length: 60 }, (_, n) => ({ id: `t${n}`, v: 1, key: `ov-${n}`, title: `Ticket ${n}`, group: 'todo', since: n, rank: n, workspace: 'w', glyph: 'todo', detail: 'To do' })) },
} as Changes)
const glacier = nativeGlacier(runner)
const words: BoardWords = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', emptyTitle: {}, empty: {}, noMatchTitle: 'No matches', search: 'Search tickets', noMatch: 'None.', columns: { key: 'Ticket', title: 'Title', now: 'Now', agent: 'Agent', since: 'Since' } }
const nothing = (): void => {}
const age = (): string => '1d'

/// How much of the header a large title is.
const LARGE = 52
const host = document.body.appendChild(document.createElement('div'))
const root = createRoot(host)
const sleep = (ms: number): Promise<unknown> => new Promise(done => setTimeout(done, ms))

let size: Size, heard: number, large: boolean, shows: boolean, turned = false
const top = (): number => size.header - (large ? 0 : LARGE)
const draw = (): void => flushSync(() => root.render(
  <GlacierContext.Provider value={glacier}><HeaderHeightContext.Provider value={heard}><PaneShows.Provider value={shows}>
    <View style={{ height: size.height, width: size.width }}>
      <Board workspace="w" title="Board" words={words} kit={{ ...boardKit, headScrolls: true }} tab={null} onTab={nothing} onOpen={nothing} age={age} narrow />
    </View>
  </PaneShows.Provider></HeaderHeightContext.Provider></GlacierContext.Provider>,
))

/// A browser's scroll view as iOS's: its offsets are from the content, which starts below what covers it.
const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
let list: HTMLElement
const real = (): number => scrollTop.get!.call(list) as number
const inset = (): number => parseFloat(list.style.paddingTop) || 0
const put = (offset: number): void => scrollTop.set!.call(list, offset + inset())
function asOnIOS(): void {
  list = host.querySelector<HTMLElement>('[data-testid="board-list"]')!
  Object.defineProperty(list, 'scrollTop', { get: () => real() - inset(), set: put })
  // What react-native-web's own `scrollTo` ends in.
  Object.assign(list, { scroll: (at: ScrollToOptions): void => put(at.top ?? 0) })
}
/// The header takes its height now, and a list at rest goes with it. One that isn't keeps its offset.
function cover(): void {
  const resting = real() <= 1, offset = real() - inset()
  list.style.setProperty('padding-top', `${top()}px`, 'important')
  put(resting ? -top() : offset)
  list.dispatchEvent(new Event('scroll'))
}
async function hear(): Promise<void> {
  await sleep(100)
  heard = top()
  draw()
}

async function take(step: Step): Promise<void> {
  if ('finger' in step) {
    // A browser's scroll isn't known for a finger's, so not while the list still undoes those of a turn (kept-list.tsx's CHECK_MS).
    if (turned) await sleep(2000)
    turned = false
    list.dispatchEvent(new Event('touchstart', { bubbles: true }))
    put(step.finger < 0 ? -inset() : step.finger)
    list.dispatchEvent(new Event('scroll'))
    await sleep(50)
    const was = large
    large = step.finger < 0
    if (was !== large) cover()
    if (step.finger < 0) put(-top())
    return hear()
  }
  if ('away' in step) { shows = false; draw(); await sleep(50) }
  if (step.turn) {
    turned = true
    size = step.turn
    if ('heard' in step && step.heard === 'before') { cover(); draw(); heard = top(); draw() } else { draw(); await sleep(30); cover(); await hear() }
  }
  if ('away' in step) { shows = true; draw() }
}

/// Where the title is, and the tabs, from the page's top; and the first ticket whole below the header.
function look(): object {
  const tabs = host.querySelector('[role="tablist"], [role="radiogroup"]')!.getBoundingClientRect(), over = host.getBoundingClientRect().top
  const line = [...host.querySelectorAll('[role="button"]')].find(row => row.getBoundingClientRect().top >= over + top() - 1)
  return { large, header: top(), title: [top() - (large ? LARGE : 44), top()], tabs: [tabs.top - over, tabs.bottom - over].map(Math.round), first: line?.textContent }
}

async function run(first: Size, steps: Step[]): Promise<object[]> {
  size = first; large = true; shows = true; heard = top()
  flushSync(() => root.render(null))
  draw()
  asOnIOS()
  cover()
  await sleep(300)
  const seen = [look()]
  for (const step of steps) {
    await take(step)
    // Past the time a list is held for as the window turns.
    await sleep(900)
    seen.push(look())
  }
  return seen
}

const said = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
const all = async (): Promise<object[]> => {
  const done = []
  for (const { first, steps } of runs) done.push(await run(first, steps))
  return done
}
void all().then(ran => said('ran', { ran }), e => said('failed', { why: String(e?.stack ?? e) }))
