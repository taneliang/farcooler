// The frame's topics read from a runner (ov-1742): the Agents list and the
// Needs you count come from the core's projections through `runnerLink`, are
// read when the topic opens and again only when an event says it moved, and
// deliver only the rows that changed.

import { describe, expect, it } from 'vitest'

import { PushTransport, type Delay } from '../src/client/glacier/protocol/push'
import type { Message } from '../src/client/glacier/protocol/messages'
import { runnerLink, type LinkedRunner } from '../src/client/glacier-link'
import { eventFeed } from '../src/client/runner-events'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const delay: Delay = { after: () => () => {} }

function fake() {
  const calls = { terminals: 0, needs: 0 }
  let hear: ((json: string) => void) | undefined
  let state = 'running'
  const runner: LinkedRunner = {
    subscribe: listener => { hear = listener },
    terminals: async () => { calls.terminals++; return JSON.stringify([{ id: 'a' }, { id: 'b' }]) },
    needsYou: async () => { calls.needs++; return JSON.stringify({ items: [] }) },
    boardSummary: async () => JSON.stringify({ summaries: [], revision: 1, next: null, removed: [], readAgain: false }),
  }
  const project = {
    // What the core would answer: each row's `v` is a hash of what it says.
    agents: (request: string) => {
      const { terminals } = JSON.parse(request) as { terminals: { id: string }[] }
      return JSON.stringify({ changes: { agent: { put: terminals.map((t, i) => ({
        id: t.id, v: t.id === 'a' ? (state === 'running' ? 1 : 2) : 1, terminal: t.id, label: t.id, glyph: 'run', rank: i })) } } })
    },
    needs: () => JSON.stringify({ changes: { need: { put: [] } } }),
    reads: () => JSON.stringify({ first: [], tabs: {} }),
    board: () => JSON.stringify({ changes: {} }),
  }
  return { runner, project, calls, say: (event: object) => hear?.(JSON.stringify(event)), set: (next: string) => { state = next } }
}

describe('runnerLink', () => {
  it('reads the agents on open, and again only when a terminal, fleet or task event says so', async () => {
    const { runner, project, calls, say, set } = fake()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(runner, project))
    const got: Message[] = []
    transport.open({ kind: 'agents', workspace: 'w' }, null, message => got.push(message))
    await settle()
    expect(got.map(m => m.type)).toEqual(['snapshot'])
    expect(calls.terminals).toBe(1)

    say({ kind: 'plan_changed' })
    await settle()
    expect(calls.terminals).toBe(1)

    set('exited')
    say({ kind: 'terminal_changed', terminal: 'a' })
    await settle()
    expect(calls.terminals).toBe(2)
    const delta = got[1]
    expect(delta.type).toBe('delta')
    // One row of two crossed the wire: the one whose version changed.
    if (delta.type === 'delta') expect(delta.changes.agent?.put?.map(a => a.id)).toEqual(['a'])
  })

  it('a needs_you_changed event alone moves an agent row to ask and back', async () => {
    let asking = false
    let hear: ((json: string) => void) | undefined
    const runner: LinkedRunner = {
      subscribe: listener => { hear = listener },
      terminals: async () => JSON.stringify([{ id: 'a' }]),
      needsYou: async () => JSON.stringify({ items: asking ? [{ id: 'n1', terminal: 'a' }] : [] }),
    }
    const project = {
      agents: (request: string) => {
        const { needs } = JSON.parse(request) as { needs: { items: unknown[] } }
        const glyph = needs.items.length ? 'ask' : 'run'
        return JSON.stringify({ changes: { agent: { put: [{ id: 'a', v: glyph === 'ask' ? 2 : 1, terminal: 'a', label: 'a', glyph, rank: 0 }] } } })
      },
      needs: () => '{"changes":{}}',
    }
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(runner, project))
    const got: Message[] = []
    transport.open({ kind: 'agents', workspace: 'w' }, null, message => got.push(message))
    await settle()
    const glyphs = () => got.flatMap(m => (m.type === 'snapshot' || m.type === 'delta' ? m.changes.agent?.put ?? [] : [])).map(a => (a as { glyph?: string }).glyph)
    expect(glyphs()).toEqual(['run'])
    asking = true
    hear?.(JSON.stringify({ kind: 'needs_you_changed' }))
    await settle()
    asking = false
    hear?.(JSON.stringify({ kind: 'needs_you_changed' }))
    await settle()
    expect(glyphs()).toEqual(['run', 'ask', 'run'])
  })

  it('counts the asks of runners beside the front one, and hears only their Needs you changing', async () => {
    const { runner, calls } = fake()
    let hearBeside: ((json: string) => void) | undefined
    const beside: LinkedRunner = {
      subscribe: listener => { hearBeside = listener },
      terminals: async () => { throw new Error('the frame reads the front runner\'s terminals only') },
      needsYou: async () => JSON.stringify({ items: [{ id: 'b1' }] }),
    }
    const lost: LinkedRunner = { ...beside, subscribe: () => {}, needsYou: async () => { throw new Error('unreachable') } }
    const asked: string[] = []
    const project = {
      agents: () => '{"changes":{}}',
      needs: (list: string) => { asked.push(...(JSON.parse(list) as { items: { id: string }[] }).items.map(i => i.id)); return '{"changes":{}}' },
    }
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(runner, project, [beside, lost]))
    transport.open({ kind: 'needs' }, null, () => {})
    await settle()
    expect(asked).toEqual(['b1'])
    const reads = calls.needs
    hearBeside?.(JSON.stringify({ kind: 'terminal_changed', terminal: 'x' }))
    await settle()
    expect(calls.needs).toBe(reads)
    hearBeside?.(JSON.stringify({ kind: 'needs_you_changed' }))
    await settle()
    expect(calls.needs).toBe(reads + 1)
  })

  it('reads nothing for a thread whose rows the runner can\'t page, and polls nothing', async () => {
    const { runner, project, calls } = fake()
    const link = runnerLink(runner, project)
    expect(await link.read({ kind: 'thread', terminal: 't' })).toEqual({ changes: {}, more: null })
    expect(await link.follow({ kind: 'needs' }, '1')).toBeNull()
    expect(calls).toEqual({ terminals: 0, needs: 0 })
  })

  it('reads a thread\'s newest page once, then follows it; older pages come 200 at a time (ov-1743)', async () => {
    const asked: string[] = []
    let follows = 0
    let release: (() => void) | null = null
    const runner: LinkedRunner = {
      subscribe: () => {},
      terminals: async () => '[]',
      needsYou: async () => '{"items":[]}',
      agentRows: async (terminal, before, limit) => { asked.push(`rows ${terminal} ${before} ${limit}`); return JSON.stringify({ epoch: 7, rev: 3, before, limit }) },
      agentRowsFollow: async (terminal, epoch, rev, wait) => {
        asked.push(`follow ${terminal} ${epoch}:${rev} ${wait}`)
        if (++follows > 1) await new Promise<void>(resolve => { release = resolve })
        return JSON.stringify({ epoch, rev: rev + 1 })
      },
    }
    const project = {
      agents: () => '{"changes":{}}',
      needs: () => '{"changes":{}}',
      rows: (page: string, thread: string) => {
        const p = JSON.parse(page) as { before?: number; epoch: number; rev: number }
        const ord = p.before === undefined ? 100 : p.before - 1
        return JSON.stringify({ changes: { row: { put: [{ id: `r${ord}`, v: 1, thread, ord, kind: 'prose', text: 'x' }] } }, more: String(ord), after: `${p.epoch}:${p.rev}` })
      },
      rowsFollow: (answer: string, thread: string, epoch: number) => {
        const a = JSON.parse(answer) as { rev: number }
        return JSON.stringify({ changes: { row: { put: [{ id: `f${a.rev}`, v: 1, thread, ord: 200 + a.rev, kind: 'prose', text: 'y' }] } }, after: `${epoch}:${a.rev}` })
      },
    }
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(runner, project))
    const got: Message[] = []
    const close = transport.open({ kind: 'thread', terminal: 'seat' }, null, message => got.push(message))
    await settle()
    await settle()
    expect(asked).toEqual(['rows seat undefined 100', 'follow seat 7:3 20000', 'follow seat 7:4 20000'])
    expect(got.map(m => m.type)).toEqual(['snapshot', 'delta'])
    if (got[1].type === 'delta') expect(got[1].changes.row?.put?.map(r => r.id)).toEqual(['f4'])
    const older = await transport.older({ kind: 'thread', terminal: 'seat' }, '100')
    expect(asked.pop()).toBe('rows seat 100 200')
    expect(older.more).toBe('99')
    close()
    ;(release as (() => void) | null)?.()
  })

  it('sends a message as typed, Stop, and an answer where the core says it goes, on the runner that listed it', async () => {
    const sent: unknown[] = []
    const items = { items: [{ id: 'n1' }, { id: 'n2' }] }
    const front: LinkedRunner = {
      subscribe: () => {},
      terminals: async () => '[]',
      needsYou: async () => JSON.stringify({ items: [items.items[0]] }),
      compose: async (...args) => { sent.push(['compose', ...args]); return false },
      interrupt: async terminal => { sent.push(['interrupt', terminal]) },
      answer: async (...args) => { sent.push(['front answer', ...args]) },
    }
    const other: LinkedRunner = {
      subscribe: () => {},
      terminals: async () => '[]',
      needsYou: async () => JSON.stringify({ items: [items.items[1]] }),
      answerDecision: async (...args) => { sent.push(['other decision', ...args]) },
    }
    const project = {
      agents: () => '{"changes":{}}',
      needs: () => JSON.stringify({ changes: { need: { put: [
        { id: 'n1', v: 1, kind: 'ask', text: '', since: 0, via: { terminal: 't1', ask: 'hook-1' } },
        { id: 'n2', v: 1, kind: 'decision', text: '', since: 0, via: { task: 'task-2' } },
      ] } } }),
    }
    const link = runnerLink(front, project, [other])
    await link.read({ kind: 'needs' })
    await link.write({ action: 'say', terminal: 'seat', text: '  two\n\nlines  ', pasted: ['lines'] })
    await link.write({ action: 'stop', terminal: 'seat' })
    await link.write({ action: 'answer', need: 'n1', option: 'yes' })
    await link.write({ action: 'answer', need: 'n2', option: 'Ship it' })
    await expect(link.write({ action: 'answer', need: 'gone', option: 'x' })).rejects.toThrow('unsupported')
    expect(sent).toEqual([
      ['compose', 'seat', '  two\n\nlines  ', ['lines']],
      ['interrupt', 'seat'],
      ['front answer', 't1', 'hook-1', 'yes'],
      ['other decision', 'task-2', 'Ship it'],
    ])
  })
})

describe('runnerLink beside the plan tab', () => {
  // `WebRunner.subscribe` holds one listener. The plan tab listens through the runner's event feed; the frame must
  // too, or opening Plan takes the frame's events and closing it drops them, and the Agents list stops moving (ov-1778).
  it('keeps hearing terminal events after another listener on the same runner comes and goes', async () => {
    const { runner, project, calls, say } = fake()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(runner, project))
    transport.open({ kind: 'agents', workspace: 'w' }, null, () => {})
    await settle()
    expect(calls.terminals).toBe(1)

    const plan = eventFeed(runner).listen(() => {})
    say({ kind: 'terminal_changed', terminal: 'a' })
    await settle()
    expect(calls.terminals).toBe(2)

    plan()
    say({ kind: 'terminal_changed', terminal: 'b' })
    await settle()
    expect(calls.terminals).toBe(3)
  })
})

describe('runnerLink.reread', () => {
  // tmux out of reach reads as no terminals, and its return sends no event: the page asks for a read (ov-1778).
  it('reads the agents again when asked, as a fleet change would', async () => {
    const { runner, project, calls } = fake()
    const transport = new PushTransport(delay)
    const link = runnerLink(runner, project)
    transport.connect(link)
    transport.open({ kind: 'agents', workspace: 'w' }, null, () => {})
    await settle()
    expect(calls.terminals).toBe(1)
    link.reread()
    await settle()
    expect(calls.terminals).toBe(2)
  })
})
