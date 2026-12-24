/// An icon from the list (shared/icons.ts), drawn on Android with Material
/// Symbols (ov-2090), and in the app's web export, which has no SF Symbols
/// either. It is a character in a font of the list's icons alone
/// (scripts/icons.mjs), so the system sizes it with the text beside it, on
/// Android's own curve. Icon.ios.tsx is the iPhone's.
///
/// Silent to a screen reader: the control around it carries the words.

import { loadAsync } from 'expo-font'
import type { ReactNode } from 'react'
import { StyleSheet, Text } from 'react-native'

import { ICONS } from '../shared/icons'
import { GLYPHS } from './glyphs'
import { lookOf, type IconProps } from './look'

/// Before the first screen, so no icon is ever drawn without its font. With the update's own JavaScript, not built into the
/// app: an update may add an icon.
export const loadIcons = (): Promise<void> => loadAsync({
  'fc-icons-400': require('./material-400.ttf'),
  'fc-icons-500': require('./material-500.ttf'),
  'fc-icons-600': require('./material-600.ttf'),
  'fc-icons-700': require('./material-700.ttf'),
  'fc-icons-fill': require('./material-fill.ttf'),
})

export function Icon({ of, like, color, maxFontSizeMultiplier, over }: IconProps): ReactNode {
  const { size, line, weight } = lookOf(like)
  // A filled one is a shape with no stroke, so it has no weight.
  const face = ICONS[of].android.endsWith('-fill') ? 'fill' : weight
  return (
    <Text aria-hidden accessible={false} importantForAccessibility="no" selectable={false} maxFontSizeMultiplier={maxFontSizeMultiplier}
      style={[styles.icon, { fontFamily: `fc-icons-${face}`, fontSize: size, lineHeight: line, color: color ?? like.color }, over && styles.over]}>
      {GLYPHS[of]}
    </Text>
  )
}

const styles = StyleSheet.create({
  icon: { flexShrink: 0, textAlign: 'center', includeFontPadding: false, fontStyle: 'normal', fontWeight: 'normal' },
  over: { transform: [{ rotate: '180deg' }] },
})
