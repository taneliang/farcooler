// The palette's tickets (ov-1897): which the words typed find, and how the
// link reads them: the whole board once, then only what changed.

import { describe, expect, it } from 'vitest'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { PushTransport } from '@farcooler/glacier-core/protocol/push'
import { Store } from '@farcooler/glacier-core/store/store'
import { Sync } from '@farcooler/glacier-core/sync/sync'
import { findTickets, MOST, searchable } from '@farcooler/glacier-core/select/search'
import { runnerLink, type LinkedRunner } from '../src/client/glacier-link'

const ticket = (n: number, title: string, since = n): Entity<'ticket'> =>
  ({ id: `id${n}`, v: 1, key: `ov-${n}`, title, group: 'done', since, rank: 0 })

const index = searchable([ticket(1800, 'Search tickets'), ticket(180, 'Café board: invoice export'), ticket(18, 'Old invoice page'),
  ticket(1897, 'Glacier search'), ticket(7, 'After ov-18, the invoice')])
const keys = (query: string) => {
  const { byKey, byTitle } = findTickets(index, query)
  return [byKey.map(t => t.key), byTitle.map(t => t.key)]
}

describe('finding a ticket', () => {
  it('lists the whole key first, then keys that start with it, then titles that say it', () => {
    expect(keys('OV-18')).toEqual([['ov-18', 'ov-180', 'ov-1800', 'ov-1897'], ['ov-7']])
    expect(keys('ov-1897')).toEqual([['ov-1897'], []])
  })

  it('finds a key by its digits alone where asked, the whole number first, as the app\'s Board does', () => {
    const found = (query: string) => findTickets(index, query, MOST, true).byKey.map(t => t.key)
    expect(found('18')).toEqual(['ov-18', 'ov-180', 'ov-1800', 'ov-1897'])
    expect(found('1897')).toEqual(['ov-1897'])
    expect(keys('1897')).toEqual([[], []])
  })

  it('orders a number\'s keys by the number across prefixes, before the most are cut', () => {
    const other = (n: number): Entity<'ticket'> => ({ ...ticket(n, 'Moved in'), id: `f${n}`, key: `farcooler-${n}` })
    const mixed = searchable([ticket(210, 'a'), ticket(211, 'b'), other(21), ticket(2167, 'c')])
    expect(findTickets(mixed, '21', MOST, true).byKey.map(t => t.key)).toEqual(['farcooler-21', 'ov-210', 'ov-211', 'ov-2167'])
    expect(findTickets(mixed, '21', 1, true).byKey.map(t => t.key)).toEqual(['farcooler-21'])
  })

  it('takes title words in any order, with case and accents aside, the latest moved first', () => {
    expect(keys('invoice')).toEqual([[], ['ov-180', 'ov-18', 'ov-7']])
    expect(keys('  export   cafe ')).toEqual([[], ['ov-180']])
    expect(keys('invoice glacier')).toEqual([[], []])
    expect(keys('  ')).toEqual([[], []])
  })

  it('lists no more than the most', () => {
    const many = searchable(Array.from({ length: 200 }, (_, i) => ticket(i, 'the same words')))
    expect(findTickets(many, 'ov-1').byKey.length).toBe(MOST)
    expect(findTickets(many, 'same').byTitle.length).toBe(MOST)
  })
})

describe('the search topic', () => {
  it('reads the whole board once, then only what changed, also after the palette was closed', async () => {
    const rows = new Map([['a', { id: 'a', key: 'ov-1', title: 'One' }], ['b', { id: 'b', key: 'ov-2', title: 'Two' }]])
    const asked: unknown[] = []
    let changed: string[] = []
    let removed: string[] = []
    let readAgain = false
    let hear: ((json: string) => void) | undefined
    const runner: LinkedRunner = {
      subscribe: listener => { hear = listener },
      terminals: async () => '[]',
      needsYou: async () => '{"items":[]}',
      boardSummary: async (_workspace, text) => {
        const read = JSON.parse(text) as { since?: number }
        asked.push(read)
        const summaries = read.since === undefined ? [...rows.values()] : readAgain ? [] : changed.map(id => rows.get(id)!)
        const out = { summaries, revision: 5 + asked.length, next: null, removed: read.since === undefined ? [] : removed, readAgain: read.since !== undefined && readAgain }
        changed = []
        removed = []
        return JSON.stringify(out)
      },
    }
    const project = {
      agents: () => '{"changes":{}}', needs: () => '{"changes":{}}', reads: () => '{"first":[],"tabs":{}}',
      board: (text: string) => {
        const { summaries, drop } = JSON.parse(text) as { summaries: { id: string; key: string; title: string }[]; drop: string[] }
        const put = summaries.map(row => ({ ...row, v: row.title.length * 100 + row.title.charCodeAt(0), group: 'done', since: 1, rank: 0 }))
        return JSON.stringify({ changes: { ticket: { put, drop } } })
      },
    }
    const settle = () => new Promise(resolve => setTimeout(resolve, 0))
    const store = new Store()
    const transport = new PushTransport({ after: () => () => {} })
    transport.connect(runnerLink(runner, project))
    const sync = new Sync(store, transport, { linger: 0 })
    const found = () => [...store.read().server.found.byId.values()].map(t => t.title).sort()

    let close = sync.want({ kind: 'search', workspace: 'w' })
    await settle()
    expect(found()).toEqual(['One', 'Two'])
    expect(asked).toEqual([{}])
    expect(store.read().server.ticket.byId.size, 'the Board is left alone').toBe(0)

    rows.set('a', { id: 'a', key: 'ov-1', title: 'Renamed' })
    changed = ['a']
    removed = ['b']
    hear!(JSON.stringify({ kind: 'task_changed', workspace: 'w' }))
    await settle()
    expect(asked.slice(1)).toEqual([{ since: 6 }])
    expect(found()).toEqual(['Renamed'])

    close()
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(found()).toEqual([])
    close = sync.want({ kind: 'search', workspace: 'w' })
    await settle()
    expect(asked.slice(2)).toEqual([{ since: 7 }])
    expect(found()).toEqual(['Renamed'])

    readAgain = true
    rows.delete('a')
    hear!(JSON.stringify({ kind: 'task_changed', workspace: 'w' }))
    await settle()
    expect(asked.slice(3)).toEqual([{ since: 8 }, {}])
    expect(found()).toEqual(['Two'])
    close()
    sync.dispose()
  })
})
