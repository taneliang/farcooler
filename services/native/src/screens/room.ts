/// The window as the app has it (ov-2098): its size, the system's edges, and
/// the layout they make. Never the screen: iPhone Duo's folds, opens and shares
/// its display with a second app, and the window is what is left.

import { useMemo } from 'react'
import { Platform, useWindowDimensions } from 'react-native'
import { useSafeAreaFrame, useSafeAreaInsets, type EdgeInsets } from 'react-native-safe-area-context'

import { appLayoutOf, type Fold, type Layout } from '@farcooler/glacier-core/select/layout'
import { useFold } from './fold'

const MAC = !!(Platform as { isMacCatalyst?: boolean }).isMacCatalyst

export interface Room { width: number; height: number; insets: EdgeInsets; layout: Layout; fold: Fold | null }

/// On iOS the size is the app's own root view's, which comes with its edges in one event: React Native's window size
/// comes apart from them, and not at all while the app isn't active. On Android a keyboard can shrink that view, and
/// the tabs would move, so there it is the window's.
export function useRoom(): Room {
  const win = useWindowDimensions()
  const root = useSafeAreaFrame()
  const insets = useSafeAreaInsets()
  const fold = useFold()
  const { width, height } = Platform.OS === 'ios' ? root : win
  return useMemo(() => ({ width, height, insets, layout: appLayoutOf(width, height, insets, MAC), fold }), [width, height, insets, fold])
}

/// The space round a dialog: `least`, or the system's edge where that is more, each side by itself.
export function useClear(least: number): { paddingTop: number; paddingRight: number; paddingBottom: number; paddingLeft: number } {
  const { top, right, bottom, left } = useSafeAreaInsets()
  return useMemo(() => ({
    paddingTop: Math.max(least, top), paddingRight: Math.max(least, right), paddingBottom: Math.max(least, bottom), paddingLeft: Math.max(least, left),
  }), [least, top, right, bottom, left])
}
