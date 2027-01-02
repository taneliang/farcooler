/// The window: its layout and edges, whether the chat has a column of its own in it, and the navigator's colors.

import { DarkTheme, DefaultTheme } from '@react-navigation/native'
import { useCallback, useMemo, useState } from 'react'
import { Platform, useColorScheme } from 'react-native'

import { besideOf, columnsOf, edgesOf, NAV_WIDTH, PHONE_PAGE, type Edges } from '@farcooler/glacier-core/select/layout'
import { MAC } from '../mac/is'
import { useRoom } from '../screens/room'
import { useTheme } from '../shared/theme'
import { keepBeside, readBeside } from './chat-choice'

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
/// `own` is false where another part draws the window, which has no such column (test-setup/Split.tsx).
export function useFrame(own = true) {
  const { width, height, insets, layout: alone, fold } = useRoom()
  /// What the system's own navigation takes of the window's width, as the tabs last said at rest (shell.tsx).
  const [nav, onNav] = useState<number | null>(null)
  const [wanted, setWanted] = useState(readBeside)
  const onBeside = useCallback((on: boolean): void => { keepBeside(on); setWanted(on) }, [])
  // Partly folded, the fold parts the columns.
  const room = useMemo(() => !own || fold?.active ? null : besideOf(alone, width, insets, { mac: MAC, nav }), [own, alone, width, insets, fold, nav])
  /// How wide the chat's own column is (ov-2273), or null where it has none.
  const beside = wanted && room ? room.chat : null
  const layout = beside === null ? alone : room!.layout
  const edges = useMemo(() => IOS ? NONE : beside === null ? edgesOf(layout, insets) : { ...edgesOf(layout, insets), right: 0 }, [layout, insets, beside === null])
  const columns = layout.list !== undefined
  const across = columns && columnsOf(layout.list!, { left: insets.left, width: width - insets.left - insets.right, height }, fold).stack !== null
  // Beside its list, a page is as wide as the rest of the window.
  const page = width - (beside ?? 0) - (columns ? layout.list! + (layout.nav === 'tabs' ? 0 : NAV_WIDTH[layout.nav]) : 0)
  return { width, height, insets, layout, columns, /** One over the other, as on a laptop. */ across, edges, fold, beside, /** There is room for that column, hidden or not. */ fits: room !== null, onBeside, onNav, /** What was opened has a phone's width. A list always has a phone's rows. */ narrow: !columns || page < PHONE_PAGE }
}
