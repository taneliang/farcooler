/// The Plan's selectors (ov-1758): plain functions of `State`, with no React.
/// Which section a row is in, its place and its words are the core's (R-112):
/// these only order what it sent.

import type { Entity } from '../protocol/messages'
import type { State } from '../store/store'

/// One line of the page's list: a section's head, its sentence while it has
/// no rows, a row, or the button for more rows, by id.
export type PlanLine = `head:${string}` | `empty:${string}` | `row:${string}` | `more:${string}`

export const idOfLine = (line: PlanLine): string => line.slice(line.indexOf(':') + 1)

export const sectionOf = (id: string) => (state: State): Entity<'planSection'> | undefined => state.server.planSection.byId.get(id)
export const planRowOf = (id: string) => (state: State): Entity<'planRow'> | undefined => state.server.planRow.byId.get(id)

/// What a ticket's row on the Board says it does now, and how far its run is (ov-2357): the Plan's own line for it, whose id is
/// the ticket's. Undefined for one that the Plan hasn't sent, as one far down its line.
export const nowOf = (ticket: string) => (state: State): Entity<'planRow'> | undefined => {
  const row = state.server.planRow.byId.get(ticket)
  return row?.task === ticket ? row : undefined
}

const sectionsOf = (state: State, workspace: string): Entity<'planSection'>[] =>
  // A workspace left a moment ago keeps its topic open a while (sync's `linger`).
  [...state.server.planSection.byId.values()].filter(section => section.workspace === workspace).sort((a, b) => a.order - b.order)

export function planLines(workspace: string): (state: State) => readonly PlanLine[] {
  let was: { sections: unknown; rows: unknown; lines: readonly PlanLine[] } | null = null
  return state => {
    const { planSection, planRow } = state.server
    if (was?.sections === planSection && was.rows === planRow) return was.lines
    const rows = new Map<string, Entity<'planRow'>[]>()
    for (const row of planRow.byId.values()) {
      const section = rows.get(row.section)
      if (section) section.push(row)
      else rows.set(row.section, [row])
    }
    const lines = sectionsOf(state, workspace).flatMap((section): PlanLine[] => {
      if (!section.title) return []
      const held = (rows.get(section.id) ?? []).sort((a, b) => a.rank - b.rank)
      return [
        `head:${section.id}`,
        ...(held.length || !section.empty ? [] : [`empty:${section.id}` as const]),
        ...held.map(row => `row:${row.id}` as const),
        ...(section.more ? [`more:${section.id}` as const] : []),
      ]
    })
    was = { sections: planSection, rows: planRow, lines }
    return lines
  }
}

/// What the page says in place of its sections (a runner too old for them), or null.
export const planNote = (workspace: string) => (state: State): string | null =>
  sectionsOf(state, workspace).find(section => !section.title)?.empty ?? null

/// Whether this browser may change the order by hand.
export const mayReorder = (workspace: string) => (state: State): boolean =>
  sectionsOf(state, workspace).some(section => section.reorder)
