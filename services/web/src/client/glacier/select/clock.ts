/// A row's age, which moves with the time and not with the runner (ov-1784):
/// read again on the clock the root made (sync/clock.ts).

import { useSyncExternalStore } from 'react'

import { useGlacier } from './hooks'

/// `age(since)` as it is now. The caller renders again only when the words
/// change.
export function useAge(age: (ms: number) => string, since: number): string {
  const { clock } = useGlacier()
  const read = (): string => age(since)
  return useSyncExternalStore(clock.onMinute, read, read)
}
