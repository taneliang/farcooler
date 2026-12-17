// The old pages' history (workspace-history.ts) over a fake window: what the
// address holds of an open ticket survives a write, a reload and the frame's
// own move.

import { afterEach, describe, expect, it, vi } from 'vitest'

import { WorkspaceHistory, type Route } from '../src/client/workspace-history'

afterEach(() => vi.unstubAllGlobals())

const open = (href: string): { history: WorkspaceHistory; at(): URLSearchParams } => {
  const location = { href, get search() { return new URL(this.href).search } }
  const write = (state: unknown, _title: string, url: string): void => {
    location.href = new URL(url, location.href).href
    history.state = state
  }
  const history = { state: null as unknown, pushState: write, replaceState: write }
  const win = { location, history, addEventListener() {}, dispatchEvent() {} }
  for (const [name, value] of Object.entries({ window: win, location, history })) vi.stubGlobal(name, value)
  const fallback: Route = { space: 'w', page: 'terminals', tab: 'terminals' }
  return { history: new WorkspaceHistory('s', 'r', fallback, route => route, () => {}), at: () => new URL(location.href).searchParams }
}

describe('a ticket\'s chosen agent in the address (ov-1757)', () => {
  it('is read from a link and kept as the page writes the entry again', () => {
    const { history, at } = open('https://app.test/?runner=r&workspace=w&view=board&ticket=t&tab=terminal&agent=b')
    expect(history.route).toMatchObject({ boardTask: 't', boardTab: 'terminal', boardAgent: 'b' })
    expect(at().get('agent')).toBe('b')
  })

  it('another agent of the same ticket is another place, and the Board has none', () => {
    const { history, at } = open('https://app.test/?runner=r&workspace=w&view=board&ticket=t&agent=b')
    history.navigate({ space: 'w', page: 'board', tab: 'board', boardTask: 't', boardAgent: 'a' })
    expect(at().get('agent')).toBe('a')
    history.navigate({ space: 'w', page: 'board', tab: 'board' })
    expect(at().has('agent')).toBe(false)
  })
})
