/// The conversation runs behind the chat's head and behind the message box, to the window's top and to the keyboard
/// (ov-2255): both float over it, and its content keeps clear of them at rest.
///
/// - The chat says how much of its column each end of the window has (wiring/chat.tsx): the head over it, and the system's
///   edge under it. The pane is laid out as it was, and only its list reaches past it (NativeOrchestrator.tsx).
/// - From iOS 26 what parts the words from a bar is the system's scroll edge effect (modules/fc-device's ScrollEdge).
///   Elsewhere it is a light scrim of the page's own color, which the words show through (Android, and iOS before 26).

import { createContext, useContext, type ReactNode } from 'react'
import { StyleSheet, useColorScheme, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native'

import { ScrollEdge } from '../../modules/fc-device/scroll-edge'
import { space, useTheme } from '../shared/theme'
import { GLASS } from './glass'

export interface Behind {
  /// What the chat's head, and the system's edge under the pane, take of the window past the pane's own box.
  over: number
  under: number
  /// What a status bar takes of `over`, at the window's top.
  status: number
  /// How many conversations have been made, and that one has: the bars look for it.
  thread: number
  shown(): void
}
export const Behind = createContext<Behind>({ over: 0, under: 0, status: 0, thread: 0, shown: () => {} })

/// The system draws what parts the words from a bar.
const SYSTEM = GLASS && ScrollEdge !== null
/// How far a scrim goes on past its bar, fading out.
const TAIL = 16
/// What a conversation keeps clear past a bar, at rest: a scrim has all but faded out there.
export const CLEAR = space['2']

/// How much of the page's color a scrim has, from its faded end: [how far in, how much]. Little, so that the words are
/// seen passing behind. Under the head it is more where its labels are, and most under a status bar, where there is one
/// (`STATUS`). Under the foot little will do, as the message box has a fill of its own. Each starts TAIL past its bar.
const SCRIMS = {
  top: { from: 'to top', stops: [['0px', 0], ['8px', 0.1], ['16px', 0.28], ['28px', 0.45], ['44px', 0.58], ['100%', 0.6]] },
  bottom: { from: 'to bottom', stops: [['0px', 0], ['8px', 0.05], ['16px', 0.14], ['28px', 0.26], ['100%', 0.45]] },
} as const
const STATUS = 0.85

/// A bar over the conversation, at its `end`. `style` is the bar's own.
export function Bar({ end, style, onLayout, children }: { end: 'top' | 'bottom'; style?: StyleProp<ViewStyle>; onLayout?(event: LayoutChangeEvent): void; children: ReactNode }): ReactNode {
  const { thread } = useContext(Behind)
  if (SYSTEM && ScrollEdge) return <ScrollEdge end={end} thread={thread} pointerEvents="box-none" style={style} onLayout={onLayout}>{children}</ScrollEdge>
  return <View pointerEvents="box-none" style={style} onLayout={onLayout}><Scrim end={end} />{children}</View>
}

/// The page's color under a bar, fading out past it: one gradient, as strips side by side showed as bands, and layers one
/// over another (faded.tsx) drew a band darker than the page in the dark.
function Scrim({ end }: { end: 'top' | 'bottom' }): ReactNode {
  const { bgPanel } = useTheme()
  const dark = useColorScheme() === 'dark'
  const { status } = useContext(Behind)
  // A gradient takes a color's parts. iOS's own colors have none to give: these are systemGroupedBackground's.
  const page = typeof bgPanel === 'string' ? bgPanel : dark ? '#000000' : '#f2f2f7' // token-lint: allow the system's own page color
  const parts = [1, 3, 5].map(at => parseInt(page.slice(at, at + 2), 16)).join(', ')
  const { from, stops } = SCRIMS[end]
  const drawn = stops.map(([at, much]) => `rgba(${parts}, ${status && end === 'top' && at === '100%' ? STATUS : much}) ${at}`)
  const backgroundImage = `linear-gradient(${from}, ${drawn.join(', ')})`
  return <View testID={`scrim-${end}`} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
    style={[styles.scrim, end === 'top' ? { bottom: -TAIL } : { top: -TAIL }, { backgroundImage }]} />
}

const styles = StyleSheet.create({ scrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } })
