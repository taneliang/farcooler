// The Plan's reads (ov-1758): its four sections when it opens, then only the
// sections that moved, from which only the rows that changed are drawn again;
// more of Next when it is asked for; and each change made on it.

import { describe, expect, it } from 'vitest'

import type { Topic } from '@farcooler/glacier-core/protocol/messages'
import { PushTransport, type Delay } from '@farcooler/glacier-core/protocol/push'
import { planLines } from '@farcooler/glacier-core/select/plan'
import { Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { Sync } from '@farcooler/glacier-core/sync/sync'
import { runnerLink, type LinkedRunner } from '../src/client/glacier-link'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const delay: Delay = { after: () => () => {} }
const topic: Topic = { kind: 'plan', workspace: 'w' }

type Name = 'running' | 'next' | 'initiatives' | 'rulings'
const NAMES: Name[] = ['running', 'next', 'initiatives', 'rulings']
interface Section { digest: string; rows: { id: string; says: string }[]; total?: number }
interface Ask { workspace: string; held: Partial<Record<Name, string>>; limit: number }

/// Stands in for the core's `glacierPlan`: a head for each section and a row for each thing in it.
function core(request: string): string {
  const { workspace, ...sections } = JSON.parse(request) as { workspace: string } & Record<Name, Section>
  return JSON.stringify({ changes: {
    planSection: { put: NAMES.map((name, order) => {
      const { rows, total = rows.length } = sections[name]
      return { id: `${workspace}:${name}`, v: `${total} ${rows.length}`, workspace, order, title: name, note: String(total), more: rows.length < total }
    }) },
    planRow: { put: NAMES.flatMap(name => sections[name].rows.map((row, rank) =>
      ({ id: row.id, v: `${name} ${rank} ${row.says}`, workspace, section: `${workspace}:${name}`, rank, title: row.id, sub: row.says, keep: name === 'rulings' }))) },
  } })
}

/// A runner with one board, which leaves out what the caller holds as `plan.sections` does.
function runner(board: Record<Name, { id: string; says: string }[]>) {
  const asks: Ask[] = []
  const sent: Name[][] = []
  const changed: unknown[][] = []
  let refuse: Error | null = null
  /// Holds each `plan.sections` answer until it is let go.
  let gate: Promise<void> | null = null
  let hear: ((json: string) => void) | undefined
  const take = async (...change: unknown[]) => { changed.push(change); if (refuse) throw refuse }
  const linked: LinkedRunner = {
    subscribe: listener => { hear = listener },
    terminals: async () => '[]',
    needsYou: async () => '{"items":[]}',
    boardSummary: async () => '{"summaries":[],"revision":1,"next":null,"removed":[],"readAgain":false}',
    workflow_call: async (method, text) => {
      if (method === 'plan.theme_move') {
        await take('theme', method, text)
        return 'null'
      }
      if (method !== 'plan.sections') throw new Error(`the Plan asked for ${method}`)
      const ask = JSON.parse(text) as Ask
      asks.push(ask)
      const answer: Partial<Record<Name, Section>> = {}
      for (const name of NAMES) {
        const rows = name === 'next' ? board.next.slice(0, ask.limit) : [...board[name]]
        const digest = JSON.stringify([rows, board[name].length])
        if (ask.held[name] !== digest) answer[name] = { digest, rows, total: board[name].length }
      }
      sent.push(Object.keys(answer) as Name[])
      await gate
      return JSON.stringify({ ...answer, edit: true, keep: true, reorder: true })
    },
    setThemeNext: async (...args: unknown[]) => { await take('next', ...args) },
    keepRuling: async (...args: unknown[]) => { await take('keep', ...args) },
    reorderTask: async (...args: unknown[]) => { await take('order', ...args) },
    keepAllRulings: async (...args: unknown[]) => { await take('keepAll', ...args); return 0 },
  } as unknown as LinkedRunner
  const hold = () => {
    let open = () => {}
    const held = gate = new Promise<void>(resolve => { open = resolve })
    return () => { if (gate === held) gate = null; open() }
  }
  return { linked, board, asks, sent, changed, hold, refuse: (error: Error | null) => { refuse = error }, say: (event: object) => hear!(JSON.stringify(event)) }
}

const board = () => ({
  running: [{ id: 'a', says: 'step 1' }, { id: 'b', says: 'step 5' }],
  next: [{ id: 'c', says: 'ready' }, { id: 'd', says: 'after c' }],
  initiatives: [{ id: 'i', says: 'c' }],
  rulings: [{ id: 'r', says: 'why' }, { id: 's', says: 'why' }],
})

async function page(from: ReturnType<typeof runner>) {
  const transport = new PushTransport(delay)
  const store = new Store()
  const sync = new Sync(store, transport)
  transport.connect(runnerLink(from.linked, { agents: () => '{"changes":{}}', needs: () => '{"changes":{}}', plan: core } as never))
  sync.want(topic)
  await settle()
  const rows = () => store.read().server.planRow.byId
  const lines = () => planLines('w')(store.read())
  return { store, sync, rows, lines, actions: new Actions(store, transport) }
}

describe('the Plan’s reads', () => {
  it('reads the four sections once, in order, and nothing else of the board', async () => {
    const from = runner(board())
    const { lines } = await page(from)
    expect(from.asks).toEqual([{ workspace: 'w', held: {}, limit: 50 }])
    expect(lines()).toEqual(['head:w:running', 'row:a', 'row:b', 'head:w:next', 'row:c', 'row:d', 'head:w:initiatives', 'row:i', 'head:w:rulings', 'row:r', 'row:s'])
  })

  it('takes a change as the one section that moved, and keeps every other row as it was', async () => {
    const from = runner(board())
    const { rows } = await page(from)
    const before = new Map(rows())
    from.board.running[0].says = 'step 2'
    from.say({ kind: 'plan_changed', workspace: 'w' })
    await settle()
    expect(from.sent).toEqual([NAMES, ['running']])
    expect(rows().get('a')!.sub).toBe('step 2')
    for (const id of ['b', 'c', 'd', 'i', 'r', 's']) expect(rows().get(id)).toBe(before.get(id))
  })

  it('draws a ticket that starts once, in Running now', async () => {
    const from = runner(board())
    const { lines } = await page(from)
    from.board.running.push({ ...from.board.next.shift()!, says: 'step 1' })
    from.say({ kind: 'task_changed', workspace: 'w', task: 'c' })
    await settle()
    expect(from.sent.at(-1)).toEqual(['running', 'next'])
    expect(lines().slice(0, 6)).toEqual(['head:w:running', 'row:a', 'row:b', 'row:c', 'head:w:next', 'row:d'])
  })

  it('reads nothing for another board, or with no event', async () => {
    const from = runner(board())
    await page(from)
    from.say({ kind: 'plan_changed', workspace: 'other' })
    from.say({ kind: 'needs_you_changed' })
    await settle()
    expect(from.asks).toHaveLength(1)
  })

  it('brings more of Next when it is asked for, and keeps it through the next change', async () => {
    const from = runner({ ...board(), next: Array.from({ length: 120 }, (_, i) => ({ id: `n${i}`, says: 'ready' })) })
    const { sync, lines } = await page(from)
    expect(lines().filter(line => line.startsWith('row:n'))).toHaveLength(50)
    expect(lines()).toContain('more:w:next')
    await sync.older(topic)
    await settle()
    expect(lines().filter(line => line.startsWith('row:n'))).toHaveLength(120)
    expect(lines()).not.toContain('more:w:next')
    from.board.running[0].says = 'step 2'
    from.say({ kind: 'plan_changed', workspace: 'w' })
    await settle()
    expect(from.asks.at(-1)!.limit).toBe(250)
    expect(from.sent.at(-1)).toEqual(['running'])
  })
})

describe('changes made on the Plan', () => {
  it('drops a kept ruling at once, and brings it back if the runner refuses', async () => {
    const from = runner(board())
    const { rows, actions } = await page(from)
    from.refuse(Object.assign(new Error('refused'), { code: 'not-yours' }))
    const sending = actions.plan({ action: 'keep', workspace: 'w', ruling: 'r' })
    expect(rows().has('r')).toBe(false)
    expect(await sending).toMatchObject({ error: 'refused', code: 'not-yours' })
    expect(rows().has('r')).toBe(true)
  })

  it('keeps every ruling of the board, and reads the Plan again for the next ones', async () => {
    const from = runner(board())
    const { rows, actions } = await page(from)
    from.board.rulings = [{ id: 't', says: 'an older one' }]
    expect(await actions.plan({ action: 'keepAll', workspace: 'w' })).toBeNull()
    await settle()
    expect(from.changed).toEqual([['keepAll', 'w']])
    expect([...rows().keys()].filter(id => 'rst'.includes(id))).toEqual(['t'])
  })

  it('moves a ticket before or after another, and an initiative to a place', async () => {
    const from = runner(board())
    const { actions } = await page(from)
    expect(await actions.plan({ action: 'moveTicket', workspace: 'w', ticket: 'd', anchor: 'c', after: false })).toBeNull()
    expect(await actions.plan({ action: 'moveTheme', workspace: 'w', initiative: 'i', to: 2 })).toBeNull()
    expect(from.changed).toEqual([['order', 'd', 'c', false], ['theme', 'plan.theme_move', '{"theme":"i","to":2}']])
  })

  it('is done with a move once the Plan is read after it, and not before', async () => {
    const from = runner(board())
    const { rows, actions } = await page(from)
    // A read is already out when the move is made: it may not have seen it, so the one after it is waited for.
    const first = from.hold()
    from.say({ kind: 'plan_changed', workspace: 'w' })
    await settle()
    let done = false
    const sending = actions.plan({ action: 'moveTicket', workspace: 'w', ticket: 'd', anchor: 'c', after: false }).then(refusal => { done = true; return refusal })
    await settle()
    from.board.next.reverse()
    const second = from.hold()
    first()
    await settle()
    expect(done).toBe(false)
    second()
    expect(await sending).toBeNull()
    expect(rows().get('d')!.rank).toBe(0)
  })

  it('is done with a move when the Plan cannot be read after it', async () => {
    const from = runner(board())
    const { actions } = await page(from)
    from.linked.workflow_call = async method => {
      if (method === 'plan.sections') throw new Error('lost')
      return 'null'
    }
    expect(await actions.plan({ action: 'moveTheme', workspace: 'w', initiative: 'i', to: 1 })).toBeNull()
  })

  it('sends an initiative’s Next line, and draws it as the runner then says it', async () => {
    const from = runner(board())
    const { rows, actions } = await page(from)
    from.board.initiatives[0].says = 'the shell'
    expect(await actions.plan({ action: 'next', workspace: 'w', initiative: 'i', text: 'the shell' })).toBeNull()
    await settle()
    expect(from.changed[0].slice(0, 1)).toEqual(['next'])
    expect(from.changed[0]).toEqual(expect.arrayContaining(['i', 'the shell']))
    expect(rows().get('i')!.sub).toBe('the shell')
    expect(from.sent.at(-1)).toEqual(['initiatives'])
  })
})
