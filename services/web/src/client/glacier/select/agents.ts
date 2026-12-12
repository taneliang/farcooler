/// The sidebar's Agents list and the counts the shell shows: plain functions
/// of `State`. Like the Board's selectors, the list returns ids and each row
/// selects its own agent, so one agent changing renders one row.

import type { Entity } from '../protocol/messages'
import type { State } from '../store/store'

/// Whether an agent's row is `workspace`'s: it names it, or names none. A workspace left a moment ago keeps its topic
/// open a while (sync's `linger`), and its rows with it, so every read of the rows asks this (ov-1778).
export const agentIn = (agent: Entity<'agent'>, workspace?: string): boolean =>
  !workspace || !agent.workspace || agent.workspace === workspace

/// Agent ids in the core's order: the orchestrator, agents, then shells. With `workspace`, only its own.
export function agentIds(state: State, workspace?: string): string[] {
  return [...state.server.agent.byId.values()]
    .filter(agent => agentIn(agent, workspace))
    .sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1)).map(agent => agent.id)
}

export const agentOf = (id: string) => (state: State): Entity<'agent'> | undefined => state.server.agent.byId.get(id)

/// How many things wait on the person: the sidebar's Needs you count.
export const needCount = (state: State): number => state.server.need.byId.size

/// The orchestrator's row while it has something to say, for the collapsed
/// pane's rail: one glyph under its icon, with the core's words as its
/// tooltip (ov-1751 §7, 8).
export const orchestratorUrgent = (workspace?: string) => (state: State): Entity<'agent'> | null => {
  for (const agent of state.server.agent.byId.values()) if (agent.orchestrator && agent.urgent && agentIn(agent, workspace)) return agent
  return null
}

/// The agent a ticket page highlights in the sidebar (ov-1751 §4): the one
/// working the open ticket. Null with no ticket, or no agent on it.
export const agentOfTicket = (ticket: string | null) => (state: State): string | null => {
  if (!ticket) return null
  for (const agent of state.server.agent.byId.values()) if (agent.ticket === ticket) return agent.id
  return null
}
