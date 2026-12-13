/// Glacier's skeleton under the budget check (ov-1754): the Board and the
/// orchestrator's thread over an in-memory runner that pushes deltas, as the
/// data plan's runner will. budget-check.mjs drives `window.__budget`; the
/// same calls exist on today's client's page (budget-today.ts), so one
/// check measures both.

import { memo, useCallback, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'

import { Board, MemoryRunner, mountGlacier, Orchestrator, type ThreadWords } from '../../src/client/glacier/app'
import { VirtualList } from '../../src/client/glacier/components/list/VirtualList'
import { boardLines, groupOf, ticketOf } from '../../src/client/glacier/select/board'
import { useGlacier, useSelector, useTopic } from '../../src/client/glacier/select/hooks'
import type { Entity } from '../../src/client/glacier/protocol/messages'
import { budgetPage, type Fixture } from './budget-page'

/// The Board's words, as the core's `glacierBoardWords` says them.
const BOARD_WORDS = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', empty: {} }

/// The state model under test: Glacier's selectors (the default), or
/// `?variant=context`, the alternative of one subscription at the screen's
/// top that renders the screen and every drawn row on any change, as a
/// React context or a top-level useState holding the whole store would.
const variant = new URL(location.href).searchParams.get('variant') ?? 'selectors'

function ContextBoard(props: { workspace: string; tab: string; age(ms: number): string }): ReactNode {
  const { store, actions } = useGlacier()
  useTopic({ kind: 'board', workspace: props.workspace })
  const state = useSyncExternalStore(store.subscribe, store.read)
  const lines = useMemo(() => boardLines(state, props.tab, props.workspace), [state, props.tab, props.workspace])
  const list = `board:${props.tab}`
  const keyOf = useCallback((i: number) => lines[i], [lines])
  const row = (i: number, active: boolean) => {
    const line = lines[i]
    if (line.startsWith('head:')) return <div className="g-line g-head-line">{groupOf(line.slice(5))(state)?.title}</div>
    const ticket = state.server.ticket.byId.get(line.slice(7))!
    return (
      <div className="g-line" data-active={active} data-ticket={ticket.key}>
        <span className="g-key">{ticket.key}</span><span className="g-title">{ticket.title}</span><span className="g-age">{props.age(ticket.since)}</span>
      </div>
    )
  }
  return (
    <section className="g-screen"><div className="g-body">
      <VirtualList label="Tickets" idPrefix="g-board" count={lines.length} keyOf={keyOf} row={row} rowHeight={36}
        activeKey={state.ui.active[list] ?? null} onActive={key => actions.activate(list, key)} />
    </div></section>
  )
}

/// `?variant=all` and `?variant=cv`: the list alternatives. Every line in
/// the DOM, plain or with `content-visibility: auto` (the browser skips
/// rendering off-screen rows but keeps their nodes), with the same
/// selectors, so only the list differs.
function AllRowsBoard(props: { workspace: string; tab: string; age(ms: number): string; skip: boolean }): ReactNode {
  const { store } = useGlacier()
  useTopic({ kind: 'board', workspace: props.workspace })
  const state = useSyncExternalStore(store.subscribe, store.read)
  const lines = useMemo(() => boardLines(state, props.tab, props.workspace), [state.server.ticket, state.server.group, props.tab, props.workspace])
  const style = props.skip ? { contentVisibility: 'auto', containIntrinsicSize: 'auto 36px', height: 36 } as const : { height: 36 }
  return (
    <section className="g-screen"><div className="g-body"><div className="v-list" role="listbox" aria-label="Tickets" tabIndex={0}>
      {lines.map(line => line.startsWith('head:')
        ? <div key={line} className="v-row-all" style={style}><div className="g-line g-head-line">{groupOf(line.slice(5))(state)?.title}</div></div>
        : <AllRow key={line} id={line.slice(7)} style={style} age={props.age} />)}
    </div></div></section>
  )
}

const AllRow = memo(function AllRow(props: { id: string; style: object; age(ms: number): string }): ReactNode {
  const select = useCallback(ticketOf(props.id), [props.id])
  const ticket = useSelector(select)!
  return (
    <div className="v-row-all" style={props.style}>
      <div className="g-line" data-ticket={ticket.key}><span className="g-key">{ticket.key}</span><span className="g-title">{ticket.title}</span><span className="g-age">{props.age(ticket.since)}</span></div>
    </div>
  )
})

const fixture: Fixture = await (await fetch('/fixture.json')).json()
const workspace = 'w'
const terminal = 'seat'
const boardTopic = { kind: 'board', workspace } as const
const threadTopic = { kind: 'thread', terminal } as const

const runner = new MemoryRunner()
const tickets = new Map<string, Entity<'ticket'>>()
for (const ticket of fixture.tickets as Entity<'ticket'>[]) tickets.set(ticket.id, ticket)
runner.push(boardTopic, { group: { put: fixture.groups as Entity<'group'>[] }, ticket: { put: [...tickets.values()] } })
const rows = fixture.rows as Entity<'row'>[]
// The newest page comes with the thread; the rest is history, paged in.
runner.keepHistory(threadTopic, 'row', rows.slice(0, -200))
runner.push(threadTopic, { row: { put: rows.slice(-200) } })

// The orchestrator, as the Agents list names it: the pane reads its thread from there.
const agentsTopic = { kind: 'agents', workspace } as const
runner.push(agentsTopic, { agent: { put: [{ id: 'orch', v: 1, terminal, label: 'Orchestrator', glyph: 'run', rank: 0, orchestrator: true }] } })

const threadWords: ThreadWords = {
  thread: 'Conversation with the orchestrator', composer: 'Message the orchestrator', send: 'Send', stop: 'Stop', older: 'Earlier messages',
  reply: 'Reply…', openOnNeeds: 'Open on Needs you', openLanding: 'Open on Landings', notSent: 'Not sent.', noOrchestrator: '',
  firstRun: { intro: '', prompt: '', asks: [] },
}
const never = () => false
const nothing = () => {}
/// The orchestrator pane as the app draws it, with the frame's part (the Agents list's topic) beside it. Until `open` the
/// list isn't read, so the pane is there with its composer and no thread, as it is when the app starts.
function Pane(props: { open: boolean }): ReactNode {
  useTopic(props.open ? agentsTopic : null)
  return <section className="g-orch-host"><Orchestrator workspace={workspace} words={threadWords} label="Orchestrator" openOnNeeds={never} onOpenNeeds={nothing}
    onOpenLanding={nothing} onOpenAgent={nothing} age={() => ''} /></section>
}

const boardHost = document.getElementById('board')!
const threadHost = document.getElementById('thread')!
const age = (ms: number) => `${Math.max(0, Math.round((fixture.now - ms) / 86_400_000))}d`
/// A fixed amount of the main thread's work: `burn(ms)` costs about `ms` of
/// CPU time, not a wait on the clock, so a busy machine can't shrink it. The
/// rate is the fastest of many short samples, the ones nothing preempted.
let burn: ((ms: number) => void) | null = null
function burner(): (ms: number) => void {
  if (burn) return burn
  const sink = { x: 0 }
  const spin = (n: number) => { let x = sink.x; for (let i = 0; i < n; i++) x = (Math.imul(x, 31) + i) | 0; sink.x = x }
  const sample = 1_000_000
  spin(sample * 5)
  let fastest = Infinity
  for (let i = 0; i < 60; i++) {
    const start = performance.now()
    spin(sample)
    fastest = Math.min(fastest, performance.now() - start)
  }
  const perMs = sample / Math.max(fastest, 0.01)
  return (burn = ms => spin(Math.round(ms * perMs)))
}
const search = new URL(location.href).searchParams
/// `?slowThread=MS` (budget-check.mjs `--slow-thread`): the thread's first
/// render costs MS more of the main thread's CPU. The work runs in the
/// commit's own task, between the first rows reaching the DOM and their
/// first frame, as a slower render would.
const slowThread = Number(search.get('slowThread') ?? 0)
if (slowThread > 0) {
  const spend = burner()
  const slow = new MutationObserver(() => {
    if (!threadHost.querySelector('.g-thread-row')) return
    slow.disconnect()
    spend(slowThread)
  })
  slow.observe(threadHost, { childList: true, subtree: true })
}
/// `?slowBoard=FACTOR` (budget-check.mjs `--slow-board`, ov-1773): the
/// Board's first render takes FACTOR times as long. Its own render, from
/// show() to its first rows reaching the DOM, is timed, and (FACTOR - 1)
/// times that is burned in the same task before the first frame. The Perf
/// workflow must report it as a regression. A row is `[data-ticket]`, as
/// the harness's firstRow has it: ov-1834's rows dropped `.g-line`, and an
/// observer still waiting for it burned nothing, so `__slowBoardBurned` says
/// how much was burned and budget-check.mjs fails when it was nothing.
const slowBoard = Number(search.get('slowBoard') ?? 1)
let boardShownAt = 0
if (slowBoard > 1) {
  const spend = burner()
  const slow = new MutationObserver(() => {
    if (!boardHost.querySelector('[data-ticket]')) return
    slow.disconnect()
    const ms = (slowBoard - 1) * (performance.now() - boardShownAt)
    spend(ms)
    ;(window as unknown as { __slowBoardBurned: number }).__slowBoardBurned = ms
  })
  slow.observe(boardHost, { childList: true, subtree: true })
}
let tab = 'done'
let boardOn = false
let paneOn = false
let threadOn = false
// One root, as the app will have: both screens read the same store.
const glacier = mountGlacier(document.getElementById('root')!, runner, { linger: 60_000 })

function render(): void {
  flushSync(() => glacier.render(<>
    {boardOn && createPortal(variant === 'context'
      ? <ContextBoard workspace={workspace} tab={tab} age={age} />
      : variant === 'all' || variant === 'cv'
      ? <AllRowsBoard workspace={workspace} tab={tab} age={age} skip={variant === 'cv'} />
      : <Board workspace={workspace} title="Board" words={BOARD_WORDS} tab={tab} onTab={t => { tab = t; render() }} onOpen={() => {}} age={age} />, boardHost)}
    {paneOn && createPortal(<Pane open={threadOn} />, threadHost)}
  </>))
}

/// A new ticket at the top of the showing tab's first group, above every
/// row: the keyboard's row must stay on its ticket (budget-check.mjs).
;(window as unknown as { __insertTop(): void }).__insertTop = () => {
  const first = (fixture.groups as Entity<'group'>[]).filter(g => g.tab === tab).sort((a, b) => a.order - b.order)[0]
  const rank = Math.min(...[...tickets.values()].map(t => t.rank)) - 1
  const ticket: Entity<'ticket'> = { ...tickets.values().next().value!, id: 'inserted', key: 'ov-inserted', v: 1, group: first.id, rank }
  tickets.set(ticket.id, ticket)
  runner.push(boardTopic, { ticket: { put: [ticket] } })
}

let edits = 0
budgetPage({
  client: 'glacier',
  variant,
  board: {
    show: () => { boardShownAt = performance.now(); boardOn = true; render() },
    hide: () => { boardOn = false; render() },
    firstRow: '#board [data-ticket]',
    scroller: '#board .v-list',
    rows: () => document.querySelectorAll('#board .v-row, #board .v-row-all').length,
    lineCount: () => glacier.store.read().server.ticket.byId.size,
  },
  thread: {
    mountPane: () => { paneOn = true; render() },
    show: () => { paneOn = true; threadOn = true; render() },
    hide: () => { paneOn = false; threadOn = false; render() },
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
    const visible = [...document.querySelectorAll<HTMLElement>('#board [data-ticket]')].map(node => node.dataset.ticket)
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
