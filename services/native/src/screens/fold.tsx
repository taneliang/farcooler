/// The window's fold (ov-2216): the system's own reserved region, as it is now. Null with none, which is every device
/// but an iPhone Duo that is open. Only the app's two columns are laid out by it (glacier-core's `columnsOf`): the
/// system moves its own sheets, menus and alerts off it.

import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'

import type { Fold } from '@farcooler/glacier-core/select/layout'
import { FoldView, type FoldSaid } from '../../modules/fc-device/fold-view'

export const FoldContext = createContext<Fold | null>(null)
export const useFold = (): Fold | null => useContext(FoldContext)

/// Round the whole app, so the fold is where it is in the window.
export function Folds({ children }: { children: ReactNode }): ReactNode {
  const [fold, setFold] = useState<Fold | null>(null)
  const onFold = useCallback(({ nativeEvent: { fold } }: FoldSaid) => setFold(fold ? { ...fold, active: !!fold.active } : null), [])
  return (
    <FoldContext.Provider value={fold}>
      {children}
      {FoldView && <FoldView style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden onFold={onFold} />}
    </FoldContext.Provider>
  )
}
