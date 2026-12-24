/// How an icon follows the text beside it (ov-2090), the same on iOS and
/// Android: its box is a fifth taller than the text's size, 24 beside 20, 18
/// beside 15 and so on, which is Material's own step and what the web's 16
/// beside 13 is; its weight is the text's.

import type { ColorValue } from 'react-native'

import type { Beside, IconName } from '../shared/icons'

export interface IconProps {
  of: IconName
  /// The style of the text beside it: its size, weight and color are the icon's, and its line height is the icon's box, so
  /// the two sit level.
  like: Omit<Beside, 'color'> & { color?: ColorValue }
  /// Another color than the text's.
  color?: ColorValue
  /// The text's own `maxFontSizeMultiplier`: they grow together and stop together.
  maxFontSizeMultiplier?: number
  /// Drawn upside down: a chevron that closes what it opened.
  over?: boolean
}

export type Weight = 400 | 500 | 600 | 700

export interface Look { readonly text: number; readonly size: number; readonly line: number; readonly weight: Weight }

const BESIDE = 1.2
const NAMED: Readonly<Record<string, number>> = { normal: 400, regular: 400, medium: 500, semibold: 600, bold: 700 }

export function lookOf({ fontSize = 14, fontWeight = 400, lineHeight = 0 }: Omit<Beside, 'color'>): Look {
  const weight = NAMED[fontWeight] ?? Number(fontWeight)
  const size = Math.round(fontSize * BESIDE)
  return { text: fontSize, size, line: Math.max(size, lineHeight), weight: weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400 }
}

/// How much bigger the system draws text now, as far as the text beside lets it.
export const grown = (fontScale: number, most: number | undefined): number => (most ? Math.min(fontScale, most) : fontScale)
