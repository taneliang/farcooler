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

/// The Board's lines for `tab`: each group's head, then its tickets by rank.
/// O(tickets) per call; `useSelector` with `sameItems` keeps the old array
/// when the lines didn't change, so a ticket's title changing renders its
/// row and not the list.
export function boardLines(state: State, tab: string): BoardLine[] {
  const groups = [...state.server.group.byId.values()].filter(group => group.tab === tab).sort((a, b) => a.order - b.order)
  const by = new Map<string, Entity<'ticket'>[]>(groups.map(group => [group.id, []]))
  for (const ticket of state.server.ticket.byId.values()) by.get(ticket.group)?.push(ticket)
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

/// `boardLines` for `tab` as a selector with its own memory, so each Board
/// makes one. Every store write asks every selector, and a thread opening or
/// paging in history must not sort 1,500 tickets again each time: the lines
/// are worked out again only when the tickets or the groups change.
export function boardView(tab: string): (state: State) => readonly BoardLine[] {
  let held: { ticket: State['server']['ticket']; group: State['server']['group']; lines: readonly BoardLine[] } | null = null
  return state => {
    const { ticket, group } = state.server
    if (!held || held.ticket !== ticket || held.group !== group) held = { ticket, group, lines: boardLines(state, tab) }
    return held.lines
  }
}

export const groupOf = (id: string) => (state: State): Entity<'group'> | undefined => state.server.group.byId.get(id)

export const ticketOf = (id: string) => (state: State): Entity<'ticket'> | undefined => state.server.ticket.byId.get(id)

/// A thread's row ids, oldest first.
export function threadRows(state: State, thread: string): string[] {
  const rows: Entity<'row'>[] = []
  for (const row of state.server.row.byId.values()) if (row.thread === thread) rows.push(row)
  rows.sort((a, b) => a.ord - b.ord)
  return rows.map(row => row.id)
}

export const rowOf = (id: string) => (state: State): Entity<'row'> | undefined => state.server.row.byId.get(id)
