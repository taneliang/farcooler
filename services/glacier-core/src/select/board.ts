/// The Board's and the thread's selectors: plain functions of `State`, with
/// no React, so a unit test calls them directly. A list selector returns ids
/// (and group heads), never entities; each row selects its own entity.
///
/// Which group a ticket is in, what a group is called and which tab it is on
/// are the core's (R-112): these only order what it sent.

import type { Entity } from '../protocol/messages'
import type { State } from '../store/store'

/// One line of the Board's list: a group's head or a ticket, by id.
export type BoardLine = `head:${string}` | `ticket:${string}`

/// The Board's tabs, in order, each with its name.
export function boardTabs(state: State): { id: string; title: string }[] {
  const groups = [...state.server.group.byId.values()].sort((a, b) => a.order - b.order)
  const tabs: { id: string; title: string }[] = []
  for (const group of groups) if (!tabs.some(tab => tab.id === group.tab)) tabs.push({ id: group.tab, title: group.tabTitle })
  return tabs
}

export const sameTabs = (a: { id: string; title: string }[], b: { id: string; title: string }[]): boolean =>
  a.length === b.length && a.every((tab, i) => tab.id === b[i].id && tab.title === b[i].title)

/// Whether a ticket is on `workspace`'s Board. A workspace left a moment ago
/// keeps its topics open a while (sync's `linger`), and its tickets with them.
const on = (ticket: Entity<'ticket'>, workspace: string): boolean => !ticket.workspace || ticket.workspace === workspace

/// The tickets Needs you asks about on the runner in front, or null until that list has been read.
function asked(state: State): ReadonlySet<string> | null {
  if (!listed(state)) return null
  const ids = new Set<string>()
  for (const need of state.server.need.byId.values()) if (need.task && !need.runner) ids.add(need.task)
  return ids
}

const listed = (state: State): boolean => (state.topics.needs?.status ?? 'opening') !== 'opening'

/// The group a ticket is drawn under: the core's `calm` one, which it has once its question is answered or while it is
/// in review, unless Needs you lists something about it. A ticket with no `calm` one stays where it is, listed or not:
/// a run stopped at a provider's limit has no item of its own, and nobody has answered it (ov-2039).
const groupIn = (ticket: Entity<'ticket'>, asks: ReadonlySet<string> | null): string =>
  ticket.calm && asks && !asks.has(ticket.id) ? ticket.calm.group : ticket.group

/// The Board's lines for `tab` of `workspace`: each group's head, then its tickets by rank.
/// O(tickets) per call; `useSelector` with `sameItems` keeps the old array
/// when the lines didn't change, so a ticket's title changing renders its
/// row and not the list.
export function boardLines(state: State, tab: string, workspace: string): BoardLine[] {
  const groups = [...state.server.group.byId.values()].filter(group => group.tab === tab).sort((a, b) => a.order - b.order)
  const by = new Map<string, Entity<'ticket'>[]>(groups.map(group => [group.id, []]))
  const asks = asked(state)
  for (const ticket of state.server.ticket.byId.values()) if (on(ticket, workspace)) by.get(groupIn(ticket, asks))?.push(ticket)
  const lines: BoardLine[] = []
  for (const group of groups) {
    const tickets = by.get(group.id)!
    if (!tickets.length) continue
    tickets.sort((a, b) => a.rank - b.rank)
    lines.push(`head:${group.id}`)
    for (const ticket of tickets) lines.push(`ticket:${ticket.id}`)
  }
  return lines
}

/// How many tickets each of `tab`'s groups holds, for its head. One pass
/// over the tickets; `sameCounts` keeps the old object when no count moved.
export function groupCounts(state: State, tab: string, workspace: string): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const group of state.server.group.byId.values()) if (group.tab === tab) counts[group.id] = 0
  const asks = asked(state)
  for (const ticket of state.server.ticket.byId.values()) {
    const group = groupIn(ticket, asks)
    if (group in counts && on(ticket, workspace)) counts[group]++
  }
  return counts
}

export function sameCounts(a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key])
}

/// `work` as a selector with its own memory, worked out again only when the
/// tickets, the groups or what Needs you asks change. Every store write asks every selector, and a
/// thread opening or paging in history must not sort 1,500 tickets again each
/// time.
function held<T>(work: (state: State) => T): (state: State) => T {
  let was: { ticket: State['server']['ticket']; group: State['server']['group']; need: State['server']['need']; listed: boolean; value: T } | null = null
  return state => {
    const { ticket, group, need } = state.server
    const known = listed(state)
    if (!was || was.ticket !== ticket || was.group !== group || was.need !== need || was.listed !== known) was = { ticket, group, need, listed: known, value: work(state) }
    return was.value
  }
}

/// `boardLines` and `groupCounts` as such selectors; each Board makes its own.
export const boardView = (tab: string, workspace: string): ((state: State) => readonly BoardLine[]) =>
  held(state => boardLines(state, tab, workspace))

export const countsView = (tab: string, workspace: string): ((state: State) => Readonly<Record<string, number>>) =>
  held(state => groupCounts(state, tab, workspace))

export const groupOf = (id: string) => (state: State): Entity<'group'> | undefined => state.server.group.byId.get(id)

/// A ticket as its row draws it: with its `calm` glyph and tooltip while it is in its `calm` group.
/// The selector remembers the calm one it made, so a row draws again only when its ticket changes.
export const ticketOf = (id: string): ((state: State) => Entity<'ticket'> | undefined) => {
  let was: { ticket: Entity<'ticket'>; calm: Entity<'ticket'> } | null = null
  return state => {
    const ticket = state.server.ticket.byId.get(id)
    if (!ticket?.calm || !listed(state)) return ticket
    for (const need of state.server.need.byId.values()) if (need.task === id && !need.runner) return ticket
    if (was?.ticket !== ticket) was = { ticket, calm: { ...ticket, ...ticket.calm } }
    return was.calm
  }
}

/// A search result as its row draws it: the Board's own ticket where it holds one, else the one the search read,
/// which is how a closed ticket is drawn (ov-2208).
export const resultOf = (id: string) => {
  const held = ticketOf(id)
  return (state: State): Entity<'ticket'> | undefined => held(state) ?? state.server.found.byId.get(id)
}

/// A thread's row ids, oldest first.
export function threadRows(state: State, thread: string): string[] {
  const rows: Entity<'row'>[] = []
  for (const row of state.server.row.byId.values()) if (row.thread === thread) rows.push(row)
  rows.sort((a, b) => a.ord - b.ord)
  return rows.map(row => row.id)
}

export const rowOf = (id: string) => (state: State): Entity<'row'> | undefined => state.server.row.byId.get(id)
