/// The app's own Board in a browser with a Mac's look or an iPhone's (ov-2305), for board-rows.test.mjs: how tall its rows
/// and heads are drawn. And as a table that fills the window, then beside a ticket, then again with the window to itself
/// (ov-2357): where each of its rows is, at the top of the list and half-way down it. So on iOS, where a phone's tabs are in
/// the list (`headScrolls`), and for what a search finds.

import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { View } from 'react-native'

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { nativeGlacier } from '../../src/glacier'
import { boardKit } from '../../src/screens/board-kit'
import { Board, type BoardKit, type BoardWords } from '../../src/shared/Board'

const LONG = 'Native app: keep the session key in the Keystore, and say which of the two was used when it signs'
const ticket = (n: number, title: string): object => ({ id: `t${n}`, v: 1, key: `ov-${n}`, title, group: 'todo', since: n, rank: n, workspace: 'w', glyph: 'todo', detail: 'To Do' })
const runner = new MemoryRunner()
runner.push({ kind: 'board', workspace: 'w' }, { group: { put: [{ id: 'todo', v: 1, title: 'Up next', tab: 'active', tabTitle: 'Active', order: 0 }] }, ticket: { put: [ticket(1, 'Relay regions'), ticket(2, LONG), ticket(3, 'Passkey refusals'), ticket(4, 'Plan the board')] } } as Changes)
const glacier = nativeGlacier(runner)
const words: BoardWords = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', emptyTitle: {}, empty: {}, noMatchTitle: 'No matches', search: 'Search tickets', noMatch: 'No ticket has that.', columns: { key: 'Ticket', title: 'Title', now: 'Now', agent: 'Agent', since: 'Since' } }
const nothing = (): void => {}

const host = document.body.appendChild(document.createElement('div'))
const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done))

/// Until nothing has changed for half a second.
async function still(): Promise<void> {
  let was = '', since = performance.now()
  while (performance.now() < since + 500) {
    await frame()
    const now = `${host.innerHTML} ${host.querySelector('[data-testid="board-list"]')?.scrollTop}`
    if (now !== was) { was = now; since = performance.now() }
  }
}

/// A board of sixty tickets, more than are drawn at once, and a second tab.
const sixty = Array.from({ length: 60 }, (_, i) => ({ ...ticket(100 + i, i % 3 ? 'Relay regions' : LONG), workspace: 'long', group: ['one', 'two', 'three'][Math.floor(i / 20)] }))
runner.push({ kind: 'board', workspace: 'long' }, { group: { put: [...['one', 'two', 'three'].map((id, order) => ({ id, v: 1, title: id, tab: 'active', tabTitle: 'Active', order })), { id: 'later', v: 1, title: 'Backlog', tab: 'backlog', tabTitle: 'Backlog', order: 3 }] }, ticket: { put: sixty } } as Changes)
runner.push({ kind: 'search', workspace: 'long' }, { found: { put: sixty } } as Changes)

async function asTable(kit: BoardKit, query: string): Promise<object> {
  const root = createRoot(host), list = (): HTMLElement => host.querySelector<HTMLElement>('[data-testid="board-list"]')!
  const show = async (width: number, chosen: string | null): Promise<object> => {
    flushSync(() => root.render(
      <GlacierContext.Provider value={glacier}>
        <View style={{ height: 600, width }}>
          <Board workspace="long" title="Board" words={words} kit={kit} query={query} tab={null} onTab={nothing} onOpen={nothing} age={() => '1d'} narrow chosen={chosen} table={{ width, beside: chosen !== null }} />
        </View>
      </GlacierContext.Provider>,
    ))
    await still()
    const at = (node: Element): number[] => { const { top, height } = node.getBoundingClientRect(); return [top, height].map(Math.round) }
    const names = host.querySelector('[data-testid="board-columns"]')!, { top, bottom } = list().getBoundingClientRect()
    return {
      // Those on show: how many more are made is the list's own affair.
      rows: Object.fromEntries([...host.querySelectorAll<HTMLElement>('[data-testid^="ticket:"]')].filter(row => { const own = row.getBoundingClientRect(); return own.bottom > top && own.top < bottom }).map(row => [row.dataset.testid, at(row)])),
      names: [names.textContent, ...at(names)], scrolled: Math.round(list().scrollTop), wide: Math.round(list().getBoundingClientRect().width),
      // From the names' foot to where the rows start: under 0, they are over the rows or away with them.
      over: Math.round(top - names.getBoundingClientRect().bottom),
    }
  }
  const said: Record<string, object> = {}
  for (const [where, to] of [['top', 0], ['half-way', 500]] as const) {
    await show(1100, null)
    list().scrollTop = to
    await still()
    said[where] = { table: await show(1100, null), beside: await show(400, 't110'), closed: await show(1100, null) }
  }
  root.unmount()
  return said
}

async function measure(): Promise<object> {
  const root = createRoot(host)
  flushSync(() => root.render(
    <GlacierContext.Provider value={glacier}>
      <View style={{ height: 600, width: 320 }}>
        <Board workspace="w" title="Board" words={words} kit={boardKit} tab={null} onTab={nothing} onOpen={nothing} age={() => '1d'} narrow />
      </View>
    </GlacierContext.Provider>,
  ))
  await still()
  const rows = [...host.querySelectorAll('[role="button"]')].map(row => row.getBoundingClientRect())
  const phone = {
    // From each row's top to the next's.
    apart: rows.slice(1).map((row, i) => Math.round(row.top - rows[i].top)),
    tall: rows.map(row => Math.round(row.height)),
  }
  root.unmount()
  const table: Record<string, object> = {}
  for (const [system, headScrolls] of [['android', false], ['ios', true]] as const) for (const query of ['', 'ov-1']) table[`${system}${query && ', searched'}`] = await asTable({ ...boardKit, headScrolls }, query)
  return { phone, table }
}

const tell = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
void measure().then(said => tell('measured', { said }), e => tell('failed', { why: String(e) }))
