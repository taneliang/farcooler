/// The orchestrator's empty place (ov-1896), above the composer: why nothing
/// runs there, and Restart or Start as the core offers them. Restart returns
/// an ended orchestrator to its conversation; Start opens a new one with the
/// agent picked here.

import { useCallback, useState, type ReactNode } from 'react'

import { Button } from '../../ui'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { launchOf } from '@farcooler/glacier-core/select/agents'
import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'

export function Seat({ seat, workspace }: { seat: Entity<'seat'>; workspace: string }): ReactNode {
  const { actions } = useGlacier()
  const { restart, start } = seat
  const [agent, setAgent] = useState<string | null>(null)
  const restarting = useSelector(useCallback(launchOf(restart?.terminal ?? ''), [restart?.terminal]))
  const starting = useSelector(useCallback(launchOf(workspace), [workspace]))
  const picked = agent ?? start?.agents[0]?.id ?? ''
  const busy = !!restarting?.sending || !!starting?.sending
  const failed = restarting?.failed ?? starting?.failed
  const refused = restart?.refused ?? start?.refused
  return (
    <div className="g-seat" data-state={seat.state}>
      <p className="g-seat-line" role="status">{seat.line}</p>
      {(restart || start) && (
        <div className="g-seat-actions">
          {restart && (
            <Button aria-label={restart.name} disabled={!!restart.refused || busy} loading={restarting?.sending}
              onClick={() => void actions.restart(restart.terminal)}>{restart.label}</Button>
          )}
          {start && (
            <>
              <Button variant={restart ? 'ghost' : 'secondary'} disabled={!!start.refused || busy} loading={starting?.sending}
                onClick={() => void actions.startOrchestrator(workspace, picked)}>{start.label}</Button>
              <select aria-label={start.agent} value={picked} disabled={!!start.refused || busy} onChange={event => setAgent(event.target.value)}>
                {start.agents.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
            </>
          )}
        </div>
      )}
      {refused && <p className="g-seat-why">{refused}</p>}
      {failed && <p className="g-seat-why" role="alert">{failed}</p>}
    </div>
  )
}
