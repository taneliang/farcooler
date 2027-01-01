// The frame's topics read from a runner (ov-1742): the Agents list and the
// Needs you count come from the core's projections through `runnerLink`, are
// read when the topic opens and again only when an event says it moved, and
// deliver only the rows that changed.

import { describe, expect, it } from 'vitest'

import { PushTransport, type Delay } from '@farcooler/glacier-core/protocol/push'
import type { Message } from '@farcooler/glacier-core/protocol/messages'
import { agentOfTicket, agentsRead } from '@farcooler/glacier-core/select/agents'
import { Store } from '@farcooler/glacier-core/store/store'
import { Sync } from '@farcooler/glacier-core/sync/sync'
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
    answer: async () => {},
    answerDecision: async () => {},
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
    transport.connect(runnerLink(runner, project, [], 'studio', 'r1'))
    // A waiting message goes to this runner and no other (ov-2239).
    expect(transport.runner()).toBe('r1')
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

  /// A `plan.agents` that answers when the test says, and the engine steps each projection was given.
  const stepsOf = () => {
    const { runner, project, calls, say } = fake()
    const reads: { held?: string; answer(reply: object): void; fail(): void }[] = []
    runner.workflow_call = (method, args) => {
      expect(method).toBe('plan.agents')
      const { held } = JSON.parse(args) as { held?: string }
      return new Promise((done, fail) => reads.push({ held, answer: reply => done(JSON.stringify(reply)), fail: () => fail(new Error('lost')) }))
    }
    const asked: (unknown[] | undefined)[] = []
    const agents = (request: string) => { asked.push((JSON.parse(request) as { engine?: unknown[] }).engine); return project.agents(request) }
    const retries: (() => void)[] = []
    const transport = new PushTransport({ after: run => { retries.push(run); return () => {} } })
    transport.connect(runnerLink(runner, { ...project, agents, engineSteps: true }))
    const got: Message[] = []
    const open = () => transport.open({ kind: 'agents', workspace: 'w' }, null, message => got.push(message))
    const close = open()
    const last = () => got.at(-1) as Message & { partial?: boolean }
    return { calls, say, reads, asked, retries, got, last, open, close }
  }

  it('the Agents list never waits for the engine\'s steps, and says it is partial until they are read (ov-2237)', async () => {
    const { say, reads, asked, got, last, calls } = stepsOf()
    await settle()
    // The orchestrator's row is here before the steps answer.
    expect([got.length, last().type, last().partial]).toEqual([1, 'snapshot', true])
    say({ kind: 'terminal_changed', terminal: 'a' })
    await settle()
    expect([calls.terminals, reads.length]).toEqual([2, 1])
    // None at work: the answer is what says so.
    reads[0].answer({ digest: '7', agents: [] })
    await settle()
    expect([last().type, last().partial]).toEqual(['snapshot', undefined])
    expect(asked.at(-1)).toBeUndefined()
  })

  it('the engine\'s steps are read on the plan\'s news alone, and the list again only when they moved (ov-2237)', async () => {
    const { say, reads, asked, calls } = stepsOf()
    await settle()
    reads[0].answer({ digest: '7', agents: [{ id: 'e1' }] })
    await settle()
    const terminals = calls.terminals
    say({ kind: 'terminal_changed', terminal: 'a' })
    say({ kind: 'task_changed', workspace: 'w' })
    say({ kind: 'plan_changed', workspace: 'other' })
    await settle()
    expect(reads).toHaveLength(1)
    expect(asked.at(-1)).toEqual([{ id: 'e1' }])

    // Plan news that moved no step costs the small read, and nothing of the list.
    const before = calls.terminals
    say({ kind: 'plan_changed', workspace: 'w' })
    await settle()
    expect(reads[1].held).toBe('7')
    reads[1].answer({ digest: '7' })
    await settle()
    expect([calls.terminals, asked.at(-1)]).toEqual([before, [{ id: 'e1' }]])
    expect(before).toBeGreaterThan(terminals)

    // News during a read is read again, one at a time.
    say({ kind: 'plan_changed', workspace: 'w' })
    say({ kind: 'plan_changed', workspace: 'w' })
    say({ kind: 'plan_changed', workspace: 'w' })
    await settle()
    expect(reads).toHaveLength(3)
    reads[2].answer({ digest: '8', agents: [{ id: 'e2' }] })
    await settle()
    expect([reads.length, asked.at(-1)]).toEqual([4, [{ id: 'e2' }]])
  })

  it('a failed read of the engine\'s steps keeps those read before, and is tried again (ov-2237)', async () => {
    const { say, reads, asked, retries, last } = stepsOf()
    await settle()
    reads[0].fail()
    await settle()
    // Nothing read yet: never that no agent is at work, and the rest is here.
    expect([last().type, last().partial]).toEqual(['snapshot', true])
    retries.pop()!()
    await settle()
    reads[1].answer({ digest: '7', agents: [{ id: 'e1' }] })
    await settle()
    expect([last().partial, asked.at(-1)]).toEqual([undefined, [{ id: 'e1' }]])

    say({ kind: 'plan_changed', workspace: 'w' })
    await settle()
    retries.length = 0
    reads[2].fail()
    await settle()
    expect([last().partial, asked.at(-1), retries.length]).toEqual([true, [{ id: 'e1' }], 1])
    // With no further news. The answer is unchanged, and still ends the partial list.
    retries.pop()!()
    await settle()
    reads[3].answer({ digest: '7' })
    await settle()
    expect([last().partial, asked.at(-1)]).toEqual([undefined, [{ id: 'e1' }]])
  })

  it('a list opened again after a step started says it is partial until the steps are read again (ov-2237)', async () => {
    const { say, reads, got, last, open, close } = stepsOf()
    await settle()
    reads[0].answer({ digest: '7', agents: [] })
    await settle()
    close()
    // Nothing follows the news, so it costs no read.
    say({ kind: 'plan_changed', workspace: 'w' })
    await settle()
    expect(reads).toHaveLength(1)
    got.length = 0
    open()
    await settle()
    expect([got.length, last().partial, reads.length]).toEqual([1, true, 2])
    // News during that read doesn't hold the list partial past its answer, even an unchanged one.
    say({ kind: 'plan_changed', workspace: 'w' })
    reads[1].answer({ digest: '7' })
    await settle()
    expect([last().partial, reads.length]).toEqual([undefined, 3])
  })

  it('missed events leave the list partial until the steps are read again (ov-2237)', async () => {
    for (const inFlight of [false, true]) {
      const { say, reads, got, last, open } = stepsOf()
      await settle()
      reads[0].answer({ digest: '7', agents: [] })
      await settle()
      if (inFlight) say({ kind: 'plan_changed', workspace: 'w' })
      say({ kind: 'events_missed' })
      await settle()
      // The sync layer opens a reset topic again.
      expect(last().type).toBe('reset')
      got.length = 0
      open()
      await settle()
      expect(last().partial).toBe(true)
      // A read begun before the gap says nothing of it.
      if (inFlight) {
        reads[1].answer({ digest: '7' })
        await settle()
        expect(last().partial).toBe(true)
      }
      expect(reads).toHaveLength(inFlight ? 3 : 2)
      reads.at(-1)!.answer({ digest: '7' })
      await settle()
      expect(last().partial).toBeUndefined()
    }
  })

  it('news that came while no list was open is not followed by read after read (ov-2237)', async () => {
    const { say, reads, close } = stepsOf()
    await settle()
    close()
    say({ kind: 'plan_changed', workspace: 'w' })
    reads[0].answer({ digest: '7', agents: [] })
    await settle()
    expect(reads).toHaveLength(1)
  })

  it('an engine step in the Agents list is never an open ticket\'s agent (ov-2237)', async () => {
    const { runner, project } = fake()
    runner.workflow_call = async () => JSON.stringify({ agents: [{ id: 'e1' }] })
    // What the core answers: the list has the step, flagged; a ticket's own agents take none.
    const agents = (request: string) => {
      const { ticket, engine = [] } = JSON.parse(request) as { ticket?: string; engine?: { id: string }[] }
      const put = ticket ? [] : engine.map(({ id }) => ({ id, v: 1, terminal: id, label: id, glyph: 'run', rank: 0, ticket: 't', step: true }))
      return JSON.stringify({ changes: { agent: { put } } })
    }
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(runner, { ...project, agents, engineSteps: true }))
    const store = new Store()
    const sync = new Sync(store, transport)
    const closes = [sync.want({ kind: 'agents', workspace: 'w' }), sync.want({ kind: 'ticketAgents', ticket: 't' })]
    await settle()
    expect(store.read().server.agent.byId.get('e1')?.ticket).toBe('t')
    expect(agentOfTicket('t')(store.read())).toBeNull()
    expect(agentOfTicket('t', 'e1')(store.read())).toBeNull()
    closes.forEach(close => close())
  })

  it('an open ticket\'s agents are asked for by the ticket, whatever workspace it or the page is in (ov-2114)', async () => {
    const { runner, calls, say } = fake()
    // The ticket is on `side`'s board; its agent's terminal stayed in `main`, where it was opened.
    let terminals = [{ id: 'a', workspace: 'main', task: 't' }, { id: 'b', workspace: 'side', task: 'u' }]
    runner.terminals = async () => { calls.terminals++; return JSON.stringify(terminals) }
    const project = {
      agents: (request: string) => {
        const { workspace, ticket, terminals } = JSON.parse(request) as { workspace?: string; ticket?: string; terminals: { id: string; workspace: string; task: string }[] }
        return JSON.stringify({ changes: { agent: { put: terminals.filter(t => (ticket ? t.task === ticket : t.workspace === workspace))
          .map(t => ({ id: t.id, v: 1, terminal: t.id, label: t.id, glyph: 'run', rank: 0, workspace: t.workspace, ticket: t.task })) } } })
      },
      needs: () => '{"changes":{}}', reads: () => '{"first":[],"tabs":{}}', board: () => '{"changes":{}}',
    }
    const transport = new PushTransport(delay)
    const store = new Store()
    const sync = new Sync(store, transport, { linger: 0 })
    const shown = () => agentOfTicket('t')(store.read())
    const leave = [sync.want({ kind: 'agents', workspace: 'main' }), sync.want({ kind: 'agents', workspace: 'side' })]
    sync.want({ kind: 'ticketAgents', ticket: 't' })
    expect(agentsRead('t')(store.read())).toBe(false)
    transport.connect(runnerLink(runner, project))
    await settle()
    expect([shown(), agentsRead('t')(store.read())]).toEqual(['a', true])
    expect(calls.terminals).toBe(1)

    // No workspace's list is open any more, and its linger has ended: the page still has its agent.
    leave.forEach(stop => stop())
    await new Promise(done => setTimeout(done, 10))
    expect(store.read().topics['agents:main']).toBeUndefined()
    expect(shown()).toBe('a')

    // Another ticket's news reads nothing; this one's agent going, and a new one in any workspace, are heard.
    say({ kind: 'task_changed', task: 'u', workspace: 'side' })
    await settle()
    expect(calls.terminals).toBe(1)
    terminals = []
    say({ kind: 'terminal_changed', terminal: 'a' })
    await settle()
    expect([shown(), agentsRead('t')(store.read())]).toEqual([null, true])
    terminals = [{ id: 'c', workspace: 'third', task: 't' }]
    say({ kind: 'terminal_changed', terminal: 'c' })
    await settle()
    expect(shown()).toBe('c')
    sync.dispose()
  })

  it('a needs_you_changed event alone moves an agent row to ask and back', async () => {
    let asking = false
    let hear: ((json: string) => void) | undefined
    const runner: LinkedRunner = {
      subscribe: listener => { hear = listener },
      terminals: async () => JSON.stringify([{ id: 'a' }]),
      needsYou: async () => JSON.stringify({ items: asking ? [{ id: 'n1', terminal: 'a' }] : [] }),
      answer: async () => {},
      answerDecision: async () => {},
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
      answer: async () => {},
      answerDecision: async () => {},
    }
    const lost: LinkedRunner = { ...beside, subscribe: () => {}, needsYou: async () => { throw new Error('unreachable') } }
    const asked: string[] = []
    const project = {
      agents: () => '{"changes":{}}',
      needs: (request: string) => {
        for (const each of (JSON.parse(request) as { runners: { id: string; name: string; items: { id: string }[] }[] }).runners) {
          asked.push(...each.items.map(i => `${each.id}|${each.name}|${i.id}`))
        }
        return '{"changes":{}}'
      },
    }
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(runner, project, [{ id: 'studio', name: 'Studio Mac', runner: beside }, { id: 'gone', name: 'Gone', runner: lost }], 'Desk'))
    transport.open({ kind: 'needs' }, null, () => {})
    await settle()
    // Each runner's items under its own id and name; the one in front is "".
    expect(asked).toEqual(['studio|Studio Mac|b1'])
    const reads = calls.needs
    hearBeside?.(JSON.stringify({ kind: 'terminal_changed', terminal: 'x' }))
    await settle()
    expect(calls.needs).toBe(reads)
    hearBeside?.(JSON.stringify({ kind: 'needs_you_changed' }))
    await settle()
    expect(calls.needs).toBe(reads + 1)
  })

  it('names each runner on the needs read, so an item with no ticket or terminal shows its runner', async () => {
    const { runner } = fake()
    const front: LinkedRunner = { ...runner, needsYou: async () => JSON.stringify({ items: [{ id: 'signin' }] }) }
    const behind: LinkedRunner = { ...runner, subscribe: () => {}, needsYou: async () => JSON.stringify({ items: [{ id: 'b1' }] }) }
    const sent: unknown[] = []
    const project = { agents: () => '{"changes":{}}', needs: (request: string) => { sent.push(JSON.parse(request)); return '{"changes":{}}' } }
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(front, project, [{ id: 'studio', name: 'Studio Mac', runner: behind }], 'Desk'))
    transport.open({ kind: 'needs' }, null, () => {})
    await settle()
    expect(sent[0]).toEqual({ runners: [
      { id: '', name: 'Desk', items: [{ id: 'signin' }] },
      { id: 'studio', name: 'Studio Mac', items: [{ id: 'b1' }] },
    ] })
  })

  it('writes an answer to the runner the item came from, and reads nothing after it', async () => {
    const { runner, project, calls } = fake()
    const said: string[] = []
    const front: LinkedRunner = { ...runner, answer: async (t, a, o) => { said.push(`front ask ${t} ${a} ${o}`) } }
    const other: LinkedRunner = { ...runner, answerDecision: async (t, b) => { said.push(`studio decide ${t} ${b}`) } }
    const link = runnerLink(front, project, [{ id: 'studio', name: 'Studio Mac', runner: other }])
    await link.write({ action: 'answer', need: 'n', runner: '', press: { how: 'ask', terminal: 't', ask: 'a', option: 'yes' } })
    await link.write({ action: 'answer', need: 'studio|d', runner: 'studio', press: { how: 'decide', task: 'k', body: 'approve ab12cd' } })
    // A run's stop is answered with its button's own code, unchanged (ov-2171).
    await link.write({ action: 'answer', need: 'studio|d', runner: 'studio', press: { how: 'decide', task: 'k', body: 'Accept 111111111111-0a1b2c3d' } })
    expect(said).toEqual(['front ask t a yes', 'studio decide k approve ab12cd', 'studio decide k Accept 111111111111-0a1b2c3d'])
    await expect(link.write({ action: 'answer', need: 'x', runner: 'gone', press: { how: 'decide', task: 'k', body: 'b' } })).rejects.toThrow('closed')
    expect(calls).toEqual({ terminals: 0, needs: 0 })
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

  it('sends a message as typed, and Stop, to the runner in front', async () => {
    const sent: unknown[] = []
    const { runner, project } = fake()
    const front: LinkedRunner = {
      ...runner,
      compose: async (...args) => { sent.push(['compose', ...args]); return false },
      interrupt: async terminal => { sent.push(['interrupt', terminal]) },
    }
    const link = runnerLink(front, project)
    await link.write({ action: 'say', terminal: 'seat', text: '  two\n\nlines  ', pasted: ['lines'] })
    await link.write({ action: 'stop', terminal: 'seat' })
    expect(sent).toEqual([['compose', 'seat', '  two\n\nlines  ', ['lines'], undefined], ['interrupt', 'seat']])
  })
})

describe('runnerLink beside another listener', () => {
  // `WebRunner.subscribe` holds one listener. The frame listens through the runner's event feed, or whoever else
  // listens takes its events, and drops them on leaving, and the Agents list stops moving (ov-1778).
  it('keeps hearing terminal events after another listener on the same runner comes and goes', async () => {
    const { runner, project, calls, say } = fake()
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(runner, project))
    transport.open({ kind: 'agents', workspace: 'w' }, null, () => {})
    await settle()
    expect(calls.terminals).toBe(1)

    const other = eventFeed(runner).listen(() => {})
    say({ kind: 'terminal_changed', terminal: 'a' })
    await settle()
    expect(calls.terminals).toBe(2)

    other()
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

describe('the workspaces as chats (ov-2246)', () => {
  const TOPIC = { kind: 'chats' } as const
  const row = { id: 'w', v: 1, name: 'w', repository: 'w', line: 'Done.', says: 'words', at: 5, needs: 0, rank: 0 }

  it('reads them whole, follows them by the runner\'s own cursor, and marks one read up to what was seen', async () => {
    const { runner, project } = fake()
    const asked: unknown[][] = []
    runner.glacierChats = async (after, wait) => { asked.push([after, wait > 0]); return JSON.stringify({ changes: { chat: { put: [row] } }, after: 'e:7', more: null }) }
    runner.chatRead = async (...read) => { asked.push(read) }
    const link = runnerLink(runner, project)
    expect((await link.read(TOPIC)).changes.chat?.put).toEqual([row])
    expect((await link.follow!(TOPIC, 'e:7'))?.after).toBe('e:7')
    await link.write({ action: 'chatRead', workspace: 'w', at: 5 })
    expect(asked).toEqual([['', false], ['e:7', true], ['w', 5]])
  })

  it('has none of a runner from before them, and says any other failure', async () => {
    const { runner, project } = fake()
    const link = runnerLink(runner, project)
    expect((await link.read(TOPIC)).changes).toEqual({})
    expect(await link.follow!(TOPIC, '')).toBeNull()
    runner.glacierChats = async () => { throw new Error('runner_too_old') }
    expect((await link.read(TOPIC)).changes).toEqual({})
    runner.glacierChats = async () => { throw new Error('gone') }
    await expect(link.read(TOPIC)).rejects.toThrow('gone')
  })
})
