/// The window: its layout and edges, and the navigator's colors.

import { DarkTheme, DefaultTheme } from '@react-navigation/native'
import { useMemo } from 'react'
import { Platform, useColorScheme } from 'react-native'

import { edgesOf, NAV_WIDTH, PHONE_PAGE, type Edges } from '@farcooler/glacier-core/select/layout'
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

const NONE: Edges = Object.freeze({ left: 0, right: 0, bottom: 0 })
export function useFrame() {
  const { width, height, insets, layout, fold } = useRoom()
  const edges = useMemo(() => IOS ? NONE : edgesOf(layout, insets), [layout, insets])
  const columns = layout.list !== undefined
  // Beside its list, a page is as wide as the rest of the window.
  const page = width - (columns ? layout.list! + (layout.nav === 'tabs' ? 0 : NAV_WIDTH[layout.nav]) : 0)
  return { width, height, insets, layout, columns, edges, fold, /** What was opened has a phone's width. A list always has a phone's rows. */ narrow: !columns || page < PHONE_PAGE }
}
