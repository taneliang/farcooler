// Needs you in Glacier (ov-1755): the list's order and group heads, the item
// that opens after an answer, an answered ask clearing its agent's glyph, and
// an answer leaving the list with no read of it.

import { describe, expect, it } from 'vitest'

import coreOutput from './fixtures/core-needs.json'
import type { Changes, Entity } from '@farcooler/glacier-core/protocol/messages'
import { PushTransport, type PushLink, type TopicRead } from '@farcooler/glacier-core/protocol/push'
import { glyphOf, needCount, orchestratorUrgent } from '@farcooler/glacier-core/select/agents'
import { boardView, groupCounts, ticketOf } from '@farcooler/glacier-core/select/board'
import { ageIn, answersOf, needLines, nextOpen, notTakenIn } from '@farcooler/glacier-core/select/needs'
import { Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { Sync } from '@farcooler/glacier-core/sync/sync'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

const need = (id: string, rank: number, group = 'yours', more: Partial<Entity<'need'>> = {}): Entity<'need'> => ({
  id, v: 1, runner: '', group, groupTitle: group, groupOrder: 0, rank, key: 'ov-1', title: id,
  about: 'Decision on', body: id, since: 0, counted: true, glyph: 'ask', answers: [], ...more,
})

const agent = (id: string, more: Partial<Entity<'agent'>> = {}): Entity<'agent'> =>
  ({ id, v: 1, terminal: id, label: id, glyph: 'ask', calm: 'run', rank: 0, ...more })

function storeWith(changes: Changes): Store {
  const store = new Store()
  store.apply(changes)
  return store
}

describe('needLines', () => {
  it('orders by the core\'s rank and draws no head while the list doesn\'t split', () => {
    const store = storeWith({ need: { put: [need('b', 2), need('a', 1)] } })
    expect(needLines(store.read())).toEqual(['a', 'b'])
  })

  it('heads each group when the list splits, and always heads the runner\'s own items', () => {
    const store = storeWith({ need: { put: [
      need('a', 0), need('o', 1, 'others'), need('o2', 2, 'others'), need('login', 3, 'runner', { headed: true }),
    ] } })
    expect(needLines(store.read())).toEqual(['^a', '^o', 'o2', '^login'])
    const alone = storeWith({ need: { put: [need('a', 0), need('login', 1, 'runner', { headed: true })] } })
    expect(needLines(alone.read())).toEqual(['a', '^login'])
  })

  it('opens the next item after an answer, or the one before at the end', () => {
    expect(nextOpen(['a', '^b', 'c'], 'a')).toBe('b')
    expect(nextOpen(['a', '^b', 'c'], 'c')).toBe('b')
    expect(nextOpen(['a'], 'a')).toBeNull()
  })

  it('offers an Open only where the page can open the terminal', () => {
    const answers: Entity<'need'>['answers'] = [
      { id: 'open', title: 'Open', press: { how: 'open', terminal: 't' } },
      { id: 'yes', title: 'Yes', press: { how: 'ask', terminal: 't', ask: 'a', option: 'yes' } },
    ]
    const front = (n: Entity<'need'>) => !n.runner
    expect(answersOf(need('a', 0, 'yours', { answers }), front).map(a => a.id)).toEqual(['open', 'yes'])
    expect(answersOf(need('r2|a', 0, 'elsewhere', { answers, runner: 'r2' }), front).map(a => a.id)).toEqual(['yes'])
  })

  it('counts what waits, not a quiet note', () => {
    const store = storeWith({ need: { put: [need('a', 0), need('note', 1, 'yours', { counted: false, glyph: 'todo' })] } })
    expect(needCount(store.read())).toBe(1)
  })

  it('says ages in the core\'s words', () => {
    const ages = { now: 'now', m: '{n}m', h: '{n}h', d: '{n}d' }
    const now = 10 * 86_400_000
    expect([ageIn(ages, now - 5_000, now), ageIn(ages, now - 6 * 60_000, now), ageIn(ages, now - 3 * 3_600_000, now), ageIn(ages, now - 2 * 86_400_000, now), ageIn(ages, 0, now)])
      .toEqual(['now', '6m', '3h', '2d', ''])
  })
})

describe('an answer', () => {
  it('that did nothing comes back to the list, with why in the runner\'s own reason', async () => {
    const store = storeWith({ need: { put: [need('gate', 0)] } })
    const actions = new Actions(store, { open: () => () => {}, older: async () => ({ changes: {}, more: null }),
      write: async () => { throw Object.assign(new Error('refused'), { code: 'resource-conflict', what: 'gate_newer_commit' }) } })
    expect(await actions.answer('gate', { how: 'decide', task: 't', body: 'Accept 111111111111-0a1b2c3d' })).toBe(false)
    expect(needLines(store.read())).toEqual(['gate'])
    const said = notTakenIn({ refused: 'It didn’t arrive.', refusedFor: { gate_newer_commit: 'There’s a newer commit.' } })
    expect(said(store.read().ui.refused.find(r => r.need === 'gate')!)).toBe('There’s a newer commit.')
    expect(said({ what: 'something_else' })).toBe('It didn’t arrive.')
    expect(said({})).toBe('It didn’t arrive.')
  })

  it('clears the asking agent\'s glyph and the pane\'s urgent mark at once', async () => {
    const store = storeWith({
      need: { put: [need('n', 0, 'yours', { terminal: 'builder' }), need('m', 1, 'yours', { terminal: 'seat' })] },
      agent: { put: [agent('builder'), agent('seat', { orchestrator: true, urgent: true })] },
    })
    expect(glyphOf('builder')(store.read())).toBe('ask')
    expect(orchestratorUrgent()(store.read())?.id).toBe('seat')
    const actions = new Actions(store, { open: () => () => {}, older: async () => ({ changes: {}, more: null }), write: () => new Promise(() => {}) })
    void actions.answer('n', { how: 'ask', terminal: 'builder', ask: 'a', option: 'yes' })
    void actions.answer('m', { how: 'decide', task: 't', body: 'yes' })
    expect(glyphOf('builder')(store.read())).toBe('run')
    expect(orchestratorUrgent()(store.read())).toBeNull()
  })

  it('keeps a reply\'s words until the runner takes them', async () => {
    const store = storeWith({ need: { put: [need('n', 0), need('k', 1)] } })
    let refuse = true
    const actions = new Actions(store, {
      open: () => () => {}, older: async () => ({ changes: {}, more: null }),
      write: async () => { if (refuse) throw new Error('lost'); return null },
    })
    actions.reply('n', 'Run it 20 times')
    actions.reply('k', 'Not this one')
    expect(await actions.answer('n', { how: 'decide', task: 't', body: 'Run it 20 times' })).toBe(false)
    expect(store.read().ui.replies).toEqual({ n: 'Run it 20 times', k: 'Not this one' })
    refuse = false
    expect(await actions.answer('n', { how: 'decide', task: 't', body: 'Run it 20 times' })).toBe(true)
    expect(store.read().ui.replies).toEqual({ k: 'Not this one' })
    actions.reply('k', null)
    expect(store.read().ui.replies).toEqual({})
  })

  it('leaves the list before any read, and comes back if the runner asks again', async () => {
    let items: Entity<'need'>[] = [need('n', 0), need('k', 1)]
    let hear: ((json: string) => void) | undefined
    const written: unknown[] = []
    const link: PushLink = {
      subscribe: listener => { hear = listener },
      read: async (): Promise<TopicRead> => { return { changes: { need: { put: items } } } },
      follow: async () => null,
      older: async () => ({ changes: {}, more: null }),
      // The runner drops the item as it takes the answer.
      write: async action => { written.push(action); items = items.filter(item => !('need' in action) || item.id !== action.need) },
    }
    const transport = new PushTransport({ after: () => () => {} })
    transport.connect(link)
    const store = new Store()
    const sync = new Sync(store, transport)
    const actions = new Actions(store, transport)
    sync.want({ kind: 'needs' })
    await settle()
    expect(store.read().server.need.byId.size).toBe(2)

    expect(await actions.answer('n', { how: 'decide', task: 't', body: 'yes' })).toBe(true)
    expect([...store.read().server.need.byId.keys()]).toEqual(['k'])
    expect(written).toHaveLength(1)

    // The runner's event: the list no longer has it, and nothing changes.
    hear?.(JSON.stringify({ kind: 'needs_you_changed' }))
    await settle()
    expect([...store.read().server.need.byId.keys()]).toEqual(['k'])

    // It asks again with the same item: it is listed again.
    items = [need('n', 0), need('k', 1)]
    hear?.(JSON.stringify({ kind: 'needs_you_changed' }))
    await settle()
    expect([...store.read().server.need.byId.keys()].sort()).toEqual(['k', 'n'])
    sync.dispose()
  })
})

// What the core says for a runner with a ticket ready for review, a review item and a question from the CLI:
// glacier_shell.rs writes this file and fails if it drifts, so these read the core's output, not a copy.
const core = coreOutput as unknown as { board: Changes; answered: Changes; needs: Changes }

const items = () => core.needs.need?.put as Entity<'need'>[]

describe('one count (ov-1933)', () => {
  it('is the same in the sidebar, the tab bar and the Board\'s Needs you group for a runner with a review-ready ticket', () => {
    const store = storeWith({ ...core.needs, ...core.board })
    const state = store.read()
    const tickets = core.board.ticket?.put as Entity<'ticket'>[]
    expect(tickets.find(t => t.id === 'wo-4')?.group, 'the core files a ticket in review under Needs you').toBe('needs')
    expect(needCount(state)).toBe(2)
    expect(groupCounts(state, 'active', 'w').needs).toBe(needCount(state))
  })

  it('leaves out a ticket in review that the list leaves out, the engine\'s own (ov-2204)', () => {
    const store = storeWith({ ...core.needs, ...core.board })
    store.topic('needs', { status: 'live', cursor: '1' })
    const review = items().find(n => n.task === 'wo-4')!
    store.apply({ need: { drop: [review.id] } })
    expect({ board: groupCounts(store.read(), 'active', 'w').needs, badge: needCount(store.read()) }).toEqual({ board: 1, badge: 1 })
    const drawn = boardView('active', 'w')(store.read())
    expect(drawn.indexOf('ticket:wo-4')).toBeGreaterThan(drawn.indexOf('head:progress'))
    expect(ticketOf('wo-4')(store.read())).toMatchObject({ glyph: 'run' })
    store.apply({ need: { put: [review] } })
    expect(ticketOf('wo-4')(store.read())).toMatchObject({ glyph: 'ask' })
    expect(groupCounts(store.read(), 'active', 'w').needs).toBe(2)
  })

  it('stays the same once a question is answered, before the runner moves the ticket (ov-2039)', () => {
    const store = storeWith({ ...core.needs, ...core.board })
    store.topic('needs', { status: 'live', cursor: '1' })
    const lines = boardView('active', 'w')
    const at = () => ({ board: groupCounts(store.read(), 'active', 'w').needs, badge: needCount(store.read()) })
    const select = ticketOf('wo-1')
    const row = () => select(store.read())
    expect(at()).toEqual({ board: 2, badge: 2 })
    expect(row()?.glyph).toBe('ask')
    // Answered, with something about it still listed (its agent's own prompt): it stays, as the count does.
    store.apply(core.answered)
    expect(at()).toEqual({ board: 2, badge: 2 })
    expect(row()?.glyph).toBe('ask')
    // The same on a runner behind this one is not this ticket's.
    const other = { ...items().find(n => n.id === 'decision:wo-1')!, id: 'other', runner: 'r2' }
    store.apply({ need: { drop: ['decision:wo-1'], put: [other] } })
    expect(at().board).toBe(1)
    store.apply({ need: { drop: ['other'] } })
    expect(at()).toEqual({ board: 1, badge: 1 })
    const drawn = lines(store.read())
    expect(drawn.indexOf('ticket:wo-1')).toBeGreaterThan(drawn.indexOf('head:progress'))
    expect(row()).toMatchObject({ glyph: 'run', detail: 'In progress' })
    expect(row(), 'one object, so the row draws once').toBe(row())
    // Asked again: it is back.
    store.apply({ ...core.needs, ...core.board })
    expect(at()).toEqual({ board: 2, badge: 2 })
    expect(lines(store.read()).slice(0, 2)).toEqual(['head:needs', 'ticket:wo-1'])
  })

  it('leaves a run stopped at a provider\'s limit in Needs you, though the provider\'s one item names no ticket (ov-2039)', () => {
    const store = storeWith({ ...core.needs, ...core.board })
    store.topic('needs', { status: 'live', cursor: '1' })
    const { task: _, ...limit } = { ...items().find(n => n.id === 'decision:wo-1')!, id: 'engine-stuck-w-provider-limit:Claude' }
    store.apply({ need: { drop: ['decision:wo-1'], put: [limit] } })
    expect(groupCounts(store.read(), 'active', 'w')).toMatchObject({ needs: 2, progress: 1 })
    expect(ticketOf('wo-1')(store.read())).toMatchObject({ glyph: 'ask', detail: 'Needs you' })
    expect(boardView('active', 'w')(store.read()).slice(0, 2)).toEqual(['head:needs', 'ticket:wo-1'])
  })
})

describe('one question at a time (ov-1933)', () => {
  it('says the question once: the row has its first line and the open body has the rest', () => {
    const ask = items().find(n => n.id === 'decision:wo-1')!
    expect(ask.title).toBe('Run the deployment checks?')
    expect(ask.body).toBe('They take 4 minutes.')
    expect(ask.body).not.toContain(ask.title)
  })

  it('names a question from the CLI by its ticket, not as an agent\'s', () => {
    expect(items().find(n => n.id === 'decision:wo-1')?.who).toBe('wo-1 asks')
  })
})
