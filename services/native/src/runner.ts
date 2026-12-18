/// The runner the spike's screens read (ov-1945): Glacier's own in-memory
/// runner, speaking the push protocol, with the fixture on its topics. An
/// answer is taken: the item leaves the `needs` topic as a delta, as a real
/// runner's `needs_you_changed` would. Used by the native screen and by each
/// DOM component (a DOM component is its own JavaScript world: it makes its
/// own copy, as a second browser tab would).

import { MemoryRunner } from '../../web/src/client/glacier/protocol/memory'
import { board, needs, WORKSPACE } from './fixture'

export function fixtureRunner(now = Date.now()): MemoryRunner {
  const runner = new MemoryRunner()
  runner.push({ kind: 'needs' }, { need: { put: needs(now) } })
  const { group, ticket } = board(now)
  runner.push({ kind: 'board', workspace: WORKSPACE }, { group: { put: group }, ticket: { put: ticket } })
  runner.onWrite = async write => {
    if (write.action === 'answer') runner.push({ kind: 'needs' }, { need: { drop: [write.need] } })
    return null
  }
  return runner
}
