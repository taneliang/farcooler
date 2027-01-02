/// A conversation that fades out where its box ends (ov-2228), over the message box and under the header, so no line of
/// words is cut through. Layers of the page's own color, each a point shorter than the one under it: a gradient can't be
/// made of the system's colors, which change by themselves, and needs a library, and strips side by side have seams.

import { useContext, useMemo, useState, type ReactNode } from 'react'
import { StyleSheet, View, type ColorValue } from 'react-native'

import { useTheme } from '../shared/theme'
import { Covers, RISES } from './follows'

/// How tall it is. A conversation keeps as much clear before its first line and after its last (`pad`), so at rest neither is in it.
export const FADE = 20
/// Of what little of a conversation shows over the keyboard, no more than this part of its height is faded at each end: whole
/// ones met over its one line, and cut through it (ov-2236).
const PART = 10
export const fadeOf = (height: number): number => Math.min(FADE, Math.max(0, Math.floor(height / PART)))
/// How far it goes past the box, whose own edge may be within a pixel.
const OVER = 1

/// A conversation's own padding, and what its list (kept-list.tsx) is told of it.
/// Its list is inverted: what the keyboard has pushed out of sight at the top (follows.tsx) is kept clear at its far end.
export interface Pad { contentContainerStyle: { paddingTop: number; paddingBottom: number }; before: number; over: number }

/// Where UIKit moves the conversation with the keyboard, its top goes out of sight, and the fade there is the page's, which stays
/// (ticket-kit.tsx).
export function Faded({ children }: { children(pad: Pad): ReactNode }): ReactNode {
  const [tall, setTall] = useState(Infinity)
  const covers = useContext(Covers)
  const fade = fadeOf(tall - covers)
  const pad = useMemo(() => ({ contentContainerStyle: { paddingTop: fade, paddingBottom: fade + covers }, before: fade, over: fade + covers }), [fade, covers])
  // Out of sight, as the chat is behind the work, it has no height: that says nothing of it, and a new one would move the line being read.
  const fit = (height: number): void => { if (height) setTall(height) }
  return (
    <View style={styles.fill} onLayout={({ nativeEvent: { layout } }) => fit(layout.height)}>
      {children(pad)}{!RISES && <Edge at="top" tall={fade} />}<Edge at="bottom" tall={fade} />
    </View>
  )
}

/// `on` is the color it fades to, where that isn't the page's.
export function Edge({ at, tall: fade = FADE, on }: { at: 'top' | 'bottom'; tall?: number; on?: ColorValue }): ReactNode {
  const { bgPanel } = useTheme()
  return (
    <View testID={`fade-${at}`} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={[styles.edge, styles[at], { height: fade }]}>
      {/* So that together they cover the page a little more with each point, and all of it at the end. */}
      {Array.from({ length: fade }, (_, i) => fade - i).map(tall => <View key={tall} style={[styles.layer, { [at]: -OVER, height: tall + OVER, backgroundColor: on ?? bgPanel, opacity: 1 / tall }]} />)}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  edge: { position: 'absolute', left: 0, right: 0 },
  layer: { position: 'absolute', left: 0, right: 0 },
  top: { top: 0 },
  bottom: { bottom: 0 },
})
