// A ticket's page (ov-1757), without a browser: the Activity's lines from two
// histories that reach back to different times, and the `ticket` topic, which
// is read on open and on its own event, and keeps the older notes it has
// paged in.

import { describe, expect, it } from 'vitest'

import type { Changes, Entity, Message } from '@farcooler/glacier-core/protocol/messages'
import { PushTransport, type Delay } from '@farcooler/glacier-core/protocol/push'
import { activityView } from '@farcooler/glacier-core/select/ticket'
import { applyChanges, initialState, type State } from '@farcooler/glacier-core/store/store'
import { runnerLink, type LinkedRunner } from '../src/client/glacier-link'

const row = (id: string, ord: number, at?: number, extra: Partial<Entity<'row'>> = {}): Entity<'row'> =>
  ({ id, v: 1, thread: 't', ord, kind: 'prose', text: id, ...(at === undefined ? {} : { at }), ...extra })
const note = (id: string, at: number, ticket = 'x'): Entity<'note'> => ({ id, v: 1, ticket, at, text: id })
const topics = { ticket: 'ticket:x', thread: 'thread:t' }
const state = (changes: Changes, more: { rows?: string; notes?: string } = {}): State => {
  const first = initialState()
  const topic = (more: string | null) => ({ status: 'live', cursor: '1', more }) as never
  return {
    ...first, server: applyChanges(first.server, changes),
    topics: { 'ticket:x': topic(more.notes ?? null), 'thread:t': topic(more.rows ?? null) },
  }
}
const view = (changes: Changes, more?: { rows?: string; notes?: string }) => activityView('x', 't', topics)(state(changes, more))

describe('activityView', () => {
  const changes: Changes = {
    row: { put: [row('r1', 1, 10), row('r2', 2), row('r3', 3, 30), row('other', 0, 5, { thread: 'u' })] },
    note: { put: [note('n0', 5), note('n1', 20), note('n2', 40), note('else', 21, 'y')] },
  }

  it('puts rows and this ticket\'s notes in the order they happened', () => {
    expect(view(changes).lines).toEqual(['note:n0', 'r1', 'r2', 'note:n1', 'r3', 'note:n2'])
    expect(view(changes).older).toBeNull()
  })

  it('holds back what is older than the history that starts latest, and pages that one', () => {
    const rows = view(changes, { rows: '1' })
    expect(rows.lines).toEqual(['r1', 'r2', 'note:n1', 'r3', 'note:n2'])
    expect(rows.older).toBe('rows')
    const notes = view({ ...changes, note: { put: [note('n1', 20), note('n2', 40)] } }, { notes: 'n1' })
    expect(notes.lines).toEqual(['note:n1', 'r3', 'note:n2'])
    expect(notes.older).toBe('notes')
  })

  it('folds the turns nobody typed as the thread does, and a note between them parts them (ov-2229)', () => {
    const quiet = { kind: 'notice', turn: true, quiet: { one: 'Check-in', many: 'check-ins' } } as const
    const folded = view({ row: { put: [row('a', 1, 10, quiet), row('b', 2, 12, quiet), row('c', 3, 30, quiet)] }, note: { put: [note('n', 20)] } })
    expect(folded.lines).toEqual(['a', 'note:n', 'c'])
    expect(folded.quiet).toEqual({ a: ['a', 'b'], c: ['c'] })
  })

  it('makes one line of the runner\'s moves in a row, keyed by the first, and leaves the rest apart (ov-2270)', () => {
    const moved = (id: string, at: number): Entity<'note'> => ({ ...note(id, at), quiet: true, moved: true })
    const view = activityView('x', 't', topics)
    const first = state({ note: { put: [note('a', 1), moved('m1', 2), moved('m2', 3), note('b', 4), moved('m3', 5)] } })
    expect(view(first).lines).toEqual(['note:a', 'note:m1', 'note:b', 'note:m3'])
    expect(view(first).moves).toEqual({ 'note:m1': ['note:m1', 'note:m2'], 'note:m3': ['note:m3'] })
    // Older moves paged in keep the line's key, so it stays open.
    const older = view(state({ note: { put: [moved('m0', 1.5), note('a', 1), moved('m1', 2), moved('m2', 3)] } }))
    expect(older.moves['note:m1']).toEqual(['note:m0', 'note:m1', 'note:m2'])
  })

  it('says the running call as the last line, not as a row', () => {
    const working = view({ row: { put: [row('turn', 1, 10, { kind: 'turn', turn: true, working: true }), row('call', 2, 11, { kind: 'tool', text: 'chat.css', doing: 'Editing chat.css', state: 'run' })] } })
    expect(working).toMatchObject({ lines: ['turn'], working: true, turn: 'turn', doing: 'Editing chat.css' })
  })
})

describe('the ticket topic', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  const delay: Delay = { after: () => () => {} }

  it('is read on open and on its own event, and a read of the newest notes keeps the older ones', async () => {
    let hear: ((json: string) => void) | undefined
    let reads = 0
    let newest = [note('n3', 30), note('n2', 20)]
    const runner = {
      subscribe: (listener: (json: string) => void) => { hear = listener },
      terminals: async () => '[]', needsYou: async () => '{"items":[]}', boardSummary: async () => '{}', answer: async () => {}, answerDecision: async () => {},
      glacierTicket: async () => { reads++; return JSON.stringify({ changes: { page: { put: [{ id: 'x', v: 1 }] }, note: { put: newest } }, more: 'n2' }) },
      glacierNotes: async () => JSON.stringify({ changes: { note: { put: [note('n1', 10)] } }, more: null }),
    } as unknown as LinkedRunner
    const none = () => '{"changes":{}}'
    const transport = new PushTransport(delay)
    transport.connect(runnerLink(runner, { agents: none, needs: none, board: none, reads: () => '{"first":[],"tabs":{}}' }))
    const got: Message[] = []
    transport.open({ kind: 'ticket', id: 'x' }, null, message => got.push(message))
    await settle()
    expect(got.map(m => m.type)).toEqual(['snapshot'])
    const page = await transport.older({ kind: 'ticket', id: 'x' }, 'n2')
    expect(page.more).toBeNull()

    hear!(JSON.stringify({ kind: 'task_changed', task: 'y' }))
    hear!(JSON.stringify({ kind: 'plan_changed' }))
    await settle()
    expect(reads).toBe(1)

    newest = [note('n4', 40), note('n3', 30)]
    hear!(JSON.stringify({ kind: 'task_changed', task: 'x' }))
    await settle()
    expect(reads).toBe(2)
    const last = got.at(-1) as Extract<Message, { type: 'delta' }>
    expect(last.type).toBe('delta')
    expect(last.changes.note?.put?.map(n => n.id)).toEqual(['n4'])
    expect(last.changes.note?.drop ?? []).toEqual([])
  })
})
