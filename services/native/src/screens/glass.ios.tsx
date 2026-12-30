/// Liquid Glass behind the message box and its + (ov-2236): SwiftUI's own effect on a shape that draws nothing itself. It is
/// laid under the control, whose fill is clear (`GLASS`).

import { Host, RoundedRectangle } from '@expo/ui/swift-ui'
import { glassEffect, opacity } from '@expo/ui/swift-ui/modifiers'
import type { ReactNode } from 'react'
import { Platform, StyleSheet, View } from 'react-native'

import { useTheme } from '../shared/theme'
import { SystemPart } from './system-part'

export const GLASS = parseInt(String(Platform.Version), 10) >= 26

export function Glass({ radius }: { radius: number }): ReactNode {
  const { bgCard } = useTheme()
  if (!GLASS) return null
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden>
      <SystemPart of="Glass" instead={<View style={[StyleSheet.absoluteFill, { borderRadius: radius, borderCurve: 'continuous', backgroundColor: bgCard }]} />}>
        <Host style={StyleSheet.absoluteFill} ignoreSafeArea="all" pointerEvents="none">
          {/* Clear before the glass is put behind it: the other way round the glass would be clear too. */}
          <RoundedRectangle cornerRadius={radius} modifiers={[opacity(0), glassEffect({ glass: { variant: 'regular' }, shape: 'roundedRectangle', cornerRadius: radius })]} />
        </Host>
      </SystemPart>
    </View>
  )
}
