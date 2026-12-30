/// The app's own Board in a browser with words in its search field (ov-2208), for board-search.test.mjs: the field is the
/// system's, so what it says is given to the screen here. The Board holds two tickets; the search reads those and a closed one.

import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { View } from 'react-native'

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { nativeGlacier } from '../../src/glacier'
import { boardKit } from '../../src/screens/board-kit'
import { Board, type BoardWords } from '../../src/shared/Board'
import { plain } from '../plain-words'

const ticket = (n: number, title: string, group: string): object => ({ id: `t${n}`, v: 1, key: `ov-${n}`, title, group, since: n, rank: n, workspace: 'w', glyph: 'todo', detail: group })
const open = [ticket(21, 'Plan the board', 'todo'), ticket(2170, 'Keep the invoice', 'todo')]
const closed = ticket(2167, 'Export an invoice', 'done')
const runner = new MemoryRunner()
runner.push({ kind: 'board', workspace: 'w' }, { group: { put: [{ id: 'todo', v: 1, title: 'Up next', tab: 'active', tabTitle: 'Active', order: 0 }] }, ticket: { put: open } } as Changes)
runner.push({ kind: 'search', workspace: 'w' }, { found: { put: [...open, closed] } } as Changes)
const glacier = nativeGlacier(runner)
const words: BoardWords = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', empty: {}, search: 'Search tickets', noMatch: 'No ticket has that.' }
const nothing = (): void => {}

const host = document.body.appendChild(document.createElement('div'))
const root = createRoot(host)
const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done))

const top = (selector: string): number => host.querySelector(selector)?.getBoundingClientRect().top ?? NaN

/// What the page says once its list and words have stopped changing.
async function said(query: string): Promise<object> {
  flushSync(() => root.render(
    <GlacierContext.Provider value={glacier}>
      <View style={{ height: 600, width: 390 }}>
        <Board workspace="w" title="Board" words={words} kit={boardKit} tab={null} onTab={nothing} onOpen={nothing} age={() => '1d'} narrow query={query} />
      </View>
    </GlacierContext.Provider>,
  ))
  let was = '', since = performance.now()
  while (performance.now() < since + 500) {
    await frame()
    if (host.innerHTML !== was) { was = host.innerHTML; since = performance.now() }
  }
  return {
    query,
    // Each ticket's words, in the order drawn: its key where it says one, its title and its age.
    rows: [...host.querySelectorAll('[role="button"]')].map(row => [...row.querySelectorAll('[dir="auto"]')].map(each => plain(each.textContent!)).join(' · ')),
    text: plain(host.textContent!),
    // The room between the list's top and its first row.
    over: top('[role="button"]') - top('[data-testid="board-list"]'),
  }
}

const tell = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
const run = async (): Promise<object[]> => {
  const all = []
  for (const query of JSON.parse(decodeURIComponent(document.title)) as string[]) all.push(await said(query))
  return all
}
void run().then(all => tell('searched', { all }), e => tell('failed', { why: String(e) }))
