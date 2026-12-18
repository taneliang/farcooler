// The Landings page's reads (ov-1759): one page when it opens, then each
// change from the event that carries it, with no read; older days a page at a
// time; and the newest page again only after a repair made here or events that
// were missed.

import { describe, expect, it } from 'vitest'

import { PushTransport, type Delay } from '@farcooler/glacier-core/protocol/push'
import type { Entity, Repair, Topic } from '@farcooler/glacier-core/protocol/messages'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { Store } from '@farcooler/glacier-core/store/store'
import { Sync } from '@farcooler/glacier-core/sync/sync'
import { runnerLink, type LinkedRunner } from '../src/client/glacier-link'
import { startOfDay } from '../src/client/glacier-board-link'
import { LandingsLink } from '../src/client/glacier-landings-link'
import { landingsView, sameLandings } from '@farcooler/glacier-core/select/landings'
import { threadView } from '@farcooler/glacier-core/select/thread'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const delay: Delay = { after: () => () => {} }
const topic: Topic = { kind: 'landings', workspace: 'w' }

interface Landing { id: string; version: number; state_since: number; landed_at: number | null; state: string }
const landing = (n: number, state = 'landed', version = 1): Landing => ({ id: `l${n}`, version, state_since: n * 1000, landed_at: state === 'landed' ? n * 1000 : null, state })

/// Stands in for the core's `glacierLandings`: gate, else a day; `dropped` is gone.
function core(request: string): string {
  const { workspace, today, landings } = JSON.parse(request) as { workspace: string; today: string; landings: (Landing & { day: string; clock: string })[] }
  const on = landings.filter(l => l.state !== 'dropped')
  const gone = landings.filter(l => l.state === 'dropped').map(l => l.id)
  const row = (l: typeof on[number]) => {
    const gate = l.state === 'gating'
    return { id: l.id, v: Number(`${l.version}${today.replaceAll('-', '')}`), workspace, group: gate ? 'gate' : `day:${l.day}`, groupTitle: l.day === today ? 'Today' : l.day,
      groupOrder: gate ? 0 : 1, rank: gate ? 0 : 1e6 - l.state_since, time: l.clock, commits: [], ...(gate ? { steps: [] } : {}) }
  }
  return JSON.stringify({ changes: {
    landingRow: { put: on.map(row), drop: gone },
    landing: { put: on.filter(l => l.state === 'landed').map(l => ({ id: l.id, v: l.version, workspace, text: l.id, at: l.state_since, time: l.clock })), drop: gone },
  } })
}

/// A runner's landings, newest first, and what it was asked.
function runner(rows: Landing[], size = 50) {
  const asked: { method: string; args: Record<string, unknown> }[] = []
  let hear: ((json: string) => void) | undefined
  let during: (() => void) | undefined
  const linked: LinkedRunner = {
    subscribe: listener => { hear = listener },
    terminals: async () => '[]',
    needsYou: async () => '{"items":[]}',
    boardSummary: async () => '{"summaries":[],"revision":1,"next":null,"removed":[],"readAgain":false}',
    workflow_call: async (method, text) => {
      const args = JSON.parse(text) as Record<string, unknown>
      asked.push({ method, args })
      if (method !== 'landing.list') return JSON.stringify({ ok: true, message: 'Done.', detail: null })
      const all = [...rows].sort((a, b) => b.state_since - a.state_since)
      const start = args.before ? all.findIndex(l => l.state_since < Number(String(args.before).split(':')[0])) : 0
      const page = all.slice(start, start + size)
      const last = page.at(-1)
      const reply = JSON.stringify({ landings: page, next: last && start + size < all.length ? `${last.state_since}:${last.id}` : null })
      during?.()
      return reply
    },
  }
  const lists = () => asked.filter(a => a.method === 'landing.list')
  return {
    linked, asked, lists, rows,
    tell: (l: Landing, workspace = 'w') => hear!(JSON.stringify({ kind: 'landing_changed', workspace, landing: l })),
    say: (event: object) => hear!(JSON.stringify(event)),
    during: (run?: () => void) => { during = run },
  }
}

function page(from: ReturnType<typeof runner>) {
  const transport = new PushTransport(delay)
  const store = new Store()
  const sync = new Sync(store, transport)
  transport.connect(runnerLink(from.linked, { agents: () => '{"changes":{}}', needs: () => '{"changes":{}}', landings: core } as never))
  const lines = () => landingsView('w')(store.read()).lines
  return { store, sync, transport, lines, actions: new Actions(store, transport) }
}

describe('the Landings page’s reads', () => {
  it('reads one page, then takes each change from its event with no read', async () => {
    const from = runner([landing(3), landing(2)])
    const { store, sync, lines } = page(from)
    sync.want(topic)
    await settle()
    expect(store.read().server.landingRow.byId.size).toBe(2)
    expect(from.lists()).toEqual([{ method: 'landing.list', args: { workspace: 'w', before: null, limit: 50 } }])

    const untouched = store.read().server.landingRow.byId.get('l2')
    from.tell(landing(4, 'gating'))
    await settle()
    expect(lines()[0]).toBe('landing:l4')
    expect(store.read().server.landingRow.byId.get('l2')).toBe(untouched)
    // It lands, then an older copy of it arrives late.
    from.tell(landing(4, 'landed', 3))
    from.tell(landing(4, 'gating', 2))
    await settle()
    expect(store.read().server.landingRow.byId.get('l4')!.group).toMatch(/^day:/)
    // Dropped: gone, and an older copy doesn't bring it back.
    from.tell(landing(4, 'dropped', 5))
    from.tell(landing(4, 'gating', 4))
    await settle()
    expect(store.read().server.landingRow.byId.has('l4')).toBe(false)
    // Another workspace's is not this one's.
    from.tell(landing(9), 'other')
    await settle()
    expect(store.read().server.landingRow.byId.has('l9')).toBe(false)
    expect(from.lists()).toHaveLength(1)
  })

  it('keeps what an event brought while the first page was on its way', async () => {
    const from = runner([landing(3, 'gating', 1)])
    const { store, sync } = page(from)
    from.during(() => { from.during(); from.tell(landing(3, 'landed', 2)) })
    sync.want(topic)
    await settle()
    await settle()
    expect(store.read().server.landingRow.byId.get('l3')!.group).toMatch(/^day:/)
  })

  it('pages older landings in, and the last group’s count waits for the rest of its day', async () => {
    const from = runner(Array.from({ length: 5 }, (_, i) => landing(i + 1)), 2)
    const { store, sync, lines } = page(from)
    sync.want(topic)
    await settle()
    expect(lines()).toHaveLength(3)
    expect(store.read().topics['landings:w'].more).toBe('4000:l4')
    await sync.older(topic)
    await sync.older(topic)
    expect(lines().slice(1)).toEqual(['landing:l5', 'landing:l4', 'landing:l3', 'landing:l2', 'landing:l1'])
    expect(store.read().topics['landings:w'].more).toBeNull()
    // A change to one of the older ones reaches it, and takes none of the others away.
    from.tell(landing(1, 'dropped', 2))
    await settle()
    expect(lines()).toHaveLength(5)
    expect(from.lists()).toHaveLength(3)
  })

  it('reads the newest page again after a repair made here, and after events were missed', async () => {
    const from = runner([landing(3, 'gating'), landing(2)])
    const { store, sync, actions } = page(from)
    sync.want(topic)
    await settle()
    const repair: Repair = { item: 'group-1', kind: 'cancel', guard: 'g', label: 'Cancel Landing', confirm: '', destructive: true, reasonLabel: null }
    from.rows.shift()
    await actions.repair({ workspace: 'w', landing: 'l3' }, repair, 'lost')
    await settle()
    expect(from.asked[1]).toEqual({ method: 'landing.repair', args: { workspace: 'w', landing: 'l3', press: { item: 'group-1', kind: 'cancel', guard: 'g', reason: null } } })
    expect(store.read().ui.repairs.l3).toEqual({ sending: false, ok: true, said: 'Done.', detail: null })
    expect([...store.read().server.landingRow.byId.keys()]).toEqual(['l2'])
    await actions.repair({ workspace: 'w', landing: 'l2' }, null, 'lost')
    expect(from.asked.at(-2)).toEqual({ method: 'landing.retry', args: { workspace: 'w', landing: 'l2' } })
    await settle()

    const before = from.lists().length
    from.rows.unshift(landing(7))
    from.say({ kind: 'events_missed' })
    await settle()
    await settle()
    expect(from.lists()).toHaveLength(before + 1)
    expect(store.read().server.landingRow.byId.has('l7')).toBe(true)
  })

  it('names the day again at midnight, asking the runner nothing', async () => {
    const from = runner([landing(3)])
    let today = startOfDay(new Date(3000))
    const link = new LandingsLink(from.linked, core, () => today)
    const title = (read: { changes: { landingRow?: { put?: readonly Entity<'landingRow'>[] } } }) => read.changes.landingRow!.put![0].groupTitle
    expect(title(await link.read('w'))).toBe('Today')
    today = startOfDay(new Date(3000 + 86_400_000))
    expect(title(link.local('w')!)).not.toBe('Today')
    expect(from.lists()).toHaveLength(1)
  })
})

describe('the Landings page’s lines', () => {
  it('stand while a landing says something else in its place', async () => {
    const from = runner([landing(3, 'gating'), landing(2)])
    const { store, sync } = page(from)
    sync.want(topic)
    await settle()
    const select = landingsView('w')
    const was = select(store.read())
    expect(was.lines[0]).toBe('landing:l3')
    expect(was.lines[1]).toMatch(/^head:day:/)
    from.tell(landing(3, 'gating', 2))
    await settle()
    expect(sameLandings(was, select(store.read()))).toBe(true)
    from.tell(landing(3, 'landed', 3))
    await settle()
    expect(sameLandings(was, select(store.read()))).toBe(false)
  })

  it('in the thread, landings from before the oldest row held wait for that history; with none left, the last three lead it', async () => {
    const from = runner([landing(5), landing(4), landing(3), landing(2), landing(1)])
    const { store, sync } = page(from)
    sync.want(topic)
    await settle()
    expect(threadView('t', 'w')(store.read())).toMatchObject({ lines: ['landing:l3', 'landing:l4', 'landing:l5'], empty: true })
    const row = (id: string, at: number) => ({ id, v: 1, thread: 't', ord: at, kind: 'turn' as const, text: id, at })
    store.apply({ row: { put: [row('a', 4500), row('b', 6000)] } })
    store.topic('thread:t', { status: 'live', more: '1' })
    const lines = threadView('t', 'w')
    expect(lines(store.read()).lines).toEqual(['a', 'landing:l5', 'b'])
    store.topic('thread:t', { more: null })
    expect(lines(store.read()).lines).toEqual(['landing:l2', 'landing:l3', 'landing:l4', 'a', 'landing:l5', 'b'])
  })
})
