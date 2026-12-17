// Links a person can read (src/client/readable-links.ts, ov-1885): each kind
// of name, found and written, and what the page's history holds.

import { describe, expect, it } from 'vitest'

import { findRunners, findSpace, findTerminal, findWorktree, ReadableLinks, slug, type NamedRunner } from '../src/client/readable-links'

const id = (n: number, end = 'aaaaaaaa') => `0199000${n}-0000-7000-8000-0000${end}`
const STUDIO = id(1)
const OTHER = id(2)
const MAIN = id(3, '0000000c')
const BILLING = id(4, '000000fc')
const TREE = id(5, '0000beef')
const PANE = id(6, '3f9a21c0')
const TICKET = id(7, '00001885')

const runner = (id: string, name: string | null, extra: Partial<NamedRunner> = {}): NamedRunner => ({ id, label: name ?? 'saved', name, installId: id === STUDIO ? '3f9a21c0' : '77aa00bb', ...extra })

/// A window whose history works as a browser's does.
function page(href: string) {
  const entries: { url: string; state: unknown }[] = [{ url: href, state: null }]
  let at = 0
  const win = {
    location: { get href() { return entries[at].url } },
    history: {
      get state() { return entries[at].state },
      pushState(state: unknown, _: string, url: string) { entries.splice(++at); entries.push({ url, state }) },
      replaceState(state: unknown, _: string, url: string) { entries[at] = { url, state } },
      back() { at-- },
    },
    addEventListener() {},
    removeEventListener() {},
  }
  return { win, links: new ReadableLinks(() => win), at: () => new URL(entries[at].url).search }
}

const inventory = (extra: object = {}) => JSON.stringify({
  workspaces: [{ id: MAIN, prefix: 'ov' }, { id: BILLING, prefix: 'pay', former: ['bil'] }],
  worktrees: [{ id: TREE, name: 'ov-1885-links', workspace: MAIN }],
  terminals: [{ id: PANE }],
  ...extra,
})
const keys = (found: Record<string, { id: string; key: string; workspace: string | null }> = {}) => {
  const asked: string[] = []
  return { asked, ticketByKey: async (key: string) => { asked.push(key); return JSON.stringify(found[key.toLowerCase()] ?? null) } }
}

describe('a runner’s name', () => {
  it.each([['carson', 'carson'], ['This Mac', 'this-mac'], ['build_box-2', 'build_box-2'], ['日本', ''], ['Ünal', '-nal']])('reads %s as %s', (name, word) => {
    expect(slug(name)).toBe(word)
  })

  it('finds its UUID first, then its current name, then the name it was saved by', () => {
    const renamed = runner(STUDIO, 'attic', { label: 'studio' })
    const other = runner(OTHER, 'carson')
    expect(findRunners([renamed, other], STUDIO.toUpperCase())).toEqual([renamed])
    expect(findRunners([renamed, other], 'Attic')).toEqual([renamed])
    expect(findRunners([renamed, other], 'studio')).toEqual([renamed])
    // Another runner is called that now.
    const taken = runner(OTHER, 'studio')
    expect(findRunners([renamed, taken], 'studio')).toEqual([taken])
    expect(findRunners([renamed, other], 'nothing')).toEqual([])
  })

  it('gives both of two with one name, and each by its install ID', () => {
    const a = runner(STUDIO, 'studio')
    const b = runner(OTHER, 'Studio')
    expect(findRunners([a, b], 'studio')).toEqual([a, b])
    expect(findRunners([a, b], 'studio-77aa00bb')).toEqual([b])
    const { links } = page('https://app.test/')
    links.named([a, b])
    expect(links.readable(new URL(`https://app.test/?runner=${STUDIO}`)).search).toBe('?runner=studio-3f9a21c0')
    // Nobody is picked for an ambiguous one.
    expect(links.exact(new URL('https://app.test/?runner=studio')).search).toBe('?runner=studio')
  })

  it('is its install ID when no letter is left, and its UUID while its name isn’t known', () => {
    const { links } = page('https://app.test/')
    links.named([runner(STUDIO, '日本'), runner(OTHER, null, { label: 'old name' })])
    expect(links.readable(new URL(`https://app.test/?runner=${STUDIO}`)).search).toBe('?runner=3f9a21c0')
    expect(links.readable(new URL(`https://app.test/?runner=${OTHER}`)).search).toBe(`?runner=${OTHER}`)
  })
})

describe('what is on a runner', () => {
  const spaces = [{ id: MAIN, prefix: 'ov' }, { id: BILLING, prefix: 'pay', former: ['bil'] }]

  it('finds a workspace by prefix, and by one it had until another takes it', () => {
    expect(findSpace(spaces, 'OV')?.id).toBe(MAIN)
    expect(findSpace(spaces, 'bil')?.id).toBe(BILLING)
    expect(findSpace([{ id: MAIN, prefix: 'bil' }, spaces[1]], 'bil')?.id).toBe(MAIN)
    expect(findSpace(spaces, 'fc')).toBeUndefined()
  })

  it('finds a worktree by name in the link’s workspace, and neither of two that share one', () => {
    const trees = [{ id: TREE, name: 'docs', workspace: MAIN }, { id: PANE, name: 'docs', workspace: BILLING }]
    expect(findWorktree(trees, 'docs', MAIN)?.id).toBe(TREE)
    expect(findWorktree(trees, 'Docs', BILLING)?.id).toBe(PANE)
    expect(findWorktree(trees, 'docs', null)).toBeUndefined()
    expect(findWorktree(trees, '0000beef', null)?.id).toBe(TREE)
    const { links } = page('https://app.test/')
    links.connected(STUDIO)
    links.inventory(inventory({ worktrees: [{ id: TREE, name: 'docs', workspace: MAIN }, { id: PANE, name: 'docs', workspace: MAIN }] }))
    expect(links.readable(new URL(`https://app.test/?workspace=${MAIN}&worktree=${TREE}`)).search).toBe('?workspace=ov&worktree=0000beef')
  })

  it('finds a terminal by its short ID, unless two have it', () => {
    const twin = id(8, '3f9a21c0')
    expect(findTerminal([{ id: PANE }], '3F9A21C0')?.id).toBe(PANE)
    expect(findTerminal([{ id: PANE }, { id: twin }], '3f9a21c0')).toBeUndefined()
    const { links } = page('https://app.test/')
    links.connected(STUDIO)
    // A ticket's agent is a terminal too (ov-1757).
    links.inventory(inventory({ terminals: [{ id: PANE }] }))
    expect(links.readable(new URL(`https://app.test/?agent=${PANE}`)).search).toBe('?agent=3f9a21c0')
    expect(links.exact(new URL('https://app.test/?agent=3f9a21c0')).searchParams.get('agent')).toBe(PANE)
    links.inventory(inventory({ terminals: [{ id: PANE }, { id: twin }] }))
    expect(links.readable(new URL(`https://app.test/?terminal=${PANE}`)).search).toBe(`?terminal=${PANE}`)
  })
})

describe('the page’s address', () => {
  it('opens a readable link, holding UUIDs and showing names', async () => {
    const { win, links, at } = page('https://app.test/?runner=Studio&workspace=bil&view=board&ticket=BIL-7')
    links.named([runner(STUDIO, 'studio')])
    const params = await links.open(STUDIO, inventory(), keys({ 'bil-7': { id: TICKET, key: 'pay-7', workspace: BILLING } }))
    expect([params.get('runner'), params.get('workspace'), params.get('ticket')]).toEqual([STUDIO, BILLING, TICKET])
    // A former prefix and a former key are written as they are now.
    expect(at()).toBe('?runner=studio&workspace=pay&view=board&ticket=pay-7')
    expect(new URL(links.here()).searchParams.get('ticket')).toBe(TICKET)
    expect((win.history.state as { exact: string }).exact).toContain(TICKET)
  })

  it('opens a UUID link to the same thing, asking for no key', async () => {
    const { links, at } = page(`https://app.test/?runner=${STUDIO}&workspace=${MAIN}&view=board&ticket=${TICKET}`)
    const runnerKeys = keys()
    const params = await links.open(STUDIO, inventory(), runnerKeys)
    expect([params.get('workspace'), params.get('ticket')]).toEqual([MAIN, TICKET])
    expect(runnerKeys.asked).toEqual([])
    // What isn't known yet stays a UUID, and is said once it is.
    expect(at()).toBe(`?runner=${STUDIO}&workspace=ov&view=board&ticket=${TICKET}`)
    links.ticket(TICKET, 'ov-1885')
    links.named([runner(STUDIO, 'studio')])
    expect(at()).toBe('?runner=studio&workspace=ov&view=board&ticket=ov-1885')
  })

  it('finds the workspace of a link that names only a ticket', async () => {
    const { links } = page(`https://app.test/?runner=${STUDIO}&view=board&ticket=ov-1885`)
    const params = await links.open(STUDIO, inventory(), keys({ 'ov-1885': { id: TICKET, key: 'ov-1885', workspace: MAIN } }))
    expect(params.get('workspace')).toBe(MAIN)
  })

  it('leaves a word that names nothing, and falls back to nothing', async () => {
    const { links, at } = page(`https://app.test/?runner=${STUDIO}&workspace=gone&terminal=12345678&ticket=ov-9`)
    const params = await links.open(STUDIO, inventory(), keys())
    expect([params.get('workspace'), params.get('terminal'), params.get('ticket')]).toEqual(['gone', '12345678', 'ov-9'])
    expect(at()).toContain('workspace=gone')
  })

  it('keeps the UUID of a ticket whose old key has no prefix', () => {
    const { links } = page('https://app.test/')
    links.ticket(TICKET, '-3')
    expect(links.readable(new URL(`https://app.test/?ticket=${TICKET}`)).search).toBe(`?ticket=${TICKET}`)
  })

  it('goes back to the same workspace after its prefix went to another', async () => {
    const { win, links, at } = page(`https://app.test/?runner=${STUDIO}&workspace=ov`)
    await links.open(STUDIO, inventory(), keys())
    links.move({ depth: 1 }, `https://app.test/?runner=${STUDIO}&workspace=${BILLING}`, true)
    expect(at()).toContain('workspace=pay')
    links.inventory(inventory({ workspaces: [{ id: MAIN, prefix: 'new' }, { id: BILLING, prefix: 'ov' }] }))
    expect(at()).toContain('workspace=ov')
    win.history.back()
    expect(links.here().searchParams.get('workspace')).toBe(MAIN)
  })

  it('never reads another runner’s link with this one’s names', async () => {
    const { links } = page(`https://app.test/?runner=${STUDIO}`)
    await links.open(STUDIO, inventory(), keys())
    expect(links.exact(new URL(`https://app.test/?runner=${OTHER}&workspace=ov`)).searchParams.get('workspace')).toBe('ov')
  })

  it('gives the frame UUIDs to read and a readable link to show', async () => {
    const { links, at } = page(`https://app.test/?runner=${STUDIO}&workspace=ov&view=board`)
    await links.open(STUDIO, inventory(), keys())
    links.ticket(TICKET, 'ov-1885')
    links.frame.history.pushState({ depth: 1 }, '', `https://app.test/?runner=${STUDIO}&workspace=${MAIN}&view=board&ticket=${TICKET}`)
    expect(at()).toContain('workspace=ov&view=board&ticket=ov-1885')
    expect(links.frame.location.href).toContain(TICKET)
    expect(links.frame.history.state).toMatchObject({ depth: 1 })
  })
})
