/// The Board's and the thread's selectors: plain functions of `State`, with
/// no React, so a unit test calls them directly. A list selector returns ids
/// (and group heads), never entities; each row selects its own entity.

import type { Entity, TicketStatus } from '../protocol/messages'
import type { State } from '../store/store'

/// The Board's groups, in the order you act on them (ov-1751 §3, Board),
/// and its two tabs.
export type BoardTab = 'active' | 'backlog' | 'done'

interface Group {
  id: string
  title: string
  statuses: readonly TicketStatus[]
}

export const BOARD_GROUPS: Readonly<Record<BoardTab, readonly Group[]>> = Object.freeze({
  active: Object.freeze([
    { id: 'needs', title: 'Needs you', statuses: ['needs_decision'] },
    { id: 'progress', title: 'In progress', statuses: ['in_progress', 'in_review'] },
    { id: 'next', title: 'Up next', statuses: ['todo'] },
  ] as const),
  backlog: Object.freeze([{ id: 'backlog', title: 'Backlog', statuses: ['backlog'] }] as const),
  done: Object.freeze([{ id: 'done', title: 'Done', statuses: ['done', 'cancelled'] }] as const),
})

/// One line of the Board's list: a group head or a ticket, by id.
export type BoardLine = `head:${string}` | `ticket:${string}`

/// The Board's lines for `tab`: each group's head, then its tickets by rank
/// (newest first in Done). O(tickets) per call; `useSelector` with
/// `sameItems` keeps the old array when the lines didn't change, so a
/// ticket's title changing renders its row and not the list.
export function boardLines(state: State, tab: BoardTab): BoardLine[] {
  const groups = BOARD_GROUPS[tab]
  const by = new Map<string, Entity<'ticket'>[]>(groups.map(group => [group.id, []]))
  const groupOf = new Map<string, string>()
  for (const group of groups) for (const status of group.statuses) groupOf.set(status, group.id)
  for (const ticket of state.server.ticket.byId.values()) {
    const group = groupOf.get(ticket.status)
    if (group) by.get(group)!.push(ticket)
  }
  const lines: BoardLine[] = []
  for (const group of groups) {
    const tickets = by.get(group.id)!
    if (!tickets.length) continue
    tickets.sort(tab === 'done' ? (a, b) => b.since - a.since || a.rank - b.rank : (a, b) => a.rank - b.rank)
    lines.push(`head:${group.id}`)
    for (const ticket of tickets) lines.push(`ticket:${ticket.id}`)
  }
  return lines
}

export const groupTitle = (tab: BoardTab, id: string): string =>
  BOARD_GROUPS[tab].find(group => group.id === id)?.title ?? id

export const ticketOf = (id: string) => (state: State): Entity<'ticket'> | undefined => state.server.ticket.byId.get(id)

/// A thread's row ids, oldest first.
export function threadRows(state: State, thread: string): string[] {
  const rows: Entity<'row'>[] = []
  for (const row of state.server.row.byId.values()) if (row.thread === thread) rows.push(row)
  rows.sort((a, b) => a.ord - b.ord)
  return rows.map(row => row.id)
}

export const rowOf = (id: string) => (state: State): Entity<'row'> | undefined => state.server.row.byId.get(id)
