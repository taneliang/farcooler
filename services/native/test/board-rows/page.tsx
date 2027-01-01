/// The app's own Board in a browser with a Mac's look or an iPhone's (ov-2305), for board-rows.test.mjs: how tall its rows
/// and heads are drawn.

import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { View } from 'react-native'

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { nativeGlacier } from '../../src/glacier'
import { boardKit } from '../../src/screens/board-kit'
import { Board, type BoardWords } from '../../src/shared/Board'

const LONG = 'Native app: keep the session key in the Keystore, and say which of the two was used when it signs'
const ticket = (n: number, title: string): object => ({ id: `t${n}`, v: 1, key: `ov-${n}`, title, group: 'todo', since: n, rank: n, workspace: 'w', glyph: 'todo', detail: 'To Do' })
const runner = new MemoryRunner()
runner.push({ kind: 'board', workspace: 'w' }, { group: { put: [{ id: 'todo', v: 1, title: 'Up next', tab: 'active', tabTitle: 'Active', order: 0 }] }, ticket: { put: [ticket(1, 'Relay regions'), ticket(2, LONG), ticket(3, 'Passkey refusals'), ticket(4, 'Plan the board')] } } as Changes)
const glacier = nativeGlacier(runner)
const words: BoardWords = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', emptyTitle: {}, empty: {}, noMatchTitle: 'No matches', search: 'Search tickets', noMatch: 'No ticket has that.' }
const nothing = (): void => {}

const host = document.body.appendChild(document.createElement('div'))
const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done))

async function measure(): Promise<object> {
  flushSync(() => createRoot(host).render(
    <GlacierContext.Provider value={glacier}>
      <View style={{ height: 600, width: 320 }}>
        <Board workspace="w" title="Board" words={words} kit={boardKit} tab={null} onTab={nothing} onOpen={nothing} age={() => '1d'} narrow />
      </View>
    </GlacierContext.Provider>,
  ))
  let was = '', since = performance.now()
  while (performance.now() < since + 500) {
    await frame()
    if (host.innerHTML !== was) { was = host.innerHTML; since = performance.now() }
  }
  const rows = [...host.querySelectorAll('[role="button"]')].map(row => row.getBoundingClientRect())
  return {
    // From each row's top to the next's.
    apart: rows.slice(1).map((row, i) => Math.round(row.top - rows[i].top)),
    tall: rows.map(row => Math.round(row.height)),
  }
}

const tell = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
void measure().then(said => tell('measured', { said }), e => tell('failed', { why: String(e) }))
