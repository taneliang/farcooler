/// Which tickets the palette's words find (ov-1897): by key, exactly or by
/// its start, and by words of the title. Pure, so a unit test calls it
/// directly. The tickets are folded once per change of the collection, and a
/// keystroke only compares strings, so a board of thousands answers at once.

import type { Entity } from '../protocol/messages'

/// The most tickets listed: more than a screen, and few enough to draw on each keystroke.
export const MOST = 30

export interface Searchable {
  ticket: Entity<'ticket'>
  key: string
  title: string
}

/// Case and accents aside.
const fold = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

export function searchable(tickets: Iterable<Entity<'ticket'>>): Searchable[] {
  return Array.from(tickets, ticket => ({ ticket, key: fold(ticket.key), title: fold(ticket.title) }))
}

export interface Found {
  /// The ticket with that key, then those whose key starts with it: the shortest first, so in number order.
  byKey: Entity<'ticket'>[]
  /// The rest whose title holds every word, the latest to move first.
  byTitle: Entity<'ticket'>[]
}

/// `numbers`: digits alone also find a key by its number, "2167" for "ov-2167" (the app's Board, ov-2208).
export function findTickets(index: readonly Searchable[], query: string, most: number = MOST, numbers = false): Found {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return { byKey: [], byTitle: [] }
  const whole = words.join(' ')
  const number = numbers && /^\d+$/.test(whole)
  const byKey: Searchable[] = []
  const byTitle: Searchable[] = []
  for (const each of index) {
    if (each.key.startsWith(whole) || (number && each.key.slice(each.key.lastIndexOf('-') + 1).startsWith(whole))) byKey.push(each)
    else if (words.every(word => each.title.includes(word))) byTitle.push(each)
  }
  byKey.sort((a, b) => a.key.length - b.key.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  byTitle.sort((a, b) => b.ticket.since - a.ticket.since)
  const keys = byKey.slice(0, most).map(each => each.ticket)
  return { byKey: keys, byTitle: byTitle.slice(0, most - keys.length).map(each => each.ticket) }
}
