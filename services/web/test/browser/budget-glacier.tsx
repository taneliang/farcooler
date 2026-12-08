/// Glacier's skeleton under the budget check (ov-1754): the Board and the
/// orchestrator's thread over an in-memory runner that pushes deltas, as the
/// data plan's runner will. budget-check.mjs drives `window.__budget`; the
/// same calls exist on today's client's page (budget-today.ts), so one
/// check measures both.

import { createPortal, flushSync } from 'react-dom'

import { Board, MemoryRunner, mountGlacier, Thread } from '../../src/client/glacier/app'
import type { Entity } from '../../src/client/glacier/protocol/messages'
import { budgetPage, type Fixture } from './budget-page'

const fixture: Fixture = await (await fetch('/fixture.json')).json()
const workspace = 'w'
const terminal = 'seat'
const boardTopic = { kind: 'board', workspace } as const
const threadTopic = { kind: 'thread', terminal } as const

const runner = new MemoryRunner()
const tickets = new Map<string, Entity<'ticket'>>()
for (const ticket of fixture.tickets as Entity<'ticket'>[]) tickets.set(ticket.id, ticket)
runner.push(boardTopic, { ticket: { put: [...tickets.values()] } })
const rows = fixture.rows as Entity<'row'>[]
// The newest page comes with the thread; the rest is history, paged in.
runner.keepHistory(threadTopic, 'row', rows.slice(0, -200))
runner.push(threadTopic, { row: { put: rows.slice(-200) } })

const boardHost = document.getElementById('board')!
const threadHost = document.getElementById('thread')!
const age = (ms: number) => `${Math.max(0, Math.round((fixture.now - ms) / 86_400_000))}d`
let tab: 'active' | 'backlog' | 'done' = 'done'
let boardOn = false
let threadOn = false
// One root, as the app will have: both screens read the same store.
const glacier = mountGlacier(document.getElementById('root')!, runner, { linger: 60_000 })

function render(): void {
  flushSync(() => glacier.render(<>
    {boardOn && createPortal(<Board workspace={workspace} tab={tab} onTab={t => { tab = t; render() }} onOpen={() => {}} age={age} />, boardHost)}
    {threadOn && createPortal(<Thread terminal={terminal} label="Orchestrator" />, threadHost)}
  </>))
}

let edits = 0
budgetPage({
  client: 'glacier',
  board: {
    show: () => { boardOn = true; render() },
    hide: () => { boardOn = false; render() },
    firstRow: '.g-line[data-ticket]',
    scroller: '#board .v-list',
    rows: () => document.querySelectorAll('#board .v-row').length,
    lineCount: () => glacier.store.read().server.ticket.byId.size,
  },
  thread: {
    show: () => { threadOn = true; render() },
    hide: () => { threadOn = false; render() },
    firstRow: '.g-thread-row',
    scroller: '#thread .v-list',
    rows: () => document.querySelectorAll('#thread .v-row').length,
    loadAll: async () => {
      while (glacier.store.read().topics[`thread:${terminal}`]?.more) await glacier.sync.older(threadTopic)
      return glacier.store.read().server.row.byId.size
    },
  },
  /// Change `n` of the tickets the Done tab shows on screen first: one
  /// delta from the runner.
  edit(n: number) {
    edits++
    const visible = [...document.querySelectorAll<HTMLElement>('#board .g-line[data-ticket]')].map(node => node.dataset.ticket)
    const changed: Entity<'ticket'>[] = []
    for (const ticket of tickets.values()) {
      if (changed.length >= n) break
      if (n <= visible.length && !visible.includes(ticket.key)) continue
      const next = { ...ticket, v: ticket.v + 1, title: `${ticket.title.replace(/ · edit \d+$/, '')} · edit ${edits}` }
      tickets.set(ticket.id, next)
      changed.push(next)
    }
    runner.push(boardTopic, { ticket: { put: changed } })
  },
  /// A row arrives at the bottom of the thread.
  append() {
    const last = rows[rows.length - 1]
    const row: Entity<'row'> = { ...last, id: `new:${rows.length}`, ord: last.ord + 1, v: 1, text: 'A new line.' }
    rows.push(row)
    runner.push(threadTopic, { row: { put: [row] } })
  },
  bytes: () => runner.bytesIn,
})
