/// The fold in the app's web export, which only the screenshot scripts draw (scripts/shell-shots.mjs): what they put in
/// `localStorage['fc.fold']`, read again on each resize. A browser has no reserved regions.

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

import type { Fold } from '@farcooler/glacier-core/select/layout'

export const FoldContext = createContext<Fold | null>(null)
export const useFold = (): Fold | null => useContext(FoldContext)

const read = (): string | null => typeof localStorage === 'undefined' ? null : localStorage.getItem('fc.fold')

export function Folds({ children }: { children: ReactNode }): ReactNode {
  const [said, setSaid] = useState(read)
  useEffect(() => {
    const now = (): void => setSaid(read())
    window.addEventListener('resize', now)
    return () => window.removeEventListener('resize', now)
  }, [])
  const [fold, setFold] = useState<Fold | null>(null)
  useEffect(() => setFold(said ? JSON.parse(said) as Fold : null), [said])
  return <FoldContext.Provider value={fold}>{children}</FoldContext.Provider>
}
