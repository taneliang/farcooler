// The runner's tickets as the page holds them (src/client/ticket-book.ts,
// ov-1613): read once, asked many times, and read again as they age.

import { describe, expect, it } from 'vitest'

import { TicketBook } from '../src/client/ticket-book'

function setup() {
  const state = { now: 0, reads: 0, fails: false, up: true }
  const runner = {
    ticketIndex: async () => {
      if (state.fails) throw new Error('closed')
      return `index-${++state.reads}`
    },
  }
  let current = runner
  const book = new TicketBook(
    () => (state.up ? current : null),
    (index, lines) => JSON.stringify([{ title: index, line: 0, key: lines[0] }]),
    () => state.now,
  )
  const title = async () => (await book.hits(['ov-1']))[0]!.title
  const replace = () => (current = { ...runner })
  return { state, title, replace }
}

const settled = () => new Promise(resolve => setTimeout(resolve, 0))

describe('the tickets a terminal asks about', () => {
  it('reads the boards once for questions asked together, and again only as they age', async () => {
    const { state, title } = setup()
    expect(await Promise.all([title(), title()])).toEqual(['index-1', 'index-1'])
    state.now = 29_000
    expect(await title()).toBe('index-1')
    expect(state.reads).toBe(1)
  })

  it('answers at once from a recent read while it reads again', async () => {
    const { state, title } = setup()
    await title()
    state.now = 60_000
    expect(await title()).toBe('index-1')
    await settled()
    expect(await title()).toBe('index-2')
  })

  it('waits for a new read once the old one is too old to show', async () => {
    const { state, title } = setup()
    await title()
    state.now = 6 * 60_000
    expect(await title()).toBe('index-2')
  })

  it('never answers one connection from another’s read, and says when it cannot read', async () => {
    const { state, title, replace } = setup()
    await title()
    replace()
    expect(await title()).toBe('index-2')
    state.up = false
    await expect(title()).rejects.toThrow('closed')
    state.up = true
    state.fails = true
    replace()
    await expect(title()).rejects.toThrow('closed')
    state.fails = false
    expect(await title()).toBe('index-3')
  })
})
