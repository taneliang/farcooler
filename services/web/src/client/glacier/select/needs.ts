/// Needs you's selectors (ov-1755): plain functions of `State`. The list
/// selector returns ids; each row selects its own item, so an item changing
/// renders its row and nothing else.
///
/// Which group an item is in, its words and its answers are the core's
/// (`glacier_shell::needs`); these only order what it sent and decide where
/// a group's head goes.

import type { Entity } from '../protocol/messages'
import type { State } from '../store/store'

/// One line of the list: an item's id, marked `^` when its group's head is
/// drawn above it. Every line is an item, so J / K move from item to item.
export type NeedLine = string

/// The list in order. A group's head shows above its first item when the list
/// splits (more than one of Yours, Everyone else and On other runners is
/// here), and always for a `headed` group (Runner), as ov-1751 draws it.
export function needLines(state: State): NeedLine[] {
  const needs = [...state.server.need.byId.values()].sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1))
  const plain = new Set<string>()
  for (const need of needs) if (!need.headed) plain.add(need.group)
  const split = plain.size > 1
  const lines: NeedLine[] = []
  let group: string | null = null
  for (const need of needs) {
    const starts = need.group !== group
    group = need.group
    lines.push(starts && (split || need.headed) ? `^${need.id}` : need.id)
  }
  return lines
}

/// The item a line stands for.
export const lineNeed = (line: NeedLine): string => (line.startsWith('^') ? line.slice(1) : line)

export const needOf = (id: string) => (state: State): Entity<'need'> | undefined => state.server.need.byId.get(id)

/// How many items are in `group`, for its head.
export const groupSize = (group: string) => (state: State): number => {
  let n = 0
  for (const need of state.server.need.byId.values()) if (need.group === group) n++
  return n
}

/// The item that opens when `gone` leaves the list: the one after it, or the
/// one before it at the end. Null when it was the last.
export function nextOpen(lines: readonly NeedLine[], gone: string): string | null {
  const ids = lines.map(lineNeed)
  const at = ids.indexOf(gone)
  if (at < 0) return null
  return ids[at + 1] ?? ids[at - 1] ?? null
}
