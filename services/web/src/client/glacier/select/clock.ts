/// A row's age, which moves with the time and not with the runner (ov-1784):
/// read again on the clock the root made (sync/clock.ts).
///
/// A list listens to the clock once (`Minutes`), and each of its ages reads
/// the beat from there. A Board draws 34 rows for its first paint: an age that
/// listened for itself was 34 listeners added in that paint, and as many
/// removed when the Board went (ov-1834).

import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from 'react'

import { useGlacier } from './hooks'

/// How many minutes have beaten since the `Minutes` above mounted.
const Beat = createContext(0)

/// Ages beneath this follow the clock, on one listener for all of them. On a
/// beat only the ages draw again: `children` is the same element, so React
/// leaves the rest be, and an age whose words didn't change touches no DOM.
export function Minutes(props: { children: ReactNode }): ReactNode {
  const { clock } = useGlacier()
  const [beat, setBeat] = useState(0)
  useEffect(() => clock.onMinute(() => setBeat(n => n + 1)), [clock])
  return createElement(Beat.Provider, { value: beat }, props.children)
}

/// `age(since)` as it is now, read again on each beat of the `Minutes` above.
export function useAge(age: (ms: number) => string, since: number): string {
  useContext(Beat)
  return age(since)
}
