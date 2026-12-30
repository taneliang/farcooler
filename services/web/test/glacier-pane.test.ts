import { isPlain, parseMarkdown } from '../src/client/glacier/components/prose/markdown'
// The orchestrator pane's selectors and paste ranges (ov-1743), without a
// browser: the thread's lines (rows by ord with landings placed by time, then
// live agent lines, then questions), whether the orchestrator is working, and
// what of the box was pasted.

import { describe, expect, it } from 'vitest'

import { Pasted } from '@farcooler/glacier-core/select/pasted'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { orchestratorUrgent } from '@farcooler/glacier-core/select/agents'
import { orchestratorTerminal, primaryQuestion, quietLine, sameThread, threadView } from '@farcooler/glacier-core/select/thread'
import { applyChanges, initialState, type State } from '@farcooler/glacier-core/store/store'
import type { Changes } from '@farcooler/glacier-core/protocol/messages'

const withChanges = (state: State, changes: Changes): State => ({ ...state, server: applyChanges(state.server, changes) })
const row = (id: string, ord: number, kind: Entity<'row'>['kind'], at?: number, extra: Partial<Entity<'row'>> = {}): Entity<'row'> =>
  ({ id, v: 1, thread: 'seat', ord, kind, text: id, ...(at === undefined ? {} : { at }), ...extra })

const need = (id: string, since: number, workspace?: string): Entity<'need'> => ({
  id, v: 1, runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank: 0, key: id, title: id, about: '', body: id, text: id,
  since, counted: true, glyph: 'ask', ...(workspace ? { workspace } : {}),
  answers: [{ id: 'y', title: 'Yes', marked: true, primary: true, press: { how: 'ask', terminal: 't', ask: id, option: 'y' } }],
})

describe('threadView', () => {
  const base = withChanges(initialState(), {
    row: { put: [row('b', 1, 'prose', 20), row('a', 0, 'turn', 10), row('c', 2, 'turn', 30, { working: true }), row('d', 3, 'tool', 31, { state: 'run' }), row('x', 0, 'prose', 5, { thread: 'other' })] },
    landing: { put: [{ id: 'l', v: 1, text: 'landed', at: 25, time: '00:25', workspace: 'w' }, { id: 'm', v: 1, text: 'late', at: 99, time: '01:39', workspace: 'w' }] },
    agent: { put: [
      { id: 'o', v: 1, terminal: 'seat', label: 'Orchestrator', glyph: 'run', rank: 0, orchestrator: true },
      { id: 'b2', v: 1, terminal: 't2', label: 'B', glyph: 'run', rank: 2, line: 'ov-2 is working' },
      { id: 'b1', v: 1, terminal: 't1', label: 'A', glyph: 'ask', rank: 1, line: 'ov-1 asks' },
    ] },
    need: { put: [
      need('q2', 2), need('q1', 1),
      // One with only an Open answer is Needs you's alone.
      { ...need('r', 0), answers: [{ id: 'open', title: 'Open', press: { how: 'open', terminal: 't' } }] },
    ] },
  })

  it('gives the window one primary: the newest question drawn as a card', () => {
    expect(primaryQuestion(() => false)(base)).toBe('q2')
    expect(primaryQuestion(need => need.id === 'q2')(base)).toBe('q1')
    expect(primaryQuestion(() => true)(base)).toBe(null)
  })

  it('orders rows by ord with landings by time, then live lines, then questions', () => {
    const view = threadView('seat')(base)
    expect(view.lines).toEqual(['a', 'b', 'landing:l', 'c', 'd', 'landing:m', 'agent:b1', 'agent:b2', 'need:q1', 'need:q2'])
    expect(view.working).toBe(true)
    expect(view.doing).toBe('d')
    expect(orchestratorTerminal(base, 'w')).toBe('seat')
  })

  it('is not working once the newest turn is done, and says nothing it is doing', () => {
    const done = withChanges(base, { row: { put: [row('c', 2, 'turn', 30, { v: 2 })] } })
    const view = threadView('seat')(done)
    expect([view.working, view.doing]).toEqual([false, null])
  })

  it('is working on a turn nobody typed, and not once that one is done', () => {
    const typed = withChanges(initialState(), { row: { put: [row('a', 0, 'turn', 10)] } })
    const woken = withChanges(typed, { row: { put: [row('w', 1, 'notice', 20, { turn: true, working: true }), row('t', 2, 'tool', 21, { state: 'run' })] } })
    let view = threadView('seat')(woken)
    expect([view.working, view.turn, view.doing]).toEqual([true, 'w', 't'])
    // Its end ends the walk, whatever an older turn says; a plain notice after it says nothing about turns.
    const after = withChanges(woken, { row: { put: [
      row('a', 0, 'turn', 10, { v: 2, working: true }), row('w', 1, 'notice', 20, { v: 2, turn: true }), row('n', 3, 'notice', 22),
    ] } })
    view = threadView('seat')(after)
    expect([view.working, view.turn, view.doing]).toEqual([false, null, null])
    // A message waiting to be sent is not a turn, and a turn with no words draws no line.
    const waiting = withChanges(woken, { row: { put: [row('q', 4, 'turn', 30, { note: 'Waiting to send' }), row('w', 1, 'notice', 20, { v: 3, turn: true, working: true, text: '' })] } })
    view = threadView('seat')(waiting)
    expect(view.working).toBe(true)
    expect(view.lines).toEqual(['a', 't', 'q'])
  })

  it('works the rows out again only when rows or landings change', () => {
    const select = threadView('seat')
    const one = select(base)
    const answered = withChanges(base, { need: { drop: ['q1'] } })
    const two = select(answered)
    expect(two.lines.at(-1)).toBe('need:q2')
    expect(two.lines.slice(0, 6)).toEqual(one.lines.slice(0, 6))
    expect(sameThread(one, select(base))).toBe(true)
  })

  it('is the same view after a write to nothing it draws (ov-1824)', () => {
    const select = threadView('seat')
    const one = select(base)
    const drafted = { ...base, ui: { ...base.ui, drafts: { w: { text: 'typing', pasted: [], sending: false, notSent: false } } } }
    const board = withChanges(drafted, { ticket: { put: [{ id: 't', v: 1, key: 'ov-1', title: 'T', group: 'g', since: 0, rank: 0 }] } })
    expect(select(board)).toBe(one)
    const landed = withChanges(board, { landing: { drop: ['l'] } })
    expect(select(landed)).not.toBe(one)
    expect(select(landed).lines).not.toContain('landing:l')
  })

  it('is empty with nothing at all: first run', () => {
    expect(threadView(null)(initialState()).empty).toBe(true)
    expect(orchestratorTerminal(initialState(), 'w')).toBeNull()
  })
})

describe('turns nobody typed (ov-2229)', () => {
  const check = { one: 'Check-in', many: 'check-ins' }
  const task = { one: 'Background task', many: 'background tasks' }
  const quiet = (id: string, ord: number, at: number, of = check): Entity<'row'> => row(id, ord, 'notice', at, { turn: true, quiet: of })
  const words = { one: '{what}, {time}', many: '{n} {what}, {time}', mixed: 'updates' }
  const seen = (...put: Entity<'row'>[]): State => withChanges(initialState(), { row: { put } })

  it('are one line however many are in a row, and only what is between them parts them', () => {
    const state = withChanges(seen(row('p', 0, 'prose', 1), quiet('a', 1, 2), quiet('b', 2, 3, task), row('q', 3, 'turn', 4), quiet('c', 4, 5), quiet('d', 5, 8)),
      { landing: { put: [{ id: 'l', v: 1, text: 'landed', at: 6, time: '00:00', workspace: 'w' }] } })
    const view = threadView('seat')(state)
    expect(view.lines).toEqual(['p', 'a', 'q', 'c', 'landing:l', 'd'])
    expect(view.quiet).toEqual({ a: ['a', 'b'], c: ['c'], d: ['d'] })
  })

  it('keep a run\'s identity until it grows, and the turn they start still works', () => {
    const select = threadView('seat')
    const state = seen(quiet('a', 0, 1), row('p', 1, 'prose', 2), quiet('b', 2, 3))
    const one = select(state)
    const two = select(withChanges(state, { row: { put: [{ ...quiet('c', 3, 4), working: true }] } }))
    expect(two.quiet.a).toBe(one.quiet.a)
    expect(two.quiet.b).toEqual(['b', 'c'])
    expect(two.lines).toEqual(one.lines)
    expect(sameThread(one, two)).toBe(false)
    expect([two.working, two.turn]).toEqual([true, 'c'])
    const three = select(withChanges(state, { row: { put: [row('p', 1, 'prose', 2, { v: 2, text: 'more' })] } }))
    expect(three.quiet).toEqual(one.quiet)
  })

  it('keep their line\'s key as older ones page in above it, so the view and what is open stay', () => {
    const select = threadView('seat')
    const state = seen(quiet('b', 2, 3), row('p', 3, 'prose', 4), quiet('c', 4, 5))
    expect(select(state).lines).toEqual(['b', 'p', 'c'])
    const paged = withChanges(state, { row: { put: [row('o', 0, 'prose', 1), quiet('a', 1, 2)] } })
    expect(select(paged).lines).toEqual(['o', 'b', 'p', 'c'])
    expect(select(paged).quiet).toEqual({ b: ['a', 'b'], c: ['c'] })
    // One more arrives at the end, and the line is still the same one.
    expect(select(withChanges(paged, { row: { put: [quiet('d', 5, 6)] } })).lines).toEqual(['o', 'b', 'p', 'c'])
  })

  it('say what they are and when, by the newest', () => {
    const at = (h: number, m: number): number => new Date(2026, 11, 29, h, m).getTime()
    const time = (ms: number): string => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    const [a, b] = [quiet('a', 0, at(13, 15)), quiet('b', 1, at(13, 45))]
    expect(time(at(13, 45))).toMatch(/45/)
    expect(quietLine([b], words)).toBe(`Check-in, ${time(at(13, 45))}`)
    expect(quietLine([a, b], words)).toBe(`2 check-ins, ${time(at(13, 45))}`)
    expect(quietLine([a, quiet('t', 2, at(13, 50), task)], words)).toBe(`2 updates, ${time(at(13, 50))}`)
    expect(quietLine([{ ...a, at: undefined }], words)).toBe('Check-in')
  })
})

// The workspace just left keeps its topics for a while (sync's `linger`), so both are in the store.
describe('two workspaces in the store', () => {
  const orchestrator = (workspace: string, rank: number): Entity<'agent'> =>
    ({ id: `o-${workspace}`, v: 1, terminal: `seat-${workspace}`, label: 'Orchestrator', glyph: 'run', rank, orchestrator: true, urgent: true, workspace })
  const builder = (workspace: string): Entity<'agent'> =>
    ({ id: `b-${workspace}`, v: 1, terminal: `t-${workspace}`, label: 'B', glyph: 'run', rank: 5, line: 'working', workspace })
  const landing = (workspace: string): Entity<'landing'> => ({ id: `l-${workspace}`, v: 1, text: 'landed', at: 1, time: '00:01', workspace })
  // A first, as the list left a moment ago is.
  const both = withChanges(initialState(), {
    agent: { put: [orchestrator('A', 0), builder('A'), orchestrator('B', 0), builder('B')] },
    landing: { put: [landing('A'), landing('B')] },
  })

  it('draws each workspace only its own questions, and gives the primary to its own', () => {
    const asked = withChanges(both, { need: { put: [need('qa', 1, 'A'), need('qb', 2, 'B'), need('none', 3)] } })
    expect(threadView('seat-A', 'A')(asked).lines).toEqual(['landing:l-A', 'agent:b-A', 'need:qa'])
    expect(threadView('seat-B', 'B')(asked).lines).toEqual(['landing:l-B', 'agent:b-B', 'need:qb'])
    expect(primaryQuestion(() => false, 'A')(asked)).toBe('qa')
    expect(primaryQuestion(() => false, 'B')(asked)).toBe('qb')
    // Another workspace's question, or one in none, leaves a new workspace at first run.
    expect(threadView(null, 'C')(asked).empty).toBe(true)
    expect(primaryQuestion(() => false, 'C')(asked)).toBeNull()
    // A runner with no workspaces: every question is the thread's.
    expect(threadView('seat-A')(asked).lines.filter(line => line.startsWith('need:'))).toEqual(['need:qa', 'need:qb', 'need:none'])
  })

  it('draws and writes to the workspace on show, and no other', () => {
    expect(orchestratorTerminal(both, 'A')).toBe('seat-A')
    expect(orchestratorTerminal(both, 'B')).toBe('seat-B')
    expect(threadView('seat-B', 'B')(both).lines).toEqual(['landing:l-B', 'agent:b-B'])
    expect(orchestratorUrgent('B')(both)?.id).toBe('o-B')
    expect(orchestratorTerminal(both, 'C')).toBeNull()
    expect(threadView(null, 'C')(both).empty).toBe(true)
  })
})

describe('Pasted', () => {
  it('holds what was pasted as the box is edited around it', () => {
    const pasted = new Pasted()
    pasted.edited('Look: ')
    pasted.edited('Look: a\nb\nc', { start: 6, end: 6 }, true)
    pasted.edited('Look: a\nb\nc and more')
    expect(pasted.standing()).toEqual(['a\nb\nc'])
    // Typing inside a paste keeps it a paste; writing over the whole of it forgets it.
    pasted.edited('Look: a\nbb\nc and more', { start: 9, end: 9 })
    expect(pasted.standing()).toEqual(['a\nbb\nc'])
    pasted.edited('Look:  and more', { start: 6, end: 12 })
    expect(pasted.standing()).toEqual([])
  })

  it('carries its ranges to the next edit, as the store holds them', () => {
    const first = new Pasted('Look: ')
    first.edited('Look: a\nb', { start: 6, end: 6 }, true)
    const next = new Pasted('Look: a\nb', first.held)
    next.edited('Look: a\nb and more')
    expect(next.standing()).toEqual(['a\nb'])
  })
})

// ov-1909: the line iOS Safari drew huge, as the orchestrator's transcript holds it (a reply's one `text` block
// before a tool call). Markdown reads nothing in it, so its size was never the parser's.
describe('a lone line between tool calls', () => {
  const LINE = 'The runner restarted, and three tickets are waiting to resume. Checking that they pick back up.'
  it('is one plain paragraph, not a heading', () => {
    expect(isPlain(LINE)).toBe(true)
    expect(parseMarkdown(LINE).map(token => token.type)).toEqual(['paragraph_open', 'inline', 'paragraph_close'])
  })
})
