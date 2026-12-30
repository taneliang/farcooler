/// A conversation that fades out where its box ends (ov-2228), over the message box and under the header, so no line of
/// words is cut through. Layers of the page's own color, each a point shorter than the one under it: a gradient can't be
/// made of the system's colors, which change by themselves, and needs a library, and strips side by side have seams.

import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { useTheme } from '../shared/theme'

/// How tall it is. A conversation keeps as much clear before its first line and after its last, so at rest neither is in it.
export const FADE = 20
/// How far it goes past the box, whose own edge may be within a pixel.
const OVER = 1

export function Faded({ children }: { children: ReactNode }): ReactNode {
  return <View style={styles.fill}>{children}<Edge at="top" /><Edge at="bottom" /></View>
}

function Edge({ at }: { at: 'top' | 'bottom' }): ReactNode {
  const { bgPanel } = useTheme()
  return (
    <View testID={`fade-${at}`} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={[styles.edge, styles[at]]}>
      {/* So that together they cover the page a little more with each point, and all of it at the end. */}
      {Array.from({ length: FADE }, (_, i) => FADE - i).map(tall => <View key={tall} style={[styles.layer, { [at]: -OVER, height: tall + OVER, backgroundColor: bgPanel, opacity: 1 / tall }]} />)}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  edge: { position: 'absolute', left: 0, right: 0, height: FADE },
  layer: { position: 'absolute', left: 0, right: 0 },
  top: { top: 0 },
  bottom: { bottom: 0 },
})
