/// The app's own Board in a browser with words in its search field (ov-2208), for board-search.test.mjs: the field is the
/// system's, so what it says is given to the screen here. The Board holds two tickets; the search reads those and a closed one.
///
/// Then the Board's own page (wiring/screens/board.tsx) in two workspaces, with a stand-in for the header and the field it
/// draws, which as the system's keeps its words until it is told.

import { NavigationContext, type NavigationProp } from '@react-navigation/native'
import { useEffect, useImperativeHandle, useState, type ReactElement, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { View } from 'react-native'
import type { SearchBarCommands, SearchBarProps } from 'react-native-screens'

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { launch, searches, type Nav } from '@farcooler/glacier-core/select/navigation'
import { nativeGlacier } from '../../src/glacier'
import { boardKit } from '../../src/screens/board-kit'
import { Board, type BoardWords } from '../../src/shared/Board'
import { boardScreen, useBoardTabs } from '../../src/wiring/screens/board'
import type { Wired } from '../../src/wiring/stack'
import { plain } from '../plain-words'

const ticket = (n: number, title: string, group: string): object => ({ id: `t${n}`, v: 1, key: `ov-${n}`, title, group, since: n, rank: n, workspace: 'w', glyph: 'todo', detail: group })
const open = [ticket(21, 'Plan the board', 'todo'), ticket(2170, 'Keep the invoice', 'todo')]
const closed = ticket(2167, 'Export an invoice', 'done')
const runner = new MemoryRunner()
runner.push({ kind: 'board', workspace: 'w' }, { group: { put: [{ id: 'todo', v: 1, title: 'Up next', tab: 'active', tabTitle: 'Active', order: 0 }] }, ticket: { put: open } } as Changes)
runner.push({ kind: 'search', workspace: 'w' }, { found: { put: [...open, closed] } } as Changes)
// Another workspace, whose one ticket has neither word but the second.
const other = { ...ticket(1, 'Draw the board', 'todo'), id: 'x1', workspace: 'x' }
runner.push({ kind: 'board', workspace: 'x' }, { group: { put: [{ id: 'todo', v: 1, title: 'Up next', tab: 'active', tabTitle: 'Active', order: 0 }] }, ticket: { put: [other] } } as Changes)
runner.push({ kind: 'search', workspace: 'x' }, { found: { put: [other] } } as Changes)
const glacier = nativeGlacier(runner)
const words: BoardWords = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', emptyTitle: {}, empty: {}, noMatchTitle: 'No matches', search: 'Search tickets', noMatch: 'No ticket has that.', columns: { key: 'Ticket', title: 'Title', now: 'Now', agent: 'Agent', since: 'Since' } }
const nothing = (): void => {}

const host = document.body.appendChild(document.createElement('div'))
const root = createRoot(host)
const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done))

const top = (selector: string): number => host.querySelector(selector)?.getBoundingClientRect().top ?? NaN

/// What the page says once its list and words have stopped changing.
async function said(query: string): Promise<Said> {
  flushSync(() => root.render(
    <GlacierContext.Provider value={glacier}>
      <View style={{ height: 600, width: 390 }}>
        <Board workspace="w" title="Board" words={words} kit={boardKit} tab={null} onTab={nothing} onOpen={nothing} age={() => '1d'} narrow query={query} />
      </View>
    </GlacierContext.Provider>,
  ))
  return { query, ...await settled() }
}
interface Said { query: string; rows: string[]; text: string; over: number }
async function settled(): Promise<Omit<Said, 'query'>> {
  let was = '', since = performance.now()
  while (performance.now() < since + 500) {
    await frame()
    if (host.innerHTML !== was) { was = host.innerHTML; since = performance.now() }
  }
  return {
    // Each ticket's words, in the order drawn: its key where it says one, its title and its age.
    rows: [...host.querySelectorAll('[role="button"]')].map(row => [...row.querySelectorAll('[dir="auto"]')].map(each => plain(each.textContent!)).join(' · ')),
    text: plain(host.textContent!),
    // The room between the list's top and its first row.
    over: top('[role="button"]') - top('[data-testid="board-list"]'),
  }
}

/// The system's field: what is in it, which it says to nobody, and what the header last gave it. `opens` is Android's, made
/// only once its bar's menu is: it drops what it was told before.
let holds = '', bar: SearchBarProps = {}, opens = true
function Field(props: SearchBarProps): null {
  bar = props
  useImperativeHandle(props.ref as Ref<SearchBarCommands>, () => ({
    setText: (text: string) => { if (opens) holds = text }, clearText: () => { if (opens) holds = '' },
    focus: nothing, blur: nothing, toggleCancelButton: nothing, cancelSearch: nothing,
  }))
  return null
}
const types = (text: string): void => { holds = text; flushSync(() => bar.onChangeText!({ nativeEvent: { text } } as Parameters<NonNullable<SearchBarProps['onChangeText']>>[0])) }

let nav: Nav = launch({ workspaces: ['w', 'x'], last: 'w', columns: 1 })
/// The header is drawn beside the page, from what the page last asked of it, as the navigator draws it.
function Page({ workspace }: { workspace: string }): ReactElement {
  const [header, setOptions] = useState<{ headerSearchBarOptions?: SearchBarProps }>({})
  const [navigation] = useState(() => ({ setOptions, isFocused: () => true, addListener: () => nothing, getState: nothing, getParent: nothing }) as unknown as NavigationProp<object>)
  const boardTabs = useBoardTabs({})
  const app = {
    loaded: { words: { screens: { board: 'Board' } }, boardWords: words }, workspace, frame: { columns: false }, spaces: { rows: [] }, boardTabs,
    place: { open: null, place: 'board', row: nothing, read: () => nav, note: (change: (s: Nav) => Nav) => { nav = change(nav) }, spot: () => null },
  } as unknown as Wired
  const screen = (boardScreen(app).props as { children(): ReactElement }).children()
  return <><NavigationContext.Provider value={navigation}>{screen}</NavigationContext.Provider>{header.headerSearchBarOptions && <Field {...header.headerSearchBarOptions} />}</>
}
const Gone = ({ then }: { then(): void }): null => { useEffect(then, [then]); return null }
async function shows(workspace: string): Promise<object> {
  flushSync(() => root.render(<GlacierContext.Provider value={glacier}><View style={{ height: 600, width: 390 }}><Page workspace={workspace} /></View></GlacierContext.Provider>))
  return now()
}
const now = async (): Promise<object> => { const { rows } = await settled(); return { holds, rows: rows.length, w: nav.spaces.w.typed.search ?? '', x: nav.spaces.x.typed.search ?? '' } }
/// The app is closed and opened: the page is made again, and its field with it.
async function closes(): Promise<void> {
  await new Promise<void>(done => root.render(<Gone then={done} />))
  holds = ''
}
async function switched(): Promise<Record<string, object>> {
  const all: Record<string, object> = {}
  await shows('w')
  types('invoice')
  all.typed = await now()
  all.other = await shows('x')
  types('board')
  all.typedThere = await now()
  all.back = await shows('w')
  all.again = await shows('x')
  await closes()
  all.opened = await shows('x')
  await closes()
  opens = false
  await shows('w')
  opens = true
  flushSync(() => bar.onOpen?.())
  all.android = await now()
  flushSync(() => bar.onCancelButtonPress!({} as never))
  holds = ''
  all.cancelled = await now()
  all.kept = await shows('x')
  return all
}

const tell = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
const run = async (): Promise<object[]> => {
  const all = []
  for (const query of JSON.parse(decodeURIComponent(document.title)) as string[]) all.push(await said(query))
  return all
}
void run().then(async all => tell('searched', { all: [...all, await switched()] }), e => tell('failed', { why: String(e) }))
