/// An icon from the list (shared/icons.ts) on an iPhone and an iPad: Apple's
/// own SF Symbol (ov-2090). Icon.tsx says the rest.

import { SymbolView, type SymbolWeight } from 'expo-symbols'
import type { ReactNode } from 'react'
import { useWindowDimensions, View } from 'react-native'

import { ICONS } from '../shared/icons'
import { grown, lookOf, type IconProps, type Weight } from './look'

/// The system has them already.
export const loadIcons = (): Promise<void> => Promise.resolve()

const WEIGHTS: Readonly<Record<Weight, SymbolWeight>> = { 400: 'regular', 500: 'medium', 600: 'semibold', 700: 'bold' }

export function Icon({ of, like, color, maxFontSizeMultiplier, over }: IconProps): ReactNode {
  const { text, size, line, weight } = lookOf(like)
  const by = grown(useWindowDimensions().fontScale, maxFontSizeMultiplier)
  // The view fits a symbol to its square. A symbol at the text's own size is about a tenth larger than the text.
  return (
    <View accessibilityElementsHidden pointerEvents="none"
      style={{ width: size * by, height: line * by, flexShrink: 0, alignItems: 'center', justifyContent: 'center', transform: over ? [{ rotate: '180deg' }] : undefined }}>
      <SymbolView name={ICONS[of].ios} size={text * by * 1.1} weight={WEIGHTS[weight]} tintColor={color ?? like.color} />
    </View>
  )
}
