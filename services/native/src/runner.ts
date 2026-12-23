/// The runner the app's screens read (ov-1945, ov-1963): Glacier's own
/// in-memory runner, speaking the push protocol, with what the core made of
/// the fixture (fixture.ts) on its topics. An answer is taken: the item leaves
/// the `needs` topic as a delta, as a real runner's `needs_you_changed` would.

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { BUILDER, builderAgent, builderThread, ticketPages } from './fixture-ticket'
import { ORCHESTRATOR, orchestratorAgent, orchestratorThread, WORKSPACE } from './fixture'

/// The core's answers for the fixture, as JSON text: `glacierNeeds` of
/// `needsList` and `glacierBoard` of `boardRead`, each `{changes}`.
export interface Projected {
  needs: string
  board: string
}

export function fixtureRunner(projected: Projected): MemoryRunner {
  const changes = (json: string): Changes => (JSON.parse(json) as { changes?: Changes }).changes ?? {}
  const runner = new MemoryRunner()
  runner.push({ kind: 'needs' }, changes(projected.needs))
  runner.push({ kind: 'board', workspace: WORKSPACE }, changes(projected.board))
  runner.push({ kind: 'agents', workspace: WORKSPACE }, { agent: { put: [orchestratorAgent(), builderAgent()] } } as Changes)
  runner.push({ kind: 'thread', terminal: ORCHESTRATOR }, { row: { put: orchestratorThread() } } as Changes)
  const now = Date.now()
  runner.push({ kind: 'thread', terminal: BUILDER }, { row: { put: builderThread(now) } } as Changes)
  for (const { id, page, notes } of ticketPages(now)) runner.push({ kind: 'ticket', id }, { page: { put: [page] }, note: { put: notes } } as Changes)
  runner.push({ kind: 'changed', ticket: 't-1951', worktree: 'wt-t-1951' }, { changed: { put: [{ id: 't-1951', v: 1, files: 2 }] } } as Changes)
  runner.onWrite = async write => {
    if (write.action === 'answer') runner.push({ kind: 'needs' }, { need: { drop: [write.need] } })
    return null
  }
  return runner
}
