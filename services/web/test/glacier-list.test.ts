// The virtual list's geometry and Glacier's URL state (ov-1754).

import { describe, expect, it } from 'vitest'

import { Extent } from '../src/client/glacier/components/list/extent'
import { parseRoute, routeUrl } from '../src/client/glacier/route/route'

describe('Extent', () => {
  it('fixed rows: the window covers the view and its overscan', () => {
    const extent = new Extent(36)
    extent.resize(1500)
    expect(extent.total).toBe(54_000)
    expect(extent.window(3600, 720, 360)).toEqual({ start: 90, end: 131 })
    expect(extent.indexAt(1e9)).toBe(1499)
    expect(extent.window(53_900, 720, 0).end).toBe(1500)
  })

  it('measured rows move the rows below them', () => {
    const extent = new Extent(null, 40)
    extent.resize(10_000)
    expect(extent.offsetOf(10)).toBe(400)
    expect(extent.measure(3, 100)).toBe(true)
    expect(extent.measure(3, 100)).toBe(false)
    expect(extent.offsetOf(10)).toBe(460)
    expect(extent.total).toBe(400_060)
    expect(extent.indexAt(460)).toBe(10)
    expect(extent.indexAt(459)).toBe(9)
  })

  it('rows paged in at the start keep the measured heights of the rows after them', () => {
    const extent = new Extent(null, 40)
    extent.resize(3)
    extent.measure(0, 10)
    extent.resize(5, 2)
    expect(extent.heightOf(2)).toBe(10)
    expect(extent.heightOf(0)).toBe(40)
    expect(extent.total).toBe(4 * 40 + 10)
  })

  it('a row added above the last ones leaves every measured height with its own row (ov-1743)', () => {
    const extent = new Extent(null, 40)
    extent.remap([], ['r1', 'r2', 'card'])
    extent.measure(2, 180)
    // A new row arrives above the thread's question card.
    extent.remap(['r1', 'r2', 'card'], ['r1', 'r2', 'r3', 'card'])
    expect(extent.heightOf(3)).toBe(180)
    expect(extent.heightOf(2)).toBe(40)
    expect(extent.total).toBe(3 * 40 + 180)
    // History paged in at the start, and the card answered and gone.
    extent.remap(['r1', 'r2', 'r3', 'card'], ['r0', 'r1', 'r2', 'r3'])
    expect(extent.total).toBe(4 * 40)
  })

  it('carries heights by key wherever rows were added, dropped or moved (ov-1824)', () => {
    const heightsOf = (extent: Extent): number[] => Array.from({ length: extent.length }, (_, i) => extent.heightOf(i))
    const cases: [was: string[], next: string[]][] = [
      [['a', 'b', 'c'], ['x', 'y', 'a', 'b', 'c']], // history
      [['a', 'b', 'c'], ['a', 'b', 'c', 'd']], // a new row
      [['a', 'b', 'c', 'd'], ['a', 'd']], // two gone from the middle
      [['l', 'b', 'c'], ['x', 'l', 'y', 'b', 'c']], // a landing placed again among older rows
      [['a', 'b', 'c', 'd'], ['c', 'x', 'a', 'd']], // moved
      [['a', 'b'], ['x', 'y', 'z']], // another thread
      [['a', 'b'], []],
    ]
    for (const [was, next] of cases) {
      const extent = new Extent(null, 40)
      extent.remap([], was)
      was.forEach((_, i) => extent.measure(i, 100 + i))
      extent.remap(was, next)
      expect(heightsOf(extent)).toEqual(next.map(key => (was.includes(key) ? 100 + was.indexOf(key) : 40)))
      expect(extent.total).toBe(heightsOf(extent).reduce((a, b) => a + b, 0))
    }
  })

  it('reveal scrolls only as far as it must', () => {
    const extent = new Extent(36)
    extent.resize(100)
    expect(extent.reveal(5, 0, 360)).toBe(0)
    expect(extent.reveal(10, 0, 360)).toBe(36)
    expect(extent.reveal(2, 360, 360)).toBe(72)
  })
})

describe('route', () => {
  it('reads and writes what the URL holds, keeping other parameters', () => {
    const url = new URL('https://app.test/?runner=r&workspace=w&view=board&tab=done&ticket=t')
    const route = parseRoute(url)
    expect(route).toEqual({ workspace: 'w', screen: 'board', ticket: 't', tab: 'done', agent: null })
    expect(routeUrl(url, { ...route, tab: null, ticket: null }).search).toBe('?runner=r&workspace=w&view=board')
    const agent = parseRoute(new URL('https://app.test/?view=board&ticket=t&agent=a'))
    expect(agent.agent).toBe('a')
    // The choice goes with its ticket.
    expect(routeUrl(new URL('https://app.test/?view=board&ticket=t&agent=a'), { ...agent, ticket: null }).search).not.toContain('agent')
    expect(parseRoute(new URL('https://app.test/?view=board&agent=a')).agent).toBeNull()
    expect(parseRoute(new URL('https://app.test/?view=nope'))).toMatchObject({ screen: 'board', tab: null })
  })
})
