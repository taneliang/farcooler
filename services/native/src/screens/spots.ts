/// Where a list was left (ov-2246): what it opens at, and who is told as it moves. Another workspace's is another list, made
/// anew, so it takes its place up again from here. None where nothing keeps it. No React Native here.

import { createContext } from 'react'

import type { Spot } from '@farcooler/glacier-core/select/navigation'

/// `of` is the workspace: a list's page is the same in each, and what one leaves there isn't for another's to take (left-at.ts).
export interface SpotKept { of: string; had(): Spot | null; keep(spot: Spot | null): void }
export const SpotHere = createContext<SpotKept | null>(null)
