/// This phone's crashes and errors, to its owner's runner, and the way on from a screen that failed (ov-2103).

import { useEffect } from 'react'

import type { Place } from '@farcooler/glacier-core/select/navigation'
import type { Bridge } from '../core/bridge'
import type { Back } from '../faults/Held'
import { faults } from '../faults/native'
import { sendFaults } from '../faults/send'
import type { RunnerSource } from '../runner/source'
import type { Loaded } from './loaded'
import { ROOTS } from './tab-names'

/// To the runner the owner's passkey pinned (`at`): never to an address a link named.
export function useFaults(core: Bridge, at: string | null, source: RunnerSource | null): void {
  useEffect(() => at !== null && source ? sendFaults(faults, { core, source }) : undefined, [at, source, core])
}

/// Where a screen that failed leads: the list it is over, or from a list to Needs you, and from that to the Board.
export function wayBack({ back, tab }: { back(): void; tab(place: Place): void }, screen: string, words: Loaded['words']): Back {
  if (!Object.values<string>(ROOTS).includes(screen)) return { title: 'Go Back', press: back }
  const to = screen === 'Needs' ? 'board' : 'needs'
  return { title: `Go to ${words.screens[to]}`, press: () => tab(to) }
}
