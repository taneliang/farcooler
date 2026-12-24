/// This phone's crashes and errors, to its owner's runner, and the way on from a screen that failed (ov-2103).

import { useEffect } from 'react'

import type { Bridge } from '../core/bridge'
import type { Back } from '../faults/Held'
import { faults } from '../faults/native'
import { sendFaults } from '../faults/send'
import type { RunnerSource } from '../runner/source'
import type { Loaded } from './loaded'

/// To the runner the owner's passkey pinned (`at`): never to an address a link named.
export function useFaults(core: Bridge, at: string | null, source: RunnerSource | null): void {
  useEffect(() => at !== null && source ? sendFaults(faults, { core, source }) : undefined, [at, source, core])
}

/// Where a screen that failed leads: the page before it, or from a first page to Needs you, and from that to the Board.
export function wayBack(navigation: { canGoBack(): boolean; goBack(): void; navigate(...to: never[]): void }, screen: string, words: Loaded['words']): Back {
  if (navigation.canGoBack()) return { title: 'Go Back', press: () => navigation.goBack() }
  const [to, title] = screen === 'Needs' ? ['Board', words.screens.board] : ['Needs', words.screens.needs]
  return { title: `Go to ${title}`, press: () => navigation.navigate(to as never) }
}
