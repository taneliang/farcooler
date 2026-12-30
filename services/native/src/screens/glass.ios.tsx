/// Liquid Glass for the message box and its + (ov-2236, ov-2254): UIKit's own interactive glass, which grows and shimmers
/// under a finger and settles after, and follows Reduce Motion and Reduce Transparency itself.
///
/// - The control is inside the glass, not over it: `UIGlassEffect.isInteractive` answers only the touches of its own views.
/// - Nothing that holds it may clip, or what grows is cut off.
/// - Glass that is near other glass shares one container (`GlassGroup`), as Apple asks.

import { GlassContainer, GlassView } from 'expo-glass-effect'
import type { ReactNode } from 'react'
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native'

import { useTheme } from '../shared/theme'
import { SystemPart } from './system-part'

export const GLASS = parseInt(String(Platform.Version), 10) >= 26

type Box = { style: StyleProp<ViewStyle>; testID?: string; children: ReactNode }

export function Glass({ style, testID, children }: Box): ReactNode {
  const { bgCard } = useTheme()
  if (!GLASS) return <View style={style} testID={testID}>{children}</View>
  return (
    <SystemPart of="Glass" instead={<View style={[style, { backgroundColor: bgCard }]} testID={testID}>{children}</View>}>
      {/* The style is said, or the view makes no glass. */}
      <GlassView glassEffectStyle="regular" isInteractive style={style} testID={testID}>{children}</GlassView>
    </SystemPart>
  )
}

/// `spacing` is how near two pieces of glass come before they run into each other.
export function GlassGroup({ spacing, style, children }: { spacing: number; style: StyleProp<ViewStyle>; children: ReactNode }): ReactNode {
  const plain = <View style={style}>{children}</View>
  if (!GLASS) return plain
  return <SystemPart of="GlassContainer" instead={plain}><GlassContainer spacing={spacing} style={style}>{children}</GlassContainer></SystemPart>
}
