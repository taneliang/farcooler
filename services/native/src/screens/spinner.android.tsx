/// Material's spinner, by Compose: React Native's on Android is the older one (ov-2088). `small` is one in a button or a row.

import { CircularProgressIndicator, Host } from '@expo/ui/jetpack-compose'
import { size } from '@expo/ui/jetpack-compose/modifiers'
import type { ReactNode } from 'react'
import { View, type ColorValue } from 'react-native'

import { useTheme } from '../shared/theme'

const SMALL = 20

export function Spinner({ small, color, label }: { small?: boolean; color?: ColorValue; label?: string }): ReactNode {
  const t = useTheme()
  return (
    <View accessibilityLabel={label}>
      <Host matchContents><CircularProgressIndicator color={color ?? t.accent} {...(small && { strokeWidth: 2, modifiers: [size(SMALL, SMALL)] })} /></Host>
    </View>
  )
}
