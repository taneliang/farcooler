/// The sidebar's Agents list and the counts the shell shows: plain functions
/// of `State`. Like the Board's selectors, the list returns ids and each row
/// selects its own agent, so one agent changing renders one row.

import type { Entity } from '../protocol/messages'
import { topicKey } from '../protocol/messages'
import type { Launch, State } from '../store/store'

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

/// How many things wait on the person: the sidebar's Needs you count and the
/// tab's title. A quiet note is listed but not counted.
export function needCount(state: State): number {
  let n = 0
  for (const need of state.server.need.byId.values()) if (need.counted !== false) n++
  return n
}

/// Whether anything on Needs you is still asked by `terminal`.
function asking(state: State, terminal: string): boolean {
  for (const need of state.server.need.byId.values()) if (need.terminal === terminal) return true
  return false
}

/// The item `terminal` asks on Needs you, the first by rank: what its row in Agents opens (ov-1894). Null when it
/// asks nothing. The list is the front runner's, so an item from a runner behind it isn't this terminal's.
export function askOf(state: State, terminal: string): string | null {
  let first: Entity<'need'> | null = null
  for (const need of state.server.need.byId.values()) {
    if (need.terminal === terminal && !need.runner && (!first || need.rank < first.rank)) first = need
  }
  return first?.id ?? null
}

/// An agent's glyph as it stands: once Needs you holds none of its asks (one
/// was just answered there), the core's `calm` glyph (ov-1755).
export const glyphOf = (id: string) => (state: State): Entity<'agent'>['glyph'] | undefined => {
  const agent = state.server.agent.byId.get(id)
  if (!agent) return undefined
  return agent.calm && !asking(state, agent.terminal) ? agent.calm : agent.glyph
}

/// The orchestrator's row while it has something to say, for the collapsed
/// pane's rail: one glyph under its icon, with the core's words as its
/// tooltip (ov-1751 §7, 8).
export const orchestratorUrgent = (workspace?: string) => (state: State): Entity<'agent'> | null => {
  for (const agent of state.server.agent.byId.values()) {
    if (!agent.orchestrator || !agentIn(agent, workspace)) continue
    // Once its asks are answered a listed agent is running (ov-1778), which says nothing.
    const settled = !!agent.calm && !asking(state, agent.terminal)
    if (!settled && agent.urgent) return agent
  }
  return null
}

/// The agent a ticket's page shows and acts on, and the one the sidebar
/// highlights with it (ov-1751 §4). A ticket can have several (a second
/// one, or ones that stopped): `asked`, a terminal, is the one
/// chosen while it is on the ticket; otherwise the newest live one, else the
/// newest that stopped. Ids are UUIDv7, so the highest is the newest. Null
/// with no ticket, or no agent on it. An engine step is never it (ov-2237): it
/// has no terminal for the page to read or write.
export const agentOfTicket = (ticket: string | null, asked: string | null = null) => (state: State): string | null => {
  if (!ticket) return null
  let best: Entity<'agent'> | null = null
  for (const agent of state.server.agent.byId.values()) {
    if (agent.ticket !== ticket || agent.step) continue
    if (agent.terminal === asked) return agent.id
    if (!best || (!agent.stopped === !best.stopped ? agent.id > best.id : !agent.stopped)) best = agent
  }
  return best?.id ?? null
}

/// Who is at each ticket, by its id: the agent's name as the core has it, for the Board's column (ov-2357). An engine's step counts
/// here. The newest that runs, else the newest that stopped. Every row of the Board asks, so it is worked out once for each
/// change to the agents: selectors that share a memory, which each Board makes its own of.
export const agentNames = (): ((ticket: string) => (state: State) => string | undefined) => {
  let was: { agents: State['server']['agent']['byId']; names: ReadonlyMap<string, string> } | null = null
  return ticket => state => {
    const agents = state.server.agent.byId
    if (was?.agents !== agents) {
      const best = new Map<string, Entity<'agent'>>()
      for (const agent of agents.values()) {
        if (!agent.ticket || !agent.harness || agent.orchestrator || agent.shell) continue
        const other = best.get(agent.ticket)
        if (!other || (!agent.stopped === !other.stopped ? agent.id > other.id : !agent.stopped)) best.set(agent.ticket, agent)
      }
      was = { agents, names: new Map([...best].map(([on, { harness }]) => [on, harness!])) }
    }
    return was.names.get(ticket)
  }
}

/// Whether the agents on `ticket` are read and up to date: until then, holding none says nothing about it.
export const agentsRead = (ticket: string) => (state: State): boolean =>
  state.topics[topicKey({ kind: 'ticketAgents', ticket })]?.status === 'live'

/// `workspace`'s orchestrator seat, while nothing runs in it.
export const seatOf = (workspace: string) => (state: State): Entity<'seat'> | undefined => state.server.seat.byId.get(workspace)

/// The restart or start asked for under `key` (a terminal's id, a workspace's or a ticket's).
export const launchOf = (key: string) => (state: State): Launch | undefined => state.ui.launches[key]
