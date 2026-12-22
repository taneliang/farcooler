/// The runner the app's screens read (ov-1945, ov-1963): Glacier's own
/// in-memory runner, speaking the push protocol, with what the core made of
/// the fixture (fixture.ts) on its topics. An answer is taken: the item leaves
/// the `needs` topic as a delta, as a real runner's `needs_you_changed` would.
/// Used by the native screens and by each DOM component (a DOM component is
/// its own JavaScript world: it makes its own copy from the same answers, as a
/// second browser tab would).

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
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
  runner.push({ kind: 'agents', workspace: WORKSPACE }, { agent: { put: [orchestratorAgent()] } } as Changes)
  runner.push({ kind: 'thread', terminal: ORCHESTRATOR }, { row: { put: orchestratorThread() } } as Changes)
  runner.onWrite = async write => {
    if (write.action === 'answer') runner.push({ kind: 'needs' }, { need: { drop: [write.need] } })
    return null
  }
  return runner
}
