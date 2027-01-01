/// The place of a list, or of a ticket's page, in the workspace on show (ov-2246): it is made anew for another workspace, and
/// as the app opens again, and starts where it was left.

import { useMemo, type ReactNode } from 'react'

import { pageOf } from '@farcooler/glacier-core/select/navigation'
import { SpotHere, type SpotKept } from '../screens/spots'
import type { Wired } from './stack'

export function SpotAt({ app: { place: { spot, read }, workspace }, list, ticket, children }: { app: Wired; list?: Wired['place']['place']; ticket?: string; children: ReactNode }): ReactNode {
  const kept = useMemo((): SpotKept | null => {
    if (list) return spot(workspace, list)
    // The row it was opened from, whichever list that is in.
    const of = (): SpotKept | null => {
      const open = Object.values(read().spaces[workspace]?.lists ?? {}).map(({ open }) => open).find(open => { const page = open && pageOf(open); return page?.kind === 'ticket' && page.id === ticket })
      return open ? spot(workspace, open.item) : null
    }
    return { of: workspace, had: () => of()?.had() ?? null, keep: where => of()?.keep(where) }
  }, [spot, read, workspace, list, ticket])
  return <SpotHere.Provider key={`${workspace} ${list ?? ticket}`} value={kept}>{children}</SpotHere.Provider>
}
