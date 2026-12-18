// The Board's reads (ov-1756): the first tab is read once and then only
// `since` its revision when an event says the board moved, so one ticket
// changing sends the store that ticket alone; the other tabs read a page at a
// time and never again on an event; nothing reads on a clock.

import { afterEach, describe, expect, it, vi } from 'vitest'

import { PushTransport, type Delay } from '@farcooler/glacier-core/protocol/push'
import type { Message } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { Store } from '@farcooler/glacier-core/store/store'
import { Sync } from '@farcooler/glacier-core/sync/sync'
import { runnerLink, type LinkedRunner } from '../src/client/glacier-link'
import { Clock } from '@farcooler/glacier-core/sync/clock'
import { startOfDay } from '../src/client/glacier-board-link'
import { boardLines, groupCounts } from '@farcooler/glacier-core/select/board'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const delay: Delay = { after: () => () => {} }

interface Row { id: string; key: string; title: string; status: string; since: number; rank: number; agent: string }
const row = (id: string, status: string, title = id): Row => ({ id, key: `ov-${id}`, title, status, since: 1, rank: 0, agent: '' })

const READS = {
  first: [{ status: 'todo' }, { status: 'done', pageSize: 2 }],
  tabs: { done: [{ status: 'done', pageSize: 2 }, { status: 'cancelled', pageSize: 2 }] },
}

/// A runner's board as `boardSummary` answers it, and what it was asked.
function board(revisions = true) {
  const rows = new Map<string, Row>()
  let revision = 10
  let changed: string[] = []
  let removed: string[] = []
  let restarted = false
  const asked: Record<string, unknown>[] = []
  let hear: ((json: string) => void) | undefined
  const runner: LinkedRunner = {
    subscribe: listener => { hear = listener },
    terminals: async () => '[]',
    needsYou: async () => '{"items":[]}',
    boardSummary: async (_workspace, text) => {
      const read = JSON.parse(text) as { status?: string; since?: number; pageSize?: number; pageAfter?: string }
      asked.push(read)
      const rev = revisions ? revision : null
      if (read.since !== undefined) {
        if (restarted) return JSON.stringify({ summaries: [], revision: rev, next: null, removed: [], readAgain: true })
        const out = { summaries: changed.map(id => rows.get(id)).filter(Boolean), revision: rev, next: null, removed, readAgain: false }
        changed = []
        removed = []
        return JSON.stringify(out)
      }
      const all = [...rows.values()].filter(r => r.status === read.status)
      // As the daemon does: a cursor no longer in the column is refused.
      if (read.pageAfter && !all.some(r => r.id === read.pageAfter)) throw new Error('invalid argument: page_after')
      const start = read.pageAfter ? all.findIndex(r => r.id === read.pageAfter) + 1 : 0
      const end = read.pageSize ? start + read.pageSize : all.length
      const page = all.slice(start, end)
      const next = end < all.length ? page[page.length - 1].id : null
      return JSON.stringify({ summaries: page, revision: rev, next, removed: [], readAgain: false })
    },
  }
  const project = {
    agents: () => '{"changes":{}}',
    needs: () => '{"changes":{}}',
    reads: () => JSON.stringify(READS),
    // As the core does: each ticket's `v` is a hash of what it says.
    board: (text: string) => {
      const { summaries, drop } = JSON.parse(text) as { summaries: Row[]; drop: string[] }
      const put = summaries.map(r => ({ id: r.id, v: JSON.stringify(r).length * 1000 + r.title.charCodeAt(r.title.length - 1), key: r.key, title: r.title, group: r.status, since: r.since, rank: r.rank }))
      return JSON.stringify({ changes: { group: { put: [{ id: 'todo', v: 1, title: 'Up next', tab: 'active', tabTitle: 'Active', order: 0 }] }, ticket: { put, ...(drop.length ? { drop } : {}) } } })
    },
  }
  return {
    runner, project, rows, asked,
    change(next: Row) { rows.set(next.id, next); changed.push(next.id); revision++ },
    remove(id: string) { rows.delete(id); removed.push(id); revision++ },
    /// The runner restarted: no revision it issued before means anything now.
    forget() { restarted = true },
    say: (event: object) => hear?.(JSON.stringify(event)),
  }
}

function open(b: ReturnType<typeof board>, topic: Parameters<PushTransport['open']>[0] = { kind: 'board', workspace: 'w' }) {
  const transport = new PushTransport(delay)
  transport.connect(runnerLink(b.runner, b.project))
  const got: Message[] = []
  transport.open(topic, null, message => got.push(message))
  return { transport, got }
}

describe('the Board link', () => {
  it('reads the first tab once, then only what changed since its revision', async () => {
    const b = board()
    for (const r of [row('a', 'todo'), row('b', 'todo'), row('c', 'done')]) b.rows.set(r.id, r)
    const { got } = open(b)
    await settle()
    expect(got.map(m => m.type)).toEqual(['snapshot'])
    expect(b.asked).toEqual(READS.first)
    if (got[0].type === 'snapshot') expect(got[0].changes.ticket?.put?.map(t => t.id).sort()).toEqual(['a', 'b', 'c'])

    // An event on another board, or of another kind, reads nothing.
    b.say({ kind: 'task_changed', workspace: 'elsewhere' })
    b.say({ kind: 'plan_changed' })
    await settle()
    expect(b.asked.length).toBe(2)

    b.change(row('a', 'todo', 'Renamed'))
    b.say({ kind: 'task_changed', workspace: 'w' })
    await settle()
    expect(b.asked.slice(2)).toEqual([{ since: 10 }])
    const delta = got[1]
    expect(delta.type).toBe('delta')
    // One ticket of three reached the store: the one that changed.
    if (delta.type === 'delta') expect(delta.changes.ticket).toEqual({ put: [expect.objectContaining({ id: 'a', title: 'Renamed' })] })

    b.remove('b')
    b.say({ kind: 'task_changed', workspace: 'w' })
    await settle()
    expect(b.asked.slice(3)).toEqual([{ since: 11 }])
    if (got[2].type === 'delta') expect(got[2].changes.ticket).toEqual({ drop: ['b'] })
  })

  it('reads the board whole again only when the runner says to', async () => {
    const b = board()
    b.rows.set('a', row('a', 'todo'))
    const { got } = open(b)
    await settle()
    b.forget()
    b.rows.set('z', row('z', 'todo'))
    b.say({ kind: 'task_changed', workspace: 'w' })
    await settle()
    expect(b.asked.slice(2)).toEqual([{ since: 10 }, ...READS.first])
    if (got[1].type === 'delta') expect(got[1].changes.ticket?.put?.map(t => t.id)).toEqual(['z'])
  })

  it('reads a runner without revisions whole on its events, and never on a clock', async () => {
    vi.useFakeTimers()
    try {
      const b = board(false)
      b.rows.set('a', row('a', 'todo'))
      open(b)
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      expect(b.asked.length).toBe(2)
      b.say({ kind: 'task_changed', workspace: 'w' })
      await vi.advanceTimersByTimeAsync(0)
      expect(b.asked.slice(2)).toEqual(READS.first)
    } finally {
      vi.useRealTimers()
    }
  })

  it('pages a tab in as the list asks, through each of its reads in turn, and never re-reads it on an event', async () => {
    const b = board()
    for (const id of ['d1', 'd2', 'd3']) b.rows.set(id, row(id, 'done'))
    b.rows.set('x1', row('x1', 'cancelled'))
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(b.runner, b.project))
    const sync = new Sync(store, transport)
    const tab = { kind: 'board', workspace: 'w', tab: 'done' } as const
    sync.want(tab)
    await settle()
    await settle()
    expect([...store.read().server.ticket.byId.keys()]).toEqual(['d1', 'd2'])
    expect(store.read().topics['board:w:done']?.more).toBe('0:d2')
    await sync.older(tab)
    expect(store.read().topics['board:w:done']?.more).toBe('1:')
    await sync.older(tab)
    expect(store.read().topics['board:w:done']?.more).toBeNull()
    expect([...store.read().server.ticket.byId.keys()].sort()).toEqual(['d1', 'd2', 'd3', 'x1'])
    const asked = b.asked.length
    b.say({ kind: 'task_changed', workspace: 'w' })
    await settle()
    expect(b.asked.length).toBe(asked)
    sync.dispose()
  })

  it('counts landings from the start of the day', () => {
    const noon = new Date(2026, 11, 9, 12, 30)
    expect(startOfDay(noon)).toBe(new Date(2026, 11, 9).getTime())
  })
})

/// The core's `glacier_shell::entity`: FNV-1a (32 bit) over the entity's JSON
/// as serde_json writes it (keys sorted), as `v`.
function coreV(value: Record<string, unknown>): number {
  const sorted = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(sorted)
      : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, sorted((x as Record<string, unknown>)[k])]))
      : x
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(JSON.stringify(sorted(value)))) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  return hash
}

describe('the Board with the core\'s hashed versions', () => {
  it('shows every live change, whether its hash is higher or lower than the one before', async () => {
    const b = board()
    b.project.board = (text: string) => {
      const { summaries, drop } = JSON.parse(text) as { summaries: Row[]; drop: string[] }
      const put = summaries.map(r => {
        const t = { id: r.id, key: r.key, title: r.title, group: r.status, since: r.since, rank: r.rank }
        return { ...t, v: coreV(t) }
      })
      return JSON.stringify({ changes: { ticket: { put, ...(drop.length ? { drop } : {}) } } })
    }
    const N = 200
    for (let i = 0; i < N; i++) b.rows.set(`t${i}`, row(`t${i}`, 'todo'))
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(b.runner, b.project))
    const sync = new Sync(store, transport)
    sync.want({ kind: 'board', workspace: 'w' })
    await settle()
    await settle()
    let lower = 0
    for (let i = 0; i < N; i++) {
      const id = `t${i}`
      const was = store.read().server.ticket.byId.get(id)!.v
      b.change(row(id, 'in_progress'))
      b.say({ kind: 'task_changed', workspace: 'w' })
      await settle()
      await settle()
      const now = store.read().server.ticket.byId.get(id)!
      if (now.v <= was) lower++
      expect(now.group).toBe('in_progress')
    }
    // The case is real: about half of the changes hash lower.
    expect(lower).toBeGreaterThan(N / 4)
    sync.dispose()
  })
})

/// The core's grouping of a finished ticket: today's are "Landed today".
function dated(b: ReturnType<typeof board>) {
  b.project.board = (text: string) => {
    const { today, summaries, drop } = JSON.parse(text) as { today: number; summaries: Row[]; drop: string[] }
    const put = summaries.map(r => {
      const t = { id: r.id, key: r.key, title: r.title, group: r.status !== 'done' ? r.status : r.since >= today ? 'landed' : 'done', since: r.since, rank: r.rank }
      return { ...t, v: coreV(t) }
    })
    return JSON.stringify({ changes: { ticket: { put, ...(drop.length ? { drop } : {}) } } })
  }
}

describe('the Board across midnight', () => {
  afterEach(() => { vi.useRealTimers() })
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime()
  const landed = (id: string, since: number): Row => ({ ...row(id, 'done'), since })

  async function openBoard() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(at(8, 23))
    const b = board()
    dated(b)
    b.rows.set('old', landed('old', at(8, 22)))
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(b.runner, b.project))
    const sync = new Sync(store, transport)
    sync.want({ kind: 'board', workspace: 'w' })
    await settle()
    await settle()
    const group = (id: string) => store.read().server.ticket.byId.get(id)?.group
    expect(group('old')).toBe('landed')
    return { b, store, transport, sync, group }
  }

  it('moves yesterday\'s landings out of "Landed today" at midnight, with no runner read', async () => {
    const { b, transport, sync, group } = await openBoard()
    const asked = b.asked.length
    vi.setSystemTime(at(9, 0))
    transport.reproject()
    await settle()
    expect(group('old')).toBe('done')
    expect(b.asked.length).toBe(asked)
    sync.dispose()
  })

  it('moves them on the next event too, when the timer has not run', async () => {
    const { b, sync, group } = await openBoard()
    vi.setSystemTime(at(9, 1))
    b.change(landed('new', at(9, 0)))
    b.say({ kind: 'task_changed', workspace: 'w' })
    await settle()
    await settle()
    expect([group('old'), group('new')]).toEqual(['done', 'landed'])
    sync.dispose()
  })

  it('moves a landing only the Done tab paged in', async () => {
    const { b, store, transport, sync, group } = await openBoard()
    for (const [i, id] of ['p1', 'p2', 'p3'].entries()) b.rows.set(id, landed(id, at(8, 20 - i)))
    const tab = { kind: 'board', workspace: 'w', tab: 'done' } as const
    sync.want(tab)
    await settle()
    await settle()
    await sync.older(tab)
    expect(store.read().server.ticket.byId.get('p3')?.group).toBe('landed')
    vi.setSystemTime(at(9, 0))
    transport.reproject()
    await settle()
    expect(['old', 'p1', 'p2', 'p3'].map(group)).toEqual(['done', 'done', 'done', 'done'])
    sync.dispose()
  })
})

describe('a board read whole again', () => {
  it('keeps a landing only the Done tab paged in', async () => {
    const b = board()
    dated(b)
    const now = Date.now()
    for (const id of ['p1', 'p2', 'p3']) b.rows.set(id, { ...row(id, 'done'), since: now })
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(b.runner, b.project))
    const sync = new Sync(store, transport)
    sync.want({ kind: 'board', workspace: 'w' })
    const tab = { kind: 'board', workspace: 'w', tab: 'done' } as const
    sync.want(tab)
    await settle()
    await settle()
    await sync.older(tab)
    expect(store.read().server.ticket.byId.has('p3')).toBe(true)
    b.forget()
    b.say({ kind: 'task_changed', workspace: 'w' })
    await settle()
    await settle()
    expect([...store.read().server.ticket.byId.keys()].sort()).toEqual(['p1', 'p2', 'p3'])
    sync.dispose()
  })
})

describe('the clock', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('says once when the day turns, and stops with its last listener', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 8, 23, 58, 30))
    let days = 0
    const clock = new Clock()
    const stop = clock.onNewDay(() => { days++ })
    vi.advanceTimersByTime(60_000)
    expect(days).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(days).toBe(1)
    vi.advanceTimersByTime(3_600_000)
    expect(days).toBe(1)
    stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('beats once a minute for all its listeners, catches up when the page shows again, and is one page\'s own', () => {
    vi.useFakeTimers()
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    vi.stubGlobal('document', page)
    const [clock, other] = [new Clock(), new Clock()]
    const heard: string[] = []
    const stop = clock.onMinute(() => heard.push('a'))
    clock.onMinute(() => heard.push('b'))
    other.onMinute(() => heard.push('other'))
    expect(vi.getTimerCount()).toBe(2)
    other.dispose()
    vi.advanceTimersByTime(60_000)
    expect(heard).toEqual(['a', 'b'])
    stop()
    vi.advanceTimersByTime(60_000)
    expect(heard).toEqual(['a', 'b', 'b'])
    page.visibilityState = 'hidden'
    page.dispatchEvent(new Event('visibilitychange'))
    expect(heard.length).toBe(3)
    page.visibilityState = 'visible'
    page.dispatchEvent(new Event('visibilitychange'))
    expect(heard.length).toBe(4)
    clock.dispose()
    page.dispatchEvent(new Event('visibilitychange'))
    expect(heard.length).toBe(4)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('a tab read that lands after a newer change', () => {
  /// A Done tab whose next read waits until `release`, answering as the board
  /// was when it was asked.
  async function held() {
    const b = board()
    b.rows.set('a', row('a', 'done'))
    b.rows.set('b', row('b', 'done'))
    b.rows.set('c', row('c', 'done'))
    let release = () => {}
    let hold = false
    const read = b.runner.boardSummary
    b.runner.boardSummary = async (workspace, text) => {
      const answer = await read(workspace, text)
      if (hold) {
        hold = false
        await new Promise<void>(resolve => { release = resolve })
      }
      return answer
    }
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(b.runner, b.project))
    const sync = new Sync(store, transport)
    sync.want({ kind: 'board', workspace: 'w' })
    await settle()
    await settle()
    const change = async () => {
      b.change(row('a', 'todo', 'Reopened'))
      b.remove('b')
      b.say({ kind: 'task_changed', workspace: 'w' })
      await settle()
      await settle()
    }
    const titles = () => Object.fromEntries([...store.read().server.ticket.byId.values()].map(t => [t.id, t.title]))
    return { b, store, sync, change, titles, holdNext: () => { hold = true }, release: () => release() }
  }
  const tab = { kind: 'board', workspace: 'w', tab: 'done' } as const

  it('the first page neither overwrites it nor brings a removed ticket back', async () => {
    const t = await held()
    t.holdNext()
    t.sync.want(tab)
    await settle()
    await t.change()
    t.release()
    await settle()
    await settle()
    expect(t.store.read().topics['board:w:done']?.status).toBe('live')
    expect(t.titles()).toEqual({ a: 'Reopened' })
    t.sync.dispose()
  })

  it('nor does a later page', async () => {
    const t = await held()
    // "a" and "b" come with the tab's second page.
    for (const id of ['a', 'b', 'c']) t.b.rows.delete(id)
    for (const id of ['x', 'y', 'a', 'b']) t.b.rows.set(id, row(id, 'done'))
    t.sync.want(tab)
    await settle()
    await settle()
    t.holdNext()
    const page = t.sync.older(tab)
    await settle()
    await t.change()
    t.release()
    await page
    await settle()
    expect(t.titles().a).toBe('Reopened')
    expect(t.titles().b).toBeUndefined()
    t.sync.dispose()
  })

  it('asks for the next page when asked again as soon as one lands', async () => {
    const t = await held()
    for (const id of ['d', 'e']) t.b.rows.set(id, row(id, 'done'))
    t.sync.want(tab)
    await settle()
    await settle()
    let asked = false
    let next: Promise<void> | null = null
    t.store.subscribe(() => {
      if (asked || t.store.read().topics['board:w:done']?.more !== '0:d') return
      asked = true
      // As React does: a microtask after the store says it changed.
      queueMicrotask(() => { next = t.sync.older(tab) })
    })
    await t.sync.older(tab)
    await next
    await settle()
    expect(t.store.read().topics['board:w:done']?.more).toBe('1:')
    t.sync.dispose()
  })
})

describe('a tab whose cursor ticket moved', () => {
  const tab = { kind: 'board', workspace: 'w', tab: 'done' } as const
  const ids = Array.from({ length: 9 }, (_, i) => `d${i + 1}`)

  async function paged() {
    const b = board()
    for (const id of ids) b.rows.set(id, row(id, 'done'))
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(b.runner, b.project))
    const sync = new Sync(store, transport)
    sync.want({ kind: 'board', workspace: 'w' })
    sync.want(tab)
    await settle()
    await settle()
    await sync.older(tab)
    // Two pages of two are in, and the next starts after "d4".
    expect(store.read().topics['board:w:done']?.more).toBe('0:d4')
    const rest = async () => {
      for (let i = 0; i < 12 && store.read().topics['board:w:done']?.more; i++) await sync.older(tab)
      await settle()
      expect(store.read().topics['board:w:done']?.more).toBeNull()
      return [...store.read().server.ticket.byId.keys()].sort()
    }
    const hear = async () => {
      b.say({ kind: 'task_changed', workspace: 'w' })
      await settle()
      await settle()
    }
    return { b, store, sync, rest, hear }
  }

  it('pages on after the ticket left the column', async () => {
    const t = await paged()
    t.b.change(row('d4', 'todo'))
    await t.hear()
    expect(await t.rest()).toEqual(ids)
    t.sync.dispose()
  })

  it('pages on when the move has not been heard of yet', async () => {
    const t = await paged()
    t.b.change(row('d4', 'todo'))
    expect(await t.rest()).toEqual(ids)
    t.sync.dispose()
  })

  it('reads the column from its start when every held cursor left', async () => {
    const t = await paged()
    for (const id of ['d1', 'd2', 'd3', 'd4']) t.b.change(row(id, 'todo'))
    expect(await t.rest()).toEqual(ids)
    t.sync.dispose()
  })

  it('skips nothing when the cursor ticket moved to the end of its column', async () => {
    const t = await paged()
    t.b.rows.delete('d4')
    t.b.change({ ...row('d4', 'done'), rank: 99 })
    await t.hear()
    expect(await t.rest()).toEqual(ids)
    t.sync.dispose()
  })
})

describe('a tab across a board read again', () => {
  const tab = { kind: 'board', workspace: 'w', tab: 'done' } as const

  it('keeps showing a ticket a change had brought, and what joined meanwhile', async () => {
    const b = board()
    for (const id of ['d1', 'd2', 'd3', 'd4', 'd5']) b.rows.set(id, row(id, 'done'))
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(b.runner, b.project))
    const sync = new Sync(store, transport)
    sync.want({ kind: 'board', workspace: 'w' })
    sync.want(tab)
    await settle()
    await settle()
    for (let i = 0; i < 4; i++) await sync.older(tab)
    b.change(row('d4', 'done', 'Renamed'))
    b.say({ kind: 'task_changed', workspace: 'w' })
    await settle()
    await settle()
    // Too much changed to send: the runner says to read again.
    b.forget()
    b.say({ kind: 'task_changed', workspace: 'w' })
    for (let i = 0; i < 4; i++) await settle()
    for (let i = 0; i < 6 && store.read().topics['board:w:done']?.more; i++) await sync.older(tab)
    await settle()
    expect([...store.read().server.ticket.byId.keys()].sort()).toEqual(['d1', 'd2', 'd3', 'd4', 'd5'])
    sync.dispose()
  })

  it('a page asked before a reconnect does not move the new read\'s cursor', async () => {
    const b = board()
    for (const id of ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7']) b.rows.set(id, row(id, 'done'))
    const read = b.runner.boardSummary
    let hold = false
    let release = () => {}
    b.runner.boardSummary = async (workspace, text) => {
      const answer = await read(workspace, text)
      if (hold) {
        hold = false
        await new Promise<void>(resolve => { release = resolve })
      }
      return answer
    }
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(b.runner, b.project))
    const sync = new Sync(store, transport)
    sync.want(tab)
    await settle()
    await settle()
    await sync.older(tab)
    hold = true
    const stale = sync.older(tab)
    await settle()
    transport.connect(runnerLink(b.runner, b.project))
    await settle()
    await settle()
    release()
    await stale
    await settle()
    expect(store.read().topics['board:w:done']?.more).toBe('0:d2')
    for (let i = 0; i < 8 && store.read().topics['board:w:done']?.more; i++) await sync.older(tab)
    expect([...store.read().server.ticket.byId.keys()].sort()).toEqual(['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'])
    sync.dispose()
  })
})

describe('the Board over the memory runner', () => {
  it('a delta for one ticket changes that ticket alone in the store', async () => {
    const runner = new MemoryRunner()
    const topic = { kind: 'board', workspace: 'w' } as const
    const tickets = Array.from({ length: 3 }, (_, i) => ({ id: `t${i}`, v: 1, key: `ov-${i}`, title: `T${i}`, group: 'g', since: 0, rank: i }))
    runner.push(topic, { ticket: { put: tickets } })
    const store = new Store()
    const sync = new Sync(store, runner)
    sync.want(topic)
    await settle()
    const before = store.read().server.ticket.byId
    runner.push(topic, { ticket: { put: [{ ...tickets[1], v: 2, title: 'Changed' }] } })
    await settle()
    const after = store.read().server.ticket.byId
    expect(after.get('t0')).toBe(before.get('t0'))
    expect(after.get('t2')).toBe(before.get('t2'))
    expect(after.get('t1')?.title).toBe('Changed')
    sync.dispose()
  })
})

describe('the Board after a workspace switch', () => {
  /// Two workspaces' boards behind one runner, projected as the core does:
  /// each ticket names the workspace it was read for.
  function two() {
    const a = board()
    const other = board()
    const read = a.runner.boardSummary
    a.runner.boardSummary = (workspace, text) => (workspace === 'A' ? read(workspace, text) : other.runner.boardSummary(workspace, text))
    a.project.board = (text: string) => {
      const { workspace, summaries } = JSON.parse(text) as { workspace: string; summaries: Row[] }
      const put = summaries.map(r => ({ id: r.id, v: 1, key: r.key, title: r.title, group: r.status, since: r.since, rank: r.rank, workspace }))
      const groups = [['todo', 'active'], ['done', 'done']].map(([id, tab], order) => ({ id, v: 1, title: id, tab, tabTitle: tab, order }))
      return JSON.stringify({ changes: { group: { put: groups }, ticket: { put } } })
    }
    for (const [fake, name] of [[a, 'A'], [other, 'B']] as const) {
      fake.rows.set(`${name}-1`, row(`${name}-1`, 'todo'))
      fake.rows.set(`${name}-2`, row(`${name}-2`, 'done'))
    }
    return a
  }

  it('shows the workspace picked alone, on the first tab and a paged one, while the last one\'s topics linger', async () => {
    const b = two()
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(b.runner, b.project))
    const sync = new Sync(store, transport)
    const want = async (workspace: string) => {
      const releases = [sync.want({ kind: 'board', workspace }), sync.want({ kind: 'board', workspace, tab: 'done' })]
      await settle()
      await settle()
      return () => releases.forEach(release => release())
    }
    ;(await want('A'))()
    await want('B')
    // A's tickets are still held: its topics stay open a while.
    expect(store.read().server.ticket.byId.has('A-1')).toBe(true)
    expect(boardLines(store.read(), 'active', 'B')).toEqual(['head:todo', 'ticket:B-1'])
    expect(groupCounts(store.read(), 'active', 'B')).toEqual({ todo: 1 })
    expect(boardLines(store.read(), 'done', 'B')).toEqual(['head:done', 'ticket:B-2'])
    expect(groupCounts(store.read(), 'done', 'B')).toEqual({ done: 1 })
    sync.dispose()
  })
})

describe('"Landed today" past the first page of Done', () => {
  afterEach(() => { vi.useRealTimers() })
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime()

  /// `today` landings, newest first as the runner sends a finished column,
  /// then `before` older ones.
  async function openBoard(today: number, before: number) {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(at(9, 12))
    const b = board()
    dated(b)
    for (let i = 0; i < today; i++) b.rows.set(`n${i}`, { ...row(`n${i}`, 'done'), since: at(9, 11) - i })
    for (let i = 0; i < before; i++) b.rows.set(`o${i}`, { ...row(`o${i}`, 'done'), since: at(8, 11) - i })
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(b.runner, b.project))
    const sync = new Sync(store, transport)
    sync.want({ kind: 'board', workspace: 'w' })
    for (let i = 0; i < 4; i++) await settle()
    const count = (group: string) => [...store.read().server.ticket.byId.values()].filter(t => t.group === group).length
    const asked = () => b.asked.filter(read => read.status === 'done')
    return { b, sync, count, asked }
  }

  it('reads on while the page ends today, and stops at the first that doesn\'t', async () => {
    // Two to a page (READS): 61 of today's end half way into the 31st.
    const t = await openBoard(61, 20)
    expect(t.count('landed')).toBe(61)
    expect(t.asked().length).toBe(31)
    expect(t.count('done')).toBe(1)
    t.sync.dispose()
  })

  it('reads one page when it already reaches yesterday', async () => {
    const t = await openBoard(1, 20)
    expect([t.count('landed'), t.asked().length]).toEqual([1, 1])
    t.sync.dispose()
  })

  it('reads to the end of a column that is all today\'s', async () => {
    const t = await openBoard(9, 0)
    expect([t.count('landed'), t.asked().length]).toEqual([9, 5])
    t.sync.dispose()
  })

  it('reads them all again when they were open before the board was lost track of', async () => {
    const t = await openBoard(0, 0)
    const ids = Array.from({ length: 9 }, (_, i) => `n${i}`)
    for (const id of ids) t.b.change(row(id, 'todo'))
    t.b.say({ kind: 'task_changed', workspace: 'w' })
    for (let i = 0; i < 4; i++) await settle()
    // They land while nothing is heard.
    ids.forEach((id, i) => t.b.rows.set(id, { ...row(id, 'done'), since: at(9, 11) - i }))
    t.b.forget()
    const before = t.asked().length
    t.b.say({ kind: 'task_changed', workspace: 'w' })
    for (let i = 0; i < 6; i++) await settle()
    expect([t.count('landed'), t.asked().length - before]).toEqual([9, 5])
    t.sync.dispose()
  })

  it('reads on when a cursor left the column between pages', async () => {
    const t = await openBoard(0, 0)
    for (let i = 0; i < 9; i++) t.b.rows.set(`n${i}`, { ...row(`n${i}`, 'done'), since: at(9, 11) - i })
    const read = t.b.runner.boardSummary
    let moved = false
    t.b.runner.boardSummary = async (workspace, text) => {
      const ask = JSON.parse(text) as { pageAfter?: string }
      if (ask.pageAfter === 'n3' && !moved) {
        moved = true
        t.b.rows.delete('n3')
      }
      return read(workspace, text)
    }
    t.b.forget()
    t.b.say({ kind: 'task_changed', workspace: 'w' })
    for (let i = 0; i < 6; i++) await settle()
    expect(moved).toBe(true)
    // "n3" left while its page was asked for; every other landing is in.
    expect(t.count('landed')).toBeGreaterThanOrEqual(8)
    t.sync.dispose()
  })
})

describe('a ticket moved to another workspace', () => {
  /// Two boards behind one runner, projected as the core does. A `since` or
  /// page read of one can be made to wait, answering as it was when asked.
  async function moving() {
    const boards = { A: board(), B: board() }
    const waiting: Record<string, (() => void)[]> = { A: [], B: [] }
    const slow = { A: false, B: false }
    const runner: LinkedRunner = {
      ...boards.A.runner,
      boardSummary: async (workspace, text) => {
        const at = workspace as 'A' | 'B'
        const answer = await boards[at].runner.boardSummary(workspace, text)
        if (slow[at]) await new Promise<void>(resolve => waiting[at].push(resolve))
        return answer
      },
    }
    const project = {
      ...boards.A.project,
      board: (text: string) => {
        const { workspace, summaries, drop } = JSON.parse(text) as { workspace: string; summaries: Row[]; drop: string[] }
        const put = summaries.map(r => {
          const says = { id: r.id, key: r.key, title: r.title, group: r.status, since: r.since, rank: r.rank, workspace }
          return { ...says, v: [...JSON.stringify(says)].reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) | 0, 7) }
        })
        const groups = [['todo', 'active'], ['done', 'done']].map(([id, tab], order) => ({ id, v: 1, title: id, tab, tabTitle: tab, order }))
        return JSON.stringify({ changes: { group: { put: groups }, ticket: { put, ...(drop.length ? { drop } : {}) } } })
      },
    }
    boards.A.rows.set('t', row('t', 'todo'))
    boards.A.rows.set('a', row('a', 'todo'))
    boards.B.rows.set('b', row('b', 'todo'))
    const store = new Store()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(runner, project))
    const sync = new Sync(store, transport)
    const quiet = async () => { for (let i = 0; i < 4; i++) await settle() }
    const releaseA = sync.want({ kind: 'board', workspace: 'A' })
    await quiet()
    const move = (from: 'A' | 'B', to: 'A' | 'B', next: Row) => {
      boards[from].remove(next.id)
      boards[to].change(next)
      boards.A.say({ kind: 'task_changed', workspace: to, fromWorkspace: from })
    }
    return {
      boards, slow, store, sync, transport, quiet, releaseA, move,
      land: async (at: 'A' | 'B') => {
        waiting[at].shift()?.()
        await quiet()
      },
      on: (workspace: string, tab = 'active') => boardLines(store.read(), tab, workspace).filter(line => line.startsWith('ticket:')).sort(),
    }
  }

  for (const late of ['A', 'B'] as const) {
    it(`is on the new board when ${late === 'A' ? 'the old' : 'the new'} board's read lands last`, async () => {
      const m = await moving()
      m.releaseA()
      m.sync.want({ kind: 'board', workspace: 'B' })
      await m.quiet()
      m.slow.A = m.slow.B = true
      m.move('A', 'B', row('t', 'todo'))
      await m.quiet()
      await m.land(late === 'A' ? 'B' : 'A')
      await m.land(late)
      expect(m.on('B')).toEqual(['ticket:b', 'ticket:t'])
      expect(m.on('A')).toEqual(['ticket:a'])
      // And back again, the same way round.
      m.move('B', 'A', row('t', 'todo'))
      await m.quiet()
      await m.land(late === 'A' ? 'B' : 'A')
      await m.land(late)
      expect(m.on('A')).toEqual(['ticket:a', 'ticket:t'])
      expect(m.on('B')).toEqual(['ticket:b'])
      m.sync.dispose()
    })
  }

  it('is on the new board when the old one\'s read from before the move lands after it', async () => {
    const m = await moving()
    m.sync.want({ kind: 'board', workspace: 'B' })
    await m.quiet()
    m.slow.A = true
    m.boards.A.change(row('t', 'todo', 'Renamed'))
    m.boards.A.say({ kind: 'task_changed', workspace: 'A' })
    await m.quiet()
    m.move('A', 'B', row('t', 'todo', 'Renamed'))
    await m.quiet()
    expect(m.on('B')).toEqual(['ticket:b', 'ticket:t'])
    // The old board says the ticket is still its own, then that it has gone.
    await m.land('A')
    await m.land('A')
    expect(m.on('B')).toEqual(['ticket:b', 'ticket:t'])
    expect(m.on('A')).toEqual(['ticket:a'])
    m.sync.dispose()
  })

  it('is on the new board when the old one is read whole again, or after missed events', async () => {
    for (const how of ['task_changed', 'events_missed'] as const) {
      const m = await moving()
      m.sync.want({ kind: 'board', workspace: 'B' })
      await m.quiet()
      // The old board's last word of the move is never heard as a `removed`.
      m.boards.A.rows.delete('t')
      m.boards.B.change(row('t', 'todo'))
      m.boards.A.say({ kind: 'task_changed', workspace: 'B' })
      await m.quiet()
      m.boards.A.forget()
      m.boards.A.say({ kind: how, workspace: 'A' })
      await m.quiet()
      expect(m.on('B')).toEqual(['ticket:b', 'ticket:t'])
      expect(m.on('A')).toEqual(['ticket:a'])
      m.sync.dispose()
    }
  })

  it('is in the new board\'s Done tab when the old one lets it go while that page is on its way', async () => {
    const m = await moving()
    m.boards.A.change(row('t', 'done'))
    m.slow.A = true
    m.boards.A.say({ kind: 'task_changed', workspace: 'A' })
    await m.quiet()
    // Moved before the new board was first read; two newer tickets fill the first tab's own page of Done.
    m.boards.A.remove('t')
    for (const id of ['d1', 'd2', 't']) m.boards.B.rows.set(id, row(id, 'done'))
    m.sync.want({ kind: 'board', workspace: 'B' })
    const done = { kind: 'board', workspace: 'B', tab: 'done' } as const
    m.sync.want(done)
    await m.quiet()
    expect(m.on('B', 'done')).toEqual(['ticket:d1', 'ticket:d2'])
    m.slow.B = true
    const page = m.sync.older(done)
    await m.quiet()
    m.boards.A.say({ kind: 'task_changed', workspace: 'A' })
    await m.land('A')
    await m.land('A')
    await m.land('B')
    await page
    expect(m.on('B', 'done')).toEqual(['ticket:d1', 'ticket:d2', 'ticket:t'])
    m.sync.dispose()
  })

  it('goes from every board when it is deleted', async () => {
    const m = await moving()
    m.sync.want({ kind: 'board', workspace: 'B' })
    const done = { kind: 'board', workspace: 'A', tab: 'done' } as const
    m.boards.A.change(row('t', 'done'))
    m.boards.A.say({ kind: 'task_changed', workspace: 'A' })
    m.sync.want(done)
    await m.quiet()
    expect(m.on('A', 'done')).toEqual(['ticket:t'])
    m.move('A', 'B', row('t', 'done'))
    await m.quiet()
    expect([m.on('A', 'done'), m.on('B', 'done')]).toEqual([[], ['ticket:t']])
    m.boards.B.remove('t')
    m.boards.A.say({ kind: 'task_changed', workspace: 'B' })
    await m.quiet()
    expect(m.store.read().server.ticket.byId.has('t')).toBe(false)
    m.sync.dispose()
  })
})
