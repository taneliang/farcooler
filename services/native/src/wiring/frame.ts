/// The window: its layout and edges, how tall the page's header is, and the navigator's colors.

import { useHeaderHeight } from '@react-navigation/elements'
import { DarkTheme, DefaultTheme } from '@react-navigation/native'
import { useEffect, useMemo, useState } from 'react'
import { Platform, useColorScheme } from 'react-native'

import { edgesOf, systemEdgesOf } from '@farcooler/glacier-core/select/layout'
import { useRoom } from '../screens/room'
import { useTheme } from '../shared/theme'

const IOS = Platform.OS === 'ios'

export function useNavigatorTheme() {
  const dark = useColorScheme() === 'dark'
  const t = useTheme()
  // The navigator says a color is a string; it hands each on to the system, whose own are objects. `card` is under
  // Android's header only: iOS's has the system's material (screens/header.tsx).
  return useMemo(() => {
    const base = dark ? DarkTheme : DefaultTheme
    const colors = { primary: t.accentText, background: t.bgPanel, card: t.bgPanel, text: t.text, border: t.border } as unknown as typeof base.colors
    return { ...base, colors: { ...base.colors, ...colors } }
  }, [dark, t])
}

export function useFrame() {
  const [headHeight, setHeadHeight] = useState(0)
  // Docked, the pane is beside the page, or in the second of the two columns; elsewhere it is full screen while `open`.
  const { width, height, insets, layout, fold } = useRoom()
  const edges = useMemo(() => (IOS ? systemEdgesOf : edgesOf)(layout, insets), [layout, insets])
  return { width, height, insets, layout, dock: layout.dock, edges, fold, headHeight, setHeadHeight }
}

/// Says how tall the page's header is, the safe area's top included: the platform's own, so the pane's head can match it.
/// Not iOS's: its large title shrinks as the page scrolls, and the pane's head is as tall as its bar (header.tsx's HEAD).
export function HeadHeight({ onHeight }: { onHeight(height: number): void }): null {
  const height = useHeaderHeight()
  useEffect(() => { if (height > 0 && !IOS) onHeight(height) }, [height, onHeight])
  return null
}
