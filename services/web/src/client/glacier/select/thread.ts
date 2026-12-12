/// The orchestrator pane's selectors (ov-1743; ov-1751's orchestrator page):
/// plain functions of `State`, with no React.
///
/// The thread is one list of lines, oldest first:
/// - the orchestrator's rows (its `thread:<terminal>` topic), in `ord` order,
///   with each landing (`landing:<id>`) placed by its time among them;
/// - then one live line per started agent (`agent:<id>`), redrawn in place
///   as the agent changes;
/// - then each open question (`need:<id>`), the only filled card.
///
/// A list selector returns keys, never entities; each line selects its own.
/// The rows' part is O(rows) and is worked out again only when the rows or
/// the landings change, so a question or an agent changing doesn't sort a
/// 10,000-row thread again.

import type { Entity } from '../protocol/messages'
import type { Collection, State } from '../store/store'
import { sameItems } from './hooks'

export type ThreadLine = string

export interface ThreadView {
  /// Every line's key, oldest first.
  lines: readonly ThreadLine[]
  /// The orchestrator is on its newest turn: Send becomes Stop.
  working: boolean
  /// What it is doing right now (its newest running call), for the faint last line.
  doing: string | null
  /// No row, landing, agent line or question at all: first run.
  empty: boolean
}

export const sameThread = (a: ThreadView, b: ThreadView): boolean =>
  a === b || (a.working === b.working && a.doing === b.doing && a.empty === b.empty && sameItems(a.lines, b.lines))

interface RowsPart {
  lines: ThreadLine[]
  working: boolean
  doing: string | null
}

/// The rows' and landings' part, for `thread`.
export function rowLines(rows: Collection<Entity<'row'>>, landings: Collection<Entity<'landing'>>, thread: string | null): RowsPart {
  const mine: Entity<'row'>[] = []
  if (thread) for (const row of rows.byId.values()) if (row.thread === thread) mine.push(row)
  mine.sort((a, b) => a.ord - b.ord)
  const landed = [...landings.byId.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  const lines: ThreadLine[] = []
  let next = 0
  for (const row of mine) {
    // A landing goes before the first row that happened after it.
    if (row.at !== undefined) while (next < landed.length && landed[next].at <= row.at) lines.push(`landing:${landed[next++].id}`)
    lines.push(row.id)
  }
  while (next < landed.length) lines.push(`landing:${landed[next++].id}`)
  let working = false
  let doing: string | null = null
  for (let i = mine.length - 1; i >= 0; i--) {
    const row = mine[i]
    if (row.kind === 'tool' && row.state === 'run' && doing === null) doing = row.text
    if (row.kind === 'turn' && row.note === undefined) {
      working = !!row.working
      break
    }
  }
  return { lines, working, doing: working ? doing : null }
}

/// The started agents' live lines, by the core's order.
export function agentLines(state: State): ThreadLine[] {
  return [...state.server.agent.byId.values()].filter(agent => agent.line).sort((a, b) => a.rank - b.rank).map(agent => `agent:${agent.id}`)
}

/// The open questions this browser can answer, oldest first.
export function questionLines(state: State): ThreadLine[] {
  return [...state.server.need.byId.values()].filter(need => need.options?.length).sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1))
    .map(need => `need:${need.id}`)
}

/// The question whose first answer is the window's one primary (ov-1510): the
/// newest drawn as a card (ov-1751), not shrunk to its line because `shrunk` (open on
/// Needs you) says so. The other cards' answers are all secondary.
export const primaryQuestion = (shrunk: (need: Entity<'need'>) => boolean) => (state: State): string | null => {
  let newest: Entity<'need'> | null = null
  for (const need of state.server.need.byId.values()) {
    if (!need.options?.length || shrunk(need)) continue
    if (!newest || need.since > newest.since || (need.since === newest.since && need.id > newest.id)) newest = need
  }
  return newest?.id ?? null
}

/// The thread's view for the orchestrator at `thread` (null before there is
/// one): a selector with its own memory, so each pane makes one.
export function threadView(thread: string | null): (state: State) => ThreadView {
  let held: { rows: Collection<Entity<'row'>>; landings: Collection<Entity<'landing'>>; part: RowsPart } | null = null
  return state => {
    const { row, landing } = state.server
    if (!held || held.rows !== row || held.landings !== landing) held = { rows: row, landings: landing, part: rowLines(row, landing, thread) }
    const { part } = held
    const lines = [...part.lines, ...agentLines(state), ...questionLines(state)]
    return { lines, working: part.working, doing: part.doing, empty: lines.length === 0 }
  }
}

/// The orchestrator's terminal, from the Agents list: where the pane's thread
/// reads and its messages go. Null while there is none (first run).
export function orchestratorTerminal(state: State): string | null {
  for (const agent of state.server.agent.byId.values()) if (agent.orchestrator) return agent.terminal
  return null
}

export const landingOf = (id: string) => (state: State): Entity<'landing'> | undefined => state.server.landing.byId.get(id)
export const needOf = (id: string) => (state: State): Entity<'need'> | undefined => state.server.need.byId.get(id)
