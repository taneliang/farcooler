/// The Landings page's selectors (ov-1759): plain functions of `State`, with
/// no React. Which group a landing is in, what it is called and where it goes
/// are the core's (R-112): these only order what it sent.

import type { Entity } from '../protocol/messages'
import type { Repairing, State } from '../store/store'

/// One line of the page's list: a group's head, or a landing, by id.
export type LandingLine = `head:${string}` | `landing:${string}`

export interface LandingsView {
  readonly lines: readonly LandingLine[]
  /// Each headed group's title and count. The last group has no count while
  /// there is older history to read: its day may go on in the next page.
  readonly heads: Readonly<Record<string, { readonly title: string; readonly count: number }>>
  /// The last group's id.
  readonly last: string | null
}

type Row = Entity<'landingRow'>

export function landingsView(workspace: string): (state: State) => LandingsView {
  let was: { rows: State['server']['landingRow']; view: LandingsView } | null = null
  return state => {
    const { landingRow } = state.server
    if (was?.rows === landingRow) return was.view
    const groups = new Map<string, Row[]>()
    for (const row of landingRow.byId.values()) {
      // A workspace left a moment ago keeps its topic open a while (sync's `linger`).
      if (row.workspace !== workspace) continue
      const group = groups.get(row.group)
      if (group) group.push(row)
      else groups.set(row.group, [row])
    }
    const lines: LandingLine[] = []
    const heads: Record<string, { title: string; count: number }> = {}
    let last: string | null = null
    for (const rows of [...groups.values()].sort((a, b) => a[0].groupOrder - b[0].groupOrder)) {
      rows.sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1))
      // The gate's landing is a card, which needs no head.
      if (!rows[0].steps) {
        last = rows[0].group
        heads[last] = { title: rows[0].groupTitle, count: rows.length }
        lines.push(`head:${last}`)
      }
      for (const row of rows) lines.push(`landing:${row.id}`)
    }
    was = { rows: landingRow, view: { lines, heads, last } }
    return was.view
  }
}

/// The same lines, heads and counts: a landing's own words moving draws its row and not the list.
export function sameLandings(a: LandingsView, b: LandingsView): boolean {
  if (a === b) return true
  const ids = Object.keys(a.heads)
  return a.last === b.last && a.lines.length === b.lines.length && a.lines.every((line, i) => line === b.lines[i])
    && ids.length === Object.keys(b.heads).length && ids.every(id => a.heads[id].count === b.heads[id]?.count && a.heads[id].title === b.heads[id].title)
}

export const landingRowOf = (id: string) => (state: State): Row | undefined => state.server.landingRow.byId.get(id)
/// The ticket a landing is of, on whose page it is; null for one of several, or of none.
export const ticketOf = (id: string) => (state: State): string | null => {
  const commits = landingRowOf(id)(state)?.commits
  return commits?.length === 1 ? commits[0].task : null
}
export const openedOf = (id: string) => (state: State): boolean => state.ui.opened[id] ?? false
export const repairingOf = (id: string) => (state: State): Repairing | undefined => state.ui.repairs[id]
