// What the orchestrator pane shows over a real connection (ov-1781): the real
// Store, Sync, Actions, PushTransport and runnerLink, against a fake runner
// that answers each call when the test says and sends its events only when
// told to, as a real one does a quarter second late. MemoryRunner, which the
// pane's browser check uses, has no reads to be stale.

import { describe, expect, it } from 'vitest'

import { PushTransport, type Delay } from '@farcooler/glacier-core/protocol/push'
import { needOf, refusalOf, rowLines } from '@farcooler/glacier-core/select/thread'
import { Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { Sync } from '@farcooler/glacier-core/sync/sync'
import { runnerLink, type LinkedRunner } from '../src/client/glacier-link'

const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const delay: Delay = { after: () => () => {} }

/// A call held until the test lets it go.
function gate() {
  let open = () => {}
  const shut = new Promise<void>(resolve => (open = resolve))
  return { open, shut }
}

interface Item { id: string; v?: number }

/// A row as the core words it: `v` is a hash of what it says, so it may be lower for what was said later.
interface Said { id: string; v: number; ord: number; text?: string; kind?: 'turn' | 'prose'; working?: boolean }

const yes = { how: 'ask', terminal: 't', ask: 'ask:1', option: 'yes' } as const

function fake() {
  let items: Item[] = [{ id: 'ask:1' }]
  let epoch = 1
  let rows: Said[] = []
  let hear: ((json: string) => void) | undefined
  let follow: ((reset: boolean) => void) | null = null
  const calls = { needs: 0, answers: 0 }
  /// The next call of each waits on its gate.
  const held: { needs?: Promise<void>; older?: Promise<void> } = {}
  const answer = { refuse: null as null | (Error & { code?: string; what?: string }) }
  const runner: LinkedRunner = {
    subscribe: listener => { hear = listener },
    terminals: async () => '[]',
    needsYou: async () => {
      calls.needs++
      // What the runner listed when it was asked, however late the answer arrives.
      const now = JSON.stringify({ items })
      const wait = held.needs
      held.needs = undefined
      await wait
      return now
    },
    answer: async () => {
      calls.answers++
      if (answer.refuse) throw answer.refuse
    },
    agentRows: async (_terminal, before, limit) => {
      const wait = before === undefined ? undefined : held.older
      if (wait) held.older = undefined
      const below = rows.filter(row => before === undefined || row.ord < before)
      const page = below.slice(-limit)
      const said = JSON.stringify({ epoch, rows: page, more: page.length < below.length })
      await wait
      return said
    },
    agentRowsFollow: () => new Promise(resolve => { follow = reset => { follow = null; resolve(JSON.stringify({ reset })) } }),
  }
  const project = {
    agents: () => '{"changes":{}}',
    needs: (list: string) => JSON.stringify({ changes: { need: { put: (JSON.parse(list) as { runners: { items: Item[] }[] }).runners.flatMap(r => r.items).map(item => ({
      id: item.id, v: item.v ?? 1, runner: '', text: 'Run it?', since: 0,
      answers: [{ id: 'yes', title: 'Yes', marked: true, press: { how: 'ask', terminal: 't', ask: item.id, option: 'yes' } }] })) } } }),
    rows: (page: string, thread: string) => {
      const p = JSON.parse(page) as { epoch: number; rows: Said[]; more: boolean }
      return JSON.stringify({
        changes: { row: { put: p.rows.map(row => ({ thread, kind: 'prose', text: row.id, ...row })) } },
        more: p.more ? String(p.rows[0].ord) : null, after: `${p.epoch}:1`,
      })
    },
    rowsFollow: (said: string) => (JSON.parse(said) as { reset: boolean }).reset ? 'null' : JSON.stringify({ changes: {}, after: `${epoch}:1` }),
  }
  const store = new Store()
  const transport = new PushTransport(delay)
  const sync = new Sync(store, transport)
  const actions = new Actions(store, transport)
  transport.connect(runnerLink(runner, project))
  return {
    store, sync, actions, calls, held, answer,
    say: (kind: string) => hear?.(JSON.stringify({ kind })),
    /// What the runner lists on Needs you from now on.
    lists: (next: Item[]) => { items = next },
    /// The thread as the runner has it now, and in which projection.
    projects: (next: number, said: Said[]) => { epoch = next; rows = said },
    /// The follow held open answers that the runner can't say what changed.
    reset: () => follow?.(true),
  }
}

/// Every time the store says whether the question is drawn.
function drawn(store: Store) {
  const seen: boolean[] = []
  store.subscribe(() => {
    const now = !!needOf('ask:1')(store.read())
    if (seen.at(-1) !== now) seen.push(now)
  })
  return seen
}

describe('an answered question', () => {
  it('stays gone while the runner\'s event is still on its way', async () => {
    const runner = fake()
    runner.sync.want({ kind: 'needs' })
    await settle()
    const seen = drawn(runner.store)
    // The runner drops the item as it takes the answer, and says so later.
    const answered = runner.actions.answer('ask:1', yes)
    runner.lists([])
    expect(await answered).toBe(true)
    await settle()
    expect(seen).toEqual([false])
    runner.say('needs_you_changed')
    await settle()
    expect(seen).toEqual([false])
    expect(runner.calls.answers).toBe(1)
  })

  it('is not brought back by a read that began before the answer', async () => {
    const runner = fake()
    runner.sync.want({ kind: 'needs' })
    await settle()
    const seen = drawn(runner.store)
    // A read is on its way, holding the list as it was, and it has something new to say about the item.
    const read = gate()
    runner.lists([{ id: 'ask:1', v: 2 }])
    runner.held.needs = read.shut
    runner.say('needs_you_changed')
    await settle()
    await runner.actions.answer('ask:1', yes)
    runner.lists([])
    read.open()
    await settle()
    expect(seen).toEqual([false])
    expect(needOf('ask:1')(runner.store.read())).toBeUndefined()
  })

  it('comes back when a read that began after the answer still lists it', async () => {
    const runner = fake()
    runner.sync.want({ kind: 'needs' })
    await settle()
    const seen = drawn(runner.store)
    await runner.actions.answer('ask:1', yes)
    await settle()
    expect(seen).toEqual([false, true])
  })

  it('comes back when refused, with the runner\'s word for why', async () => {
    const runner = fake()
    runner.sync.want({ kind: 'needs' })
    await settle()
    const seen = drawn(runner.store)
    runner.answer.refuse = Object.assign(new Error('refused'), { code: 'conflict', what: 'not_delivered' })
    expect(await runner.actions.answer('ask:1', yes)).toBe(false)
    await settle()
    expect(seen).toEqual([false, true])
    expect(refusalOf('ask:1')(runner.store.read())).toEqual({ action: 'answer', error: 'refused', need: 'ask:1', code: 'conflict', what: 'not_delivered' })
    // A second try forgets what the first one said.
    runner.answer.refuse = null
    runner.lists([])
    expect(await runner.actions.answer('ask:1', yes)).toBe(true)
    expect(refusalOf('ask:1')(runner.store.read())).toBeUndefined()
  })
})

const thread = { kind: 'thread', terminal: 'seat' } as const
const history = (from: number, to: number, text = 'row'): Said[] => Array.from({ length: to - from }, (_, i) => ({ id: `r${from + i}`, v: 1, ord: from + i, text }))
const ords = (store: Store) => [...store.read().server.row.byId.values()].map(row => row.ord).sort((a, b) => a - b)
const span = (from: number, to: number) => history(from, to).map(row => row.ord)

describe('a thread read again', () => {
  it('takes a new projection\'s rows over the held ones, so Stop goes', async () => {
    const runner = fake()
    const working = () => rowLines(runner.store.read().server.row, runner.store.read().server.landing, 'seat').working
    runner.projects(1, [{ id: 'turn:a', v: 500, ord: 0, kind: 'turn', working: true }])
    runner.sync.want(thread)
    await settle()
    expect(working()).toBe(true)
    // A restarted daemon: the turn finished, and nothing about its new `v` says "later".
    runner.projects(2, [{ id: 'turn:a', v: 300, ord: 0, kind: 'turn' }])
    runner.reset()
    await settle()
    expect(working()).toBe(false)
  })

  it('leaves no hole: a reset is the newest page and where the history above it starts', async () => {
    const runner = fake()
    runner.projects(1, history(0, 1150))
    runner.sync.want(thread)
    await settle()
    await runner.sync.older(thread)
    await runner.sync.older(thread)
    expect(ords(runner.store)).toEqual(span(650, 1150))
    // Far more than a follow can carry came in: the newest page is well past what was held.
    runner.projects(1, history(0, 2000))
    runner.reset()
    await settle()
    expect(ords(runner.store)).toEqual(span(1900, 2000))
    expect(runner.store.read().topics['thread:seat'].more).toBe('1900')
    for (let i = 0; i < 4; i++) await runner.sync.older(thread)
    expect(ords(runner.store)).toEqual(span(1100, 2000))
  })

  it('drops the old projection\'s pages, and one still on its way', async () => {
    const runner = fake()
    runner.projects(1, history(0, 600, 'old'))
    runner.sync.want(thread)
    await settle()
    await runner.sync.older(thread)
    const page = gate()
    runner.held.older = page.shut
    const paging = runner.sync.older(thread)
    runner.projects(2, history(0, 120, 'new'))
    runner.reset()
    await settle()
    page.open()
    await paging
    expect(ords(runner.store)).toEqual(span(20, 120))
    expect([...runner.store.read().server.row.byId.values()].every(row => row.text === 'new')).toBe(true)
    expect(runner.store.read().topics['thread:seat'].more).toBe('20')
    await runner.sync.older(thread)
    expect(ords(runner.store)).toEqual(span(0, 120))
  })

  it('takes a changed row whose version went down, as a hash may', async () => {
    const store = new Store()
    store.replace('agents:w', { agent: { put: [{ id: 'a', v: 9, terminal: 'a', label: 'a', glyph: 'run', rank: 0 }] } })
    store.apply({ agent: { put: [{ id: 'a', v: 3, terminal: 'a', label: 'a', glyph: 'ask', rank: 0 }] } }, 'agents:w')
    expect(store.read().server.agent.byId.get('a')!.glyph).toBe('ask')
  })
})
