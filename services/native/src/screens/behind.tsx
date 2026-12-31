/// The conversation runs behind the chat's head and behind the message box, to the window's top and to the keyboard
/// (ov-2255): both float over it, and its content keeps clear of them at rest.
///
/// - The chat says how much of its column each end of the window has (wiring/chat.tsx): the head over it, and the system's
///   edge under it. The pane is laid out as it was, and only its list reaches past it (NativeOrchestrator.tsx).
/// - From iOS 26 what parts the words from a bar is the system's scroll edge effect (modules/fc-device's ScrollEdge).
///   Elsewhere it is a scrim of the page's own color, which the words show through: under Android's bar, in Material's look.

import { createContext, useContext, type ReactNode } from 'react'
import { StyleSheet, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native'

import { ScrollEdge } from '../../modules/fc-device/scroll-edge'
import { space, useTheme } from '../shared/theme'
import { GLASS } from './glass'

export interface Behind {
  /// What the chat's head, and the system's edge under the pane, take of the window past the pane's own box.
  over: number
  under: number
  /// How many conversations have been made, and that one has: the bars look for it.
  thread: number
  shown(): void
}
export const Behind = createContext<Behind>({ over: 0, under: 0, thread: 0, shown: () => {} })

/// The system draws what parts the words from a bar.
const SYSTEM = GLASS && ScrollEdge !== null
/// How far a scrim goes on past its bar, fading out, and how much of the page's color it has under the bar. The words show
/// through the rest.
const TAIL = 16, STRIP = 2, SCRIM = 0.9
/// What a conversation keeps clear past a bar, at rest: all of a scrim's tail.
export const CLEAR = SYSTEM ? space['2'] : TAIL

/// A bar over the conversation, at its `end`. `style` is the bar's own.
export function Bar({ end, style, onLayout, children }: { end: 'top' | 'bottom'; style?: StyleProp<ViewStyle>; onLayout?(event: LayoutChangeEvent): void; children: ReactNode }): ReactNode {
  const { thread } = useContext(Behind)
  if (SYSTEM && ScrollEdge) return <ScrollEdge end={end} thread={thread} pointerEvents="box-none" style={style} onLayout={onLayout}>{children}</ScrollEdge>
  return <View pointerEvents="box-none" style={style} onLayout={onLayout}><Scrim end={end} />{children}</View>
}

/// The page's color under a bar, and fading out past it in strips side by side. Not in layers one over another, as faded.tsx's
/// are: in the dark, so many faint ones over the page drew a band darker than it.
function Scrim({ end }: { end: 'top' | 'bottom' }): ReactNode {
  const { bgPanel } = useTheme()
  const past = end === 'top' ? 'bottom' : 'top'
  return (
    <View testID={`scrim-${end}`} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={StyleSheet.absoluteFill}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: bgPanel, opacity: SCRIM }]} />
      {Array.from({ length: TAIL / STRIP }, (_, i) =>
        <View key={i} style={[styles.strip, { [past]: -STRIP * (i + 1), backgroundColor: bgPanel, opacity: SCRIM * (1 - (i + 1) * STRIP / (TAIL + STRIP)) }]} />)}
    </View>
  )
}

const styles = StyleSheet.create({ strip: { position: 'absolute', left: 0, right: 0, height: STRIP } })
