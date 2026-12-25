/// The runner the app's screens read (ov-1945, ov-1963): Glacier's own
/// in-memory runner, speaking the push protocol, with what the core made of
/// the fixture (fixture.ts) on its topics. An answer is taken: the item leaves
/// the `needs` topic as a delta, as a real runner's `needs_you_changed` would.

import type { Changes, Outcome, Repair } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { BUILDER, builderAgent, builderThread, ticketPages } from './fixture-ticket'
import { LANDING_REPAIRS, ORCHESTRATOR, orchestratorAgent, orchestratorThread, WORKSPACE } from './fixture'

/// The core's answers for the fixture, as JSON text: `glacierNeeds` of
/// `needsList`, `glacierBoard` of `boardRead` and `glacierLandings` of
/// `landingsRead`, each `{changes}`.
export interface Projected {
  needs: string
  board: string
  landings: string
  /// `glacierPlan` of `planRead`.
  plan?: string
}

export function fixtureRunner(projected: Projected): MemoryRunner {
  const changes = (json: string): Changes => (JSON.parse(json) as { changes?: Changes }).changes ?? {}
  const runner = new MemoryRunner()
  runner.push({ kind: 'needs' }, changes(projected.needs))
  runner.push({ kind: 'board', workspace: WORKSPACE }, changes(projected.board))
  runner.push({ kind: 'landings', workspace: WORKSPACE }, changes(projected.landings))
  runner.push({ kind: 'plan', workspace: WORKSPACE }, changes(projected.plan ?? '{}'))
  const builder = builderAgent() as { ticket: string }
  runner.push({ kind: 'agents', workspace: WORKSPACE }, { agent: { put: [orchestratorAgent(), builder] } } as Changes)
  runner.push({ kind: 'ticketAgents', ticket: builder.ticket }, { agent: { put: [builder] } } as Changes)
  runner.push({ kind: 'thread', terminal: ORCHESTRATOR }, { row: { put: orchestratorThread() } } as Changes)
  const now = Date.now()
  runner.push({ kind: 'thread', terminal: BUILDER }, { row: { put: builderThread(now) } } as Changes)
  for (const { id, page, notes } of ticketPages(now)) runner.push({ kind: 'ticket', id }, { page: { put: [page] }, note: { put: notes } } as Changes)
  runner.push({ kind: 'changed', ticket: 't-1951', worktree: 'wt-t-1951' }, { changed: { put: [{ id: 't-1951', v: 1, files: 2 }] } } as Changes)
  runner.onWrite = async write => {
    if (write.action === 'answer') runner.push({ kind: 'needs' }, { need: { drop: [write.need] } })
    return null
  }
  // A landing's ⋯ menu and Retry, which change nothing here.
  return Object.assign(runner, {
    repairs: async (_at: unknown, failed: boolean): Promise<Repair[]> => failed ? LANDING_REPAIRS : [],
    repair: async (_at: unknown, repair: Repair | null): Promise<Outcome> => ({ ok: true, message: `${repair?.label ?? 'Retry'}: the stand-in runner took it.`, detail: null }),
  })
}
