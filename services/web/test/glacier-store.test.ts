// Glacier's store, sync layer, actions and push transport (ov-1754,
// ov-1762), with the in-memory runner. No DOM: the list's rendering is the budget check's
// (test/browser/budget-check.mjs).

import { describe, expect, it, vi } from 'vitest'

import type { Changes, Entity, Message } from '@farcooler/glacier-core/protocol/messages'
import { topicKey } from '@farcooler/glacier-core/protocol/messages'
import { indexOfKey } from '../src/client/glacier/components/list/active'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { diff, PushTransport, touches, type PushLink, type RunnerEvent } from '@farcooler/glacier-core/protocol/push'
import { boardLines, boardTabs, boardView, countsView, threadRows } from '@farcooler/glacier-core/select/board'
import { applyChanges, initialState, Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { Sync } from '@farcooler/glacier-core/sync/sync'

const need = (id: string): Entity<'need'> => ({
  id, v: 1, runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank: 0, key: 'ov-1', title: '?',
  about: 'Decision on', body: '?', since: 0, counted: true, glyph: 'ask', answers: [],
})
const ticket = (id: string, group = 'progress', v = 1, rank = 0): Entity<'ticket'> =>
  ({ id, v, key: `ov-${id}`, title: `Ticket ${id}`, group, since: 1000 + Number(id), rank })
/// Groups as the core sends them: titles, tabs and order are its words.
const group = (id: string, tab: string, order: number): Entity<'group'> =>
  ({ id, v: 1, title: `Group ${id}`, tab, tabTitle: `Tab ${tab}`, order })
const board = { kind: 'board', workspace: 'w' } as const
const settle = () => new Promise(resolve => setTimeout(resolve, 0))
/// Microtasks only, for a test whose timers are fake.
const micro = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe('applyChanges', () => {
  it('keeps every unchanged object, and the state itself when nothing changed', () => {
    const a = applyChanges(initialState().server, { ticket: { put: [ticket('1'), ticket('2')] } })
    const b = applyChanges(a, { ticket: { put: [{ ...ticket('2', 'done', 2) }] } })
    expect(b.ticket.byId.get('1')).toBe(a.ticket.byId.get('1'))
    expect(b.ticket.byId.get('2')!.group).toBe('done')
    expect(b.row).toBe(a.row)
    expect(applyChanges(b, { ticket: { put: [ticket('1')] } })).toBe(b)
  })

  it('takes what was said last, whichever way its version went', () => {
    const a = applyChanges(initialState().server, { ticket: { put: [ticket('1', 'done', 5)] } })
    expect(applyChanges(a, { ticket: { put: [ticket('1', 'next', 4)] } }).ticket.byId.get('1')!.group).toBe('next')
  })
})

describe('Store', () => {
  it('tells subscribers once per batch, and not at all for nothing', () => {
    const store = new Store()
    const heard = vi.fn()
    store.subscribe(heard)
    store.batch(() => {
      store.apply({ ticket: { put: [ticket('1')] } })
      store.apply({ ticket: { put: [ticket('2')] } })
    })
    expect(heard).toHaveBeenCalledTimes(1)
    store.apply({ ticket: { put: [ticket('1')] } })
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('a snapshot drops what its topic no longer has, but not what another topic holds', () => {
    const store = new Store()
    store.replace('board:w', { ticket: { put: [ticket('1'), ticket('2')] } })
    store.replace('needs', { ticket: { put: [ticket('2')] } })
    store.replace('board:w', { ticket: { put: [ticket('1')] } })
    expect([...store.read().server.ticket.byId.keys()].sort()).toEqual(['1', '2'])
    store.release('needs')
    expect([...store.read().server.ticket.byId.keys()]).toEqual(['1'])
  })

  it('an entity a topic lets go is as the other that holds it last said', () => {
    const store = new Store()
    const title = () => store.read().server.ticket.byId.get('1')?.title
    const said = (v: number, title: string) => ({ ticket: { put: [{ ...ticket('1', 'next', v), title }] } })
    store.replace('board:b', said(1, 'b'))
    store.replace('board:a', said(2, 'a'))
    expect(title()).toBe('a')
    store.release('board:a')
    expect(title()).toBe('b')
    store.apply(said(2, 'a'), 'board:a')
    store.replace('board:a', { ticket: { put: [] } })
    expect(title()).toBe('b')
    // A board's first tab speaks for its others: what it drops, they don't hold.
    store.replace('board:b:done', said(1, 'b'))
    store.apply({ ticket: { drop: ['1'] } }, 'board:b')
    expect(title()).toBeUndefined()
    // Nor does a page asked before the drop bring it back, now or later.
    store.page('board:b:done', said(1, 'b'), new Set(['ticket:1']))
    store.apply(said(2, 'a'), 'board:a')
    store.apply({ ticket: { drop: ['1'] } }, 'board:a')
    expect(title()).toBeUndefined()
  })

  it('a page of history only adds: what is held was said later', () => {
    const store = new Store()
    store.apply({ ticket: { put: [ticket('1', 'done', 2)] } })
    store.page('board:w', { ticket: { put: [ticket('1', 'next', 1), ticket('2', 'next', 1)] } })
    expect([...store.read().server.ticket.byId.values()].map(t => t.group)).toEqual(['done', 'next'])
  })

  it('an optimistic layer shows at once, survives a server patch under it, and rolls back', () => {
    const store = new Store()
    store.apply({ ticket: { put: [ticket('1', 'needs')] } })
    const token = store.optimistic({ ticket: { put: [{ ...ticket('1', 'progress') }] } })
    expect(store.read().server.ticket.byId.get('1')!.group).toBe('progress')
    store.apply({ ticket: { put: [{ ...ticket('1', 'needs', 2), title: 'Renamed' }] } })
    expect(store.read().server.ticket.byId.get('1')!.group).toBe('progress')
    store.rollback(token, { action: 'retry', error: 'refused' })
    expect(store.read().server.ticket.byId.get('1')).toMatchObject({ group: 'needs', title: 'Renamed' })
    expect(store.read().ui.refused).toEqual([{ action: 'retry', error: 'refused' }])
    expect(store.pending).toBe(0)
  })
})

describe('selectors', () => {
  it('lays out the Board in the groups, order and tabs the core sends', () => {
    const store = new Store()
    store.apply({
      group: { put: [group('next', 'active', 2), group('done', 'done', 4), group('needs', 'active', 0), group('backlog', 'backlog', 3), group('progress', 'active', 1)] },
      ticket: { put: [ticket('1', 'next', 1, 2), ticket('2', 'needs'), ticket('3', 'progress'), ticket('4', 'next', 1, 1), ticket('5', 'done'), ticket('6', 'gone')] },
    })
    expect(boardTabs(store.read())).toEqual([{ id: 'active', title: 'Tab active' }, { id: 'backlog', title: 'Tab backlog' }, { id: 'done', title: 'Tab done' }])
    expect(boardLines(store.read(), 'active', 'w')).toEqual(['head:needs', 'ticket:2', 'head:progress', 'ticket:3', 'head:next', 'ticket:4', 'ticket:1'])
    expect(boardLines(store.read(), 'done', 'w')).toEqual(['head:done', 'ticket:5'])
    expect(boardLines(store.read(), 'backlog', 'w')).toEqual([])
  })

  it('orders a thread by ord', () => {
    const store = new Store()
    const row = (id: string, ord: number, thread = 't'): Entity<'row'> => ({ id, v: 1, thread, ord, kind: 'prose', text: id })
    store.apply({ row: { put: [row('b', 2), row('a', 1), row('x', 0, 'other')] } })
    expect(threadRows(store.read(), 't')).toEqual(['a', 'b'])
  })
})

describe('the Board selectors', () => {
  it('work their lines and counts out again only when a ticket or group changes (ov-1824)', () => {
    const store = new Store()
    store.apply({ group: { put: [{ id: 'next', v: 1, title: 'Up next', tab: 'active', tabTitle: 'Board', order: 0 }] }, ticket: { put: [ticket('1', 'next', 1)] } })
    const lines = boardView('active', 'w')
    const counts = countsView('active', 'w')
    const [first, counted] = [lines(store.read()), counts(store.read())]
    store.apply({ row: { put: [{ id: 'r', v: 1, thread: 't', ord: 1, kind: 'prose', text: 'x' }] } })
    expect(lines(store.read())).toBe(first)
    expect(counts(store.read())).toBe(counted)
    store.apply({ ticket: { put: [ticket('2', 'next', 1)] } })
    expect(lines(store.read())).toEqual(['head:next', 'ticket:1', 'ticket:2'])
    expect(counts(store.read())).toEqual({ next: 2 })
  })
})

describe('Sync', () => {
  it('opens a topic once for two readers, applies deltas, and closes after the last', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const runner = new MemoryRunner()
      runner.push(board, { ticket: { put: [ticket('1')] } })
      const store = new Store()
      const sync = new Sync(store, runner, { linger: 1000 })
      const one = sync.want(board)
      const two = sync.want(board)
      await micro()
      expect(runner.opens).toBe(1)
      expect(store.read().topics['board:w']).toMatchObject({ status: 'live', cursor: '1' })
      runner.push(board, { ticket: { put: [ticket('2')] } })
      await micro()
      expect(store.read().server.ticket.byId.size).toBe(2)
      one()
      two()
      vi.advanceTimersByTime(999)
      expect(store.read().server.ticket.byId.size).toBe(2)
      vi.advanceTimersByTime(1)
      expect(store.read().server.ticket.byId.size).toBe(0)
      expect(store.read().topics['board:w']).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-reads on a gap and on a reset', async () => {
    const runner = new MemoryRunner()
    runner.push(board, { ticket: { put: [ticket('1')] } })
    const store = new Store()
    const sync = new Sync(store, runner)
    sync.want(board)
    await settle()
    expect(runner.opens).toBe(1)
    // A delta from a cursor we don't hold: something was lost.
    const deliver = (runner as unknown as { topics: Map<string, { listeners: Set<(m: Message) => void> }> })
      .topics.get('board:w')!.listeners
    for (const listener of deliver) listener({ type: 'delta', topic: 'board:w', from: '7', cursor: '8', changes: {} })
    await settle()
    expect(runner.opens).toBe(2)
    runner.reset(board)
    await settle()
    expect(runner.opens).toBe(3)
    expect(store.read().topics['board:w'].status).toBe('live')
    sync.dispose()
  })

  it('pages history in, once per page however often it is asked', async () => {
    const runner = new MemoryRunner()
    const thread = { kind: 'thread', terminal: 't' } as const
    const row = (i: number): Entity<'row'> => ({ id: `r${i}`, v: 1, thread: 't', ord: i, kind: 'prose', text: '' })
    runner.keepHistory(thread, 'row', Array.from({ length: 300 }, (_, i) => row(i)))
    runner.push(thread, { row: { put: [row(300)] } })
    const store = new Store()
    const sync = new Sync(store, runner)
    sync.want(thread)
    await settle()
    expect(store.read().topics['thread:t'].more).toBe('300')
    await Promise.all([sync.older(thread), sync.older(thread)])
    expect(threadRows(store.read(), 't').length).toBe(201)
    await sync.older(thread)
    expect(threadRows(store.read(), 't').length).toBe(301)
    expect(store.read().topics['thread:t'].more).toBeNull()
    sync.dispose()
  })
})

describe('Actions', () => {
  it('answer takes the item off at once and settles with the runner', async () => {
    const runner = new MemoryRunner()
    const store = new Store()
    store.apply({ need: { put: [need('n')] } })
    const actions = new Actions(store, runner)
    let answer!: () => void
    runner.onWrite = () => new Promise(resolve => { answer = () => resolve({ type: 'delta', topic: 'needs', from: '', cursor: '', changes: { need: { drop: ['n'] } } }) })
    const press = { how: 'ask', terminal: 't', ask: 'a', option: 'yes' } as const
    const done = actions.answer('n', press)
    expect(store.read().server.need.byId.size).toBe(0)
    answer()
    expect(await done).toBe(true)
    expect(store.pending).toBe(0)
    // Taken: it stays gone with no read of the list.
    expect(store.read().server.need.byId.size).toBe(0)
    expect(runner.writes).toEqual([{ action: 'answer', need: 'n', runner: '', press }])
  })

  it('a refused answer puts the item back', async () => {
    const runner = new MemoryRunner()
    const store = new Store()
    store.apply({ need: { put: [need('n')] } })
    const actions = new Actions(store, runner)
    runner.onWrite = async () => { throw new Error('ask_gone') }
    expect(await actions.answer('n', { how: 'decide', task: 't', body: 'yes' })).toBe(false)
    expect(store.read().server.need.byId.has('n')).toBe(true)
    expect(store.read().ui.refused).toEqual([{ action: 'answer', error: 'ask_gone', need: 'n' }])
  })

  it('a refused write rolls back and says why', async () => {
    const runner = new MemoryRunner()
    const store = new Store()
    store.apply({ ticket: { put: [ticket('1', 'needs')] } })
    runner.onWrite = async () => { throw new Error('the gate is busy') }
    expect(await new Actions(store, runner).retry('1')).toBe(false)
    expect(store.read().server.ticket.byId.get('1')).not.toHaveProperty('pending')
    expect(store.read().ui.refused).toEqual([{ action: 'retry', error: 'the gate is busy' }])
  })
})

describe('The keyboard row', () => {
  // The list maps the stored key to an index each render, starting from
  // where it was (VirtualList does exactly this with indexOfKey).
  const at = (lines: readonly string[], key: string | null, hint: number) => indexOfKey(key, lines.length, i => lines[i], hint)

  it('stays on its ticket when a ticket moves into a group above it, or is added or dropped there', () => {
    const store = new Store()
    store.apply({
      group: { put: [group('needs', 'active', 0), group('progress', 'active', 1)] },
      ticket: { put: [ticket('1', 'needs'), ticket('2', 'progress', 1, 0), ticket('3', 'progress', 1, 1)] },
    })
    const actions = new Actions(store, new MemoryRunner())
    let lines = boardLines(store.read(), 'active', 'w')
    actions.activate('board:active', lines[4])
    expect(store.read().ui.active['board:active']).toBe('ticket:3')
    let was = at(lines, 'ticket:3', -1)
    expect(was).toBe(4)

    // Ticket 2 moves up into Needs you: rows shift, the key doesn't.
    store.apply({ ticket: { put: [ticket('2', 'needs', 2, 1)] } })
    lines = boardLines(store.read(), 'active', 'w')
    was = at(lines, store.read().ui.active['board:active'], was)
    expect(lines[was]).toBe('ticket:3')

    // A new ticket lands above it, then one above it is dropped.
    store.apply({ ticket: { put: [ticket('4', 'needs', 1, -1)] } })
    lines = boardLines(store.read(), 'active', 'w')
    was = at(lines, store.read().ui.active['board:active'], was)
    expect(lines[was]).toBe('ticket:3')
    store.apply({ ticket: { drop: ['1', '4'] } })
    lines = boardLines(store.read(), 'active', 'w')
    was = at(lines, store.read().ui.active['board:active'], was)
    expect(lines[was]).toBe('ticket:3')
  })

  it('stays on its row when history is paged in above it', async () => {
    const runner = new MemoryRunner()
    const thread = { kind: 'thread', terminal: 't' } as const
    const row = (i: number): Entity<'row'> => ({ id: `r${i}`, v: 1, thread: 't', ord: i, kind: 'prose', text: '' })
    runner.keepHistory(thread, 'row', Array.from({ length: 300 }, (_, i) => row(i)))
    runner.push(thread, { row: { put: [row(300), row(301), row(302)] } })
    const store = new Store()
    const sync = new Sync(store, runner)
    sync.want(thread)
    await settle()
    let ids = threadRows(store.read(), 't')
    new Actions(store, runner).activate('thread:t', ids[1])
    let was = at(ids, 'r301', -1)
    expect(was).toBe(1)
    await sync.older(thread)
    ids = threadRows(store.read(), 't')
    expect(ids.length).toBe(203)
    was = at(ids, store.read().ui.active['thread:t'], was)
    expect(was).toBe(201)
    expect(ids[was]).toBe('r301')
    sync.dispose()
  })

  it('falls back to the nearest row when its row is gone, and to none in an empty list', () => {
    const lines = ['a', 'b', 'c']
    expect(at(lines, 'gone', 1)).toBe(1)
    expect(at(lines, 'gone', 7)).toBe(2)
    expect(at(lines, 'gone', -1)).toBe(-1)
    expect(at([], 'a', 0)).toBe(-1)
    expect(at(lines, null, 1)).toBe(-1)
  })
})

/// A runner as the push transport sees one: what each topic holds, what was
/// read and followed, and a way to say an event.
function fakeLink(tickets: () => Entity<'ticket'>[] = () => [ticket('1')]) {
  const reads: string[] = []
  const follows: { after: string; answer: (next: { changes: Changes; after: string } | null) => void }[] = []
  let listener: (json: string) => void = () => {}
  const state = { fail: 0, gate: null as Promise<void> | null }
  const link: PushLink = {
    subscribe: to => (listener = to),
    read: async topic => {
      reads.push(topicKey(topic))
      const now = tickets()
      await state.gate
      if (state.fail-- > 0) throw new Error('refused')
      if (topic.kind === 'thread') return { changes: {}, after: '0' }
      return { changes: topic.kind === 'board' ? { ticket: { put: now } } : {} }
    },
    follow: (_topic, after) => new Promise(answer => follows.push({ after, answer })),
    older: async () => ({ changes: {}, more: null }),
    write: async () => {},
  }
  return { link, reads, follows, state, say: (event: RunnerEvent) => listener(JSON.stringify(event)) }
}

function pushing() {
  const waiting: (() => void)[] = []
  const transport = new PushTransport({ after: run => (waiting.push(run), () => void waiting.splice(waiting.indexOf(run), 1)) })
  return { transport, waiting }
}

const needs = { kind: 'needs' } as const
const thread = { kind: 'thread', terminal: 't' } as const

describe('PushTransport', () => {
  it('reads a topic again only on its own event, and says only what changed', async () => {
    let now = [ticket('1'), ticket('2')]
    const runner = fakeLink(() => now)
    const { transport } = pushing()
    transport.connect(runner.link)
    const heard: Message[] = []
    transport.open(board, null, message => heard.push(message))
    transport.open(needs, null, () => {})
    await settle()
    expect(runner.reads).toEqual(['board:w', 'needs'])
    runner.reads.length = 0
    for (const kind of ['terminal_changed', 'fleet_changed', 'worktree_changed', 'plan_changed']) runner.say({ kind })
    runner.say({ kind: 'task_changed', workspace: 'another' })
    await settle()
    expect(runner.reads).toEqual([])
    runner.say({ kind: 'needs_you_changed' })
    await settle()
    expect(runner.reads).toEqual(['needs'])
    runner.reads.length = 0
    now = [ticket('1'), ticket('2', 'done', 2)]
    runner.say({ kind: 'task_changed', workspace: 'w' })
    await settle()
    expect(runner.reads).toEqual(['board:w'])
    expect(heard.map(m => m.type)).toEqual(['snapshot', 'delta'])
    expect(heard[1]).toMatchObject({ from: '0', cursor: '1', changes: { ticket: { put: [{ id: '2', group: 'done' }] } } })
  })

  it('a task moved away, or one from a runner without boards, touches the board', () => {
    expect(touches(board, { kind: 'task_changed', workspace: 'another', fromWorkspace: 'w' })).toBe(true)
    expect(touches(board, { kind: 'task_changed', workspace: null })).toBe(true)
    expect(touches(thread, { kind: 'terminal_changed', terminal: 't' })).toBe(false)
  })

  it('reads once more for an event that arrived during a read', async () => {
    const runner = fakeLink()
    const { transport } = pushing()
    transport.connect(runner.link)
    let release = () => {}
    runner.state.gate = new Promise(resolve => (release = resolve))
    transport.open(board, null, () => {})
    runner.say({ kind: 'task_changed', workspace: 'w' })
    runner.say({ kind: 'task_changed', workspace: 'w' })
    expect(runner.reads).toHaveLength(1)
    release()
    await settle()
    expect(runner.reads).toHaveLength(2)
  })

  it('follows a thread, from where its read left off', async () => {
    const runner = fakeLink()
    const { transport } = pushing()
    transport.connect(runner.link)
    const heard: Message[] = []
    const close = transport.open(thread, null, message => heard.push(message))
    await settle()
    expect(runner.follows.map(f => f.after)).toEqual(['0'])
    runner.follows[0].answer({ changes: {}, after: '0' })
    await settle()
    runner.follows[1].answer({ changes: { row: { put: [{ id: 'r', v: 1, thread: 't', ord: 1, kind: 'prose', text: 'hi' }] } }, after: '1' })
    await settle()
    expect(heard.map(m => m.type)).toEqual(['snapshot', 'delta'])
    expect(runner.follows.map(f => f.after)).toEqual(['0', '0', '1'])
    runner.follows[2].answer(null)
    await settle()
    expect(runner.reads).toEqual(['thread:t', 'thread:t'])
    close()
    runner.follows.at(-1)!.answer({ changes: {}, after: '2' })
    await settle()
    expect(runner.follows).toHaveLength(4)
  })

  it('resets every open topic when events were missed, and when a new connection replaces a lost one', async () => {
    const first = fakeLink()
    const { transport } = pushing()
    const store = new Store()
    const sync = new Sync(store, transport)
    // Opened before there is a connection: read once there is one.
    sync.want(board)
    sync.want(needs)
    transport.connect(first.link)
    await settle()
    expect(first.reads).toEqual(['board:w', 'needs'])
    first.reads.length = 0
    first.say({ kind: 'events_missed' })
    await settle()
    expect(first.reads.sort()).toEqual(['board:w', 'needs'])
    first.reads.length = 0
    first.say({ kind: 'lost' })
    await expect(transport.write({ action: 'answer', need: 'n', runner: '', press: { how: 'decide', task: 't', body: 'b' } })).rejects.toThrow('closed')
    const second = fakeLink(() => [ticket('3')])
    transport.connect(second.link)
    await settle()
    expect(second.reads.sort()).toEqual(['board:w', 'needs'])
    expect([...store.read().server.ticket.byId.keys()]).toEqual(['3'])
    // The replaced connection has nothing left to say.
    first.say({ kind: 'needs_you_changed' })
    await settle()
    expect(first.reads).toEqual([])
    expect(store.read().topics['board:w']?.status).toBe('live')
    sync.dispose()
  })

  it('tries a failed read again, and not once the topic is closed', async () => {
    const runner = fakeLink()
    const { transport, waiting } = pushing()
    transport.connect(runner.link)
    runner.state.fail = 1
    const heard: Message[] = []
    const close = transport.open(board, null, message => heard.push(message))
    await settle()
    expect(heard).toEqual([])
    expect(waiting).toHaveLength(1)
    waiting.shift()!()
    await settle()
    expect(heard.map(m => m.type)).toEqual(['snapshot'])
    runner.state.fail = 1
    runner.say({ kind: 'task_changed', workspace: 'w' })
    await settle()
    expect(waiting).toHaveLength(1)
    close()
    expect(waiting).toHaveLength(0)
  })

  it('waits longer each time a follow keeps failing, though its reads succeed', async () => {
    const runner = fakeLink()
    runner.link.follow = async () => { throw new Error('refused') }
    const waits: number[] = []
    let run = () => {}
    const transport = new PushTransport({ after: (again, ms) => (waits.push(ms), (run = again), () => {}) })
    transport.connect(runner.link)
    transport.open(thread, null, () => {})
    for (let i = 0; i < 3; i++) {
      await settle()
      run()
    }
    expect(waits).toEqual([1000, 2000, 4000])
  })

  it('diff says what was added, changed and removed, or nothing', () => {
    const map = (...ts: Entity<'ticket'>[]) => new Map([['ticket' as const, new Map(ts.map(t => [t.id, t]))]])
    expect(diff(map(ticket('1')), map(ticket('1')))).toBeNull()
    expect(diff(map(ticket('1'), ticket('2')), map(ticket('1', 'done', 2), ticket('3')))).toEqual({
      ticket: { put: [ticket('1', 'done', 2), ticket('3')], drop: ['2'] },
    })
  })
})
